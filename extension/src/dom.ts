// Strictly passive, read-only DOM extractor for LinkedIn Flagship Web pages.
// NEVER mutates the DOM, NEVER triggers scrolling/clicks, and NEVER initiates
// extra network requests. Complements the React Flight stream parser by reading
// the already-rendered text on /in/<slug>/, /mynetwork/invite-connect/connections/,
// and people cards, merging with the Flight slug -> member_urn identity cache.

import {
  decodeSnowflakeTime,
  lookupProfileIdentity,
  parseRoleFromHeadline,
  type ProfileIdentityHint,
  type StructuredBatch,
  type StructuredConnection,
  type StructuredConversation,
  type StructuredMessage,
  type StructuredNotification,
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

export function extractSlugFromHref(href: string): { slug: string; url: string } {
  if (!href) return { slug: "", url: "" };
  try {
    const u = new URL(href, "https://www.linkedin.com");
    if (!u.hostname.endsWith("linkedin.com")) return { slug: "", url: "" };
    const m = /^\/in\/([^/?#]+)/i.exec(u.pathname);
    if (!m || !m[1]) return { slug: "", url: "" };
    const slug = decodeURIComponent(m[1]).trim().toLowerCase();
    if (!slug || slug.startsWith(":") || slug === "me") return { slug: "", url: "" };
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
  // Prefer innerText in real browsers (respects visual line breaks & hidden elements),
  // fall back to textContent in lightweight DOM environments/tests.
  const htmlEl = el as HTMLElement;
  if (typeof htmlEl.innerText === "string" && htmlEl.innerText.trim().length > 0) {
    return htmlEl.innerText;
  }
  return el.textContent || "";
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
  return src.includes("media.licdn.com/dms/image/") && src.includes("profile-displayphoto");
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

function findSectionByHeading(main: Element, headings: string[]): Element | null {
  const want = new Set(headings.map((h) => h.toLowerCase()));
  const sections = Array.from(main.querySelectorAll("section"));
  for (const sec of sections) {
    const headingEls = Array.from(sec.querySelectorAll("h2, h3, span, p")).slice(0, 8);
    for (const h of headingEls) {
      const txt = cleanWhitespace(getElementText(h)).toLowerCase();
      if (want.has(txt)) {
        return sec;
      }
    }
  }
  return null;
}

function extractAboutText(main: Element): string {
  const sec = findSectionByHeading(main, ["About", "Informazioni"]);
  if (!sec) return "";
  const lines = getCleanLines(sec, 40).filter((l) => {
    const low = l.toLowerCase();
    return low !== "about" && low !== "informazioni" && !isSkippableLine(l);
  });
  const text = lines.join("\n").replace(/\s*(?:…|\.\.\.)?\s*(?:see more|vedi altro|altro)\s*$/i, "").trim();
  return text.length >= 10 ? text.slice(0, 4000) : "";
}

function extractCurrentExperience(main: Element): { title?: string; company?: string } {
  const sec = findSectionByHeading(main, ["Experience", "Esperienza"]);
  if (!sec) return {};
  const lines = getCleanLines(sec, 30).filter((l) => {
    const low = l.toLowerCase();
    if (low === "experience" || low === "esperienza") return false;
    if (isSkippableLine(l)) return false;
    // Skip duration / date ranges like "Jan 2024 - Present · 2 yrs" or "2023 - Present"
    if (/\b(?:present|presente|yrs?|mos?|anni|mesi)\b/i.test(low) && /\d/.test(low)) return false;
    if (/^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|gen|mag|giu|lug|ago|set|ott|dic)\s+\d{4}/i.test(low)) {
      return false;
    }
    return l.length >= 2 && l.length <= 120;
  });

  if (lines.length === 0) return {};
  const title = lines[0];
  let company = "";
  if (lines.length >= 2) {
    // LinkedIn Experience company line often looks like "PocketContext · Full-time" or "Acme Corp · Self-employed"
    const rawCompany = lines[1].split(/\s*[·•]\s*/)[0]?.trim() || "";
    if (rawCompany && rawCompany !== title && !looksLikeLocation(rawCompany)) {
      company = rawCompany;
    }
  }
  return {
    title: title || undefined,
    company: company || undefined,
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
  const currentTitle = exp.title || headlineRole.title;
  const currentCompany = exp.company || headlineRole.company;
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
export function parseRelativeTime(raw: string, nowMs = Date.now()): string {
  const s = cleanWhitespace(raw).toLowerCase().replace(/^•\s*/, "").replace(/\s*ago$/, "");
  const m = /^(\d{1,3})\s*(s|m|min|h|hr|d|g|w|sett|mo|mese|mesi|y|yr|a)$/.exec(s);
  if (!m) return "";
  const n = Number.parseInt(m[1], 10);
  if (!Number.isFinite(n) || n < 0) return "";
  const unit = m[2];
  let ms = 0;
  if (unit === "s") ms = n * 1000;
  else if (unit === "m" || unit === "min") ms = n * 60_000;
  else if (unit === "h" || unit === "hr") ms = n * 3_600_000;
  else if (unit === "d" || unit === "g") ms = n * 86_400_000;
  else if (unit === "w" || unit === "sett") ms = n * 7 * 86_400_000;
  else if (unit === "mo" || unit === "mese" || unit === "mesi") ms = n * 30 * 86_400_000;
  else if (unit === "y" || unit === "yr" || unit === "a") ms = n * 365 * 86_400_000;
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
  return { reactions, comments, reposts };
}

function isRelativeTimeToken(s: string): boolean {
  return /^(?:•\s*)?\d{1,3}\s*(?:s|m|min|h|hr|d|g|w|sett|mo|mese|mesi|y|yr|a)(?:\s+ago)?$/i.test(cleanWhitespace(s));
}

function isEngagementLine(s: string): boolean {
  const low = cleanWhitespace(s).toLowerCase();
  return /^[\d,.]+[km]?\s*(?:reactions?|likes?|comments?|reposts?|reazioni|commenti)(?:\s*[·•]\s*[\d,.]+[km]?\s*(?:reactions?|likes?|comments?|reposts?|reazioni|commenti))*$/i.test(
    low,
  );
}

/**
 * Passively extracts rich LinkedIn-style notification cards from `/notifications/`.
 * Captures headline, quoted comment/post preview boxes, engagement counts,
 * relative timestamp, target URL, actor, and unread status.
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

    // Detect unread state conservatively from aria-label / unread dot / class hints.
    const cardAria = (card.getAttribute("aria-label") || "").toLowerCase();
    const cardClass = (card.getAttribute("class") || "").toLowerCase();
    const hasUnreadEl =
      cardAria.includes("unread") ||
      cardAria.includes("non letta") ||
      cardClass.includes("unread") ||
      Boolean(card.querySelector('[aria-label*="unread" i], [aria-label*="non lett" i], [class*="unread" i]'));
    const isRead = !hasUnreadEl;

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
      is_read: isRead,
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

    let timeToken = "";
    let authorHeadline = "";
    const bodyLines: string[] = [];
    const authorNameLower = authorName.toLowerCase();

    for (const line of lines) {
      const low = line.toLowerCase();
      if (isSkippableLine(line) || isEngagementLine(line)) continue;
      if (low === "like" || low === "comment" || low === "repost" || low === "send" || low === "promoted" || low === "sponsored") {
        continue;
      }
      if (low.startsWith("feed post") || low === "visible to anyone on or off linkedin") continue;
      if (isRelativeTimeToken(line)) {
        if (!timeToken) timeToken = line;
        continue;
      }
      if (authorNameLower && (low === authorNameLower || low.startsWith(authorNameLower + " •") || low.startsWith(authorNameLower + " ·"))) {
        continue;
      }
      if (!authorHeadline && bodyLines.length === 0 && line.length <= 160 && !timeToken) {
        authorHeadline = line;
        continue;
      }
      const cleaned = line.replace(/\s*(?:…|\.\.\.)?\s*(?:more|see more|vedi altro|altro)\s*$/i, "").trim();
      if (cleaned.length >= 4) {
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
      is_sponsored: isSponsored,
      source: "extension",
    });

    if (authorSlug && authorName) {
      const role = parseRoleFromHeadline(authorHeadline);
      profiles.push({
        member_urn: authorHint?.member_urn || undefined,
        public_id: authorSlug,
        profile_url: authorProfileUrl,
        full_name: authorName,
        headline: authorHeadline || undefined,
        current_company: role.company,
        current_title: role.title,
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

  const headerNameEl = doc.querySelector(".msg-entity-lockup__entity-title, .msg-thread__link-to-profile, h2.msg-overlay-bubble-header__title");
  const activeTitle = headerNameEl ? cleanWhitespace(getElementText(headerNameEl)) : "";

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
    notifications: [],
    conversations: [],
    messages: [],
  };

  const fullProfile = extractProfileFromDOM(doc, pageUrl, lookupIdentity);
  if (fullProfile) {
    batch.profiles.push(fullProfile);
  }

  const connRes = extractConnectionsFromDOM(doc, pageUrl, lookupIdentity);
  if (connRes.connections.length > 0) {
    batch.connections.push(...connRes.connections);
    batch.profiles.push(...connRes.profiles);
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

  return batch;
}
