import { describe, expect, it } from "vitest";
import {
  classifySurface,
  fingerprintPayload,
  isRelevantVoyagerURL,
  looksLikeEntityPayload,
} from "./filter";

describe("Pulse Chrome extension filter", () => {
  it("accepts LinkedIn Voyager API URLs and drops telemetry/ads", () => {
    expect(isRelevantVoyagerURL("https://www.linkedin.com/voyager/api/graphql?queryId=voyagerFeedDashMainFeed")).toBe(true);
    expect(isRelevantVoyagerURL("https://www.linkedin.com/voyager/api/identity/dash/profiles?q=memberIdentity")).toBe(true);
    expect(isRelevantVoyagerURL("https://www.linkedin.com/voyager/api/relationships/dash/connections")).toBe(true);
    expect(isRelevantVoyagerURL("https://www.linkedin.com/voyager/api/messaging/conversations")).toBe(true);
    expect(isRelevantVoyagerURL("https://www.linkedin.com/voyager/api/voyagerMessagingGraphQL/graphql?queryId=messengerThreads.abc")).toBe(true);

    expect(isRelevantVoyagerURL("https://www.linkedin.com/li/track")).toBe(false);
    expect(isRelevantVoyagerURL("https://www.linkedin.com/voyager/api/platformTelemetry/events")).toBe(false);
    expect(isRelevantVoyagerURL("https://www.linkedin.com/voyager/api/messaging/presence")).toBe(false);
    expect(isRelevantVoyagerURL("https://www.linkedin.com/voyager/api/voyagerAdsDash/ads")).toBe(false);
    expect(isRelevantVoyagerURL("https://example.com/api/feed")).toBe(false);
  });

  it("classifies surfaces accurately", () => {
    expect(classifySurface("https://www.linkedin.com/feed/", "/voyager/api/graphql")).toBe("feed");
    expect(classifySurface("https://www.linkedin.com/in/ada-lovelace/", "/voyager/api/graphql")).toBe("profile");
    expect(classifySurface("https://www.linkedin.com/mynetwork/invite-connect/connections/", "/voyager/api/graphql")).toBe("network");
    expect(classifySurface("https://www.linkedin.com/messaging/thread/2-abc/", "/voyager/api/graphql")).toBe("messaging");
    expect(classifySurface("https://www.linkedin.com/notifications/", "/voyager/api/graphql")).toBe("notifications");
  });

  it("validates entity payloads and produces stable fingerprints", () => {
    const sample = '{"included":[{"entityUrn":"urn:li:fsd_profile:123","firstName":"Ada"}]}';
    expect(looksLikeEntityPayload(sample)).toBe(true);
    expect(looksLikeEntityPayload('{"ok":true}')).toBe(false);
    expect(looksLikeEntityPayload("<html>not json</html>")).toBe(false);

    const fp1 = fingerprintPayload("https://www.linkedin.com/voyager/api/graphql", sample);
    const fp2 = fingerprintPayload("https://www.linkedin.com/voyager/api/graphql", sample);
    const fp3 = fingerprintPayload("https://www.linkedin.com/voyager/api/graphql", sample + " ");
    expect(fp1).toBe(fp2);
    expect(fp1).not.toBe(fp3);
  });
});
