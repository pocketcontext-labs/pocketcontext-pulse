export type HelpTopic =
  | "overview"
  | "search"
  | "ingest_runs"
  | "profiles"
  | "profile_detail_levels"
  | "connections"
  | "catch_up"
  | "followers"
  | "following"
  | "companies"
  | "posts"
  | "my_posts"
  | "tracked_posts"
  | "autopilot"
  | "messages"
  | "notifications"
  | "import"
  | "connect"
  | "mcp"
  | "ingest_tokens";

export interface HelpEntry {
  name: string;
  question: string;
  what: string;
  action: string;
  section: "workspace" | "content" | "setup";
}

export const helpContent: Record<HelpTopic, HelpEntry> = {
  overview: {
    name: "Overview",
    question: "What is Overview?",
    what: "Your LinkedIn archive at a glance: total captured profiles, connections, posts, messages, and notifications, plus full-text search and recent sync batches.",
    action: "Click any stat tile to jump straight to that section, or search across your entire archive using FTS5 below.",
    section: "workspace",
  },
  search: {
    name: "Global Search",
    question: "How does Global Search work?",
    what: "Unified ranked search engine across Profiles, Companies, Messages, Posts, Comments, Notifications, and Catch Up with live facets, timeframe & attribute filters, and highlighted snippets.",
    action: "Press ⌘K (or Ctrl+K) anywhere in Pulse to search. Use quotes for exact phrases, -word to exclude, and operators like company:talon, location:berlin, type:message, or is:connected.",
    section: "workspace",
  },
  ingest_runs: {
    name: "Recent Capture Batches",
    question: "What are Capture Batches?",
    what: "Each row logs a batch pushed by the Chrome extension or uploaded via CSV Backfill, showing how many records were created or updated.",
    action: "If counts stay flat, open the Chrome extension popup on LinkedIn and click Sync now or Test.",
    section: "workspace",
  },
  profiles: {
    name: "Profiles",
    question: "How are Profiles captured and enriched?",
    what: "Every person seen across your feed, connections, messages, comments, or notifications is deduplicated into one profile card with engagement stats.",
    action: "Filter by Full/Card/Ref, Messaged, Engaged, or Connected, sort by Last engagement or Last message, and click a card to add private notes.",
    section: "workspace",
  },
  profile_detail_levels: {
    name: "Profile Detail Levels (Full / Card / Ref)",
    question: "What do Full, Card, and Ref mean?",
    what: "Ref means only a link/URN was seen; Card means name and headline from a list or comment; Full means the profile page was visited with about, company, followers, and avatar.",
    action: "Run Autopilot in the Chrome extension to automatically promote Ref and Card profiles to Full.",
    section: "workspace",
  },
  connections: {
    name: "Connections",
    question: "How do Connections stay up to date?",
    what: "Lists your 1st-degree LinkedIn connections with avatars, company, title, email, engagement stats, and connection date, merged from passive browsing and Connections.csv.",
    action: "Browse your LinkedIn Connections page with the extension active or upload Connections.csv under CSV Backfill.",
    section: "workspace",
  },
  followers: {
    name: "Followers",
    question: "How are Followers captured and filtered?",
    what: "Tracks everyone following you on LinkedIn with avatars, headlines, connection status (1st vs not yet connected), mutual status, and engagement history.",
    action: "Run Autopilot (with Followers & Following checked) or open your LinkedIn Followers page and click Load all followers in the extension popup.",
    section: "workspace",
  },
  companies: {
    name: "Companies",
    question: "How are Companies reconciled with Profiles?",
    what: "Every company found in your network's Experience sections and visited company pages is deduplicated and linked to all current employees and past alumni.",
    action: "Click any company to see everyone in your network who works or worked there, filter by Current, Past, or 1st-degree connections, or open their profiles and chats directly.",
    section: "workspace",
  },
  following: {
    name: "Following",
    question: "What is shown in Following?",
    what: "Lists everyone you follow out of your network on LinkedIn, searchable with instant FTS5 typeahead and filterable by mutual follow, messages, and engagement.",
    action: "Run Autopilot (with Followers & Following checked) or open your LinkedIn Following page and click Load all following in the extension popup.",
    section: "workspace",
  },
  posts: {
    name: "Feed & Posts",
    question: "What appears in Feed & Posts?",
    what: "Organic posts captured passively as you browse LinkedIn, with author details, reactions, comments, and repost counts.",
    action: "Click Comments & Details to read captured comments, or Track Audience to promote any post into Tracked Posts.",
    section: "content",
  },
  my_posts: {
    name: "My Posts & Creator Analytics",
    question: "How does My Posts & Creator Analytics work?",
    what: "Tracks your own published LinkedIn posts with impressions, reactions, comments, reposts, engagement rate, and how many comments are still missing locally.",
    action: "Open LinkedIn Creator Posts (or Your Activity Feed) and scroll or click Load all posts in the extension popup to sync impressions; Autopilot automatically visits posts missing comments.",
    section: "content",
  },
  tracked_posts: {
    name: "Tracked Posts & Audience",
    question: "What are Tracked Posts?",
    what: "Dedicated audience pages for any LinkedIn post (including sponsored ads or competitor posts) where you collect all commenters, inspect their profiles, and export CSV.",
    action: "Paste any post URL here or right-click a post on LinkedIn → Track post in PocketContext Pulse, then click Collect comments in the extension popup.",
    section: "content",
  },
  autopilot: {
    name: "Autopilot Enrichment",
    question: "How does Autopilot work?",
    what: "Opt-in read-only browser helper in the Chrome extension that visits missing profiles, posts, companies, and creator analytics so your Pulse archive fills in automatically.",
    action: "Click Start in Autopilot inside the extension popup to visit missing pages at full speed in the current tab (you can switch tabs while it runs); click Stop anytime, and it stops automatically on HTTP 429/999 or LinkedIn checkpoints.",
    section: "content",
  },
  messages: {
    name: "Messages",
    question: "How are Messages captured?",
    what: "Stores your LinkedIn conversations and message history in a searchable two-pane inbox, deduplicated across both live extension capture and messages.csv backfill.",
    action: "Open LinkedIn Messaging with the extension active or upload messages.csv under CSV Backfill to import older threads.",
    section: "workspace",
  },
  notifications: {
    name: "Notifications",
    question: "What is stored in Notifications?",
    what: "Captures LinkedIn notification cards (comments, mentions, reactions, profile views, and post analytics) with quoted previews and direct links.",
    action: "Filter by Jobs, My posts, or Mentions to triage engagement without leaving Pulse.",
    section: "workspace",
  },
  catch_up: {
    name: "Catch Up",
    question: "How does Catch Up help with outreach?",
    what: "Mirrors LinkedIn's Catch Up milestones (Job changes, Birthdays, Work anniversaries, and Education) together with LinkedIn's stock opener, each person's headline/company, and your past chat history in Pulse.",
    action: "Click Update Catch Up ↗ to sync milestones from LinkedIn, save your commercial hook once, and blend the stock milestone greeting with your outreach message in one click—or query catchup_events via MCP.",
    section: "workspace",
  },
  import: {
    name: "CSV Backfill",
    question: "How does CSV Backfill work?",
    what: "Idempotently imports Connections.csv and messages.csv from LinkedIn's official GDPR Data Archive without creating duplicates.",
    action: "Request your archive on LinkedIn Settings → Data privacy → Get a copy of your data, then upload the CSV files here.",
    section: "setup",
  },
  connect: {
    name: "Chrome & MCP",
    question: "How do I connect Chrome and AI assistants?",
    what: "Manages your remote MCP endpoint (OAuth 2.1) for AI clients like Antigravity, Claude, or Codex, and write-only ingest tokens for the Chrome extension.",
    action: "Copy the MCP URL into your AI client, and generate a write-only token to paste into the Pulse Chrome extension settings.",
    section: "setup",
  },
  mcp: {
    name: "Remote MCP (OAuth 2.1)",
    question: "What can AI agents do via MCP?",
    what: "Exposes read-only SQL/FTS5 search plus explicit write tools over OAuth 2.1 so AI assistants can query your LinkedIn network, posts, and messages safely.",
    action: "Add this URL as a Remote MCP server in your AI client and approve access with your Pulse account.",
    section: "setup",
  },
  ingest_tokens: {
    name: "Write-Only Ingest Tokens",
    question: "Why are ingest tokens write-only?",
    what: "Tokens used by the Chrome extension can only push captured LinkedIn observations and read the minimal enrichment queue—they can never read your database or messages.",
    action: "Generate one token per browser and revoke it immediately here if a device is lost or replaced.",
    section: "setup",
  },
};

export function guideHash(topic: HelpTopic): string {
  return `#/guide?topic=${encodeURIComponent(topic)}`;
}

export function guideTopicFromHash(hash: string): HelpTopic | null {
  const qIdx = hash.indexOf("?");
  if (qIdx === -1) return null;
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  const raw = params.get("topic") || "";
  return raw in helpContent ? (raw as HelpTopic) : null;
}
