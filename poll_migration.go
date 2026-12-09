package main

func (q query) migratePolls() {
	q.exec(`ALTER TABLE events ADD COLUMN moderator_version INTEGER NOT NULL DEFAULT 1;
		UPDATE events SET moderator_version=version-(
			SELECT count(*) FROM outbox current
			JOIN outbox previous ON previous.event_id=current.event_id AND previous.version=current.version-1
			WHERE current.event_id=events.id AND current.kind='vote_accepted'
			  AND current.public_version=previous.public_version
		);
		ALTER TABLE ballots RENAME TO ballots_v1;
		ALTER TABLE options RENAME TO options_v1;
		ALTER TABLE polls RENAME TO polls_v1;`)
	q.exec(pollSchema)
	q.exec(`INSERT INTO polls (id,event_id,position,question,type,visibility,status,generation)
			SELECT id,event_id,0,question,'multiple_choice',visibility,status,generation FROM polls_v1;
		INSERT INTO options SELECT * FROM options_v1;
		INSERT INTO ballots (event_id,participant_id,poll_id,answer,legacy,receipt_id,generation)
			SELECT event_id,participant_id,poll_id,json_quote(option_id),1,receipt_id,generation FROM ballots_v1;
		INSERT INTO poll_focus SELECT event_id,id FROM polls_v1 WHERE generation>0;`)
	for _, table := range []string{"polls", "options", "ballots"} {
		before := q.one("SELECT count(*) AS total FROM " + table + "_v1")
		after := q.one("SELECT count(*) AS total FROM " + table)
		if before["total"] != after["total"] {
			panic("incomplete Pulse poll migration")
		}
	}
	if q.one(`SELECT old.poll_id FROM ballots_v1 old JOIN ballots new USING (poll_id, participant_id)
		WHERE new.answer<>json_quote(old.option_id)`) != nil {
		panic("Pulse poll migration changed ballot choices")
	}
	q.exec(`DROP TABLE ballots_v1;
		DROP TABLE options_v1;
		DROP TABLE polls_v1;`)
	if q.one("PRAGMA foreign_key_check") != nil {
		panic("Pulse poll migration violated foreign key constraints")
	}
	q.exec("PRAGMA user_version = 2")
}
