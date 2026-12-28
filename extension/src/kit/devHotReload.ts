// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Dev-only Chrome MV3 extension hot-reload & error sink helper.
 *
 * Eliminates the ~70 manual `chrome://extensions` reloads observed across
 * Pulse, Wire, and Echo. MUST be tree-shaken out of production release builds
 * by guarding calls behind `if (process.env.DEV_HOT_RELOAD === "1")`.
 */
export interface DevReloadConfig {
  bridgeUrl: string; // e.g. http://127.0.0.1:18999
  pollIntervalMs?: number;
  onBeforeReload?: () => void;
}

export function startDevHotReloadPolling(
  cfg: DevReloadConfig,
  deps: {
    fetchImpl?: typeof fetch;
    reloadExtension: () => void;
  },
): () => void {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const intervalMs = Math.max(500, cfg.pollIntervalMs ?? 1500);
  let lastBuildId = "";
  let stopped = false;

  const tick = async () => {
    if (stopped) return;
    try {
      const res = await fetchImpl(`${cfg.bridgeUrl.replace(/\/$/, "")}/dev/build-id`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const body = (await res.json()) as { buildId?: string };
      const next = (body.buildId || "").trim();
      if (!next) return;
      if (!lastBuildId) {
        lastBuildId = next;
        return;
      }
      if (next !== lastBuildId) {
        lastBuildId = next;
        cfg.onBeforeReload?.();
        deps.reloadExtension();
      }
    } catch {
      // Dev bridge offline — ignore silently.
    }
  };

  void tick();
  const handle = setInterval(() => void tick(), intervalMs);
  return () => {
    stopped = true;
    clearInterval(handle);
  };
}

export async function reportDevExtensionError(
  bridgeUrl: string,
  payload: { source: string; message: string; stack?: string; statusCode?: number },
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  try {
    await fetchImpl(`${bridgeUrl.replace(/\/$/, "")}/dev/ext-error`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, at: new Date().toISOString() }),
    });
  } catch {
    // Ignore when bridge is not running.
  }
}
