package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"

	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var schema string

type object map[string]any
type failure struct {
	status int
	body   object
}

func fail(status int, code, message string) {
	panic(failure{status, object{"code": code, "message": message}})
}
func check(err error) {
	if err != nil {
		panic(err)
	}
}
func nonce(size int) string {
	data := make([]byte, size)
	_, err := rand.Read(data)
	check(err)
	return base64.RawURLEncoding.EncodeToString(data)
}
func uuid() string {
	var bytes [16]byte
	_, err := rand.Read(bytes[:])
	check(err)
	bytes[6] = (bytes[6] & 0x0f) | 0x40
	bytes[8] = (bytes[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", bytes[:4], bytes[4:6], bytes[6:8], bytes[8:10], bytes[10:])
}
func hash(value string) string {
	digest := sha256.Sum256([]byte(value))
	return hex.EncodeToString(digest[:])
}
func sign(key []byte, value string) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(value))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}
func equal(a, b string) bool { return hmac.Equal([]byte(a), []byte(b)) }
func encode(v any) string {
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	check(enc.Encode(v))
	return strings.TrimSuffix(b.String(), "\n")
}
func digest(values ...any) string {
	// Go escapes these separators even with HTML escaping disabled. Node
	// JSON.stringify leaves them literal, so match its persisted receipt digest.
	payload := encode(values)
	var compatible strings.Builder
	for i := 0; i < len(payload); i++ {
		if payload[i] == '\\' && i+1 < len(payload) {
			switch {
			case strings.HasPrefix(payload[i:], `\u2028`):
				compatible.WriteRune(0x2028)
				i += 5
				continue
			case strings.HasPrefix(payload[i:], `\u2029`):
				compatible.WriteRune(0x2029)
				i += 5
				continue
			default:
				compatible.WriteByte(payload[i])
				i++
			}
		}
		compatible.WriteByte(payload[i])
	}
	return hash(compatible.String())
}
func stamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }
func str(v any) string         { s, _ := v.(string); return s }
func number(v any) int64       { n, _ := v.(int64); return n }
func input(v any, label string, max int) string {
	s := strings.TrimFunc(str(v), func(r rune) bool { return (unicode.IsSpace(r) && r != '\u0085') || r == '\ufeff' })
	if s == "" || len(utf16.Encode([]rune(s))) > max || strings.ContainsRune(s, 0) {
		fail(400, "INVALID_INPUT", fmt.Sprintf("%s must contain 1–%d characters.", label, max))
	}
	return s
}
func positive(v any, message string) int64 {
	n, _ := v.(float64)
	if n < 1 || n > 9007199254740991 || float64(int64(n)) != n {
		fail(400, "INVALID_INPUT", message)
	}
	return int64(n)
}
func conflict() {
	fail(409, "IDEMPOTENCY_CONFLICT", "This request ID was already used with different data.")
}
func ended()                    { fail(409, "EVENT_CLOSED", "This event has ended.") }
func transition(message string) { fail(409, "INVALID_TRANSITION", message) }

type store struct {
	db     *sql.DB
	secret string
}
type query struct {
	*sql.Tx
	secret string
}

// Each operation sees one database transaction. A single connection also
// serializes admission, credential checks and writes within this process.
func (s *store) transaction(work func(query)) {
	tx, err := s.db.Begin()
	check(err)
	defer tx.Rollback()
	work(query{tx, s.secret})
	check(tx.Commit())
}
func openStore(path string) (s *store) {
	db, err := sql.Open("sqlite", path)
	check(err)
	ready := false
	defer func() {
		if !ready {
			db.Close()
		}
	}()
	db.SetMaxOpenConns(1)
	for _, pragma := range []string{"foreign_keys = ON", "busy_timeout = 5000", "journal_mode = WAL"} {
		_, err = db.Exec("PRAGMA " + pragma)
		check(err)
	}
	s = &store{db: db}
	s.transaction(func(q query) {
		switch q.one("PRAGMA user_version")["user_version"] {
		case int64(0):
			q.exec(schema)
			q.exec("INSERT INTO installation VALUES (1, ?)", nonce(32))
			q.exec("PRAGMA user_version = 1")
		case int64(1):
		default:
			panic("unsupported Pulse database version")
		}
		s.secret = str(q.one("SELECT credential_secret FROM installation WHERE id=1")["credential_secret"])
		if s.secret == "" {
			panic("missing installation secret")
		}
	})
	ready = true
	return s
}
func (q query) exec(statement string, args ...any) { _, err := q.Exec(statement, args...); check(err) }
func (q query) rows(statement string, args ...any) []object {
	rows, err := q.Query(statement, args...)
	check(err)
	defer rows.Close()
	columns, err := rows.Columns()
	check(err)
	result := []object{}
	for rows.Next() {
		values := make([]any, len(columns))
		addresses := make([]any, len(columns))
		for i := range values {
			addresses[i] = &values[i]
		}
		check(rows.Scan(addresses...))
		row := object{}
		for i, name := range columns {
			row[name] = values[i]
		}
		result = append(result, row)
	}
	check(rows.Err())
	return result
}
func (q query) one(statement string, args ...any) object {
	rows := q.rows(statement, args...)
	if len(rows) == 0 {
		return nil
	}
	return rows[0]
}
func (q query) event(id string) object {
	event := q.one("SELECT * FROM events WHERE id=?", id)
	if event == nil {
		fail(404, "EVENT_NOT_FOUND", "Event not found.")
	}
	return event
}
func (q query) poll(id string) object { return q.one("SELECT * FROM polls WHERE event_id=?", id) }
func (q query) roleToken(event object, role string) string {
	return sign([]byte(q.secret), fmt.Sprintf("%s:%s:%d", event["id"], role, event[role+"_epoch"]))
}
func publicRole(role string) bool { return role == "participant" || role == "display" }
func (q query) summary(event object, role string) object {
	result := object{"id": event["id"], "title": event["title"], "code": event["code"], "status": event["status"], "revision": event["revision"]}
	if publicRole(role) {
		result["revision"] = event["public_version"]
	}
	if role == "host" || role == "display" {
		result["joinLink"] = event["join_link"]
	}
	if role == "host" {
		result["displayToken"] = q.roleToken(event, "display")
		result["moderatorToken"] = q.roleToken(event, "moderator")
		result["moderatorExpiresAt"] = stamp(time.UnixMilli(number(event["moderator_until"])))
	}
	return result
}
func (q query) list() []object {
	events := q.rows("SELECT * FROM events ORDER BY created_at DESC,id")
	for i, event := range events {
		events[i] = q.summary(event, "moderator")
	}
	return events
}

var tokenPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
var codePattern = regexp.MustCompile(`^[0-9]{6}$`)

func (q query) participant(id, token string) string {
	if !tokenPattern.MatchString(token) {
		return ""
	}
	return str(q.one("SELECT id FROM participants WHERE event_id=? AND token_hash=?", id, hash(token))["id"])
}
func (q query) record(id, kind, resource, role string, public, revision bool) {
	row := q.one(`UPDATE events SET version=version+1,public_version=public_version+?,
 revision=revision+? WHERE id=? RETURNING version,public_version`, public, revision, id)
	q.exec("INSERT INTO outbox VALUES (?,?,?,?,?,?,?)", id, row["version"], row["public_version"], kind, resource, role, stamp(time.Now()))
}
func (q query) create(body object) object {
	title := input(body["title"], "Event title", 120)
	question := input(body["question"], "Poll question", 240)
	requestID := input(body["requestId"], "Request ID", 128)
	options, ok := body["options"].([]any)
	if !ok || len(options) < 2 || len(options) > 10 {
		fail(400, "INVALID_INPUT", "Provide 2 to 10 answer choices.")
	}
	seen := map[string]bool{}
	labels := make([]string, len(options))
	for i, value := range options {
		label := input(value, "Answer choice", 100)
		folded := strings.ToLower(label)
		if seen[folded] {
			fail(400, "INVALID_INPUT", "Provide distinct answer choices.")
		}
		seen[folded] = true
		labels[i] = label
	}
	visibility := body["visibility"]
	if _, ok := body["visibility"]; !ok {
		visibility = "live"
	}
	if visibility != "live" && visibility != "after-close" && visibility != "never" {
		fail(400, "INVALID_INPUT", "Choose a supported results visibility.")
	}
	signature := digest(title, question, labels, visibility)
	previous := q.one("SELECT id,create_digest FROM events WHERE create_request=?", requestID)
	if previous != nil {
		if previous["create_digest"] != signature {
			conflict()
		}
		return q.snapshot(str(previous["id"]), "host", "")
	}
	now := time.Now()
	q.exec("DELETE FROM code_reservations WHERE release_at<=?", now.UnixMilli())
	code := ""
	for i := 0; i < 100; i++ {
		value, err := rand.Int(rand.Reader, big.NewInt(1000000))
		check(err)
		candidate := fmt.Sprintf("%06d", value.Int64())
		if q.one("SELECT 1 FROM code_reservations WHERE code=?", candidate) == nil {
			code = candidate
			break
		}
	}
	if code == "" {
		fail(503, "CODE_UNAVAILABLE", "A join code is temporarily unavailable.")
	}
	id, pollID := uuid(), uuid()
	q.exec(`INSERT INTO events (id,title,code,join_link,moderator_until,create_request,create_digest,created_at)
 VALUES (?,?,?,?,?,?,?,?)`, id, title, code, nonce(32), now.Add(24*time.Hour).UnixMilli(), requestID, signature, stamp(now))
	q.exec("INSERT INTO code_reservations (code,event_id) VALUES (?,?)", code, id)
	q.exec("INSERT INTO polls (id,event_id,question,visibility) VALUES (?,?,?,?)", pollID, id, question, visibility)
	for i, label := range labels {
		q.exec("INSERT INTO options VALUES (?,?,?,?)", pollID, uuid(), label, i)
	}
	q.exec("INSERT INTO outbox VALUES (?,1,1,'event_created',?,'host',?)", id, id, stamp(now))
	return q.snapshot(id, "host", "")
}
func (q query) join(body object) object {
	var event object
	if link, ok := body["link"]; ok {
		if tokenPattern.MatchString(str(link)) {
			event = q.one("SELECT * FROM events WHERE join_link=?", link)
		}
	} else {
		code := str(body["code"])
		if !codePattern.MatchString(code) {
			fail(400, "INVALID_INPUT", "Enter a six-digit join code.")
		}
		event = q.one(`SELECT e.* FROM code_reservations r JOIN events e ON e.id=r.event_id
  WHERE r.code=? AND (r.release_at IS NULL OR r.release_at>?)`, code, time.Now().UnixMilli())
	}
	if event == nil {
		fail(404, "EVENT_NOT_FOUND", "Event not found. Check the link or join code.")
	}
	id, token := str(event["id"]), str(body["token"])
	participant := q.participant(id, token)
	if participant == "" {
		if event["status"] == "closed" {
			ended()
		}
		participant, token = uuid(), nonce(32)
		q.exec("INSERT INTO participants VALUES (?,?,?)", id, participant, hash(token))
	}
	return object{"eventId": id, "token": token, "snapshot": q.snapshot(id, "participant", participant)}
}
func (q query) options(poll any, counts bool) []object {
	if !counts {
		return q.rows("SELECT id,label FROM options WHERE poll_id=? ORDER BY position", poll)
	}
	return q.rows(`SELECT o.id,o.label,count(b.receipt_id) AS count FROM options o
 LEFT JOIN ballots b ON b.poll_id=o.poll_id AND b.option_id=o.id
 WHERE o.poll_id=? GROUP BY o.id,o.label,o.position ORDER BY o.position`, poll)
}
func (q query) snapshot(id, role, participant string) object {
	event, poll := q.event(id), q.poll(id)
	visibility := poll["visibility"]
	counts := role == "host" || visibility == "live" || (visibility == "after-close" && poll["status"] == "closed")
	version := number(event["version"])
	if publicRole(role) {
		version = number(event["public_version"])
	}
	if role == "moderator" && visibility != "live" {
		version -= number(q.one("SELECT count(*) AS count FROM ballots WHERE poll_id=?", poll["id"])["count"])
	}
	options := q.options(poll["id"], counts)
	view := object{"id": poll["id"], "question": poll["question"], "options": options, "visibility": visibility, "status": poll["status"], "generation": poll["generation"]}
	if counts {
		var votes int64
		for _, option := range options {
			votes += number(option["count"])
		}
		view["totalVotes"] = votes
	}
	where := "WHERE event_id=?"
	if publicRole(role) {
		where += " AND status='approved'"
	}
	questions := q.rows("SELECT id,text,status,created_at AS createdAt FROM questions "+where+" ORDER BY created_at,id", id)
	result := object{"version": version, "event": q.summary(event, role), "poll": view, "questions": questions}
	if role == "participant" {
		ballot := q.one("SELECT option_id FROM ballots WHERE poll_id=? AND participant_id=?", poll["id"], participant)
		if ballot != nil {
			result["myVote"] = object{"optionId": ballot["option_id"], "generation": poll["generation"]}
		}
	}
	return result
}

func (q query) command(id, role string, body object) object {
	action := str(body["action"])
	review := action == "approve_question" || action == "dismiss_question" || action == "restore_question"
	if role != "host" && !review {
		fail(403, "FORBIDDEN", "Your event role cannot run this command.")
	}
	expected := positive(body["expectedRevision"], "Include the current event revision.")
	event := q.event(id)
	if expected != event["revision"] {
		panic(failure{409, object{"code": "REVISION_CONFLICT", "message": "The event changed. Refresh and try again.", "details": object{"currentRevision": event["revision"]}}})
	}
	switch action {
	case "revoke_display":
		q.exec("UPDATE events SET display_epoch=display_epoch+1 WHERE id=?", id)
		q.record(id, action, id, role, false, true)
	case "revoke_moderator":
		q.exec("UPDATE events SET moderator_epoch=moderator_epoch+1,moderator_until=? WHERE id=?", time.Now().Add(24*time.Hour).UnixMilli(), id)
		q.record(id, action, id, role, false, true)
	default:
		if event["status"] == "closed" {
			ended()
		}
		if review {
			q.review(id, action, role, body["questionId"])
		} else {
			q.pollCommand(id, action)
		}
	}
	return q.snapshot(id, role, "")
}
func (q query) review(id, action, role string, value any) {
	questionID := input(value, "Question ID", 128)
	question := q.one("SELECT status FROM questions WHERE id=? AND event_id=?", questionID, id)
	if question == nil {
		fail(404, "QUESTION_NOT_FOUND", "Question not found.")
	}
	old := str(question["status"])
	next := ""
	switch action {
	case "approve_question":
		if old == "pending" {
			next = "approved"
		}
	case "dismiss_question":
		if old == "pending" || old == "approved" {
			next = "dismissed"
		}
	case "restore_question":
		if old == "dismissed" {
			next = "pending"
		}
	}
	if next == "" {
		transition("This question can no longer be moved to that state.")
	}
	q.exec("UPDATE questions SET status=? WHERE id=? AND event_id=?", next, questionID, id)
	q.record(id, action, questionID, role, old == "approved" || next == "approved", true)
}
func (q query) pollCommand(id, action string) {
	poll := q.poll(id)
	pollID := str(poll["id"])
	resource := pollID
	switch action {
	case "open_poll", "reopen_poll":
		required := "ready"
		if action == "reopen_poll" {
			required = "closed"
		}
		if poll["status"] != required {
			transition("This poll cannot open from its current state.")
		}
		q.exec("UPDATE polls SET status='open',generation=generation+1 WHERE id=?", pollID)
		q.exec("UPDATE events SET status='live' WHERE id=?", id)
	case "close_poll":
		if poll["status"] != "open" {
			transition("Only an open poll can be closed.")
		}
		q.exec("UPDATE polls SET status='closed' WHERE id=?", pollID)
	case "close_event":
		now := time.Now()
		q.exec("UPDATE polls SET status='closed' WHERE id=?", pollID)
		q.exec("UPDATE events SET status='closed',closed_at=? WHERE id=?", stamp(now), id)
		q.exec("UPDATE code_reservations SET release_at=? WHERE event_id=?", now.Add(15*time.Minute).UnixMilli(), id)
		resource = id
	default:
		fail(400, "INVALID_INPUT", "Unknown event command.")
	}
	q.record(id, action, resource, "host", true, true)
}
func (q query) receipt(id, participant, operation, requestID, signature string, accept func() object) object {
	event := q.event(id)
	existing := q.one(`SELECT digest,payload FROM receipts
 WHERE event_id=? AND participant_id=? AND operation=? AND request_id=?`, id, participant, operation, requestID)
	if existing != nil {
		if existing["digest"] != signature {
			conflict()
		}
		var result object
		check(json.Unmarshal([]byte(str(existing["payload"])), &result))
		return result
	}
	if event["status"] == "closed" {
		ended()
	}
	result := accept()
	q.exec("INSERT INTO receipts VALUES (?,?,?,?,?,?)", id, participant, operation, requestID, signature, encode(result))
	return result
}
func (q query) vote(id, participant string, body object) object {
	option := input(body["optionId"], "Option ID", 128)
	requestID := input(body["requestId"], "Request ID", 128)
	generation := positive(body["generation"], "Include the open poll generation.")
	return q.receipt(id, participant, "vote", requestID, digest(option, generation), func() object {
		poll := q.poll(id)
		if poll["status"] != "open" {
			fail(409, "POLL_CLOSED", "This poll is closed.")
		}
		if poll["generation"] != generation {
			fail(409, "STALE_GENERATION", "This submission is for an earlier opening of the poll.")
		}
		pollID := poll["id"]
		if q.one("SELECT 1 FROM options WHERE poll_id=? AND id=?", pollID, option) == nil {
			fail(400, "INVALID_INPUT", "Choose an answer from the current poll.")
		}
		previous := q.one("SELECT option_id,receipt_id,generation FROM ballots WHERE poll_id=? AND participant_id=?", pollID, participant)
		if previous != nil {
			if previous["option_id"] != option {
				fail(409, "ALREADY_VOTED", "Your vote is already recorded.")
			}
			return object{"id": previous["receipt_id"], "status": "accepted", "optionId": option, "generation": previous["generation"]}
		}
		receiptID := uuid()
		q.exec("INSERT INTO ballots VALUES (?,?,?,?,?,?)", id, participant, pollID, option, receiptID, generation)
		q.record(id, "vote_accepted", str(pollID), "participant", poll["visibility"] == "live", false)
		return object{"id": receiptID, "status": "accepted", "optionId": option, "generation": generation}
	})
}
func (q query) ask(id, participant string, body object) object {
	question := input(body["text"], "Question", 500)
	requestID := input(body["requestId"], "Request ID", 128)
	return q.receipt(id, participant, "ask", requestID, hash(question), func() object {
		now := time.Now()
		row := q.one("SELECT count(*) AS count FROM questions WHERE event_id=? AND participant_id=? AND created_at>=?", id, participant, stamp(now.Add(-time.Minute)))
		if number(row["count"]) >= 5 {
			fail(429, "RATE_LIMIT", "You can send up to five questions a minute.")
		}
		questionID := uuid()
		q.exec("INSERT INTO questions (event_id,participant_id,id,text,created_at) VALUES (?,?,?,?,?)", id, participant, questionID, question, stamp(now))
		q.record(id, "question_received", questionID, "participant", false, false)
		return object{"id": questionID, "status": "pending"}
	})
}
func csvCell(value any) string {
	raw := str(value)
	start := strings.TrimLeftFunc(raw, func(r rune) bool { return unicode.IsSpace(r) || unicode.Is(unicode.Cf, r) })
	if start != "" && strings.ContainsRune("=+@-", rune(start[0])) || raw != "" && strings.ContainsRune("\t\r\n", rune(raw[0])) {
		raw = "'" + raw
	}
	return `"` + strings.ReplaceAll(raw, `"`, `""`) + `"`
}
func (q query) report(id string) string {
	event := q.event(id)
	if event["status"] != "closed" {
		fail(409, "EVENT_OPEN", "Close the event before exporting its final results.")
	}
	poll := q.poll(id)
	var csv strings.Builder
	csv.WriteString("event,poll,option,votes\r\n")
	for _, row := range q.options(poll["id"], true) {
		fmt.Fprintf(&csv, "%s,%s,%s,%d\r\n", csvCell(event["title"]), csvCell(poll["question"]), csvCell(row["label"]), row["count"])
	}
	return csv.String()
}
