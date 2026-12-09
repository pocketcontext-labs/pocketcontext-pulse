package pulseruntime

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	_ "ganigeorgiev.com/pocketbase/pocketbase/migrations"
	"github.com/pocketcontext-labs/pocketcontext-core/database"
)

func testProject(t *testing.T, onChange func()) (*Store, *database.Controller, string) {
	t.Helper()
	dir := t.TempDir()
	controller, err := database.NewController(dir)
	requireOK(t, err)
	app := core.NewBaseApp(core.BaseAppConfig{DataDir: dir, DBConnect: controller.Connect})
	requireOK(t, app.Bootstrap())
	t.Cleanup(func() { requireOK(t, app.ResetBootstrapState()) })
	requireOK(t, app.RunAppMigrations())
	return NewStore(app, onChange), controller, filepath.Join(dir, "data.db")
}

func requireOK(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func copyLegacyFixture(t *testing.T, name string) (string, []byte) {
	t.Helper()
	contents, err := os.ReadFile(filepath.Join("testdata", name))
	requireOK(t, err)
	path := filepath.Join(t.TempDir(), name)
	requireOK(t, os.WriteFile(path, contents, 0600))
	return path, contents
}

func TestImportLegacySnapshots(t *testing.T) {
	for _, name := range []string{"v1_fixture.sqlite", "v2_fixture.sqlite", "live_event_fixture.sqlite"} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			changes := 0
			dest, _, target := testProject(t, func() { changes++ })
			source, before := copyLegacyFixture(t, name)
			requireOK(t, ImportLegacy(ctx, source, dest))
			requireOK(t, VerifyLegacyImport(ctx, source, target))
			requireOK(t, ImportLegacy(ctx, source, dest))
			if changes != 1 {
				t.Fatalf("write-back notifications = %d, want 1", changes)
			}
			after, err := os.ReadFile(source)
			requireOK(t, err)
			if !bytes.Equal(before, after) {
				t.Fatal("legacy database was modified")
			}
			if name != "v1_fixture.sqlite" {
				unrelated, _ := copyLegacyFixture(t, "v1_fixture.sqlite")
				if err := ImportLegacy(ctx, unrelated, dest); err == nil || !strings.Contains(err.Error(), "different Pulse snapshot") {
					t.Fatalf("unrelated import error = %v", err)
				}
			}

			if name == "v2_fixture.sqlite" {
				requireOK(t, dest.Read(ctx, func(q *Query) error {
					id := str(q.one("SELECT id FROM pulse_events")["id"])
					if report := q.Report(id); !strings.Contains(report, "event,poll_id,poll,type,answer,responses") || !strings.Contains(report, "Was this useful?") {
						t.Fatalf("unexpected CSV export: %s", report)
					}
					return nil
				}))
				return
			}
			// A receipt is replayed with its original request id and payload,
			// even when the current focus belongs to a different poll.
			requireOK(t, dest.Transaction(ctx, func(q *Query) error {
				row := q.one(`SELECT event_id,participant_id,request_id,payload FROM pulse_receipts
					WHERE operation='vote' AND json_type(payload,'$.optionId')='text' LIMIT 1`)
				var want object
				if err := json.Unmarshal([]byte(str(row["payload"])), &want); err != nil {
					return err
				}
				got := q.Vote(str(row["event_id"]), str(row["participant_id"]), object{
					"requestId": row["request_id"], "generation": want["generation"], "optionId": want["optionId"],
				})
				if encode(got) != encode(want) {
					t.Fatalf("replayed receipt = %s, want %s", encode(got), encode(want))
				}
				return nil
			}))
			if changes != 1 {
				t.Fatal("receipt replay rewrote storage")
			}
		})
	}
}

func TestImportRollbackAndWAL(t *testing.T) {
	ctx := context.Background()
	snapshot := "testdata/v1_fixture.sqlite"
	source := filepath.Join(t.TempDir(), "Pulse #source?.sqlite")
	contents, err := os.ReadFile(snapshot)
	requireOK(t, err)
	requireOK(t, os.WriteFile(source, contents, 0600))

	// Keep the writer open so the new title and participant hash are only in
	// the WAL. Opening the source read-only must still see both changes.
	legacy, err := openSQLite(source, "rw")
	requireOK(t, err)
	defer legacy.Close()
	token := nonce(32)
	_, err = legacy.Exec(`PRAGMA journal_mode=WAL;
		UPDATE events SET title='WAL title',moderator_until=?;
		UPDATE participants SET token_hash=? WHERE id=(SELECT id FROM participants LIMIT 1)`, time.Now().Add(time.Hour).UnixMilli(), hash(token))
	requireOK(t, err)

	changes := 0
	dest, _, path := testProject(t, func() { changes++ })
	_, err = dest.app.DB().NewQuery(`CREATE TRIGGER interrupt_import BEFORE INSERT ON pulse_outbox
		BEGIN SELECT RAISE(ABORT,'forced interruption'); END`).Execute()
	requireOK(t, err)
	if err := ImportLegacy(ctx, source, dest); err == nil || !strings.Contains(err.Error(), "forced interruption") {
		t.Fatalf("expected forced interruption, got %v", err)
	}
	requireOK(t, dest.Read(ctx, func(q *Query) error {
		if len(q.ListEvents()) != 0 || q.one("SELECT 1 FROM pulse_legacy_import") != nil || changes != 0 {
			t.Fatal("failed import left product data or scheduled write-back")
		}
		return nil
	}))
	_, err = dest.app.DB().NewQuery("DROP TRIGGER interrupt_import").Execute()
	requireOK(t, err)
	requireOK(t, ImportLegacy(ctx, source, dest))
	requireOK(t, VerifyLegacyImport(ctx, source, path))
	requireOK(t, dest.Read(ctx, func(q *Query) error {
		events := q.ListEvents()
		id := str(events[0]["id"])
		if events[0]["title"] != "WAL title" {
			t.Fatalf("import missed committed WAL content: %v", events)
		}
		if _, ok := q.AuthorizeEvent(id, "participant", token); !ok {
			t.Fatal("legacy participant token lost")
		}
		var secret string
		var display, moderator int64
		var link string
		requireOK(t, legacy.QueryRow("SELECT credential_secret,display_epoch,moderator_epoch,join_link FROM installation,events").Scan(&secret, &display, &moderator, &link))
		for _, scope := range []struct {
			role  string
			epoch int64
		}{{"display", display}, {"moderator", moderator}} {
			credential := sign([]byte(secret), id+":"+scope.role+":"+encode(scope.epoch))
			if _, ok := q.AuthorizeEvent(id, scope.role, credential); !ok {
				t.Fatalf("legacy %s token lost", scope.role)
			}
		}
		if q.event(id)["join_link"] != link {
			t.Fatal("legacy join link changed")
		}
		return nil
	}))
}

func TestGuardedTransactionsAndPortableScrub(t *testing.T) {
	ctx := context.Background()
	changes := 0
	dest, controller, path := testProject(t, func() { changes++ })
	errAbort := errors.New("stop before commit")
	if err := dest.Transaction(ctx, func(q *Query) error {
		q.CreateEvent(object{"title": "Discarded", "requestId": "discard"})
		return errAbort
	}); !errors.Is(err, errAbort) {
		t.Fatal(err)
	}
	if changes != 0 {
		t.Fatal("rollback scheduled write-back")
	}
	source, _ := copyLegacyFixture(t, "live_event_fixture.sqlite")
	requireOK(t, ImportLegacy(ctx, source, dest))
	requireOK(t, ValidatePortableSnapshot(path))
	var id, code, display, moderator, link string
	var receipt object
	requireOK(t, dest.Read(ctx, func(q *Query) error {
		event := q.one("SELECT * FROM pulse_events")
		id, code, link = str(event["id"]), str(event["code"]), str(event["join_link"])
		display, moderator = q.roleToken(event, "display"), q.roleToken(event, "moderator")
		receipt = q.one("SELECT * FROM pulse_receipts ORDER BY rowid LIMIT 1")
		return nil
	}))

	_, err := controller.BeginFreeze(0)
	requireOK(t, err)
	_, err = controller.CompleteFreeze(ctx)
	requireOK(t, err)
	requireOK(t, dest.Read(ctx, func(q *Query) error {
		if len(q.ListEvents()) != 1 {
			t.Fatal("maintenance lost read access")
		}
		return nil
	}))
	err = dest.Transaction(ctx, func(q *Query) error {
		_, err := q.tx.ExecContext(ctx, "DELETE FROM pulse_receipts")
		return err
	})
	if err == nil || changes != 1 {
		t.Fatalf("guarded write while frozen: %v, changes = %d", err, changes)
	}

	// Backup to a separate file before using the standalone portable scrub.
	scrubbed := filepath.Join(t.TempDir(), "pulse.db")
	in, err := openSQLite(path, "ro")
	requireOK(t, err)
	out, err := openSQLite(scrubbed, "rwc")
	requireOK(t, err)
	requireOK(t, copySQLite(ctx, in, out))
	requireOK(t, in.Close())
	requireOK(t, out.Close())
	requireOK(t, ScrubPortableSnapshot(ctx, scrubbed))
	requireOK(t, ScrubPortableSnapshot(ctx, scrubbed))

	copy, err := openSQLite(scrubbed, "ro")
	requireOK(t, err)
	defer copy.Close()
	tx, err := copy.BeginTx(ctx, nil)
	requireOK(t, err)
	defer tx.Rollback()
	q := &Query{tx: tx, ctx: ctx, readOnly: true}
	requireOK(t, tx.QueryRow("SELECT credential_secret FROM pulse_installation").Scan(&q.secret))
	event := q.event(id)
	if q.roleToken(event, "display") == display || q.roleToken(event, "moderator") == moderator || event["code"] == code || event["join_link"] == link {
		t.Fatal("portable scrub retained an earlier credential")
	}
	if q.one("SELECT event_id FROM pulse_code_reservations WHERE code=?", code) != nil {
		t.Fatal("legacy code still resolves")
	}
	if got := q.one("SELECT * FROM pulse_receipts ORDER BY rowid LIMIT 1"); encode(got) != encode(receipt) {
		t.Fatalf("portable scrub changed historical receipt: %v", got)
	}
}
