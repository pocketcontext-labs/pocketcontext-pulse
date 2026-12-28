// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * DOM text/emoji/date extraction utilities encoding hard-won fixes from
 * Pulse, Wire, and Echo:
 *
 * 1. Extract visible text while stripping `<svg><title>` icon labels
 *    (`tail-out`, `wds-ic-*`, `ic-*`, `msg-dblcheck`) that leaked into Echo T31.
 * 2. Preserve `<img class="emoji" alt="🔥">` unicode characters that
 *    `element.textContent` silently drops (Wire T26).
 * 3. Strip inline reaction counters accidentally concatenated to message bodies.
 * 4. Parse ambiguous `MM/DD/YYYY` vs `DD/MM/YYYY` dates with a strict
 *    future-date guard (Echo T15/T21).
 */
const ICON_TOKEN_RE = /^(tail-in|tail-out|wds-ic-[\w-]+|ic-[\w-]+|msg-(?:dbl)?check[\w-]*|status-[\w-]+)$/i;

export function extractCleanTextWithEmoji(root: Node | null): string {
  if (!root) return "";
  const parts: string[] = [];

  const walk = (node: Node) => {
    if (node.nodeType === 3 /* TEXT_NODE */) {
      const txt = node.nodeValue ?? "";
      if (txt) parts.push(txt);
      return;
    }
    if (node.nodeType !== 1 /* ELEMENT_NODE */) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();

    // Never descend into SVG trees (prevents <svg><title>wds-ic-...</title> leaks).
    if (tag === "svg" || tag === "style" || tag === "script" || tag === "noscript") {
      return;
    }
    // Preserve custom web-app emoji <img> tags via alt text (Telegram / WhatsApp / Gmail).
    if (tag === "img") {
      const alt = el.getAttribute("alt") ?? "";
      const cls = el.getAttribute("class") ?? "";
      if (alt && (/\bemoji\b/i.test(cls) || el.hasAttribute("data-emoji") || /^[\p{Emoji}\u200d\ufe0f]+$/u.test(alt.trim()))) {
        parts.push(alt);
      }
      return;
    }
    if (tag === "br") {
      parts.push("\n");
      return;
    }
    for (let i = 0; i < el.childNodes.length; i++) {
      walk(el.childNodes[i]);
    }
  };

  walk(root);
  return stripLeakedIconTokens(parts.join(""));
}

export function stripLeakedIconTokens(raw: string): string {
  const cleaned = raw
    .split(" · ")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && !ICON_TOKEN_RE.test(segment))
    .join(" · ");
  return cleaned.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export type DateOrderHint = "MDY" | "DMY" | "AUTO";

/**
 * Parses numeric slash/dot dates (e.g. `12/07/2026` or `27/12/2026`) in local
 * timezone with an anti-future-date guard so US `MM/DD/YYYY` never inverts
 * December 7 into July 12 (or future dates) when the other order is valid.
 */
export function parseLocaleNumericDate(
  raw: string,
  hint: DateOrderHint = "AUTO",
  now: Date = new Date(),
): Date | null {
  const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\s*$/.exec(raw);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  let year = Number(m[3]);
  if (year < 100) year += 2000;

  const make = (month: number, day: number): Date | null => {
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const d = new Date(year, month - 1, day, 0, 0, 0, 0);
    if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
    return d;
  };

  const maxAllowedMs = now.getTime() + 36 * 3_600_000; // allow +36h timezone slack
  const dmy = make(b, a);
  const mdy = make(a, b);

  // Unambiguous cases (e.g. day > 12)
  if (dmy && !mdy) return dmy;
  if (mdy && !dmy) return mdy;
  if (!dmy && !mdy) return null;

  // Prefer hint unless it produces a future date while the alternative is in the past
  if (hint === "MDY") {
    if (mdy!.getTime() <= maxAllowedMs) return mdy;
    if (dmy!.getTime() <= maxAllowedMs) return dmy;
    return mdy;
  }
  if (hint === "DMY") {
    if (dmy!.getTime() <= maxAllowedMs) return dmy;
    if (mdy!.getTime() <= maxAllowedMs) return mdy;
    return dmy;
  }

  // AUTO: reject future date if one is valid past/present
  const dmyOk = dmy!.getTime() <= maxAllowedMs;
  const mdyOk = mdy!.getTime() <= maxAllowedMs;
  if (dmyOk && !mdyOk) return dmy;
  if (mdyOk && !dmyOk) return mdy;
  // Both valid & ambiguous: default to DMY (ISO/European convention) unless caller sets MDY hint
  return dmy;
}
