# Pulse in Go

Pulse is a Go and SQLite app for live polling and moderated audience Q&A. The Go executable embeds the React browser assets and serves the host, participant, moderator and presenter pages. SQLite stores votes, questions, receipts and the event log using the original version 1 schema.

## Build and run

Go 1.22 or later can build the server without a C compiler.

```sh
CGO_ENABLED=0 go build -o pulse .
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o pulse-linux-amd64 .
export PULSE_HOST_KEY="$(openssl rand -hex 24)"
./pulse
```

Open [the host console](http://127.0.0.1:3000) and enter the host key. Create an event, open its poll, and use the presenter QR or join link in a separate browser session. Approve a submitted question in the moderator view. Close the event to download the final CSV.

| Setting | Default | Purpose |
| --- | --- | --- |
| `PULSE_HOST_KEY` | Required | Host login and session signing |
| `PULSE_DB` | `data/pulse.sqlite` | SQLite database |
| `HOST` | `127.0.0.1` | Bind address |
| `PORT` | `3000` | HTTP port |
| `PULSE_SECURE_COOKIE` | `false` | Set to `true` for HTTPS |

To carry over Node data, stop the Node server and use its SQLite database path and host key. Keep one server process per database. The shared host key and single-process deployment are intended for the local foundation.

## Rebuild the browser assets

The repository includes the compiled assets. To change the UI, edit `frontend/ui` and regenerate `web` with Node.js 24.15 or later.

```sh
cd frontend
npm ci
npm run build
```

## Verify

```sh
node --test tests/foundation.test.mjs
node tests/browser.mjs
```

The HTTP suite starts the compiled executable and exercises SQLite, including a process restart. The browser suite requires Playwright and Chromium. Set `PULSE_PLAYWRIGHT_MODULE` to an installed Playwright module if needed. Set `PULSE_TEST_BINARY` to test a specific build.

To verify migration from the original Node app, run `PULSE_NODE_SERVER=/absolute/path/to/server/index.mjs node tests/check-node-compat.mjs` with Node.js 24.

## Deploy on PocketContext Drop

1. Upload `pulse-linux-amd64` as a custom executable in Drop and create the app from the inspected build.
2. In the app's **Secrets** section, set `PULSE_HOST_KEY` to a private key generated with `openssl rand -hex 24`.
3. Once Drop applies the secret, open the app's HTTPS URL and sign in with that key.

`./pulse-linux-amd64 --drop-manifest` prints the release manifest without starting the app. In Drop, Pulse listens on port 8080 by default, sets secure host cookies, and stores its database under the mounted `NIBRUN_DATA_DIR`. The app serves its health endpoint before a host key is configured and enables host sign-in when the secret is present.

Run `node --test tests/drop.test.mjs` on Linux amd64 or with x86-64 emulation enabled to check the manifest and guest startup with Drop's environment.
