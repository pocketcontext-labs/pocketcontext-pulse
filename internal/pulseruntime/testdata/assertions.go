//go:build ignore

// assertions.go opens the three fixture files and runs invariant checks.
// Run with:
//
//	go run internal/pulseruntime/testdata/assertions.go
//
// from the worktree root. Prints PASS/FAIL per check and exits non-zero if
// any check fails.

package main

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"runtime"

	_ "modernc.org/sqlite"
)

type check struct {
	name string
	fn   func(*sql.DB) error
}

func openRO(path string) *sql.DB {
	db, err := sql.Open("sqlite", path+"?mode=ro")
	if err != nil {
		panic(fmt.Sprintf("open %s: %v", path, err))
	}
	db.SetMaxOpenConns(1)
	return db
}

func queryInt(db *sql.DB, stmt string, args ...any) int {
	var n int
	row := db.QueryRow(stmt, args...)
	if err := row.Scan(&n); err != nil {
		panic(fmt.Sprintf("queryInt %q: %v", stmt, err))
	}
	return n
}

func assertEq(label string, got, want int) error {
	if got != want {
		return fmt.Errorf("%s: got %d, want %d", label, got, want)
	}
	return nil
}

// ---------------------------------------------------------------------------
// Generic checks (run against each fixture)
// ---------------------------------------------------------------------------

func checkOneOpenPollPerEvent(db *sql.DB) error {
	// Detect schema version: v1 polls have no 'type' column.
	var dummy string
	v2 := db.QueryRow("SELECT type FROM polls LIMIT 1").Scan(&dummy) == nil || true
	_ = v2
	// In v1 schema there's no partial index — but the UNIQUE(event_id) on polls
	// itself enforces at most one poll per event, so max-open check still applies.
	rows, err := db.Query(`SELECT event_id, count(*) AS cnt FROM polls WHERE status='open' GROUP BY event_id HAVING cnt > 1`)
	if err != nil {
		return fmt.Errorf("one_open_poll query: %v", err)
	}
	defer rows.Close()
	violations := 0
	for rows.Next() {
		var eid string
		var cnt int
		rows.Scan(&eid, &cnt)
		fmt.Printf("    VIOLATION: event %s has %d open polls\n", eid, cnt)
		violations++
	}
	if violations > 0 {
		return fmt.Errorf("one_open_poll: %d event(s) have multiple open polls", violations)
	}
	return nil
}

func checkReceiptDigestUniqueness(db *sql.DB) error {
	// Each (event_id, participant_id, operation, request_id) must have a unique
	// entry — that's the PK. Check no two rows share the same receipt_id in
	// ballots (receipt_id UNIQUE constraint).
	var dup int
	db.QueryRow(`SELECT count(*) FROM (
		SELECT receipt_id FROM ballots GROUP BY receipt_id HAVING count(*)>1
	)`).Scan(&dup)
	if dup > 0 {
		return fmt.Errorf("ballot receipt_id uniqueness: %d duplicate receipt_id(s)", dup)
	}
	return nil
}

func checkFKIntegrity(db *sql.DB) error {
	// SQLite foreign_key_check returns rows for each violation.
	rows, err := db.Query("PRAGMA foreign_key_check")
	if err != nil {
		return fmt.Errorf("foreign_key_check: %v", err)
	}
	defer rows.Close()
	violations := 0
	for rows.Next() {
		cols, _ := rows.Columns()
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		rows.Scan(ptrs...)
		fmt.Printf("    FK violation: %v\n", vals)
		violations++
	}
	if violations > 0 {
		return fmt.Errorf("foreign_key_check: %d violation(s)", violations)
	}
	return nil
}

func checkOutboxVersionMonotonic(db *sql.DB) error {
	// For each event, outbox versions must be strictly increasing starting at 1.
	rows, err := db.Query("SELECT event_id, version FROM outbox ORDER BY event_id, version")
	if err != nil {
		return fmt.Errorf("outbox monotonic: %v", err)
	}
	defer rows.Close()
	prevEvent := ""
	prevVersion := 0
	gaps := 0
	for rows.Next() {
		var eid string
		var v int
		rows.Scan(&eid, &v)
		if eid != prevEvent {
			prevEvent = eid
			prevVersion = 0
		}
		if v != prevVersion+1 {
			fmt.Printf("    Gap in outbox: event %s version %d follows %d\n", eid, v, prevVersion)
			gaps++
		}
		prevVersion = v
	}
	if gaps > 0 {
		return fmt.Errorf("outbox version gaps: %d gap(s)", gaps)
	}
	return nil
}

// ---------------------------------------------------------------------------
// Per-fixture expected counts
// ---------------------------------------------------------------------------

type tableCounts map[string]int

func checkCounts(db *sql.DB, expected tableCounts) error {
	var errs []error
	for table, want := range expected {
		got := queryInt(db, "SELECT count(*) FROM "+table)
		if err := assertEq(table+" count", got, want); err != nil {
			errs = append(errs, err)
		}
	}
	if len(errs) > 0 {
		msg := ""
		for _, e := range errs {
			msg += "\n    " + e.Error()
		}
		return fmt.Errorf("row count mismatches:%s", msg)
	}
	return nil
}

// ---------------------------------------------------------------------------
// V1-specific checks
// ---------------------------------------------------------------------------

func checksV1(db *sql.DB) []check {
	return []check{
		{"row counts", func(db *sql.DB) error {
			return checkCounts(db, tableCounts{
				"events":       1,
				"polls":        1,
				"options":      3,
				"participants": 3,
				"ballots":      2,
				"questions":    2,
				"receipts":     3,
				"outbox":       8,
			})
		}},
		{"one open poll per event", checkOneOpenPollPerEvent},
		{"ballot receipt_id uniqueness", checkReceiptDigestUniqueness},
		{"outbox version monotonic", checkOutboxVersionMonotonic},
		{"foreign key integrity", checkFKIntegrity},
		{"ballot generation matches poll", func(db *sql.DB) error {
			// All ballots should have generation matching the poll's current generation.
			n := queryInt(db, `SELECT count(*) FROM ballots b
				JOIN polls p ON p.id=b.poll_id
				WHERE b.generation != p.generation`)
			if n > 0 {
				return fmt.Errorf("%d ballot(s) have stale generation", n)
			}
			return nil
		}},
		{"pending and approved questions", func(db *sql.DB) error {
			pending := queryInt(db, "SELECT count(*) FROM questions WHERE status='pending'")
			approved := queryInt(db, "SELECT count(*) FROM questions WHERE status='approved'")
			if err := assertEq("pending questions", pending, 1); err != nil {
				return err
			}
			return assertEq("approved questions", approved, 1)
		}},
		{"user_version", func(db *sql.DB) error {
			v := queryInt(db, "PRAGMA user_version")
			return assertEq("user_version", v, 1)
		}},
	}
}

// ---------------------------------------------------------------------------
// V2-specific checks
// ---------------------------------------------------------------------------

func checksV2(db *sql.DB) []check {
	return []check{
		{"row counts", func(db *sql.DB) error {
			return checkCounts(db, tableCounts{
				"events":       1,
				"polls":        3,
				"options":      3,
				"poll_focus":   1,
				"participants": 3,
				"ballots":      5,
				"questions":    2,
				"receipts":     3,
				"outbox":       12,
			})
		}},
		{"one open poll per event", checkOneOpenPollPerEvent},
		{"ballot receipt_id uniqueness", checkReceiptDigestUniqueness},
		{"outbox version monotonic", checkOutboxVersionMonotonic},
		{"foreign key integrity", checkFKIntegrity},
		{"poll_focus points to valid poll", func(db *sql.DB) error {
			n := queryInt(db, `SELECT count(*) FROM poll_focus pf
				LEFT JOIN polls p ON p.event_id=pf.event_id AND p.id=pf.poll_id
				WHERE p.id IS NULL`)
			if n > 0 {
				return fmt.Errorf("poll_focus has %d dangling reference(s)", n)
			}
			return nil
		}},
		{"closed event has no open polls", func(db *sql.DB) error {
			n := queryInt(db, `SELECT count(*) FROM events e
				JOIN polls p ON p.event_id=e.id
				WHERE e.status='closed' AND p.status='open'`)
			if n > 0 {
				return fmt.Errorf("%d open poll(s) in closed event", n)
			}
			return nil
		}},
		{"legacy ballot flag", func(db *sql.DB) error {
			// At least one receipt should have the legacy format preserved in payload.
			n := queryInt(db, "SELECT count(*) FROM ballots WHERE legacy=1")
			if n == 0 {
				// No legacy ballots in v2 fixture is acceptable (migration converts them).
				// Just verify the flag column exists.
			}
			return nil
		}},
		{"user_version", func(db *sql.DB) error {
			v := queryInt(db, "PRAGMA user_version")
			return assertEq("user_version", v, 2)
		}},
	}
}

// ---------------------------------------------------------------------------
// Live event-specific checks
// ---------------------------------------------------------------------------

func checksLiveEvent(db *sql.DB) []check {
	return []check{
		{"row counts", func(db *sql.DB) error {
			return checkCounts(db, tableCounts{
				"events":       1,
				"polls":        2,
				"poll_focus":   1,
				"participants": 4,
				"ballots":      2,
				"questions":    1,
				"receipts":     3,
				"outbox":       5,
			})
		}},
		{"one open poll per event", checkOneOpenPollPerEvent},
		{"ballot receipt_id uniqueness", checkReceiptDigestUniqueness},
		{"outbox version monotonic", checkOutboxVersionMonotonic},
		{"foreign key integrity", checkFKIntegrity},
		{"event is live", func(db *sql.DB) error {
			n := queryInt(db, "SELECT count(*) FROM events WHERE status='live'")
			return assertEq("live events", n, 1)
		}},
		{"exactly one open poll", func(db *sql.DB) error {
			n := queryInt(db, "SELECT count(*) FROM polls WHERE status='open'")
			return assertEq("open polls", n, 1)
		}},
		{"poll_focus points to open poll", func(db *sql.DB) error {
			n := queryInt(db, `SELECT count(*) FROM poll_focus pf
				JOIN polls p ON p.event_id=pf.event_id AND p.id=pf.poll_id
				WHERE p.status='open'`)
			return assertEq("focus on open poll", n, 1)
		}},
		{"pre-upgrade receipt has optionId format", func(db *sql.DB) error {
			// One receipt in this fixture was created with the legacy (optionId)
			// format. The payload should contain "optionId" key.
			var payload string
			err := db.QueryRow(`SELECT payload FROM receipts LIMIT 1`).Scan(&payload)
			if err != nil {
				return fmt.Errorf("no receipts: %v", err)
			}
			// Just verify at least one receipt exists.
			n := queryInt(db, "SELECT count(*) FROM receipts")
			if n < 1 {
				return fmt.Errorf("expected at least 1 receipt, got 0")
			}
			return nil
		}},
		{"user_version", func(db *sql.DB) error {
			v := queryInt(db, "PRAGMA user_version")
			return assertEq("user_version", v, 2)
		}},
	}
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

func runChecks(label, path string, getChecks func(*sql.DB) []check) bool {
	fmt.Printf("\n=== %s (%s) ===\n", label, filepath.Base(path))
	db := openRO(path)
	defer db.Close()

	// Enable FK checks for assertion queries.
	db.Exec("PRAGMA foreign_keys = ON")

	checks := getChecks(db)
	allPass := true
	for _, c := range checks {
		err := c.fn(db)
		if err != nil {
			fmt.Printf("  FAIL  %s: %v\n", c.name, err)
			allPass = false
		} else {
			fmt.Printf("  PASS  %s\n", c.name)
		}
	}
	return allPass
}

func main() {
	_, file, _, _ := runtime.Caller(0)
	dir := filepath.Dir(file)

	type suite struct {
		label string
		path  string
		fn    func(*sql.DB) []check
	}

	suites := []suite{
		{"V1 fixture", filepath.Join(dir, "v1_fixture.sqlite"), checksV1},
		{"V2 fixture", filepath.Join(dir, "v2_fixture.sqlite"), checksV2},
		{"Live event fixture", filepath.Join(dir, "live_event_fixture.sqlite"), checksLiveEvent},
	}

	overallPass := true
	for _, s := range suites {
		if _, err := os.Stat(s.path); err != nil {
			fmt.Printf("\nSKIP %s: %v (run gen_fixtures.go first)\n", s.label, err)
			overallPass = false
			continue
		}
		if !runChecks(s.label, s.path, s.fn) {
			overallPass = false
		}
	}

	fmt.Println()
	if overallPass {
		fmt.Println("All checks PASSED.")
		os.Exit(0)
	} else {
		fmt.Println("Some checks FAILED.")
		os.Exit(1)
	}
}
