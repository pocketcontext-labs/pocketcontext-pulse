// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Safe, reusable 1-click backend launcher for PocketContext mirror Chrome
 * extensions. Validates `http:` / `https:` server URLs, respects exact-origin
 * (including localhost port) isolation, and focuses an already-open tab before
 * creating a duplicate one.
 */

export interface ChromeTabLike {
  id?: number;
  url?: string;
  windowId?: number;
  active?: boolean;
}

export interface ChromeTabsApiLike {
  query?: (queryInfo: { currentWindow?: boolean; active?: boolean }) => Promise<ChromeTabLike[]>;
  update?: (tabId: number, updateProperties: { active?: boolean; url?: string }) => Promise<unknown>;
  create?: (createProperties: { url: string; active?: boolean }) => Promise<unknown>;
}

export interface ChromeWindowsApiLike {
  update?: (windowId: number, updateInfo: { focused?: boolean }) => Promise<unknown>;
}

export interface OpenBackendTabOptions {
  /** Optional path or hash route (e.g. `#/videos/abc`). Defaults to `/` when omitted. */
  path?: string;
  /** Reuse an already-open tab on the same origin. Defaults to `true` for root, `false` when `path` is set. */
  reuseExisting?: boolean;
  /** Always open a new tab (e.g. Ctrl/Cmd/Shift-click). */
  forceNewTab?: boolean;
  /** Injectable `chrome.tabs` API for testing. */
  tabsApi?: ChromeTabsApiLike | null;
  /** Injectable `chrome.windows` API for testing. */
  windowsApi?: ChromeWindowsApiLike | null;
  /** Fallback opener when `chrome.tabs` is unavailable. */
  openWindow?: (url: string) => void;
}

export interface OpenBackendTabResult {
  ok: boolean;
  url: string;
  action: "focused" | "created" | "fallback" | "invalid";
  tabId?: number;
}

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i;
const EXPLICIT_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Normalizes and validates a PocketContext mirror server URL.
 * Accepts only `http:` and `https:` URLs, strips query/hash/trailing slashes,
 * and returns `""` for empty, malformed, or unsafe schemes (`javascript:`, `chrome:`, etc.).
 */
export function normalizeBackendUrl(rawUrl: string | null | undefined): string {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return "";

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    // Reject any non-HTTP explicit scheme such as javascript:, data:, chrome:, file:.
    if (EXPLICIT_SCHEME_RE.test(candidate) && !LOCAL_HOST_RE.test(candidate)) {
      return "";
    }
    candidate = LOCAL_HOST_RE.test(candidate) ? `http://${candidate}` : `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return "";
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "";
  }
  if (!parsed.hostname) {
    return "";
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}

/**
 * Builds a validated backend URL (root `/` or optional path/hash route).
 * Returns `""` if `rawServerUrl` is invalid.
 */
export function buildBackendUrl(rawServerUrl: string | null | undefined, pathOrHash?: string): string {
  const base = normalizeBackendUrl(rawServerUrl);
  if (!base) return "";
  const suffix = String(pathOrHash ?? "").trim();
  if (!suffix || suffix === "/") return `${base}/`;
  if (suffix.startsWith("#")) return `${base}/${suffix}`;
  if (suffix.startsWith("/")) return `${base}${suffix}`;
  return `${base}/${suffix}`;
}

function getTabOrigin(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function defaultTabsApi(): ChromeTabsApiLike | null {
  const g = typeof globalThis !== "undefined" ? (globalThis as { chrome?: { tabs?: ChromeTabsApiLike } }) : null;
  return g?.chrome?.tabs ?? null;
}

function defaultWindowsApi(): ChromeWindowsApiLike | null {
  const g =
    typeof globalThis !== "undefined" ? (globalThis as { chrome?: { windows?: ChromeWindowsApiLike } }) : null;
  return g?.chrome?.windows ?? null;
}

/**
 * Opens the configured PocketContext mirror web app from an extension popup.
 * When opening the app root, focuses an existing tab on the exact same origin
 * (preferring the current window) instead of spawning duplicate tabs.
 */
export async function openBackendTab(
  rawServerUrl: string | null | undefined,
  options: OpenBackendTabOptions = {},
): Promise<OpenBackendTabResult> {
  const targetUrl = buildBackendUrl(rawServerUrl, options.path);
  if (!targetUrl) {
    return { ok: false, url: "", action: "invalid" };
  }

  const targetOrigin = getTabOrigin(targetUrl);
  const hasExplicitPath = Boolean(String(options.path ?? "").trim() && String(options.path ?? "").trim() !== "/");
  const reuseExisting = !options.forceNewTab && (options.reuseExisting ?? !hasExplicitPath);

  const tabsApi = options.tabsApi !== undefined ? options.tabsApi : defaultTabsApi();
  const windowsApi = options.windowsApi !== undefined ? options.windowsApi : defaultWindowsApi();

  if (tabsApi && typeof tabsApi.create === "function") {
    if (reuseExisting && typeof tabsApi.query === "function" && typeof tabsApi.update === "function") {
      try {
        const currentWindowTabs = await tabsApi.query({ currentWindow: true });
        let match = currentWindowTabs.find((t) => t.id !== undefined && getTabOrigin(t.url) === targetOrigin);
        if (!match) {
          const allTabs = await tabsApi.query({});
          match = allTabs.find((t) => t.id !== undefined && getTabOrigin(t.url) === targetOrigin);
        }
        if (match && match.id !== undefined) {
          const updateProps: { active: boolean; url?: string } = { active: true };
          if (hasExplicitPath) {
            updateProps.url = targetUrl;
          }
          await tabsApi.update(match.id, updateProps);
          if (match.windowId !== undefined && windowsApi && typeof windowsApi.update === "function") {
            try {
              await windowsApi.update(match.windowId, { focused: true });
            } catch {
              // Focusing another window is best-effort.
            }
          }
          return { ok: true, url: targetUrl, action: "focused", tabId: match.id };
        }
      } catch {
        // Fall through to creating a new tab if query/update fails.
      }
    }

    await tabsApi.create({ url: targetUrl, active: true });
    return { ok: true, url: targetUrl, action: "created" };
  }

  if (typeof options.openWindow === "function") {
    options.openWindow(targetUrl);
    return { ok: true, url: targetUrl, action: "fallback" };
  }
  if (typeof window !== "undefined" && typeof window.open === "function") {
    window.open(targetUrl, "_blank", "noopener,noreferrer");
    return { ok: true, url: targetUrl, action: "fallback" };
  }
  return { ok: false, url: targetUrl, action: "invalid" };
}
