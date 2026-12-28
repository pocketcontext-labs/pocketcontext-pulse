// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractPostCommentsFromDOM,
  parseConnectedOnText,
} from "./dom";
import { shouldSkipUnchangedThread } from "./autopilot";
import {
  derivePopupControls,
  extractCleanTextWithEmoji,
  safeRuntimeMessage,
  stripLeakedIconTokens,
} from "./kit";

describe("LinkedIn Flagship HTML fixture (happy-dom)", () => {
  it("extracts post body, author, reactions, comments, and nested replies from li_post.html", () => {
    const fixturePath = path.resolve(process.cwd(), "src/__fixtures__/li_post.html");
    const html = fs.readFileSync(fixturePath, "utf8");
    const doc = new DOMParser().parseFromString(html, "text/html");

    const postUrl = "https://www.linkedin.com/posts/ada-lovelace-synth_local-first-sqlite-activity-7599000000000000001-abcd/";
    const now = Date.parse("2026-12-28T12:00:00Z");

    const res = extractPostCommentsFromDOM(doc, postUrl, () => undefined, now);

    expect(res.post).not.toBeNull();
    expect(res.post!.post_urn).toBe("urn:li:activity:7599000000000000001");
    expect(res.post!.author_public_id).toBe("ada-lovelace-synth");
    expect(res.post!.author_name).toBe("Ada Lovelace");
    expect(res.post!.text).toContain("Local-first SQLite archives keep personal knowledge fast, portable, and private.");
    expect(res.post!.text).toContain("Zero SaaS lock-in, single binary deployment");
    expect(res.post!.text).not.toContain("ic-check");
    expect(res.post!.text).not.toContain("Profile viewers");
    expect(res.post!.reactions_count).toBe(42);
    expect(res.post!.comments_count).toBe(2);
    expect(res.post!.reposts_count).toBe(7);

    expect(res.comments).toHaveLength(2);
    expect(res.comments[0].author_public_id).toBe("grace-hopper-synth");
    expect(res.comments[0].author_name).toBe("Grace Hopper");
    expect(res.comments[0].text).toContain("Single-file SQLite snapshots");

    expect(res.comments[1].author_public_id).toBe("ada-lovelace-synth");
    expect(res.comments[1].text).toContain("reproducible backups change everything");
    expect(res.comments[1].parent_author_public_id).toBe("grace-hopper-synth");
  });

  it("preserves emoji <img> alt text and strips <svg><title> leaked icon tokens", () => {
    const p = document.createElement("p");
    p.innerHTML =
      'Shipped today <img class="emoji" alt="🔥" /> · <svg><title>wds-ic-status-check</title></svg> · tail-out';
    expect(extractCleanTextWithEmoji(p)).toBe("Shipped today 🔥");
    expect(stripLeakedIconTokens("Hello · msg-dblcheck · World")).toBe("Hello · World");
  });

  it("parses numeric English and Italian Connected on dates safely via kit", () => {
    const en = parseConnectedOnText("Connected on 12/20/2026");
    expect(en.precision).toBe("day");
    expect(en.iso).toContain("2026-12-20");

    const itDate = parseConnectedOnText("Collegamento creato il 20/12/2026");
    expect(itDate.precision).toBe("day");
    expect(itDate.iso).toContain("2026-12-20");
  });

  it("wires kit safeRuntimeMessage, derivePopupControls, and shouldSkipUnchangedThread", async () => {
    const fallback = await safeRuntimeMessage(
      {
        sendMessage: () => Promise.reject(new Error("The message port closed before a response was received.")),
      },
      { type: "PULSE_GET_STATE" },
      { ok: false },
    );
    expect(fallback).toEqual({ ok: false });

    const idleSynced = derivePopupControls({
      active: true,
      autopilotRunning: false,
      skipUnchanged: false,
      queuedCount: 0,
      syncingNow: false,
      lastError: "",
    });
    expect(idleSynced.syncButtonDisabled).toBe(true);
    expect(idleSynced.syncButtonLabel).toBe("Synced");
    expect(idleSynced.primaryAutopilotLabel).toBe("Start");

    const skip = shouldSkipUnchangedThread(
      { key: "conv:1", previewHash: "abc", timeLabel: "Yesterday" },
      { fingerprint: "fp1", previewHash: "abc", timeLabel: "23:55", messageCount: 4, syncedAtMs: 1_700_000_000_000 },
      { skipUnchanged: true, nowMs: 1_700_003_600_000 },
    );
    expect(skip.skip).toBe(true);
    expect(skip.reason).toBe("unchanged-midnight-rollover");
  });
});
