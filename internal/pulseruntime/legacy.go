package pulseruntime

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// migrateLegacySnapshot applies the original prepared-poll conversion on a
// private staging copy. Node v1 and Go v1 use the same schema.
func migrateLegacySnapshot(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var version int
	if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	switch version {
	case 2:
		return nil
	case 0, 1:
	default:
		return fmt.Errorf("unsupported Pulse schema version %d", version)
	}
	for _, statement := range []string{
		`ALTER TABLE events ADD COLUMN moderator_version INTEGER NOT NULL DEFAULT 1;
		UPDATE events SET moderator_version=version-(
			SELECT count(*) FROM outbox current
			JOIN outbox previous ON previous.event_id=current.event_id AND previous.version=current.version-1
			WHERE current.event_id=events.id AND current.kind='vote_accepted'
			  AND current.public_version=previous.public_version
		);
		ALTER TABLE ballots RENAME TO ballots_v1;
		ALTER TABLE options RENAME TO options_v1;
		ALTER TABLE polls RENAME TO polls_v1;`,
		legacyPollSchema,
		`INSERT INTO polls (id,event_id,position,question,type,visibility,status,generation)
			SELECT id,event_id,0,question,'multiple_choice',visibility,status,generation FROM polls_v1 ORDER BY rowid;
		INSERT INTO options SELECT * FROM options_v1 ORDER BY rowid;
		INSERT INTO ballots (event_id,participant_id,poll_id,answer,legacy,receipt_id,generation)
			SELECT event_id,participant_id,poll_id,json_quote(option_id),1,receipt_id,generation FROM ballots_v1 ORDER BY rowid;
		INSERT INTO poll_focus SELECT event_id,id FROM polls_v1 WHERE generation>0 ORDER BY rowid;`,
	} {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	for _, table := range []string{"polls", "options", "ballots"} {
		var original, converted int
		if err := tx.QueryRowContext(ctx, "SELECT (SELECT count(*) FROM "+table+"_v1), (SELECT count(*) FROM "+table+")").Scan(&original, &converted); err != nil {
			return err
		}
		if original != converted {
			return fmt.Errorf("incomplete Pulse poll migration in %s", table)
		}
	}
	var mismatched int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM ballots_v1 old JOIN ballots new USING (poll_id,participant_id)
		WHERE new.answer<>json_quote(old.option_id)`).Scan(&mismatched); err != nil {
		return err
	}
	if mismatched != 0 {
		return errors.New("Pulse poll migration changed ballot choices")
	}
	if _, err := tx.ExecContext(ctx, `DROP TABLE ballots_v1;
		DROP TABLE options_v1;
		DROP TABLE polls_v1;
		PRAGMA user_version = 2;`); err != nil {
		return err
	}
	return tx.Commit()
}
