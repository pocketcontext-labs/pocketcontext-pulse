import { describe, expect, it } from "vitest";
import {
  extractConnectionsFromDOM,
  extractFeedPostsFromDOM,
  extractNotificationsFromDOM,
  extractProfileFromDOM,
  parseConnectedOnText,
  parseConnectionDegree,
  parseFollowerCount,
  parseRelativeTime,
} from "./dom";
import { parseRoleFromHeadline } from "./flagship";

interface FakeEl {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: FakeEl[];
  parentElement: FakeEl | null;
  getAttribute(name: string): string | null;
  querySelector(sel: string): FakeEl | null;
  querySelectorAll(sel: string): FakeEl[];
  closest(sel: string): FakeEl | null;
  contains(node: FakeEl | null): boolean;
  readonly textContent: string;
}

function el(tag: string, attrs: Record<string, string> = {}, children: Array<FakeEl | string> = []): FakeEl {
  const node: FakeEl = {
    tag: tag.toLowerCase(),
    attrs,
    text: "",
    children: [],
    parentElement: null,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    get textContent(): string {
      if (this.children.length === 0) return this.text;
      return this.children.map((c) => c.textContent).join("\n");
    },
    querySelector(sel: string) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel: string) {
      const selectors = sel.split(",").map((s) => s.trim());
      const out: FakeEl[] = [];
      const matches = (n: FakeEl) =>
        selectors.some((s) => {
          if (s === 'a[href*="/in/"]') {
            return n.tag === "a" && (n.attrs.href || "").includes("/in/");
          }
          if (s === 'a[href*="/company/"]') {
            return n.tag === "a" && (n.attrs.href || "").includes("/company/");
          }
          if (s === 'a[href*="/feed/update/"]' || s === 'a[href*="urn:li:"]') {
            return n.tag === "a" && ((n.attrs.href || "").includes("/feed/update/") || (n.attrs.href || "").includes("urn:li:"));
          }
          if (s === "a[href]") {
            return n.tag === "a" && Boolean(n.attrs.href);
          }
          if (s === '[data-urn*="urn:li:activity:"]') {
            return (n.attrs["data-urn"] || "").includes("urn:li:activity:");
          }
          if (s === '[aria-label*="unread" i]') {
            return (n.attrs["aria-label"] || "").toLowerCase().includes("unread");
          }
          return n.tag === s.toLowerCase();
        });
      const walk = (n: FakeEl) => {
        for (const c of n.children) {
          if (matches(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    closest(sel: string) {
      let cur: FakeEl | null = this;
      while (cur) {
        if (cur.tag === sel.toLowerCase()) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    contains(target: FakeEl | null) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
  };

  for (const ch of children) {
    if (typeof ch === "string") {
      const textSpan = el("span");
      textSpan.text = ch;
      textSpan.parentElement = node;
      node.children.push(textSpan);
    } else {
      ch.parentElement = node;
      node.children.push(ch);
    }
  }
  return node;
}

describe("Passive LinkedIn DOM extractor", () => {
  it("parses role from headline, follower counts, degrees, and English/Italian connection dates", () => {
    expect(parseRoleFromHeadline("Founder at PocketContext | Building local-first tools")).toEqual({
      title: "Founder",
      company: "PocketContext",
    });
    expect(parseRoleFromHeadline("Staff Engineer @ Stripe")).toEqual({
      title: "Staff Engineer",
      company: "Stripe",
    });
    expect(parseFollowerCount("4,521 followers")).toBe(4521);
    expect(parseFollowerCount("12.5K followers")).toBe(12500);
    expect(parseConnectionDegree("Ada Lovelace · 1st")).toBe("1st");
    expect(parseConnectionDegree("Mario Rossi · 2°")).toBe("2nd");
    expect(parseConnectedOnText("Connected on December 20, 2026").precision).toBe("day");
    expect(parseConnectedOnText("Collegamento creato il 20 dic 2026").precision).toBe("day");
  });

  it("extracts a full profile from /in/<slug>/ DOM merged with Flight URN cache", () => {
    const main = el("main", {}, [
      el("section", {}, [
        el("img", {
          src: "https://media.licdn.com/dms/image/v2/profile-displayphoto-shrink_400_400/ada.jpg",
          alt: "Ada Lovelace",
        }),
        el("h1", {}, ["Ada Lovelace"]),
        el("span", {}, ["· 1st"]),
        el("div", {}, ["Founder at Analytical Engine Labs | Computing pioneer"]),
        el("div", {}, ["London, England, United Kingdom"]),
        el("a", {}, ["Contact info"]),
        el("span", {}, ["3,450 followers"]),
      ]),
      el("section", {}, [
        el("h2", {}, ["About"]),
        el("p", {}, ["Designing general-purpose computing machines and symbolic algorithms. …see more"]),
      ]),
      el("section", {}, [
        el("h2", {}, ["Experience"]),
        el("div", {}, [
          el("span", {}, ["Chief Scientist"]),
          el("span", {}, ["Analytical Engine Labs · Full-time"]),
          el("span", {}, ["Jan 2024 - Present · 2 yrs"]),
        ]),
      ]),
    ]);
    const doc = {
      title: "(2) Ada Lovelace | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : null),
    } as unknown as Document;

    const prof = extractProfileFromDOM(
      doc,
      "https://www.linkedin.com/in/ada-lovelace/",
      (slug) =>
        slug === "ada-lovelace"
          ? { member_urn: "urn:li:fsd_profile:ACoAAADA1234567890", first_name: "Ada", last_name: "Lovelace" }
          : undefined,
    );

    expect(prof).not.toBeNull();
    expect(prof?.detail_level).toBe("full");
    expect(prof?.public_id).toBe("ada-lovelace");
    expect(prof?.member_urn).toBe("urn:li:fsd_profile:ACoAAADA1234567890");
    expect(prof?.full_name).toBe("Ada Lovelace");
    expect(prof?.headline).toBe("Founder at Analytical Engine Labs | Computing pioneer");
    expect(prof?.location).toBe("London, England, United Kingdom");
    expect(prof?.about).toBe("Designing general-purpose computing machines and symbolic algorithms.");
    expect(prof?.current_title).toBe("Chief Scientist");
    expect(prof?.current_company).toBe("Analytical Engine Labs");
    expect(prof?.follower_count).toBe(3450);
    expect(prof?.connection_degree).toBe("1st");
    expect(prof?.avatar_url).toContain("profile-displayphoto");
  });

  it("extracts rich connection cards with full name, headline, date, and cached URN from Connections DOM", () => {
    const main = el("main", {}, [
      el("div", {}, [
        el("div", {}, [
          el("img", {
            src: "https://media.licdn.com/dms/image/v2/profile-displayphoto-shrink_200_200/grace.jpg",
            alt: "Grace Hopper",
          }),
          el("a", { href: "https://www.linkedin.com/in/grace-hopper/" }, ["Grace Hopper"]),
          el("p", {}, ["Compiler Architect at Navy Labs"]),
          el("p", {}, ["Connected on Dec 15, 2026"]),
          el("button", {}, ["Message"]),
        ]),
        el("div", {}, [
          el("a", { href: "https://www.linkedin.com/in/alan-turing/" }, ["Alan Turing"]),
          el("p", {}, ["Researcher @ Bletchley Park"]),
          el("p", {}, ["Connected on Nov 3, 2026"]),
          el("button", {}, ["Message"]),
        ]),
      ]),
    ]);
    const doc = {
      title: "Connections | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : null),
    } as unknown as Document;

    const res = extractConnectionsFromDOM(
      doc,
      "https://www.linkedin.com/mynetwork/invite-connect/connections/",
      (slug) => (slug === "grace-hopper" ? { member_urn: "urn:li:fsd_profile:ACoAAGRACE123" } : undefined),
    );

    expect(res.connections).toHaveLength(2);
    expect(res.connections[0].profile_public_id).toBe("grace-hopper");
    expect(res.connections[0].profile_urn).toBe("urn:li:fsd_profile:ACoAAGRACE123");
    expect(res.connections[0].profile_name).toBe("Grace Hopper");
    expect(res.connections[0].headline).toBe("Compiler Architect at Navy Labs");
    expect(res.connections[0].current_company).toBe("Navy Labs");
    expect(res.connections[0].current_title).toBe("Compiler Architect");
    expect(res.connections[0].connected_precision).toBe("day");

    expect(res.profiles[0].full_name).toBe("Grace Hopper");
    expect(res.profiles[0].avatar_url).toContain("grace.jpg");
    expect(res.profiles[1].full_name).toBe("Alan Turing");
    expect(res.profiles[1].current_company).toBe("Bletchley Park");
  });

  it("extracts rich LinkedIn-style notification cards with quotes, counts, URLs, unread state, and relative time", () => {
    const now = Date.parse("2026-12-27T12:30:00Z");
    expect(parseRelativeTime("24m", now)).toBe("2026-12-27T12:06:00.000Z");
    expect(parseRelativeTime("2h", now)).toBe("2026-12-27T10:30:00.000Z");

    const main = el("main", {}, [
      el("article", { class: "nt-card nt-card--unread" }, [
        el("a", { href: "https://www.linkedin.com/feed/update/urn:li:activity:7542374267737423872/?trackingId=abc" }, [
          "Vakeesh M commented on your post.",
          "Builder makes sense to me, Alberto. Whoever ships it, the agent still runs code.",
          'Yesterday we deleted the word "Developer" from our entire codebase.',
          "17 reactions · 32 comments",
        ]),
        el("span", {}, ["24m"]),
      ]),
    ]);
    const doc = {
      title: "Notifications | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : null),
    } as unknown as Document;

    const notifs = extractNotificationsFromDOM(doc, "https://www.linkedin.com/notifications/", () => undefined, now);
    expect(notifs).toHaveLength(1);
    expect(notifs[0].kind).toBe("comment");
    expect(notifs[0].actor_name).toBe("Vakeesh M");
    expect(notifs[0].is_read).toBe(false);
    expect(notifs[0].occurred_at).toBe("2026-12-27T12:06:00.000Z");
    expect(notifs[0].target_url).toBe("https://www.linkedin.com/feed/update/urn:li:activity:7542374267737423872/");
    expect(notifs[0].text).toContain("Vakeesh M commented on your post.");
    expect(notifs[0].text).toContain("> Builder makes sense to me");
    expect(notifs[0].text).toContain('> Yesterday we deleted the word "Developer"');
    expect(notifs[0].text).toContain("· 17 reactions · 32 comments");
  });

  it("extracts feed posts with author, text, and engagement counts from /feed/ DOM", () => {
    const postUrn = "urn:li:activity:7538162836884172800";
    const main = el("main", {}, [
      el("article", { "data-urn": postUrn }, [
        el("a", { href: "https://www.linkedin.com/in/alberto-miorin/" }, ["Alberto Miorin"]),
        el("span", {}, ["Founder at PocketContext"]),
        el("span", {}, ["2h"]),
        el("p", {}, ["Own your infrastructure. Own your data. Let the AI handle the chores."]),
        el("span", {}, ["42 reactions · 12 comments · 5 reposts"]),
        el("button", {}, ["Like"]),
        el("button", {}, ["Comment"]),
      ]),
    ]);
    const doc = {
      title: "Feed | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : null),
    } as unknown as Document;

    const res = extractFeedPostsFromDOM(doc, "https://www.linkedin.com/feed/");
    expect(res.posts).toHaveLength(1);
    expect(res.posts[0].post_urn).toBe(postUrn);
    expect(res.posts[0].author_name).toBe("Alberto Miorin");
    expect(res.posts[0].author_public_id).toBe("alberto-miorin");
    expect(res.posts[0].text).toContain("Own your infrastructure");
    expect(res.posts[0].reactions_count).toBe(42);
    expect(res.posts[0].comments_count).toBe(12);
    expect(res.posts[0].reposts_count).toBe(5);
  });
});
