# Pulse in Go

Pulse is a single-binary app for live polling and moderated audience Q&A. The Go server embeds four Vite, React 19 and ui-sdk screens for hosts, attendees, moderators and presenters. PocketContext Core manages the project database and host sign-in through embedded PocketBase. Pulse owns prepared polls, responses, audience questions and the event log.

## Run an event

1. Sign in to the host console and create an event by name.
2. Select **Add poll** to prepare questions in advance. You can preview, edit, reorder and remove prepared questions.
3. Share the join link or open **Present** to show the join code and QR code. Select **Open poll** when you're ready. Opening another poll automatically closes the previous one. Attendees see one poll at a time.
4. Attendees can submit Q&A before, during and between polls. Approve submissions from the host or moderator view to publish them.
5. Use **View results** to review individual polls. Close the event to download the final CSV.

Pulse supports multiple choice, checkboxes, dropdown, yes/no, short text, long text, email, number and date questions. Each poll can share results while voting, after the poll closes, or only with the host. For text and email polls, shared results show response counts. The host can read individual submissions and export them in the CSV.

## Build and run

Use Go 1.27.3 with a C compiler and Node.js 24.15 or later. Run from the Go repository root.

```sh
make check-deps frontend build
mkdir -p data
read -rsp 'Host password: ' pulse_password; printf '\n'
printf '%s\n' "$pulse_password" | ./pocketcontext-pulse init --db data/pulse.db --password-stdin
unset pulse_password
./pocketcontext-pulse open --db data/pulse.db
```

Sign in with the password you set. `init` provisions or updates the single local owner. Use `login-link --db data/pulse.db` to issue a short-lived sign-in link for that owner. Use `stop --db data/pulse.db` to stop the server and flush the working database. To run it in the foreground on loopback, stop any background server for the project first, then run `serve --db data/pulse.db --tcp-only --port 8080`.

Each project has a database snapshot and Core configuration in its project directory. Core applies migrations to a private working copy, takes the writer lease and syncs committed changes to the snapshot. Set `PULSE_DB` or pass `--db` to select the project. Use `recover --db data/pulse.db` when Core reports interrupted write-back and the server is stopped. Review the current snapshot and working copy before selecting `--keep-local`.

## Verify

```sh
make check-deps frontend build test
node tests/browser.mjs
node frontend/tests/agent.mjs
PULSE_LEGACY_GO_BINARY=/absolute/path/to/legacy/pulse node tests/cutover.mjs
PULSE_NODE_SERVER=/absolute/path/to/server/index.mjs node tests/check-node-compat.mjs
```

Build a legacy Go binary from revision `e98bb77` (v1) or `a89a8a6` (v2) for the cutover rehearsal. The HTTP and migration tests cover role restrictions, typed ballots, receipt replay, and restart from the synced snapshot. The pilot opens 32 independent participant streams, sends votes while the host switches polls, reconnects all streams, and measures vote, reconnect and restart latency. Use its counts and timings to reproduce the workload on the intended host before expanding beyond 32 participants. This is a local pilot size. Run the same workload behind the actual proxy before setting a hosted limit.

The browser suites require Playwright and Chromium. Set `PULSE_PLAYWRIGHT_MODULE` to the path to an installed Playwright module if needed, or `PULSE_CHROMIUM_EXECUTABLE` to use a specific Chromium binary. Set `PULSE_TEST_BINARY` to select the server executable for the HTTP, pilot, browser, or legacy compatibility tests.

Build and inspect the standalone Linux/amd64 CLI with these targets. On an arm64 Linux host, pass `AMD64_CC=x86_64-linux-gnu-gcc` for the cross compiler.

```sh
make VERSION=0.1.0 build build-linux-amd64 check-artifacts
```

Both CLIs use the same build metadata and embed the four frontend entries from `internal/appconfig/ui/dist`. The managed Drop guest uses a separate entry point and requires a tagged Core release that includes the shared Drop supervisor. See the [cutover runbook](docs/cutover.md) for the deployment checks.

See [third-party notices](THIRD_PARTY_NOTICES.md) for the PocketContext Forms code used in the poll controls and validation.
