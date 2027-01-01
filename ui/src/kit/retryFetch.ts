// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Resilient read-only fetch & stale-while-revalidate refresh helpers for Drop
 * microVM cold-resume transitions and laptop sleep/wake reconnects.
 *
 * Retries transient network drops ("Failed to fetch", "Load failed") and
 * 502/503/504 responses on idempotent read requests across a ~6-8s exponential
 * backoff window so resuming a suspended microVM never flashes a raw error.
 */
export interface RetryFetchOptions extends RequestInit {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterFactor?: number;
  fetchImpl?: typeof fetch;
}

const TRANSIENT_STATUSES = new Set([408, 502, 503, 504]);

function hasHeaderCaseInsensitive(headers: HeadersInit | undefined, name: string): boolean {
  if (!headers) return false;
  const target = name.toLowerCase();
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    return headers.has(name);
  }
  if (Array.isArray(headers)) {
    return headers.some(([k]) => k.toLowerCase() === target);
  }
  return Object.keys(headers).some((k) => k.toLowerCase() === target);
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name: unknown }).name) : "";
  return name === "AbortError";
}

export function isTransientNetworkError(err: unknown): boolean {
  if (isAbortError(err)) return false;
  if (err instanceof TypeError) return true;
  if (err && typeof err === "object" && "message" in err) {
    const msg = String((err as { message: unknown }).message || "").toLowerCase();
    return (
      msg.includes("failed to fetch") ||
      msg.includes("load failed") ||
      msg.includes("networkerror") ||
      msg.includes("network request failed") ||
      msg.includes("fetch failed")
    );
  }
  return false;
}

function waitWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function retryReadFetch(
  input: RequestInfo | URL,
  opts: RetryFetchOptions = {},
): Promise<Response> {
  const {
    maxAttempts = 5,
    baseDelayMs = 400,
    maxDelayMs = 4000,
    jitterFactor = 0.15,
    fetchImpl = fetch,
    ...init
  } = opts;
  const method = (init.method || "GET").toUpperCase();
  const isRead =
    method === "GET" ||
    method === "HEAD" ||
    hasHeaderCaseInsensitive(init.headers, "X-PC-Idempotent-Read");
  const attempts = isRead ? Math.max(1, maxAttempts) : 1;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (init.signal?.aborted) {
      throw init.signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    try {
      const res = await fetchImpl(input, init);
      if (attempt < attempts && TRANSIENT_STATUSES.has(res.status)) {
        const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
        const jitter = jitterFactor > 0 ? Math.round(expDelay * jitterFactor * Math.random()) : 0;
        await waitWithAbort(expDelay + jitter, init.signal);
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (isAbortError(err) || attempt >= attempts) {
        throw err;
      }
      const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
      const jitter = jitterFactor > 0 ? Math.round(expDelay * jitterFactor * Math.random()) : 0;
      await waitWithAbort(expDelay + jitter, init.signal);
    }
  }
  throw lastErr;
}

export interface VisibilityRefreshOptions {
  onRefresh: () => void;
  debounceMs?: number;
  minIntervalMs?: number;
  doc?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  win?: Pick<Window, "addEventListener" | "removeEventListener">;
  now?: () => number;
}

export interface VisibilityRefreshController {
  start(): void;
  stop(): void;
  triggerNow(): void;
}

/**
 * Debounces tab-visibility and browser-online wake events so returning to an
 * idle tab after laptop sleep or Drop microVM suspension never bursts
 * immediate network calls before Wi-Fi/TLS reconnects.
 */
export function createVisibilityRefreshController(
  opts: VisibilityRefreshOptions,
): VisibilityRefreshController {
  const debounceMs = opts.debounceMs ?? 600;
  const minIntervalMs = opts.minIntervalMs ?? 2000;
  const now = opts.now ?? (() => Date.now());
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : undefined);
  const win = opts.win ?? (typeof window !== "undefined" ? window : undefined);

  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastTriggeredAt = 0;
  let active = false;

  const fire = () => {
    timer = null;
    if (!active) return;
    if (doc && doc.visibilityState !== "visible") return;
    const t = now();
    if (lastTriggeredAt > 0 && t - lastTriggeredAt < minIntervalMs) return;
    lastTriggeredAt = t;
    opts.onRefresh();
  };

  const schedule = () => {
    if (!active) return;
    if (doc && doc.visibilityState !== "visible") return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(fire, debounceMs);
  };

  const onVisibilityChange = () => {
    if (!doc || doc.visibilityState === "visible") {
      schedule();
    } else if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const onOnline = () => {
    schedule();
  };

  return {
    start() {
      if (active) return;
      active = true;
      doc?.addEventListener("visibilitychange", onVisibilityChange);
      win?.addEventListener("online", onOnline);
    },
    stop() {
      if (!active) return;
      active = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      doc?.removeEventListener("visibilitychange", onVisibilityChange);
      win?.removeEventListener("online", onOnline);
    },
    triggerNow() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      lastTriggeredAt = now();
      opts.onRefresh();
    },
  };
}
