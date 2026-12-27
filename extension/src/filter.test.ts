import { describe, expect, it } from "vitest";
import {
  classifySurface,
  explainEntityPayload,
  explainVoyagerURL,
  fingerprintPayload,
  isFlagshipWebURL,
  isRelevantVoyagerURL,
  looksLikeEntityPayload,
  probeBodyStructure,
  sanitizeUrlForDiagnostics,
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
    expect(isRelevantVoyagerURL("https://www.linkedin.com/voyager/api/messaging/dash/presenceStatuses")).toBe(false);
    expect(isRelevantVoyagerURL("https://www.linkedin.com/voyager/api/graphql?queryId=voyagerMessagingDashMessagingSettings.abc")).toBe(false);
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

  it("sanitizes diagnostic URLs and explains rejections without leaking PII", () => {
    expect(sanitizeUrlForDiagnostics("https://www.linkedin.com/in/ada-lovelace/details/experience/")).toBe(
      "/in/<redacted>/details/experience/",
    );
    expect(
      sanitizeUrlForDiagnostics(
        "https://www.linkedin.com/voyager/api/graphql?variables=(profileUrn:urn%3Ali%3Afsd_profile%3A123)&queryId=voyagerFeedDashMainFeed.abc",
      ),
    ).toBe("/voyager/api/graphql?queryId=voyagerFeedDashMainFeed.abc");
    expect(explainVoyagerURL("https://www.linkedin.com/flagship-web/rsc-action/actions/pagination")).toEqual({
      ok: false,
      reason: "non-voyager",
    });
    expect(explainEntityPayload("1:I[1234,[]]")).toEqual({
      ok: false,
      reason: "too-short",
    });
    expect(explainEntityPayload("1:I[1234,[\"foo\",\"bar\",\"baz\",\"qux\",\"quux\",\"corge\"]]")).toEqual({
      ok: false,
      reason: "not-json-obj:1:I[12",
    });
    expect(isFlagshipWebURL("https://www.linkedin.com/flagship-web/rsc-action/actions/pagination")).toBe(true);
    expect(isFlagshipWebURL("https://www.linkedin.com/flagship-web/rsc-action/actions/app-config")).toBe(false);
    const probe = probeBodyStructure('0:I[12,[]]\n1:{"componentKey":"abc","urn":"urn:li:activity:7123456"}');
    expect(probe.isText).toBe(true);
    expect(probe.lineCount).toBe(2);
    expect(probe.urnCounts["urn:li:activity:"]).toBe(1);
    expect(probe.keyCounts['"componentKey"']).toBe(1);
  });
});
