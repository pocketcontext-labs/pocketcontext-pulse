# Pulse Core cutover

Use a synthetic installation or a copy for rehearsal. Run all old and new binaries on isolated ports or networks until the operator explicitly switches the public route.

## Prepare and import

1. Record the current executable version, volume location, app ID, hostname, and rollback route. Pick a fresh destination project directory. Keep the old binary and volume available.
2. Close public writes and stop the old writer. Disable any supervisor or deployment that could restart it. Confirm the old server has released its writer lease and that no process has the database open for writes.
3. Create a consistent SQLite snapshot of the old `pulse.sqlite` after fencing. Use SQLite's backup operation if a WAL is present. Retain the source snapshot and its checksum throughout the rehearsal.
4. Import into the new project and verify the resulting snapshot before opening it to traffic. The same source can be imported again safely. Verification compares the legacy records with the flushed Core snapshot.

   ```sh
   mkdir -p rehearsal/new
   ./pocketcontext-pulse import-legacy --source rehearsal/pulse.sqlite --db rehearsal/new/pulse.db
   ./pocketcontext-pulse verify-import --source rehearsal/pulse.sqlite --db rehearsal/new/pulse.db
   ```

5. Start the new project on a private verification route. Provision the Core owner where needed and sign in again. Check the original join and presenter links, an unexpired moderator link, open and closed event states, pending moderation, an accepted vote retry with its original receipt, and a closed event's CSV. Validate a delayed vote cannot land in a different poll. Perform any verification that creates new event data on a rehearsal copy first.
6. Rehearse rollback before opening traffic. Stop the new binary, resume the old binary with the original snapshot on an isolated route, and confirm the old links and a saved receipt still work. Fence the old writer again before reopening the new runtime.

The first new-format event write is the rollback boundary. After it, carry forward from a current Core snapshot and reconcile later writes before considering a downgrade. Never replace the current project with the legacy snapshot after the new instance has acknowledged votes or questions. Preserve both snapshots and reconcile ballot and receipt IDs when investigating an incident.

## Drop acceptance gate

Before a managed Drop upgrade, confirm the guest consumed a tagged shared supervisor, inspect its static Linux/amd64 artifact and manifest, and verify platform support for managed owner sign-in. Confirm the existing app ID, mounted volume and public hostname with the operator. Test hook authorization, durable write acknowledgment, bounded streaming drain, same-installation restart, and portable restore on synthetic data. Keep the pre-upgrade snapshot private.

An in-place import preserves event links and credentials. A portable restore to a different installation rotates guest credentials and join links. Rebind the owner, create fresh links for the copied events, and verify that the old links cannot authorize access there.
