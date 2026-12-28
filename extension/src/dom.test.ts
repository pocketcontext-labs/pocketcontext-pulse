import { describe, expect, it } from "vitest";
import {
  extractCatchupEventsFromDOM,
  extractCompanySearchResultsFromDOM,
  extractConnectionsFromDOM,
  extractCreatorPostsFromDOM,
  extractFeedPostsFromDOM,
  extractNotificationsFromDOM,
  extractOrganizationFromDOM,
  extractPostCommentsFromDOM,
  extractProfileDetailsExperienceFromDOM,
  extractProfileFromDOM,
  extractStructuredBatchFromDOM,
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
          if (s === '[data-id^="urn:li:comment:"]') {
            return (n.attrs["data-id"] || "").startsWith("urn:li:comment:");
          }
          if (s === "article.comments-comment-entity") {
            return n.tag === "article" && (n.attrs.class || "").includes("comments-comment-entity");
          }
          if (s === '[data-urn*="urn:li:share:"]' || s === '[data-urn*="urn:li:ugcPost:"]') {
            return (n.attrs["data-urn"] || "").includes("urn:li:share:") || (n.attrs["data-urn"] || "").includes("urn:li:ugcPost:");
          }
          if (s === 'a[href*="/analytics/post-summary/"]' || s === 'a[href*="/analytics/"]') {
            return n.tag === "a" && (n.attrs.href || "").includes("/analytics/");
          }
          if (s === "[componentkey]") {
            return Boolean(n.attrs.componentkey);
          }
          if (s === 'a[href*="/posts/"]') {
            return n.tag === "a" && (n.attrs.href || "").includes("/posts/");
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

  it("extracts rich LinkedIn-style notification cards with quotes, counts, URLs, and relative time", () => {
    const now = Date.parse("2026-12-27T12:30:00Z");
    expect(parseRelativeTime("24m", now)).toBe("2026-12-27T12:06:00.000Z");
    expect(parseRelativeTime("2h", now)).toBe("2026-12-27T10:30:00.000Z");

    const main = el("main", {}, [
      el("article", { class: "nt-card" }, [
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

  it("marks own posts on /recent-activity/ with is_mine and impressions_count", () => {
    const postUrn = "urn:li:activity:7539162836884172800";
    const main = el("main", {}, [
      el("article", { "data-urn": postUrn }, [
        el("a", { href: "https://www.linkedin.com/in/alberto-miorin/" }, ["Alberto Miorin"]),
        el("span", {}, ["Founder at PocketContext"]),
        el("span", {}, ["1d"]),
        el("p", {}, ["Shipping PocketContext Pulse with local-first LinkedIn analytics."]),
        el("span", {}, ["54 reactions · 9 comments · 4 reposts"]),
        el("a", { href: `https://www.linkedin.com/analytics/post-summary/${postUrn}/` }, ["2,450 impressions · View analytics"]),
      ]),
    ]);
    const doc = {
      title: "Activity | Alberto Miorin | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : null),
    } as unknown as Document;

    const res = extractFeedPostsFromDOM(doc, "https://www.linkedin.com/in/alberto-miorin/recent-activity/all/");
    expect(res.posts).toHaveLength(1);
    expect(res.posts[0].is_mine).toBe(true);
    expect(res.posts[0].impressions_count).toBe(2450);
  });

  it("extracts organization name, tagline, industry, and website from /company/<slug>/ DOM", () => {
    const main = el("main", {}, [
      el("section", {}, [
        el("h1", {}, ["PocketContext Labs"]),
        el("p", {}, ["Personal infrastructure for AI memory"]),
        el("div", {}, ["Software Development · Zurich, Switzerland · 12K followers"]),
        el("a", { href: "https://pocketcontext.com" }, ["Visit website"]),
      ]),
    ]);
    const doc = {
      title: "PocketContext Labs | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : null),
    } as unknown as Document;

    const org = extractOrganizationFromDOM(doc, "https://www.linkedin.com/company/pocketcontext-labs/");
    expect(org).not.toBeNull();
    expect(org!.slug).toBe("pocketcontext-labs");
    expect(org!.name).toBe("PocketContext Labs");
    expect(org!.tagline).toBe("Personal infrastructure for AI memory");
    expect(org!.industry).toBe("Software Development");
    expect(org!.website).toBe("https://pocketcontext.com");
    expect(org!.org_url).toBe("https://www.linkedin.com/company/pocketcontext-labs/");
  });

  it("extracts sponsored post and all commenters from a /posts/...-share-<id>-... page DOM", () => {
    const postUrl =
      "https://www.linkedin.com/posts/self-host-n8n-for-full-data-sovereignty-share-7490336391864938496-Vq7s/?utm_source=share";
    const main = el("main", {}, [
      el("div", {}, [
        el("a", { href: "https://www.linkedin.com/company/n8n/" }, ["n8n"]),
        el("span", {}, ["Promoted"]),
        el("p", {}, ["Self-host n8n for full data sovereignty and complete control over your workflows."]),
        el("span", {}, ["184 reactions · 24 comments"]),
        el("article", { class: "comments-comment-entity", "data-id": "urn:li:comment:(activity:7490336391864938496,7490400000000000001)" }, [
          el("a", { href: "https://www.linkedin.com/in/marco-rossi/" }, ["Marco Rossi"]),
          el("span", {}, ["• 2nd"]),
          el("span", {}, ["CTO at CloudScale"]),
          el("span", {}, ["3h"]),
          el("p", {}, ["We self-host n8n in production and it works great!"]),
          el("span", {}, ["5 reactions"]),
        ]),
        el("article", { class: "comments-comment-entity", "data-id": "urn:li:comment:(activity:7490336391864938496,7490400000000000002)" }, [
          el("a", { href: "https://www.linkedin.com/in/elena-verdi/" }, ["Elena Verdi"]),
          el("span", {}, ["Founder at FlowRival"]),
          el("span", {}, ["1h"]),
          el("p", {}, ["Worth comparing with lightweight single-binary workflow tools."]),
        ]),
      ]),
    ]);
    const doc = {
      title: "n8n on LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const res = extractPostCommentsFromDOM(doc, postUrl, () => undefined, Date.parse("2026-12-27T16:00:00Z"));
    expect(res.post).not.toBeNull();
    expect(res.post!.post_urn).toBe("urn:li:share:7490336391864938496");
    expect(res.post!.url).toBe("https://www.linkedin.com/posts/self-host-n8n-for-full-data-sovereignty-share-7490336391864938496-Vq7s/");
    expect(res.post!.is_sponsored).toBe(true);
    expect(res.post!.author_name).toBe("n8n");
    expect(res.comments).toHaveLength(2);
    expect(res.comments[0].author_public_id).toBe("marco-rossi");
    expect(res.comments[0].author_headline).toBe("CTO at CloudScale");
    expect(res.comments[0].text).toContain("self-host n8n in production");
    expect(res.comments[1].author_public_id).toBe("elena-verdi");
    expect(res.profiles).toHaveLength(2);
    expect(res.profiles[0].current_company).toBe("CloudScale");
    expect(res.profiles[0].detail_level).toBe("card");
  });

  it("extracts owner posts and impressions analytics from /creator/grow/manage-content/posts/ DOM", () => {
    const main = el("main", {}, [
      el("table", {}, [
        el("tr", {}, [
          el("td", {}, [
            el("a", { href: "https://www.linkedin.com/analytics/post-summary/urn:li:activity:7490100000000000001/" }, [
              "Why we built PocketContext on SQLite microVMs for personal sovereignty.",
            ]),
          ]),
          el("td", {}, ["Dec 20, 2026"]),
          el("td", {}, ["4,250 impressions"]),
          el("td", {}, ["85 reactions · 14 comments · 9 reposts"]),
        ]),
        el("tr", {}, [
          el("td", {}, [
            el("a", { href: "https://www.linkedin.com/feed/update/urn:li:activity:7490200000000000002/" }, [
              "Self-hosting personal AI memory with zero lock-in.",
            ]),
          ]),
          el("td", {}, ["1.8K"]),
          el("td", {}, ["42"]),
          el("td", {}, ["7"]),
          el("td", {}, ["3"]),
        ]),
      ]),
    ]);
    const doc = {
      title: "Manage Content | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const posts = extractCreatorPostsFromDOM(
      doc,
      "https://www.linkedin.com/creator/grow/manage-content/posts/",
      Date.parse("2026-12-27T17:00:00Z"),
    );
    expect(posts).toHaveLength(2);
    expect(posts[0].post_urn).toBe("urn:li:activity:7490100000000000001");
    expect(posts[0].is_mine).toBe(true);
    expect(posts[0].impressions_count).toBe(4250);
    expect(posts[0].reactions_count).toBe(85);
    expect(posts[0].comments_count).toBe(14);
    expect(posts[0].reposts_count).toBe(9);
    expect(posts[0].published_at).toBeTruthy();

    expect(posts[1].post_urn).toBe("urn:li:activity:7490200000000000002");
    expect(posts[1].impressions_count).toBe(1800);
    expect(posts[1].reactions_count).toBe(42);
    expect(posts[1].comments_count).toBe(7);
    expect(posts[1].reposts_count).toBe(3);
  });

  it("expands creator post cards to capture sibling footer impressions and strips 'Feed post' chrome", () => {
    const postUrn = "urn:li:activity:7490100000000000099";
    const main = el("main", {}, [
      el("div", {}, [
        el("div", {}, [
          el("span", {}, ["Posted December 26"]),
          el("div", { componentkey: `card_${postUrn}` }, [
            el("p", {}, ["Feed post"]),
            el("p", {}, ['Yesterday we deleted the word "Developer" from our entire codebase.']),
          ]),
          el("div", {}, [
            el("span", {}, ["3,576 impressions"]),
            el("span", {}, ["View analytics"]),
          ]),
        ]),
      ]),
    ]);
    const doc = {
      title: "Manage content | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : null),
    } as unknown as Document;

    const posts = extractCreatorPostsFromDOM(
      doc,
      "https://www.linkedin.com/creator/grow/manage-content/posts/",
      Date.parse("2026-12-27T17:00:00Z"),
    );
    expect(posts).toHaveLength(1);
    expect(posts[0].post_urn).toBe(postUrn);
    expect(posts[0].impressions_count).toBe(3576);
    expect(posts[0].text).not.toContain("Feed post");
    expect(posts[0].text).not.toContain("Posted December 26");
    expect(posts[0].text).toContain('Yesterday we deleted the word "Developer"');
  });

  it("ignores left profile sidebar on company /posts/ pages and extracts Flagship Web div comments", () => {
    const postUrl = "https://www.linkedin.com/posts/self-host-n8n-for-full-data-sovereignty-share-7490336391864938496-Vq7s/";
    const sidebar = el("div", {}, [
      el("a", { href: "https://www.linkedin.com/in/albertomiorin/" }, ["Premium"]),
      el("p", {}, ["Alberto Miorin"]),
      el("p", {}, ["Founder at PocketContext"]),
      el("span", {}, ["Profile viewers"]),
      el("span", {}, ["650"]),
      el("span", {}, ["Post impressions"]),
      el("span", {}, ["9,001"]),
      el("span", {}, ["Your Premium features"]),
    ]);
    const centerColumn = el("div", {}, [
      el("div", {}, [
        el("a", { href: "https://www.linkedin.com/company/n8n/" }, ["n8n"]),
        el("span", {}, ["4mo • Edited •"]),
        el("p", {}, ["Self-host n8n for full data sovereignty. SOC 2 and GDPR compliant, with RBAC and air-gapped deployment for total control."]),
        el("span", {}, ["13 comments · 9 reposts"]),
        el("button", {}, ["Like"]),
        el("button", {}, ["Comment"]),
        el("button", {}, ["Repost"]),
        el("button", {}, ["Send"]),
      ]),
      el("div", {}, [
        el("button", {}, ["Most recent"]),
        el("div", {}, [
          el("a", { href: "https://www.linkedin.com/in/philip-boutros/" }, ["Philip Boutros"]),
          el("span", {}, ["16h"]),
          el("span", {}, ["Supplier Quality & Engineering Management Leader"]),
          el("p", {}, ["https://www.youtube.com/@Philipco2026"]),
        ]),
        el("div", {}, [
          el("a", { href: "https://www.linkedin.com/in/paul-turner/" }, ["Paul Turner"]),
          el("span", {}, ["(edited) 4d"]),
          el("span", {}, ["Solutions Architect"]),
          el("p", {}, ["Great breakdown on air-gapped self-hosting!"]),
        ]),
      ]),
    ]);
    const main = el("main", {}, [sidebar, centerColumn]);
    const doc = {
      title: "n8n on LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const res = extractPostCommentsFromDOM(doc, postUrl, () => undefined, Date.parse("2026-12-27T18:00:00Z"));
    expect(res.post).not.toBeNull();
    expect(res.post!.author_name).toBe("n8n");
    expect(res.post!.author_public_id).toBeUndefined();
    expect(res.post!.is_mine).toBeUndefined();
    expect(res.post!.impressions_count).toBeUndefined();
    expect(res.post!.text).toContain("Self-host n8n for full data sovereignty");
    expect(res.post!.text).not.toContain("Profile viewers");
    expect(res.post!.text).not.toContain("Alberto Miorin");
    expect(res.comments).toHaveLength(2);
    expect(res.comments[0].author_public_id).toBe("philip-boutros");
    expect(res.comments[0].text).toContain("https://www.youtube.com/@Philipco2026");
    expect(res.comments[1].author_public_id).toBe("paul-turner");
    expect(res.comments[1].text).toContain("air-gapped self-hosting");
  });

  it("extracts comments on deep Flagship Web SDUI posts (>300 divs) with multi-line >80-char commenter links", () => {
    const postUrl = "https://www.linkedin.com/posts/self-host-n8n-for-full-data-sovereignty-share-7490336391864938496-Vq7s/";
    // Create 300 nested/sibling noise divs inside the post card before the comments bar
    const noiseDivs = Array.from({ length: 300 }, (_, i) => el("div", {}, [el("span", {}, i === 0 ? ["n8n"] : [])]));
    const postCard = el("div", { componentkey: "feed-urn:li:share:7490336391864938496" }, [
      el("a", { href: "https://www.linkedin.com/company/n8n/" }, ["n8n"]),
      el("p", {}, ["Self-host n8n for full data sovereignty. SOC 2 and GDPR compliant."]),
      ...noiseDivs,
      el("button", {}, ["Like"]),
      el("button", {}, ["Comment"]),
      el("button", {}, ["Repost"]),
    ]);
    // Sibling comments section with multi-line >80-char <a> links (Name + degree + long headline)
    const commentsSection = el("div", {}, [
      el("button", {}, ["Most relevant"]),
      el("div", {}, [
        el("a", { href: "https://www.linkedin.com/in/elena-rossi/" }, [
          "Elena Rossi\n• 2nd\nPrincipal Infrastructure Architect & Self-Hosted Cloud Engineering Lead at Enterprise Corp",
        ]),
        el("span", {}, ["2w (edited)"]),
        el("p", {}, ["We run n8n air-gapped on Kubernetes and the RBAC controls saved us weeks."]),
        el("button", {}, ["Like"]),
        el("button", {}, ["Reply"]),
      ]),
      el("div", {}, [
        el("a", { href: "https://www.linkedin.com/company/n8n/" }, ["n8n\nAuthor"]),
        el("span", {}, ["1w"]),
        el("p", {}, ["Glad to hear RBAC worked smoothly on your air-gapped setup!"]),
        el("button", {}, ["Like"]),
        el("button", {}, ["Reply"]),
      ]),
    ]);
    const main = el("main", {}, [postCard, commentsSection]);
    const doc = {
      title: "n8n on LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const res = extractPostCommentsFromDOM(doc, postUrl, () => undefined, Date.parse("2026-12-27T21:00:00Z"));
    expect(res.comments).toHaveLength(2);
    expect(res.comments[0].author_name).toBe("Elena Rossi");
    expect(res.comments[0].author_public_id).toBe("elena-rossi");
    expect(res.comments[0].text).toContain("air-gapped on Kubernetes");
    expect(res.comments[1].author_name).toBe("n8n");
    expect(res.comments[1].text).toContain("RBAC worked smoothly");
  });

  it("extracts multiple replies by the same author and strips 'See reply' / '... more' UI chrome", () => {
    const postUrl = "https://www.linkedin.com/posts/albertomiorin_if-you-spent-the-last-year-learning-n8n-share-7542203987320549376-sCkN/";
    const postCard = el("div", {}, [
      el("a", { href: "https://www.linkedin.com/in/albertomiorin/" }, ["Alberto Miorin"]),
      el("p", {}, ["If you spent the last year learning n8n, here is what changes next."]),
      el("button", {}, ["Repost"]),
    ]);
    const commentsSection = el("div", {}, [
      el("button", {}, ["Most recent"]),
      el("div", {}, [
        el("a", { href: "https://www.linkedin.com/in/alice-dev/" }, ["Alice Dev"]),
        el("span", {}, ["2h"]),
        el("p", {}, ["Our AI bills dropped 80% after switching."]),
        el("button", {}, ["...more"]),
        el("button", {}, ["See reply"]),
        el("button", {}, ["Like"]),
        el("button", {}, ["Reply"]),
      ]),
      el("div", {}, [
        el("a", { href: "https://www.linkedin.com/in/albertomiorin/" }, ["Alberto Miorin\nAuthor"]),
        el("span", {}, ["1h"]),
        el("p", {}, ["Totally agree Alice, exact same experience on our side!"]),
        el("button", {}, ["Like"]),
        el("button", {}, ["Reply"]),
      ]),
      el("div", {}, [
        el("a", { href: "https://www.linkedin.com/in/albertomiorin/" }, ["Alberto Miorin\nAuthor"]),
        el("span", {}, ["30m"]),
        el("p", {}, ["Also worth noting the local SQLite memory angle."]),
        el("button", {}, ["Like"]),
        el("button", {}, ["Reply"]),
      ]),
    ]);
    const main = el("main", {}, [postCard, commentsSection]);
    const doc = {
      title: "Alberto Miorin on LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const res = extractPostCommentsFromDOM(doc, postUrl, () => undefined, Date.parse("2026-12-27T21:30:00Z"));
    expect(res.comments).toHaveLength(3);
    expect(res.comments[0].text).not.toContain("See reply");
    expect(res.comments[0].text).not.toContain("more");
    expect(res.comments[1].author_public_id).toBe("albertomiorin");
    expect(res.comments[2].author_public_id).toBe("albertomiorin");
    expect(res.comments[1].text).toContain("Totally agree Alice");
    expect(res.comments[2].text).toContain("local SQLite memory");
  });

  it("captures replies starting with inline @Mention links and keeps author headline out of post text", () => {
    const postUrl = "https://www.linkedin.com/posts/albertomiorin_if-you-spent-the-last-year-learning-n8n-share-7542203987320549376-sCkN/";
    const mentionLink = el("a", { href: "https://www.linkedin.com/in/suren-kotian/" }, ["Suren Kotian"]);
    const replyPara = el("p", {}, [
      mentionLink,
      " Thanks Suren, completely agree on the spend cap angle. On the infrastructure side we solved idle cost with sleep-to-zero.",
    ]);
    // Wire closest("p") on synthetic mention link to match real browser DOM behavior.
    (mentionLink as unknown as { closest: (sel: string) => Element | null }).closest = (sel: string) =>
      sel === "p" ? (replyPara as unknown as Element) : null;

    const main = el("main", {}, [
      el("div", {}, [
        el("a", { href: "https://www.linkedin.com/in/albertomiorin/" }, [
          "Alberto Miorin\n• You\nFounder at PocketContext | Stop wiring n8n — plain-English AI automations & MIT open-source business apps (€0 when idle) | Building solo with an AI crew | Ex-Director @ OneFootball & EM @ Zalando",
        ]),
        el("span", {}, ["2d"]),
        el("p", {}, [
          "Founder at PocketContext | Stop wiring n8n — plain-English AI automations & MIT open-source business apps (€0 when idle) | Building solo with an AI crew | Ex-Director @ OneFootball & EM @ Zalando",
        ]),
        el("p", {}, ["If you spent the last year learning n8n, Make, or Zapier, your skills didn't just become obsolete."]),
        el("button", {}, ["Like"]),
        el("button", {}, ["Comment"]),
        el("button", {}, ["Repost"]),
        el("button", {}, ["Add a comment..."]),
        // 4 reactor avatars between Add a comment... and Most recent
        el("a", { href: "https://www.linkedin.com/in/reactor-one/" }, ["Reactor One"]),
        el("button", {}, ["Most recent"]),
        el("div", {}, [
          el("a", { href: "https://www.linkedin.com/in/suren-kotian/" }, ["Suren Kotian"]),
          el("span", {}, ["14h"]),
          el("span", {}, ["AI Engineer | Shipping LLM systems in production | withprune.com"]),
          el("p", {}, ['The "trusting it at 2 a.m." point is spot on, Alberto.']),
          el("button", {}, ["Like"]),
          el("button", {}, ["Reply"]),
        ]),
        el("div", {}, [
          el("a", { href: "https://www.linkedin.com/in/albertomiorin/" }, ["Alberto Miorin\nAuthor"]),
          el("span", {}, ["12h"]),
          el("span", {}, ["Founder at PocketContext | Stop wiring n8n"]),
          replyPara,
          el("button", {}, ["Like"]),
          el("button", {}, ["Reply"]),
        ]),
      ]),
    ]);
    const doc = {
      title: "Alberto Miorin on LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const res = extractPostCommentsFromDOM(doc, postUrl, () => undefined, Date.parse("2026-12-27T21:40:00Z"));
    expect(res.post).not.toBeNull();
    expect(res.post!.author_public_id).toBe("albertomiorin");
    expect(res.post!.author_name).toBe("Alberto Miorin");
    expect(res.post!.author_headline).toContain("Founder at PocketContext");
    expect(res.post!.text).toContain("If you spent the last year learning n8n");
    expect(res.post!.text).not.toContain("Founder at PocketContext");
    expect(res.post!.text).not.toContain("Most recent");
    expect(res.post!.text).not.toContain("Suren Kotian");

    expect(res.comments).toHaveLength(2);
    expect(res.comments[0].author_public_id).toBe("suren-kotian");
    expect(res.comments[1].author_public_id).toBe("albertomiorin");
    expect(res.comments[1].text).toContain("completely agree on the spend cap angle");
  });

  it("preserves paragraph breaks, parses 'Name and N others' reactions, keeps Verified commenters and nested replies", () => {
    const postUrl = "https://www.linkedin.com/posts/albertomiorin_builder-activity-7542300000000000001-abcd/";
    const verifiedHeaderP = el("p", {}, [
      el("a", { href: "https://www.linkedin.com/in/vakeesh-m/" }, ["Vakeesh M"]),
      el("span", {}, ["Verified Profile • 1st"]),
    ]);
    const postBody = el("p", {}, [
      'Yesterday we deleted the word "Developer" from our codebase.\n\nWe renamed the role to "Builder".\n\nIt was not a cosmetic rename.',
    ]);
    const main = el("main", {}, [
      el("div", {}, [
        el("a", { href: "https://www.linkedin.com/in/albertomiorin/" }, ["Alberto Miorin\nVerify in 2 minutes"]),
        el("span", {}, ["1d"]),
        postBody,
        el("span", {}, ["Georg Hildebrand and 16 others"]),
        el("span", {}, ["Georg Hildebrand and 16 others reacted"]),
        el("span", {}, ["32 comments"]),
        el("span", {}, ["3,621 impressions"]),
        el("button", {}, ["Like"]),
        el("button", {}, ["Comment"]),
        el("button", {}, ["Repost"]),
        el("button", {}, ["Most recent"]),
        // Thread container with sibling header, sibling body, icon-only actions, and sibling nested reply
        el("div", {}, [
          el("div", {}, [verifiedHeaderP, el("span", {}, ["10h"]), el("span", {}, ["Founding member @Sandscale"])]),
          el("div", {}, [
            el("p", {}, ["Builder makes sense to me, Alberto. Whoever ships it, the agent still runs code."]),
            el("button", { "aria-label": "Like Vakeesh M's comment" }, []),
            el("button", { "aria-label": "Reply to Vakeesh M's comment" }, []),
          ]),
          el("div", {}, [
            el("div", {}, [
              el("a", { href: "https://www.linkedin.com/in/albertomiorin/" }, ["Alberto Miorin\nAuthor"]),
              el("span", {}, ["9h"]),
              el("p", {}, ["Mostly ops leads and founders right now!"]),
              el("button", { "aria-label": "Like" }, []),
            ]),
          ]),
        ]),
      ]),
    ]);
    const doc = {
      title: "Alberto Miorin on LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const res = extractPostCommentsFromDOM(doc, postUrl, () => undefined, Date.parse("2026-12-27T22:00:00Z"));
    expect(res.post).not.toBeNull();
    expect(res.post!.reactions_count).toBe(17);
    expect(res.post!.comments_count).toBe(32);
    expect(res.post!.impressions_count).toBe(3621);
    expect(res.post!.author_headline).toBeUndefined();
    expect(res.post!.text).toContain('codebase.\n\nWe renamed the role to "Builder".');
    expect(res.post!.text).not.toContain("Georg Hildebrand");
    expect(res.comments).toHaveLength(2);
    expect(res.comments[0].author_public_id).toBe("vakeesh-m");
    expect(res.comments[0].text).toContain("Builder makes sense to me");
    expect(res.comments[1].author_public_id).toBe("albertomiorin");
    expect(res.comments[1].text).toContain("Mostly ops leads and founders");
    expect(res.comments[1].parent_author_public_id).toBe("vakeesh-m");
    expect(res.comments[1].parent_text_prefix).toContain("Builder makes sense to me");
  });

  it("extracts full Experience list and reconciles organizations from a profile page", () => {
    const profileUrl = "https://www.linkedin.com/in/eugene-dmytriiev/";
    const main = el("main", {}, [
      el("section", {}, [
        el("h1", {}, ["Eugene Dmytriiev"]),
        el("p", {}, ["Product Engineer | I plan, design and build web products"]),
        el("span", {}, ["Valencia, Valencian Community, Spain"]),
        el("span", {}, ["10,684 followers"]),
      ]),
      el("section", {}, [
        el("h2", {}, ["About"]),
        el("p", {}, ["I bring a rare combination of full-stack technical depth.\n\nMy Technical Core:\nReact, Node.js, Python."]),
      ]),
      el("section", {}, [
        el("h2", {}, ["Experience"]),
        el("ul", {}, [
          el("li", {}, [
            el("a", { href: "https://www.linkedin.com/company/sirio-ai/" }, [
              el("img", { src: "https://media.licdn.com/dms/image/v2/sirio/company-logo_100_100/0/1" }),
            ]),
            el("span", {}, ["AI Product Engineer / Sr Front-End developer"]),
            el("span", {}, ["Sirio"]),
            el("span", {}, ["May 2026 - Present · 8 mos"]),
            el("span", {}, ["Remote"]),
          ]),
          el("li", {}, [
            el("a", { href: "https://www.linkedin.com/company/everwonder/" }, [
              el("img", { src: "https://media.licdn.com/dms/image/v2/everwonder/company-logo_100_100/0/1" }),
            ]),
            el("span", {}, ["Creative Technologist"]),
            el("span", {}, ["EverWonder · Full-time"]),
            el("span", {}, ["Nov 2022 - Jun 2025 · 2 yrs 8 mos"]),
            el("span", {}, ["Valencia, Valencian Community, Spain · Remote"]),
            el("p", {}, ["I work at the intersection of design and development."]),
            el("span", {}, ["Express.js, React.js and +8 skills"]),
          ]),
        ]),
      ]),
    ]);
    const doc = {
      title: "Eugene Dmytriiev | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const batch = extractStructuredBatchFromDOM(doc, profileUrl, () => undefined);
    expect(batch.profiles).toHaveLength(1);
    const prof = batch.profiles[0];
    expect(prof.about).toContain("full-stack technical depth.\n\nMy Technical Core:");
    expect(prof.current_company).toBe("Sirio");
    expect(prof.experiences).toHaveLength(2);
    expect(prof.experiences![0].company_slug).toBe("sirio-ai");
    expect(prof.experiences![0].is_current).toBe(true);
    expect(prof.experiences![1].company_name).toBe("EverWonder");
    expect(prof.experiences![1].employment_type).toBe("Full-time");
    expect(prof.experiences![1].is_current).toBe(false);
    expect(prof.experiences![1].skills).toEqual(["Express.js", "React.js"]);
    expect(batch.organizations).toHaveLength(2);
    expect(batch.organizations[0].slug).toBe("sirio-ai");
    expect(batch.organizations[1].logo_url).toContain("company-logo");
  });

  it("extracts company logo from /company/<slug>/ page while skipping cover banners", () => {
    const main = el("main", {}, [
      el("section", {}, [
        el("img", { src: "https://media.licdn.com/dms/image/v2/D4D1BAQ/company-background_10000/0/cover" }),
        el("img", { src: "https://media.licdn.com/dms/image/v2/D4D0BAQ/company-logo_200_200/0/logo" }),
        el("h1", {}, ["PocketContext"]),
        el("p", {}, ["Governed workspaces for AI builders"]),
        el("span", {}, ["Software Development · Berlin · 1K followers"]),
        el("a", { href: "https://pocketcontext.com" }, ["Visit website"]),
      ]),
    ]);
    const doc = {
      title: "PocketContext | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const org = extractOrganizationFromDOM(doc, "https://www.linkedin.com/company/pocketcontext/");
    expect(org).not.toBeNull();
    expect(org!.slug).toBe("pocketcontext");
    expect(org!.name).toBe("PocketContext");
    expect(org!.logo_url).toBe("https://media.licdn.com/dms/image/v2/D4D0BAQ/company-logo_200_200/0/logo");
    expect(org!.industry).toBe("Software Development");
    expect(org!.website).toBe("https://pocketcontext.com");
  });

  it("extracts company search results and passively sweeps visible company logos", () => {
    const searchMain = el("main", {}, [
      el("ul", {}, [
        el("li", {}, [
          el("a", { href: "https://www.linkedin.com/company/about-you/" }, [
            el("img", { src: "https://media.licdn.com/dms/image/v2/D4D0BAQ/company-logo_100_100/0/ay", alt: "ABOUT YOU logo" }),
            el("span", {}, ["ABOUT YOU"]),
          ]),
          el("span", {}, ["Retail · Hamburg"]),
          el("p", {}, ["Fashion & tech platform across Europe"]),
        ]),
      ]),
    ]);
    const searchDoc = {
      title: "Search | LinkedIn",
      body: searchMain,
      querySelector: (s: string) => (s === "main" ? searchMain : searchMain.querySelector(s)),
    } as unknown as Document;

    const searchOrgs = extractCompanySearchResultsFromDOM(
      searchDoc,
      "https://www.linkedin.com/search/results/companies/?keywords=about%20you",
    );
    expect(searchOrgs).toHaveLength(1);
    expect(searchOrgs[0].slug).toBe("about-you");
    expect(searchOrgs[0].name).toBe("ABOUT YOU");
    expect(searchOrgs[0].logo_url).toContain("company-logo_100_100");
    expect(searchOrgs[0].industry).toBe("Retail");

    // Passive sweep on an arbitrary LinkedIn feed page also captures company logos.
    const batch = extractStructuredBatchFromDOM(searchDoc, "https://www.linkedin.com/feed/", () => undefined);
    expect(batch.organizations.some((o) => o.slug === "about-you" && o.logo_url?.includes("company-logo_100_100"))).toBe(
      true,
    );
  });

  it("extracts full career history from /in/<slug>/details/experience/ including grouped multi-role companies", () => {
    const detailsUrl = "https://www.linkedin.com/in/rodrigue-sch%C3%A4fer-98a92584/details/experience/";
    const main = el("main", {}, [
      el("h1", {}, ["Experience"]),
      el("ul", {}, [
        // Standalone current role
        el("li", {}, [
          el("a", { href: "https://www.linkedin.com/company/cortea/" }, [
            el("img", { src: "https://media.licdn.com/dms/image/v2/cortea/company-logo_100_100/0/1" }),
          ]),
          el("span", {}, ["SVPE / Fractional CTO"]),
          el("span", {}, ["Cortea · Full-time"]),
          el("span", {}, ["Jan 2024 - Present · 3 yrs"]),
          el("span", {}, ["Berlin, Germany · Hybrid"]),
        ]),
        // Multi-role grouped company (logo-only <a> + sibling company name <a> + nested <li> roles)
        el("li", {}, [
          el("a", { href: "https://www.linkedin.com/company/about-you/" }, [
            el("img", { src: "https://media.licdn.com/dms/image/v2/ay/company-logo_100_100/0/2" }),
          ]),
          el("a", { href: "https://www.linkedin.com/company/about-you/" }, [
            el("span", {}, ["ABOUT YOU"]),
            el("span", {}, ["Full-time · 4 yrs 3 mos"]),
          ]),
          el("ul", {}, [
            el("li", {}, [
              el("span", {}, ["SVP Engineering"]),
              el("span", {}, ["Jan 2022 - Dec 2023 · 2 yrs"]),
              el("p", {}, ["Led platform and commerce engineering."]),
            ]),
            el("li", {}, [
              el("span", {}, ["VP Engineering"]),
              el("span", {}, ["Oct 2019 - Dec 2021 · 2 yrs 3 mos"]),
              el("p", {}, ["Scaled mobile and web teams."]),
            ]),
          ]),
        ]),
      ]),
    ]);
    const doc = {
      title: "Experience | Rodrigue Schäfer | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    // Must NOT misparse /details/experience/ as a profile card with full_name="Experience".
    expect(extractProfileFromDOM(doc, detailsUrl, () => undefined)).toBeNull();

    const detailsProf = extractProfileDetailsExperienceFromDOM(doc, detailsUrl, () => undefined);
    expect(detailsProf).not.toBeNull();
    expect(detailsProf!.public_id).toBe("rodrigue-schäfer-98a92584");
    expect(detailsProf!.profile_url).toBe("https://www.linkedin.com/in/rodrigue-sch%C3%A4fer-98a92584/");
    expect(detailsProf!.experiences_synced).toBe(true);
    expect(detailsProf!.detail_level).toBe("ref");
    expect(detailsProf!.experiences).toHaveLength(3);
    expect(detailsProf!.experiences![0].company_name).toBe("Cortea");
    expect(detailsProf!.experiences![0].company_slug).toBe("cortea");
    expect(detailsProf!.experiences![1].title).toBe("SVP Engineering");
    expect(detailsProf!.experiences![1].company_name).toBe("ABOUT YOU");
    expect(detailsProf!.experiences![1].company_slug).toBe("about-you");
    expect(detailsProf!.experiences![1].company_logo_url).toContain("company-logo_100_100");
    expect(detailsProf!.experiences![2].title).toBe("VP Engineering");
    expect(detailsProf!.experiences![2].company_name).toBe("ABOUT YOU");

    const batch = extractStructuredBatchFromDOM(doc, detailsUrl, () => undefined);
    expect(batch.profiles).toHaveLength(1);
    expect(batch.organizations).toHaveLength(2);
    expect(batch.organizations.map((o) => o.slug).sort()).toEqual(["about-you", "cortea"]);
  });

  it("never captures LinkedIn global footer links as profile About when About section is absent", () => {
    const profileUrl = "https://www.linkedin.com/in/prashant-l/";
    const main = el("main", {}, [
      el("section", {}, [
        el("h1", {}, ["Prashant L."]),
        el("p", {}, ["Helping manufacturers make better technology decisions | Founder, Facile Technolab"]),
        el("span", {}, ["India"]),
      ]),
      el("footer", {}, [
        el("div", {}, [
          el("a", { href: "https://about.linkedin.com" }, [el("span", {}, ["About"])]),
          el("a", { href: "https://linkedin.com/accessibility" }, [el("span", {}, ["Accessibility"])]),
          el("a", { href: "https://business.linkedin.com/talent" }, [el("span", {}, ["Talent Solutions"])]),
          el("a", { href: "https://linkedin.com/legal/privacy" }, [el("span", {}, ["Privacy & Terms"])]),
          el("a", { href: "https://linkedin.com/ad-choices" }, [el("span", {}, ["Ad Choices"])]),
          el("a", { href: "https://safety.linkedin.com" }, [el("span", {}, ["Safety Center"])]),
        ]),
      ]),
    ]);
    const doc = {
      title: "Prashant L. | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const prof = extractProfileFromDOM(doc, profileUrl, () => undefined);
    expect(prof).not.toBeNull();
    expect(prof!.full_name).toBe("Prashant L.");
    expect(prof!.about).toBeUndefined();
  });

  it("extracts mixed div + nested multi-role li experiences and ignores mutual highlight banners", () => {
    const profileUrl = "https://www.linkedin.com/in/vamsi-varanasi/";
    const main = el("main", {}, [
      el("section", {}, [
        el("h1", {}, ["Vamsi Varanasi"]),
        el("p", {}, ["Bridging the gap between AI and YOU | Entrepreneur | Intrapreneur | Product + Culture"]),
        el("span", {}, ["Berlin, Germany"]),
        // Mutual highlight link inside topCard — MUST NOT become current_company or fake experience!
        el("a", { href: "https://www.linkedin.com/company/pocketcontext/" }, [
          el("span", {}, ["You both worked at PocketContext"]),
        ]),
      ]),
      el("section", {}, [
        el("h2", {}, ["Experience"]),
        // Single-role experience rendered as a <div> card (NOT <li>)
        el("div", {}, [
          el("a", { href: "https://www.linkedin.com/company/pocketcontext/" }, [
            el("img", {
              src: "https://media.licdn.com/dms/image/v2/pocketcontext/company-logo_100_100/0",
              alt: "PocketContext logo",
            }),
          ]),
          el("div", {}, [
            el("span", {}, ["Co-Founder"]),
            el("span", {}, ["PocketContext · Full-time"]),
            el("span", {}, ["Sep 2026 - Dec 2026 · 4 mos"]),
            el("span", {}, ["Berlin, Germany · Hybrid"]),
            el("p", {}, ["Building PocketContext to help businesses automate everyday workflows through AI agents."]),
            el("span", {}, ["Start-up Ventures, Pitch Development and +4 skills"]),
          ]),
        ]),
        // Career break rendered as a <div> card
        el("div", {}, [
          el("span", {}, ["Career transition"]),
          el("span", {}, ["Career break"]),
          el("span", {}, ["Sep 2025 - Aug 2026 · 1 yr"]),
          el("span", {}, ["Berlin, Berlin, Germany"]),
          el("p", {}, ["Left Delivery Hero to learn AI hands-on."]),
        ]),
        // Multi-role grouped company with nested <ul><li> roles 2+ wrapper levels below company header
        el("div", {}, [
          el("a", { href: "https://www.linkedin.com/company/delivery-hero/" }, [
            el("img", {
              src: "https://media.licdn.com/dms/image/v2/delivery-hero/company-logo_100_100/0",
              alt: "Delivery Hero logo",
            }),
            el("span", {}, ["Delivery Hero"]),
          ]),
          el("div", {}, [
            el("ul", {}, [
              el("li", {}, [
                el("span", {}, ["Principal Product Manager"]),
                el("span", {}, ["Nov 2022 - Aug 2025 · 2 yrs 10 mos"]),
                el("p", {}, ["Delivered savings in an €890M/year cost item."]),
              ]),
              el("li", {}, [
                el("span", {}, ["Senior Product Manager"]),
                el("span", {}, ["Mar 2021 - Oct 2022 · 1 yr 8 mos"]),
                el("p", {}, ["Reduced vendor lock-in with ML maps platform."]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]);
    const doc = {
      title: "Vamsi Varanasi | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const prof = extractProfileFromDOM(doc, profileUrl, () => undefined);
    expect(prof).not.toBeNull();
    expect(prof!.current_company).not.toContain("You both");
    const exps = prof!.experiences || [];
    expect(exps).toHaveLength(4);

    const cofounder = exps.find((e) => e.title === "Co-Founder");
    expect(cofounder).toBeDefined();
    expect(cofounder!.company_name).toBe("PocketContext");
    expect(cofounder!.company_slug).toBe("pocketcontext");
    expect(cofounder!.date_range).toBe("Sep 2026 - Dec 2026");
    expect(cofounder!.employment_type).toBe("Full-time");
    expect(cofounder!.description).toContain("Building PocketContext");
    expect(cofounder!.skills).toEqual(["Start-up Ventures", "Pitch Development"]);

    const careerBreak = exps.find((e) => e.title === "Career transition");
    expect(careerBreak).toBeDefined();
    expect(careerBreak!.employment_type).toBe("Career break");
    expect(careerBreak!.company_name).toBe("");
    expect(careerBreak!.date_range).toBe("Sep 2025 - Aug 2026");

    const principal = exps.find((e) => e.title === "Principal Product Manager");
    expect(principal).toBeDefined();
    expect(principal!.company_name).toBe("Delivery Hero");
    expect(principal!.company_slug).toBe("delivery-hero");
    expect(principal!.company_logo_url).toContain("delivery-hero/company-logo_100_100");

    const senior = exps.find((e) => e.title === "Senior Product Manager");
    expect(senior).toBeDefined();
    expect(senior!.company_name).toBe("Delivery Hero");
    expect(senior!.company_slug).toBe("delivery-hero");
  });

  it("extracts Catch Up milestones (birthdays, work anniversaries, job changes) with stock suggested messages", () => {
    const now = Date.parse("2026-12-28T01:00:00Z");
    const main = el("main", {}, [
      el("div", {}, [
        el("a", { href: "https://www.linkedin.com/in/valentine-gogichashvili/" }, [
          el("img", { src: "https://media.licdn.com/dms/image/v2/valentine/profile-displayphoto/0", alt: "Valentine Gogichashvili" }),
          el("span", {}, ["Valentine Gogichashvili"]),
        ]),
        el("span", {}, ["Celebrate Valentine's recent birthday on Dec 26"]),
        el("button", {}, ["Happy belated birthday!"]),
      ]),
      el("div", {}, [
        el("a", { href: "https://www.linkedin.com/in/christoph-gerber/" }, [
          el("img", { src: "https://media.licdn.com/dms/image/v2/christoph/profile-displayphoto/0", alt: "Christoph Gerber" }),
          el("span", {}, ["Christoph Gerber"]),
        ]),
        el("span", {}, ["Completed 11 years at Talon.One"]),
        el("button", {}, ["Congrats on your 11 year anniversary..."]),
        el("span", {}, ["12"]),
        el("span", {}, ["3"]),
      ]),
    ]);
    const doc = {
      title: "Catch up | LinkedIn",
      body: main,
      querySelector: (s: string) => (s === "main" ? main : main.querySelector(s)),
    } as unknown as Document;

    const res = extractCatchupEventsFromDOM(doc, "https://www.linkedin.com/mynetwork/catch-up/all/", () => undefined, now);
    expect(res.catchupEvents).toHaveLength(2);
    expect(res.catchupEvents[0].person_name).toBe("Valentine Gogichashvili");
    expect(res.catchupEvents[0].category).toBe("birthday");
    expect(res.catchupEvents[0].suggested_message).toBe("Happy belated birthday!");
    expect(res.catchupEvents[0].event_date).toBe("2026-12-26");

    expect(res.catchupEvents[1].person_name).toBe("Christoph Gerber");
    expect(res.catchupEvents[1].category).toBe("work_anniversary");
    expect(res.catchupEvents[1].company_name).toBe("Talon.One");
    expect(res.catchupEvents[1].suggested_message).toBe("Congrats on your 11 year anniversary...");
    expect(res.catchupEvents[1].reactions_count).toBe(12);
    expect(res.catchupEvents[1].comments_count).toBe(3);
  });
});
