# Pulse in Go

Pulse is a single-binary app for live polling and moderated audience Q&A. The Go server embeds four Vite, React 19 and ui-sdk screens: host, attendee, moderator and presenter. SQLite stores prepared polls, responses, audience questions and the event log.

## Run an event

1. Sign in to the host console and create an event by name.
2. Select **Add poll** to prepare questions in advance. You can preview, edit, reorder and remove prepared questions.
3. Share the join link or open **Present** to show the join code and QR code. Select **Open poll** when you're ready. Opening another poll automatically closes the previous one. Attendees see one poll at a time.
4. Attendees can submit Q&A before, during and between polls. Approve submissions from the host or moderator view to publish them.
5. Use **View results** to review individual polls. Close the event to download the final CSV.

Pulse supports multiple choice, checkboxes, dropdown, yes/no, short text, long text, email, number and date questions. Each poll can share results while voting, after the poll closes, or only with the host. For text and email polls, shared results show response counts. The host can read individual submissions and export them in the CSV.

## Build and run

Go 1.22 or later can build the server without a C compiler.

```sh
CGO_ENABLED=0 go build -o pulse .
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o pulse-linux-amd64 .
export PULSE_HOST_KEY="$(openssl rand -hex 24)"
./pulse
```

Open [the host console](http://127.0.0.1:3000) and enter the host key. Go builds using the browser assets checked into `web/`.

| Setting | Default | Purpose |
| --- | --- | --- |
| `PULSE_HOST_KEY` | Required | Host login and session signing |
| `PULSE_DB` | `data/pulse.sqlite` | SQLite database |
| `HOST` | `127.0.0.1` | Bind address |
| `PORT` | `3000` | HTTP port |
| `PULSE_SECURE_COOKIE` | `false` | Set to `true` for HTTPS |

## Upgrade an existing database

Keep one server process per SQLite database. Before upgrading, stop the old server and take a consistent SQLite backup. Start the new executable with the same database path and host key. Pulse migrates version 1 databases created by either the original Node app or the Go app to schema version 2 on startup. It keeps existing events, ballots, Q&A and retry receipts. Each existing poll becomes the first question in its event.

To roll back, restore the pre-upgrade backup and start the previous executable against it.

## Rebuild the browser assets

The repository includes the compiled assets. To change the UI, edit `frontend/ui` and regenerate `web` with Node.js 24.15 or later.

```sh
cd frontend
npm ci
npm run build
```

## Verify

```sh
node --test tests/foundation.test.mjs tests/prepared-polls.test.mjs
node tests/browser.mjs
node frontend/tests/agent.mjs
```

The HTTP suite starts the compiled executable and exercises SQLite, including a process restart. The Chromium workflow tests poll switching, parallel Q&A and private responses. The frontend agent suite checks ui-sdk control discovery. Both browser suites require Playwright and Chromium. Set `PULSE_PLAYWRIGHT_MODULE` to the path to an installed Playwright module if needed, or `PULSE_CHROMIUM_EXECUTABLE` to use a specific Chromium binary. Set `PULSE_TEST_BINARY` to select the executable for the HTTP, Chromium workflow or Drop tests.

To verify migration from the original Node app, run `PULSE_NODE_SERVER=/absolute/path/to/server/index.mjs node tests/check-node-compat.mjs` with Node.js 24.

## Deploy on PocketContext Drop

1. Upload `pulse-linux-amd64` as a custom executable in Drop and create the app from the inspected build.
2. In the app's **Secrets** section, set `PULSE_HOST_KEY` to a private key generated with `openssl rand -hex 24`.
3. Once Drop applies the secret, open the app's HTTPS URL and sign in with that key.

`./pulse-linux-amd64 --drop-manifest` prints the release manifest without starting the app. In Drop, Pulse listens on port 8080 by default, sets secure host cookies, and stores its database under the mounted `NIBRUN_DATA_DIR`. The app serves its health endpoint before a host key is configured and enables host sign-in when the secret is present.

Run `node --test tests/drop.test.mjs` on Linux amd64 or with x86-64 emulation enabled to check the manifest and guest startup with Drop's environment.

See [third-party notices](THIRD_PARTY_NOTICES.md) for the PocketContext Forms code used in the poll controls and validation.
