package pulseruntime

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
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
)

type object = map[string]any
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

func (q *Query) exec(statement string, args ...any) {
	if q.readOnly {
		panic("pulseruntime: write attempted in read transaction")
	}
	_, err := q.tx.ExecContext(q.ctx, statement, args...)
	check(err)
	q.changed = true
}
func (q *Query) rows(statement string, args ...any) []object {
	rows, err := q.tx.QueryContext(q.ctx, statement, args...)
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
func (q *Query) one(statement string, args ...any) object {
	rows := q.rows(statement, args...)
	if len(rows) == 0 {
		return nil
	}
	return rows[0]
}
func (q *Query) event(id string) object {
	event := q.one("SELECT * FROM pulse_events WHERE id=?", id)
	if event == nil {
		fail(404, "EVENT_NOT_FOUND", "Event not found.")
	}
	return event
}
func (q *Query) roleToken(event object, role string) string {
	return sign([]byte(q.secret), fmt.Sprintf("%s:%s:%d", event["id"], role, event[role+"_epoch"]))
}
func publicRole(role string) bool { return role == "participant" || role == "display" }
func (q *Query) summary(event object, role string) object {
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
func (q *Query) ListEvents() []object {
	events := q.rows("SELECT * FROM pulse_events ORDER BY created_at DESC,id")
	for i, event := range events {
		events[i] = q.summary(event, "moderator")
	}
	return events
}

var tokenPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
var codePattern = regexp.MustCompile(`^[0-9]{6}$`)

func (q *Query) participant(id, token string) string {
	if !tokenPattern.MatchString(token) {
		return ""
	}
	return str(q.one("SELECT id FROM pulse_participants WHERE event_id=? AND token_hash=?", id, hash(token))["id"])
}
func (q *Query) record(id, kind, resource, role string, public, revision bool) {
	row := q.one(`UPDATE pulse_events SET version=version+1,public_version=public_version+?,
 moderator_version=moderator_version+?, revision=revision+? WHERE id=? RETURNING version,public_version`,
		public, public || kind != "vote_accepted", revision, id)
	q.exec("INSERT INTO pulse_outbox VALUES (?,?,?,?,?,?,?)", id, row["version"], row["public_version"], kind, resource, role, stamp(time.Now()))
}
func (q *Query) newJoinCode() (string, error) {
	for range 100 {
		value, err := rand.Int(rand.Reader, big.NewInt(1000000))
		if err != nil {
			return "", err
		}
		candidate := fmt.Sprintf("%06d", value.Int64())
		var inUse bool
		err = q.tx.QueryRowContext(q.ctx, `SELECT EXISTS (
			SELECT 1 FROM pulse_code_reservations WHERE code=?
			UNION ALL SELECT 1 FROM pulse_retired_join_codes WHERE code=?
		)`, candidate, candidate).Scan(&inUse)
		if err != nil {
			return "", err
		}
		if !inUse {
			return candidate, nil
		}
	}
	return "", nil
}

func (q *Query) CreateEvent(body object) object {
	title := input(body["title"], "Event title", 120)
	requestID := input(body["requestId"], "Request ID", 128)
	signature := digest(title)
	var initial *pollDefinition
	_, hasQuestion := body["question"]
	_, hasOptions := body["options"]
	if hasQuestion || hasOptions {
		// This endpoint retains the original optional first-poll payload.
		body["type"] = "multiple_choice"
		delete(body, "settings")
		definition := parsePoll(body)
		initial = &definition
		signature = digest(title, definition.question, definition.labels, definition.visibility)
	}
	previous := q.one("SELECT id,create_digest FROM pulse_events WHERE create_request=?", requestID)
	if previous != nil {
		if previous["create_digest"] != signature {
			conflict()
		}
		return q.Snapshot(str(previous["id"]), "host", "")
	}
	now := time.Now()
	q.exec("DELETE FROM pulse_code_reservations WHERE release_at<=?", now.UnixMilli())
	code, err := q.newJoinCode()
	check(err)
	if code == "" {
		fail(503, "CODE_UNAVAILABLE", "A join code is temporarily unavailable.")
	}
	id := uuid()
	q.exec(`INSERT INTO pulse_events (id,title,code,join_link,moderator_until,create_request,create_digest,created_at)
 VALUES (?,?,?,?,?,?,?,?)`, id, title, code, nonce(32), now.Add(24*time.Hour).UnixMilli(), requestID, signature, stamp(now))
	q.exec("INSERT INTO pulse_code_reservations (code,event_id) VALUES (?,?)", code, id)
	if initial != nil {
		q.addPoll(id, *initial)
	}
	q.exec("INSERT INTO pulse_outbox VALUES (?,1,1,'event_created',?,'host',?)", id, id, stamp(now))
	return q.Snapshot(id, "host", "")
}
func (q *Query) Join(body object) object {
	var event object
	if link, ok := body["link"]; ok {
		if tokenPattern.MatchString(str(link)) {
			event = q.one("SELECT * FROM pulse_events WHERE join_link=?", link)
		}
	} else {
		code := str(body["code"])
		if !codePattern.MatchString(code) {
			fail(400, "INVALID_INPUT", "Enter a six-digit join code.")
		}
		event = q.one(`SELECT e.* FROM pulse_code_reservations r JOIN pulse_events e ON e.id=r.event_id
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
		q.exec("INSERT INTO pulse_participants VALUES (?,?,?)", id, participant, hash(token))
	}
	return object{"eventId": id, "token": token, "snapshot": q.Snapshot(id, "participant", participant)}
}
func (q *Query) Command(id, role string, body object) object {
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
		q.exec("UPDATE pulse_events SET display_epoch=display_epoch+1 WHERE id=?", id)
		q.record(id, action, id, role, false, true)
	case "revoke_moderator":
		q.exec("UPDATE pulse_events SET moderator_epoch=moderator_epoch+1,moderator_until=? WHERE id=?", time.Now().Add(24*time.Hour).UnixMilli(), id)
		q.record(id, action, id, role, false, true)
	default:
		if event["status"] == "closed" {
			ended()
		}
		if review {
			q.review(id, action, role, body["questionId"])
		} else {
			q.pollCommand(id, action, body)
		}
	}
	return q.Snapshot(id, role, "")
}
func (q *Query) review(id, action, role string, value any) {
	questionID := input(value, "Question ID", 128)
	question := q.one("SELECT status FROM pulse_questions WHERE id=? AND event_id=?", questionID, id)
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
	q.exec("UPDATE pulse_questions SET status=? WHERE id=? AND event_id=?", next, questionID, id)
	q.record(id, action, questionID, role, old == "approved" || next == "approved", true)
}
func (q *Query) receipt(id, participant, operation, requestID, signature string, accept func() object) object {
	event := q.event(id)
	existing := q.one(`SELECT digest,payload FROM pulse_receipts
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
	q.exec("INSERT INTO pulse_receipts VALUES (?,?,?,?,?,?)", id, participant, operation, requestID, signature, encode(result))
	return result
}
func (q *Query) Ask(id, participant string, body object) object {
	question := input(body["text"], "Question", 500)
	requestID := input(body["requestId"], "Request ID", 128)
	return q.receipt(id, participant, "ask", requestID, hash(question), func() object {
		now := time.Now()
		row := q.one("SELECT count(*) AS count FROM pulse_questions WHERE event_id=? AND participant_id=? AND created_at>=?", id, participant, stamp(now.Add(-time.Minute)))
		if number(row["count"]) >= 5 {
			fail(429, "RATE_LIMIT", "You can send up to five questions a minute.")
		}
		questionID := uuid()
		q.exec("INSERT INTO pulse_questions (event_id,participant_id,id,text,created_at) VALUES (?,?,?,?,?)", id, participant, questionID, question, stamp(now))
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
