//go:build ignore

// gen_fixtures.go creates three reference SQLite fixture files used by Wave 2
// migration and import tests. Run with:
//
//	go run internal/pulseruntime/testdata/gen_fixtures.go
//
// from the worktree root (requires github.com/mattn/go-sqlite3, already in go.mod).
// Outputs are written to the same testdata/ directory:
//   - v1_fixture.sqlite   — Go/Node v1 schema (single-poll, option_id ballots)
//   - v2_fixture.sqlite   — Go v2 schema (multi-poll, typed-answer ballots)
//   - live_event_fixture.sqlite — Go v2 schema, event currently live

package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	_ "github.com/mattn/go-sqlite3"
)

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func nonce(size int) string {
	data := make([]byte, size)
	_, err := rand.Read(data)
	must(err)
	return base64.RawURLEncoding.EncodeToString(data)
}

func uuidStr() string {
	var b [16]byte
	_, err := rand.Read(b[:])
	must(err)
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func hashStr(value string) string {
	digest := sha256.Sum256([]byte(value))
	return hex.EncodeToString(digest[:])
}

func sign(key []byte, value string) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(value))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func stamp(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

func encodeJSON(v any) string {
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	must(enc.Encode(v))
	return strings.TrimSuffix(b.String(), "\n")
}

func randomCode() string {
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	must(err)
	return fmt.Sprintf("%06d", n.Int64())
}

func openDB(path string) *sql.DB {
	os.Remove(path)
	db, err := sql.Open("sqlite3", path)
	must(err)
	_, err = db.Exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
	must(err)
	return db
}

func exec(db *sql.DB, stmt string, args ...any) {
	_, err := db.Exec(stmt, args...)
	if err != nil {
		panic(fmt.Sprintf("exec %q: %v", stmt[:min(60, len(stmt))], err))
	}
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// ---------------------------------------------------------------------------
// v1 schema (Node / Go e98bb77 era)
// single-poll, option_id ballot column, no moderator_version
// ---------------------------------------------------------------------------

const v1Schema = `
CREATE TABLE installation (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  credential_secret TEXT NOT NULL
) STRICT;

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  code TEXT NOT NULL CHECK (length(code) = 6),
  join_link TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'live', 'closed')),
  revision INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  public_version INTEGER NOT NULL DEFAULT 1,
  display_epoch INTEGER NOT NULL DEFAULT 1,
  moderator_epoch INTEGER NOT NULL DEFAULT 1,
  moderator_until INTEGER NOT NULL,
  create_request TEXT NOT NULL UNIQUE,
  create_digest TEXT NOT NULL,
  created_at TEXT NOT NULL,
  closed_at TEXT
) STRICT;

CREATE TABLE code_reservations (
  code TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE REFERENCES events(id),
  release_at INTEGER
) STRICT;

CREATE TABLE polls (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE REFERENCES events(id),
  question TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('live', 'after-close', 'never')),
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'open', 'closed')),
  generation INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE options (
  poll_id TEXT NOT NULL REFERENCES polls(id),
  id TEXT NOT NULL,
  label TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (poll_id, id),
  UNIQUE (poll_id, position)
) STRICT;

CREATE TABLE participants (
  event_id TEXT NOT NULL REFERENCES events(id),
  id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  PRIMARY KEY (event_id, id)
) STRICT;

CREATE TABLE ballots (
  event_id TEXT NOT NULL REFERENCES events(id),
  participant_id TEXT NOT NULL,
  poll_id TEXT NOT NULL REFERENCES polls(id),
  option_id TEXT NOT NULL,
  receipt_id TEXT NOT NULL UNIQUE,
  generation INTEGER NOT NULL,
  PRIMARY KEY (poll_id, participant_id),
  FOREIGN KEY (event_id, participant_id) REFERENCES participants(event_id, id),
  FOREIGN KEY (poll_id, option_id) REFERENCES options(poll_id, id)
) STRICT;

CREATE TABLE questions (
  event_id TEXT NOT NULL REFERENCES events(id),
  participant_id TEXT NOT NULL,
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'dismissed')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_id, participant_id) REFERENCES participants(event_id, id)
) STRICT;

CREATE INDEX questions_by_event ON questions (event_id, status, created_at);
CREATE INDEX questions_by_author ON questions (event_id, participant_id, created_at);

CREATE TABLE receipts (
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  request_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (event_id, participant_id, operation, request_id),
  FOREIGN KEY (event_id, participant_id) REFERENCES participants(event_id, id)
) STRICT;

CREATE TABLE outbox (
  event_id TEXT NOT NULL REFERENCES events(id),
  version INTEGER NOT NULL,
  public_version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (event_id, version)
) STRICT;
`

// ---------------------------------------------------------------------------
// v2 schema (Go a89a8a6 era) — base + poll extension
// ---------------------------------------------------------------------------

const v2BaseSchema = `
CREATE TABLE installation (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  credential_secret TEXT NOT NULL
) STRICT;

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  code TEXT NOT NULL CHECK (length(code) = 6),
  join_link TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'live', 'closed')),
  revision INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  public_version INTEGER NOT NULL DEFAULT 1,
  moderator_version INTEGER NOT NULL DEFAULT 1,
  display_epoch INTEGER NOT NULL DEFAULT 1,
  moderator_epoch INTEGER NOT NULL DEFAULT 1,
  moderator_until INTEGER NOT NULL,
  create_request TEXT NOT NULL UNIQUE,
  create_digest TEXT NOT NULL,
  created_at TEXT NOT NULL,
  closed_at TEXT
) STRICT;

CREATE TABLE code_reservations (
  code TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE REFERENCES events(id),
  release_at INTEGER
) STRICT;

CREATE TABLE participants (
  event_id TEXT NOT NULL REFERENCES events(id),
  id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  PRIMARY KEY (event_id, id)
) STRICT;

CREATE TABLE questions (
  event_id TEXT NOT NULL REFERENCES events(id),
  participant_id TEXT NOT NULL,
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'dismissed')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_id, participant_id) REFERENCES participants(event_id, id)
) STRICT;

CREATE INDEX questions_by_event ON questions (event_id, status, created_at);
CREATE INDEX questions_by_author ON questions (event_id, participant_id, created_at);

CREATE TABLE receipts (
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  request_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (event_id, participant_id, operation, request_id),
  FOREIGN KEY (event_id, participant_id) REFERENCES participants(event_id, id)
) STRICT;

CREATE TABLE outbox (
  event_id TEXT NOT NULL REFERENCES events(id),
  version INTEGER NOT NULL,
  public_version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (event_id, version)
) STRICT;
`

const v2PollSchema = `
CREATE TABLE polls (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  position INTEGER NOT NULL,
  question TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'multiple_choice', 'checkboxes', 'dropdown', 'yes_no', 'short_text', 'long_text', 'email', 'number', 'date'
  )),
  settings TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings) AND json_type(settings) = 'object'),
  visibility TEXT NOT NULL CHECK (visibility IN ('live', 'after-close', 'never')),
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'open', 'closed')),
  generation INTEGER NOT NULL DEFAULT 0,
  UNIQUE (event_id, position),
  UNIQUE (event_id, id)
) STRICT;

CREATE UNIQUE INDEX one_open_poll ON polls (event_id) WHERE status = 'open';

CREATE TABLE poll_focus (
  event_id TEXT PRIMARY KEY REFERENCES events(id),
  poll_id TEXT NOT NULL,
  FOREIGN KEY (event_id, poll_id) REFERENCES polls(event_id, id)
) STRICT;

CREATE TABLE options (
  poll_id TEXT NOT NULL REFERENCES polls(id),
  id TEXT NOT NULL,
  label TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (poll_id, id),
  UNIQUE (poll_id, position)
) STRICT;

CREATE TABLE ballots (
  event_id TEXT NOT NULL REFERENCES events(id),
  participant_id TEXT NOT NULL,
  poll_id TEXT NOT NULL,
  answer TEXT NOT NULL CHECK (json_valid(answer) AND json_type(answer) != 'null'),
  legacy INTEGER NOT NULL DEFAULT 0 CHECK (legacy IN (0, 1)),
  receipt_id TEXT NOT NULL UNIQUE,
  generation INTEGER NOT NULL,
  PRIMARY KEY (poll_id, participant_id),
  FOREIGN KEY (event_id, participant_id) REFERENCES participants(event_id, id),
  FOREIGN KEY (event_id, poll_id) REFERENCES polls(event_id, id)
) STRICT;
`

// ---------------------------------------------------------------------------
// V1 fixture builder
// ---------------------------------------------------------------------------

// buildV1 creates a closed event with 3 participants, 1 open poll (now closed),
// 2 votes (option A from p1, option B from p2 — p3 did not vote),
// 2 questions (pending, approved), and accepted receipts for each vote.
// Participant 1's vote receipt has a retry record to exercise idempotency.
func buildV1(db *sql.DB) {
	secret := nonce(32)
	exec(db, v1Schema)
	exec(db, "INSERT INTO installation VALUES (1, ?)", secret)
	exec(db, "PRAGMA user_version = 1")

	now := time.Now().UTC()
	eventID := uuidStr()
	code := randomCode()
	joinLink := nonce(32)
	createReq := uuidStr()

	exec(db, `INSERT INTO events
		(id,title,code,join_link,status,revision,version,public_version,
		 display_epoch,moderator_epoch,moderator_until,create_request,create_digest,created_at)
		VALUES (?,?,?,?,'live',4,8,6,1,1,?,?,?,?)`,
		eventID, "Test Event V1", code, joinLink,
		now.Add(24*time.Hour).UnixMilli(), createReq, hashStr("Test Event V1"),
		stamp(now.Add(-2*time.Hour)),
	)
	exec(db, "INSERT INTO code_reservations (code,event_id) VALUES (?,?)", code, eventID)
	exec(db, "INSERT INTO outbox VALUES (?,1,1,'event_created',?,'host',?)", eventID, eventID, stamp(now.Add(-2*time.Hour)))

	// Poll
	pollID := uuidStr()
	exec(db, `INSERT INTO polls (id,event_id,question,visibility,status,generation)
		VALUES (?,?,'Favourite colour?','live','open',2)`, pollID, eventID)

	// Options
	optA, optB, optC := uuidStr(), uuidStr(), uuidStr()
	exec(db, "INSERT INTO options VALUES (?,?,'Red',0)", pollID, optA)
	exec(db, "INSERT INTO options VALUES (?,?,'Blue',1)", pollID, optB)
	exec(db, "INSERT INTO options VALUES (?,?,'Green',2)", pollID, optC)

	// Participants
	tok1, tok2, tok3 := nonce(32), nonce(32), nonce(32)
	p1, p2, p3 := uuidStr(), uuidStr(), uuidStr()
	exec(db, "INSERT INTO participants VALUES (?,?,?)", eventID, p1, hashStr(tok1))
	exec(db, "INSERT INTO participants VALUES (?,?,?)", eventID, p2, hashStr(tok2))
	exec(db, "INSERT INTO participants VALUES (?,?,?)", eventID, p3, hashStr(tok3))

	// Votes — p1 → Red, p2 → Blue, p3 no vote
	r1, r2 := uuidStr(), uuidStr()
	exec(db, `INSERT INTO ballots (event_id,participant_id,poll_id,option_id,receipt_id,generation)
		VALUES (?,?,?,?,?,2)`, eventID, p1, pollID, optA, r1)
	exec(db, `INSERT INTO ballots (event_id,participant_id,poll_id,option_id,receipt_id,generation)
		VALUES (?,?,?,?,?,2)`, eventID, p2, pollID, optB, r2)

	// Outbox entries for votes
	exec(db, "INSERT INTO outbox VALUES (?,2,1,'vote_accepted',?,'participant',?)", eventID, pollID, stamp(now.Add(-90*time.Minute)))
	exec(db, "INSERT INTO outbox VALUES (?,3,2,'vote_accepted',?,'participant',?)", eventID, pollID, stamp(now.Add(-85*time.Minute)))

	// Vote receipts (operation="vote")
	req1, req2 := uuidStr(), uuidStr()
	digest1 := hashStr(encodeJSON([]any{optA, 2}))
	digest2 := hashStr(encodeJSON([]any{optB, 2}))
	receiptPayload1 := encodeJSON(map[string]any{"id": r1, "status": "accepted", "generation": 2, "optionId": optA})
	receiptPayload2 := encodeJSON(map[string]any{"id": r2, "status": "accepted", "generation": 2, "optionId": optB})
	exec(db, "INSERT INTO receipts VALUES (?,?,?,?,?,?)", eventID, p1, "vote", req1, digest1, receiptPayload1)
	exec(db, "INSERT INTO receipts VALUES (?,?,?,?,?,?)", eventID, p2, "vote", req2, digest2, receiptPayload2)

	// Retry record for p1 (same request_id, same digest — idempotent replay)
	// In practice the client retried with the same requestId — the receipt row
	// already exists so the domain handler returns the cached payload directly.
	// We record a second receipt row for a different requestId to exercise the
	// "same participant, different request" path.
	req1b := uuidStr()
	exec(db, "INSERT INTO receipts VALUES (?,?,?,?,?,?)", eventID, p1, "vote", req1b, digest1, receiptPayload1)

	// Questions — p1 pending, p2 approved
	q1, q2 := uuidStr(), uuidStr()
	exec(db, `INSERT INTO questions (event_id,participant_id,id,text,status,created_at)
		VALUES (?,?,?,?,'pending',?)`, eventID, p1, q1, "What is your approach to X?", stamp(now.Add(-60*time.Minute)))
	exec(db, `INSERT INTO questions (event_id,participant_id,id,text,status,created_at)
		VALUES (?,?,?,?,'approved',?)`, eventID, p2, q2, "Can you elaborate on Y?", stamp(now.Add(-55*time.Minute)))

	// Outbox for questions
	exec(db, "INSERT INTO outbox VALUES (?,4,3,'question_received',?,'participant',?)", eventID, q1, stamp(now.Add(-60*time.Minute)))
	exec(db, "INSERT INTO outbox VALUES (?,5,3,'approve_question',?,'moderator',?)", eventID, q2, stamp(now.Add(-55*time.Minute)))
	exec(db, "INSERT INTO outbox VALUES (?,6,4,'question_received',?,'participant',?)", eventID, q2, stamp(now.Add(-54*time.Minute)))
	exec(db, "INSERT INTO outbox VALUES (?,7,5,'approve_question',?,'moderator',?)", eventID, q2, stamp(now.Add(-53*time.Minute)))
	exec(db, "INSERT INTO outbox VALUES (?,8,6,'open_poll',?,'host',?)", eventID, pollID, stamp(now.Add(-2*time.Hour)))

	fmt.Println("V1 fixture written:")
	printCounts(db, []string{"events", "polls", "options", "participants", "ballots", "questions", "receipts", "outbox"})
}

// ---------------------------------------------------------------------------
// V2 fixture builder (closed event with multi-poll + typed answers)
// ---------------------------------------------------------------------------

func buildV2(db *sql.DB) {
	secret := nonce(32)
	exec(db, v2BaseSchema)
	exec(db, v2PollSchema)
	exec(db, "INSERT INTO installation VALUES (1, ?)", secret)
	exec(db, "PRAGMA user_version = 2")

	now := time.Now().UTC()
	eventID := uuidStr()
	code := randomCode()
	joinLink := nonce(32)

	// Closed event
	exec(db, `INSERT INTO events
		(id,title,code,join_link,status,revision,version,public_version,moderator_version,
		 display_epoch,moderator_epoch,moderator_until,create_request,create_digest,created_at,closed_at)
		VALUES (?,?,?,?,'closed',6,12,8,10,1,1,?,?,?,?,?)`,
		eventID, "Test Event V2", code, joinLink,
		now.Add(-1*time.Hour).UnixMilli(), // already expired moderator credential
		uuidStr(), hashStr("Test Event V2"),
		stamp(now.Add(-3*time.Hour)),
		stamp(now.Add(-30*time.Minute)),
	)
	exec(db, "INSERT INTO code_reservations (code,event_id,release_at) VALUES (?,?,?)",
		code, eventID, now.Add(15*time.Minute).UnixMilli())

	// Poll 1: closed multiple-choice (was the active poll)
	poll1 := uuidStr()
	exec(db, `INSERT INTO polls (id,event_id,position,question,type,settings,visibility,status,generation)
		VALUES (?,?,0,'Favourite colour?','multiple_choice','{}','live','closed',3)`, poll1, eventID)
	opt1A, opt1B, opt1C := uuidStr(), uuidStr(), uuidStr()
	exec(db, "INSERT INTO options VALUES (?,?,'Red',0)", poll1, opt1A)
	exec(db, "INSERT INTO options VALUES (?,?,'Blue',1)", poll1, opt1B)
	exec(db, "INSERT INTO options VALUES (?,?,'Green',2)", poll1, opt1C)

	// Poll 2: closed yes_no
	poll2 := uuidStr()
	exec(db, `INSERT INTO polls (id,event_id,position,question,type,settings,visibility,status,generation)
		VALUES (?,?,1,'Was this useful?','yes_no','{}','after-close','closed',1)`, poll2, eventID)

	// Poll 3: ready (prepared but never opened)
	poll3 := uuidStr()
	exec(db, `INSERT INTO polls (id,event_id,position,question,type,settings,visibility,status,generation)
		VALUES (?,?,2,'Rate 1-10','number','{}','live','ready',0)`, poll3, eventID)

	// poll_focus — last open poll was poll1
	exec(db, "INSERT INTO poll_focus VALUES (?,?)", eventID, poll1)

	// Participants
	tok1, tok2, tok3 := nonce(32), nonce(32), nonce(32)
	p1, p2, p3 := uuidStr(), uuidStr(), uuidStr()
	exec(db, "INSERT INTO participants VALUES (?,?,?)", eventID, p1, hashStr(tok1))
	exec(db, "INSERT INTO participants VALUES (?,?,?)", eventID, p2, hashStr(tok2))
	exec(db, "INSERT INTO participants VALUES (?,?,?)", eventID, p3, hashStr(tok3))

	// Votes on poll1 (all 3 participants)
	r1 := uuidStr()
	r2 := uuidStr()
	r3 := uuidStr()
	exec(db, `INSERT INTO ballots (event_id,participant_id,poll_id,answer,legacy,receipt_id,generation)
		VALUES (?,?,?,?,0,?,3)`, eventID, p1, poll1, encodeJSON(opt1A), r1)
	exec(db, `INSERT INTO ballots (event_id,participant_id,poll_id,answer,legacy,receipt_id,generation)
		VALUES (?,?,?,?,0,?,3)`, eventID, p2, poll1, encodeJSON(opt1B), r2)
	exec(db, `INSERT INTO ballots (event_id,participant_id,poll_id,answer,legacy,receipt_id,generation)
		VALUES (?,?,?,?,0,?,3)`, eventID, p3, poll1, encodeJSON(opt1A), r3)

	// Votes on poll2 (2 participants)
	r4, r5 := uuidStr(), uuidStr()
	exec(db, `INSERT INTO ballots (event_id,participant_id,poll_id,answer,legacy,receipt_id,generation)
		VALUES (?,?,?,?,0,?,1)`, eventID, p1, poll2, "true", r4)
	exec(db, `INSERT INTO ballots (event_id,participant_id,poll_id,answer,legacy,receipt_id,generation)
		VALUES (?,?,?,?,0,?,1)`, eventID, p2, poll2, "false", r5)

	// Legacy ballot (p1 on poll1 from a pre-upgrade attempt — same participant
	// same poll, so this represents the receipt format, not an extra row; use a
	// separate receipt row to exercise legacy format preservation)
	legacyReceiptID := uuidStr()
	legacyDigest := hashStr(encodeJSON([]any{opt1A, int64(3)}))
	legacyPayload := encodeJSON(map[string]any{"id": legacyReceiptID, "status": "accepted", "generation": int64(3), "optionId": opt1A})
	exec(db, "INSERT INTO receipts VALUES (?,?,?,?,?,?)", eventID, p1, "vote", uuidStr(), legacyDigest, legacyPayload)

	// Normal vote receipts for p2, p3 on poll1
	exec(db, "INSERT INTO receipts VALUES (?,?,?,?,?,?)", eventID, p2, "vote", uuidStr(),
		hashStr(encodeJSON([]any{poll1, int64(3), opt1B})),
		encodeJSON(map[string]any{"id": r2, "status": "accepted", "generation": int64(3), "pollId": poll1, "answer": opt1B}))
	exec(db, "INSERT INTO receipts VALUES (?,?,?,?,?,?)", eventID, p3, "vote", uuidStr(),
		hashStr(encodeJSON([]any{poll1, int64(3), opt1A})),
		encodeJSON(map[string]any{"id": r3, "status": "accepted", "generation": int64(3), "pollId": poll1, "answer": opt1A}))

	// Questions
	q1, q2 := uuidStr(), uuidStr()
	exec(db, `INSERT INTO questions (event_id,participant_id,id,text,status,created_at)
		VALUES (?,?,?,?,'pending',?)`, eventID, p1, q1, "What about Z?", stamp(now.Add(-2*time.Hour)))
	exec(db, `INSERT INTO questions (event_id,participant_id,id,text,status,created_at)
		VALUES (?,?,?,?,'approved',?)`, eventID, p2, q2, "Great talk!", stamp(now.Add(-100*time.Minute)))

	// Outbox — (event_id, version) PK; version monotonically increasing.
	// public_version advances on participant-visible events only (live-visibility
	// votes, approved/dismissed questions). Non-public events keep the same
	// public_version as the previous row.
	// Columns: version, public_version, kind, resource, role, created_at.
	for _, row := range [][]any{
		{1, 1, "event_created", eventID, "host", stamp(now.Add(-3 * time.Hour))},
		{2, 1, "open_poll", poll1, "host", stamp(now.Add(-150 * time.Minute))},
		{3, 2, "vote_accepted", poll1, "participant", stamp(now.Add(-140 * time.Minute))},
		{4, 3, "vote_accepted", poll1, "participant", stamp(now.Add(-138 * time.Minute))},
		{5, 4, "vote_accepted", poll1, "participant", stamp(now.Add(-135 * time.Minute))},
		{6, 4, "open_poll", poll2, "host", stamp(now.Add(-120 * time.Minute))},
		{7, 4, "vote_accepted", poll2, "participant", stamp(now.Add(-115 * time.Minute))},
		{8, 4, "vote_accepted", poll2, "participant", stamp(now.Add(-110 * time.Minute))},
		{9, 4, "question_received", q1, "participant", stamp(now.Add(-2 * time.Hour))},
		{10, 5, "approve_question", q2, "moderator", stamp(now.Add(-100 * time.Minute))},
		{11, 5, "close_poll", poll2, "host", stamp(now.Add(-60 * time.Minute))},
		{12, 5, "close_event", eventID, "host", stamp(now.Add(-30 * time.Minute))},
	} {
		exec(db, "INSERT INTO outbox VALUES (?,?,?,?,?,?,?)", eventID, row[0], row[1], row[2], row[3], row[4], row[5])
	}

	fmt.Println("V2 fixture written:")
	printCounts(db, []string{"events", "polls", "options", "poll_focus", "participants", "ballots", "questions", "receipts", "outbox"})
}

// ---------------------------------------------------------------------------
// Live event fixture (v2 schema, event currently live / mid-vote)
// ---------------------------------------------------------------------------

func buildLiveEvent(db *sql.DB) {
	secret := nonce(32)
	exec(db, v2BaseSchema)
	exec(db, v2PollSchema)
	exec(db, "INSERT INTO installation VALUES (1, ?)", secret)
	exec(db, "PRAGMA user_version = 2")

	now := time.Now().UTC()
	eventID := uuidStr()
	code := randomCode()
	joinLink := nonce(32)

	// Live event — poll is open, votes mid-flight
	exec(db, `INSERT INTO events
		(id,title,code,join_link,status,revision,version,public_version,moderator_version,
		 display_epoch,moderator_epoch,moderator_until,create_request,create_digest,created_at)
		VALUES (?,?,?,?,'live',3,5,4,4,1,2,?,?,?,?)`,
		eventID, "Live Event Fixture", code, joinLink,
		now.Add(22*time.Hour).UnixMilli(),
		uuidStr(), hashStr("Live Event Fixture"),
		stamp(now.Add(-30*time.Minute)),
	)
	exec(db, "INSERT INTO code_reservations (code,event_id) VALUES (?,?)", code, eventID)

	// Poll 1: open (currently receiving votes), generation=1
	poll1 := uuidStr()
	exec(db, `INSERT INTO polls (id,event_id,position,question,type,settings,visibility,status,generation)
		VALUES (?,?,0,'Pick a number','number','{}','live','open',1)`, poll1, eventID)

	// Poll 2: ready (prepared, not yet opened)
	poll2 := uuidStr()
	exec(db, `INSERT INTO polls (id,event_id,position,question,type,settings,visibility,status,generation)
		VALUES (?,?,1,'Short answer','short_text','{"maxLength":200}','never','ready',0)`, poll2, eventID)

	// poll_focus points at the open poll
	exec(db, "INSERT INTO poll_focus VALUES (?,?)", eventID, poll1)

	// Participants — 4 of them
	participants := make([]string, 4)
	tokens := make([]string, 4)
	for i := range participants {
		participants[i] = uuidStr()
		tokens[i] = nonce(32)
		exec(db, "INSERT INTO participants VALUES (?,?,?)", eventID, participants[i], hashStr(tokens[i]))
	}

	// 2 votes already in (p0 and p1), p2 and p3 mid-flight (no ballot yet)
	r0, r1 := uuidStr(), uuidStr()
	exec(db, `INSERT INTO ballots (event_id,participant_id,poll_id,answer,legacy,receipt_id,generation)
		VALUES (?,?,?,'7.0',0,?,1)`, eventID, participants[0], poll1, r0)
	exec(db, `INSERT INTO ballots (event_id,participant_id,poll_id,answer,legacy,receipt_id,generation)
		VALUES (?,?,?,'3.5',0,?,1)`, eventID, participants[1], poll1, r1)

	// Receipts for the two accepted votes
	exec(db, "INSERT INTO receipts VALUES (?,?,?,?,?,?)", eventID, participants[0], "vote", uuidStr(),
		hashStr(encodeJSON([]any{poll1, int64(1), 7.0})),
		encodeJSON(map[string]any{"id": r0, "status": "accepted", "generation": int64(1), "pollId": poll1, "answer": 7.0}))
	exec(db, "INSERT INTO receipts VALUES (?,?,?,?,?,?)", eventID, participants[1], "vote", uuidStr(),
		hashStr(encodeJSON([]any{poll1, int64(1), 3.5})),
		encodeJSON(map[string]any{"id": r1, "status": "accepted", "generation": int64(1), "pollId": poll1, "answer": 3.5}))

	// Pre-upgrade receipt: participant[2] voted on a previous opening (generation=1)
	// using the legacy format. A replay must survive a change in the focused poll.
	legacyOptID := uuidStr() // hypothetical legacy option that no longer exists
	preUpgradeReceiptID := uuidStr()
	exec(db, "INSERT INTO receipts VALUES (?,?,?,?,?,?)", eventID, participants[2], "vote", uuidStr(),
		hashStr(encodeJSON([]any{legacyOptID, int64(1)})), // legacy digest format: (optionId, generation)
		encodeJSON(map[string]any{
			"id": preUpgradeReceiptID, "status": "accepted", "generation": int64(1),
			"optionId": legacyOptID, // legacy receipt format preserved
		}))

	// 1 question (approved)
	q1 := uuidStr()
	exec(db, `INSERT INTO questions (event_id,participant_id,id,text,status,created_at)
		VALUES (?,?,?,?,'approved',?)`, eventID, participants[3], q1, "How do you handle edge cases?", stamp(now.Add(-10*time.Minute)))

	// Outbox
	outboxRows := [][]any{
		{1, 1, "event_created", eventID, "host", stamp(now.Add(-30 * time.Minute))},
		{2, 1, "revoke_moderator", eventID, "host", stamp(now.Add(-25 * time.Minute))},
		{3, 1, "open_poll", poll1, "host", stamp(now.Add(-20 * time.Minute))},
		{4, 2, "vote_accepted", poll1, "participant", stamp(now.Add(-15 * time.Minute))},
		{5, 3, "vote_accepted", poll1, "participant", stamp(now.Add(-12 * time.Minute))},
	}
	for _, row := range outboxRows {
		exec(db, "INSERT INTO outbox VALUES (?,?,?,?,?,?,?)", eventID, row[0], row[1], row[2], row[3], row[4], row[5])
	}

	fmt.Println("Live event fixture written:")
	printCounts(db, []string{"events", "polls", "options", "poll_focus", "participants", "ballots", "questions", "receipts", "outbox"})
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

func printCounts(db *sql.DB, tables []string) {
	for _, t := range tables {
		var n int
		row := db.QueryRow("SELECT count(*) FROM " + t)
		must(row.Scan(&n))
		fmt.Printf("  %-20s %d row(s)\n", t, n)
	}
}

func main() {
	_, file, _, _ := runtime.Caller(0)
	dir := filepath.Dir(file)

	type fixture struct {
		path    string
		builder func(*sql.DB)
	}
	fixtures := []fixture{
		{filepath.Join(dir, "v1_fixture.sqlite"), buildV1},
		{filepath.Join(dir, "v2_fixture.sqlite"), buildV2},
		{filepath.Join(dir, "live_event_fixture.sqlite"), buildLiveEvent},
	}

	for _, f := range fixtures {
		fmt.Printf("\n=== %s ===\n", filepath.Base(f.path))
		db := openDB(f.path)
		f.builder(db)
		must(db.Close())
	}

	fmt.Println("\nAll fixtures written successfully.")
}
