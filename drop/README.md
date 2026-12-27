# PocketContext Pulse for Drop

Build on Linux/amd64 with Go (`go.mod`), Node, pnpm, and `musl-gcc`:

```sh
bash drop/build.sh --dev
./drop/build/pocketcontext-pulse-drop-linux-amd64 --drop-manifest
```

The static binary embeds the React UI and pinned Litestream 0.5.18 payload (`<= 90 MiB`), declares `drop/v2` with `256 MiB` minimum memory (`1×` tier), `identity_login_v1`, `platform_backup_v1`, and `s3_replica`, serving the app + MCP on port `8080` and authenticated Drop lifecycle hooks on port `8081`.

## Deploying to PocketContext Drop Dev (`https://drop.bigconfig.website`)

1. Sign in to `https://drop.bigconfig.website` with a `builder`/`developer` account (or connect Drop MCP).
2. Request a one-time upload URL:
   - **Browser UI:** Open **Apps → Deploy custom app / Private build** and generate a one-time upload URL.
   - **Drop MCP:** Call `builder.build_upload` (first deploy) or `developer.upload_link {"app": "<app>", "activate": true}` (subsequent updates).
3. Push the binary without needing a git commit:
   ```sh
   scripts/drop-dev-push.sh "<upload-url>"
   ```
4. Complete creation (`builder.build_create` / **Create app** in UI) on tier `1×` (256 MiB).
5. Open your new Pulse app URL, go to **Chrome & MCP**, generate a write-only Ingest Token (`pulse_ing_...`), and paste the URL + token into the unpacked Chrome Extension (`extension/dist/`).
