import type { StructuredBatch } from "./flagship";

export type PulseSurface =
  | "feed"
  | "profile"
  | "network"
  | "messaging"
  | "notifications"
  | "mixed";

export interface CapturedVoyagerItem {
  kind?: "voyager" | "structured";
  url: string;
  page_url: string;
  captured_at: string;
  surface: PulseSurface;
  fingerprint: string;
  body_text: string;
  structured?: StructuredBatch;
}

export interface PulseBodyProbe {
  bytes: number;
  isText: boolean;
  lineCount: number;
  lineTags: string[];
  urnCounts: Record<string, number>;
  keyCounts: Record<string, number>;
  topTypes?: Array<[string, number]>;
  topComponentKeys?: Array<[string, number]>;
  sampleSkeletons?: unknown[];
}

export interface PulseDiagEvent {
  kind: "fetch" | "xhr" | "bpr";
  path: string;
  status: number;
  contentType: string;
  bytes: number;
  decision: string;
  probe?: PulseBodyProbe;
}

export interface PulsePerfEntry {
  initiator: string;
  path: string;
  size: number;
}

export interface PulseScriptStats {
  total: number;
  jsonType: number;
  withEntityUrn: number;
  withIncluded: number;
  withRscHints: number;
  sampleTags: string[];
}

export interface PulsePageDiag {
  isIframe: boolean;
  pagePath: string;
  readyState: string;
  bootedAt: string;
  updatedAt: string;
  fetchStillPatched: boolean;
  xhrStillPatched: boolean;
  serviceWorker: string;
  iframes: string[];
  fetchSeen: number;
  xhrSeen: number;
  bprNodesFound: number;
  allCodeNodes: number;
  scriptStats: PulseScriptStats;
  perfResources: PulsePerfEntry[];
  voyagerMatched: number;
  flagshipMatched: number;
  emitted: number;
  dropReasons: Record<string, number>;
  recent: PulseDiagEvent[];
}

const IGNORED_PATH_PARTS = [
  "/li/track",
  "/realtime",
  "/voyager/api/voyagerfeeddashbadge",
  "/voyager/api/messaging/presence",
  "/voyager/api/messaging/dash/presencestatuses",
  "/voyager/api/voyagermessagingdashpresence",
  "/voyager/api/typeahead",
  "/voyager/api/platformtelemetry",
  "/voyager/api/growth/track",
  "/voyager/api/voyagerads",
  "voyagermessagingdashmessagingsettings",
  "voyagerdashmysettings",
  "voyagerpremiumdashadvertisebadge",
  "voyagermessagingdashaffiliatedmailboxes",
  "messengerquickreplies",
  "badgecount",
  "telemetry",
  "trackingevents",
  "eventtracking",
];

/**
 * Returns whether the URL is a relevant LinkedIn Voyager API endpoint,
 * plus the exact rejection reason for passive diagnostics.
 */
export function explainVoyagerURL(rawUrl: string): { ok: true } | { ok: false; reason: string } {
  if (!rawUrl) return { ok: false, reason: "empty-url" };
  const lower = rawUrl.toLowerCase();
  if (!lower.includes("/voyager/api/")) return { ok: false, reason: "non-voyager" };
  for (const part of IGNORED_PATH_PARTS) {
    if (lower.includes(part)) return { ok: false, reason: `ignored:${part}` };
  }
  return { ok: true };
}

/**
 * Returns true if the URL is a LinkedIn Voyager API endpoint likely to carry
 * useful entities (profiles, connections, feed updates, comments, messages, notifications).
 */
export function isRelevantVoyagerURL(rawUrl: string): boolean {
  return explainVoyagerURL(rawUrl).ok;
}

/**
 * Produces a privacy-safe URL summary (pathname + structural query params only,
 * redacting profile slugs and query values that may carry user identifiers).
 */
export function sanitizeUrlForDiagnostics(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    const u = new URL(rawUrl, "https://www.linkedin.com");
    let path = u.pathname.replace(/\/in\/[^/]+/i, "/in/<redacted>");
    path = path.replace(/\/messaging\/thread\/[^/]+/i, "/messaging/thread/<redacted>");
    if (path.length > 120) path = path.slice(0, 120) + "...";
    const safeParams: string[] = [];
    for (const key of ["queryId", "action", "decorationId", "includeWebMetadata"]) {
      const val = u.searchParams.get(key);
      if (val) safeParams.push(`${key}=${val.slice(0, 80)}`);
    }
    const q = u.searchParams.get("q");
    if (q && /^[a-zA-Z0-9_-]{1,40}$/.test(q)) {
      safeParams.push(`q=${q}`);
    }
    const hostPrefix = u.hostname && !u.hostname.endsWith("linkedin.com") ? `${u.hostname}` : "";
    return `${hostPrefix}${path}${safeParams.length ? `?${safeParams.join("&")}` : ""}`;
  } catch {
    return rawUrl.slice(0, 80);
  }
}

/**
 * Returns true for obvious static assets so diagnostic ring buffers focus on
 * API/document/RSC traffic instead of images, fonts, and JS bundles.
 */
export function isStaticAssetURL(rawUrl: string): boolean {
  if (!rawUrl) return true;
  const lower = rawUrl.toLowerCase();
  if (
    lower.includes("static.licdn.com") ||
    lower.includes("media.licdn.com") ||
    lower.includes("dms.licdn.com")
  ) {
    return true;
  }
  return /\.(?:js|mjs|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|mp4|webm|vtt)(?:[?#]|$)/i.test(lower);
}

/**
 * Returns true if the URL is a LinkedIn Flagship Web RSC/data endpoint.
 */
export function isFlagshipWebURL(rawUrl: string): boolean {
  if (!rawUrl) return false;
  const lower = rawUrl.toLowerCase();
  if (!lower.includes("/flagship-web/")) return false;
  if (lower.includes("/rsc-action/actions/app-config")) return false;
  if (lower.includes("/rsc-action/actions/server-stream-request")) return false;
  return true;
}

const PROBE_URN_PREFIXES = [
  "urn:li:activity:",
  "urn:li:ugcPost:",
  "urn:li:share:",
  "urn:li:fsd_profile:",
  "urn:li:fs_miniProfile:",
  "urn:li:member:",
  "urn:li:fsd_company:",
  "urn:li:company:",
  "urn:li:organization:",
  "urn:li:fsd_connection:",
  "urn:li:msg_conversation:",
  "urn:li:msg_message:",
  "urn:li:fsd_notificationCard:",
  "urn:li:fsd_update:",
  "urn:li:comment:",
];

const PROBE_KEYS = [
  '"included"',
  '"entityUrn"',
  '"$type"',
  '"commentary"',
  '"actor"',
  '"firstName"',
  '"headline"',
  '"componentKey"',
  '"props"',
  '"children"',
  '"/in/"',
  '"/feed/update/"',
  '"/company/"',
  '"/messaging/"',
];

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

function redactStringForSkeleton(key: string, val: string): string {
  if (key === "$type") return val.slice(0, 120);
  if (key === "componentKey") {
    // Strip URN/UUID/numeric suffixes while keeping component type prefix.
    const clean = val.replace(/urn:li:[^,\s)"']+/g, "<urn>").replace(/[0-9a-f]{8,}/gi, "<id>");
    return clean.slice(0, 80);
  }
  if (val.startsWith("urn:li:")) {
    const m = /^(urn:li:[a-zA-Z0-9_]+):/.exec(val);
    return m ? `<${m[1]}:...>` : "<urn:...>";
  }
  if (val.startsWith("$") && val.length <= 16) {
    return val; // React Flight ref like "$L5", "$1a", "$undefined"
  }
  if (val.includes("linkedin.com/") || val.startsWith("/in/") || val.startsWith("/company/") || val.startsWith("/feed/")) {
    return `<url:${sanitizeUrlForDiagnostics(val)}>`;
  }
  return `<str:${val.length}>`;
}

function skeletonizeValue(val: unknown, key: string, depth: number): unknown {
  if (val === null || val === undefined) return val;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return "<num>";
  if (typeof val === "string") return redactStringForSkeleton(key, val);
  if (depth >= 4) {
    if (Array.isArray(val)) return `<arr:${val.length}>`;
    return `<obj:${Object.keys(val as Record<string, unknown>).length}>`;
  }
  if (Array.isArray(val)) {
    const limit = Math.min(val.length, 4);
    const out: unknown[] = [];
    for (let i = 0; i < limit; i++) {
      out.push(skeletonizeValue(val[i], key, depth + 1));
    }
    if (val.length > limit) out.push(`...+${val.length - limit}`);
    return out;
  }
  if (typeof val === "object") {
    const rec = val as Record<string, unknown>;
    const keys = Object.keys(rec);
    const out: Record<string, unknown> = {};
    const limit = Math.min(keys.length, 14);
    for (let i = 0; i < limit; i++) {
      const k = keys[i];
      out[k] = skeletonizeValue(rec[k], k, depth + 1);
    }
    if (keys.length > limit) out["__moreKeys"] = keys.length - limit;
    return out;
  }
  return typeof val;
}

/**
 * Privacy-safe structural probe for unknown LinkedIn response bodies (e.g.
 * Flagship Web RSC Flight streams). Never captures user text or identifiers —
 * only byte length, text/binary check, RSC line tag signatures, counts of
 * known LinkedIn URN prefixes and schema keys, top $type/componentKey names,
 * and redacted structural skeletons of entity-bearing objects.
 */
export function probeBodyStructure(text: string): PulseBodyProbe {
  const bytes = text.length;
  // Detect binary payloads by checking for NUL or high control-char ratio in first 256 chars.
  let ctrl = 0;
  const sampleLen = Math.min(bytes, 256);
  for (let i = 0; i < sampleLen; i++) {
    const c = text.charCodeAt(i);
    if (c === 0 || (c < 32 && c !== 9 && c !== 10 && c !== 13)) ctrl += 1;
  }
  const isText = sampleLen > 0 && ctrl / sampleLen < 0.05;

  const lines = isText ? text.split("\n") : [];
  const lineTags: string[] = [];
  const typeCounts: Record<string, number> = {};
  const compKeyCounts: Record<string, number> = {};
  const sampleSkeletons: unknown[] = [];
  const seenSkeletonSigs = new Set<string>();

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > 14) return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], depth + 1);
      }
      return;
    }
    const rec = node as Record<string, unknown>;
    const typ = typeof rec["$type"] === "string" ? rec["$type"] : "";
    if (typ) {
      typeCounts[typ] = (typeCounts[typ] || 0) + 1;
    }
    const ck = typeof rec["componentKey"] === "string" ? rec["componentKey"] : "";
    if (ck) {
      const ckPrefix = ck.replace(/urn:li:[^,\s)"']+/g, "<urn>").replace(/[0-9a-f]{8,}/gi, "<id>").slice(0, 60);
      compKeyCounts[ckPrefix] = (compKeyCounts[ckPrefix] || 0) + 1;
    }

    // Capture redacted skeletons of interesting domain objects (never user text).
    if (sampleSkeletons.length < 5) {
      let interesting = false;
      for (const k of Object.keys(rec)) {
        const v = rec[k];
        if (
          k === "entityUrn" ||
          k === "firstName" ||
          k === "headline" ||
          k === "actor" ||
          k === "commentary" ||
          (typeof v === "string" &&
            (v.includes("urn:li:activity:") ||
              v.includes("urn:li:ugcPost:") ||
              v.includes("urn:li:fsd_profile:") ||
              v.includes("urn:li:msg_") ||
              v.includes("/in/")))
        ) {
          interesting = true;
          break;
        }
      }
      if (interesting) {
        const sig = `${typ}|${Object.keys(rec).slice(0, 8).join(",")}`;
        if (!seenSkeletonSigs.has(sig)) {
          seenSkeletonSigs.add(sig);
          sampleSkeletons.push(skeletonizeValue(rec, "", 0));
        }
      }
    }

    for (const k of Object.keys(rec)) {
      walk(rec[k], depth + 1);
    }
  };

  for (const line of lines) {
    if (!line) continue;
    const m = /^([0-9a-fA-F]+):([A-Z$\[{"]?)/.exec(line);
    if (m) {
      const tag = `${m[2] || "raw"}`;
      if (lineTags.length < 12) lineTags.push(`${m[1].slice(0, 4)}:${tag}`);
      const colonIdx = line.indexOf(":");
      const rest = line.slice(colonIdx + 1);
      if (rest.startsWith("{") || rest.startsWith("[")) {
        try {
          const parsed = JSON.parse(rest);
          walk(parsed, 0);
        } catch {
          // Ignore non-JSON Flight lines.
        }
      }
    } else if (lineTags.length < 12) {
      const first = line.trimStart().slice(0, 2).replace(/[^a-zA-Z0-9{[\]<:"'-]/g, "_");
      lineTags.push(`other:${first}`);
    }
  }

  const urnCounts: Record<string, number> = {};
  for (const p of PROBE_URN_PREFIXES) {
    const n = countOccurrences(text, p);
    if (n > 0) urnCounts[p] = n;
  }

  const keyCounts: Record<string, number> = {};
  for (const k of PROBE_KEYS) {
    const n = countOccurrences(text, k);
    if (n > 0) keyCounts[k] = n;
  }

  const topTypes = Object.entries(typeCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 18);
  const topComponentKeys = Object.entries(compKeyCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12);

  return {
    bytes,
    isText,
    lineCount: lines.length,
    lineTags,
    urnCounts,
    keyCounts,
    ...(topTypes.length ? { topTypes } : {}),
    ...(topComponentKeys.length ? { topComponentKeys } : {}),
    ...(sampleSkeletons.length ? { sampleSkeletons } : {}),
  };
}

/**
 * Classifies a captured payload's logical LinkedIn surface.
 */
export function classifySurface(pageUrl: string, apiUrl: string): PulseSurface {
  const combined = `${pageUrl} ${apiUrl}`.toLowerCase();
  if (
    combined.includes("/messaging") ||
    combined.includes("messenger") ||
    combined.includes("conversation")
  ) {
    return "messaging";
  }
  if (combined.includes("/notifications") || combined.includes("notificationcard")) {
    return "notifications";
  }
  if (
    combined.includes("/mynetwork") ||
    combined.includes("connection") ||
    combined.includes("relationships")
  ) {
    return "network";
  }
  if (
    combined.includes("/in/") ||
    combined.includes("identity/dash/profiles") ||
    combined.includes("profile")
  ) {
    return "profile";
  }
  if (
    combined.includes("/feed") ||
    combined.includes("feed/updates") ||
    combined.includes("social")
  ) {
    return "feed";
  }
  return "mixed";
}

/**
 * Fast non-cryptographic fingerprint (FNV-1a 64-bit hex) to deduplicate
 * identical payloads locally before queuing.
 */
export function fingerprintPayload(url: string, bodyText: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  const input = `${url}\0${bodyText}`;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Checks whether a JSON response string likely contains LinkedIn entities
 * worth forwarding, returning the exact rejection reason for diagnostics.
 */
export function explainEntityPayload(bodyText: string): { ok: true } | { ok: false; reason: string } {
  if (!bodyText || bodyText.length < 40) return { ok: false, reason: "too-short" };
  if (bodyText.length > 2_500_000) return { ok: false, reason: "too-large" };
  const trimmed = bodyText.trimStart();
  if (!trimmed.startsWith("{")) {
    const prefix = trimmed.slice(0, 6).replace(/[^a-zA-Z0-9<:{[\]-]/g, "_");
    return { ok: false, reason: `not-json-obj:${prefix}` };
  }
  const hasKey =
    bodyText.includes('"included"') ||
    bodyText.includes('"entityUrn"') ||
    bodyText.includes('"elements"') ||
    bodyText.includes('"data"');
  if (!hasKey) return { ok: false, reason: "no-entity-keys" };
  return { ok: true };
}

/**
 * Checks whether a JSON response string likely contains LinkedIn entities
 * worth forwarding to the PocketContext Pulse backend.
 */
export function looksLikeEntityPayload(bodyText: string): boolean {
  return explainEntityPayload(bodyText).ok;
}
