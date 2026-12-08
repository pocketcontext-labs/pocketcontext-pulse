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
