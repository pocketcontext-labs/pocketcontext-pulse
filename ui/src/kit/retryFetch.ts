// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Resilient read-only fetch helper for Drop microVM cold-resume transitions.
 *
 * Retries transient network / 502 / 503 responses on idempotent read requests
 * so resuming a suspended microVM never flashes a raw "Failed to fetch" banner.
 */
export interface RetryFetchOptions extends RequestInit {
  maxAttempts?: number;
  baseDelayMs?: number;
  fetchImpl?: typeof fetch;
}

export async function retryReadFetch(
  input: RequestInfo | URL,
  opts: RetryFetchOptions = {},
): Promise<Response> {
  const { maxAttempts = 3, baseDelayMs = 250, fetchImpl = fetch, ...init } = opts;
  const method = (init.method || "GET").toUpperCase();
  const isRead = method === "GET" || method === "HEAD" || init.headers && "X-PC-Idempotent-Read" in Object(init.headers);
  const attempts = isRead ? Math.max(1, maxAttempts) : 1;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetchImpl(input, init);
      if (attempt < attempts && (res.status === 502 || res.status === 503 || res.status === 504)) {
        await new Promise((r) => setTimeout(r, baseDelayMs * attempt));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < attempts) {
        await new Promise((r) => setTimeout(r, baseDelayMs * attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}
