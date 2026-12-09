# Storage migration mapping

Reviewed at Pulse Go v2 (`a89a8a635177f3a4cb3c7a3b8546537d7d672485`), Node schema
(`e98bb77`), and Go v1 schema (`e98bb77`-era Go). Node and Go v1 share the same
schema; Go v2 adds multi-poll support via `poll_migration.go`.

## Schema versions in the wild

| Label | Source | `user_version` | Characteristic |
|---|---|---|---|
| **node** | `node/pc-pulse/server/schema.sql` | n/a (Node `DatabaseSync`) | Single-poll, `option_id` ballot column, no `moderator_version` |
| **go-v1** | Go commit `e98bb77`, `schema.sql` | 1 | Same as Node schema applied by Go runtime |
| **go-v2** | Go commit `a89a8a6`, `schema.sql` + `poll_schema.sql` | 2 | Multi-poll, `answer` JSON blob ballot column, `poll_focus`, `moderator_version` on events |

The v1→v2 migration is in `poll_migration.go`: it renames old tables, applies the
new poll schema, copies data with `json_quote(option_id)` for the ballot answer,
and validates counts before dropping the renamed tables.

---

## Table → Collection/Table decisions

| Existing table | Key columns | Critical constraints | Target | Rationale |
|---|---|---|---|---|
| `installation` | `id` (singleton 1), `credential_secret` | Singleton row; secret must never be exposed | **Raw SQL** | Singleton guard (`CHECK (id = 1)`) cannot be expressed in a PocketBase collection. Secret is shared across all event tokens and must stay internal to the Go process. |
| `events` | `id` (UUID), `code` (6-digit), `join_link` (nonce), `status`, `revision`, `version`, `public_version`, `moderator_version`, `display_epoch`, `moderator_epoch`, `moderator_until`, `create_request`, `create_digest`, `created_at`, `closed_at` | Unique `code`, unique `join_link`, unique `create_request`; compare-and-swap on `revision`; atomic version increments | **PocketBase collection** (with legacy `id` stored as the PocketBase record ID) | Simple CRUD with PocketBase relations for polls and participants. The `revision` CAS guard fits a standard collection hook. `create_request` becomes a unique indexed field. Keep `version`/`public_version`/`moderator_version` as integer fields updated in a single transaction. |
| `code_reservations` | `code` (PK), `event_id` (UNIQUE), `release_at` | One reservation per event; expiry sweep; compound uniqueness | **Raw SQL** | The expiry-sweep delete (`DELETE WHERE release_at <= now`) and two-sided uniqueness (`code` unique, `event_id` unique) are hard to enforce reliably through PocketBase ORM hooks. Keeping it raw SQL keeps code allocation atomic. |
| `participants` | `(event_id, id)` PK, `token_hash` UNIQUE | Compound PK; token hash is a secret; join must be idempotent | **Raw SQL** | Compound PK `(event_id, id)` and a globally unique `token_hash` require a SQL UNIQUE index. Token hashes must never appear in PocketBase's generic list/search endpoints. |
| `polls` | `id`, `event_id`, `position`, `question`, `type`, `settings` (JSON), `visibility`, `status`, `generation` | `UNIQUE(event_id, position)`; `UNIQUE(event_id, id)`; `one_open_poll` partial unique index enforcing at-most-one open poll per event | **Raw SQL** | The partial unique index `CREATE UNIQUE INDEX one_open_poll ON polls (event_id) WHERE status = 'open'` is not expressible as a PocketBase collection constraint. Position ordering and atomic `generation` increments on `open_poll` commands require raw SQL transactional semantics. |
| `poll_focus` | `event_id` (PK), `poll_id` | FK to `polls(event_id, id)` compound ref; upsert on open/reopen | **Raw SQL** | Compound FK referencing `polls(event_id, id)` is not supported by PocketBase collections. The `ON CONFLICT DO UPDATE` upsert must be atomic with the poll status update. |
| `options` | `(poll_id, id)` PK, `(poll_id, position)` UNIQUE | Position ordering per poll; bulk insert/delete on edit | **Raw SQL** | Compound PK and position uniqueness per poll cannot be represented in PocketBase. Bulk replace (delete all + re-insert on edit) must be atomic with the parent poll update. |
| `ballots` | `(poll_id, participant_id)` PK, `receipt_id` UNIQUE, `generation` | One ballot per (poll, participant); receipt deduplication; generation must match open poll's generation at insert time; `answer` is JSON (typed) | **Raw SQL** | The compound PK `(poll_id, participant_id)` enforces the one-ballot-per-participant invariant at the database level. `generation` matching and the stale-vote rejection require a read-then-write in the same SQL transaction. `receipt_id` unique prevents double insertion under concurrent retries. PocketBase ORM cannot enforce all three simultaneously. |
| `receipts` | `(event_id, participant_id, operation, request_id)` PK | 4-part composite PK; digest must match on replay (idempotency conflict check); payload is immutable once written | **Raw SQL** | 4-part composite PK cannot be expressed in a PocketBase collection (PocketBase uses a single string ID). The idempotency pattern (read digest, compare, return cached payload) requires a SQL `SELECT` before each `INSERT` within the same transaction. Immutability after first write is a database-level constraint. |
| `questions` | `id` PK, `event_id`, `participant_id`, `status` | FK to `participants(event_id, id)` compound ref; rate-limit query on `(event_id, participant_id, created_at)`; status transitions | **PocketBase collection** (with raw SQL for rate-limit counter) | Simple status-machine CRUD. The compound FK back to `participants` can be expressed as a relation to the participants table. Rate-limit counting (`COUNT WHERE created_at >= now-1min`) can run as a raw SQL query inside the domain handler's transaction. |
| `outbox` | `(event_id, version)` PK | Monotonically increasing version per event; written alongside every domain mutation | **Raw SQL** | The monotonic version guarantee (`version = version + 1`) requires an atomic increment inside the same transaction as the domain write. Separating this into a PocketBase collection creates a TOCTOU gap. |

---

## Invariants requiring raw SQL

The following invariants **cannot** be enforced through PocketBase's collection
layer and **must** stay as raw SQL tables (marked above):

1. **One open poll per event** — `CREATE UNIQUE INDEX one_open_poll ON polls (event_id) WHERE status = 'open'`. Partial unique index; no PocketBase equivalent.

2. **One ballot per (participant, poll)** — `PRIMARY KEY (poll_id, participant_id)` on `ballots`. Compound PK; PocketBase uses single string IDs.

3. **Ballot generation matches open poll** — read `poll.generation`, compare, insert ballot in one transaction. Requires transactional read-then-write; a PocketBase hook fires after the record write, too late to reject a stale generation without a separate read.

4. **Receipt idempotency** — 4-part composite PK on `receipts`; digest compare-and-replace requires a `SELECT` before `INSERT` in the same transaction.

5. **Monotonic outbox versioning** — `version = version + 1` on `events` and the matching `outbox` insert must be atomic.

6. **Code reservation uniqueness** — `code TEXT PK` and `event_id TEXT NOT NULL UNIQUE` on `code_reservations`; expiry sweep must be atomic with allocation.

7. **Credential secret isolation** — `installation.credential_secret` must never appear in a PocketBase list/search endpoint.

---

## Migration schema versions to support

The Wave 2 importer must handle all three source varieties:

| Source | Detection | Action |
|---|---|---|
| Node (`user_version = 0`, `polls` has no `type` or `position` column) | `PRAGMA user_version = 0` **and** `polls` lacks `type` column | Apply node→go-v1 transformation first, then go-v1→go-v2 |
| Go v1 (`user_version = 1`) | `PRAGMA user_version = 1` | Apply existing `migratePolls()` logic to staging copy |
| Go v2 (`user_version = 2`) | `PRAGMA user_version = 2` | Direct import, no structural migration needed |

---

## Column semantics notes (open questions for master)

1. **`moderator_version` on events (go-v2 only)** — Added by `poll_migration.go` to track a moderator-visible revision counter. The migration computes it as `version - (count of vote_accepted events where the public_version did not advance)`. The exact formula should be validated against live data before the import step in Wave 2.

2. **`ballots.legacy` flag** — `1` means the ballot was recorded with an `option_id` before the typed-answer migration. The vote handler preserves legacy receipt format (`optionId` in the response). The import must preserve this flag and test that a legacy retry still returns the legacy receipt format.

3. **`events.revision` vs `events.version`** — `revision` increments on every host command (used for optimistic concurrency in the UI). `version` increments on every domain event including votes and questions. `public_version` is a subset of `version` covering events visible to participants and display. `moderator_version` covers events visible to moderators. All four counters must survive import intact.

4. **`code_reservations.release_at` semantics** — `NULL` means the code is held indefinitely (active event). A non-null value means the code is scheduled for release (closed event: 15 minutes after close, per `close_event` command). The import should preserve existing `release_at` values so old closed events still expire correctly.

5. **`polls.position` uniqueness gap** — The `reorder_polls` command uses a double-pass (negate then set) to avoid UNIQUE collisions. The constraint `UNIQUE (event_id, position)` means positions must be contiguous for the reorder to work. Import should renumber positions from 0 when migrating from v1 (which had no `position` column) to avoid gaps.
