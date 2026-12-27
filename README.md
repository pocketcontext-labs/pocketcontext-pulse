# PocketContext Pulse

Personal, single-owner passive LinkedIn memory archive built as one Go binary on `pocketcontext-core v0.5.3` (self-hosted and PocketContext Drop `drop/v2` guest) paired with a 100% passive Chrome Manifest V3 extension (`extension/`) and remote **MCP OAuth 2.1**.

## What it does

- **Passive Chrome capture (`extension/`):** Observes `/voyager/api/*` responses and embedded SSR `<code id="bpr-guid-...">` JSON blocks in read-only mode while you browse LinkedIn normally — zero extra requests, zero auto-scrolling, zero DOM mutation.
- **Drop sleep/wake-friendly sync:** Queues observations in `chrome.storage.local` with local deduplication and sends batched `POST /api/ingest/batch` requests using a revocable **write-only Ingest Token** (`pulse_ing_*`).
- **Deterministic & non-destructive archive:** Natural-key deterministic IDs, alias resolution (`urn:li:fsd_profile:...` ↔ `/in/<slug>`), never-regress profile merges, absence never deletes, and SQLite **FTS5** search across `profiles`, `posts`, `comments`, `messages`, `notifications`, and `organizations`.
- **Official LinkedIn CSV Backfill:** Upload `Connections.csv` and `messages.csv` from your LinkedIn Data Archive for instant historical backfill.
- **Remote MCP OAuth 2.1 (`/mcp`):** Exposes `pulse_read`, `pulse_write`, `pulse_search`, `pulse_schema`, and `pulse_query` to Antigravity, Claude, or Codex.

## Build & Test

```sh
# 1. React UI (embedded into Go binary)
make ui

# 2. Chrome Extension (unpacked output in extension/dist/)
make ext
(cd extension && pnpm typecheck && pnpm test)

# 3. Go backend + Drop supervisor tests
make test

# 4. Static Linux/amd64 Drop guest binary (<= 90 MiB, 1x 256 MiB tier)
make drop-build
./drop/build/pocketcontext-pulse-drop-linux-amd64 --drop-manifest
```

## Install Chrome Extension (Developer Mode)

1. Run `make ext` (produces `extension/dist/`).
2. Open `chrome://extensions` in Chrome and enable **Developer mode**.
3. Click **Load unpacked** and select `extension/dist/`.
4. Open your PocketContext Pulse web UI → **Chrome & MCP** → generate a write-only Ingest Token (`pulse_ing_...`).
5. Click the Pulse extension icon in Chrome, paste your Pulse URL and Ingest Token, click **Save settings**, and click **Test connection**.
