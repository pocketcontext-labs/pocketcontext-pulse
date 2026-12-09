package pulseruntime

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/mattn/go-sqlite3"
	"github.com/pocketcontext-labs/pocketcontext-core/sqliteuri"
)

// ImportLegacy converts a consistent, read-only snapshot of a legacy Pulse
// project, then copies and verifies it in one Core-guarded transaction. Calling
// it again with the same snapshot succeeds without changing the destination.
func ImportLegacy(ctx context.Context, srcPath string, dest *Store) error {
	return withLegacySnapshot(ctx, srcPath, func(src *sql.DB, fingerprint string) error {
		return dest.Transaction(ctx, func(q *Query) error {
			var existing string
			switch err := q.tx.QueryRowContext(ctx, "SELECT fingerprint FROM pulse_legacy_import WHERE id=1").Scan(&existing); {
			case err == nil && existing == fingerprint:
				return nil
			case err == nil:
				return errors.New("destination already imported a different Pulse snapshot")
			case !errors.Is(err, sql.ErrNoRows):
				return err
			}
			var events int
			if err := q.tx.QueryRowContext(ctx, "SELECT count(*) FROM pulse_events").Scan(&events); err != nil {
				return err
			}
			if events > 0 {
				return errors.New("destination already contains events; import into a fresh Pulse project")
			}
			var secret string
			if err := src.QueryRowContext(ctx, "SELECT credential_secret FROM installation WHERE id=1").Scan(&secret); err != nil {
				return err
			}
			if _, err := q.tx.ExecContext(ctx, "UPDATE pulse_installation SET credential_secret=? WHERE id=1", secret); err != nil {
				return err
			}
			for _, table := range legacyTables[1:] {
				if err := copyTable(ctx, src, q.tx, table); err != nil {
					return fmt.Errorf("copy %s: %w", table.name, err)
				}
			}
			if err := verifyImportedData(ctx, q.tx, fingerprint); err != nil {
				return err
			}
			if _, err := q.tx.ExecContext(ctx, "INSERT INTO pulse_legacy_import VALUES (1, ?)", fingerprint); err != nil {
				return err
			}
			q.changed = true
			return nil
		})
	})
}

// VerifyLegacyImport compares the persisted destination with the legacy
// snapshot before the new installation opens for writes.
func VerifyLegacyImport(ctx context.Context, srcPath, destPath string) error {
	return withLegacySnapshot(ctx, srcPath, func(_ *sql.DB, fingerprint string) error {
		dest, err := openSQLite(destPath, "ro")
		if err != nil {
			return err
		}
		defer dest.Close()
		tx, err := dest.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
		if err != nil {
			return err
		}
		defer tx.Rollback()
		var marker string
		if err := tx.QueryRowContext(ctx, "SELECT fingerprint FROM pulse_legacy_import WHERE id=1").Scan(&marker); err != nil {
			return err
		}
		if marker != fingerprint {
			return errors.New("destination has no completed import for this legacy snapshot")
		}
		return verifyImportedData(ctx, tx, fingerprint)
	})
}

func withLegacySnapshot(ctx context.Context, srcPath string, work func(*sql.DB, string) error) error {
	dir, err := os.MkdirTemp("", "pulse-import-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	src, err := openSQLite(srcPath, "ro")
	if err != nil {
		return err
	}
	defer src.Close()
	snapshot, err := openSQLite(filepath.Join(dir, "snapshot.sqlite"), "rwc")
	if err != nil {
		return err
	}
	defer snapshot.Close()
	if err := copySQLite(ctx, src, snapshot); err != nil {
		return fmt.Errorf("copy legacy database: %w", err)
	}
	if err := migrateLegacySnapshot(ctx, snapshot); err != nil {
		return fmt.Errorf("convert legacy database: %w", err)
	}
	if err := checkIntegrity(ctx, snapshot); err != nil {
		return fmt.Errorf("check legacy database: %w", err)
	}
	fingerprint, err := importFingerprint(ctx, snapshot, "")
	if err != nil {
		return fmt.Errorf("check legacy records: %w", err)
	}
	if err := work(snapshot, fingerprint); err != nil {
		return fmt.Errorf("importing %q: %w", srcPath, err)
	}
	return nil
}

func openSQLite(path, mode string) (*sql.DB, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	u := sqliteuri.File(abs)
	args := u.Query()
	args.Set("mode", mode)
	args.Set("_foreign_keys", "on")
	args.Set("_busy_timeout", "5000")
	u.RawQuery = args.Encode()
	db, err := sql.Open("sqlite3", u.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

// SQLite's online backup API includes committed WAL data and never modifies
// the source. It keeps original row order for historical result projections.
func copySQLite(ctx context.Context, source, destination *sql.DB) error {
	src, err := source.Conn(ctx)
	if err != nil {
		return err
	}
	defer src.Close()
	read, err := src.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return err
	}
	defer read.Rollback()
	// Pin the source snapshot even if another process checkpoints or commits
	// while a later backup step is reading.
	var schemaVersion int
	if err := read.QueryRowContext(ctx, "PRAGMA schema_version").Scan(&schemaVersion); err != nil {
		return err
	}
	dest, err := destination.Conn(ctx)
	if err != nil {
		return err
	}
	defer dest.Close()
	return src.Raw(func(srcDriver any) error {
		return dest.Raw(func(destDriver any) (result error) {
			backup, err := destDriver.(*sqlite3.SQLiteConn).Backup("main", srcDriver.(*sqlite3.SQLiteConn), "main")
			if err != nil {
				return err
			}
			defer func() { result = errors.Join(result, backup.Finish()) }()
			for {
				if err := ctx.Err(); err != nil {
					return err
				}
				before := backup.Remaining()
				done, err := backup.Step(128)
				if err != nil || done {
					return err
				}
				if backup.Remaining() == before {
					select {
					case <-ctx.Done():
						return ctx.Err()
					case <-time.After(10 * time.Millisecond):
					}
				}
			}
		})
	})
}

type importTable struct {
	name    string
	columns string
}

// Foreign key order, with an explicit column order shared by both legacy
// schemas. In particular, v1 conversion adds moderator_version at the end.
var legacyTables = []importTable{
	{"installation", "id,credential_secret"},
	{"events", "id,title,code,join_link,status,revision,version,public_version,moderator_version,display_epoch,moderator_epoch,moderator_until,create_request,create_digest,created_at,closed_at"},
	{"code_reservations", "code,event_id,release_at"},
	{"participants", "event_id,id,token_hash"},
	{"polls", "id,event_id,position,question,type,settings,visibility,status,generation"},
	{"poll_focus", "event_id,poll_id"},
	{"options", "poll_id,id,label,position"},
	{"ballots", "event_id,participant_id,poll_id,answer,legacy,receipt_id,generation"},
	{"questions", "event_id,participant_id,id,text,status,created_at"},
	{"receipts", "event_id,participant_id,operation,request_id,digest,payload"},
	{"outbox", "event_id,version,public_version,kind,resource_id,actor_role,created_at"},
}

type rowReader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func (t importTable) eachRow(ctx context.Context, db rowReader, prefix string, process func([]any) error) error {
	rows, err := db.QueryContext(ctx, "SELECT "+t.columns+" FROM "+prefix+t.name+" ORDER BY rowid")
	if err != nil {
		return err
	}
	defer rows.Close()
	values := make([]any, strings.Count(t.columns, ",")+1)
	fields := make([]any, len(values))
	for i := range values {
		fields[i] = &values[i]
	}
	for rows.Next() {
		if err := rows.Scan(fields...); err != nil {
			return err
		}
		if err := process(values); err != nil {
			return err
		}
	}
	return rows.Err()
}

func copyTable(ctx context.Context, src *sql.DB, dest *sql.Tx, table importTable) error {
	placeholders := strings.Repeat("?,", strings.Count(table.columns, ",")) + "?"
	insert, err := dest.PrepareContext(ctx, "INSERT INTO pulse_"+table.name+" ("+table.columns+") VALUES ("+placeholders+")")
	if err != nil {
		return err
	}
	defer insert.Close()
	return table.eachRow(ctx, src, "", func(values []any) error {
		_, err := insert.ExecContext(ctx, values...)
		return err
	})
}

func importFingerprint(ctx context.Context, db rowReader, prefix string) (string, error) {
	sum := sha256.New()
	encoder := json.NewEncoder(sum)
	for _, table := range legacyTables {
		if err := encoder.Encode(table.name); err != nil {
			return "", err
		}
		if err := table.eachRow(ctx, db, prefix, func(row []any) error { return encoder.Encode(row) }); err != nil {
			return "", fmt.Errorf("read %s: %w", table.name, err)
		}
	}
	return hex.EncodeToString(sum.Sum(nil)), nil
}

func verifyImportedData(ctx context.Context, db rowReader, fingerprint string) error {
	if err := checkIntegrity(ctx, db); err != nil {
		return err
	}
	actual, err := importFingerprint(ctx, db, "pulse_")
	if err != nil {
		return err
	}
	if actual != fingerprint {
		return errors.New("imported rows differ from the legacy snapshot")
	}
	return nil
}

func checkIntegrity(ctx context.Context, db rowReader) error {
	rows, err := db.QueryContext(ctx, "PRAGMA quick_check")
	if err != nil {
		return err
	}
	for rows.Next() {
		var result string
		if err := rows.Scan(&result); err != nil {
			rows.Close()
			return err
		}
		if result != "ok" {
			rows.Close()
			return fmt.Errorf("SQLite integrity check: %s", result)
		}
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	rows, err = db.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return err
	}
	defer rows.Close()
	if rows.Next() {
		return errors.New("SQLite foreign key check failed")
	}
	return rows.Err()
}
