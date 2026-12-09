# Pulse data in Core

Go v1 at `e98bb77` and the Node server use SQLite schema version 1. Go v2
at `a89a8a6` adds prepared and typed polls in schema version 2. The importer
supports those formats and an unversioned v1 snapshot.

PocketBase owns accounts and the migration ledger. The Pulse Go migration
creates private `pulse_*` tables with the same indexes, keys and checks as
Go v2. These tables are not registered as PocketBase collections. Keeping
the event and poll records in the same SQL schema preserves the published
event IDs, compound foreign keys and stored token and revision formats.

| Legacy table | Current table | Preserved contract |
| --- | --- | --- |
| `installation` | `pulse_installation` | One signing secret. In-place import preserves it. |
| `events` | `pulse_events` | IDs, join links, creation digests, role epochs, moderator expiry, revisions and projection versions. Closed events can retain a join code that another event later reserves. |
| `code_reservations` | `pulse_code_reservations` | One reservation per event and per code, with the original release time. |
| `participants` | `pulse_participants` | Same-event participant identity and unique credential hashes. |
| `polls`, `poll_focus`, `options` | `pulse_polls`, `pulse_poll_focus`, `pulse_options` | One open poll per event, stable poll and option IDs, typed settings, focus, order and generation. |
| `ballots`, `receipts` | `pulse_ballots`, `pulse_receipts` | Same-event references, one vote per participant and poll, unique receipt IDs, immutable retry digests and response payloads. |
| `questions`, `outbox` | `pulse_questions`, `pulse_outbox` | Moderation status, text, timestamps and projection cursors. |

The importer snapshots the source with SQLite's backup API to include committed
WAL data. It converts v1 on that copy using the existing poll migration
algorithm, stores a digest of the converted rows, and verifies the destination
rows and foreign keys before committing. A second run with the same source
digest succeeds without another write. A different source and a destination
with existing events are rejected. The owner provisions a new Core session.

The Core-guarded PocketBase writer serializes domain transactions. Pulse checks
guest credentials and performs a mutation in the same transaction. Pulse calls
Core's write-back callback after a changed transaction commits. Read operations
use a consistent transaction on PocketBase's reader pool. The HTTP transport
notifies event stream subscribers after commit.

A portable copy rotates the installation signing secret, guest hashes, join
links, join codes and role epochs on the offline copy. Previously issued join
codes go into `pulse_retired_join_codes`, so repeated archive and restore steps
cannot bring them back. Durable receipts and ballot history keep the original
participant IDs. Same-installation recovery retains credentials.
