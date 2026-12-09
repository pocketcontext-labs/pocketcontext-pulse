package pulseruntime

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// ValidatePortableSnapshot requires a PocketBase project with the Pulse
// migration and product schema before a Drop restore can replace live data.
func ValidatePortableSnapshot(path string) error {
	ctx := context.Background()
	db, err := openSQLite(path, "ro")
	if err != nil {
		return err
	}
	defer db.Close()
	return validatePortableSnapshot(ctx, db)
}

func validatePortableSnapshot(ctx context.Context, db *sql.DB) error {
	var migration string
	if err := db.QueryRowContext(ctx, "SELECT file FROM _migrations WHERE file=?", schemaMigration).Scan(&migration); err != nil {
		return fmt.Errorf("snapshot does not contain a migrated Pulse project: %w", err)
	}
	for _, table := range legacyTables {
		rows, err := db.QueryContext(ctx, "SELECT "+table.columns+" FROM pulse_"+table.name+" LIMIT 0")
		if err != nil {
			return fmt.Errorf("snapshot is missing Pulse %s fields: %w", table.name, err)
		}
		if err := rows.Close(); err != nil {
			return err
		}
	}
	return checkIntegrity(ctx, db)
}

// ScrubPortableSnapshot revokes Pulse access on an isolated portable copy.
// Historical participant IDs, ballots, questions and receipt payloads remain
// intact. Same-installation write-back and recovery must bypass this function.
func ScrubPortableSnapshot(ctx context.Context, path string) error {
	db, err := openSQLite(path, "rw")
	if err != nil {
		return err
	}
	defer db.Close()
	if err := validatePortableSnapshot(ctx, db); err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Retire original codes before assigning replacements. Retired codes also
	// travel with a portable archive, so extracting a copy and rotating it
	// again cannot accidentally restore access with an earlier code.
	if _, err := tx.ExecContext(ctx, `
		INSERT OR IGNORE INTO pulse_retired_join_codes SELECT code FROM pulse_events;
		UPDATE pulse_installation SET credential_secret=lower(hex(randomblob(32))) WHERE id=1;
		UPDATE pulse_participants SET token_hash=lower(hex(randomblob(32)));
	`); err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, "SELECT id FROM pulse_events ORDER BY id")
	if err != nil {
		return err
	}
	var eventIDs []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		eventIDs = append(eventIDs, id)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	q := &Query{tx: tx, ctx: ctx}
	for _, id := range eventIDs {
		code, err := q.newJoinCode()
		if err != nil {
			return err
		}
		if code == "" {
			return errors.New("could not reserve a replacement Pulse join code")
		}
		if _, err := tx.ExecContext(ctx, "UPDATE pulse_code_reservations SET code=? WHERE event_id=?", code, id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE pulse_events
			SET code=?,join_link=?,display_epoch=display_epoch+1,moderator_epoch=moderator_epoch+1,moderator_until=?
			WHERE id=?`, code, nonce(32), time.Now().Add(24*time.Hour).UnixMilli(), id); err != nil {
			return err
		}
	}
	return tx.Commit()
}
