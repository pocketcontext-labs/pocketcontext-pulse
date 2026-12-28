import { describe, expect, it } from "vitest";
import {
  countStructuredEntities,
  decodeSnowflakeTime,
  extractFlagshipBatch,
  parseFlightStream,
} from "./flagship";

describe("LinkedIn Flagship Web RSC Flight extractor", () => {
  it("parses JSON lines and length-prefixed multiline T chunks", () => {
    const body = "Line one of post\nLine two with emoji 🚀";
    const byteLen = new TextEncoder().encode(body).length.toString(16);
    const stream = [
      '1:I[42,["chunk.js"],"Component"]',
      `2:T${byteLen},${body}`,
      '3:{"text":"$2","ok":true}',
    ].join("\n");

    const chunks = parseFlightStream(stream);
    expect(chunks.has("1")).toBe(false);
    expect(chunks.get("2")).toBe(body);
    expect(chunks.get("3")).toEqual({ text: "$2", ok: true });
  });

  it("extracts profiles, connections, posts, organizations, and notifications from Flagship Flight streams", () => {
    const postUrn = "urn:li:activity:7538162836884172800";
    const postKeyB64 = btoa(`\x2a\x30\x23${postUrn}`);
    const stream = [
      '1:"Ada Lovelace"',
      '2:"Analytical Engine Architect at Babbage Labs"',
      '3:"Connected on December 20, 2026"',
      '4:"Building local-first knowledge tools that keep your data yours forever."',
      JSON.stringify({
        componentKey: "ConnectionCard_0-ada-lovelace",
        children: [
          ["$", "$L1", null, { children: "$1" }],
          ["$", "$L1", null, { children: "$2" }],
          ["$", "$L1", null, { children: "$3" }],
        ],
        nav: {
          $type: "proto.sdui.actions.requests.RequestedArguments",
          payload: {
            isVanityNameResolved: true,
            vanityName: "ada-lovelace",
            vieweeProfileId: "ACoAAAEX-QUBfycQhL92htT8otExample123",
          },
        },
      }).replace(/^/, "10:"),
      JSON.stringify({
        firstName: "Grace",
        lastName: "Hopper",
        nonIterableProfileId: "urn:li:fsd_profile:ACoAAABBBCCC1234567890",
        profileCanonicalUrl: "https://www.linkedin.com/in/grace-hopper",
      }).replace(/^/, "11:"),
      JSON.stringify({
        semanticId: "feed-item-1",
        item: {
          componentKey: postKeyB64,
          tracking: {
            $type: "proto.sdui.actions.core.LegacyFeedUrlTrackingData",
            isSponsored: false,
            updateUrn: postUrn,
          },
          authorNav: {
            $type: "proto.sdui.actions.requests.RequestedArguments",
            payload: {
              vanityName: "ada-lovelace",
              vieweeProfileId: "ACoAAAEX-QUBfycQhL92htT8otExample123",
            },
          },
          header: ["$", "$L2", null, { children: ["$1", "$2"] }],
          commentary: {
            componentKey: "expandedABC123FeedType_MAIN",
            children: "$4",
          },
          counts: ["42 reactions", "7 comments", "3 reposts"],
        },
      }).replace(/^/, "12:"),
      JSON.stringify({
        orgLink: "https://www.linkedin.com/company/babbage-labs/",
        entityUrn: "urn:li:organization:123456",
      }).replace(/^/, "13:"),
    ].join("\n");

    const batch = extractFlagshipBatch(
      stream,
      "https://www.linkedin.com/flagship-web/feed/",
      "https://www.linkedin.com/feed/",
    );

    expect(countStructuredEntities(batch)).toBeGreaterThanOrEqual(4);

    // Connection
    expect(batch.connections).toHaveLength(1);
    expect(batch.connections[0].profile_public_id).toBe("ada-lovelace");
    expect(batch.connections[0].profile_urn).toBe("urn:li:fsd_profile:ACoAAAEX-QUBfycQhL92htT8otExample123");
    expect(batch.connections[0].profile_name).toBe("Ada Lovelace");
    expect(batch.connections[0].headline).toBe("Analytical Engine Architect at Babbage Labs");
    expect(batch.connections[0].connected_precision).toBe("day");

    // Profiles (Ada + Grace)
    const grace = batch.profiles.find((p) => p.public_id === "grace-hopper");
    expect(grace?.full_name).toBe("Grace Hopper");
    expect(grace?.member_urn).toBe("urn:li:fsd_profile:ACoAAABBBCCC1234567890");

    // Post
    expect(batch.posts).toHaveLength(1);
    expect(batch.posts[0].post_urn).toBe(postUrn);
    expect(batch.posts[0].text).toContain("Building local-first knowledge tools");
    expect(batch.posts[0].author_public_id).toBe("ada-lovelace");
    expect(batch.posts[0].reactions_count).toBe(42);
    expect(batch.posts[0].comments_count).toBe(7);
    expect(batch.posts[0].reposts_count).toBe(3);
    expect(batch.posts[0].is_sponsored).toBe(false);
    expect(batch.posts[0].published_at).toBe(decodeSnowflakeTime(postUrn));

    // Organization
    expect(batch.organizations.some((o) => o.slug === "babbage-labs")).toBe(true);
  });

  it("extracts notifications from /flagship-web/notifications/", () => {
    const stream = [
      JSON.stringify({
        $type: "proto.sdui.components.core.text.TextModel",
        text: "Ada Lovelace commented on your post about PocketContext Pulse.",
      }).replace(/^/, "1:"),
      JSON.stringify({
        notificationType: "COMMENT_ON_UPDATE",
        groupBy: "urn:li:activity:7538162836884172800",
      }).replace(/^/, "2:"),
    ].join("\n");

    const batch = extractFlagshipBatch(
      stream,
      "https://www.linkedin.com/flagship-web/notifications/",
      "https://www.linkedin.com/notifications/",
    );
    expect(batch.notifications.length).toBeGreaterThanOrEqual(1);
    expect(batch.notifications.some((n) => n.text.includes("Ada Lovelace commented"))).toBe(true);
  });

  it("extracts owner creator posts with impressions from /creator/grow/manage-content/posts/ Flight streams", () => {
    const postUrn = "urn:li:activity:7540000000000000123";
    // Simulate split 4KB __como_rehydration__ chunks concatenated with "" (no mid-string newline).
    const chunkA = '1:"Why single-binary SQLite apps beat microservice sprawl."\n2:"3,850 impr';
    const chunkB = 'essions"\n3:"92 reactions"\n4:"18 comments"\n5:"11 reposts"\n';
    const rowChunk =
      "10:" +
      JSON.stringify({
        componentKey: "CreatorPostRow_0",
        nav: {
          $type: "proto.sdui.actions.requests.RequestedArguments",
          payload: {
            activityUrn: "urn%3Ali%3Aactivity%3A7540000000000000123",
          },
        },
        children: ["$1", "$2", "$3", "$4", "$5"],
      }) +
      "\n";

    const batch = extractFlagshipBatch(
      chunkA + chunkB + rowChunk,
      "ssr://flagship/creator/grow/manage-content/posts/",
      "https://www.linkedin.com/creator/grow/manage-content/posts/",
    );
    expect(batch.posts).toHaveLength(1);
    expect(batch.posts[0].post_urn).toBe(postUrn);
    expect(batch.posts[0].is_mine).toBe(true);
    expect(batch.posts[0].impressions_count).toBe(3850);
    expect(batch.posts[0].reactions_count).toBe(92);
    expect(batch.posts[0].comments_count).toBe(18);
    expect(batch.posts[0].reposts_count).toBe(11);
    expect(batch.posts[0].text).toContain("single-binary SQLite");
  });
});
