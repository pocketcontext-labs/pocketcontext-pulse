// Strictly passive, read-only DOM extractor for LinkedIn Flagship Web pages.
// NEVER mutates the DOM, NEVER triggers scrolling/clicks, and NEVER initiates
// extra network requests. Complements the React Flight stream parser by reading
// the already-rendered text on /in/<slug>/, /mynetwork/invite-connect/connections/,
// and people cards, merging with the Flight slug -> member_urn identity cache.

import {
  extractCleanTextWithEmoji,
  parseLocaleNumericDate,
  stripLeakedIconTokens,
} from "./kit";
import {
  decodeSnowflakeTime,
  lookupProfileIdentity,
  parseRoleFromHeadline,
  type ProfileIdentityHint,
  type StructuredBatch,
  type StructuredCatchupEvent,
  type StructuredComment,
  type StructuredConnection,
  type StructuredConversation,
  type StructuredExperience,
  type StructuredFollow,
  type StructuredMessage,
  type StructuredNotification,
  type StructuredOrganization,
  type StructuredPost,
  type StructuredProfile,
} from "./flagship";

export type IdentityLookup = (slug: string) => ProfileIdentityHint | undefined;

const SKIP_LINE_EXACT = new Set([
  "connect",
  "message",
  "follow",
  "following",
  "pending",
  "more",
  "open to",
  "add profile section",
  "enhance profile",
  "resources",
  "contact info",
  "informazioni di contatto",
  "remove connection",
  "rimuovi collegamento",
  "collegati",
  "messaggio",
  "segui",
  "segui già",
  "altro",
  "in sospeso",
  "see more",
  "…see more",
  "...see more",
  "show more",
  "vedi altro",
  "…altro",
  "verified",
  "verificato",
  "she/her",
  "he/him",
  "they/them",
  "(she/her)",
  "(he/him)",
  "(they/them)",
  "1st",
  "2nd",
  "3rd",
  "3rd+",
  "1°",
  "2°",
  "3°",
  "3°+",
  "• 1st",
  "• 2nd",
  "• 3rd",
  "• 3rd+",
  "· 1st",
  "· 2nd",
  "· 3rd",
  "· 3rd+",
  "• 1°",
  "• 2°",
  "• 3°",
  "· 1°",
  "· 2°",
  "· 3°",
  "you",
  "tu",
]);

const ITALIAN_MONTHS: Record<string, string> = {
  gen: "Jan",
  gennaio: "Jan",
  feb: "Feb",
  febbraio: "Feb",
  mar: "Mar",
  marzo: "Mar",
  apr: "Apr",
  aprile: "Apr",
  mag: "May",
  maggio: "May",
  giu: "Jun",
  giugno: "Jun",
  lug: "Jul",
  luglio: "Jul",
  ago: "Aug",
  agosto: "Aug",
  set: "Sep",
  sett: "Sep",
  settembre: "Sep",
  ott: "Oct",
  ottobre: "Oct",
  nov: "Nov",
  novembre: "Nov",
  dic: "Dec",
  dicembre: "Dec",
};

function cleanWhitespace(s: string): string {
  return s.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function splitName(fullName: string): { first?: string; last?: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return {};
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

function extractCompanySlugFromHref(href: string): { slug: string; url: string } {
  if (!href) return { slug: "", url: "" };
  try {
    const u = new URL(href, "https://www.linkedin.com");
    if (!u.hostname.endsWith("linkedin.com")) return { slug: "", url: "" };
    const m = /^\/(company|school)\/([^/?#]+)/i.exec(u.pathname);
    if (!m || !m[2]) return { slug: "", url: "" };
    const kind = m[1].toLowerCase();
    let slug = m[2];
    try {
      slug = decodeURIComponent(slug);
    } catch {
      // keep raw
    }
    slug = slug.trim().toLowerCase();
    if (!slug || slug === "unavailable" || slug === "unknown" || slug === "setup" || slug === "new" || slug === "404") {
      return { slug: "", url: "" };
    }
    return { slug, url: `https://www.linkedin.com/${kind}/${encodeURIComponent(slug)}/` };
  } catch {
    return { slug: "", url: "" };
  }
}

export function extractSlugFromHref(href: string): { slug: string; url: string } {
  if (!href) return { slug: "", url: "" };
  try {
    const u = new URL(href, "https://www.linkedin.com");
    if (!u.hostname.endsWith("linkedin.com")) return { slug: "", url: "" };
    const m = /^\/in\/([^/?#]+)/i.exec(u.pathname);
    if (!m || !m[1]) return { slug: "", url: "" };
    let slug = m[1];
    try {
      slug = decodeURIComponent(slug);
    } catch {
      // Keep raw slug if malformed percent-encoding.
    }
    slug = slug.trim();
    // Preserve exact case for case-sensitive LinkedIn opaque member IDs (ACoAA.../ACwAA...).
    if (!/^AC[ow][A-Za-z0-9_-]{18,}$/.test(slug)) {
      slug = slug.toLowerCase();
    }
    if (!slug || slug.startsWith(":") || slug === "me" || slug === "unavailable" || slug === "unknown") {
      return { slug: "", url: "" };
    }
    return { slug, url: `https://www.linkedin.com/in/${encodeURIComponent(slug)}/` };
  } catch {
    return { slug: "", url: "" };
  }
}

export function parseConnectedOnText(raw: string): { iso: string; precision: string } {
  const s = cleanWhitespace(raw);
  // English: "Connected on December 20, 2026" or "Connected on Dec 20, 2026"
  const en = /connected on\s+([A-Za-z]+\s+\d{1,2},?\s+\d{4})/i.exec(s);
  if (en) {
    const ms = Date.parse(en[1]);
    if (Number.isFinite(ms)) {
      return { iso: new Date(ms).toISOString(), precision: "day" };
    }
  }
  // Italian: "Collegamento creato il 20 dic 2026" or "Connesso il 20 dicembre 2026"
  const it = /(?:collegamento creato il|connesso il)\s+(\d{1,2})\s+([a-zà]+)\s+(\d{4})/i.exec(s);
  if (it) {
    const mon = ITALIAN_MONTHS[it[2].toLowerCase()];
    if (mon) {
      const ms = Date.parse(`${mon} ${it[1]}, ${it[3]}`);
      if (Number.isFinite(ms)) {
        return { iso: new Date(ms).toISOString(), precision: "day" };
      }
    }
  }
  // Numeric slash/dot dates (e.g. "Connected on 12/20/2026" or "Collegamento creato il 20/12/2026")
  const numEn = /connected on\s+(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})/i.exec(s);
  if (numEn) {
    const d = parseLocaleNumericDate(numEn[1], "MDY");
    if (d) return { iso: new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString(), precision: "day" };
  }
  const numIt = /(?:collegamento creato il|connesso il)\s+(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})/i.exec(s);
  if (numIt) {
    const d = parseLocaleNumericDate(numIt[1], "DMY");
    if (d) return { iso: new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString(), precision: "day" };
  }
  return { iso: "", precision: "" };
}

export function parseFollowerCount(text: string): number {
  const m = /([\d,.]+)\s*(k|m)?\s*(?:followers|follower)\b/i.exec(text);
  if (!m) return 0;
  let num = Number.parseFloat(m[1].replace(/,/g, ""));
  if (!Number.isFinite(num) || num <= 0) return 0;
  const suffix = (m[2] || "").toLowerCase();
  if (suffix === "k") num *= 1000;
  if (suffix === "m") num *= 1_000_000;
  return Math.round(num);
}

export function parseConnectionDegree(text: string): string {
  const m = /(?:^|[\s•·])(1st|2nd|3rd\+?|1°|2°|3°\+?)(?:\b|$)/i.exec(text);
  if (!m) return "";
  const raw = m[1].toLowerCase();
  if (raw === "1°") return "1st";
  if (raw === "2°") return "2nd";
  if (raw === "3°") return "3rd";
  if (raw === "3°+") return "3rd+";
  return raw;
}

function getElementText(el: Element): string {
  // In real DOM environments, when `el` is a leaf/inline block (no nested block
  // containers) containing emoji <img> or <svg> icons, use extractCleanTextWithEmoji
  // so unicode emojis are preserved and <svg><title> tokens never leak into text.
  const maybeNode = el as unknown as { nodeType?: number; childNodes?: ArrayLike<Node> };
  if (
    maybeNode.nodeType === 1 &&
    maybeNode.childNodes &&
    typeof el.querySelector === "function" &&
    !el.querySelector("div, p, li, section, article, ul, ol, tr, td") &&
    el.querySelector("svg, img")
  ) {
    const clean = extractCleanTextWithEmoji(el);
    if (clean) return clean;
  }
  // Prefer innerText in real browsers (respects visual line breaks & hidden elements),
  // fall back to textContent in lightweight DOM environments/tests.
  const htmlEl = el as HTMLElement;
  if (typeof htmlEl.innerText === "string" && htmlEl.innerText.trim().length > 0) {
    return stripLeakedIconTokens(htmlEl.innerText);
  }
  return stripLeakedIconTokens(el.textContent || "");
}

function getCleanLines(el: Element, maxLines = 120): string[] {
  const raw = getElementText(el);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/\r?\n/)) {
    const line = cleanWhitespace(part);
    if (!line) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    out.push(line);
    if (out.length >= maxLines) break;
  }
  return out;
}

/**
 * Like `getCleanLines`, but preserves single blank-line (`""`) paragraph breaks
 * whenever LinkedIn renders multi-paragraph posts or About sections so original
 * spacing is faithfully retained.
 */
function getCleanLinesPreserveParagraphs(el: Element, maxLines = 220): string[] {
  const raw = getElementText(el);
  const out: string[] = [];
  const seen = new Set<string>();
  let lastWasBlank = true;
  for (const part of raw.split(/\r?\n/)) {
    const line = cleanWhitespace(part);
    if (!line) {
      if (!lastWasBlank && out.length > 0 && out.length < maxLines) {
        out.push("");
        lastWasBlank = true;
      }
      continue;
    }
    if (seen.has(line)) continue;
    seen.add(line);
    out.push(line);
    lastWasBlank = false;
    if (out.length >= maxLines) break;
  }
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out;
}

function parseNameFromTitle(title: string): string {
  let s = cleanWhitespace(title);
  if (!s) return "";
  s = s.replace(/^\(\d+\)\s*/, "");
  const m = /^(.+?)\s*[|–-]\s*LinkedIn$/i.exec(s);
  if (!m) return "";
  const candidate = m[1].trim();
  // Exclude generic page titles like "Feed", "My Network", "Notifications", "Messaging"
  if (/^(feed|linkedin|my network|notifications|messaging|jobs|search|connections)$/i.test(candidate)) {
    return "";
  }
  return candidate;
}

function isProfilePhotoURL(src: string): boolean {
  if (!src || !src.startsWith("http")) return false;
  const low = src.toLowerCase();
  if (!low.includes("media.licdn.com/dms/image/")) return false;
  if (
    low.includes("company-logo") ||
    low.includes("background") ||
    low.includes("feedshare") ||
    low.includes("article-cover") ||
    low.includes("document-images")
  ) {
    return false;
  }
  return low.includes("profile-");
}

function findAvatarInContainer(container: Element, personName: string): string {
  const imgs = Array.from(container.querySelectorAll("img"));
  const lowerName = personName.toLowerCase();
  let fallback = "";
  for (const img of imgs) {
    const src = img.getAttribute("src") || "";
    if (!isProfilePhotoURL(src)) continue;
    const alt = cleanWhitespace(img.getAttribute("alt") || "").toLowerCase();
    if (lowerName && alt && (alt === lowerName || alt.startsWith(lowerName) || alt.includes(lowerName))) {
      return src;
    }
    if (!fallback) fallback = src;
  }
  return fallback;
}

function isSkippableLine(line: string): boolean {
  const lower = line.toLowerCase();
  if (SKIP_LINE_EXACT.has(lower)) return true;
  if (/^\([^)]{1,20}\)$/.test(line)) return true; // pronouns like (He/Him)
  if (/^(?:\d[\d,.]*[km]?\+?\s+)?(?:connections|collegamenti|followers|follower|mutual connections?|collegamenti in comune)$/i.test(lower)) {
    return true;
  }
  if (/^[\d,]+\s+mutual\s+connection/i.test(lower)) return true;
  if (/^(?:talks about|parla di)\s+#/i.test(lower)) return true;
  return false;
}

function looksLikeLocation(line: string): boolean {
  if (line.length < 3 || line.length > 90) return false;
  if (isSkippableLine(line)) return false;
  if (/[|@]|https?:\/\//i.test(line)) return false;
  if (/\b(?:area|metropolitan|italy|italia|united states|united kingdom|germany|france|spain|switzerland|netherlands|canada|india|singapore|london|milan|milano|rome|roma|new york|san francisco|berlin|paris|zurich|remote)\b/i.test(line)) {
    return true;
  }
  // Common "City, Region, Country" or "City, Country" format with 1-2 commas and short tokens.
  const parts = line.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2 && parts.length <= 3 && parts.every((p) => p.length >= 2 && p.length <= 35 && !/\d{4}/.test(p))) {
    return true;
  }
  return false;
}

function isCompanyLogoURL(src: string): boolean {
  if (!src || !src.startsWith("https://media.licdn.com/dms/image/")) return false;
  const low = src.toLowerCase();
  if (low.includes("company-logo") || low.includes("school-logo") || low.includes("org-logo")) {
    return true;
  }
  if (
    low.includes("profile-") ||
    low.includes("background") ||
    low.includes("feedshare") ||
    low.includes("article-cover") ||
    low.includes("document-images") ||
    low.includes("hero-image") ||
    low.includes("hero_image") ||
    low.includes("banner")
  ) {
    return false;
  }
  return true;
}

function findCompanyLogoInContainer(container: Element): string {
  const imgs = Array.from(container.querySelectorAll("img"));
  let fallback = "";
  for (const img of imgs) {
    const src = (img.getAttribute("src") || (img as HTMLImageElement).currentSrc || "").trim();
    if (!isCompanyLogoURL(src)) continue;
    const low = src.toLowerCase();
    if (low.includes("company-logo") || low.includes("school-logo") || low.includes("org-logo")) {
      return src;
    }
    if (!fallback) fallback = src;
  }
  return fallback;
}

function cleanCompanyLogoAlt(alt: string): string {
  const s = cleanWhitespace(alt)
    .replace(/^(?:logo\s+(?:of|for|di|de)\s+)/i, "")
    .replace(/\s+(?:company\s+|school\s+)?logo$/i, "")
    .trim();
  if (s.length < 2 || s.length > 90 || isSkippableLine(s)) return "";
  return s;
}

const LINKEDIN_FOOTER_MARKERS = [
  "accessibility",
  "talent solutions",
  "community guidelines",
  "marketing solutions",
  "privacy & terms",
  "ad choices",
  "sales solutions",
  "safety center",
  "linkedin corporation",
  "small business",
];

function isLinkedInFooterBoilerplate(text: string): boolean {
  const low = (text || "").toLowerCase();
  if (!low) return false;
  let hits = 0;
  for (const m of LINKEDIN_FOOTER_MARKERS) {
    if (low.includes(m)) {
      hits++;
      if (hits >= 2) return true;
    }
  }
  return false;
}

function isInsideNonContentChrome(el: Element): boolean {
  if (typeof el.closest === "function") {
    return el.closest("footer, nav, aside, a") !== null;
  }
  return false;
}

function findSectionByHeading(
  main: Element,
  headings: string[],
  validator?: (el: Element) => boolean,
): Element | null {
  const want = new Set(headings.map((h) => h.toLowerCase()));
  const sections = Array.from(main.querySelectorAll("section"));
  for (const sec of sections) {
    if (typeof sec.closest === "function" && sec.closest("footer, nav, aside")) continue;
    const headingEls = Array.from(sec.querySelectorAll("h2, h3, span, p")).slice(0, 12);
    for (const h of headingEls) {
      if (isInsideNonContentChrome(h)) continue;
      const txt = cleanWhitespace(getElementText(h)).toLowerCase();
      if (want.has(txt)) {
        if (!validator || validator(sec)) return sec;
      }
    }
  }
  // Flagship Web SDUI renders profile sections as nested <div> cards with <h2>/<h3>/<p>/<span> headings.
  const headingCandidates = Array.from(main.querySelectorAll("h2, h3, p, span"));
  for (const h of headingCandidates) {
    if (h.children && h.children.length > 1) continue;
    if (isInsideNonContentChrome(h)) continue;
    const txt = cleanWhitespace(getElementText(h)).toLowerCase();
    if (!want.has(txt)) continue;
    let cur: Element | null = h.parentElement;
    let fallback: Element | null = null;
    for (let d = 0; d < 8 && cur && cur !== main; d++) {
      const tag = (cur.tagName || "").toLowerCase();
      if (tag === "footer" || tag === "nav" || tag === "aside") break;
      const len = getElementText(cur).length;
      // Avoid swallowing the entire profile page (<main> wrapper with >18k chars or multiple sections).
      if (len > 18000) break;
      if (validator) {
        if (validator(cur)) return cur;
      } else if (!fallback && len > txt.length + 40) {
        fallback = cur;
      }
      cur = cur.parentElement;
    }
    if (fallback) return fallback;
  }
  return null;
}

function extractAboutText(main: Element): string {
  const sec = findSectionByHeading(
    main,
    ["About", "Informazioni"],
    (el) => {
      const txt = getElementText(el);
      return txt.length > 20 && !isLinkedInFooterBoilerplate(txt);
    },
  );
  if (!sec) return "";
  const rawLines = getCleanLinesPreserveParagraphs(sec, 80);
  const kept: string[] = [];
  for (const l of rawLines) {
    if (l === "") {
      if (kept.length > 0 && kept[kept.length - 1] !== "") kept.push("");
      continue;
    }
    const low = l.toLowerCase();
    if (
      low === "about" ||
      low === "informazioni" ||
      /^(?:…|\.\.\.)?\s*(?:more|see\s+more|show\s+more|vedi\s+altro|altro)$/i.test(low) ||
      isSkippableLine(l)
    ) {
      continue;
    }
    const cleaned = l.replace(/\s*(?:…|\.\.\.)?\s*(?:more|see\s+more|vedi\s+altro|altro)\s*$/i, "").trim();
    if (cleaned) kept.push(cleaned);
  }
  while (kept.length > 0 && kept[kept.length - 1] === "") kept.pop();
  const text = kept.join("\n").trim();
  if (isLinkedInFooterBoilerplate(text)) return "";
  return text.length >= 10 ? text.slice(0, 4000) : "";
}

const EXP_DATE_RANGE_RE =
  /^(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|gen(?:naio)?|feb(?:braio)?|mar(?:zo)?|apr(?:ile)?|mag(?:gio)?|giu(?:gno)?|lug(?:lio)?|ago(?:sto)?|set(?:tembre)?|ott(?:obre)?|nov(?:embre)?|dic(?:embre)?|mär(?:z)?|mai|okt(?:ober)?|dez(?:ember)?)\s+)?\d{4}\s*[-–—]\s*(?:present|presente|attuale|heute|aktuell|(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|gen(?:naio)?|feb(?:braio)?|mar(?:zo)?|apr(?:ile)?|mag(?:gio)?|giu(?:gno)?|lug(?:lio)?|ago(?:sto)?|set(?:tembre)?|ott(?:obre)?|nov(?:embre)?|dic(?:embre)?|mär(?:z)?|mai|okt(?:ober)?|dez(?:ember)?)\s+)?\d{4})(?:\s*[·•]\s*.+)?$/i;

const EXP_EMPLOYMENT_TYPES_RE =
  /^(?:full-?time|part-?time|contract|self-?employed|freelance|internship|apprenticeship|seasonal|temporary|career\s+break|a tempo pieno|part time|contratto|lavoratore autonomo|tirocinio|pausa di carriera)$/i;

const EXP_WORK_MODE_RE = /^(?:remote|on-?site|hybrid|da remoto|in sede|ibrido)$/i;

const MUTUAL_HIGHLIGHT_RE =
  /^(?:you\s+both\b|you\s+and\s+.+\b(?:worked|studied|attended|know|follow)\b|both\s+of\s+you\b|entrambi\s+|tu\s+e\s+.+\b(?:avete|lavorato|studiato)\b|\d+\s+mutual\s+connections?\b|mutual\s+connections?\b|highlights?$)/i;

function isMutualHighlightText(text: string): boolean {
  const s = cleanWhitespace(text);
  if (!s) return false;
  return MUTUAL_HIGHLIGHT_RE.test(s);
}

function parseExperienceDateLine(line: string): { dateRange: string; duration?: string; isCurrent: boolean } | null {
  if (!EXP_DATE_RANGE_RE.test(line.trim())) return null;
  const parts = line.split(/\s*[·•]\s*/).map((s) => s.trim()).filter(Boolean);
  const dateRange = parts[0] || line.trim();
  const duration = parts[1] || undefined;
  const isCurrent = /\b(?:present|presente|attuale|heute|aktuell)\b/i.test(dateRange);
  return { dateRange, duration, isCurrent };
}

function parseExperienceSkillsLine(line: string): string[] | null {
  const cleaned = line.replace(/^[◆◇♦❖•·\s]+/, "").trim();
  if (!cleaned) return null;
  if (/^skills\s*:/i.test(cleaned)) {
    return cleaned
      .replace(/^skills\s*:/i, "")
      .split(/\s*[·•,]\s*/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 60 && !/^\+\d+\s+skills?$/i.test(s));
  }
  const andSkills = /^(.+?)\s+and\s+\+\d+\s+skills?$/i.exec(cleaned);
  if (andSkills) {
    return andSkills[1]
      .split(/\s*,\s*/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 60);
  }
  return null;
}

/**
 * Extracts structured work Experience entries (title, company, slug/URL, logo,
 * employment type, dates, location, full description, skills) from a container
 * (either the Experience section on `/in/<slug>/` or `<main>` on `/in/<slug>/details/experience/`).
 */
function extractExperiencesFromContainer(sec: Element): StructuredExperience[] {
  // 1. Collect leaf-most <li> items containing an experience date range.
  const allDateLis: Element[] = Array.from(sec.querySelectorAll("li")).filter((li) => {
    const lines = getCleanLines(li, 40);
    return lines.some((l) => EXP_DATE_RANGE_RE.test(l));
  });
  const liCards: Element[] = allDateLis.filter(
    (li) => !allDateLis.some((other) => other !== li && li.contains(other)),
  );

  // 2. ALSO scan for non-<li> date-anchored cards (Flagship Web SDUI often renders
  // single-role experiences as <div> cards alongside nested <ul><li> multi-role companies!).
  const divCards = new Set<Element>();
  for (const el of Array.from(sec.querySelectorAll("span, p, div"))) {
    if (el.children.length > 1) continue;
    const txt = cleanWhitespace(getElementText(el));
    if (!EXP_DATE_RANGE_RE.test(txt)) continue;
    if (liCards.some((li) => li.contains(el))) continue;
    // Walk up to the largest ancestor inside `sec` containing ONLY this single date range.
    let best: Element = el;
    let cur: Element | null = el.parentElement;
    for (let d = 0; d < 10 && cur && cur !== sec; d++) {
      // Never swallow an existing <li> role card from another experience.
      if (liCards.some((li) => cur!.contains(li))) break;
      const curLines = getCleanLines(cur, 80);
      const dateLineCount = curLines.filter((l) => EXP_DATE_RANGE_RE.test(l)).length;
      if (dateLineCount > 1) break;
      best = cur;
      cur = cur.parentElement;
    }
    divCards.add(best);
  }

  const combined = [...liCards, ...Array.from(divCards)];
  const rawCards = combined.filter(
    (c, idx) =>
      combined.indexOf(c) === idx &&
      !combined.some((other) => other !== c && c.contains(other)),
  );

  // Preserve visual document order so current/most-recent roles stay first.
  rawCards.sort((a, b) => {
    if (a === b || typeof a.compareDocumentPosition !== "function") return 0;
    const pos = a.compareDocumentPosition(b);
    if (pos & 4) return -1; // Node.DOCUMENT_POSITION_FOLLOWING
    if (pos & 2) return 1; // Node.DOCUMENT_POSITION_PRECEDING
    return 0;
  });

  const out: StructuredExperience[] = [];
  const seen = new Set<string>();

  for (const card of rawCards) {
    const rawLines = getCleanLinesPreserveParagraphs(card, 120);
    const lines = rawLines.filter((l) => l !== "");
    if (lines.length < 2) continue;

    // Locate the date range line index inside both `lines` (compact) and `rawLines` (with paragraph breaks).
    const dateIdx = lines.findIndex((l) => EXP_DATE_RANGE_RE.test(l));
    if (dateIdx < 1) continue;
    const dateParsed = parseExperienceDateLine(lines[dateIdx]);
    if (!dateParsed) continue;
    const rawDateIdx = rawLines.findIndex((l) => EXP_DATE_RANGE_RE.test(l));

    // Look for company link & logo on the card, or walk up ancestors (up to 6 levels inside `sec`)
    // to find a grouped multi-role company wrapper (e.g. Delivery Hero header + nested roles).
    let companySlug = "";
    let companyUrl = "";
    let companyLogoUrl = findCompanyLogoInContainer(card);
    let groupedCompanyName = "";

    const searchLinkContainers: Element[] = [card];
    const outerLi = typeof card.closest === "function" ? card.parentElement?.closest("li") : null;
    if (outerLi && sec.contains(outerLi) && outerLi !== card) {
      searchLinkContainers.push(outerLi);
    }
    let anc: Element | null = card.parentElement;
    let bestGroupAnc: Element | null = null;
    for (let depth = 0; depth < 6 && anc && anc !== sec; depth++) {
      const ancSlugs = new Set<string>();
      for (const a of Array.from(anc.querySelectorAll('a[href*="/company/"], a[href*="/school/"]'))) {
        const s = extractCompanySlugFromHref(a.getAttribute("href") || "").slug;
        if (s) ancSlugs.add(s);
      }
      if (ancSlugs.size > 1) break;
      if (ancSlugs.size === 1) {
        bestGroupAnc = anc;
      }
      anc = anc.parentElement;
    }
    if (bestGroupAnc && !searchLinkContainers.includes(bestGroupAnc)) {
      searchLinkContainers.push(bestGroupAnc);
    }

    for (const box of searchLinkContainers) {
      for (const a of Array.from(box.querySelectorAll('a[href*="/company/"], a[href*="/school/"]'))) {
        const parsed = extractCompanySlugFromHref(a.getAttribute("href") || "");
        if (parsed.slug) {
          const nameCand = extractFirstLineName(a);
          if (isMutualHighlightText(nameCand)) continue;
          if (!companySlug) {
            companySlug = parsed.slug;
            companyUrl = parsed.url;
          }
          if (!groupedCompanyName && box !== card) {
            if (nameCand && nameCand.length >= 2 && nameCand.length <= 90 && !isSkippableLine(nameCand)) {
              groupedCompanyName = nameCand;
            }
          }
        }
      }
      if (!groupedCompanyName && box !== card) {
        const boxLines = getCleanLines(box, 16).filter(
          (l) =>
            !isSkippableLine(l) &&
            !isMutualHighlightText(l) &&
            !EXP_DATE_RANGE_RE.test(l) &&
            !EXP_EMPLOYMENT_TYPES_RE.test(l),
        );
        if (boxLines.length > 0 && boxLines[0] !== lines[0] && boxLines[0].length >= 2 && boxLines[0].length <= 90) {
          const cand = boxLines[0].split(/\s*[·•]\s*/)[0]?.trim() || "";
          if (cand && !isMutualHighlightText(cand)) {
            groupedCompanyName = cand;
          }
        }
      }
      if (!companyLogoUrl) {
        companyLogoUrl = findCompanyLogoInContainer(box);
      }
      if (companySlug && (box === card || groupedCompanyName)) break;
    }

    // Parse title & company lines above `dateIdx`.
    const headerLines = lines.slice(0, dateIdx).filter((l) => !isSkippableLine(l) && !isMutualHighlightText(l));
    if (headerLines.length === 0) continue;

    const title = headerLines[0].trim();
    let companyName = "";
    let employmentType = "";

    if (headerLines.length >= 2) {
      const compParts = headerLines[1].split(/\s*[·•]\s*/).map((s) => s.trim()).filter(Boolean);
      if (compParts.length >= 1) {
        if (EXP_EMPLOYMENT_TYPES_RE.test(compParts[0])) {
          employmentType = compParts[0];
        } else {
          companyName = compParts[0];
          if (compParts[1] && EXP_EMPLOYMENT_TYPES_RE.test(compParts[1])) {
            employmentType = compParts[1];
          }
        }
      }
    }
    if (!companyName && groupedCompanyName) {
      companyName = groupedCompanyName;
    }
    if (!title || title.length > 140 || isMutualHighlightText(title)) continue;
    if (EXP_WORK_MODE_RE.test(companyName) || EXP_EMPLOYMENT_TYPES_RE.test(companyName) || isMutualHighlightText(companyName)) {
      companyName = "";
    }

    // Parse location, description (preserving paragraph breaks), and skills lines after `rawDateIdx`.
    let location = "";
    const descLines: string[] = [];
    const skills: string[] = [];
    const startAfterDate = rawDateIdx >= 0 ? rawDateIdx + 1 : dateIdx + 1;
    const tailLines = rawDateIdx >= 0 ? rawLines.slice(startAfterDate) : lines.slice(startAfterDate);

    for (const line of tailLines) {
      if (line === "") {
        if (descLines.length > 0 && descLines[descLines.length - 1] !== "") {
          descLines.push("");
        }
        continue;
      }
      const low = line.toLowerCase();
      if (
        isSkippableLine(line) ||
        /^show\s+all\b/i.test(low) ||
        /^(?:…|\.\.\.)?\s*(?:more|see\s+more|vedi\s+altro|altro)$/i.test(low)
      ) {
        continue;
      }
      const parsedSkills = parseExperienceSkillsLine(line);
      if (parsedSkills && parsedSkills.length > 0) {
        for (const sk of parsedSkills) {
          if (!skills.includes(sk)) skills.push(sk);
        }
        continue;
      }
      if (!location && descLines.length === 0) {
        const locParts = line.split(/\s*[·•]\s*/).map((s) => s.trim()).filter(Boolean);
        if (
          EXP_WORK_MODE_RE.test(line) ||
          looksLikeLocation(locParts[0] || "") ||
          (locParts.length === 2 && EXP_WORK_MODE_RE.test(locParts[1]))
        ) {
          location = line;
          continue;
        }
      }
      const cleanDesc = line.replace(/\s*(?:…|\.\.\.)?\s*(?:more|see\s+more|vedi\s+altro|altro)\s*$/i, "").trim();
      if (cleanDesc) {
        descLines.push(cleanDesc);
      }
    }
    while (descLines.length > 0 && descLines[descLines.length - 1] === "") {
      descLines.pop();
    }

    const key = `${title.toLowerCase()}|${companyName.toLowerCase()}|${dateParsed.dateRange.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      title,
      company_name: companyName,
      company_slug: companySlug || undefined,
      company_url: companyUrl || undefined,
      company_logo_url: companyLogoUrl || undefined,
      employment_type: employmentType || undefined,
      date_range: dateParsed.dateRange,
      duration: dateParsed.duration,
      location: location || undefined,
      description: descLines.length > 0 ? descLines.join("\n").slice(0, 4000) : undefined,
      skills: skills.length > 0 ? skills : undefined,
      is_current: dateParsed.isCurrent,
    });
  }

  return out;
}

export function extractExperiencesFromDOM(main: Element): StructuredExperience[] {
  const hasDateRange = (el: Element) => getCleanLines(el, 80).some((l) => EXP_DATE_RANGE_RE.test(l));
  const sec =
    findSectionByHeading(main, ["Experience", "Esperienza", "Berufserfahrung"], hasDateRange) ||
    findSectionByHeading(main, ["Experience", "Esperienza", "Berufserfahrung"]);
  if (!sec) return [];
  return extractExperiencesFromContainer(sec);
}

/**
 * Extracts the complete work Experience list from LinkedIn's dedicated
 * `/in/<slug>/details/experience/` page (which lists every role, company link,
 * and company logo without the 3–5 item truncation on `/in/<slug>/`).
 */
export function extractProfileDetailsExperienceFromDOM(
  doc: Document,
  pageUrl: string,
  lookupIdentity: IdentityLookup = lookupProfileIdentity,
): StructuredProfile | null {
  if (!/\/in\/[^/?#]+\/details\/experience(?:\/|$)/i.test(pageUrl)) {
    return null;
  }
  const { slug, url } = extractSlugFromHref(pageUrl);
  if (!slug) return null;

  const main = doc.querySelector("main") || doc.body;
  if (!main) return null;

  const experiences = extractExperiencesFromContainer(main);
  const primary = experiences.find((e) => e.is_current && e.company_name) || experiences[0];
  const hint = lookupIdentity(slug);

  return {
    member_urn: hint?.member_urn || undefined,
    public_id: slug,
    profile_url: url,
    full_name: hint?.full_name || undefined,
    current_company: primary?.company_name || undefined,
    current_title: primary?.title || undefined,
    experiences,
    experiences_synced: true,
    detail_level: "ref",
  };
}

function extractCurrentExperience(main: Element): { title?: string; company?: string; experiences: StructuredExperience[] } {
  const experiences = extractExperiencesFromDOM(main);
  if (experiences.length > 0) {
    const primary = experiences.find((e) => e.is_current && e.company_name) || experiences[0];
    return {
      title: primary.title || undefined,
      company: primary.company_name || undefined,
      experiences,
    };
  }
  const sec = findSectionByHeading(main, ["Experience", "Esperienza"]);
  if (!sec) return { experiences: [] };
  const lines = getCleanLines(sec, 30).filter((l) => {
    const low = l.toLowerCase();
    if (low === "experience" || low === "esperienza") return false;
    if (isSkippableLine(l)) return false;
    if (/\b(?:present|presente|yrs?|mos?|anni|mesi)\b/i.test(low) && /\d/.test(low)) return false;
    if (/^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|gen|mag|giu|lug|ago|set|ott|dic)\s+\d{4}/i.test(low)) {
      return false;
    }
    if (/^(?:on-?site|remote|hybrid|full-?time|part-?time|contract|self-?employed|freelance|internship|seasonal)$/i.test(low)) {
      return false;
    }
    return l.length >= 2 && l.length <= 120;
  });

  if (lines.length === 0) return { experiences: [] };
  const title = lines[0];
  let company = "";
  if (lines.length >= 2) {
    const rawCompany = lines[1].split(/\s*[·•]\s*/)[0]?.trim() || "";
    if (rawCompany && rawCompany !== title && !looksLikeLocation(rawCompany)) {
      company = rawCompany;
    }
  }
  return {
    title: title || undefined,
    company: company || undefined,
    experiences: [],
  };
}

/**
 * Passively extracts a rich `full` profile from an active LinkedIn `/in/<slug>/` page DOM.
 */
export function extractProfileFromDOM(
  doc: Document,
  pageUrl: string,
  lookupIdentity: IdentityLookup = lookupProfileIdentity,
): StructuredProfile | null {
  if (/\/in\/[^/?#]+\/(?:details|recent-activity|overlay)(?:\/|$)/i.test(pageUrl)) {
    return null;
  }
  const { slug, url } = extractSlugFromHref(pageUrl);
  if (!slug) return null;

  const main = doc.querySelector("main") || doc.body;
  if (!main) return null;

  const titleName = parseNameFromTitle(doc.title || "");
  const h1 = main.querySelector("h1");
  const h1Text = h1 ? cleanWhitespace(getElementText(h1)) : "";
  const fullName =
    h1Text && h1Text.length >= 2 && h1Text.length <= 80 && !isSkippableLine(h1Text)
      ? h1Text
      : titleName;
  if (!fullName) return null;

  // Locate the top profile card (first <section> inside <main>, or ancestor of h1).
  let topCard: Element = main.querySelector("section") || main;
  if (h1) {
    const sec = h1.closest("section");
    if (sec && main.contains(sec)) {
      topCard = sec;
    }
  }

  const topLines = getCleanLines(topCard, 45);
  const topRawText = topLines.join("\n");
  const degree = parseConnectionDegree(topRawText);
  const followerCount = parseFollowerCount(topRawText);

  // Walk lines after fullName to find headline and location.
  let nameIdx = topLines.findIndex(
    (l) => l.toLowerCase() === fullName.toLowerCase() || l.toLowerCase().startsWith(fullName.toLowerCase()),
  );
  if (nameIdx < 0) nameIdx = -1;

  let headline = "";
  let location = "";
  const contactIdx = topLines.findIndex((l) => {
    const low = l.toLowerCase();
    return low === "contact info" || low === "informazioni di contatto" || low.includes("contact info");
  });

  for (let i = nameIdx + 1; i < topLines.length; i++) {
    const line = topLines[i];
    if (isSkippableLine(line)) continue;
    if (line.toLowerCase() === fullName.toLowerCase()) continue;
    if (!headline) {
      // First substantive line after the person's name is their headline.
      if (!looksLikeLocation(line) && line.length <= 260) {
        headline = line;
        continue;
      }
    }
    if (!location) {
      if (contactIdx > 0 && i === contactIdx - 1 && line !== headline && line.length <= 90) {
        location = line;
        break;
      }
      if (looksLikeLocation(line) && line !== headline) {
        location = line;
        break;
      }
    }
  }

  // Also check if location sits immediately before "Contact info" even if earlier loop stopped.
  if (!location && contactIdx > 0) {
    const prev = topLines[contactIdx - 1];
    if (prev && prev !== fullName && prev !== headline && !isSkippableLine(prev) && prev.length <= 90) {
      location = prev;
    }
  }

  const about = extractAboutText(main);
  const exp = extractCurrentExperience(main);
  const headlineRole = parseRoleFromHeadline(headline);

  // Also check top-card current company/school link (e.g. "Delivery Hero" on the right of the top profile card)
  // to backfill slug/logo or provide fallback experience when Experience section hasn't loaded yet.
  let topCardCompany = "";
  let topCardCompanySlug = "";
  let topCardCompanyUrl = "";
  let topCardCompanyLogo = "";
  for (const a of Array.from(topCard.querySelectorAll('a[href*="/company/"], a[href*="/school/"]'))) {
    const parsed = extractCompanySlugFromHref(a.getAttribute("href") || "");
    if (!parsed.slug) continue;
    const nameCand = extractFirstLineName(a);
    if (
      nameCand &&
      nameCand.length >= 2 &&
      nameCand.length <= 90 &&
      !isSkippableLine(nameCand) &&
      !isMutualHighlightText(nameCand)
    ) {
      topCardCompany = nameCand;
      topCardCompanySlug = parsed.slug;
      topCardCompanyUrl = parsed.url;
      topCardCompanyLogo =
        findCompanyLogoInContainer(a) || findCompanyLogoInContainer(a.closest("li, div") || a.parentElement || a);
      break;
    }
  }

  const currentTitle = exp.title || headlineRole.title;
  const currentCompany = exp.company || headlineRole.company || topCardCompany || undefined;
  const finalExperiences = [...exp.experiences];
  if (finalExperiences.length === 0 && topCardCompany) {
    finalExperiences.push({
      title: currentTitle || "",
      company_name: topCardCompany,
      company_slug: topCardCompanySlug || undefined,
      company_url: topCardCompanyUrl || undefined,
      company_logo_url: topCardCompanyLogo || undefined,
      is_current: true,
    });
  } else if (topCardCompany && (topCardCompanyLogo || topCardCompanySlug)) {
    const lowTop = topCardCompany.toLowerCase();
    for (const item of finalExperiences) {
      if (
        (item.company_slug && item.company_slug.toLowerCase() === topCardCompanySlug) ||
        (item.company_name && item.company_name.toLowerCase() === lowTop)
      ) {
        if (!item.company_slug && topCardCompanySlug) item.company_slug = topCardCompanySlug;
        if (!item.company_url && topCardCompanyUrl) item.company_url = topCardCompanyUrl;
        if (!item.company_logo_url && topCardCompanyLogo) item.company_logo_url = topCardCompanyLogo;
      }
    }
  }
  const avatarUrl = findAvatarInContainer(topCard, fullName) || findAvatarInContainer(main, fullName);

  const hint = lookupIdentity(slug);
  const split = splitName(fullName);

  const hasRichField = Boolean(headline || about || location || currentCompany || currentTitle);
  if (!hasRichField) return null;

  return {
    member_urn: hint?.member_urn || undefined,
    public_id: slug,
    profile_url: url,
    full_name: fullName,
    first_name: hint?.first_name || split.first,
    last_name: hint?.last_name || split.last,
    headline: headline || undefined,
    location: location || undefined,
    current_company: currentCompany || undefined,
    current_title: currentTitle || undefined,
    about: about || undefined,
    follower_count: followerCount || undefined,
    connection_degree: degree || undefined,
    avatar_url: avatarUrl || undefined,
    detail_level: "full",
    experiences: finalExperiences.length > 0 ? finalExperiences : undefined,
  };
}

/**
 * Finds the smallest ancestor card element around a profile link that still
 * belongs exclusively to `targetSlug` (doesn't swallow sibling cards for other profiles).
 */
function findSingleProfileCard(anchor: Element, targetSlug: string, boundary: Element): Element {
  let best: Element = anchor.parentElement || anchor;
  let cur: Element | null = anchor.parentElement;
  for (let depth = 0; depth < 6 && cur && cur !== boundary; depth++) {
    const anchors = Array.from(cur.querySelectorAll('a[href*="/in/"]'));
    let otherSlugFound = false;
    for (const a of anchors) {
      const { slug } = extractSlugFromHref(a.getAttribute("href") || "");
      if (slug && slug !== targetSlug) {
        otherSlugFound = true;
        break;
      }
    }
    if (otherSlugFound) break;
    best = cur;
    const text = getElementText(cur);
    if (/connected on\s+|collegamento creato il\s+|connesso il\s+/i.test(text)) {
      break;
    }
    cur = cur.parentElement;
  }
  return best;
}

/**
 * Passively extracts rendered connection cards from `/mynetwork/invite-connect/connections/`.
 */
export function extractConnectionsFromDOM(
  doc: Document,
  pageUrl: string,
  lookupIdentity: IdentityLookup = lookupProfileIdentity,
): { connections: StructuredConnection[]; profiles: StructuredProfile[] } {
  const connections: StructuredConnection[] = [];
  const profiles: StructuredProfile[] = [];

  if (!pageUrl.toLowerCase().includes("/mynetwork/invite-connect/connections")) {
    return { connections, profiles };
  }

  const main = doc.querySelector("main") || doc.body;
  if (!main) return { connections, profiles };

  const anchors = Array.from(main.querySelectorAll('a[href*="/in/"]'));
  const seenSlugs = new Set<string>();

  for (const a of anchors) {
    const { slug, url } = extractSlugFromHref(a.getAttribute("href") || "");
    if (!slug || seenSlugs.has(slug)) continue;

    const card = findSingleProfileCard(a, slug, main);
    const lines = getCleanLines(card, 16);
    if (lines.length === 0) continue;

    let connectedAt = "";
    let connectedPrecision = "";
    const contentLines: string[] = [];

    for (const line of lines) {
      const parsedDate = parseConnectedOnText(line);
      if (parsedDate.iso) {
        connectedAt = parsedDate.iso;
        connectedPrecision = parsedDate.precision;
        continue;
      }
      if (isSkippableLine(line)) continue;
      // Strip inline degree badges from name lines like "Ada Lovelace · 1st"
      const cleaned = line.replace(/\s*[•·]\s*(?:1st|2nd|3rd\+?|1°|2°|3°\+?)$/i, "").trim();
      if (cleaned && !contentLines.includes(cleaned)) {
        contentLines.push(cleaned);
      }
    }

    // Inspect ALL anchors inside the card pointing to this slug (the first one
    // on Flagship Web is often an avatar link with empty text).
    const cardAnchors = Array.from(card.querySelectorAll('a[href*="/in/"]'));
    let fullName = "";
    for (const ca of cardAnchors) {
      const caSlug = extractSlugFromHref(ca.getAttribute("href") || "").slug;
      if (caSlug !== slug) continue;
      const rawA = getElementText(ca);
      for (const part of rawA.split(/\r?\n/)) {
        const cand = cleanWhitespace(part)
          .replace(/\s*[•·]\s*(?:1st|2nd|3rd\+?|1°|2°|3°\+?)$/i, "")
          .trim();
        if (cand && cand.length >= 2 && cand.length <= 80 && !isSkippableLine(cand)) {
          fullName = cand;
          break;
        }
      }
      if (fullName) break;
    }
    if (!fullName && contentLines.length > 0) {
      fullName = contentLines[0];
    }

    const headline =
      contentLines.find(
        (l) =>
          l.toLowerCase() !== fullName.toLowerCase() &&
          !fullName.toLowerCase().includes(l.toLowerCase()) &&
          l.length >= 3 &&
          l.length <= 260,
      ) || "";

    // Require a real name so we never create slug-only placeholder cards.
    if (!fullName) continue;
    seenSlugs.add(slug);

    const hint = lookupIdentity(slug);
    const split = splitName(fullName);
    const role = parseRoleFromHeadline(headline);
    const avatarUrl = findAvatarInContainer(card, fullName);

    connections.push({
      profile_urn: hint?.member_urn || undefined,
      profile_public_id: slug,
      profile_url: url,
      profile_name: fullName,
      headline: headline || undefined,
      current_company: role.company,
      current_title: role.title,
      connected_at: connectedAt || undefined,
      connected_precision: connectedPrecision || undefined,
      status: "connected",
      source: "extension",
    });

    profiles.push({
      member_urn: hint?.member_urn || undefined,
      public_id: slug,
      profile_url: url,
      full_name: fullName,
      first_name: hint?.first_name || split.first,
      last_name: hint?.last_name || split.last,
      headline: headline || undefined,
      current_company: role.company,
      current_title: role.title,
      connection_degree: "1st",
      avatar_url: avatarUrl || undefined,
      detail_level: "card",
    });
  }

  return { connections, profiles };
}

/**
 * Passively extracts rendered Followers or Following cards from
 * `/mynetwork/network-manager/people-follow/followers/` and
 * `/mynetwork/network-manager/people-follow/following/`.
 */
export function extractFollowsFromDOM(
  doc: Document,
  pageUrl: string,
  lookupIdentity: IdentityLookup = lookupProfileIdentity,
): { follows: StructuredFollow[]; profiles: StructuredProfile[] } {
  const follows: StructuredFollow[] = [];
  const profiles: StructuredProfile[] = [];

  const lower = pageUrl.toLowerCase();
  let direction: "follower" | "following" | null = null;
  if (lower.includes("/mynetwork/network-manager/people-follow/followers")) {
    direction = "follower";
  } else if (lower.includes("/mynetwork/network-manager/people-follow/following")) {
    direction = "following";
  }
  if (!direction) return { follows, profiles };

  const main = doc.querySelector("main") || doc.body;
  if (!main) return { follows, profiles };

  const anchors = Array.from(main.querySelectorAll('a[href*="/in/"]'));
  const seenSlugs = new Set<string>();

  for (const a of anchors) {
    const { slug, url } = extractSlugFromHref(a.getAttribute("href") || "");
    if (!slug || seenSlugs.has(slug)) continue;

    const card = findSingleProfileCard(a, slug, main);
    const lines = getCleanLines(card, 14);
    if (lines.length === 0) continue;

    // Detect whether the card's action button says "Following" (mutual on followers page).
    let isMutual = false;
    if (direction === "follower") {
      const btns = Array.from(card.querySelectorAll("button"));
      for (const btn of btns) {
        const lbl = cleanWhitespace(btn.textContent || "").toLowerCase();
        if (lbl === "following" || lbl === "segui già" || lbl === "abonné" || lbl === "siguiendo") {
          isMutual = true;
          break;
        }
      }
    }

    const contentLines: string[] = [];
    for (const line of lines) {
      if (isSkippableLine(line)) continue;
      const cleaned = line.replace(/\s*[•·]\s*(?:1st|2nd|3rd\+?|1°|2°|3°\+?)$/i, "").trim();
      if (cleaned && !contentLines.includes(cleaned)) {
        contentLines.push(cleaned);
      }
    }

    const cardAnchors = Array.from(card.querySelectorAll('a[href*="/in/"]'));
    let fullName = "";
    for (const ca of cardAnchors) {
      const caSlug = extractSlugFromHref(ca.getAttribute("href") || "").slug;
      if (caSlug !== slug) continue;
      const rawA = getElementText(ca);
      for (const part of rawA.split(/\r?\n/)) {
        const cand = cleanWhitespace(part)
          .replace(/\s*[•·]\s*(?:1st|2nd|3rd\+?|1°|2°|3°\+?)$/i, "")
          .trim();
        if (cand && cand.length >= 2 && cand.length <= 80 && !isSkippableLine(cand)) {
          fullName = cand;
          break;
        }
      }
      if (fullName) break;
    }
    if (!fullName && contentLines.length > 0) {
      fullName = contentLines[0];
    }

    const headline =
      contentLines.find(
        (l) =>
          l.toLowerCase() !== fullName.toLowerCase() &&
          !fullName.toLowerCase().includes(l.toLowerCase()) &&
          l.length >= 3 &&
          l.length <= 260,
      ) || "";

    if (!fullName) continue;
    seenSlugs.add(slug);

    const hint = lookupIdentity(slug);
    const split = splitName(fullName);
    const role = parseRoleFromHeadline(headline);
    const avatarUrl = findAvatarInContainer(card, fullName);

    follows.push({
      direction,
      profile_urn: hint?.member_urn || undefined,
      profile_public_id: slug,
      profile_url: url,
      profile_name: fullName,
      headline: headline || undefined,
      current_company: role.company,
      current_title: role.title,
      avatar_url: avatarUrl || undefined,
      is_mutual: isMutual || undefined,
      source: "extension",
    });

    profiles.push({
      member_urn: hint?.member_urn || undefined,
      public_id: slug,
      profile_url: url,
      full_name: fullName,
      first_name: hint?.first_name || split.first,
      last_name: hint?.last_name || split.last,
      headline: headline || undefined,
      current_company: role.company,
      current_title: role.title,
      avatar_url: avatarUrl || undefined,
      detail_level: "card",
    });
  }

  return { follows, profiles };
}

/**
 * Passively extracts visible people cards (name + headline) on /mynetwork or /search/results/people.
 */
export function extractPeopleCardsFromDOM(
  doc: Document,
  pageUrl: string,
  lookupIdentity: IdentityLookup = lookupProfileIdentity,
): StructuredProfile[] {
  const lower = pageUrl.toLowerCase();
  if (
    lower.includes("/mynetwork/invite-connect/connections") ||
    lower.includes("/mynetwork/network-manager/people-follow") ||
    (!lower.includes("/mynetwork") && !lower.includes("/search/results/people"))
  ) {
    return [];
  }

  const main = doc.querySelector("main") || doc.body;
  if (!main) return [];

  const profiles: StructuredProfile[] = [];
  const seenSlugs = new Set<string>();
  const anchors = Array.from(main.querySelectorAll('a[href*="/in/"]'));

  for (const a of anchors) {
    const { slug, url } = extractSlugFromHref(a.getAttribute("href") || "");
    if (!slug || seenSlugs.has(slug)) continue;

    const card = findSingleProfileCard(a, slug, main);
    const lines = getCleanLines(card, 12).filter((l) => !isSkippableLine(l));
    if (lines.length < 2) continue;

    const fullName = lines[0].replace(/\s*[•·]\s*(?:1st|2nd|3rd\+?|1°|2°|3°\+?)$/i, "").trim();
    const headline = lines[1];
    if (!fullName || !headline || fullName.length > 80 || headline.length > 260) continue;

    seenSlugs.add(slug);
    const hint = lookupIdentity(slug);
    const split = splitName(fullName);
    const role = parseRoleFromHeadline(headline);
    const avatarUrl = findAvatarInContainer(card, fullName);

    profiles.push({
      member_urn: hint?.member_urn || undefined,
      public_id: slug,
      profile_url: url,
      full_name: fullName,
      first_name: hint?.first_name || split.first,
      last_name: hint?.last_name || split.last,
      headline,
      current_company: role.company,
      current_title: role.title,
      avatar_url: avatarUrl || undefined,
      detail_level: "card",
    });
  }

  return profiles;
}

/**
 * Parses LinkedIn relative timestamps ("24m", "2h", "3d", "1w", "2mo", "1y")
 * into an approximate ISO timestamp relative to `nowMs`.
 */
function normalizeRelativeTimeToken(raw: string): string {
  return cleanWhitespace(raw)
    .toLowerCase()
    .replace(/^\(edited\)\s*/i, "")
    .replace(/^\(modificato\)\s*/i, "")
    .replace(/^[•·]\s*/, "")
    .replace(/\s*(?:[•·]\s*)?(?:\()?edited(?:\))?.*$/i, "")
    .replace(/\s*(?:[•·]\s*)?(?:\()?modificato(?:\))?.*$/i, "")
    .replace(/\s*[•·]\s*$/, "")
    .replace(/\s*ago$/, "")
    .trim();
}

export function parseRelativeTime(raw: string, nowMs = Date.now()): string {
  const s = normalizeRelativeTimeToken(raw);
  if (s === "now" || s === "just now" || s === "adesso" || s === "ora") {
    return new Date(nowMs).toISOString();
  }
  const m = /^(\d{1,3})\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|day|days|g|giorn[oi]|w|wk|wks|weeks?|sett|settiman[ae]|mo|mos|months?|mese|mesi|y|yr|yrs|years?|a|ann[oi])$/.exec(s);
  if (!m) return "";
  const n = Number.parseInt(m[1], 10);
  if (!Number.isFinite(n) || n < 0) return "";
  const unit = m[2];
  let ms = 0;
  if (unit === "s" || unit.startsWith("sec")) ms = n * 1000;
  else if (unit === "m" || unit.startsWith("min")) ms = n * 60_000;
  else if (unit === "h" || unit.startsWith("hr") || unit.startsWith("hour")) ms = n * 3_600_000;
  else if (unit === "d" || unit.startsWith("day") || unit === "g" || unit.startsWith("giorn")) ms = n * 86_400_000;
  else if (unit === "w" || unit.startsWith("wk") || unit.startsWith("week") || unit.startsWith("sett")) ms = n * 7 * 86_400_000;
  else if (unit.startsWith("mo") || unit.startsWith("mes")) ms = n * 30 * 86_400_000;
  else if (unit === "y" || unit.startsWith("yr") || unit.startsWith("year") || unit === "a" || unit.startsWith("ann")) ms = n * 365 * 86_400_000;
  else return "";
  return new Date(nowMs - ms).toISOString();
}

function classifyNotificationKind(headline: string): string {
  const low = headline.toLowerCase();
  if (low.includes("mentioned you") || low.includes("ti ha menzionato")) return "mention";
  if (low.includes("commented on") || low.includes("replied to") || low.includes("ha commentato")) return "comment";
  if (low.includes("reacted to") || low.includes("liked your") || low.includes("ha reagito") || low.includes("piace il tuo")) {
    return "reaction";
  }
  if (low.includes("viewed your profile") || low.includes("ha visitato il tuo profilo")) return "profile_view";
  if (low.includes("impressions") || low.includes("analytics") || low.includes("impressioni")) return "analytics";
  if (low.includes("visited") && low.includes("page")) return "company_visit";
  if (low.includes("birthday") || low.includes("compleanno")) return "birthday";
  if (low.includes("posted:") || low.includes("shared a post") || low.includes("ha pubblicato")) return "post";
  if (low.includes("accepted your invitation") || low.includes("connected")) return "connection";
  if (low.includes("job") || low.includes("hiring")) return "job";
  return "card";
}

function normalizeLinkedInHref(href: string): string {
  if (!href || href === "#" || href.startsWith("javascript:")) return "";
  try {
    const u = new URL(href, "https://www.linkedin.com");
    if (!u.hostname.endsWith("linkedin.com")) return "";
    // Strip noisy tracking params while keeping functional path.
    for (const p of ["trackingId", "trk", "lipi", "licu", "midToken", "midSig", "otpToken", "rcm"]) {
      u.searchParams.delete(p);
    }
    return u.toString();
  } catch {
    return "";
  }
}

function extractPostURNFromString(raw: string): string {
  if (!raw) return "";
  const m = /(urn:li:(?:activity|ugcPost|share):\d{15,20})/.exec(raw);
  return m ? m[1] : "";
}

function tryBase64PostURN(raw: string): string {
  if (!raw || raw.length < 24 || raw.length > 260) return "";
  if (!/^[A-Za-z0-9+/_=-]+$/.test(raw)) return "";
  try {
    const padded = raw.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = atob(padded.slice(0, Math.floor(padded.length / 4) * 4));
    return extractPostURNFromString(decoded);
  } catch {
    return "";
  }
}

function parseEngagementCounts(text: string): { reactions: number; comments: number; reposts: number } {
  let reactions = 0;
  let comments = 0;
  let reposts = 0;
  const rx = /([\d,.]+)\s*(k|m)?\s*(reactions?|likes?|comments?|reposts?|commenti|diffusioni|reazioni)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    let n = Number.parseFloat(m[1].replace(/,/g, ""));
    if (!Number.isFinite(n)) continue;
    const suf = (m[2] || "").toLowerCase();
    if (suf === "k") n *= 1000;
    if (suf === "m") n *= 1_000_000;
    const rounded = Math.round(n);
    const kind = m[3].toLowerCase();
    if (kind.startsWith("comment")) comments = Math.max(comments, rounded);
    else if (kind.startsWith("repost") || kind.startsWith("diffus")) reposts = Math.max(reposts, rounded);
    else reactions = Math.max(reactions, rounded);
  }
  // Parse LinkedIn social-proof reaction summaries:
  // "Georg Hildebrand and 16 others" -> 17 reactions
  // "Georg Hildebrand, Ada Lovelace, and 16 others" -> 18 reactions
  // Italian: "Georg Hildebrand e altri 16" -> 17 reactions
  for (const line of text.split(/\r?\n/)) {
    const clean = cleanWhitespace(line);
    if (!clean || clean.length > 140) continue;
    const twoAnd = /^[^,\n]{2,50},\s+[^,\n]{2,50},?\s+(?:and|e)\s+([\d,.]+)\s*(k|m)?\s*(?:others?|altr[ie])(?:\s+(?:reacted|hanno reagito))?$/i.exec(
      clean,
    );
    if (twoAnd) {
      let n = Number.parseFloat(twoAnd[1].replace(/,/g, ""));
      if (Number.isFinite(n)) {
        const suf = (twoAnd[2] || "").toLowerCase();
        if (suf === "k") n *= 1000;
        if (suf === "m") n *= 1_000_000;
        reactions = Math.max(reactions, Math.round(n) + 2);
      }
      continue;
    }
    const oneAnd = /^[^,\n]{2,60}\s+(?:and\s+([\d,.]+)\s*(k|m)?\s*others?(?:\s+reacted)?|e\s+altr[ie]\s+([\d,.]+)\s*(k|m)?(?:\s+hanno reagito)?)$/i.exec(
      clean,
    );
    if (oneAnd) {
      const rawNum = oneAnd[1] || oneAnd[3] || "";
      const suf = (oneAnd[2] || oneAnd[4] || "").toLowerCase();
      let n = Number.parseFloat(rawNum.replace(/,/g, ""));
      if (Number.isFinite(n)) {
        if (suf === "k") n *= 1000;
        if (suf === "m") n *= 1_000_000;
        reactions = Math.max(reactions, Math.round(n) + 1);
      }
    }
  }
  return { reactions, comments, reposts };
}

function isRelativeTimeToken(s: string): boolean {
  const norm = normalizeRelativeTimeToken(s);
  if (norm === "now" || norm === "just now" || norm === "adesso" || norm === "ora") return true;
  return /^\d{1,3}\s*(?:s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|day|days|g|giorn[oi]|w|wk|wks|weeks?|sett|settiman[ae]|mo|mos|months?|mese|mesi|y|yr|yrs|years?|a|ann[oi])$/i.test(
    norm,
  );
}

/**
 * Extracts the clean first line of text from an element WITHOUT collapsing
 * newlines first (so multi-line Flagship Web <a> links containing "Name\n• 2nd\nHeadline"
 * yield just "Name" instead of a 150-char flattened string).
 */
/**
 * Returns true if an `<a href="/in/...">` link is an inline `@Mention` inside
 * a comment paragraph (e.g. `<p><a href="/in/suren-kotian/">Suren Kotian</a> Thanks Suren...</p>`)
 * rather than the comment's author header link.
 */
function isInlineMentionLink(a: Element): boolean {
  // Links inside headings or links containing avatars/multi-line headers are author links, never inline @mentions.
  if (typeof a.closest === "function" && a.closest("h1, h2, h3, h4, header")) {
    return false;
  }
  if (typeof a.querySelector === "function" && a.querySelector("img")) {
    return false;
  }
  const rawText = getElementText(a);
  if (rawText.includes("\n")) {
    const nonEmptyLines = rawText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (nonEmptyLines.length >= 2) return false;
  }
  const linkText = cleanWhitespace(rawText);
  if (!linkText) return false;

  const headerMetaRe =
    /^(?:[•·|]\s*)?(?:verified(?:\s+profile)?|premium|author|autore|you|tu|following|segui\s+già|1st|2nd|3rd\+?|1°|2°|3°\+?|edited|modificato|\d+\s*(?:s|m|min|h|hr|d|g|w|mo|y))(?:\s*[•·|]?\s*(?:verified(?:\s+profile)?|premium|author|autore|you|tu|following|1st|2nd|3rd\+?|1°|2°|3°\+?|edited|modificato|\d+\s*(?:s|m|min|h|hr|d|g|w|mo|y)))*$/i;

  // Check if immediately surrounded by inline prose text nodes in the same element.
  const nextText = a.nextSibling && a.nextSibling.nodeType === 3 ? (a.nextSibling.textContent || "").trim() : "";
  const prevText = a.previousSibling && a.previousSibling.nodeType === 3 ? (a.previousSibling.textContent || "").trim() : "";
  if (
    (nextText.length >= 3 && !headerMetaRe.test(nextText)) ||
    (prevText.length >= 3 && !/^[•·]$/.test(prevText))
  ) {
    return true;
  }

  // Also check if wrapped inside a <p> containing prose beyond the link itself
  // (excluding author headers that contain Verified/Premium/degree/time/Author badges).
  const p = typeof a.closest === "function" ? a.closest("p") : null;
  if (p) {
    const pText = cleanWhitespace(getElementText(p));
    const extra = pText.length - linkText.length;
    if (extra >= 18) {
      const rest = pText.replace(linkText, "").trim();
      const looksLikeHeaderMeta =
        headerMetaRe.test(rest) ||
        /^(?:[•·]\s*)?(?:verified(?:\s+profile)?|premium|1st|2nd|3rd\+?|1°|2°|3°\+?|author|autore|you)\b/i.test(rest);
      if (!looksLikeHeaderMeta) {
        return true;
      }
    }
  }
  return false;
}

function extractFirstLineName(el: Element): string {
  const raw = getElementText(el);
  for (const part of raw.split(/\r?\n/)) {
    const cleaned = cleanWhitespace(part)
      .replace(/\s*(?:Verified|Premium)\s+Profile.*$/i, "")
      .replace(/\s*[•·,]?\s*(?:Open\s+to\s+work|Hiring)\b.*$/i, "")
      .replace(/\s*[•·]\s*(?:1st|2nd|3rd\+?|1°|2°|3°\+?|\d+(?:st|nd|rd|th)\+?|You|Tu|Author|Autore).*$/i, "")
      .replace(/\s+(?:1st|2nd|3rd\+?|1°|2°|3°\+?)$/i, "")
      .replace(/\s*(?:Author|Autore)$/i, "")
      .trim();
    if (cleaned) return cleaned;
  }
  return "";
}

function isEngagementLine(s: string): boolean {
  const low = cleanWhitespace(s).toLowerCase();
  if (
    /^[\d,.]+[km]?\s*(?:reactions?|likes?|comments?|reposts?|reazioni|commenti)(?:\s*[·•]\s*[\d,.]+[km]?\s*(?:reactions?|likes?|comments?|reposts?|reazioni|commenti))*$/i.test(
      low,
    )
  ) {
    return true;
  }
  // Social-proof reaction lines like "Georg Hildebrand and 16 others" or "Georg Hildebrand and 16 others reacted"
  if (
    /^[^,\n]{2,60}(?:,\s+[^,\n]{2,50})?,?\s+(?:and\s+[\d,.]+[km]?\s+others?(?:\s+reacted)?|e\s+altr[ie]\s+[\d,.]+[km]?(?:\s+hanno reagito)?)$/i.test(
      low,
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Passively extracts rich LinkedIn-style notification cards from `/notifications/`.
 * Captures headline, quoted comment/post preview boxes, engagement counts,
 * relative timestamp, target URL, and actor.
 */
export function extractNotificationsFromDOM(
  doc: Document,
  pageUrl: string,
  lookupIdentity: IdentityLookup = lookupProfileIdentity,
  nowMs = Date.now(),
): StructuredNotification[] {
  if (!pageUrl.toLowerCase().includes("/notifications")) return [];
  const main = doc.querySelector("main") || doc.body;
  if (!main) return [];

  // Candidate card elements: <article>, [data-finite-scroll-hotkey-item], or
  // containers around notification links inside <main>.
  const candidates = new Set<Element>();
  for (const el of Array.from(main.querySelectorAll("article, [data-finite-scroll-hotkey-item]"))) {
    candidates.add(el);
  }

  // Fallback for Flagship Web SDUI where notification rows are <div>/<li> cards
  // wrapping an <a> link and a relative timestamp ("24m", "2h", "1d").
  if (candidates.size === 0) {
    const links = Array.from(main.querySelectorAll("a[href]"));
    for (const a of links) {
      const href = a.getAttribute("href") || "";
      if (
        !href ||
        href === "#" ||
        href.includes("/notifications") ||
        href.includes("/settings") ||
        href.includes("/premium")
      ) {
        continue;
      }
      // Walk up 1-4 levels to find the notification row container (has text >= 25 chars and doesn't span the whole list).
      let cur: Element | null = a;
      let chosen: Element | null = null;
      for (let d = 0; d < 5 && cur && cur !== main; d++) {
        const txt = cleanWhitespace(getElementText(cur));
        if (txt.length >= 25 && txt.length <= 2200) {
          chosen = cur;
          // Stop once container includes a relative timestamp token ("24m", "2h", etc.)
          const lines = getCleanLines(cur, 15);
          if (lines.some(isRelativeTimeToken)) {
            break;
          }
        }
        cur = cur.parentElement;
      }
      if (chosen) candidates.add(chosen);
    }
  }

  // Deduplicate nested candidates (keep inner card if a parent swallowed multiple cards).
  const candidateList = Array.from(candidates).filter((el) => {
    for (const other of candidates) {
      if (other !== el && el.contains(other)) return false;
    }
    return true;
  });

  const out: StructuredNotification[] = [];
  const seenKeys = new Set<string>();

  for (const card of candidateList) {
    const rawLines = getCleanLines(card, 20);
    if (rawLines.length === 0) continue;

    let timeToken = "";
    let engagementLine = "";
    const bodyLines: string[] = [];

    for (const line of rawLines) {
      const low = line.toLowerCase();
      if (low === "..." || low === "…" || low === "notification settings" || low === "delete notification" || low === "mute") {
        continue;
      }
      if (low === "premium benefit" || low === "vantaggio premium") continue;
      if (isRelativeTimeToken(line)) {
        if (!timeToken) timeToken = line;
        continue;
      }
      if (isEngagementLine(line)) {
        engagementLine = line;
        continue;
      }
      if (isSkippableLine(line)) continue;
      bodyLines.push(line);
    }

    if (bodyLines.length === 0) continue;
    const headline = bodyLines[0];
    if (headline.length < 10) continue;

    // Subsequent lines are quoted comment previews and/or quoted post snippets.
    const quotes = bodyLines
      .slice(1)
      .filter((l) => l.length >= 8 && l.toLowerCase() !== headline.toLowerCase())
      .slice(0, 3);

    const formattedParts: string[] = [headline];
    for (const q of quotes) {
      formattedParts.push(`> ${q}`);
    }
    if (engagementLine) {
      formattedParts.push(`· ${engagementLine}`);
    }
    const text = formattedParts.join("\n\n");

    // Find best target URL and optional actor profile link.
    let targetUrl = "";
    let actorSlug = "";
    let actorProfileUrl = "";
    const links = Array.from(card.querySelectorAll("a[href]"));
    for (const a of links) {
      const norm = normalizeLinkedInHref(a.getAttribute("href") || "");
      if (!norm) continue;
      if (!targetUrl && !norm.includes("/notifications")) {
        targetUrl = norm;
      }
      if (!actorSlug && norm.includes("/in/")) {
        const extracted = extractSlugFromHref(norm);
        actorSlug = extracted.slug;
        actorProfileUrl = extracted.url;
      }
    }

    // Prefer post/update link over generic profile link as target_url when both exist.
    for (const a of links) {
      const norm = normalizeLinkedInHref(a.getAttribute("href") || "");
      if (norm && (norm.includes("/feed/update/") || norm.includes("/posts/") || norm.includes("/analytics/"))) {
        targetUrl = norm;
        break;
      }
    }

    const occurredAt = timeToken ? parseRelativeTime(timeToken, nowMs) : "";
    const kind = classifyNotificationKind(headline);

    // Extract actor name from headline prefix when it starts with a person/org name.
    let actorName = "";
    const actorMatch = /^([A-ZÀ-Ý][^\n.]{1,50}?)\s+(?:and\s+\d+\s+others\s+)?(?:reacted to|commented on|mentioned you|liked your|posted:|replied to|accepted your|shared)/i.exec(
      headline,
    );
    if (actorMatch) {
      actorName = actorMatch[1].trim();
    }
    const actorHint = actorSlug ? lookupIdentity(actorSlug) : undefined;

    // Build stable natural notification URN so re-scans update in-place without duplicates.
    const targetPostUrn = extractPostURNFromString(targetUrl);
    const dedupKey = `${kind}|${headline.toLowerCase().slice(0, 80)}|${targetPostUrn || targetUrl}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    out.push({
      notification_urn: targetPostUrn ? `urn:li:pulse_notif:${kind}:${targetPostUrn}` : undefined,
      kind,
      actor_profile_urn: actorHint?.member_urn || undefined,
      actor_public_id: actorSlug || undefined,
      actor_profile_url: actorProfileUrl || undefined,
      actor_name: actorName || actorHint?.full_name || undefined,
      text,
      target_url: targetUrl || undefined,
      occurred_at: occurredAt || undefined,
      occurred_precision: occurredAt ? "approx" : undefined,
    });
  }

  return out;
}

/**
 * Passively extracts visible Feed posts from `/feed/` and `/in/<slug>/recent-activity/...`.
 */
export function extractFeedPostsFromDOM(
  doc: Document,
  pageUrl: string,
  lookupIdentity: IdentityLookup = lookupProfileIdentity,
  nowMs = Date.now(),
): { posts: StructuredPost[]; profiles: StructuredProfile[] } {
  const posts: StructuredPost[] = [];
  const profiles: StructuredProfile[] = [];
  const lower = pageUrl.toLowerCase();
  if (!lower.includes("/feed") && !lower.includes("/recent-activity")) {
    return { posts, profiles };
  }
  const main = doc.querySelector("main") || doc.body;
  if (!main) return { posts, profiles };

  const containers = new Set<Element>();
  for (const el of Array.from(
    main.querySelectorAll('[data-urn*="urn:li:activity:"], [data-urn*="urn:li:ugcPost:"], [data-id*="urn:li:activity:"], [componentkey*="FeedType"], article, [role="listitem"]'),
  )) {
    containers.add(el);
  }

  // Keep leaf-most post containers that actually look like posts (have author link + body text).
  const candidateList = Array.from(containers).filter((el) => {
    const txt = getElementText(el);
    if (txt.length < 40 || txt.length > 15000) return false;
    for (const other of containers) {
      if (other !== el && el.contains(other) && getElementText(other).length >= 80) {
        // Only skip parent if child also carries an activity/ugcPost URN or FeedType key.
        const childUrn =
          extractPostURNFromString(other.getAttribute("data-urn") || "") ||
          extractPostURNFromString(other.getAttribute("data-id") || "") ||
          tryBase64PostURN(other.getAttribute("componentkey") || "");
        if (childUrn) return false;
      }
    }
    return true;
  });

  const seenUrns = new Set<string>();
  for (const card of candidateList) {
    // Extract post URN from attributes, base64 componentkey, or links inside the card.
    let postUrn =
      extractPostURNFromString(card.getAttribute("data-urn") || "") ||
      extractPostURNFromString(card.getAttribute("data-id") || "") ||
      tryBase64PostURN(card.getAttribute("componentkey") || "");
    if (!postUrn) {
      for (const a of Array.from(card.querySelectorAll('a[href*="/feed/update/"], a[href*="urn:li:"]'))) {
        postUrn = extractPostURNFromString(a.getAttribute("href") || "");
        if (postUrn) break;
      }
    }
    if (!postUrn) {
      for (const child of Array.from(card.querySelectorAll("[componentkey], [data-urn]")).slice(0, 20)) {
        postUrn =
          extractPostURNFromString(child.getAttribute("data-urn") || "") ||
          tryBase64PostURN(child.getAttribute("componentkey") || "");
        if (postUrn) break;
      }
    }
    if (!postUrn || seenUrns.has(postUrn)) continue;

    // Find author profile/company link.
    let authorSlug = "";
    let authorProfileUrl = "";
    let authorName = "";
    for (const a of Array.from(card.querySelectorAll('a[href*="/in/"], a[href*="/company/"]'))) {
      const href = a.getAttribute("href") || "";
      if (href.includes("/in/")) {
        const ex = extractSlugFromHref(href);
        if (ex.slug) {
          authorSlug = ex.slug;
          authorProfileUrl = ex.url;
        }
      }
      const rawA = getElementText(a);
      for (const part of rawA.split(/\r?\n/)) {
        const cand = cleanWhitespace(part)
          .replace(/\s*[•·]\s*(?:1st|2nd|3rd\+?|following|you|1°|2°|3°\+?)$/i, "")
          .trim();
        if (cand && cand.length >= 2 && cand.length <= 80 && !isSkippableLine(cand)) {
          authorName = cand;
          break;
        }
      }
      if (authorName) break;
    }

    const lines = getCleanLines(card, 60);
    const fullCardText = lines.join("\n");
    const isSponsored = lines.some((l) => {
      const low = l.toLowerCase();
      return low === "promoted" || low === "sponsored" || low === "sponsorizzato";
    });
    const counts = parseEngagementCounts(fullCardText);
    const impressions = parseImpressionsCount(fullCardText);
    const hasOwnAnalyticsLink = Boolean(card.querySelector('a[href*="/analytics/post-summary/"]'));
    const isMine =
      impressions > 0 ||
      hasOwnAnalyticsLink ||
      /\b(?:view analytics|visualizza analisi)\b/i.test(fullCardText);

    let timeToken = "";
    let authorHeadline = "";
    const bodyLines: string[] = [];
    const authorNameLower = authorName.toLowerCase();

    for (const line of lines) {
      const low = line.toLowerCase();
      if (isSkippableLine(line) || isEngagementLine(line) || isPostChromeLine(line)) continue;
      if (
        low === "like" ||
        low === "comment" ||
        low === "repost" ||
        low === "send" ||
        low === "promoted" ||
        low === "sponsored"
      ) {
        continue;
      }
      if (isRelativeTimeToken(line)) {
        if (!timeToken) timeToken = line;
        continue;
      }
      if (authorNameLower && (low === authorNameLower || low.startsWith(authorNameLower + " •") || low.startsWith(authorNameLower + " ·"))) {
        continue;
      }
      if (!authorHeadline && bodyLines.length === 0 && line.length <= 220 && !timeToken) {
        authorHeadline = line;
        continue;
      }
      const cleaned = line.replace(/\s*(?:…|\.\.\.)?\s*(?:more|see more|vedi altro|altro)\s*$/i, "").trim();
      if (cleaned.length >= 4 && !isPostChromeLine(cleaned)) {
        bodyLines.push(cleaned);
      }
    }

    const bodyText = bodyLines.join("\n").trim();
    if (!bodyText || bodyText.length < 15) continue;
    if (!authorName && !authorSlug) continue;

    seenUrns.add(postUrn);
    const snowflake = decodeSnowflakeTime(postUrn);
    const publishedAt = snowflake || (timeToken ? parseRelativeTime(timeToken, nowMs) : "");
    const authorHint = authorSlug ? lookupIdentity(authorSlug) : undefined;

    posts.push({
      post_urn: postUrn,
      url: `https://www.linkedin.com/feed/update/${postUrn}/`,
      author_profile_urn: authorHint?.member_urn || undefined,
      author_public_id: authorSlug || undefined,
      author_profile_url: authorProfileUrl || undefined,
      author_name: authorName || authorHint?.full_name || undefined,
      author_headline: authorHeadline || undefined,
      text: bodyText.slice(0, 8000),
      published_at: publishedAt || undefined,
      published_precision: snowflake ? "exact" : publishedAt ? "approx" : undefined,
      reactions_count: counts.reactions || undefined,
      comments_count: counts.comments || undefined,
      reposts_count: counts.reposts || undefined,
      impressions_count: impressions || undefined,
      is_sponsored: isSponsored,
      is_mine: isMine || undefined,
      analytics_updated_at: isMine ? new Date(nowMs).toISOString() : undefined,
      source: isMine ? "creator_analytics" : "extension",
    });

    if (authorSlug && authorName) {
      const role = parseRoleFromHeadline(authorHeadline);
      const avatarUrl = findAvatarInContainer(card, authorName);
      profiles.push({
        member_urn: authorHint?.member_urn || undefined,
        public_id: authorSlug,
        profile_url: authorProfileUrl,
        full_name: authorName,
        headline: authorHeadline || undefined,
        current_company: role.company,
        current_title: role.title,
        avatar_url: avatarUrl || undefined,
        detail_level: "card",
      });
    }
  }

  return { posts, profiles };
}

/**
 * Passively extracts open Messaging thread messages & conversation list items
 * from `/messaging/` (works both in top frame and inside LinkedIn's `/preload/` iframe).
 */
export function extractMessagesFromDOM(
  doc: Document,
  pageUrl: string,
): { conversations: StructuredConversation[]; messages: StructuredMessage[] } {
  const conversations: StructuredConversation[] = [];
  const messages: StructuredMessage[] = [];
  const lower = pageUrl.toLowerCase();
  if (!lower.includes("/messaging") && !doc.querySelector(".msg-s-message-list, .msg-conversations-container__conversations-list")) {
    return { conversations, messages };
  }

  // Extract active thread ID from URL `/messaging/thread/<threadId>/`
  const threadMatch = /\/messaging\/thread\/([^/?#]+)/i.exec(pageUrl);
  const rawThreadId = threadMatch ? decodeURIComponent(threadMatch[1]).trim() : "";
  let activeConvUrn = "";
  if (rawThreadId) {
    if (rawThreadId.startsWith("urn:li:messagingThread:")) {
      activeConvUrn = rawThreadId;
    } else if (rawThreadId.startsWith("urn:li:msg_conversation:") || rawThreadId.startsWith("urn:li:fs_conversation:")) {
      const rest = rawThreadId.slice(rawThreadId.indexOf(":", "urn:li:".length) + 1);
      const unwrapped =
        rest.startsWith("(") && rest.endsWith(")")
          ? rest.slice(1, -1).split(",").pop()?.trim() || rest
          : rest;
      activeConvUrn = `urn:li:messagingThread:${unwrapped}`;
    } else {
      activeConvUrn = `urn:li:messagingThread:${rawThreadId}`;
    }
  }

  const headerNameEl =
    doc.querySelector(".msg-entity-lockup__entity-title, h2.msg-overlay-bubble-header__title") ||
    doc.querySelector(".msg-thread__link-to-profile h1, .msg-thread__link-to-profile h2, .msg-thread__link-to-profile h3") ||
    doc.querySelector(".msg-thread__link-to-profile");
  let activeTitle = headerNameEl ? extractFirstLineName(headerNameEl) : "";
  if (activeTitle.includes("|") || activeTitle.length > 65) {
    activeTitle = "";
  }

  if (activeConvUrn) {
    const msgItems = Array.from(doc.querySelectorAll(".msg-s-message-list__event, .msg-s-event-listitem"));
    let lastSender = activeTitle;
    let lastBody = "";
    for (const item of msgItems) {
      const senderEl = item.querySelector(".msg-s-message-group__name, .msg-s-message-group__profile-link");
      if (senderEl) {
        const s = cleanWhitespace(getElementText(senderEl));
        if (s) lastSender = s;
      }
      const bodyEl = item.querySelector(".msg-s-event-listitem__body, .msg-s-event__content p");
      const body = bodyEl ? cleanWhitespace(getElementText(bodyEl)) : "";
      if (!body) continue;
      lastBody = body;
      messages.push({
        conversation_urn: activeConvUrn,
        conversation_title: activeTitle || undefined,
        sender_name: lastSender || undefined,
        body,
        source: "extension",
      });
    }
    if (activeTitle || lastBody) {
      conversations.push({
        conversation_urn: activeConvUrn,
        title: activeTitle || undefined,
        participant_names: activeTitle || undefined,
        last_message_preview: lastBody ? lastBody.slice(0, 240) : undefined,
      });
    }
  }

  return { conversations, messages };
}

/**
 * Passively extracts organization details from a LinkedIn `/company/<slug>/`
 * or `/school/<slug>/` page DOM (name, tagline, industry, website).
 */
export function extractOrganizationFromDOM(
  doc: Document,
  pageUrl: string,
): StructuredOrganization | null {
  const m = pageUrl.match(/linkedin\.com\/(company|school)\/([^/?#]+)/i);
  if (!m) return null;
  const kind = m[1].toLowerCase();
  let slug = m[2];
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // Keep raw slug if malformed percent-encoding.
  }
  slug = slug.trim().toLowerCase();
  if (!slug) return null;
  const orgUrl = `https://www.linkedin.com/${kind}/${encodeURIComponent(slug)}/`;

  const main = doc.querySelector("main") || doc.body;
  if (!main) return null;

  const h1 = main.querySelector("h1");
  const h1Text = h1 ? cleanWhitespace(getElementText(h1)) : "";
  const titleName = parseNameFromTitle(doc.title || "").replace(/\s*[:|-]\s*(Overview|About|Posts|Jobs).*$/i, "").trim();
  const name = h1Text && h1Text.length >= 2 && h1Text.length <= 120 ? h1Text : titleName;
  if (!name) return null;

  let topCard: Element = main.querySelector("section") || main;
  if (h1) {
    const sec = h1.closest("section");
    if (sec && main.contains(sec)) {
      topCard = sec;
    }
  }
  const lines = getCleanLines(topCard, 35);
  const nameIdx = lines.findIndex((l) => l.toLowerCase() === name.toLowerCase());
  let tagline = "";
  let industry = "";

  for (let i = nameIdx >= 0 ? nameIdx + 1 : 0; i < lines.length; i++) {
    const line = lines[i];
    const low = line.toLowerCase();
    if (
      isSkippableLine(line) ||
      low === name.toLowerCase() ||
      low === "visit website" ||
      low === "visita il sito web" ||
      low === "home" ||
      low === "about" ||
      low === "informazioni" ||
      low === "posts" ||
      low === "jobs" ||
      low === "people" ||
      /^\d[\d.,\s]*[km]?\s*(followers?|follower|employees?|dipendenti)/i.test(low)
    ) {
      continue;
    }
    // Industry / location metadata line typically has middots (e.g., "Software Development · San Francisco, CA · 50K followers")
    if (!industry && /[·•]/.test(line)) {
      const firstSeg = cleanWhitespace(line.split(/[·•]/)[0] || "");
      if (firstSeg.length >= 3 && firstSeg.length <= 80 && !/^\d/.test(firstSeg)) {
        industry = firstSeg;
        continue;
      }
    }
    if (!tagline && line.length >= 8 && line.length <= 220) {
      tagline = line;
    } else if (!industry && line.length >= 3 && line.length <= 80) {
      industry = line;
    }
    if (tagline && industry) break;
  }

  // On /company/<slug>/about/, LinkedIn also renders structured <dt>/<dd> metadata
  // (Website, Industry, Overview) inside the About section.
  let website = "";
  for (const dt of Array.from(main.querySelectorAll("dt"))) {
    const dtLabel = cleanWhitespace(getElementText(dt)).toLowerCase();
    const dd = dt.nextElementSibling;
    if (!dd || dd.tagName.toLowerCase() !== "dd") continue;
    const ddText = cleanWhitespace(getElementText(dd));
    if (!ddText) continue;
    if (!industry && (dtLabel === "industry" || dtLabel === "settore")) {
      if (ddText.length >= 2 && ddText.length <= 100) industry = ddText;
    }
    if (!website && (dtLabel === "website" || dtLabel === "sito web")) {
      const a = dd.querySelector("a[href]");
      const href = (a?.getAttribute("href") || ddText).trim();
      if (/^https?:\/\//i.test(href)) {
        try {
          const u = new URL(href);
          if (!u.hostname.toLowerCase().endsWith("linkedin.com")) {
            website = href;
          }
        } catch {
          // ignore
        }
      }
    }
  }

  // Look for an external website link inside the top card or About section.
  if (!website) {
    for (const a of Array.from(main.querySelectorAll("a[href]"))) {
      const href = (a.getAttribute("href") || "").trim();
      if (!/^https?:\/\//i.test(href)) continue;
      try {
        const u = new URL(href);
        const host = u.hostname.toLowerCase();
        if (host.endsWith("linkedin.com") || host.endsWith("licdn.com")) continue;
        const label = cleanWhitespace(getElementText(a)).toLowerCase();
        if (
          label.includes("visit website") ||
          label.includes("visita il sito") ||
          label.includes("website") ||
          label.includes(host.replace(/^www\./, "")) ||
          !website
        ) {
          website = href;
          if (label.includes("website") || label.includes("sito")) break;
        }
      } catch {
        // ignore malformed URL
      }
    }
  }

  // Fallback tagline from About Overview paragraph if top card had no tagline.
  if (!tagline) {
    for (const h of Array.from(main.querySelectorAll("h2, h3"))) {
      const heading = cleanWhitespace(getElementText(h)).toLowerCase();
      if (heading === "overview" || heading === "panoramica") {
        const sec = h.closest("section") || h.parentElement;
        const p = sec?.querySelector("p");
        const pText = p ? cleanWhitespace(getElementText(p)) : "";
        if (pText.length >= 12) {
          tagline = pText.slice(0, 280);
          break;
        }
      }
    }
  }

  const logoUrl = findCompanyLogoInContainer(topCard) || findCompanyLogoInContainer(main);

  return {
    slug,
    name,
    industry: industry || undefined,
    tagline: tagline || undefined,
    website: website || undefined,
    org_url: orgUrl,
    logo_url: logoUrl || undefined,
  };
}

/**
 * Passively extracts visible company cards (slug, name, logo, industry, tagline)
 * on `/search/results/companies/` and `/search/results/all/` pages.
 */
export function extractCompanySearchResultsFromDOM(
  doc: Document,
  pageUrl: string,
): StructuredOrganization[] {
  const lower = pageUrl.toLowerCase();
  if (!lower.includes("/search/results/companies") && !lower.includes("/search/results/all")) {
    return [];
  }
  const main = doc.querySelector("main") || doc.body;
  if (!main) return [];

  const orgs: StructuredOrganization[] = [];
  const seenSlugs = new Set<string>();
  const anchors = Array.from(main.querySelectorAll('a[href*="/company/"], a[href*="/school/"]'));

  for (const a of anchors) {
    const { slug, url } = extractCompanySlugFromHref(a.getAttribute("href") || "");
    if (!slug || seenSlugs.has(slug)) continue;

    const card = a.closest("li, article, [role='listitem']") || a.parentElement || a;
    // Skip broad wrappers containing multiple different companies.
    const distinctSlugs = new Set<string>();
    for (const ca of Array.from(card.querySelectorAll('a[href*="/company/"], a[href*="/school/"]'))) {
      const s = extractCompanySlugFromHref(ca.getAttribute("href") || "").slug;
      if (s) distinctSlugs.add(s);
    }
    if (distinctSlugs.size > 1) continue;

    const lines = getCleanLines(card, 12).filter((l) => !isSkippableLine(l));
    let name = extractFirstLineName(a);
    if ((!name || name.length < 2) && lines.length > 0) {
      name = lines[0];
    }
    if (!name || name.length < 2 || name.length > 100) continue;

    let industry = "";
    let tagline = "";
    for (const line of lines) {
      const low = line.toLowerCase();
      if (low === name.toLowerCase() || /^\d[\d.,\s]*[km]?\s*(followers?|follower|employees?|dipendenti)/i.test(low)) {
        continue;
      }
      if (!industry && /[·•]/.test(line)) {
        const firstSeg = cleanWhitespace(line.split(/[·•]/)[0] || "");
        if (firstSeg.length >= 3 && firstSeg.length <= 80 && !/^\d/.test(firstSeg)) {
          industry = firstSeg;
          continue;
        }
      }
      if (!tagline && line.length >= 8 && line.length <= 220) {
        tagline = line;
      }
    }

    const logoUrl = findCompanyLogoInContainer(card);
    seenSlugs.add(slug);
    orgs.push({
      slug,
      name,
      industry: industry || undefined,
      tagline: tagline || undefined,
      org_url: url,
      logo_url: logoUrl || undefined,
    });
  }

  return orgs;
}

export function extractPostIdentityFromURL(pageUrl: string): { postUrn?: string; canonicalUrl?: string } {
  try {
    const u = new URL(pageUrl);
    if (!u.hostname.toLowerCase().endsWith("linkedin.com")) return {};
    const path = u.pathname;
    const lowPath = path.toLowerCase();
    if (!lowPath.startsWith("/posts/") && !lowPath.startsWith("/feed/update/") && !lowPath.startsWith("/pulse/")) {
      return {};
    }
    const cleanPath = path.endsWith("/") ? path : `${path}/`;
    const canonicalUrl = `https://www.linkedin.com${cleanPath}`;

    const feedMatch = path.match(/\/feed\/update\/(urn:li:(?:activity|share|ugcPost):\d{15,20})/i);
    if (feedMatch) {
      let urn = feedMatch[1];
      if (urn.toLowerCase().startsWith("urn:li:ugcpost:")) {
        urn = `urn:li:ugcPost:${urn.slice("urn:li:ugcpost:".length)}`;
      }
      return { postUrn: urn, canonicalUrl };
    }
    const slugMatch = path.match(/(?:^|[-/])(activity|share|ugcpost)[-: ](\d{15,20})\b/i);
    if (slugMatch) {
      const kind = slugMatch[1].toLowerCase() === "ugcpost" ? "ugcPost" : slugMatch[1].toLowerCase();
      return { postUrn: `urn:li:${kind}:${slugMatch[2]}`, canonicalUrl };
    }
    return { canonicalUrl };
  } catch {
    return {};
  }
}

const COMMENT_UI_SKIP_EXACT = new Set([
  "like",
  "reply",
  "mi piace",
  "rispondi",
  "author",
  "autore",
  "edited",
  "modificato",
  "see translation",
  "vedi traduzione",
  "load more comments",
  "load previous comments",
  "carica altri commenti",
  "see reply",
  "see replies",
  "see previous replies",
  "see more replies",
  "show reply",
  "show replies",
  "show previous replies",
  "show more replies",
  "load more replies",
  "load previous replies",
  "hide replies",
  "hide reply",
  "nascondi risposte",
  "nascondi risposta",
  "mostra altre risposte",
  "mostra risposte",
  "vedi risposta",
  "vedi risposte",
  "vedi altre risposte",
  "verified profile",
  "profilo verificato",
  "premium profile",
  "profilo premium",
  "open to work",
  "hiring",
  "more",
  "…more",
  "...more",
  "see more",
  "…see more",
  "...see more",
  "most relevant",
  "most recent",
  "più rilevanti",
  "più recenti",
  "add a comment…",
  "add a comment...",
  "aggiungi un commento…",
  "aggiungi un commento...",
  "repost",
  "send",
  "invia",
  "comment",
  "commenta",
]);

function isCommentUiNoise(line: string): boolean {
  const low = line.trim().toLowerCase();
  if (!low) return true;
  if (COMMENT_UI_SKIP_EXACT.has(low)) return true;
  if (isSkippableLine(line)) return true;
  if (/^\d[\d,.]*[km]?\s*(?:impressions?|impressioni|views?|visualizzazioni)$/i.test(low)) return true;
  if (/^\d+\s*(?:more\s+|previous\s+)?(?:replies|reply|risposte|risposta|likes?|reactions?|reazioni)$/i.test(low)) return true;
  if (/^(?:load|see|show|view|hide)\s+\d*\s*(?:more|previous)?\s*(?:comments?|repl(?:y|ies))/i.test(low)) return true;
  if (/^(?:carica|mostra|vedi|visualizza|nascondi)\s+\d*\s*(?:altri|altre|precedenti)?\s*(?:commenti|rispost[ae])/i.test(low)) return true;
  if (/^(?:…|\.\.\.)?\s*(?:more|see\s+more|show\s+less|altro|vedi\s+altro|mostra\s+altro|mostra\s+meno)$/i.test(low)) return true;
  if (/^(?:[•·]\s*)?(?:verified(?:\s+profile)?|premium(?:\s+profile)?|open\s+to\s+work|hiring|author|autore|you|1st|2nd|3rd\+?)(?:\s*[•·,]?\s*(?:verified(?:\s+profile)?|premium(?:\s+profile)?|open\s+to\s+work|hiring|author|autore|you|1st|2nd|3rd\+?))*$/i.test(low)) return true;
  return false;
}

const SIDEBAR_MARKER_RE =
  /\b(?:profile viewers|your premium features|visualizzazioni del profilo|le tue funzionalità premium)\b/i;

function hasSidebarWidget(el: Element): boolean {
  if (el.tagName && el.tagName.toLowerCase() === "aside") return true;
  const txt = el.textContent || "";
  return SIDEBAR_MARKER_RE.test(txt);
}

function isAfterInDocument(a: Element, b: Element, scope?: Element): boolean {
  if (typeof a.compareDocumentPosition === "function") {
    // Bit 4 (DOCUMENT_POSITION_FOLLOWING) means b follows a; we want `a` after `b`.
    return Boolean(b.compareDocumentPosition(a) & 4);
  }
  if (scope) {
    let seenB = false;
    let foundAAfterB = false;
    const walk = (node: Element) => {
      if (foundAAfterB) return;
      if (node === b) {
        seenB = true;
      } else if (node === a && seenB) {
        foundAAfterB = true;
        return;
      }
      const kids = node.children ? Array.from(node.children) : [];
      for (const k of kids) {
        walk(k);
        if (foundAAfterB) return;
      }
    };
    walk(scope);
    return foundAAfterB;
  }
  return false;
}

/**
 * Isolates the center post+comments column on a single-post page so LinkedIn's
 * left profile sidebar ("Profile viewers", "Post impressions", "Premium") is
 * NEVER mixed into the post's author, text, or impressions.
 */
function findPostColumnRoot(main: Element, urnHolder: Element | null): Element {
  let anchor: Element | null = urnHolder && !hasSidebarWidget(urnHolder) ? urnHolder : null;

  if (!anchor) {
    // Look for a Flagship SDUI [componentkey] carrying a post URN.
    for (const el of Array.from(main.querySelectorAll("[componentkey]")).slice(0, 80)) {
      if (!hasSidebarWidget(el) && extractPostUrnFromElementAttrs(el)) {
        anchor = el;
        break;
      }
    }
  }

  if (!anchor) {
    // Look for the post action bar / comment composer ("Repost", "Add a comment", "Most recent").
    for (const btn of Array.from(main.querySelectorAll("button, [role='button'], [role='textbox'], p, span")).slice(0, 200)) {
      const label = cleanWhitespace(getElementText(btn)).toLowerCase();
      if (
        label === "repost" ||
        label === "diffondi" ||
        label === "most recent" ||
        label === "most relevant" ||
        label === "più recenti" ||
        label === "più rilevanti" ||
        label.startsWith("add a comment") ||
        label.startsWith("aggiungi un commento")
      ) {
        if (!hasSidebarWidget(btn)) {
          anchor = btn;
          break;
        }
      }
    }
  }

  if (!anchor) return main;

  // Walk up from the anchor to the highest ancestor inside `main` that does NOT
  // swallow the left sidebar ("Profile viewers" / "Your Premium features").
  let best: Element = anchor;
  let cur: Element | null = anchor.parentElement;
  for (let d = 0; d < 12 && cur && cur !== main; d++) {
    if (hasSidebarWidget(cur)) break;
    best = cur;
    cur = cur.parentElement;
  }
  return best;
}

/**
 * Passively extracts the main post (including sponsored/promoted posts) and all
 * visible comments & commenter profiles from a LinkedIn single-post page
 * (`/posts/...`, `/feed/update/...`, `/pulse/...`).
 */
export function extractPostCommentsFromDOM(
  doc: Document,
  pageUrl: string,
  lookupIdentity: IdentityLookup = lookupProfileIdentity,
  nowMs = Date.now(),
): { post: StructuredPost | null; comments: StructuredComment[]; profiles: StructuredProfile[] } {
  const { postUrn: urlPostUrn, canonicalUrl } = extractPostIdentityFromURL(pageUrl);
  if (!canonicalUrl) return { post: null, comments: [], profiles: [] };

  const main = doc.querySelector("main") || doc.body;
  if (!main) return { post: null, comments: [], profiles: [] };

  // Resolve canonical post URN from DOM data-urn if available, falling back to URL URN.
  let postUrn = urlPostUrn || "";
  const urnHolder = main.querySelector('[data-urn*="urn:li:activity:"], [data-urn*="urn:li:share:"], [data-urn*="urn:li:ugcPost:"]');
  if (urnHolder) {
    const rawUrn = urnHolder.getAttribute("data-urn") || "";
    const m = rawUrn.match(/(urn:li:(?:activity|share|ugcPost):\d{15,20})/);
    if (m) postUrn = m[1];
  }

  // Isolate the center post+comments column, excluding the logged-in user's left sidebar.
  const postColumn = findPostColumnRoot(main, urnHolder);

  // Locate explicit comment containers first (classic Voyager/Ember & modern LinkedIn SDUI).
  const commentNodes = new Set<Element>();
  const explicitSelectors = [
    "article.comments-comment-entity",
    "article.comments-comment-item",
    '[data-id^="urn:li:comment:"]',
    '[data-urn*="urn:li:comment:"]',
    '[data-test-id="comment-entity"]',
  ];
  for (const el of Array.from(postColumn.querySelectorAll(explicitSelectors.join(", ")))) {
    commentNodes.add(el);
  }

  // Fallback 1: nested <article> tags inside postColumn.
  if (commentNodes.size === 0) {
    const allArticles = Array.from(postColumn.querySelectorAll("article"));
    const nestedArticles = allArticles.filter((a) => allArticles.some((outer) => outer !== a && outer.contains(a)));
    const candidateArticles = nestedArticles.length > 0 ? nestedArticles : allArticles.slice(1);
    for (const a of candidateArticles) {
      if (a.querySelector('a[href*="/in/"]')) {
        commentNodes.add(a);
      }
    }
  }

  // Locate the comments section boundary — ALWAYS prefer the sort dropdown
  // ("Most relevant" / "Most recent") first so reactor avatars rendered between
  // "Add a comment..." and "Most recent" are excluded from the comment list!
  const findCommentBoundary = (scope: Element): Element | null => {
    const controls = Array.from(
      scope.querySelectorAll("button, [role='button'], [role='textbox'], [contenteditable='true'], input, textarea"),
    );
    // Pass 1: Comment sort control ("Most recent" / "Most relevant")
    for (const el of controls) {
      if (hasSidebarWidget(el)) continue;
      const txt = cleanWhitespace(getElementText(el)).toLowerCase().replace(/\s*[▾▼]$/, "").trim();
      const aria = (el.getAttribute("aria-label") || "").toLowerCase();
      if (
        txt === "most recent" ||
        txt === "most relevant" ||
        txt === "più recenti" ||
        txt === "più rilevanti" ||
        aria.includes("sort comments") ||
        aria.includes("ordina i commenti")
      ) {
        return el;
      }
    }
    // Pass 2: Comment composer ("Add a comment...")
    for (const el of controls) {
      if (hasSidebarWidget(el)) continue;
      const txt = cleanWhitespace(getElementText(el)).toLowerCase();
      const aria = (el.getAttribute("aria-label") || el.getAttribute("placeholder") || "").toLowerCase();
      if (
        txt.startsWith("add a comment") ||
        txt.startsWith("aggiungi un commento") ||
        aria.includes("add a comment") ||
        aria.includes("aggiungi un commento")
      ) {
        return el;
      }
    }
    // Pass 3: Post action bar ("Repost" / "Send")
    for (const el of controls) {
      if (hasSidebarWidget(el)) continue;
      const txt = cleanWhitespace(getElementText(el)).toLowerCase();
      if (txt === "repost" || txt === "diffondi" || txt === "send" || txt === "invia") {
        return el;
      }
    }
    return null;
  };

  let commentScope: Element = postColumn;
  let commentBoundary = findCommentBoundary(postColumn);
  if (!commentBoundary && postColumn !== main) {
    const mainBoundary = findCommentBoundary(main);
    if (mainBoundary) {
      commentScope = main;
      commentBoundary = mainBoundary;
    }
  }

  // Fallback 2 (Flagship Web SDUI): comments are <div> cards after `commentBoundary`,
  // each anchored by a commenter <a href="/in/<slug>/"> (or company reply <a href="/company/<slug>/">)
  // with a real name + relative timestamp or Like/Reply actions.
  // When a parent comment's body and nested replies share the same thread container,
  // `excludedByNode` maps that container to the child reply subtrees to skip.
  const excludedByNode = new Map<Element, Element[]>();

  const hasCommentActionControl = (el: Element): boolean => {
    if (typeof el.querySelector !== "function") return false;
    return Boolean(
      el.querySelector(
        'button[aria-label*="like" i], button[aria-label*="react" i], button[aria-label*="reply" i], button[aria-label*="mi piace" i], button[aria-label*="rispondi" i], [role="button"][aria-label*="like" i], [role="button"][aria-label*="reply" i]',
      ),
    );
  };

  const getCleanLinesFiltered = (root: Element, excluded: Element[] | undefined, maxLines = 60): string[] => {
    if (!excluded || excluded.length === 0) return getCleanLinesPreserveParagraphs(root, maxLines);
    const out: string[] = [];
    const seen = new Set<string>();
    const collect = (el: Element) => {
      if (out.length >= maxLines) return;
      for (const ex of excluded) {
        if (el === ex || ex.contains(el)) return;
      }
      let containsExcluded = false;
      for (const ex of excluded) {
        if (el.contains(ex)) {
          containsExcluded = true;
          break;
        }
      }
      if (!containsExcluded) {
        for (const line of getCleanLinesPreserveParagraphs(el, maxLines - out.length)) {
          if (line === "") {
            if (out.length > 0 && out[out.length - 1] !== "") out.push("");
            continue;
          }
          if (!seen.has(line)) {
            seen.add(line);
            out.push(line);
            if (out.length >= maxLines) return;
          }
        }
        return;
      }
      const kids = el.children ? Array.from(el.children) : [];
      for (const kid of kids) {
        collect(kid);
        if (out.length >= maxLines) return;
      }
    };
    collect(root);
    while (out.length > 0 && out[out.length - 1] === "") out.pop();
    return out;
  };

  const collectFlagshipCommentCards = (scope: Element, boundary: Element) => {
    const allAuthorLinks = Array.from(scope.querySelectorAll('a[href*="/in/"], a[href*="/company/"]'));
    const postBoundaryLinks: { el: Element; key: string; name: string }[] = [];

    for (const a of allAuthorLinks) {
      if (hasSidebarWidget(a)) continue;
      if (!isAfterInDocument(a, boundary, scope)) continue;
      if (isInlineMentionLink(a)) continue;
      const href = a.getAttribute("href") || "";
      const slug = extractSlugFromHref(href).slug || extractCompanySlugFromHref(href).slug;
      if (!slug) continue;
      const rawName = extractFirstLineName(a);
      if (
        rawName.length < 2 ||
        rawName.length > 80 ||
        isCommentUiNoise(rawName) ||
        rawName.toLowerCase() === "premium" ||
        /^(?:see|view|show)\s+/i.test(rawName)
      ) {
        continue;
      }
      postBoundaryLinks.push({ el: a, key: slug, name: rawName });
    }

    const headerLinkEls = new Set(postBoundaryLinks.map((x) => x.el));

    const isSameHeaderPair = (a: Element, otherA: Element): boolean => {
      if (a === otherA) return true;
      if (a.parentElement && (a.parentElement === otherA.parentElement || a.parentElement.contains(otherA) || otherA.parentElement?.contains(a))) {
        return true;
      }
      return false;
    };

    for (const { el: a, name: linkAuthorName } of postBoundaryLinks) {
      let chosen: Element | null = null;
      let stoppedAtParent: Element | null = null;
      let cur: Element | null = a.parentElement;
      for (let d = 0; d < 14 && cur && cur !== scope && cur !== main; d++) {
        if (hasSidebarWidget(cur)) break;
        if (boundary.contains(cur) || cur.contains(boundary)) break;
        // Stop if ancestor swallows another distinct comment's header link
        // (even if the same author replied multiple times on the same post!).
        const otherHeaderLinks = Array.from(cur.querySelectorAll('a[href*="/in/"], a[href*="/company/"]')).filter(
          (otherA) => headerLinkEls.has(otherA) && !isSameHeaderPair(a, otherA),
        );
        if (otherHeaderLinks.length > 0) {
          stoppedAtParent = cur;
          break;
        }

        const lines = getCleanLines(cur, 40);
        const hasTime = lines.some(isRelativeTimeToken);
        const hasLikeOrReply =
          lines.some((l) => /^(?:like|reply|mi piace|rispondi)$/i.test(l.trim())) || hasCommentActionControl(cur);
        if (lines.length >= 2 && (hasTime || hasLikeOrReply)) {
          chosen = cur;
        }
        cur = cur.parentElement;
      }

      // If walking up hit a parent thread wrapper containing nested replies while `chosen`
      // only held the author header (no body lines yet), extract the parent comment from
      // `stoppedAtParent` excluding the child subtrees that own the other comments/replies.
      if (stoppedAtParent) {
        const chosenLines = chosen ? getCleanLines(chosen, 20) : [];
        const meaningfulInChosen = chosenLines.filter(
          (l) =>
            !isRelativeTimeToken(l) &&
            !isCommentUiNoise(l) &&
            !isEngagementLine(l) &&
            l.toLowerCase() !== linkAuthorName.toLowerCase() &&
            !l.toLowerCase().startsWith(linkAuthorName.toLowerCase() + " "),
        );
        if (meaningfulInChosen.length < 2) {
          const allHeadersInParent = Array.from(
            stoppedAtParent.querySelectorAll('a[href*="/in/"], a[href*="/company/"]'),
          ).filter((el) => headerLinkEls.has(el));
          // Only unwrap a thread container where `a` is the FIRST comment header (not the whole page list).
          if (allHeadersInParent.length >= 2 && allHeadersInParent.length <= 12 && isSameHeaderPair(a, allHeadersInParent[0])) {
            const otherHeaders = allHeadersInParent.filter((el) => !isSameHeaderPair(a, el));
            const excludedChildren: Element[] = [];
            const kids = stoppedAtParent.children ? Array.from(stoppedAtParent.children) : [];
            for (const kid of kids) {
              if (kid.contains(a)) continue;
              if (otherHeaders.some((oh) => kid === oh || kid.contains(oh))) {
                excludedChildren.push(kid);
              }
            }
            if (excludedChildren.length > 0) {
              const filteredLines = getCleanLinesFiltered(stoppedAtParent, excludedChildren, 40);
              const hasTime = filteredLines.some(isRelativeTimeToken);
              const hasAction =
                filteredLines.some((l) => /^(?:like|reply|mi piace|rispondi)$/i.test(l.trim())) ||
                hasCommentActionControl(stoppedAtParent);
              if (filteredLines.length >= 2 && (hasTime || hasAction)) {
                chosen = stoppedAtParent;
                excludedByNode.set(stoppedAtParent, excludedChildren);
              }
            }
          }
        }
      }

      if (chosen) {
        commentNodes.add(chosen);
      }
    }
  };

  if (commentNodes.size === 0 && commentBoundary) {
    collectFlagshipCommentCards(commentScope, commentBoundary);
    // If postColumn only wrapped the post card (Flagship Web sometimes places the
    // comments feed in a sibling container under `main`), widen scope to `main`.
    if (commentNodes.size === 0 && commentScope !== main) {
      collectFlagshipCommentCards(main, commentBoundary);
    }
  }

  // Deduplicate nested comment containers (keep innermost comment entity, preserving parent URN for replies
  // and keeping thread wrappers that explicitly exclude their child reply subtrees).
  const commentList = Array.from(commentNodes).filter((el) => {
    if (excludedByNode.has(el)) return true;
    for (const other of commentNodes) {
      if (other !== el && el.contains(other)) {
        // Only drop outer if inner is also a comment item (not if outer is a comment and inner is a reply).
        const outerId = el.getAttribute("data-id") || el.getAttribute("data-urn") || "";
        const innerId = other.getAttribute("data-id") || other.getAttribute("data-urn") || "";
        if (!outerId || outerId === innerId) return false;
      }
    }
    return true;
  });

  const comments: StructuredComment[] = [];
  const profileMap = new Map<string, StructuredProfile>();
  const seenComments = new Set<string>();

  const getLeftX = (el: Element): number => {
    const html = el as HTMLElement;
    if (typeof html.getBoundingClientRect === "function") {
      const r = html.getBoundingClientRect();
      if (r && r.width > 0 && Number.isFinite(r.left)) return r.left;
    }
    return -1;
  };
  let rootLeftX = -1;
  for (const node of commentList) {
    const lx = getLeftX(node);
    if (lx >= 0 && (rootLeftX < 0 || lx < rootLeftX)) {
      rootLeftX = lx;
    }
  }

  interface ParsedCommentRef {
    node: Element;
    comment: StructuredComment;
    isReply: boolean;
    rootRef: ParsedCommentRef | null;
  }
  const parsedRefs: ParsedCommentRef[] = [];

  for (const node of commentList) {
    const rawId = node.getAttribute("data-id") || node.getAttribute("data-urn") || "";
    const commentUrnMatch = rawId.match(/(urn:li:comment:\([^)]+\)|urn:li:fsd_comment:\([^)]+\))/);
    const commentUrn = commentUrnMatch ? commentUrnMatch[1] : undefined;

    // Detect parent comment URN if nested inside a reply list under a parent comment.
    let parentCommentUrn: string | undefined;
    let anc: Element | null = node.parentElement;
    while (anc && anc !== main) {
      const ancId = anc.getAttribute("data-id") || anc.getAttribute("data-urn") || "";
      const m = ancId.match(/(urn:li:comment:\([^)]+\)|urn:li:fsd_comment:\([^)]+\))/);
      if (m && m[1] !== commentUrn) {
        parentCommentUrn = m[1];
        break;
      }
      anc = anc.parentElement;
    }

    // Extract author link (/in/<slug>/ or /company/<slug>/), skipping inline @mentions
    // and any excluded nested reply subtrees.
    const excludedKids = excludedByNode.get(node);
    const allNodeProfileLinks = Array.from(node.querySelectorAll('a[href*="/in/"], a[href*="/company/"]')).filter(
      (a) => !(excludedKids && excludedKids.some((ex) => ex === a || ex.contains(a))),
    );
    const authorLinks = allNodeProfileLinks.filter((a) => !isInlineMentionLink(a));
    const mentionLinks = allNodeProfileLinks.filter((a) => isInlineMentionLink(a));

    let authorSlug = "";
    let authorUrl = "";
    let authorName = "";
    let authorIsCompany = false;
    let linkHeadline = "";
    for (const a of authorLinks) {
      const href = a.getAttribute("href") || "";
      const parsedPerson = extractSlugFromHref(href);
      const parsedCompany = !parsedPerson.slug ? extractCompanySlugFromHref(href) : { slug: "", url: "" };
      const slug = parsedPerson.slug || parsedCompany.slug;
      const url = parsedPerson.url || parsedCompany.url;
      if (!slug) continue;
      if (!authorSlug) {
        authorSlug = slug;
        authorUrl = url;
        authorIsCompany = Boolean(parsedCompany.slug);
      }
      const firstLine = extractFirstLineName(a);
      if (!authorName && firstLine.length >= 2 && firstLine.length <= 80 && !isCommentUiNoise(firstLine)) {
        authorName = firstLine;
      }
      if (!linkHeadline) {
        const aLines = getCleanLines(a, 5);
        for (const al of aLines.slice(1)) {
          if (
            al.length >= 4 &&
            al.length <= 280 &&
            !isCommentUiNoise(al) &&
            !isRelativeTimeToken(al) &&
            al.toLowerCase() !== authorName.toLowerCase()
          ) {
            linkHeadline = al;
            break;
          }
        }
      }
    }
    if (!authorName && authorSlug && !authorIsCompany) {
      const hint = lookupIdentity(authorSlug);
      if (hint?.full_name) authorName = hint.full_name;
    }

    const lines = getCleanLinesFiltered(node, excludedKids, 80);
    let headline = linkHeadline;
    let timeToken = "";
    let reactions = 0;
    let degree = "";
    const bodyParts: string[] = [];

    for (const line of lines) {
      if (line === "") {
        if (bodyParts.length > 0 && bodyParts[bodyParts.length - 1] !== "") {
          bodyParts.push("");
        }
        continue;
      }
      const low = line.toLowerCase();
      if (!degree) {
        const d = parseConnectionDegree(line);
        if (d) {
          degree = d;
          if (/^[•·]?\s*(?:1st|2nd|3rd\+?|1°|2°|3°\+?)$/i.test(line)) continue;
        }
      }
      if (isRelativeTimeToken(line)) {
        if (!timeToken) timeToken = line;
        continue;
      }
      if (isEngagementLine(line)) {
        const c = parseEngagementCounts(line);
        if (c.reactions > reactions) reactions = c.reactions;
        continue;
      }
      if (/^\d+$/.test(line.trim())) {
        const n = parseInt(line.trim(), 10);
        if (n > 0 && n < 100000 && reactions === 0) reactions = n;
        continue;
      }
      if (isCommentUiNoise(line)) continue;
      if (authorName && low === authorName.toLowerCase()) continue;
      if (
        authorName &&
        low.startsWith(authorName.toLowerCase()) &&
        (line.length <= authorName.length + 18 ||
          /\b(?:verified(?:\s+profile)?|premium(?:\s+profile)?|open\s+to\s+work|author|autore|1st|2nd|3rd\+?)\b/i.test(
            line.slice(authorName.length),
          ))
      ) {
        continue;
      }
      if (
        headline &&
        bodyParts.length === 0 &&
        (low === headline.toLowerCase() ||
          (headline.length >= 20 && low.startsWith(headline.slice(0, 20).toLowerCase())) ||
          (line.length >= 20 && headline.toLowerCase().startsWith(low.slice(0, 20))))
      ) {
        if (line.length > headline.length) headline = line;
        continue;
      }

      if (
        !headline &&
        bodyParts.length === 0 &&
        line.length >= 4 &&
        line.length <= 280 &&
        ((/[|@]/.test(line) && !/[?!]$/.test(line)) || (line.length <= 160 && !/[.!?]$/.test(line)))
      ) {
        headline = line;
        continue;
      }
      const cleanedLine = line.replace(/\s*(?:…|\.\.\.)?\s*(?:more|see\s+more|vedi\s+altro|altro)\s*$/i, "").trim();
      if (cleanedLine) bodyParts.push(cleanedLine);
    }
    while (bodyParts.length > 0 && bodyParts[bodyParts.length - 1] === "") {
      bodyParts.pop();
    }

    // If everything landed in headline (e.g. a short comment with no headline rendered), promote headline to text.
    let text = bodyParts.join("\n").trim();
    if (!text && headline) {
      text = headline;
      headline = "";
    }
    if (!text || text.length < 2) continue;

    const dedupKey = commentUrn || `${authorSlug || authorName.toLowerCase()}|${text.slice(0, 180)}|${text.length < 40 ? timeToken : ""}`;
    if (seenComments.has(dedupKey)) continue;
    seenComments.add(dedupKey);

    let publishedAt = commentUrn ? decodeSnowflakeTime(commentUrn) : "";
    let publishedPrecision: string | undefined = publishedAt ? "exact" : undefined;
    if (!publishedAt && timeToken) {
      publishedAt = parseRelativeTime(timeToken, nowMs);
      if (publishedAt) publishedPrecision = "approximate";
    }

    const hint = authorSlug && !authorIsCompany ? lookupIdentity(authorSlug) : undefined;
    const role = parseRoleFromHeadline(headline);

    if (!authorIsCompany && (authorSlug || authorName)) {
      const pKey = authorSlug || `name:${authorName.toLowerCase()}`;
      if (!profileMap.has(pKey)) {
        const avatarUrl = findAvatarInContainer(node, authorName);
        profileMap.set(pKey, {
          member_urn: hint?.member_urn,
          public_id: authorSlug || undefined,
          profile_url: authorUrl || undefined,
          full_name: authorName || hint?.full_name || undefined,
          first_name: hint?.first_name,
          last_name: hint?.last_name,
          headline: headline || undefined,
          current_title: role.title,
          current_company: role.company,
          connection_degree: degree || undefined,
          avatar_url: avatarUrl || undefined,
          detail_level: headline ? "card" : "ref",
        });
      }
    }

    // Resolve parent-child thread relationship (2-level LinkedIn thread model):
    // 1. DOM containment inside an earlier comment/thread container (e.g. excludedByNode wrapper)
    // 2. Visual horizontal indentation (getBoundingClientRect().left >= rootLeftX + 20)
    // 3. Inline @Mention link at the start of a reply matching a preceding thread's author
    let parentRef: ParsedCommentRef | null = null;
    for (let i = parsedRefs.length - 1; i >= 0; i--) {
      if (parsedRefs[i].node !== node && parsedRefs[i].node.contains(node)) {
        parentRef = parsedRefs[i].rootRef || parsedRefs[i];
        break;
      }
    }
    if (!parentRef) {
      const lx = getLeftX(node);
      if (lx >= 0 && rootLeftX >= 0 && lx >= rootLeftX + 20) {
        for (let i = parsedRefs.length - 1; i >= 0; i--) {
          if (!parsedRefs[i].isReply) {
            parentRef = parsedRefs[i];
            break;
          }
        }
      }
    }
    if (!parentRef && mentionLinks.length > 0 && parsedRefs.length > 0) {
      const firstMention = mentionLinks[0];
      const mentionSlug = extractSlugFromHref(firstMention.getAttribute("href") || "").slug;
      const mentionName = extractFirstLineName(firstMention).toLowerCase();
      const textLow = text.toLowerCase();
      if (mentionName && textLow.startsWith(mentionName)) {
        for (let i = parsedRefs.length - 1; i >= Math.max(0, parsedRefs.length - 8); i--) {
          const cand = parsedRefs[i];
          const cSlug = (cand.comment.author_public_id || "").toLowerCase();
          const cName = (cand.comment.author_name || "").toLowerCase();
          if ((mentionSlug && cSlug === mentionSlug.toLowerCase()) || (mentionName && cName === mentionName)) {
            parentRef = cand.rootRef || cand;
            break;
          }
        }
      }
    }

    const commentObj: StructuredComment = {
      comment_urn: commentUrn,
      post_urn: postUrn || undefined,
      post_url: canonicalUrl,
      parent_comment_urn: parentCommentUrn || parentRef?.comment.comment_urn || undefined,
      parent_author_public_id: parentRef ? parentRef.comment.author_public_id : undefined,
      parent_author_name: parentRef ? parentRef.comment.author_name : undefined,
      parent_text_prefix: parentRef ? parentRef.comment.text.slice(0, 140) : undefined,
      author_profile_urn: hint?.member_urn,
      author_public_id: !authorIsCompany ? authorSlug || undefined : undefined,
      author_profile_url: !authorIsCompany ? authorUrl || undefined : undefined,
      author_name: authorName || hint?.full_name || undefined,
      author_headline: headline || undefined,
      text: text.slice(0, 4000),
      published_at: publishedAt || undefined,
      published_precision: publishedPrecision,
      reactions_count: reactions || undefined,
    };

    parsedRefs.push({
      node,
      comment: commentObj,
      isReply: Boolean(parentCommentUrn || parentRef),
      rootRef: parentRef ? (parentRef.rootRef || parentRef) : null,
    });
    comments.push(commentObj);
  }

  // Extract main post summary (even if sponsored/promoted!) while excluding comment subtrees
  // and the left profile sidebar.
  let post: StructuredPost | null = null;
  let postRoot: Element = postColumn;
  if (urnHolder && !hasSidebarWidget(urnHolder) && !commentList.some((cn) => cn === urnHolder || cn.contains(urnHolder))) {
    postRoot = urnHolder;
  } else {
    const firstNonCommentArticle = Array.from(postColumn.querySelectorAll("article")).find(
      (a) => !hasSidebarWidget(a) && !commentList.some((cn) => cn === a || cn.contains(a)),
    );
    if (firstNonCommentArticle) {
      postRoot = firstNonCommentArticle;
    }
  }
  const rawPostLines = getCleanLinesPreserveParagraphs(postRoot, 280);
  // Stop collecting post lines once we hit comment UI markers or first commenter's text.
  const firstCommentText = comments[0]?.text.split("\n")[0]?.trim().toLowerCase() || "";
  const postLines: string[] = [];
  let isSponsored = false;
  let postAuthorName = "";
  let postAuthorSlug = "";
  let postAuthorUrl = "";
  let postAuthorIsCompany = false;
  let postTimeToken = "";
  let postCounts = { reactions: 0, comments: 0, reposts: 0 };

  let postAuthorHeadline = "";
  const urlAuthorSlugMatch = /\/posts\/([a-z0-9-]+)_/i.exec(canonicalUrl);
  const expectedUrlAuthorSlug = urlAuthorSlugMatch ? urlAuthorSlugMatch[1].toLowerCase() : "";

  // Find post author link strictly inside postRoot, BEFORE comments/commentBoundary,
  // and NEVER from sidebar/Premium widgets or inline @mentions.
  const candidateAuthorLinks = Array.from(
    postRoot.querySelectorAll('a[href*="/in/"], a[href*="/company/"], a[href*="/school/"]'),
  );
  // If URL carries `/posts/<slug>_...`, check matching slug links first so a commenter can never hijack the author.
  if (expectedUrlAuthorSlug) {
    candidateAuthorLinks.sort((a, b) => {
      const aMatch = (a.getAttribute("href") || "").toLowerCase().includes(`/in/${expectedUrlAuthorSlug}`) ? 0 : 1;
      const bMatch = (b.getAttribute("href") || "").toLowerCase().includes(`/in/${expectedUrlAuthorSlug}`) ? 0 : 1;
      return aMatch - bMatch;
    });
  }
  for (const a of candidateAuthorLinks) {
    if (hasSidebarWidget(a)) continue;
    if (isInlineMentionLink(a)) continue;
    let insideComment = false;
    for (const cn of commentList) {
      if (cn.contains(a)) {
        insideComment = true;
        break;
      }
    }
    if (insideComment) continue;
    if (commentBoundary && isAfterInDocument(a, commentBoundary, commentScope)) continue;
    const href = a.getAttribute("href") || "";
    const txt = extractFirstLineName(a);
    const lowTxt = txt.toLowerCase();
    if (!txt || txt.length < 2 || txt.length > 100 || isSkippableLine(txt) || lowTxt === "premium" || lowTxt === "try premium" || lowTxt === "learn more") {
      continue;
    }
    postAuthorName = txt.replace(/\s*[•·]\s*(?:1st|2nd|3rd\+?|following|you|1°|2°|3°\+?)$/i, "").trim();
    // Capture author headline if the <a> tag itself wraps Name + Headline on subsequent lines.
    const linkLines = getCleanLines(a, 5);
    for (const ll of linkLines.slice(1)) {
      if (ll.length >= 8 && ll.length <= 280 && !isSkippableLine(ll) && !isRelativeTimeToken(ll) && ll.toLowerCase() !== postAuthorName.toLowerCase()) {
        postAuthorHeadline = ll;
        break;
      }
    }
    if (href.includes("/company/") || href.includes("/school/")) {
      postAuthorIsCompany = true;
      postAuthorSlug = "";
      postAuthorUrl = "";
    } else if (href.includes("/in/")) {
      const parsed = extractSlugFromHref(href);
      postAuthorSlug = parsed.slug;
      postAuthorUrl = parsed.url;
    }
    break;
  }

  let skippedAuthorHeadline = false;
  for (const line of rawPostLines) {
    if (line === "") {
      if (postLines.length > 0 && postLines[postLines.length - 1] !== "") {
        postLines.push("");
      }
      continue;
    }
    const low = line.toLowerCase();
    if (low === "promoted" || low === "sponsorizzato" || low === "promosso") {
      isSponsored = true;
      continue;
    }
    if (
      low === "most relevant" ||
      low === "most recent" ||
      low === "più rilevanti" ||
      low === "più recenti" ||
      low === "add a comment…" ||
      low === "add a comment..." ||
      low === "aggiungi un commento…" ||
      low === "aggiungi un commento..." ||
      /\bverified profile\s+(?:1st|2nd|3rd)\b/i.test(low)
    ) {
      break;
    }
    if (
      low.startsWith("promote this post") ||
      low.startsWith("promuovi questo post") ||
      /^verify\s+in\s+\d+/i.test(low) ||
      /^get\s+verified\b/i.test(low) ||
      /^verifica\s+in\s+\d+/i.test(low)
    ) {
      continue;
    }
    if (firstCommentText && low === firstCommentText) break;
    if (isRelativeTimeToken(line)) {
      if (!postTimeToken) postTimeToken = line;
      continue;
    }
    if (isEngagementLine(line)) {
      const c = parseEngagementCounts(line);
      postCounts.reactions = Math.max(postCounts.reactions, c.reactions);
      postCounts.comments = Math.max(postCounts.comments, c.comments);
      postCounts.reposts = Math.max(postCounts.reposts, c.reposts);
      continue;
    }
    if (isCommentUiNoise(line) || isPostChromeLine(line)) continue;
    if (low === "learn more" || low === "scopri di più" || low === "•" || low === "·" || /^\d+$/.test(low)) continue;
    if (
      postAuthorName &&
      (low === postAuthorName.toLowerCase() ||
        low.startsWith(postAuthorName.toLowerCase() + " •") ||
        low.startsWith(postAuthorName.toLowerCase() + " ·"))
    ) {
      continue;
    }
    // Separate author headline/bio from post body (typically line 0 right under author name,
    // either matching postAuthorHeadline or containing "|" / "@" bio separators).
    if (
      !skippedAuthorHeadline &&
      postLines.length === 0 &&
      line.length <= 280 &&
      ((postAuthorHeadline && low === postAuthorHeadline.toLowerCase()) ||
        (postAuthorHeadline && postAuthorHeadline.length >= 20 && low.startsWith(postAuthorHeadline.slice(0, 20).toLowerCase())) ||
        /[|@]/.test(line))
    ) {
      if (!postAuthorHeadline || line.length > postAuthorHeadline.length) {
        postAuthorHeadline = line;
      }
      skippedAuthorHeadline = true;
      continue;
    }
    postLines.push(line);
  }
  while (postLines.length > 0 && postLines[postLines.length - 1] === "") {
    postLines.pop();
  }
  if (/^(?:verify\s+in\s+\d+|get\s+verified|verifica\s+in\s+\d+)/i.test(postAuthorHeadline)) {
    postAuthorHeadline = "";
  }

  const postText = postLines.slice(0, 200).join("\n").trim();
  const fullPostColText = rawPostLines.join("\n");
  const postImpressions = parseImpressionsCount(fullPostColText);
  const postIsMine =
    !postAuthorIsCompany &&
    (postImpressions > 0 ||
      Boolean(postRoot.querySelector('a[href*="/analytics/post-summary/"]')) ||
      /\b(?:view analytics|visualizza analisi)\b/i.test(fullPostColText));
  if (postText.length >= 10 || comments.length > 0) {
    let publishedAt = postUrn ? decodeSnowflakeTime(postUrn) : "";
    let publishedPrecision: string | undefined = publishedAt ? "exact" : undefined;
    if (!publishedAt && postTimeToken) {
      publishedAt = parseRelativeTime(postTimeToken, nowMs);
      if (publishedAt) publishedPrecision = "approximate";
    }
    const authorHint = postAuthorSlug ? lookupIdentity(postAuthorSlug) : undefined;
    post = {
      post_urn: postUrn || "",
      url: canonicalUrl,
      author_profile_urn: authorHint?.member_urn,
      author_public_id: postAuthorSlug || undefined,
      author_profile_url: postAuthorUrl || undefined,
      author_name: postAuthorName || undefined,
      author_headline: postAuthorHeadline || undefined,
      text: postText.slice(0, 8000) || undefined,
      published_at: publishedAt || undefined,
      published_precision: publishedPrecision,
      reactions_count: postCounts.reactions || undefined,
      comments_count: Math.max(postCounts.comments, comments.length) || undefined,
      reposts_count: postCounts.reposts || undefined,
      impressions_count: postImpressions || undefined,
      is_sponsored: isSponsored || undefined,
      is_mine: postIsMine || undefined,
      analytics_updated_at: postIsMine ? new Date(nowMs).toISOString() : undefined,
      source: "extension",
    };
  }

  const postAuthorAvatar = findAvatarInContainer(postRoot, postAuthorName);
  if (postAuthorSlug && (postAuthorName || postAuthorAvatar)) {
    const pKey = postAuthorSlug;
    if (!profileMap.has(pKey)) {
      const hint = lookupIdentity(postAuthorSlug);
      profileMap.set(pKey, {
        member_urn: hint?.member_urn,
        public_id: postAuthorSlug,
        profile_url: postAuthorUrl || undefined,
        full_name: postAuthorName || hint?.full_name || undefined,
        avatar_url: postAuthorAvatar || undefined,
        detail_level: postAuthorName ? "card" : "ref",
      });
    }
  }

  return {
    post,
    comments,
    profiles: Array.from(profileMap.values()),
  };
}

function parseCompactNumberToken(rawNum: string, suffix = ""): number {
  const cleaned = rawNum.replace(/,/g, "").trim();
  const base = parseFloat(cleaned);
  if (!Number.isFinite(base) || base < 0) return 0;
  const s = suffix.toLowerCase();
  const mult = s === "k" ? 1000 : s === "m" ? 1_000_000 : 1;
  return Math.round(base * mult);
}

function parseImpressionsCount(text: string): number {
  let max = 0;
  // Strictly match number BEFORE keyword ("1,420 impressions", "1.4K impressions", "1.420 impressioni")
  // so left-sidebar labels like "Post impressions\n9,001" are NEVER misread as post impressions.
  const afterRx = /([\d,.]+)\s*(k|m)?\s*(?:impressions?|impressioni|views?|visualizzazioni)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = afterRx.exec(text)) !== null) {
    const n = parseCompactNumberToken(m[1], m[2] || "");
    if (n > max) max = n;
  }
  return max;
}

function extractPostUrnFromAnyHref(href: string): { postUrn: string; postUrl: string } {
  if (!href) return { postUrn: "", postUrl: "" };
  try {
    const u = new URL(href, "https://www.linkedin.com");
    if (!u.hostname.toLowerCase().endsWith("linkedin.com")) return { postUrn: "", postUrl: "" };
    const decoded = decodeURIComponent(`${u.pathname}${u.search}`);
    // Match /analytics/post-summary/urn:li:activity:.../ or /feed/update/urn:li:activity:...
    const urnMatch = decoded.match(/(urn:li:(?:activity|share|ugcPost):\d{15,20})/i);
    if (urnMatch) {
      let urn = urnMatch[1];
      if (urn.toLowerCase().startsWith("urn:li:ugcpost:")) {
        urn = `urn:li:ugcPost:${urn.slice("urn:li:ugcpost:".length)}`;
      } else if (urn.toLowerCase().startsWith("urn:li:activity:")) {
        urn = `urn:li:activity:${urn.slice("urn:li:activity:".length)}`;
      } else if (urn.toLowerCase().startsWith("urn:li:share:")) {
        urn = `urn:li:share:${urn.slice("urn:li:share:".length)}`;
      }
      return {
        postUrn: urn,
        postUrl: `https://www.linkedin.com/feed/update/${urn}/`,
      };
    }
    // Match /posts/<slug>-activity-<id>-xxxx or /posts/<slug>-share-<id>-xxxx or any URL with activity-<id>
    const slugMatch = decoded.match(/(?:^|[-/=])(activity|share|ugcpost)[-: ](\d{15,20})\b/i);
    if (slugMatch) {
      const kind =
        slugMatch[1].toLowerCase() === "ugcpost" ? "ugcPost" : slugMatch[1].toLowerCase();
      const postUrn = `urn:li:${kind}:${slugMatch[2]}`;
      const postUrl = u.pathname.toLowerCase().startsWith("/posts/")
        ? `https://www.linkedin.com${u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`}`
        : `https://www.linkedin.com/feed/update/${postUrn}/`;
      return { postUrn, postUrl };
    }
    if (u.pathname.toLowerCase().startsWith("/posts/")) {
      const cleanPath = u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`;
      return {
        postUrn: "",
        postUrl: `https://www.linkedin.com${cleanPath}`,
      };
    }
    return { postUrn: "", postUrl: "" };
  } catch {
    return { postUrn: "", postUrl: "" };
  }
}

function extractPostUrnFromElementAttrs(el: Element): string {
  for (const attr of ["data-urn", "data-id", "componentkey"]) {
    const val = el.getAttribute(attr) || "";
    if (!val) continue;
    const direct = extractPostURNFromString(val);
    if (direct) return direct;
    if (attr === "componentkey") {
      const b64 = tryBase64PostURN(val);
      if (b64) return b64;
    }
  }
  return "";
}

const POST_CHROME_LINE_RE =
  /^(?:feed post|boost|boost post|promote|promuovi|•\s*you|·\s*you|you|tu|posted\s+[a-zà]+\s+\d{1,2}(?:,?\s+\d{4})?|pubblicato\s+il\s+.+|view analytics|visualizza analisi|visible to anyone on or off linkedin|visibile a chiunque su linkedin o fuori|…|\.{2,3})$/i;

function isPostChromeLine(line: string): boolean {
  const s = line.trim();
  if (!s) return true;
  if (POST_CHROME_LINE_RE.test(s)) return true;
  if (/^\d[\d,.]*[km]?\s*(?:impressions?|impressioni|views?|visualizzazioni)$/i.test(s)) return true;
  return false;
}

function parsePostHeaderDateLine(line: string, nowMs: number): { iso: string; precision: string } {
  const s = cleanWhitespace(line);
  // "Posted December 26" or "Posted Dec 26, 2026"
  const m = /^posted\s+([A-Za-z]+\s+\d{1,2})(?:,?\s+(\d{4}))?$/i.exec(s);
  if (m) {
    const year = m[2] || String(new Date(nowMs).getUTCFullYear());
    const parsed = Date.parse(`${m[1]}, ${year}`);
    if (Number.isFinite(parsed)) {
      return { iso: new Date(parsed).toISOString(), precision: "day" };
    }
  }
  return { iso: "", precision: "" };
}
const CREATOR_UI_SKIP_RE =
  /^(?:feed post|view analytics|visualizza analisi|boost|boost post|promote|promuovi|edit|modifica|delete|elimina|impressions?|impressioni|reactions?|reazioni|comments?|commenti|reposts?|diffusioni|post|posts|published|pubblicato|all|tutti|status|actions?|azioni|show more.*|load more.*|mostra altri.*|•\s*you|·\s*you|…|\.{2,3})$/i;

/**
 * Passively extracts the owner's posts, content snippets, publication dates,
 * and creator analytics (impressions, reactions, comments, reposts) from
 * `/creator/grow/manage-content/posts/` (and `/analytics/creator/content/`).
 */
export function extractCreatorPostsFromDOM(
  doc: Document,
  pageUrl: string,
  nowMs = Date.now(),
): StructuredPost[] {
  const lowerUrl = pageUrl.toLowerCase();
  if (
    !lowerUrl.includes("/creator/grow/manage-content/posts") &&
    !lowerUrl.includes("/analytics/creator/content") &&
    !lowerUrl.includes("/analytics/creator/top-posts")
  ) {
    return [];
  }

  const main = doc.querySelector("main") || doc.body;
  if (!main) return [];

  const linkSelector =
    'a[href*="/analytics/"], a[href*="/feed/update/"], a[href*="/posts/"], a[href*="urn:li:"], a[href*="urn%3Ali%3A"]';
  const candidates = new Set<Element>();
  for (const el of Array.from(
    main.querySelectorAll(
      'tr, article, li, [role="row"], [role="listitem"], [data-urn*="urn:li:"], [data-id*="urn:li:"], [componentkey]',
    ),
  )) {
    const selfUrn = extractPostUrnFromElementAttrs(el);
    const hasPostLink = Boolean(el.querySelector(linkSelector));
    const hasChildUrn = Boolean(
      el.querySelector('[data-urn*="urn:li:activity:"], [data-urn*="urn:li:ugcPost:"], [data-urn*="urn:li:share:"]'),
    );
    if (selfUrn || hasPostLink || hasChildUrn) {
      const txtLen = getElementText(el).trim().length;
      if (txtLen >= 10 && txtLen <= 8000) {
        candidates.add(el);
      }
    }
  }

  // Fallback: walk up from any post/analytics links inside <main>.
  if (candidates.size === 0) {
    const links = Array.from(main.querySelectorAll(linkSelector));
    for (const a of links) {
      let cur: Element | null = a.parentElement;
      let chosen: Element | null = null;
      for (let d = 0; d < 7 && cur && cur !== main; d++) {
        const txt = cleanWhitespace(getElementText(cur));
        if (txt.length >= 20 && txt.length <= 4000) {
          chosen = cur;
          if (/impressions?|impressioni|reactions?|comments?/i.test(txt)) break;
        }
        cur = cur.parentElement;
      }
      if (chosen) candidates.add(chosen);
    }
  }

  // Keep innermost non-overlapping row/card containers, then expand each row
  // upward (up to 5 ancestors) while it still belongs to a single post URN so
  // sibling footer metrics ("3,576 impressions" / "View analytics") are always included!
  const innerRows = Array.from(candidates).filter((el) => {
    for (const other of candidates) {
      if (other !== el && el.contains(other)) return false;
    }
    return true;
  });

  const collectDistinctPostKeys = (el: Element): Set<string> => {
    const keys = new Set<string>();
    const self = extractPostUrnFromElementAttrs(el);
    if (self) keys.add(self);
    for (const child of Array.from(el.querySelectorAll("[componentkey], [data-urn], [data-id]")).slice(0, 40)) {
      const u = extractPostUrnFromElementAttrs(child);
      if (u) keys.add(u);
    }
    for (const a of Array.from(el.querySelectorAll("a[href]")).slice(0, 20)) {
      const parsed = extractPostUrnFromAnyHref(a.getAttribute("href") || "");
      const k = parsed.postUrn || parsed.postUrl;
      if (k) keys.add(k);
    }
    return keys;
  };

  const expandedRows = new Set<Element>();
  for (const inner of innerRows) {
    let best: Element = inner;
    let cur: Element | null = inner;
    for (let d = 0; d < 6 && cur && cur !== main; d++) {
      const txt = getElementText(cur);
      if (txt.length > 5000) break;
      const keys = collectDistinctPostKeys(cur);
      if (keys.size > 1) break;
      best = cur;
      if (/impressions?|impressioni|view analytics|visualizza analisi/i.test(txt)) {
        break;
      }
      cur = cur.parentElement;
    }
    expandedRows.add(best);
  }
  const rows = Array.from(expandedRows);

  const nowIso = new Date(nowMs).toISOString();
  const byKey = new Map<string, StructuredPost>();

  for (const row of rows) {
    let postUrn = extractPostUrnFromElementAttrs(row);
    let postUrl = postUrn ? `https://www.linkedin.com/feed/update/${postUrn}/` : "";

    if (!postUrn) {
      for (const child of Array.from(row.querySelectorAll("[componentkey], [data-urn], [data-id]")).slice(0, 25)) {
        const found = extractPostUrnFromElementAttrs(child);
        if (found) {
          postUrn = found;
          postUrl = `https://www.linkedin.com/feed/update/${postUrn}/`;
          break;
        }
      }
    }

    for (const a of Array.from(row.querySelectorAll("a[href]"))) {
      const parsed = extractPostUrnFromAnyHref(a.getAttribute("href") || "");
      if (parsed.postUrn && !postUrn) postUrn = parsed.postUrn;
      if (parsed.postUrl && (!postUrl || parsed.postUrl.includes("/posts/"))) {
        postUrl = parsed.postUrl;
      }
    }
    if (!postUrn && !postUrl) continue;

    const lines = getCleanLines(row, 40);
    const fullRowText = lines.join("\n");
    let impressions = parseImpressionsCount(fullRowText);
    const counts = parseEngagementCounts(fullRowText);

    let publishedAt = postUrn ? decodeSnowflakeTime(postUrn) : "";
    let publishedPrecision: string | undefined = publishedAt ? "exact" : undefined;

    const textParts: string[] = [];
    const bareNumbers: number[] = [];

    for (const line of lines) {
      const trimmed = line.trim();
      const low = trimmed.toLowerCase();
      if (!trimmed || CREATOR_UI_SKIP_RE.test(trimmed) || isPostChromeLine(trimmed)) {
        const postedDate = parsePostHeaderDateLine(trimmed, nowMs);
        if (postedDate.iso && !publishedAt) {
          publishedAt = postedDate.iso;
          publishedPrecision = postedDate.precision;
        }
        continue;
      }
      if (isSkippableLine(trimmed)) continue;

      if (isRelativeTimeToken(trimmed)) {
        if (!publishedAt) {
          const rel = parseRelativeTime(trimmed, nowMs);
          if (rel) {
            publishedAt = rel;
            publishedPrecision = "approximate";
          }
        }
        continue;
      }
      // Absolute date strings like "Dec 20, 2026" or "20 dic 2026" or "12/20/2026"
      if (
        /^(?:[A-Z][a-z]{2,8}\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[a-zà]{3,9}\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4})$/i.test(
          trimmed,
        )
      ) {
        if (!publishedAt) {
          const parsedDate = parseConnectedOnText(`connected on ${trimmed}`);
          if (parsedDate.iso) {
            publishedAt = parsedDate.iso;
            publishedPrecision = "day";
          }
        }
        continue;
      }
      if (isEngagementLine(trimmed) || /impressions?|impressioni/i.test(low)) {
        continue;
      }
      // Standalone numeric cells in table layout (often [impressions, reactions, comments, reposts])
      const numMatch = /^([\d,.]+)\s*(k|m)?$/i.exec(trimmed);
      if (numMatch) {
        bareNumbers.push(parseCompactNumberToken(numMatch[1], numMatch[2] || ""));
        continue;
      }
      // Percentage cell like "4.2%"
      if (/^\d+(?:[.,]\d+)?%$/.test(trimmed)) continue;

      textParts.push(trimmed);
    }

    // If table cells had bare numbers without inline labels, map standard creator table order:
    // impressions (first / largest), reactions, comments, reposts.
    if (impressions === 0 && bareNumbers.length >= 1) {
      impressions = bareNumbers[0];
    }
    let reactions = counts.reactions;
    let comments = counts.comments;
    let reposts = counts.reposts;
    if (reactions === 0 && comments === 0 && reposts === 0 && bareNumbers.length >= 3) {
      reactions = bareNumbers[1] || 0;
      comments = bareNumbers[2] || 0;
      reposts = bareNumbers[3] || 0;
    }

    const postText = textParts.slice(0, 6).join("\n").trim();
    const key = postUrn || postUrl;
    const prev = byKey.get(key);
    const next: StructuredPost = {
      post_urn: postUrn || prev?.post_urn || "",
      url: postUrl || prev?.url,
      text: postText.length > (prev?.text?.length || 0) ? postText.slice(0, 4000) : prev?.text,
      published_at: publishedAt || prev?.published_at || undefined,
      published_precision: publishedPrecision || prev?.published_precision,
      impressions_count: Math.max(impressions, prev?.impressions_count || 0) || undefined,
      reactions_count: Math.max(reactions, prev?.reactions_count || 0) || undefined,
      comments_count: Math.max(comments, prev?.comments_count || 0) || undefined,
      reposts_count: Math.max(reposts, prev?.reposts_count || 0) || undefined,
      is_mine: true,
      analytics_updated_at: nowIso,
      source: "creator_analytics",
    };
    byKey.set(key, next);
  }

  return Array.from(byKey.values());
}

function classifyCatchupCategory(
  pageUrl: string,
  headline: string,
  suggestedMessage: string,
): StructuredCatchupEvent["category"] {
  const lowUrl = pageUrl.toLowerCase();
  const low = `${headline} ${suggestedMessage}`.toLowerCase();
  if (low.includes("birthday") || low.includes("compleanno")) return "birthday";
  if (
    low.includes("anniversary") ||
    low.includes("anniversario") ||
    (/\bcompleted\s+\d+\s+years?\b/i.test(low) && low.includes(" at "))
  ) {
    return "work_anniversary";
  }
  if (
    low.includes("new position") ||
    low.includes("new role") ||
    low.includes("started a new") ||
    low.includes("promoted") ||
    low.includes("nuova posizione")
  ) {
    return "job_change";
  }
  if (
    low.includes("graduated") ||
    low.includes("degree") ||
    low.includes("education") ||
    low.includes("university") ||
    low.includes("laureat")
  ) {
    return "education";
  }
  if (lowUrl.includes("/catch-up/birthdays")) return "birthday";
  if (lowUrl.includes("/catch-up/work_anniversaries")) return "work_anniversary";
  if (lowUrl.includes("/catch-up/job_changes")) return "job_change";
  if (lowUrl.includes("/catch-up/education")) return "education";
  return "other";
}

function parseCatchupEventDate(headline: string, nowMs: number): string {
  const m = /\bon\s+([A-Za-z]{3,9})\s+(\d{1,2})(?:,?\s+(\d{4}))?/i.exec(headline);
  if (!m) return "";
  const months: Record<string, number> = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
    may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
    sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  };
  const mo = months[m[1].toLowerCase()];
  const day = Number.parseInt(m[2], 10);
  const year = m[3] ? Number.parseInt(m[3], 10) : new Date(nowMs).getUTCFullYear();
  if (!mo || !Number.isFinite(day) || day < 1 || day > 31) return "";
  return `${year}-${String(mo).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Passively extracts milestone cards (job changes, birthdays, work anniversaries,
 * education) and LinkedIn's stock suggested message prompts from `/mynetwork/catch-up/...`.
 */
export function extractCatchupEventsFromDOM(
  doc: Document,
  pageUrl: string,
  lookupIdentity: IdentityLookup = lookupProfileIdentity,
  nowMs = Date.now(),
): { catchupEvents: StructuredCatchupEvent[]; profiles: StructuredProfile[] } {
  const catchupEvents: StructuredCatchupEvent[] = [];
  const profiles: StructuredProfile[] = [];
  if (!pageUrl.toLowerCase().includes("/mynetwork/catch-up")) {
    return { catchupEvents, profiles };
  }

  const main = doc.querySelector("main") || doc.body;
  if (!main) return { catchupEvents, profiles };

  const anchors = Array.from(main.querySelectorAll('a[href*="/in/"]'));
  const seenKeys = new Set<string>();

  for (const a of anchors) {
    const { slug, url } = extractSlugFromHref(a.getAttribute("href") || "");
    if (!slug) continue;

    const card = findSingleProfileCard(a, slug, main);
    const lines = getCleanLines(card, 16);
    if (lines.length < 2) continue;

    // Extract person display name from profile anchors inside the card.
    let fullName = "";
    for (const ca of Array.from(card.querySelectorAll('a[href*="/in/"]'))) {
      if (extractSlugFromHref(ca.getAttribute("href") || "").slug !== slug) continue;
      const cand = extractFirstLineName(ca);
      if (cand && cand.length >= 2 && cand.length <= 80 && !isSkippableLine(cand)) {
        fullName = cand;
        break;
      }
    }
    if (!fullName) {
      fullName = lines[0];
    }
    if (!fullName || fullName.length < 2 || fullName.length > 90) continue;

    // Extract stock LinkedIn suggested CTA message (e.g. "Happy belated birthday!", "Congrats on your 9 year anniversary...").
    let suggestedMessage = "";
    let targetUrl = "";
    for (const btn of Array.from(card.querySelectorAll("button, [role='button'], a"))) {
      const label = cleanWhitespace(getElementText(btn));
      if (!label || label.length < 4 || label.length > 140) continue;
      const low = label.toLowerCase();
      if (
        low === fullName.toLowerCase() ||
        low === "like" ||
        low === "comment" ||
        low === "more" ||
        low === "follow" ||
        low === "dismiss" ||
        /^\d+$/.test(low)
      ) {
        continue;
      }
      if (
        /^(?:happy\b|congrats?\b|say\s+congrats?|wish\b|celebrate\b|send\s+a\s+message|message\b|auguri\b|congratulazioni\b|buon\s+compleanno\b)/i.test(
          low,
        )
      ) {
        suggestedMessage = label;
        const href = (btn.getAttribute("href") || "").trim();
        if (href && !href.includes("/in/")) {
          targetUrl = href.startsWith("/") ? `https://www.linkedin.com${href}` : href;
        }
        break;
      }
    }

    // Extract milestone headline line (e.g. "Completed 11 years at Talon.One", "Celebrate Valentine's recent birthday on Dec 26").
    let headline = "";
    const numericTokens: number[] = [];
    for (const line of lines) {
      const low = line.toLowerCase();
      if (
        low === fullName.toLowerCase() ||
        (suggestedMessage && low === suggestedMessage.toLowerCase()) ||
        isSkippableLine(line)
      ) {
        continue;
      }
      if (/^\d{1,5}$/.test(line)) {
        numericTokens.push(Number.parseInt(line, 10));
        continue;
      }
      if (!headline && line.length >= 6 && line.length <= 240) {
        headline = line;
      }
    }
    if (!headline) continue;

    // Extract company name if mentioned ("Completed 9 years at kloeckner.i GmbH", "Started a new position at X").
    let companyName = "";
    for (const ca of Array.from(card.querySelectorAll('a[href*="/company/"], a[href*="/school/"]'))) {
      const cand = extractFirstLineName(ca);
      if (cand && cand.length >= 2 && cand.length <= 90 && !isSkippableLine(cand)) {
        companyName = cand;
        break;
      }
    }
    if (!companyName) {
      const atMatch = /\b(?:at|presso)\s+([^•·\n]{2,80})$/i.exec(headline);
      if (atMatch && atMatch[1]) {
        const cand = atMatch[1].replace(/[.,!]+$/, "").trim();
        if (cand && !/\b(?:on\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i.test(cand)) {
          companyName = cand;
        }
      }
    }

    const category = classifyCatchupCategory(pageUrl, headline, suggestedMessage);
    const eventDate = parseCatchupEventDate(headline, nowMs);
    const dedupKey = `${slug.toLowerCase()}|${category}|${headline.toLowerCase()}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const hint = lookupIdentity(slug);
    const split = splitName(fullName);
    const avatarUrl = findAvatarInContainer(card, fullName);
    const reactionsCount = numericTokens.length >= 1 ? numericTokens[0] : 0;
    const commentsCount = numericTokens.length >= 2 ? numericTokens[1] : 0;

    catchupEvents.push({
      person_profile_urn: hint?.member_urn || undefined,
      person_public_id: slug,
      person_profile_url: url,
      person_name: fullName,
      person_avatar_url: avatarUrl || undefined,
      category,
      headline,
      company_name: companyName || undefined,
      suggested_message: suggestedMessage || undefined,
      event_date: eventDate || undefined,
      reactions_count: reactionsCount || undefined,
      comments_count: commentsCount || undefined,
      target_url: targetUrl || undefined,
    });

    profiles.push({
      member_urn: hint?.member_urn || undefined,
      public_id: slug,
      profile_url: url,
      full_name: fullName,
      first_name: hint?.first_name || split.first,
      last_name: hint?.last_name || split.last,
      current_company: companyName || undefined,
      connection_degree: "1st",
      avatar_url: avatarUrl || undefined,
      detail_level: "ref",
    });
  }

  return { catchupEvents, profiles };
}

/**
 * Runs the appropriate strictly passive DOM extractors for the current LinkedIn URL.
 */
export function extractStructuredBatchFromDOM(
  doc: Document,
  pageUrl: string,
  lookupIdentity: IdentityLookup = lookupProfileIdentity,
): StructuredBatch {
  const batch: StructuredBatch = {
    organizations: [],
    profiles: [],
    connections: [],
    posts: [],
    comments: [],
    notifications: [],
    catchup_events: [],
    conversations: [],
    messages: [],
  };

  const fullProfile = extractProfileFromDOM(doc, pageUrl, lookupIdentity);
  const detailsExpProfile = fullProfile ? null : extractProfileDetailsExperienceFromDOM(doc, pageUrl, lookupIdentity);
  const activeProfile = fullProfile || detailsExpProfile;
  if (activeProfile) {
    batch.profiles.push(activeProfile);
    // Also emit organizations discovered in the profile's Experience section so
    // Companies are automatically populated & reconciled with their logos.
    if (activeProfile.experiences && activeProfile.experiences.length > 0) {
      const seenOrgs = new Set<string>();
      for (const exp of activeProfile.experiences) {
        const key = (exp.company_slug || exp.company_name || "").trim().toLowerCase();
        if (!key || seenOrgs.has(key)) continue;
        seenOrgs.add(key);
        batch.organizations.push({
          slug: exp.company_slug || undefined,
          name: exp.company_name || undefined,
          org_url: exp.company_url || undefined,
          logo_url: exp.company_logo_url || undefined,
        });
      }
    }
  }

  const fullOrg = extractOrganizationFromDOM(doc, pageUrl);
  if (fullOrg) {
    batch.organizations.push(fullOrg);
  }

  const companySearchOrgs = extractCompanySearchResultsFromDOM(doc, pageUrl);
  if (companySearchOrgs.length > 0) {
    batch.organizations.push(...companySearchOrgs);
  }

  const creatorPosts = extractCreatorPostsFromDOM(doc, pageUrl);
  if (creatorPosts.length > 0) {
    batch.posts.push(...creatorPosts);
  }

  const singlePostRes = extractPostCommentsFromDOM(doc, pageUrl, lookupIdentity);
  if (singlePostRes.post) {
    batch.posts.push(singlePostRes.post);
  }
  if (singlePostRes.comments.length > 0) {
    batch.comments!.push(...singlePostRes.comments);
  }
  if (singlePostRes.profiles.length > 0) {
    batch.profiles.push(...singlePostRes.profiles);
  }

  const connRes = extractConnectionsFromDOM(doc, pageUrl, lookupIdentity);
  if (connRes.connections.length > 0) {
    batch.connections.push(...connRes.connections);
    batch.profiles.push(...connRes.profiles);
  }

  const followRes = extractFollowsFromDOM(doc, pageUrl, lookupIdentity);
  if (followRes.follows.length > 0) {
    if (!batch.follows) batch.follows = [];
    batch.follows.push(...followRes.follows);
    batch.profiles.push(...followRes.profiles);
  }

  const peopleCards = extractPeopleCardsFromDOM(doc, pageUrl, lookupIdentity);
  if (peopleCards.length > 0) {
    batch.profiles.push(...peopleCards);
  }

  const feedRes = extractFeedPostsFromDOM(doc, pageUrl, lookupIdentity);
  if (feedRes.posts.length > 0) {
    batch.posts.push(...feedRes.posts);
    batch.profiles.push(...feedRes.profiles);
  }

  const notifs = extractNotificationsFromDOM(doc, pageUrl, lookupIdentity);
  if (notifs.length > 0) {
    batch.notifications.push(...notifs);
  }

  const msgRes = extractMessagesFromDOM(doc, pageUrl);
  if (msgRes.conversations.length > 0) {
    batch.conversations!.push(...msgRes.conversations);
  }
  if (msgRes.messages.length > 0) {
    batch.messages!.push(...msgRes.messages);
  }

  const catchupRes = extractCatchupEventsFromDOM(doc, pageUrl, lookupIdentity);
  if (catchupRes.catchupEvents.length > 0) {
    batch.catchup_events!.push(...catchupRes.catchupEvents);
    batch.profiles.push(...catchupRes.profiles);
  }

  // Passively capture visible profile avatars from any /in/<slug>/ card on
  // Messaging, Notifications, or Feed pages that didn't already emit one.
  const mainScope = doc.querySelector("main") || doc.body;
  if (mainScope) {
    const seenAvatarSlugs = new Set(
      batch.profiles.filter((p) => p.public_id && p.avatar_url).map((p) => p.public_id!.toLowerCase()),
    );
    const links = Array.from(mainScope.querySelectorAll('a[href*="/in/"]')).slice(0, 120);
    for (const a of links) {
      const { slug, url } = extractSlugFromHref(a.getAttribute("href") || "");
      if (!slug || seenAvatarSlugs.has(slug.toLowerCase())) continue;
      const container = a.closest("li, article, [role='listitem']") || a.parentElement || a;
      const avatarUrl = findAvatarInContainer(container, "");
      if (!avatarUrl) continue;
      seenAvatarSlugs.add(slug.toLowerCase());
      const hint = lookupIdentity(slug);
      batch.profiles.push({
        member_urn: hint?.member_urn || undefined,
        public_id: slug,
        profile_url: url,
        full_name: hint?.full_name || undefined,
        avatar_url: avatarUrl,
        detail_level: "ref",
      });
    }

    // Passively capture visible company/school logos from any /company/<slug>/
    // or /school/<slug>/ link on Feed, Profiles, Posts, Search, or Notifications.
    const seenOrgLogoSlugs = new Set(
      batch.organizations.filter((o) => o.slug && o.logo_url).map((o) => o.slug!.toLowerCase()),
    );
    const orgLinks = Array.from(mainScope.querySelectorAll('a[href*="/company/"], a[href*="/school/"]')).slice(0, 120);
    for (const a of orgLinks) {
      const { slug, url } = extractCompanySlugFromHref(a.getAttribute("href") || "");
      if (!slug || seenOrgLogoSlugs.has(slug)) continue;
      const container = a.closest("li, article, [role='listitem']") || a.parentElement || a;
      // Avoid attributing a logo from a multi-company wrapper to the wrong company.
      let logoUrl = findCompanyLogoInContainer(a);
      if (!logoUrl && container !== a) {
        const distinctSlugs = new Set<string>();
        for (const ca of Array.from(container.querySelectorAll('a[href*="/company/"], a[href*="/school/"]'))) {
          const s = extractCompanySlugFromHref(ca.getAttribute("href") || "").slug;
          if (s) distinctSlugs.add(s);
        }
        if (distinctSlugs.size <= 1) {
          logoUrl = findCompanyLogoInContainer(container);
        }
      }
      if (!logoUrl) continue;
      seenOrgLogoSlugs.add(slug);
      let orgName = extractFirstLineName(a);
      if (!orgName || orgName.length < 2 || orgName.length > 90 || isSkippableLine(orgName)) {
        const img = container.querySelector("img");
        orgName = img ? cleanCompanyLogoAlt(img.getAttribute("alt") || "") : "";
      }
      batch.organizations.push({
        slug,
        name: orgName || undefined,
        org_url: url,
        logo_url: logoUrl,
      });
    }
  }

  return batch;
}
