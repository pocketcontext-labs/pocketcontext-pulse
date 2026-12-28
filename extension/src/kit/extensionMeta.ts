// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Shared Chrome extension metadata & ingest header helpers.
 * Automatically attaches `X-Extension-Version` (from `manifest.json`) to every
 * `/api/ingest/*` request so the Mirror server can detect version drift and
 * guide the owner to update their unpacked extension in place.
 */

export const EXTENSION_VERSION_HEADER = "X-Extension-Version";

interface ManifestLike {
  version?: string;
  version_name?: string;
}

interface ChromeRuntimeLike {
  runtime?: {
    getManifest?: () => ManifestLike;
  };
}

export function getExtensionVersion(chromeLike?: ChromeRuntimeLike): string {
  try {
    const rt = chromeLike ?? (typeof globalThis !== "undefined" ? (globalThis as { chrome?: ChromeRuntimeLike }).chrome : undefined);
    const manifest = rt?.runtime?.getManifest?.();
    const raw = manifest?.version_name || manifest?.version || "";
    return String(raw).trim();
  } catch {
    return "";
  }
}

export function buildIngestHeaders(
  tokenHeaderName: string,
  token: string,
  extra?: Record<string, string>,
  chromeLike?: ChromeRuntimeLike,
): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  const cleanToken = String(token ?? "").trim();
  if (tokenHeaderName && cleanToken) {
    headers[tokenHeaderName] = cleanToken;
  }
  const version = getExtensionVersion(chromeLike);
  if (version) {
    headers[EXTENSION_VERSION_HEADER] = version;
  }
  return headers;
}
