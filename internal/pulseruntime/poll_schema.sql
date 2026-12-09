CREATE TABLE pulse_polls (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES pulse_events(id),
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

CREATE UNIQUE INDEX pulse_one_open_poll ON pulse_polls (event_id) WHERE status = 'open';

CREATE TABLE pulse_poll_focus (
  event_id TEXT PRIMARY KEY REFERENCES pulse_events(id),
  poll_id TEXT NOT NULL,
  FOREIGN KEY (event_id, poll_id) REFERENCES pulse_polls(event_id, id)
) STRICT;

CREATE TABLE pulse_options (
  poll_id TEXT NOT NULL REFERENCES pulse_polls(id),
  id TEXT NOT NULL,
  label TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (poll_id, id),
  UNIQUE (poll_id, position)
) STRICT;

CREATE TABLE pulse_ballots (
  event_id TEXT NOT NULL REFERENCES pulse_events(id),
  participant_id TEXT NOT NULL,
  poll_id TEXT NOT NULL,
  answer TEXT NOT NULL CHECK (json_valid(answer) AND json_type(answer) != 'null'),
  legacy INTEGER NOT NULL DEFAULT 0 CHECK (legacy IN (0, 1)),
  receipt_id TEXT NOT NULL UNIQUE,
  generation INTEGER NOT NULL,
  PRIMARY KEY (poll_id, participant_id),
  FOREIGN KEY (event_id, participant_id) REFERENCES pulse_participants(event_id, id),
  FOREIGN KEY (event_id, poll_id) REFERENCES pulse_polls(event_id, id)
) STRICT;
