// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Shared client-side global search helpers for PocketContext Mirror UIs:
 * - Global Cmd+K / Ctrl+K keyboard shortcut registration
 * - XSS-safe highlight segment splitting (plain text segments, no raw HTML injection)
 * - Local recent search history persistence
 */

export interface HighlightSegment {
  text: string;
  hit: boolean;
}

/**
 * Registers a global Cmd+K / Ctrl+K shortcut listener. Returns an unsubscribe
 * callback for React `useEffect` cleanup.
 */
export function registerGlobalSearchShortcut(onTrigger: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
      event.preventDefault();
      onTrigger();
    }
  };
  window.addEventListener("keydown", handler);
  return () => window.removeEventListener("keydown", handler);
}

/**
 * Splits `text` into plain / matched segments for safe `<mark>` rendering
 * without HTML string injection.
 */
export function splitHighlightSegments(text: string, terms: string[]): HighlightSegment[] {
  if (!text) return [];
  const cleanTerms = Array.from(
    new Set(
      (terms || [])
        .map((t) => String(t || "").trim())
        .filter((t) => t.length >= 2),
    ),
  ).sort((a, b) => b.length - a.length);
  if (cleanTerms.length === 0) return [{ text, hit: false }];

  const escaped = cleanTerms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${escaped.join("|")})`, "gi");
  const out: HighlightSegment[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      out.push({ text: text.slice(last, m.index), hit: false });
    }
    out.push({ text: m[0], hit: true });
    last = m.index + m[0].length;
    if (m[0].length === 0) {
      re.lastIndex++;
    }
  }
  if (last < text.length) {
    out.push({ text: text.slice(last), hit: false });
  }
  return out;
}

export function loadRecentSearches(storageKey: string, max = 8): string[] {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .slice(0, max);
  } catch {
    return [];
  }
}

export function saveRecentSearch(storageKey: string, query: string, max = 8): string[] {
  const q = query.trim();
  if (q.length < 2) return loadRecentSearches(storageKey, max);
  const existing = loadRecentSearches(storageKey, max);
  const next = [q, ...existing.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, max);
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // ignore storage quota failures
  }
  return next;
}

export function clearRecentSearches(storageKey: string): void {
  try {
    window.localStorage.removeItem(storageKey);
  } catch {
    // ignore
  }
}
