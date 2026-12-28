// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * URL hash router ensuring every entity and view state in a PocketContext
 * mirror is deep-linkable and supports browser Back/Forward navigation.
 */
export interface ParsedHashRoute {
  segments: string[];
  query: Record<string, string>;
  rawHash: string;
}

export function parseHashRoute(hash: string): ParsedHashRoute {
  const cleaned = (hash || "#/").replace(/^#/, "");
  const [pathPart, queryPart = ""] = cleaned.split("?");
  const segments = pathPart
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });

  const query: Record<string, string> = {};
  if (queryPart) {
    const params = new URLSearchParams(queryPart);
    for (const [k, v] of params.entries()) {
      query[k] = v;
    }
  }

  return { segments, query, rawHash: "#" + (cleaned.startsWith("/") ? cleaned : "/" + cleaned) };
}

export function buildHashRoute(
  segments: Array<string | number>,
  query?: Record<string, string | number | boolean | null | undefined>,
): string {
  const path = "/" + segments.map((s) => encodeURIComponent(String(s))).join("/");
  const params = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      params.set(k, String(v));
    }
  }
  const qs = params.toString();
  return qs ? `#${path}?${qs}` : `#${path}`;
}

export function navigateHash(
  win: Pick<Window, "location">,
  segments: Array<string | number>,
  query?: Record<string, string | number | boolean | null | undefined>,
): string {
  const target = buildHashRoute(segments, query);
  if (win.location.hash !== target) {
    win.location.hash = target;
  }
  return target;
}
