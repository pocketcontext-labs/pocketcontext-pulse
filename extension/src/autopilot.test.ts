import { describe, expect, it } from "vitest";
import {
  defaultAutopilotConfig,
  filterUnattempted,
  isBlockedLinkedInURL,
  isRateLimitHTTPStatus,
  isSafeEnrichmentURL,
  pruneAttempted,
  sanitizeAutopilotConfig,
  selectedKindsList,
  type EnrichmentItem,
} from "./autopilot";

describe("autopilot helpers", () => {
  it("detects LinkedIn checkpoint, authwall, and login redirects", () => {
    expect(isBlockedLinkedInURL("https://www.linkedin.com/checkpoint/challenge/AgE123")).toContain("/checkpoint");
    expect(isBlockedLinkedInURL("https://www.linkedin.com/authwall?trk=foo")).toContain("/authwall");
    expect(isBlockedLinkedInURL("https://www.linkedin.com/login?fromSignIn=true")).toContain("/login");
    expect(isBlockedLinkedInURL("https://www.linkedin.com/uas/login")).toContain("/uas/login");
    expect(isBlockedLinkedInURL("https://www.linkedin.com/in/ada-lovelace/")).toBeNull();
    expect(isBlockedLinkedInURL("https://example.com/checkpoint")).toBeNull();
  });

  it("only permits safe read-only LinkedIn enrichment URLs", () => {
    expect(isSafeEnrichmentURL("https://www.linkedin.com/in/ada-lovelace/")).toBe(true);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/in/jos%C3%A9-p%C3%A9rez/")).toBe(true);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/messaging/thread/2-abc==/")).toBe(true);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/feed/update/urn:li:activity:123/")).toBe(true);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/company/acme/")).toBe(true);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/school/mit/")).toBe(true);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/creator/grow/manage-content/posts/")).toBe(true);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/mynetwork/network-manager/people-follow/followers/")).toBe(true);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/mynetwork/network-manager/people-follow/following/")).toBe(true);

    expect(isSafeEnrichmentURL("https://www.linkedin.com/in/")).toBe(false);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/company/")).toBe(false);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/in/ada/?trk=foo")).toBe(false);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/in/ada/#hash")).toBe(false);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/in/foo/../../settings/")).toBe(false);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/feed/update/%2e%2e/checkpoint/")).toBe(false);
    expect(isSafeEnrichmentURL("https://user@www.linkedin.com/in/ada/")).toBe(false);
    expect(isSafeEnrichmentURL("https://www.linkedin.com:8443/in/ada/")).toBe(false);
    expect(isSafeEnrichmentURL("https://evil.example.com/in/ada-lovelace/")).toBe(false);
    expect(isSafeEnrichmentURL("http://www.linkedin.com/in/ada-lovelace/")).toBe(false);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/checkpoint/lg/login")).toBe(false);
    expect(isSafeEnrichmentURL("https://www.linkedin.com/settings/")).toBe(false);
    expect(isSafeEnrichmentURL("javascript:alert(1)")).toBe(false);
  });

  it("flags HTTP 429 and 999 as rate-limit circuit breaker triggers", () => {
    expect(isRateLimitHTTPStatus(429)).toBe(true);
    expect(isRateLimitHTTPStatus(999)).toBe(true);
    expect(isRateLimitHTTPStatus(200)).toBe(false);
    expect(isRateLimitHTTPStatus(404)).toBe(false);
  });

  it("filters already-attempted and duplicate URLs with TTL expiry", () => {
    const now = 1_700_000_000_000;
    const items: EnrichmentItem[] = [
      { key: "profile:ada", kind: "profiles", url: "https://www.linkedin.com/in/ada/", priority: 100 },
      { key: "profile:grace", kind: "profiles", url: "https://www.linkedin.com/in/grace/", priority: 90 },
      { key: "profile:grace-dup", kind: "profiles", url: "https://www.linkedin.com/in/grace/", priority: 80 },
      { key: "org:bad", kind: "organizations", url: "https://evil.test/company/x/", priority: 60 },
      { key: "org:old", kind: "organizations", url: "https://www.linkedin.com/company/old/", priority: 60 },
    ];
    const attempted = {
      "profile:ada": now - 1000, // recent -> skip
      "org:old": now - 10 * 24 * 60 * 60 * 1000, // expired (> 7d) -> include again
    };
    const filtered = filterUnattempted(items, attempted, now);
    expect(filtered.map((x) => x.key)).toEqual(["profile:grace", "org:old"]);

    const pruned = pruneAttempted(attempted, now);
    expect(Object.keys(pruned)).toEqual(["profile:ada"]);
  });

  it("sanitizes autopilot config bounds and reports selected kinds", () => {
    const base = defaultAutopilotConfig();
    const next = sanitizeAutopilotConfig(
      { settleMs: 100, kinds: { ...base.kinds, posts: false }, includeMissingAvatars: true },
      base,
    );
    expect(next.settleMs).toBe(800);
    expect(next.includeMissingAvatars).toBe(true);
    expect(selectedKindsList(next)).toEqual(["profiles", "conversations", "organizations", "follows"]);
  });
});
