CREATE TABLE pulse_installation (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  credential_secret TEXT NOT NULL
) STRICT;

CREATE TABLE pulse_events (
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

CREATE TABLE pulse_code_reservations (
  code TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE REFERENCES pulse_events(id),
  release_at INTEGER
) STRICT;

CREATE TABLE pulse_participants (
  event_id TEXT NOT NULL REFERENCES pulse_events(id),
  id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  PRIMARY KEY (event_id, id)
) STRICT;

CREATE TABLE pulse_questions (
  event_id TEXT NOT NULL REFERENCES pulse_events(id),
  participant_id TEXT NOT NULL,
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'dismissed')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_id, participant_id) REFERENCES pulse_participants(event_id, id)
) STRICT;

CREATE INDEX pulse_questions_by_event ON pulse_questions (event_id, status, created_at);
CREATE INDEX pulse_questions_by_author ON pulse_questions (event_id, participant_id, created_at);

CREATE TABLE pulse_receipts (
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  request_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (event_id, participant_id, operation, request_id),
  FOREIGN KEY (event_id, participant_id) REFERENCES pulse_participants(event_id, id)
) STRICT;

CREATE TABLE pulse_outbox (
  event_id TEXT NOT NULL REFERENCES pulse_events(id),
  version INTEGER NOT NULL,
  public_version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (event_id, version)
) STRICT;

CREATE TABLE pulse_legacy_import (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  fingerprint TEXT NOT NULL
) STRICT;

CREATE TABLE pulse_retired_join_codes (
  code TEXT PRIMARY KEY CHECK (length(code) = 6)
) STRICT;
