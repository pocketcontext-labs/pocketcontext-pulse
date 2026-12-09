// Package pulseruntime owns Pulse's persistence and domain logic on top of
// PocketContext Core and embedded PocketBase.
package pulseruntime

// Wave 2: implement these migrations using Core's guarded DB and PocketBase's
// migration mechanism (following the forms pattern at:
// https://github.com/pocketcontext-labs/pocketcontext-forms/blob/v0.4.0/internal/formsruntime/migrations.go)
//
// All migrations run inside Core's guarded transaction. Raw SQL tables are
// created with app.DB().RunInTransaction. PocketBase collections are created
// with app.Save(collection). See STORAGE_MAPPING.md for the target decision
// for each table.
//
// Migration list (in order):
//
//   001_installation.go
//       Raw SQL. Singleton installation table with credential_secret.
//       Guard: CHECK (id = 1). Secret is seeded on first run only.
//
//   002_events_collection.go
//       PocketBase collection "pulse_events". Fields: id (kept as PB record ID),
//       title, code (unique), join_link (unique), status, revision, version,
//       public_version, moderator_version, display_epoch, moderator_epoch,
//       moderator_until, create_request (unique), create_digest, created_at,
//       closed_at. Indexes: code, join_link, create_request (all unique).
//
//   003_code_reservations.go
//       Raw SQL. code TEXT PK, event_id TEXT UNIQUE, release_at INTEGER.
//       Kept raw for atomic expiry sweep + two-sided uniqueness.
//
//   004_participants.go
//       Raw SQL. (event_id, id) compound PK, token_hash UNIQUE.
//       Kept raw to prevent token hashes from appearing in PB list endpoints.
//
//   005_polls.go
//       Raw SQL. id, event_id, position, question, type, settings (JSON),
//       visibility, status, generation. UNIQUE (event_id, position),
//       UNIQUE (event_id, id), partial unique index one_open_poll
//       WHERE status = 'open'. Partial index not expressible in PB collections.
//
//   006_poll_focus.go
//       Raw SQL. event_id PK, poll_id. FK to polls(event_id, id) compound ref.
//       Compound FK not supported by PocketBase.
//
//   007_options.go
//       Raw SQL. (poll_id, id) compound PK, (poll_id, position) UNIQUE.
//       Bulk replace semantics (delete all + re-insert on edit) must be atomic.
//
//   008_ballots.go
//       Raw SQL. (poll_id, participant_id) compound PK, receipt_id UNIQUE,
//       generation, answer (JSON), legacy flag. All three invariants (one ballot
//       per participant/poll, generation match, receipt dedup) require a single
//       transactional read-then-write.
//
//   009_receipts.go
//       Raw SQL. (event_id, participant_id, operation, request_id) 4-part PK.
//       digest + payload. Idempotency check (SELECT before INSERT) in same tx.
//
//   010_questions_collection.go
//       PocketBase collection "pulse_questions". Fields: id (PB record ID),
//       event_id (relation to pulse_events), participant_id, text, status,
//       created_at. Indexes: (event_id, status, created_at),
//       (event_id, participant_id, created_at) for rate-limit counting.
//       Status transitions enforced in domain handler, not PB validator,
//       to stay inside the domain transaction.
//
//   011_outbox.go
//       Raw SQL. (event_id, version) compound PK, public_version, kind,
//       resource_id, actor_role, created_at. Monotonic version guaranteed by
//       atomic UPDATE events SET version=version+1 ... RETURNING version
//       in the same transaction.
//
//   012_legacy_id_indexes.go
//       Additional indexes to support legacy import queries:
//       - ballots(receipt_id) — already unique, exposed for receipt lookups
//       - receipts(event_id, participant_id) — covers receipt sweep on import
//       - outbox(event_id, kind) — for moderator_version recomputation
