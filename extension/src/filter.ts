export type PulseSurface =
  | "feed"
  | "profile"
  | "network"
  | "messaging"
  | "notifications"
  | "mixed";

export interface CapturedVoyagerItem {
  url: string;
  page_url: string;
  captured_at: string;
  surface: PulseSurface;
  fingerprint: string;
  body_text: string;
}

const IGNORED_PATH_PARTS = [
  "/li/track",
  "/realtime",
  "/voyager/api/voyagerfeeddashbadge",
  "/voyager/api/messaging/presence",
  "/voyager/api/voyagermessagingdashpresence",
  "/voyager/api/typeahead",
  "/voyager/api/platformtelemetry",
  "/voyager/api/growth/track",
  "/voyager/api/voyagerads",
  "badgecount",
  "telemetry",
  "trackingevents",
  "eventtracking",
];

/**
 * Returns true if the URL is a LinkedIn Voyager API endpoint likely to carry
 * useful entities (profiles, connections, feed updates, comments, messages, notifications).
 */
export function isRelevantVoyagerURL(rawUrl: string): boolean {
  if (!rawUrl) return false;
  const lower = rawUrl.toLowerCase();
  if (!lower.includes("/voyager/api/")) return false;
  for (const part of IGNORED_PATH_PARTS) {
    if (lower.includes(part)) return false;
  }
  return true;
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
 * worth forwarding to the PocketContext Pulse backend.
 */
export function looksLikeEntityPayload(bodyText: string): boolean {
  if (!bodyText || bodyText.length < 40 || bodyText.length > 2_500_000) return false;
  const trimmed = bodyText.trimStart();
  if (!trimmed.startsWith("{")) return false;
  return (
    bodyText.includes('"included"') ||
    bodyText.includes('"entityUrn"') ||
    bodyText.includes('"elements"') ||
    bodyText.includes('"data"')
  );
}
