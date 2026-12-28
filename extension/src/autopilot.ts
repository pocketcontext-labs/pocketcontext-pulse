// Pure state definitions, URL safety validators, and rate-limit circuit breakers
// for the opt-in PocketContext Pulse Autopilot (simple ON/OFF).

import {
  shouldSkipUnchangedThread,
  type LiveThreadSummary,
  type TrackedThreadWatermark,
} from "./kit";

export { shouldSkipUnchangedThread, type LiveThreadSummary, type TrackedThreadWatermark };

export type EnrichmentKind = "profiles" | "conversations" | "posts" | "organizations" | "follows";

export const ALL_ENRICHMENT_KINDS: EnrichmentKind[] = [
  "profiles",
  "conversations",
  "posts",
  "organizations",
  "follows",
];

export type AutopilotStatus = "idle" | "running" | "blocked";

export interface EnrichmentItem {
  key: string;
  kind: EnrichmentKind;
  url: string;
  priority: number;
}

export interface AutopilotConfig {
  settleMs: number;
  kinds: Record<EnrichmentKind, boolean>;
  includeMissingAvatars: boolean;
}

export interface AutopilotState {
  status: AutopilotStatus;
  dayKey: string;
  visitedToday: number;
  tabId: number | null;
  tabOwnedByAutopilot?: boolean;
  currentItem: EnrichmentItem | null;
  queue: EnrichmentItem[];
  serverCounts: Record<EnrichmentKind, number>;
  lastVisitedPath?: string;
  lastActionAt: string;
  lastMessage: string;
  blockedReason: string;
}

export type AttemptedMap = Record<string, number>;

export const DEFAULT_ATTEMPTED_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function defaultAutopilotConfig(): AutopilotConfig {
  return {
    settleMs: 1_800,
    kinds: {
      profiles: true,
      conversations: true,
      posts: true,
      organizations: true,
      follows: true,
    },
    includeMissingAvatars: false,
  };
}

export function defaultAutopilotState(dayKey: string): AutopilotState {
  return {
    status: "idle",
    dayKey,
    visitedToday: 0,
    tabId: null,
    tabOwnedByAutopilot: false,
    currentItem: null,
    queue: [],
    serverCounts: {
      profiles: 0,
      conversations: 0,
      posts: 0,
      organizations: 0,
      follows: 0,
    },
    lastVisitedPath: "",
    lastActionAt: "",
    lastMessage: "Idle. Click Start to visit missing items until you Stop.",
    blockedReason: "",
  };
}

export function selectedKindsList(cfg: AutopilotConfig): EnrichmentKind[] {
  return ALL_ENRICHMENT_KINDS.filter((k) => Boolean(cfg.kinds[k]));
}

export function isRateLimitHTTPStatus(status: number): boolean {
  return status === 429 || status === 999;
}

const BLOCKED_PATH_PREFIXES = [
  "/checkpoint",
  "/authwall",
  "/login",
  "/uas/login",
  "/uas/consumer-email-challenge",
  "/challenge/",
  "/security/challenge",
  "/signup",
];

/**
 * Returns a human-readable circuit-breaker reason if LinkedIn redirected the
 * tab to a login, authwall, or security checkpoint page; otherwise null.
 */
export function isBlockedLinkedInURL(rawUrl: string): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (!host.endsWith("linkedin.com")) {
      return null;
    }
    const lowPath = u.pathname.toLowerCase();
    for (const prefix of BLOCKED_PATH_PREFIXES) {
      if (lowPath.startsWith(prefix)) {
        return `Circuit breaker: LinkedIn redirected to ${prefix}`;
      }
    }
    return null;
  } catch {
    return null;
  }
}

const ALLOWED_ENRICHMENT_PREFIXES = [
  "/in/",
  "/messaging/thread/",
  "/feed/update/",
  "/posts/",
  "/pulse/",
  "/company/",
  "/school/",
];

const ALLOWED_EXACT_ENRICHMENT_PATHS = new Set([
  "/creator/grow/manage-content/posts/",
  "/mynetwork/network-manager/people-follow/followers/",
  "/mynetwork/network-manager/people-follow/following/",
]);

/**
 * Validates that an enrichment target URL is strictly a safe, canonical,
 * read-only LinkedIn page belonging to one of the supported entity surfaces
 * (no query string, hash, credentials, custom port, or traversal segments).
 */
export function isSafeEnrichmentURL(rawUrl: string): boolean {
  if (!rawUrl || /[\r\n\t\\]/.test(rawUrl)) return false;
  if (rawUrl.includes("..") || /%2e%2e/i.test(rawUrl)) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    if (u.username !== "" || u.password !== "" || u.port !== "") return false;
    if (u.search !== "" || u.hash !== "") return false;
    const host = u.hostname.toLowerCase();
    if (host !== "www.linkedin.com" && host !== "linkedin.com") return false;
    if (isBlockedLinkedInURL(rawUrl)) return false;
    const lowPath = u.pathname.toLowerCase();
    const normPath = lowPath.endsWith("/") ? lowPath : `${lowPath}/`;
    if (ALLOWED_EXACT_ENRICHMENT_PATHS.has(normPath)) {
      return true;
    }
    for (const prefix of ALLOWED_ENRICHMENT_PREFIXES) {
      if (lowPath.startsWith(prefix)) {
        const rest = u.pathname.slice(prefix.length).replace(/^\/+|\/+$/g, "");
        return rest.length > 0;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function pruneAttempted(
  attempted: AttemptedMap,
  nowMs: number,
  ttlMs: number = DEFAULT_ATTEMPTED_TTL_MS,
): AttemptedMap {
  const out: AttemptedMap = {};
  for (const [k, ts] of Object.entries(attempted || {})) {
    if (typeof ts === "number" && nowMs - ts < ttlMs) {
      out[k] = ts;
    }
  }
  return out;
}

export function filterUnattempted(
  items: EnrichmentItem[],
  attempted: AttemptedMap,
  nowMs: number,
  ttlMs: number = DEFAULT_ATTEMPTED_TTL_MS,
): EnrichmentItem[] {
  const seen = new Set<string>();
  const out: EnrichmentItem[] = [];
  for (const item of items) {
    if (!item || !item.key || !isSafeEnrichmentURL(item.url)) continue;
    if (seen.has(item.url)) continue;
    const prevTs = attempted[item.key] ?? attempted[item.url];
    if (typeof prevTs === "number" && nowMs - prevTs < ttlMs) continue;
    seen.add(item.url);
    out.push(item);
  }
  return out;
}

export function sanitizeAutopilotConfig(partial: Partial<AutopilotConfig>, base: AutopilotConfig): AutopilotConfig {
  return {
    settleMs:
      typeof partial.settleMs === "number" && Number.isFinite(partial.settleMs)
        ? Math.min(20_000, Math.max(800, Math.floor(partial.settleMs)))
        : base.settleMs,
    kinds: {
      ...base.kinds,
      ...(partial.kinds || {}),
    },
    includeMissingAvatars:
      typeof partial.includeMissingAvatars === "boolean"
        ? partial.includeMissingAvatars
        : base.includeMissingAvatars,
  };
}
