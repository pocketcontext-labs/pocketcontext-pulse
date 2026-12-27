// Passive React Server Components (Flight) parser for LinkedIn Flagship Web
// (/flagship-web/* fetch streams and window.__como_rehydration__ SSR scripts).
// Converts multi-megabyte SDUI React trees into compact, structured
// IngestBatchRequest entities ready for POST /api/ingest/batch.

export interface StructuredOrganization {
  org_urn?: string;
  slug?: string;
  name?: string;
  org_url?: string;
}

export interface StructuredProfile {
  member_urn?: string;
  public_id?: string;
  profile_url?: string;
  full_name?: string;
  first_name?: string;
  last_name?: string;
  headline?: string;
  location?: string;
  current_company?: string;
  current_title?: string;
  about?: string;
  industry?: string;
  follower_count?: number;
  connection_degree?: string;
  avatar_url?: string;
  detail_level?: "ref" | "card" | "full";
}

export interface StructuredConnection {
  profile_urn?: string;
  profile_public_id?: string;
  profile_url?: string;
  profile_name?: string;
  headline?: string;
  current_company?: string;
  current_title?: string;
  connected_at?: string;
  connected_precision?: string;
  status?: string;
  source?: string;
}

export interface ProfileIdentityHint {
  member_urn?: string;
  first_name?: string;
  last_name?: string;
  full_name?: string;
}

const profileIdentityCache = new Map<string, ProfileIdentityHint>();
const MAX_IDENTITY_CACHE = 2000;

export function rememberProfileIdentity(slug: string, hint: ProfileIdentityHint): void {
  const key = slug.trim().toLowerCase();
  if (!key) return;
  const prev = profileIdentityCache.get(key) || {};
  const next: ProfileIdentityHint = {
    member_urn: hint.member_urn || prev.member_urn,
    first_name: hint.first_name || prev.first_name,
    last_name: hint.last_name || prev.last_name,
    full_name: hint.full_name || prev.full_name,
  };
  profileIdentityCache.set(key, next);
  if (profileIdentityCache.size > MAX_IDENTITY_CACHE) {
    const oldest = profileIdentityCache.keys().next().value;
    if (oldest) profileIdentityCache.delete(oldest);
  }
}

export function lookupProfileIdentity(slug: string): ProfileIdentityHint | undefined {
  return profileIdentityCache.get(slug.trim().toLowerCase());
}

/**
 * Conservatively extracts current_title and current_company from common LinkedIn
 * headline formats such as "Founder at PocketContext | ..." or "CTO @ Acme".
 */
export function parseRoleFromHeadline(headline?: string): { title?: string; company?: string } {
  if (!headline) return {};
  // Take first clause before pipe / bullet / middot / em-dash separators.
  const firstClause = headline.split(/\s*(?:\||•|·|—)\s*/)[0]?.trim() || "";
  if (!firstClause || firstClause.length > 120) return {};
  const m = /^(.{2,60}?)\s+(?:at|@|presso)\s+(.{2,60})$/i.exec(firstClause);
  if (!m) return {};
  const title = m[1].trim().replace(/[,;:-]+$/, "").trim();
  const company = m[2].trim().replace(/[,;:-]+$/, "").trim();
  if (!title || !company) return {};
  // Avoid matching sentences like "Looking at ..." or "Working at home"
  if (/^(looking|working|speaking|building|helping|passionate)\b/i.test(title)) return {};
  return { title, company };
}

export interface StructuredPost {
  post_urn: string;
  url?: string;
  author_profile_urn?: string;
  author_public_id?: string;
  author_profile_url?: string;
  author_org_urn?: string;
  author_name?: string;
  author_headline?: string;
  text?: string;
  published_at?: string;
  published_precision?: string;
  reactions_count?: number;
  comments_count?: number;
  reposts_count?: number;
  is_sponsored?: boolean;
  source?: string;
}

export interface StructuredNotification {
  notification_urn?: string;
  kind?: string;
  actor_profile_urn?: string;
  actor_public_id?: string;
  actor_profile_url?: string;
  actor_name?: string;
  text: string;
  target_url?: string;
  occurred_at?: string;
  occurred_precision?: string;
  is_read?: boolean;
}

export interface StructuredConversation {
  conversation_urn: string;
  title?: string;
  participant_names?: string;
  last_message_at?: string;
  last_message_preview?: string;
}

export interface StructuredMessage {
  event_urn?: string;
  conversation_urn: string;
  conversation_title?: string;
  sender_profile_urn?: string;
  sender_public_id?: string;
  sender_profile_url?: string;
  sender_name?: string;
  body: string;
  sent_at?: string;
  sent_precision?: string;
  is_from_me?: boolean;
  source?: string;
}

export interface StructuredBatch {
  organizations: StructuredOrganization[];
  profiles: StructuredProfile[];
  connections: StructuredConnection[];
  posts: StructuredPost[];
  notifications: StructuredNotification[];
  conversations?: StructuredConversation[];
  messages?: StructuredMessage[];
}

export function countStructuredEntities(b: StructuredBatch): number {
  return (
    b.organizations.length +
    b.profiles.length +
    b.connections.length +
    b.posts.length +
    b.notifications.length +
    (b.conversations?.length || 0) +
    (b.messages?.length || 0)
  );
}

/**
 * Parses a React Flight protocol stream into a chunk ID -> value map.
 * Handles both standard single-line JSON chunks (`id:{...}` / `id:[...]` / `id:"..."`)
 * and length-prefixed multi-line text chunks (`id:T<hexByteLen>,<utf8 text>`).
 */
export function parseFlightStream(raw: string): Map<string, unknown> {
  const chunks = new Map<string, unknown>();
  if (!raw) return chunks;

  const encoder = new TextEncoder();
  const len = raw.length;
  let pos = 0;

  while (pos < len) {
    // Skip leading newlines/carriage returns.
    while (pos < len && (raw.charCodeAt(pos) === 10 || raw.charCodeAt(pos) === 13)) {
      pos += 1;
    }
    if (pos >= len) break;

    const colonIdx = raw.indexOf(":", pos);
    if (colonIdx === -1 || colonIdx - pos > 12) {
      const nl = raw.indexOf("\n", pos);
      if (nl === -1) break;
      pos = nl + 1;
      continue;
    }

    const id = raw.slice(pos, colonIdx).trim();
    if (!/^[0-9a-fA-F]+$/.test(id)) {
      const nl = raw.indexOf("\n", pos);
      if (nl === -1) break;
      pos = nl + 1;
      continue;
    }

    const payloadStart = colonIdx + 1;
    if (payloadStart >= len) break;

    const tagChar = raw[payloadStart];

    // Length-prefixed text chunk: `<id>:T<hexByteLen>,<utf8 text>`
    if (tagChar === "T") {
      const commaIdx = raw.indexOf(",", payloadStart + 1);
      if (commaIdx !== -1 && commaIdx - payloadStart <= 16) {
        const hexLen = raw.slice(payloadStart + 1, commaIdx);
        const byteLen = Number.parseInt(hexLen, 16);
        if (Number.isFinite(byteLen) && byteLen >= 0 && byteLen <= 5_000_000) {
          // Advance char-by-char until UTF-8 byte count matches byteLen.
          let end = commaIdx + 1;
          let bytes = 0;
          while (end < len && bytes < byteLen) {
            const code = raw.charCodeAt(end);
            if (code < 0x80) {
              bytes += 1;
              end += 1;
            } else {
              // Handle surrogate pairs cleanly via TextEncoder.
              const cp = raw.codePointAt(end)!;
              const charLen = cp > 0xffff ? 2 : 1;
              bytes += encoder.encode(raw.slice(end, end + charLen)).length;
              end += charLen;
            }
          }
          chunks.set(id, raw.slice(commaIdx + 1, end));
          pos = end;
          continue;
        }
      }
    }

    const nl = raw.indexOf("\n", payloadStart);
    const lineEnd = nl === -1 ? len : nl;
    const rest = raw.slice(payloadStart, lineEnd).trimEnd();
    pos = nl === -1 ? len : nl + 1;

    if (!rest) continue;
    // Skip client module imports (I[...]), hints (HL[...]), errors (E{...}), symbols (S...)
    if (rest.startsWith("I[") || rest.startsWith("HL[") || rest.startsWith("E{") || rest.startsWith("S")) {
      continue;
    }
    if (rest.startsWith("{") || rest.startsWith("[") || rest.startsWith('"')) {
      try {
        chunks.set(id, JSON.parse(rest));
      } catch {
        // Ignore malformed or partial JSON chunks.
      }
    }
  }

  return chunks;
}

const FLIGHT_REF_RE = /^\$(?:L|@)?([0-9a-fA-F]+)$/;

function resolveFlightRef(
  val: unknown,
  chunks: Map<string, unknown>,
  seen: Set<string>,
): unknown {
  if (typeof val !== "string") return val;
  const m = FLIGHT_REF_RE.exec(val);
  if (!m) return val;
  const id = m[1];
  if (seen.has(id) || !chunks.has(id)) return val;
  return chunks.get(id);
}

/**
 * Decodes a LinkedIn 64-bit snowflake timestamp embedded in activity/ugcPost/share/comment URNs.
 */
export function decodeSnowflakeTime(urn: string): string {
  if (
    !urn.includes("activity:") &&
    !urn.includes("ugcPost:") &&
    !urn.includes("share:") &&
    !urn.includes("comment:")
  ) {
    return "";
  }
  const matches = urn.match(/\d{15,20}/g);
  if (!matches || matches.length === 0) return "";
  try {
    const num = BigInt(matches[matches.length - 1]);
    if (num <= 0n) return "";
    const ms = Number(num >> 22n);
    if (ms < 1420070400000 || ms > 2208988800000) return "";
    return new Date(ms).toISOString();
  } catch {
    return "";
  }
}

function normalizeProfileSlug(rawUrl?: string, rawVanity?: string): { slug: string; url: string } {
  let slug = (rawVanity || "").trim().replace(/^\/+|\/+$/g, "");
  if (slug.includes("/") || slug.startsWith("urn:")) slug = "";
  if (rawUrl) {
    try {
      const u = new URL(rawUrl, "https://www.linkedin.com");
      const m = /^\/in\/([^/?#]+)/i.exec(u.pathname);
      if (m && m[1]) {
        slug = decodeURIComponent(m[1]).trim();
      }
    } catch {
      // Ignore invalid URL.
    }
  }
  slug = slug.toLowerCase();
  if (!slug || slug === "<redacted>" || slug.startsWith(":")) {
    return { slug: "", url: "" };
  }
  return {
    slug,
    url: `https://www.linkedin.com/in/${encodeURIComponent(slug)}/`,
  };
}

function normalizeOrgSlug(rawUrl?: string, rawSlug?: string): { slug: string; url: string } {
  let slug = (rawSlug || "").trim().replace(/^\/+|\/+$/g, "").toLowerCase();
  if (rawUrl) {
    try {
      const u = new URL(rawUrl, "https://www.linkedin.com");
      const m = /^\/(?:company|school)\/([^/?#]+)/i.exec(u.pathname);
      if (m && m[1]) {
        slug = decodeURIComponent(m[1]).trim().toLowerCase();
      }
    } catch {
      // Ignore invalid URL.
    }
  }
  if (!slug || slug.startsWith(":")) return { slug: "", url: "" };
  return {
    slug,
    url: `https://www.linkedin.com/company/${encodeURIComponent(slug)}/`,
  };
}

function normalizeProfileURN(raw?: string): string {
  if (!raw) return "";
  const s = raw.trim();
  if (s.startsWith("urn:li:fsd_profile:") || s.startsWith("urn:li:member:") || s.startsWith("urn:li:fs_miniProfile:")) {
    return s;
  }
  // LinkedIn Flagship vieweeProfileId is often the bare ACoAA... ID without urn:li:fsd_profile: prefix.
  if (/^ACo[A-Za-z0-9_-]{20,}$/.test(s)) {
    return `urn:li:fsd_profile:${s}`;
  }
  return "";
}

function extractPostURN(raw?: string): string {
  if (!raw) return "";
  const m = /(urn:li:(?:activity|ugcPost|share):\d{15,20})/.exec(raw);
  return m ? m[1] : "";
}

function tryDecodeBase64PostURN(ck: string): string {
  // LinkedIn feed componentKeys often begin with base64-encoded protobuf containing `urn:li:activity:...`
  if (!ck || ck.length < 24 || ck.length > 260) return "";
  if (!/^[A-Za-z0-9+/_=-]+$/.test(ck)) return "";
  try {
    const padded = ck.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = atob(padded.slice(0, Math.floor(padded.length / 4) * 4));
    return extractPostURN(decoded);
  } catch {
    return "";
  }
}

const UI_CHROME_TEXTS = new Set([
  "like",
  "comment",
  "repost",
  "send",
  "share",
  "follow",
  "following",
  "connect",
  "message",
  "pending",
  "more",
  "…more",
  "...more",
  "see more",
  "see less",
  "show more",
  "show less",
  "remove connection",
  "remove",
  "dismiss",
  "save",
  "copy link",
  "copy link to post",
  "embed this post",
  "report post",
  "promoted",
  "sponsored",
  "1st",
  "2nd",
  "3rd",
  "3rd+",
  "• 1st",
  "• 2nd",
  "• 3rd",
  "• 3rd+",
  "• following",
  "• you",
  "you",
]);

function isUsefulDisplayText(s: string): boolean {
  const t = s.trim();
  if (t.length < 2) return false;
  if (t.startsWith("$") || t.startsWith("urn:li:") || t.startsWith("http://") || t.startsWith("https://") || t.startsWith("/")) {
    return false;
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)) return false;
  if (/^[A-Za-z0-9_.:-]{24,}$/.test(t) && !t.includes(" ")) return false;
  if (UI_CHROME_TEXTS.has(t.toLowerCase())) return false;
  return true;
}

const NON_DISPLAY_KEYS = new Set([
  "$type",
  "$case",
  "componentKey",
  "trackingId",
  "contentTrackingId",
  "trackingScope",
  "actionTypeToLegacyControlName",
  "legacyControlName",
  "viewName",
  "triggers",
  "actions",
  "expressions",
  "screenHierarchy",
  "newHierarchy",
  "childHierarchy",
  "requestMetadata",
  "requestedArguments",
  "requestedStateKeys",
  "style",
  "styles",
  "color",
  "colorExpression",
  "backgroundColor",
  "borderColor",
  "padding",
  "margin",
  "spacing",
  "layout",
  "icon",
  "icons",
  "image",
  "clientImageAsset",
  "profilePictureRenderPayload",
  "impressionThresholds",
  "interactionTypes",
  "breadcrumb",
  "pageKey",
  "screenId",
  "screenHash",
  "presentation",
]);

const TEXT_PREFERRED_KEYS = [
  "text",
  "children",
  "content",
  "title",
  "subtitle",
  "headline",
  "description",
  "primaryText",
  "secondaryText",
  "attributedText",
  "textModel",
  "textProvider",
  "accessibilityLabel",
  "ariaLabel",
  "label",
  "stringValue",
  "value",
  "item",
  "items",
  "elements",
  "spans",
  "textParts",
  "model",
  "props",
];

/**
 * Collects human-readable rendered strings from a React/SDUI subtree, resolving
 * Flight chunk references up to a bounded depth.
 */
function collectVisibleTexts(
  node: unknown,
  chunks: Map<string, unknown>,
  out: string[],
  seenRefs: Set<string>,
  depth = 0,
  limit = 60,
): void {
  if (out.length >= limit || depth > 14 || node == null) return;
  if (typeof node === "string") {
    const resolved = resolveFlightRef(node, chunks, seenRefs);
    if (resolved !== node) {
      const m = FLIGHT_REF_RE.exec(node);
      if (m) {
        const nextSeen = new Set(seenRefs);
        nextSeen.add(m[1]);
        collectVisibleTexts(resolved, chunks, out, nextSeen, depth + 1, limit);
      }
      return;
    }
    const trimmed = node.trim();
    if (isUsefulDisplayText(trimmed) && !out.includes(trimmed)) {
      out.push(trimmed);
    }
    return;
  }
  if (Array.isArray(node)) {
    // React element tuple: ["$", type, key, props]
    if (node[0] === "$" && node.length >= 4 && typeof node[3] === "object" && node[3] !== null) {
      collectVisibleTexts(node[3], chunks, out, seenRefs, depth + 1, limit);
      return;
    }
    for (let i = 0; i < node.length && out.length < limit; i++) {
      collectVisibleTexts(node[i], chunks, out, seenRefs, depth + 1, limit);
    }
    return;
  }
  if (typeof node === "object") {
    const rec = node as Record<string, unknown>;
    const typ = typeof rec["$type"] === "string" ? rec["$type"] : "";
    if (
      typ.includes(".triggers.") ||
      typ.includes(".actions.") ||
      typ.includes(".expressions.") ||
      typ.includes(".color.") ||
      typ.includes(".tracking.") ||
      typ.includes(".navigation.")
    ) {
      return;
    }
    for (const k of TEXT_PREFERRED_KEYS) {
      if (out.length >= limit) break;
      const v = rec[k];
      if (v !== undefined && v !== null) {
        collectVisibleTexts(v, chunks, out, seenRefs, depth + 1, limit);
      }
    }
    // Walk any remaining non-styling/non-tracking nested objects or arrays.
    for (const k of Object.keys(rec)) {
      if (out.length >= limit) break;
      if (NON_DISPLAY_KEYS.has(k) || TEXT_PREFERRED_KEYS.includes(k)) continue;
      const v = rec[k];
      if (v && typeof v === "object") {
        collectVisibleTexts(v, chunks, out, seenRefs, depth + 1, limit);
      }
    }
  }
}

interface SubtreeHints {
  profileLinks: Array<{ slug: string; url: string; urn: string }>;
  orgLinks: Array<{ slug: string; url: string; urn: string }>;
  postURNs: string[];
  isSponsored: boolean;
  connectedOnText: string;
  commentaryTexts: string[];
  allTexts: string[];
  counts: { reactions: number; comments: number; reposts: number };
}

function parseCountLabel(s: string): { kind: "reactions" | "comments" | "reposts"; n: number } | null {
  const lower = s.trim().toLowerCase();
  const m = /^([\d,.]+)\s*(k|m)?\s*(reactions?|likes?|comments?|reposts?)$/i.exec(lower);
  if (!m) return null;
  let num = Number.parseFloat(m[1].replace(/,/g, ""));
  if (!Number.isFinite(num)) return null;
  if (m[2] === "k") num *= 1000;
  if (m[2] === "m") num *= 1_000_000;
  const rounded = Math.round(num);
  if (m[3].startsWith("comment")) return { kind: "comments", n: rounded };
  if (m[3].startsWith("repost")) return { kind: "reposts", n: rounded };
  return { kind: "reactions", n: rounded };
}

function parseConnectedDate(text: string): { iso: string; precision: string } {
  const m = /connected on\s+([A-Za-z]+\s+\d{1,2},?\s+\d{4})/i.exec(text);
  if (!m) return { iso: "", precision: "" };
  const parsed = Date.parse(m[1]);
  if (!Number.isFinite(parsed)) return { iso: "", precision: "" };
  return { iso: new Date(parsed).toISOString(), precision: "day" };
}

function inspectSubtree(
  root: unknown,
  chunks: Map<string, unknown>,
  maxDepth = 16,
): SubtreeHints {
  const hints: SubtreeHints = {
    profileLinks: [],
    orgLinks: [],
    postURNs: [],
    isSponsored: false,
    connectedOnText: "",
    commentaryTexts: [],
    allTexts: [],
    counts: { reactions: 0, comments: 0, reposts: 0 },
  };
  const seenProfiles = new Set<string>();
  const seenOrgs = new Set<string>();
  const seenPosts = new Set<string>();

  const walk = (node: unknown, seenRefs: Set<string>, depth: number) => {
    if (depth > maxDepth || node == null) return;
    if (typeof node === "string") {
      const resolved = resolveFlightRef(node, chunks, seenRefs);
      if (resolved !== node) {
        const m = FLIGHT_REF_RE.exec(node);
        if (m) {
          const next = new Set(seenRefs);
          next.add(m[1]);
          walk(resolved, next, depth + 1);
        }
        return;
      }
      const lower = node.trim().toLowerCase();
      if (lower === "promoted" || lower === "sponsored" || lower === "sponsorizzato") {
        hints.isSponsored = true;
      }
      if (/connected on\s+[a-z]+\s+\d/i.test(node) && !hints.connectedOnText) {
        hints.connectedOnText = node.trim();
      }
      const cnt = parseCountLabel(node);
      if (cnt) {
        hints.counts[cnt.kind] = Math.max(hints.counts[cnt.kind], cnt.n);
      }
      const pUrn = extractPostURN(node);
      if (pUrn && !seenPosts.has(pUrn)) {
        seenPosts.add(pUrn);
        hints.postURNs.push(pUrn);
      }
      if (node.includes("/in/")) {
        const { slug, url } = normalizeProfileSlug(node);
        if (slug && !seenProfiles.has(slug)) {
          seenProfiles.add(slug);
          hints.profileLinks.push({ slug, url, urn: "" });
        }
      }
      if (node.includes("/company/") || node.includes("/school/")) {
        const { slug, url } = normalizeOrgSlug(node);
        if (slug && !seenOrgs.has(slug)) {
          seenOrgs.add(slug);
          hints.orgLinks.push({ slug, url, urn: "" });
        }
      }
      return;
    }

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], seenRefs, depth + 1);
      }
      return;
    }

    if (typeof node === "object") {
      const rec = node as Record<string, unknown>;
      const typ = typeof rec["$type"] === "string" ? rec["$type"] : "";
      if (typ === "proto.sdui.actions.core.LegacyFeedUrlTrackingData") {
        if (rec["isSponsored"] === true) hints.isSponsored = true;
        if (typeof rec["updateUrn"] === "string") {
          const u = extractPostURN(rec["updateUrn"]);
          if (u && !seenPosts.has(u)) {
            seenPosts.add(u);
            hints.postURNs.push(u);
          }
        }
      }
      if (typ === "proto.sdui.actions.requests.RequestedArguments" && rec["payload"] && typeof rec["payload"] === "object") {
        const pl = rec["payload"] as Record<string, unknown>;
        const vanity = typeof pl["vanityName"] === "string" ? pl["vanityName"] : "";
        const vieweeId = typeof pl["vieweeProfileId"] === "string" ? pl["vieweeProfileId"] : "";
        if (vanity) {
          const { slug, url } = normalizeProfileSlug("", vanity);
          const urn = normalizeProfileURN(vieweeId);
          if (slug) {
            const existing = hints.profileLinks.find((p) => p.slug === slug);
            if (existing) {
              if (!existing.urn && urn) existing.urn = urn;
            } else {
              seenProfiles.add(slug);
              hints.profileLinks.push({ slug, url, urn });
            }
          }
        }
        if (typeof pl["postSlugOrUrn"] === "string") {
          const u = extractPostURN(pl["postSlugOrUrn"]);
          if (u && !seenPosts.has(u)) {
            seenPosts.add(u);
            hints.postURNs.push(u);
          }
        }
      }
      const ck = typeof rec["componentKey"] === "string" ? rec["componentKey"] : "";
      if (ck) {
        if (ck.startsWith("expanded") && ck.includes("FeedType_")) {
          collectVisibleTexts(rec, chunks, hints.commentaryTexts, seenRefs, 0, 20);
        }
        const b64Urn = tryDecodeBase64PostURN(ck);
        if (b64Urn && !seenPosts.has(b64Urn)) {
          seenPosts.add(b64Urn);
          hints.postURNs.push(b64Urn);
        }
      }
      if (typeof rec["entityUrn"] === "string") {
        const eu = rec["entityUrn"];
        if (eu.startsWith("urn:li:organization:") || eu.startsWith("urn:li:fsd_company:")) {
          if (!seenOrgs.has(eu)) {
            seenOrgs.add(eu);
            hints.orgLinks.push({ slug: "", url: "", urn: eu });
          }
        }
      }
      for (const k of Object.keys(rec)) {
        walk(rec[k], seenRefs, depth + 1);
      }
    }
  };

  walk(root, new Set(), 0);
  collectVisibleTexts(root, chunks, hints.allTexts, new Set(), 0, 50);
  return hints;
}

/**
 * Extracts structured Pulse entities from a LinkedIn Flagship Web React Flight stream.
 */
export function extractFlagshipBatch(
  rawStream: string,
  apiUrl: string,
  pageUrl: string,
): StructuredBatch {
  const out: StructuredBatch = {
    organizations: [],
    profiles: [],
    connections: [],
    posts: [],
    notifications: [],
  };
  if (!rawStream || rawStream.length < 40) return out;

  const chunks = parseFlightStream(rawStream);
  if (chunks.size === 0) return out;

  const profileByKey = new Map<string, StructuredProfile>();
  const orgByKey = new Map<string, StructuredOrganization>();
  const connectionByKey = new Map<string, StructuredConnection>();
  const postByUrn = new Map<string, StructuredPost>();
  const notifByKey = new Map<string, StructuredNotification>();

  const mergeProfile = (p: StructuredProfile) => {
    const key = p.public_id || p.member_urn;
    if (!key) return;
    const prev = profileByKey.get(key);
    if (!prev) {
      profileByKey.set(key, p);
      return;
    }
    if (!prev.member_urn && p.member_urn) prev.member_urn = p.member_urn;
    if (!prev.public_id && p.public_id) prev.public_id = p.public_id;
    if (!prev.profile_url && p.profile_url) prev.profile_url = p.profile_url;
    if ((!prev.full_name || prev.full_name.length < (p.full_name || "").length) && p.full_name) {
      prev.full_name = p.full_name;
    }
    if (!prev.first_name && p.first_name) prev.first_name = p.first_name;
    if (!prev.last_name && p.last_name) prev.last_name = p.last_name;
    if ((!prev.headline || prev.headline.length < (p.headline || "").length) && p.headline) {
      prev.headline = p.headline;
    }
    if (p.detail_level === "full" || (p.detail_level === "card" && prev.detail_level === "ref")) {
      prev.detail_level = p.detail_level;
    }
  };

  const mergeOrg = (o: StructuredOrganization) => {
    const key = o.org_urn || o.slug;
    if (!key) return;
    const prev = orgByKey.get(key);
    if (!prev) {
      orgByKey.set(key, o);
      return;
    }
    if (!prev.org_urn && o.org_urn) prev.org_urn = o.org_urn;
    if (!prev.slug && o.slug) prev.slug = o.slug;
    if (!prev.org_url && o.org_url) prev.org_url = o.org_url;
    if (!prev.name && o.name) prev.name = o.name;
  };

  const lowerUrl = `${apiUrl} ${pageUrl}`.toLowerCase();
  const isNotificationsSurface = lowerUrl.includes("/notifications");

  const visitedObjects = new Set<unknown>();

  const walkChunk = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > 18) return;
    if (visitedObjects.has(node)) return;
    visitedObjects.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walkChunk(node[i], depth + 1);
      }
      return;
    }

    const rec = node as Record<string, unknown>;
    const typ = typeof rec["$type"] === "string" ? rec["$type"] : "";
    const ck = typeof rec["componentKey"] === "string" ? rec["componentKey"] : "";

    // 1. Direct person objects (Connect/PYMK cards, profile header objects)
    if (typeof rec["firstName"] === "string" || typeof rec["lastName"] === "string") {
      const first = typeof rec["firstName"] === "string" ? rec["firstName"].trim() : "";
      const last = typeof rec["lastName"] === "string" ? rec["lastName"].trim() : "";
      const full = `${first} ${last}`.trim();
      const rawUrl = typeof rec["profileCanonicalUrl"] === "string" ? rec["profileCanonicalUrl"] : "";
      const rawVanity = typeof rec["vanityName"] === "string" ? rec["vanityName"] : "";
      const { slug, url } = normalizeProfileSlug(rawUrl, rawVanity);
      let urn = normalizeProfileURN(
        typeof rec["nonIterableProfileId"] === "string" ? rec["nonIterableProfileId"] : "",
      );
      if (!urn && rec["inviteeUrn"] && typeof rec["inviteeUrn"] === "object") {
        const mid = (rec["inviteeUrn"] as Record<string, unknown>)["memberId"];
        if (typeof mid === "string" && /^\d+$/.test(mid)) {
          urn = `urn:li:member:${mid}`;
        }
      }
      if ((slug || urn) && full) {
        if (slug) {
          rememberProfileIdentity(slug, {
            member_urn: urn || undefined,
            first_name: first || undefined,
            last_name: last || undefined,
            full_name: full,
          });
        }
        mergeProfile({
          member_urn: urn || undefined,
          public_id: slug || undefined,
          profile_url: url || undefined,
          full_name: full,
          first_name: first || undefined,
          last_name: last || undefined,
          detail_level: "card",
        });
      }
    }

    // 2. Navigation / RequestedArguments profile references (vanityName + vieweeProfileId)
    if (typ === "proto.sdui.actions.requests.RequestedArguments" && rec["payload"] && typeof rec["payload"] === "object") {
      const pl = rec["payload"] as Record<string, unknown>;
      const vanity = typeof pl["vanityName"] === "string" ? pl["vanityName"] : "";
      const vieweeId = typeof pl["vieweeProfileId"] === "string" ? pl["vieweeProfileId"] : "";
      if (vanity) {
        const { slug, url } = normalizeProfileSlug("", vanity);
        const urn = normalizeProfileURN(vieweeId);
        if (slug) {
          if (urn) {
            rememberProfileIdentity(slug, { member_urn: urn });
          }
          mergeProfile({
            member_urn: urn || undefined,
            public_id: slug,
            profile_url: url,
            detail_level: "ref",
          });
        }
      }
    }

    // 3. Connection cards (`ConnectionCard_<idx>-<vanityName>`)
    if (ck.startsWith("ConnectionCard_") && !ck.startsWith("ConnectionCardProfileImage_")) {
      const dashIdx = ck.indexOf("-");
      const keySlug = dashIdx > 0 ? ck.slice(dashIdx + 1) : "";
      const hints = inspectSubtree(rec, chunks, 14);
      const primary = hints.profileLinks[0] || normalizeProfileSlug("", keySlug);
      const slug = primary.slug || normalizeProfileSlug("", keySlug).slug;
      const url = primary.url || normalizeProfileSlug("", keySlug).url;
      const urn = ("urn" in primary ? primary.urn : "") || (slug ? lookupProfileIdentity(slug)?.member_urn || "" : "");

      if (slug && urn) {
        rememberProfileIdentity(slug, { member_urn: urn });
      }

      // Filter out "Connected on ..." from name/headline candidates.
      const nonDateTexts = hints.allTexts.filter((t) => !/^connected on\s+/i.test(t));
      const fullName = nonDateTexts[0] || (slug ? lookupProfileIdentity(slug)?.full_name || "" : "");
      const headline = nonDateTexts.length > 1 ? nonDateTexts[1] : "";
      const { iso: connectedAt, precision } = parseConnectedDate(hints.connectedOnText);
      const role = parseRoleFromHeadline(headline);

      // Only emit Flight ConnectionCard when we captured a real name/headline;
      // otherwise let the passive DOM scanner emit the enriched card with full text.
      if ((slug || urn) && (fullName || headline)) {
        const cKey = slug || urn;
        if (!connectionByKey.has(cKey)) {
          connectionByKey.set(cKey, {
            profile_urn: urn || undefined,
            profile_public_id: slug || undefined,
            profile_url: url || undefined,
            profile_name: fullName || undefined,
            headline: headline || undefined,
            current_company: role.company,
            current_title: role.title,
            connected_at: connectedAt || undefined,
            connected_precision: precision || undefined,
            status: "connected",
            source: "extension",
          });
        }
        mergeProfile({
          member_urn: urn || undefined,
          public_id: slug || undefined,
          profile_url: url || undefined,
          full_name: fullName || undefined,
          headline: headline || undefined,
          current_company: role.company,
          current_title: role.title,
          detail_level: "card",
        });
      }
      return; // Subtree already inspected.
    }

    // 4. Feed post containers:
    //    - feed list items (`item` + `semanticId`) or containers with base64 activity componentKey
    const b64PostUrn = ck ? tryDecodeBase64PostURN(ck) : "";
    const isFeedItemShell =
      Boolean(b64PostUrn) ||
      (typeof rec["semanticId"] === "string" && rec["item"] !== undefined);

    if (isFeedItemShell) {
      const hints = inspectSubtree(rec, chunks, 16);
      const postUrn = b64PostUrn || hints.postURNs[0] || "";
      if (postUrn) {
        const commentary = hints.commentaryTexts.join("\n").trim();
        // Pick the longest meaningful text if expanded commentary container wasn't matched.
        const fallbackBody =
          commentary ||
          hints.allTexts
            .filter((t) => t.length >= 25 && !/^connected on /i.test(t))
            .sort((a, b) => b.length - a.length)[0] ||
          "";

        const authorProf = hints.profileLinks[0];
        const authorOrg = !authorProf ? hints.orgLinks[0] : undefined;
        // First short non-body text is usually author name; second is author headline.
        const headerTexts = hints.allTexts.filter(
          (t) => t !== fallbackBody && !fallbackBody.includes(t) && t.length <= 140,
        );
        const authorName = headerTexts[0] || "";
        const authorHeadline = headerTexts.length > 1 && headerTexts[1].length <= 160 ? headerTexts[1] : "";

        if (fallbackBody || authorName) {
          const prev = postByUrn.get(postUrn);
          const publishedAt = decodeSnowflakeTime(postUrn);
          const candidate: StructuredPost = {
            post_urn: postUrn,
            url: `https://www.linkedin.com/feed/update/${postUrn}/`,
            author_profile_urn: authorProf?.urn || undefined,
            author_public_id: authorProf?.slug || undefined,
            author_profile_url: authorProf?.url || undefined,
            author_org_urn: authorOrg?.urn || undefined,
            author_name: authorName || undefined,
            author_headline: authorHeadline || undefined,
            text: fallbackBody || undefined,
            published_at: publishedAt || undefined,
            published_precision: publishedAt ? "exact" : undefined,
            reactions_count: hints.counts.reactions || undefined,
            comments_count: hints.counts.comments || undefined,
            reposts_count: hints.counts.reposts || undefined,
            is_sponsored: hints.isSponsored,
            source: "extension",
          };
          if (!prev || (candidate.text || "").length > (prev.text || "").length) {
            postByUrn.set(postUrn, candidate);
          }
          if (authorProf?.slug && authorName) {
            mergeProfile({
              member_urn: authorProf.urn || undefined,
              public_id: authorProf.slug,
              profile_url: authorProf.url,
              full_name: authorName,
              headline: authorHeadline || undefined,
              detail_level: "card",
            });
          }
        }
      }
    }

    // 5. Standalone LegacyFeedUrlTrackingData (ensures posts even when outer shell differs)
    if (typ === "proto.sdui.actions.core.LegacyFeedUrlTrackingData" && typeof rec["updateUrn"] === "string") {
      const postUrn = extractPostURN(rec["updateUrn"]);
      if (postUrn && !postByUrn.has(postUrn)) {
        const publishedAt = decodeSnowflakeTime(postUrn);
        postByUrn.set(postUrn, {
          post_urn: postUrn,
          url: `https://www.linkedin.com/feed/update/${postUrn}/`,
          published_at: publishedAt || undefined,
          published_precision: publishedAt ? "exact" : undefined,
          is_sponsored: rec["isSponsored"] === true,
          source: "extension",
        });
      }
    }

    // 6. Organizations referenced via entityUrn
    if (typeof rec["entityUrn"] === "string") {
      const eu = rec["entityUrn"];
      if (eu.startsWith("urn:li:organization:") || eu.startsWith("urn:li:fsd_company:")) {
        mergeOrg({ org_urn: eu });
      }
    }

    // 7. Notifications: let the passive DOM extractor on /notifications/ capture
    //    complete cards (headline + quoted comment/post previews + target URL +
    //    unread state + relative timestamp) instead of noisy synthetic URN rows.
    //    Keep only rich TextModel lines when running in non-DOM test/offline mode
    //    where no synthetic URN noise is produced.
    if (isNotificationsSurface && typ === "proto.sdui.components.core.text.TextModel" && typeof rec["text"] === "string") {
      const txt = rec["text"].trim();
      if (
        txt.length >= 25 &&
        isUsefulDisplayText(txt) &&
        !txt.includes("urn:li:") &&
        /(?:reacted to|commented on|mentioned you|viewed your profile|impressions|posted:|visited|birthday|connected|liked your)/i.test(
          txt,
        )
      ) {
        const key = `text:${txt.slice(0, 80).toLowerCase()}`;
        if (!notifByKey.has(key)) {
          notifByKey.set(key, {
            kind: "card",
            text: txt,
          });
        }
      }
    }

    for (const k of Object.keys(rec)) {
      walkChunk(rec[k], depth + 1);
    }
  };

  for (const val of chunks.values()) {
    walkChunk(val, 0);
  }

  // Enrich organizations from any /company/<slug> URLs in the stream.
  const companyUrlMatches = rawStream.match(/https?:\/\/www\.linkedin\.com\/company\/[A-Za-z0-9%._-]+/gi) || [];
  for (const rawUrl of companyUrlMatches) {
    const { slug, url } = normalizeOrgSlug(rawUrl);
    if (slug) {
      mergeOrg({ slug, org_url: url });
    }
  }

  // Drop bare post shells or authorless non-post fragments (e.g. profile publications).
  const allPosts = Array.from(postByUrn.values());
  const richPosts = allPosts.filter(
    (p) =>
      Boolean(p.text && p.text.length >= 20) &&
      Boolean(p.author_name || p.author_public_id || p.author_org_urn) &&
      (p.post_urn.startsWith("urn:li:activity:") || p.post_urn.startsWith("urn:li:ugcPost:")),
  );
  out.posts = richPosts;

  // Keep only profiles that carry at least a real name or headline (bare slug/URN
  // references stay in profileIdentityCache to enrich DOM and card captures without
  // creating empty REF rows).
  out.profiles = Array.from(profileByKey.values()).filter(
    (p) => Boolean(p.full_name || p.headline),
  );
  out.connections = Array.from(connectionByKey.values());
  out.organizations = Array.from(orgByKey.values()).filter((o) => Boolean(o.slug || o.name));
  out.notifications = Array.from(notifByKey.values());

  return out;
}
