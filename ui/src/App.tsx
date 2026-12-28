import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  BarChart3,
  Bell,
  BookOpen,
  Briefcase,
  Building2,
  Check,
  ChevronUp,
  Chrome,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  Handshake,
  Info,
  Key,
  Link2,
  LogOut,
  Mail,
  Menu,
  MessageSquare,
  Moon,
  PanelLeft,
  Plus,
  Repeat2,
  Search,
  Sparkles,
  StickyNote,
  Sun,
  Target,
  ThumbsUp,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  Users,
  X,
  Zap,
} from "lucide-react";
import {
  api,
  errorMessage,
  type CatchupEventRow,
  type CatchupSummary,
  type CommentRecord,
  type ConnectionRow,
  type ConnectionsSummary,
  type ConversationParticipant,
  type ConversationRecord,
  type FollowRow,
  type FollowsSummary,
  type IngestRunRecord,
  type IngestTokenMeta,
  type MessageRecord,
  type MyPostRow,
  type MyPostsResponse,
  type MyPostsSummary,
  type NotificationRecord,
  type OrganizationDetail,
  type OrganizationRow,
  type OrganizationsSummary,
  type PostRecord,
  type ProfileExperienceRow,
  type ProfileRecord,
  type ProfileSuggestion,
  type GlobalSearchResponse,
  type ProfilesSummary,
  type ThreadedComment,
  type TrackedPostDetail,
  type TrackedPostRow,
} from "./api";
import Brand from "./Brand";
import GlobalSearchView, { HighlightedText } from "./GlobalSearchView";
import Help from "./Help";
import { helpContent, guideTopicFromHash, type HelpTopic } from "./helpContent";
import { showAllHelp } from "./helpPrefs";
import { helpIds, PageExplainer } from "./HideHelp";
import SignIn from "./SignIn";
import { isSigninHash, oauthTargetFromHash } from "./oauthReturn";
import { useColorScheme } from "./theme";

type Tab =
  | "overview"
  | "search"
  | "profiles"
  | "connections"
  | "catch-up"
  | "followers"
  | "following"
  | "companies"
  | "posts"
  | "my-posts"
  | "tracked"
  | "messages"
  | "notifications"
  | "import"
  | "connect"
  | "guide";

function tabFromHash(hash: string): Tab {
  const clean = hash.replace(/^#\/?/, "").split("?")[0];
  const head = clean.split("/")[0];
  switch (head) {
    case "search":
    case "profiles":
    case "connections":
    case "catch-up":
    case "followers":
    case "following":
    case "companies":
    case "posts":
    case "my-posts":
    case "tracked":
    case "messages":
    case "notifications":
    case "import":
    case "connect":
    case "guide":
      return head;
    default:
      return "overview";
  }
}

const TAB_HELP_TOPIC: Record<Tab, HelpTopic | null> = {
  overview: "overview",
  search: "search",
  profiles: "profiles",
  connections: "connections",
  "catch-up": "catch_up",
  followers: "followers",
  following: "following",
  companies: "companies",
  posts: "posts",
  "my-posts": "my_posts",
  tracked: "tracked_posts",
  messages: "messages",
  notifications: "notifications",
  import: "import",
  connect: "connect",
  guide: null,
};

function resourceIdFromHash(hash: string, prefix: "tracked" | "profiles" | "posts" | "messages" | "companies"): string {
  const clean = hash.replace(/^#\/?/, "").split("?")[0];
  const parts = clean.split("/").filter(Boolean);
  if (parts[0] === prefix && parts[1]) {
    try {
      return decodeURIComponent(parts[1]);
    } catch {
      return parts[1];
    }
  }
  return "";
}

function trackedIdFromHash(hash: string): string {
  return resourceIdFromHash(hash, "tracked");
}

function companyIdFromHash(hash: string): string {
  return resourceIdFromHash(hash, "companies");
}

function profileHref(id: string): string {
  return `#/profiles/${encodeURIComponent(id)}`;
}

function companyHref(id: string): string {
  return `#/companies/${encodeURIComponent(id)}`;
}

function postHref(id: string): string {
  return `#/posts/${encodeURIComponent(id)}`;
}

function trackedHref(id: string): string {
  return `#/tracked/${encodeURIComponent(id)}`;
}

function conversationHref(id: string): string {
  return `#/messages/${encodeURIComponent(id)}`;
}

function messagePermalinkHref(convId: string, msgId: string): string {
  return `#/messages/${encodeURIComponent(convId)}?msg=${encodeURIComponent(msgId)}`;
}

function messageIdFromHash(hash: string): string {
  const qIdx = hash.indexOf("?");
  if (qIdx < 0) return "";
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  return params.get("msg") || "";
}

function formatShortChatTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return "Yesterday";
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

function formatBubbleClock(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function localDayKey(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatDateDividerLabel(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const key = localDayKey(iso);
  const todayKey = localDayKey(now.toISOString());
  if (key === todayKey) return "Today";
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (key === localDayKey(yest.toISOString())) return "Yesterday";
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  return d.toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" });
}

function isEmojiOnlyText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 24) return false;
  const stripped = trimmed.replace(/[\p{Extended_Pictographic}\u200D\uFE0F\s]/gu, "");
  return stripped.length === 0;
}

const CHAT_URL_RE = /(https?:\/\/[^\s<>]+|\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|ai|co|dev|app|de|it|uk|eu|me|online|website|xyz)(?:\/[^\s<>]*)?)/gi;

function renderChatLinkifiedText(text: string) {
  const parts: Array<string | { url: string; label: string }> = [];
  let lastIdx = 0;
  for (const match of text.matchAll(CHAT_URL_RE)) {
    const raw = match[0];
    const start = match.index ?? 0;
    if (start > lastIdx) {
      parts.push(text.slice(lastIdx, start));
    }
    const clean = raw.replace(/[),.;!?]+$/, "");
    const trailing = raw.slice(clean.length);
    const href = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
    parts.push({ url: href, label: clean });
    if (trailing) parts.push(trailing);
    lastIdx = start + raw.length;
  }
  if (lastIdx < text.length) {
    parts.push(text.slice(lastIdx));
  }
  if (parts.length === 0) return text;
  return parts.map((p, idx) =>
    typeof p === "string" ? (
      <span key={idx}>{p}</span>
    ) : (
      <a
        key={idx}
        href={p.url}
        target="_blank"
        rel="noreferrer"
        className="text-[var(--pc-accent)] underline underline-offset-2 break-all hover:opacity-80"
      >
        {p.label}
      </a>
    ),
  );
}

const SENDER_COLORS = [
  "#0f766e",
  "#1d4ed8",
  "#7c3aed",
  "#b45309",
  "#be123c",
  "#0369a1",
  "#4338ca",
  "#15803d",
];

function senderColorFor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0;
  }
  return SENDER_COLORS[h % SENDER_COLORS.length];
}

function formatConversationPreviewPrefix(conv: ConversationRecord): string {
  const preview = (conv.last_message_preview || "").trim();
  if (!preview) return "No preview yet";
  if (conv.last_message_is_from_me) {
    return `You: ${preview}`;
  }
  if (conv.last_sender_name) {
    const first = conv.last_sender_name.trim().split(/\s+/)[0];
    if (first && !preview.toLowerCase().startsWith(`${first.toLowerCase()}:`)) {
      return `${first}: ${preview}`;
    }
  }
  return preview;
}

function pulseAbsoluteUrl(hashPath: string): string {
  return `${window.location.origin}${window.location.pathname}${hashPath}`;
}

function isPlainLeftClick(e: React.MouseEvent): boolean {
  return !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
}

function csvEscapeCell(val: unknown): string {
  const s = String(val ?? "").replace(/\r?\n/g, " ");
  if (/[",]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function fmtLongDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

function cleanCompanyDisplay(raw?: string): string {
  const s = (raw || "").trim();
  if (!s) return "";
  if (/^(?:on-?site|remote|hybrid|full-?time|part-?time|contract|self-?employed|freelance)$/i.test(s)) {
    return "";
  }
  return s;
}

function resolveLinkedInUrl(raw?: string): string {
  const s = (raw || "").trim();
  if (!s) return "";
  if (s.startsWith("https://") || s.startsWith("http://")) return s;
  if (s.startsWith("/") && !s.startsWith("//")) {
    return `https://www.linkedin.com${s}`;
  }
  return "";
}

function safeProfileLinkedInUrl(profileUrl?: string, fullName?: string): string {
  const raw = (profileUrl || "").trim();
  // Detect corrupted lowercased LinkedIn opaque member IDs (/in/acoaa.../) which always 404.
  const isBrokenLowerOpaque = /\/in\/ac[ow]a[a-z0-9_-]{17,}\/?$/i.test(raw) && !/\/in\/AC[ow][A-Za-z0-9_-]{18,}\/?$/.test(raw);
  if (raw && !isBrokenLowerOpaque) {
    return resolveLinkedInUrl(raw);
  }
  const name = (fullName || "").trim();
  if (name) {
    return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(name)}`;
  }
  return "";
}

function profileExperienceLinkedInUrl(profileUrl?: string, publicId?: string): string {
  const raw = (profileUrl || "").trim();
  const isBrokenLowerOpaque = /\/in\/ac[ow]a[a-z0-9_-]{17,}\/?$/i.test(raw) && !/\/in\/AC[ow][A-Za-z0-9_-]{18,}\/?$/.test(raw);
  const resolved = raw && !isBrokenLowerOpaque ? resolveLinkedInUrl(raw) : "";
  if (resolved) {
    try {
      const u = new URL(resolved);
      const m = /^\/in\/([^/?#]+)/i.exec(u.pathname);
      if (m && m[1]) {
        return `https://www.linkedin.com/in/${m[1]}/details/experience/`;
      }
    } catch {
      // fall through
    }
  }
  const slug = (publicId || "").trim();
  const slugBrokenLower = /^ac[ow]a[a-z0-9_-]{17,}$/i.test(slug) && !/^AC[ow][A-Za-z0-9_-]{18,}$/.test(slug);
  if (slug && !slugBrokenLower && !/^(me|unavailable|unknown|null|undefined|404)$/i.test(slug)) {
    return `https://www.linkedin.com/in/${encodeURIComponent(slug)}/details/experience/`;
  }
  return "";
}

interface SyncPlanStepInput {
  url: string;
  kind: string;
  label?: string;
}

function companyLinkedInTarget(org: { org_url?: string; slug?: string; name?: string }): {
  baseUrl: string;
  aboutUrl: string;
  postsUrl: string;
  updateUrl: string;
  updateKind: "company" | "company_search";
  isSearchFallback: boolean;
} {
  const raw = resolveLinkedInUrl(org.org_url);
  if (raw) {
    try {
      const u = new URL(raw);
      const m = /^\/(company|school)\/([^/?#]+)/i.exec(u.pathname);
      if (m && m[2]) {
        const base = `https://www.linkedin.com/${m[1].toLowerCase()}/${m[2]}/`;
        return {
          baseUrl: base,
          aboutUrl: `${base}about/`,
          postsUrl: `${base}posts/`,
          updateUrl: `${base}about/`,
          updateKind: "company",
          isSearchFallback: false,
        };
      }
    } catch {
      // fall through
    }
  }
  const slug = (org.slug || "").trim();
  if (slug) {
    const base = `https://www.linkedin.com/company/${encodeURIComponent(slug)}/`;
    return {
      baseUrl: base,
      aboutUrl: `${base}about/`,
      postsUrl: `${base}posts/`,
      updateUrl: `${base}about/`,
      updateKind: "company",
      isSearchFallback: false,
    };
  }
  const name = (org.name || "").trim();
  const searchUrl = name
    ? `https://www.linkedin.com/search/results/companies/?keywords=${encodeURIComponent(name)}`
    : "https://www.linkedin.com/search/results/companies/";
  return {
    baseUrl: "",
    aboutUrl: "",
    postsUrl: "",
    updateUrl: searchUrl,
    updateKind: "company_search",
    isSearchFallback: true,
  };
}

function buildCompanyAllSyncPlan(detail: OrganizationDetail): {
  firstUrl: string;
  firstKind: string;
  label: string;
  steps: SyncPlanStepInput[];
} {
  const org = detail.organization;
  const target = companyLinkedInTarget(org);
  const steps: SyncPlanStepInput[] = [];
  const seen = new Set<string>();
  const pushStep = (url: string, kind: string, label?: string) => {
    const clean = (url || "").trim();
    if (!clean || steps.length >= 60) return;
    const key = `${clean.toLowerCase()}|${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    steps.push({ url: clean, kind, label });
  };

  pushStep(target.updateUrl, target.updateKind, org.name);
  if (target.postsUrl) {
    pushStep(target.postsUrl, "company_posts", org.name);
  }

  const seenProfileIds = new Set<string>();
  for (const person of detail.people) {
    if (!person.profile_id || seenProfileIds.has(person.profile_id)) continue;
    seenProfileIds.add(person.profile_id);
    const displayName = person.full_name || person.public_id || "Profile";
    const profUrl = safeProfileLinkedInUrl(person.profile_url, "");
    const expUrl = profileExperienceLinkedInUrl(person.profile_url, person.public_id);
    if (profUrl && profUrl.includes("/in/")) {
      pushStep(profUrl, "profile", displayName);
    }
    if (expUrl) {
      pushStep(expUrl, "experience", displayName);
    }
  }

  for (const post of (detail.posts || []).slice(0, 5)) {
    const postUrl = resolveLinkedInUrl(post.url);
    if (postUrl) {
      pushStep(postUrl, "post", org.name);
    }
  }

  return {
    firstUrl: steps[0]?.url || target.updateUrl,
    firstKind: steps[0]?.kind || target.updateKind,
    label: org.name,
    steps,
  };
}

function fmtDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtRelativeShort(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const diffMs = Date.now() - d.getTime();
  if (diffMs < 0) return fmtDate(iso);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function isAnalyticsNotif(kind?: string, text?: string): boolean {
  const k = (kind || "").toLowerCase();
  if (k === "analytics") return true;
  const low = (text || "").toLowerCase();
  return (
    low.includes("view your analytics") ||
    /your post got\s+[\d,.]+\s+impressions/i.test(text || "") ||
    /drove\s+[\d,.]+\s+profile viewer/i.test(text || "")
  );
}

function isJobNotif(kind?: string, text?: string, targetUrl?: string): boolean {
  const k = (kind || "").toLowerCase();
  if (k === "job" || k === "jobs") return true;
  const low = (text || "").toLowerCase();
  const u = (targetUrl || "").toLowerCase();
  return (
    u.includes("/jobs/") ||
    low.includes("is hiring") ||
    low.includes("explore jobs") ||
    low.includes("job alert") ||
    low.includes("new jobs")
  );
}

function parseNotificationBlocks(text: string): {
  headline: string;
  quotes: string[];
  engagement: string;
} {
  const parts = (text || "")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return { headline: "", quotes: [], engagement: "" };
  let headline = parts[0].replace(/^>\s*/, "");
  const quotes: string[] = [];
  let engagement = "";

  // Split inline analytics header ("... View your analytics. <post snippet>") into headline + inset quote card.
  const analyticsSplit = /^(.*?\bView your analytics\.)\s+(.+)$/i.exec(headline);
  if (analyticsSplit) {
    headline = analyticsSplit[1].trim();
    const rest = analyticsSplit[2].trim();
    if (rest.length >= 6) quotes.push(rest);
  }

  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (p.startsWith("> ")) {
      quotes.push(p.slice(2).trim());
    } else if (p.startsWith("· ") || /^[\d,.]+[km]?\s*(?:reactions?|comments?|reposts?)/i.test(p)) {
      engagement = p.replace(/^·\s*/, "").trim();
    } else {
      quotes.push(p);
    }
  }
  return { headline, quotes, engagement };
}

function renderNotifHeadline(headline: string, actorName?: string) {
  const h = headline || "";
  if (!h) return null;

  // 1. Analytics: "Your post got 208 impressions and drove 1 profile viewer. View your analytics."
  if (/your post got/i.test(h) && /impressions/i.test(h)) {
    const tokens = h.split(/(\b[\d,.]+\s+impressions?\b|\b[\d,.]+\s+profile viewers?\b|\b[\d,.]+\s+reactions?\b|\b[\d,.]+\s+comments?\b)/gi);
    return (
      <span className="text-[var(--pc-text)]">
        {tokens.map((tok, i) =>
          i % 2 === 1 ? (
            <strong key={i} className="font-semibold text-[var(--pc-text)]">
              {tok}
            </strong>
          ) : (
            <span key={i}>{tok}</span>
          ),
        )}
      </span>
    );
  }

  // 2. "You recently followed Nate Herk. See their trending post: ..."
  const followedM = /^(You recently followed\s+)([^.!?\n:]+)(.*)$/i.exec(h);
  if (followedM) {
    return (
      <span className="text-[var(--pc-text)]">
        {followedM[1]}
        <strong className="font-semibold text-[var(--pc-text)]">{followedM[2]}</strong>
        {followedM[3]}
      </span>
    );
  }

  // 3. "<Actor>'s connection is hiring for a <Role> at <Company>. ..."
  const hiringM = /^([^.!?\n:'’]+)((?:'s|’s)\s+)(connection)(\s+is hiring for an?\s+)([^.!?\n]+?)(\s+at\s+)([^.!?\n]+)(.*)$/i.exec(h);
  if (hiringM) {
    return (
      <span className="text-[var(--pc-text)]">
        <strong className="font-semibold text-[var(--pc-text)]">{hiringM[1]}</strong>
        {hiringM[2]}
        <strong className="font-semibold text-[var(--pc-text)]">{hiringM[3]}</strong>
        {hiringM[4]}
        <strong className="font-semibold text-[var(--pc-text)]">{hiringM[5]}</strong>
        {hiringM[6]}
        <strong className="font-semibold text-[var(--pc-text)]">{hiringM[7]}</strong>
        {hiringM[8]}
      </span>
    );
  }

  // 4. "<Actor> reposted <Author>'s post: ..."
  const repostAuthorM = /^([^.!?\n:]{2,70}?)(\s+reposted\s+)([^.!?\n:'’]{2,70}?)((?:'s|’s)\s+post:?.*)$/i.exec(h);
  if (repostAuthorM) {
    return (
      <span className="text-[var(--pc-text)]">
        <strong className="font-semibold text-[var(--pc-text)]">{repostAuthorM[1]}</strong>
        {repostAuthorM[2]}
        <strong className="font-semibold text-[var(--pc-text)]">{repostAuthorM[3]}</strong>
        {repostAuthorM[4]}
      </span>
    );
  }

  // 5. Generic leading actor name (either explicit actorName or inferred before LinkedIn action verb)
  const cleanActor = (actorName || "").trim();
  if (cleanActor && h.toLowerCase().startsWith(cleanActor.toLowerCase())) {
    return (
      <span className="text-[var(--pc-text)]">
        <strong className="font-semibold text-[var(--pc-text)]">{h.slice(0, cleanActor.length)}</strong>
        {h.slice(cleanActor.length)}
      </span>
    );
  }
  const verbM = /^([A-ZÀ-ÖØ-Þ][^.!?\n:]{1,65}?)(\s+(?:reposted|posted|commented|replied|reacted|liked|celebrated|loved|supported|mentioned|shared|published|started|is live|endorsed|congratulated|accepted|invited|sent|viewed|followed|tagged|and \d+ others?)\b.*)$/.exec(h);
  if (verbM) {
    return (
      <span className="text-[var(--pc-text)]">
        <strong className="font-semibold text-[var(--pc-text)]">{verbM[1]}</strong>
        {verbM[2]}
      </span>
    );
  }

  return <span className="text-[var(--pc-text)]">{h}</span>;
}

function LinkedInAnalyticsIcon() {
  return (
    <div
      className="h-12 w-12 rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface)] shrink-0 overflow-hidden flex flex-col shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
      aria-hidden="true"
    >
      <div className="h-2.5 bg-[#95a5b1]/55 dark:bg-[#4e606e]" />
      <div className="flex-1 flex items-end justify-center gap-1 px-1.5 pb-1.5 pt-1 bg-[var(--pc-surface)]">
        <span className="w-2 h-2.5 rounded-[1px] bg-[#f4d06f]" />
        <span className="w-2 h-4 rounded-[1px] bg-[#e9a83b]" />
        <span className="w-2 h-5 rounded-[1px] bg-[#d9822b]" />
      </div>
    </div>
  );
}

function initialsFrom(name?: string): string {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

const AVATAR_TONES = [
  "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  "bg-teal-500/15 text-teal-700 dark:text-teal-300",
];

function avatarToneFor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[h % AVATAR_TONES.length];
}

const blobAvatarCache = new Map<string, string>();
const MAX_BLOB_AVATAR_CACHE = 600;

/**
 * Converts a stored `data:image/*;base64,...` URI into a cached same-origin
 * `blob:` ObjectURL so avatars comply strictly with PocketContext Drop's
 * `img-src 'self' blob:` CSP (which intentionally disallows `data:` images)
 * without triggering extra per-avatar HTTP requests.
 */
function dataUriToBlobUrl(dataUri?: string): string {
  if (!dataUri || !dataUri.startsWith("data:image/")) return "";
  const cached = blobAvatarCache.get(dataUri);
  if (cached) return cached;
  const comma = dataUri.indexOf(",");
  if (comma === -1) return "";
  const header = dataUri.slice(5, comma); // e.g. "image/webp;base64"
  if (!header.endsWith(";base64")) return "";
  const mime = header.slice(0, -";base64".length).toLowerCase();
  if (mime !== "image/webp" && mime !== "image/jpeg" && mime !== "image/png") return "";
  try {
    const bin = atob(dataUri.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    if (blobAvatarCache.size >= MAX_BLOB_AVATAR_CACHE) {
      const oldestKey = blobAvatarCache.keys().next().value;
      if (oldestKey) {
        const oldestUrl = blobAvatarCache.get(oldestKey);
        if (oldestUrl) URL.revokeObjectURL(oldestUrl);
        blobAvatarCache.delete(oldestKey);
      }
    }
    blobAvatarCache.set(dataUri, url);
    return url;
  } catch {
    return "";
  }
}

function ProfileAvatar({
  name,
  avatarData,
  seed,
  size = "md",
}: {
  name?: string;
  avatarData?: string;
  avatarUrl?: string;
  seed: string;
  size?: "xs" | "sm" | "md" | "lg";
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const src = dataUriToBlobUrl(avatarData);
  useEffect(() => {
    setImgFailed(false);
  }, [src]);
  const dim =
    size === "lg"
      ? "h-12 w-12 text-sm"
      : size === "sm"
        ? "h-9 w-9 text-[11px]"
        : size === "xs"
          ? "h-[30px] w-[30px] text-[10px]"
          : "h-11 w-11 text-xs";
  const initials = initialsFrom(name) || "?";

  if (src && !imgFailed) {
    return (
      <img
        src={src}
        alt={name || "Profile avatar"}
        loading="lazy"
        onError={() => setImgFailed(true)}
        className={`${dim} rounded-full object-cover shrink-0 border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]`}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className={`${dim} rounded-full shrink-0 flex items-center justify-center font-semibold border border-[var(--pc-border)] ${avatarToneFor(seed || name || "p")}`}
    >
      {initials}
    </div>
  );
}

function CompanyLogo({
  name,
  logoData,
  seed,
  size = "md",
}: {
  name?: string;
  logoData?: string;
  seed: string;
  size?: "sm" | "md" | "lg";
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const src = dataUriToBlobUrl(logoData);
  useEffect(() => {
    setImgFailed(false);
  }, [src]);
  const dim = size === "lg" ? "h-12 w-12 text-sm" : size === "sm" ? "h-9 w-9 text-[11px]" : "h-11 w-11 text-xs";
  const initials = initialsFrom(name) || "";

  if (src && !imgFailed) {
    return (
      <img
        src={src}
        alt={name || "Company logo"}
        loading="lazy"
        onError={() => setImgFailed(true)}
        className={`${dim} rounded-lg object-cover shrink-0 border border-[var(--pc-border)] bg-[var(--pc-surface)]`}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className={`${dim} rounded-lg shrink-0 flex items-center justify-center font-semibold border border-[var(--pc-border)] ${avatarToneFor(seed || name || "org")}`}
    >
      {initials || <Building2 className="h-4 w-4" />}
    </div>
  );
}

/**
 * Formats LinkedIn post & comment text with clean paragraphs, accent-styled #hashtags,
 * and clickable links—mirroring the native LinkedIn reading experience.
 */
function FormattedPostText({
  text,
  clampLines,
  leadingMention,
}: {
  text?: string;
  clampLines?: number;
  leadingMention?: string;
}) {
  const cleaned = (text || "")
    .replace(/^(?:Feed post\s*\n|Feed post\s+|Boost\s*\n|•\s*You\s*\n|·\s*You\s*\n)+/i, "")
    .trim();
  if (!cleaned) return null;

  const mentionPrefix =
    leadingMention && cleaned.toLowerCase().startsWith(leadingMention.toLowerCase())
      ? cleaned.slice(0, leadingMention.length)
      : "";

  const tokenRe = /(https?:\/\/[^\s)]+|#[A-Za-z0-9_À-ÿ]+)/g;
  const renderLine = (line: string, lineIdx: number, isFirstLineOfPost = false) => {
    let prefixEl: React.ReactNode = null;
    let bodyLine = line;
    if (isFirstLineOfPost && mentionPrefix && line.toLowerCase().startsWith(mentionPrefix.toLowerCase())) {
      prefixEl = <span className="font-semibold text-[var(--pc-accent)]">{line.slice(0, mentionPrefix.length)}</span>;
      bodyLine = line.slice(mentionPrefix.length);
    }
    const parts = bodyLine.split(tokenRe);
    return (
      <span key={lineIdx}>
        {prefixEl}
        {parts.map((part, i) => {
          if (!part) return null;
          if (/^https?:\/\//i.test(part)) {
            return (
              <a
                key={i}
                href={part}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="text-[var(--pc-accent)] hover:underline break-all"
              >
                {part}
              </a>
            );
          }
          if (part.startsWith("#") && part.length > 1) {
            return (
              <span key={i} className="font-medium text-[var(--pc-accent)]">
                {part}
              </span>
            );
          }
          return <span key={i}>{part}</span>;
        })}
      </span>
    );
  };

  const clampClass =
    clampLines === 4
      ? "line-clamp-4"
      : clampLines === 5
        ? "line-clamp-5"
        : clampLines === 6
          ? "line-clamp-6"
          : "";

  if (clampClass) {
    const lines = cleaned.split("\n");
    return (
      <div className={`text-[14px] text-[var(--pc-text)] whitespace-pre-wrap leading-[1.6] break-words ${clampClass}`}>
        {lines.map((line, idx) => (
          <span key={idx}>
            {renderLine(line, idx, idx === 0)}
            {idx < lines.length - 1 ? "\n" : null}
          </span>
        ))}
      </div>
    );
  }

  // Render blank-line separated paragraphs with authentic LinkedIn vertical rhythm.
  const paragraphs = cleaned.split(/\n{2,}/);
  return (
    <div className="text-[14px] text-[var(--pc-text)] leading-[1.6] break-words space-y-3">
      {paragraphs.map((para, pIdx) => {
        const pLines = para.split("\n");
        return (
          <p key={pIdx} className="m-0 whitespace-pre-wrap">
            {pLines.map((line, idx) => (
              <span key={idx}>
                {renderLine(line, idx, pIdx === 0 && idx === 0)}
                {idx < pLines.length - 1 ? "\n" : null}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}

type NotifFilter = "all" | "jobs" | "my_posts" | "mentions";

export default function App() {
  const [scheme, setScheme] = useColorScheme();
  const [signedIn, setSignedIn] = useState(() => api.isSignedIn());
  const [hash, setHash] = useState(() => window.location.hash);
  const [tab, setTab] = useState<Tab>(() => tabFromHash(window.location.hash));
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);

  const [counts, setCounts] = useState<Record<string, number>>({});
  const [recentRuns, setRecentRuns] = useState<IngestRunRecord[]>([]);
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [profilesSummary, setProfilesSummary] = useState<ProfilesSummary | null>(null);
  const [profilesTotal, setProfilesTotal] = useState<number>(0);
  const [profilesHasMore, setProfilesHasMore] = useState<boolean>(false);
  const [profilesLoadingMore, setProfilesLoadingMore] = useState<boolean>(false);
  const [profilesSearching, setProfilesSearching] = useState<boolean>(false);
  const [profilesLoaded, setProfilesLoaded] = useState<boolean>(false);
  const [profileSuggestions, setProfileSuggestions] = useState<ProfileSuggestion[]>([]);
  const [suggestOpen, setSuggestOpen] = useState<boolean>(false);
  const [suggestIndex, setSuggestIndex] = useState<number>(-1);
  const profileQuerySeqRef = useRef<number>(0);
  const profileSuggestSeqRef = useRef<number>(0);
  const profileSearchBoxRef = useRef<HTMLDivElement | null>(null);
  const profilesLoadMoreRef = useRef<HTMLDivElement | null>(null);
  const [profileSort, setProfileSort] = useState<string>("last_engagement");
  const [profileDetailFilter, setProfileDetailFilter] = useState<string>("");
  const [profileOnlyNamed, setProfileOnlyNamed] = useState<boolean>(true);
  const [profileHasMessages, setProfileHasMessages] = useState<boolean>(false);
  const [profileHasEngagement, setProfileHasEngagement] = useState<boolean>(false);
  const [profileConnectedOnly, setProfileConnectedOnly] = useState<boolean>(false);
  const [connections, setConnections] = useState<ConnectionRow[]>([]);
  const [connectionsSummary, setConnectionsSummary] = useState<ConnectionsSummary | null>(null);
  const [connectionsTotal, setConnectionsTotal] = useState<number>(0);
  const [connectionsHasMore, setConnectionsHasMore] = useState<boolean>(false);
  const [connectionsLoadingMore, setConnectionsLoadingMore] = useState<boolean>(false);
  const [connectionsSearching, setConnectionsSearching] = useState<boolean>(false);
  const [connectionsLoaded, setConnectionsLoaded] = useState<boolean>(false);
  const [connSort, setConnSort] = useState<string>("connected_at");
  const [connDetailFilter, setConnDetailFilter] = useState<string>("");
  const [connSourceFilter, setConnSourceFilter] = useState<string>("");
  const [connHasMessages, setConnHasMessages] = useState<boolean>(false);
  const [connHasEngagement, setConnHasEngagement] = useState<boolean>(false);
  const [connHasEmail, setConnHasEmail] = useState<boolean>(false);
  const [connSuggestions, setConnSuggestions] = useState<ProfileSuggestion[]>([]);
  const [connSuggestOpen, setConnSuggestOpen] = useState<boolean>(false);
  const [connSuggestIndex, setConnSuggestIndex] = useState<number>(-1);
  const connQuerySeqRef = useRef<number>(0);
  const connSuggestSeqRef = useRef<number>(0);
  const connSearchBoxRef = useRef<HTMLDivElement | null>(null);
  const connectionsLoadMoreRef = useRef<HTMLDivElement | null>(null);
  const [follows, setFollows] = useState<FollowRow[]>([]);
  const [followsSummary, setFollowsSummary] = useState<FollowsSummary | null>(null);
  const [followsTotal, setFollowsTotal] = useState<number>(0);
  const [followsHasMore, setFollowsHasMore] = useState<boolean>(false);
  const [followsLoadingMore, setFollowsLoadingMore] = useState<boolean>(false);
  const [followsSearching, setFollowsSearching] = useState<boolean>(false);
  const [followsLoaded, setFollowsLoaded] = useState<boolean>(false);
  const [followSort, setFollowSort] = useState<string>("recent");
  const [followDetailFilter, setFollowDetailFilter] = useState<string>("");
  const [followConnFilter, setFollowConnFilter] = useState<string>("");
  const [followMutualOnly, setFollowMutualOnly] = useState<boolean>(false);
  const [followHasMessages, setFollowHasMessages] = useState<boolean>(false);
  const [followHasEngagement, setFollowHasEngagement] = useState<boolean>(false);
  const [followSuggestions, setFollowSuggestions] = useState<ProfileSuggestion[]>([]);
  const [followSuggestOpen, setFollowSuggestOpen] = useState<boolean>(false);
  const [followSuggestIndex, setFollowSuggestIndex] = useState<number>(-1);
  const followQuerySeqRef = useRef<number>(0);
  const followSuggestSeqRef = useRef<number>(0);
  const followSearchBoxRef = useRef<HTMLDivElement | null>(null);
  const followsLoadMoreRef = useRef<HTMLDivElement | null>(null);
  const [companies, setCompanies] = useState<OrganizationRow[]>([]);
  const [companiesSummary, setCompaniesSummary] = useState<OrganizationsSummary | null>(null);
  const [companiesTotal, setCompaniesTotal] = useState<number>(0);
  const [companiesHasMore, setCompaniesHasMore] = useState<boolean>(false);
  const [companiesLoadingMore, setCompaniesLoadingMore] = useState<boolean>(false);
  const [companiesSearching, setCompaniesSearching] = useState<boolean>(false);
  const [companiesLoaded, setCompaniesLoaded] = useState<boolean>(false);
  const [companySort, setCompanySort] = useState<string>("people");
  const [companyScope, setCompanyScope] = useState<string>("");
  const [activeCompany, setActiveCompany] = useState<OrganizationDetail | null>(null);
  const [companyRoleFilter, setCompanyRoleFilter] = useState<"all" | "current" | "past" | "connected">("all");
  const [companyPeopleSearch, setCompanyPeopleSearch] = useState<string>("");
  const companyQuerySeqRef = useRef<number>(0);
  const [posts, setPosts] = useState<PostRecord[]>([]);
  const [myPosts, setMyPosts] = useState<MyPostRow[]>([]);
  const [myPostsSummary, setMyPostsSummary] = useState<MyPostsSummary | null>(null);
  const [myPostsSort, setMyPostsSort] = useState<string>("impressions");
  const [creatorPostsUrl, setCreatorPostsUrl] = useState("https://www.linkedin.com/creator/grow/manage-content/posts/");
  const [trackedPosts, setTrackedPosts] = useState<TrackedPostRow[]>([]);
  const [activeTracked, setActiveTracked] = useState<TrackedPostDetail | null>(null);
  const [trackUrlInput, setTrackUrlInput] = useState("");
  const [trackTitleInput, setTrackTitleInput] = useState("");
  const [trackSponsoredInput, setTrackSponsoredInput] = useState(true);
  const [trackPriorityInput, setTrackPriorityInput] = useState(true);
  const [trackBusy, setTrackBusy] = useState(false);
  const [audienceDetailFilter, setAudienceDetailFilter] = useState<"all" | "full" | "missing">("all");
  const [audienceSearch, setAudienceSearch] = useState("");
  const [audienceViewMode, setAudienceViewMode] = useState<"threads" | "people">("threads");
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [chatFilter, setChatFilter] = useState<"all" | "dm" | "group">("all");
  const [showChatInfo, setShowChatInfo] = useState(false);
  const [chatScrolledUp, setChatScrolledUp] = useState(false);
  const [editingConvNote, setEditingConvNote] = useState(false);
  const [convNoteDraft, setConvNoteDraft] = useState("");
  const [savingConvNote, setSavingConvNote] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [notifFilter, setNotifFilter] = useState<NotifFilter>("all");
  const [notifSearch, setNotifSearch] = useState<string>("");
  const [expandedNotifs, setExpandedNotifs] = useState<Record<string, boolean>>({});
  const [catchupEvents, setCatchupEvents] = useState<CatchupEventRow[]>([]);
  const [catchupSummary, setCatchupSummary] = useState<CatchupSummary | null>(null);
  const [catchupCategory, setCatchupCategory] = useState<string>("all");
  const [catchupScope, setCatchupScope] = useState<"all" | "never_messaged" | "has_chat">("all");
  const [catchupSearch, setCatchupSearch] = useState<string>("");
  const [catchupPitch, setCatchupPitch] = useState<string>(() => {
    try {
      return localStorage.getItem("pulse_catchup_commercial_pitch") || "";
    } catch {
      return "";
    }
  });
  const [catchupDraftId, setCatchupDraftId] = useState<string | null>(null);
  const [catchupDraftText, setCatchupDraftText] = useState<string>("");
  const [tokens, setTokens] = useState<IngestTokenMeta[]>([]);

  const [query, setQuery] = useState("");
  const [err, setErr] = useState("");

  // Global search state (Overview quick preview + ⌘K shortcut)
  const [searchQuery, setSearchQuery] = useState("");
  const [quickSearchResp, setQuickSearchResp] = useState<GlobalSearchResponse | null>(null);
  const [quickSearching, setQuickSearching] = useState(false);

  // Detail drawers
  const [selectedProfile, setSelectedProfile] = useState<{
    profile: ProfileRecord;
    posts: PostRecord[];
    messages: MessageRecord[];
    conversations?: ConversationRecord[];
    latest_conversation_id?: string;
    experiences?: ProfileExperienceRow[];
  } | null>(null);
  const [profileNoteDraft, setProfileNoteDraft] = useState("");
  const [selectedPost, setSelectedPost] = useState<{
    post: PostRecord;
    comments: CommentRecord[];
    threads?: ThreadedComment[];
  } | null>(null);
  const [selectedConv, setSelectedConv] = useState<{
    conversation: ConversationRecord;
    messages: MessageRecord[];
    totalMessages: number;
    hasMore: boolean;
    loadingOlder: boolean;
  } | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const convListRef = useRef<HTMLDivElement | null>(null);
  const openedModalFromHashRef = useRef<string | null>(null);
  const chatAnchorModeRef = useRef<"bottom" | "prepend" | "none">("none");
  const prevScrollHeightRef = useRef<number>(0);

  // Connect & Tokens state
  const [newTokenLabel, setNewTokenLabel] = useState("Chrome Extension");
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // CSV Import state
  const [csvStatus, setCsvStatus] = useState("");
  const [csvBusy, setCsvBusy] = useState(false);

  useEffect(() => {
    return api.onAuthChange(() => setSignedIn(api.isSignedIn()));
  }, []);

  useEffect(() => {
    const onHash = () => {
      setHash(window.location.hash);
      setTab(tabFromHash(window.location.hash));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Complete MCP OAuth redirect once signed in.
  useEffect(() => {
    if (!signedIn) return;
    if (isSigninHash(hash)) {
      const target = oauthTargetFromHash(hash);
      if (target) {
        window.location.replace(target);
      }
    }
  }, [signedIn, hash]);

  const loadTrackedDetail = useCallback(async (id: string) => {
    if (!api.isSignedIn() || !id) return;
    setErr("");
    try {
      const detail = await api.read<TrackedPostDetail>("tracked_post.get", { id });
      setActiveTracked(detail);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, [
    myPostsSort,
    profileSort,
    profileDetailFilter,
    profileOnlyNamed,
    profileHasMessages,
    profileHasEngagement,
    profileConnectedOnly,
  ]);

  const navigate = (next: Tab) => {
    const sameTab = next === tab;
    openedModalFromHashRef.current = null;
    window.location.hash = `#/${next === "overview" ? "" : next}`;
    setTab(next);
    setActiveTracked(null);
    setActiveCompany(null);
    setSelectedProfile(null);
    setSelectedPost(null);
    if (next === "messages") {
      setSelectedConv(null);
    }
    setMobileMenu(false);
    setQuery("");
    setErr("");
    if ((next === "followers" || next === "following") && next !== tab) {
      setFollows([]);
      setFollowsSummary(null);
      setFollowsTotal(0);
      setFollowsHasMore(false);
      setFollowsLoaded(false);
    }
    if (sameTab && next !== "import" && next !== "guide") {
      void loadTab(next, "");
    }
  };

  const openTrackedPage = (trackedId: string) => {
    openedModalFromHashRef.current = null;
    setSelectedProfile(null);
    setSelectedPost(null);
    window.location.hash = trackedHref(trackedId);
    setTab("tracked");
    setAudienceDetailFilter("all");
    setAudienceSearch("");
    void loadTrackedDetail(trackedId);
  };

  const loadCompanyDetail = useCallback(async (id: string) => {
    if (!api.isSignedIn() || !id) return;
    setErr("");
    try {
      const detail = await api.read<OrganizationDetail>("organization.get", { id });
      setActiveCompany(detail);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, []);

  const openCompanyPage = (orgId: string) => {
    openedModalFromHashRef.current = null;
    setSelectedProfile(null);
    setSelectedPost(null);
    window.location.hash = companyHref(orgId);
    setTab("companies");
    setCompanyRoleFilter("all");
    setCompanyPeopleSearch("");
    void loadCompanyDetail(orgId);
  };

  const loadTab = useCallback(async (activeTab: Tab, q = "") => {
    if (!api.isSignedIn()) {
      api.signOut();
      setSignedIn(false);
      return;
    }
    setErr("");
    try {
      if (activeTab === "overview") {
        const data = await api.read<{ counts: Record<string, number>; recent_runs: IngestRunRecord[] }>(
          "stats.overview",
        );
        setCounts(data.counts || {});
        setRecentRuns(data.recent_runs || []);
      } else if (activeTab === "profiles") {
        const seq = ++profileQuerySeqRef.current;
        setProfilesSearching(true);
        const effectiveSort = q.trim() && profileSort === "last_engagement" ? "relevance" : profileSort;
        const data = await api.read<{
          items: ProfileRecord[];
          total?: number;
          has_more?: boolean;
          summary?: ProfilesSummary;
        }>("profile.list", {
          query: q,
          sort: effectiveSort,
          detail_level: profileDetailFilter,
          only_named: profileOnlyNamed,
          has_messages: profileHasMessages,
          has_engagement: profileHasEngagement,
          connected_only: profileConnectedOnly,
          limit: 48,
          offset: 0,
        });
        if (seq !== profileQuerySeqRef.current) return;
        const items = data.items || [];
        setProfiles(items);
        setProfilesTotal(typeof data.total === "number" ? data.total : items.length);
        setProfilesHasMore(Boolean(data.has_more));
        setProfilesSummary(data.summary || null);
        setProfilesSearching(false);
        setProfilesLoaded(true);
      } else if (activeTab === "connections") {
        const seq = ++connQuerySeqRef.current;
        setConnectionsSearching(true);
        const effectiveSort = q.trim() && connSort === "connected_at" ? "relevance" : connSort;
        const data = await api.read<{
          items: ConnectionRow[];
          total?: number;
          has_more?: boolean;
          summary?: ConnectionsSummary;
        }>("connection.list", {
          query: q,
          sort: effectiveSort,
          detail_level: connDetailFilter,
          source: connSourceFilter,
          has_messages: connHasMessages,
          has_engagement: connHasEngagement,
          has_email: connHasEmail,
          limit: 48,
          offset: 0,
        });
        if (seq !== connQuerySeqRef.current) return;
        const items = data.items || [];
        setConnections(items);
        setConnectionsTotal(typeof data.total === "number" ? data.total : items.length);
        setConnectionsHasMore(Boolean(data.has_more));
        setConnectionsSummary(data.summary || null);
        setConnectionsSearching(false);
        setConnectionsLoaded(true);
      } else if (activeTab === "followers" || activeTab === "following") {
        const dir = activeTab === "followers" ? "follower" : "following";
        const seq = ++followQuerySeqRef.current;
        setFollowsSearching(true);
        const effectiveSort = q.trim() && followSort === "recent" ? "relevance" : followSort;
        const data = await api.read<{
          items: FollowRow[];
          total?: number;
          has_more?: boolean;
          summary?: FollowsSummary;
        }>("follow.list", {
          direction: dir,
          query: q,
          sort: effectiveSort,
          detail_level: followDetailFilter,
          connected_filter: followConnFilter,
          mutual_only: followMutualOnly,
          has_messages: followHasMessages,
          has_engagement: followHasEngagement,
          limit: 48,
          offset: 0,
        });
        if (seq !== followQuerySeqRef.current) return;
        const items = data.items || [];
        setFollows(items);
        setFollowsTotal(typeof data.total === "number" ? data.total : items.length);
        setFollowsHasMore(Boolean(data.has_more));
        setFollowsSummary(data.summary || null);
        setFollowsSearching(false);
        setFollowsLoaded(true);
      } else if (activeTab === "companies") {
        const deepCompanyId = companyIdFromHash(window.location.hash);
        if (deepCompanyId) {
          const detail = await api.read<OrganizationDetail>("organization.get", { id: deepCompanyId });
          setActiveCompany(detail);
        } else {
          setActiveCompany(null);
          const seq = ++companyQuerySeqRef.current;
          setCompaniesSearching(true);
          const data = await api.read<{
            items: OrganizationRow[];
            total?: number;
            has_more?: boolean;
            summary?: OrganizationsSummary;
          }>("organization.list", {
            query: q,
            sort: companySort,
            scope: companyScope,
            limit: 48,
            offset: 0,
          });
          if (seq !== companyQuerySeqRef.current) return;
          const items = data.items || [];
          setCompanies(items);
          setCompaniesTotal(typeof data.total === "number" ? data.total : items.length);
          setCompaniesHasMore(Boolean(data.has_more));
          setCompaniesSummary(data.summary || null);
          setCompaniesSearching(false);
          setCompaniesLoaded(true);
        }
      } else if (activeTab === "posts") {
        const data = await api.read<{ items: PostRecord[] }>("post.list", { query: q, limit: 80 });
        setPosts(data.items || []);
      } else if (activeTab === "my-posts") {
        const data = await api.read<MyPostsResponse>("my_posts.list", {
          query: q,
          sort: myPostsSort,
          limit: 200,
        });
        setMyPosts(data.items || []);
        setMyPostsSummary(data.summary || null);
        if (data.creator_posts_url) setCreatorPostsUrl(data.creator_posts_url);
      } else if (activeTab === "tracked") {
        const deepId = trackedIdFromHash(window.location.hash);
        if (deepId) {
          const detail = await api.read<TrackedPostDetail>("tracked_post.get", { id: deepId });
          setActiveTracked(detail);
        } else {
          setActiveTracked(null);
          const data = await api.read<{ items: TrackedPostRow[] }>("tracked_post.list", { query: q, limit: 80 });
          setTrackedPosts(data.items || []);
        }
      } else if (activeTab === "messages") {
        const data = await api.read<{ items: ConversationRecord[] }>("conversation.list", {
          query: q,
          chat_type: chatFilter === "all" ? "" : chatFilter,
          limit: 120,
        });
        setConversations(data.items || []);
      } else if (activeTab === "notifications") {
        const data = await api.read<{ items: NotificationRecord[] }>("notification.list", { query: q, limit: 150 });
        setNotifications(data.items || []);
      } else if (activeTab === "catch-up") {
        const data = await api.read<{ items: CatchupEventRow[]; summary?: CatchupSummary }>("catchup.list", {
          query: catchupSearch,
          category: catchupCategory === "all" ? "" : catchupCategory,
          scope: catchupScope === "all" ? "" : catchupScope,
          limit: 200,
        });
        setCatchupEvents(data.items || []);
        setCatchupSummary(data.summary || null);
      } else if (activeTab === "connect") {
        const data = await api.read<{ items: IngestTokenMeta[] }>("token.list");
        setTokens(data.items || []);
      }
    } catch (e) {
      const status = (e as { status?: number })?.status;
      if (status === 401) {
        api.signOut();
        setSignedIn(false);
        return;
      }
      setErr(errorMessage(e));
      if (activeTab === "profiles") setProfilesSearching(false);
      if (activeTab === "connections") setConnectionsSearching(false);
      if (activeTab === "followers" || activeTab === "following") setFollowsSearching(false);
      if (activeTab === "companies") setCompaniesSearching(false);
    }
  }, [
    myPostsSort,
    profileSort,
    profileDetailFilter,
    profileOnlyNamed,
    profileHasMessages,
    profileHasEngagement,
    profileConnectedOnly,
    connSort,
    connDetailFilter,
    connSourceFilter,
    connHasMessages,
    connHasEngagement,
    connHasEmail,
    followSort,
    followDetailFilter,
    followConnFilter,
    followMutualOnly,
    followHasMessages,
    followHasEngagement,
    companySort,
    companyScope,
    chatFilter,
    catchupCategory,
    catchupScope,
    catchupSearch,
  ]);

  const loadMoreProfiles = useCallback(async () => {
    if (!api.isSignedIn() || tab !== "profiles" || !profilesHasMore || profilesLoadingMore) return;
    setProfilesLoadingMore(true);
    const seq = profileQuerySeqRef.current;
    try {
      const effectiveSort = query.trim() && profileSort === "last_engagement" ? "relevance" : profileSort;
      const data = await api.read<{
        items: ProfileRecord[];
        total?: number;
        has_more?: boolean;
      }>("profile.list", {
        query,
        sort: effectiveSort,
        detail_level: profileDetailFilter,
        only_named: profileOnlyNamed,
        has_messages: profileHasMessages,
        has_engagement: profileHasEngagement,
        connected_only: profileConnectedOnly,
        limit: 48,
        offset: profiles.length,
      });
      if (seq !== profileQuerySeqRef.current) return;
      const incoming = data.items || [];
      setProfiles((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const merged = [...prev];
        for (const item of incoming) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
      if (typeof data.total === "number") setProfilesTotal(data.total);
      setProfilesHasMore(Boolean(data.has_more));
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setProfilesLoadingMore(false);
    }
  }, [
    tab,
    profilesHasMore,
    profilesLoadingMore,
    profiles.length,
    query,
    profileSort,
    profileDetailFilter,
    profileOnlyNamed,
    profileHasMessages,
    profileHasEngagement,
    profileConnectedOnly,
  ]);

  // Live debounced FTS5 filtering on Profiles tab as you type (150ms); immediate on empty query/tab entry.
  useEffect(() => {
    if (!signedIn || tab !== "profiles") return;
    if (!query.trim()) {
      void loadTab("profiles", "");
      return;
    }
    const timer = window.setTimeout(() => {
      void loadTab("profiles", query);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [signedIn, tab, query, loadTab]);

  // Sub-millisecond FTS5 typeahead suggestions dropdown (90ms debounce).
  useEffect(() => {
    if (!signedIn || tab !== "profiles") {
      setProfileSuggestions([]);
      setSuggestOpen(false);
      return;
    }
    const q = query.trim();
    if (!q) {
      setProfileSuggestions([]);
      setSuggestOpen(false);
      setSuggestIndex(-1);
      return;
    }
    const seq = ++profileSuggestSeqRef.current;
    const timer = window.setTimeout(() => {
      void api
        .read<{ items: ProfileSuggestion[] }>("profile.suggest", { query: q, limit: 8 })
        .then((res) => {
          if (seq !== profileSuggestSeqRef.current) return;
          setProfileSuggestions(res.items || []);
          setSuggestIndex(-1);
        })
        .catch(() => {
          if (seq !== profileSuggestSeqRef.current) return;
          setProfileSuggestions([]);
        });
    }, 90);
    return () => window.clearTimeout(timer);
  }, [signedIn, tab, query]);

  // Close typeahead dropdown when clicking outside the search container.
  useEffect(() => {
    if (!suggestOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (profileSearchBoxRef.current && !profileSearchBoxRef.current.contains(e.target as Node)) {
        setSuggestOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [suggestOpen]);

  // Automatic smooth infinite scroll when sentinel enters viewport on Profiles tab.
  useEffect(() => {
    if (!signedIn || tab !== "profiles" || !profilesHasMore) return;
    const el = profilesLoadMoreRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void loadMoreProfiles();
        }
      },
      { rootMargin: "320px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [signedIn, tab, profilesHasMore, loadMoreProfiles]);

  const loadMoreConnections = useCallback(async () => {
    if (!api.isSignedIn() || tab !== "connections" || !connectionsHasMore || connectionsLoadingMore) return;
    setConnectionsLoadingMore(true);
    const seq = connQuerySeqRef.current;
    try {
      const effectiveSort = query.trim() && connSort === "connected_at" ? "relevance" : connSort;
      const data = await api.read<{
        items: ConnectionRow[];
        total?: number;
        has_more?: boolean;
      }>("connection.list", {
        query,
        sort: effectiveSort,
        detail_level: connDetailFilter,
        source: connSourceFilter,
        has_messages: connHasMessages,
        has_engagement: connHasEngagement,
        has_email: connHasEmail,
        limit: 48,
        offset: connections.length,
      });
      if (seq !== connQuerySeqRef.current) return;
      const incoming = data.items || [];
      setConnections((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const merged = [...prev];
        for (const item of incoming) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
      if (typeof data.total === "number") setConnectionsTotal(data.total);
      setConnectionsHasMore(Boolean(data.has_more));
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setConnectionsLoadingMore(false);
    }
  }, [
    tab,
    connectionsHasMore,
    connectionsLoadingMore,
    connections.length,
    query,
    connSort,
    connDetailFilter,
    connSourceFilter,
    connHasMessages,
    connHasEngagement,
    connHasEmail,
  ]);

  // Live debounced FTS5 filtering on Connections tab as you type (150ms); immediate on empty query/tab entry.
  useEffect(() => {
    if (!signedIn || tab !== "connections") return;
    if (!query.trim()) {
      void loadTab("connections", "");
      return;
    }
    const timer = window.setTimeout(() => {
      void loadTab("connections", query);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [signedIn, tab, query, loadTab]);

  // Sub-millisecond FTS5 typeahead suggestions on Connections tab (90ms debounce).
  useEffect(() => {
    if (!signedIn || tab !== "connections") {
      setConnSuggestions([]);
      setConnSuggestOpen(false);
      return;
    }
    const q = query.trim();
    if (!q) {
      setConnSuggestions([]);
      setConnSuggestOpen(false);
      setConnSuggestIndex(-1);
      return;
    }
    const seq = ++connSuggestSeqRef.current;
    const timer = window.setTimeout(() => {
      void api
        .read<{ items: ProfileSuggestion[] }>("connection.suggest", { query: q, limit: 8 })
        .then((res) => {
          if (seq !== connSuggestSeqRef.current) return;
          setConnSuggestions(res.items || []);
          setConnSuggestIndex(-1);
        })
        .catch(() => {
          if (seq !== connSuggestSeqRef.current) return;
          setConnSuggestions([]);
        });
    }, 90);
    return () => window.clearTimeout(timer);
  }, [signedIn, tab, query]);

  useEffect(() => {
    if (!connSuggestOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (connSearchBoxRef.current && !connSearchBoxRef.current.contains(e.target as Node)) {
        setConnSuggestOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [connSuggestOpen]);

  useEffect(() => {
    if (!signedIn || tab !== "connections" || !connectionsHasMore) return;
    const el = connectionsLoadMoreRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void loadMoreConnections();
        }
      },
      { rootMargin: "320px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [signedIn, tab, connectionsHasMore, loadMoreConnections]);

  const exportConnectionsCSV = () => {
    const headers = [
      "Name",
      "Headline",
      "Role",
      "Company",
      "Location",
      "Email",
      "Followers",
      "Detail Level",
      "Messages",
      "Last Engagement",
      "Connected On",
      "Source",
      "LinkedIn URL",
    ];
    const rows = connections.map((c) => [
      c.full_name || c.public_id || "",
      c.headline || "",
      c.current_title || "",
      cleanCompanyDisplay(c.current_company),
      c.location || "",
      c.email || "",
      c.follower_count || 0,
      c.detail_level || "card",
      c.messages_count || 0,
      c.last_engagement_at || "",
      c.connected_at || "",
      c.source || "",
      safeProfileLinkedInUrl(c.profile_url, c.full_name) || "",
    ]);
    const csv = [headers.map(csvEscapeCell).join(","), ...rows.map((r) => r.map(csvEscapeCell).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pulse-connections-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const loadMoreFollows = useCallback(async () => {
    const isFollowTab = tab === "followers" || tab === "following";
    if (!api.isSignedIn() || !isFollowTab || !followsHasMore || followsLoadingMore) return;
    setFollowsLoadingMore(true);
    const seq = followQuerySeqRef.current;
    const dir = tab === "followers" ? "follower" : "following";
    try {
      const effectiveSort = query.trim() && followSort === "recent" ? "relevance" : followSort;
      const data = await api.read<{
        items: FollowRow[];
        total?: number;
        has_more?: boolean;
      }>("follow.list", {
        direction: dir,
        query,
        sort: effectiveSort,
        detail_level: followDetailFilter,
        connected_filter: followConnFilter,
        mutual_only: followMutualOnly,
        has_messages: followHasMessages,
        has_engagement: followHasEngagement,
        limit: 48,
        offset: follows.length,
      });
      if (seq !== followQuerySeqRef.current) return;
      const incoming = data.items || [];
      setFollows((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const merged = [...prev];
        for (const item of incoming) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
      if (typeof data.total === "number") setFollowsTotal(data.total);
      setFollowsHasMore(Boolean(data.has_more));
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setFollowsLoadingMore(false);
    }
  }, [
    tab,
    followsHasMore,
    followsLoadingMore,
    follows.length,
    query,
    followSort,
    followDetailFilter,
    followConnFilter,
    followMutualOnly,
    followHasMessages,
    followHasEngagement,
  ]);

  useEffect(() => {
    if (!signedIn || (tab !== "followers" && tab !== "following")) return;
    if (!query.trim()) {
      void loadTab(tab, "");
      return;
    }
    const timer = window.setTimeout(() => {
      void loadTab(tab, query);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [signedIn, tab, query, loadTab]);

  useEffect(() => {
    if (!signedIn || (tab !== "followers" && tab !== "following")) {
      setFollowSuggestions([]);
      setFollowSuggestOpen(false);
      return;
    }
    const q = query.trim();
    if (!q) {
      setFollowSuggestions([]);
      setFollowSuggestOpen(false);
      setFollowSuggestIndex(-1);
      return;
    }
    const dir = tab === "followers" ? "follower" : "following";
    const seq = ++followSuggestSeqRef.current;
    const timer = window.setTimeout(() => {
      void api
        .read<{ items: ProfileSuggestion[] }>("follow.suggest", { direction: dir, query: q, limit: 8 })
        .then((res) => {
          if (seq !== followSuggestSeqRef.current) return;
          setFollowSuggestions(res.items || []);
          setFollowSuggestIndex(-1);
        })
        .catch(() => {
          if (seq !== followSuggestSeqRef.current) return;
          setFollowSuggestions([]);
        });
    }, 90);
    return () => window.clearTimeout(timer);
  }, [signedIn, tab, query]);

  useEffect(() => {
    if (!followSuggestOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (followSearchBoxRef.current && !followSearchBoxRef.current.contains(e.target as Node)) {
        setFollowSuggestOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [followSuggestOpen]);

  useEffect(() => {
    if (!signedIn || (tab !== "followers" && tab !== "following") || !followsHasMore) return;
    const el = followsLoadMoreRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void loadMoreFollows();
        }
      },
      { rootMargin: "320px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [signedIn, tab, followsHasMore, loadMoreFollows]);

  const exportFollowsCSV = (dirLabel: "followers" | "following") => {
    const headers = [
      "Name",
      "Headline",
      "Company",
      "Location",
      "Connected",
      "Mutual",
      "Followers",
      "Messages",
      "Last Engagement",
      "LinkedIn URL",
    ];
    const rows = follows.map((f) => [
      f.full_name || f.public_id || "",
      f.headline || "",
      cleanCompanyDisplay(f.current_company),
      f.location || "",
      f.is_connected ? "1st" : "no",
      f.is_mutual ? "yes" : "no",
      f.follower_count || 0,
      f.messages_count || 0,
      f.last_engagement_at || "",
      safeProfileLinkedInUrl(f.profile_url, f.full_name) || "",
    ]);
    const csv = [headers.map(csvEscapeCell).join(","), ...rows.map((r) => r.map(csvEscapeCell).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pulse-${dirLabel}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const loadMoreCompanies = useCallback(async () => {
    if (!api.isSignedIn() || tab !== "companies" || activeCompany || !companiesHasMore || companiesLoadingMore) return;
    setCompaniesLoadingMore(true);
    const seq = companyQuerySeqRef.current;
    try {
      const data = await api.read<{
        items: OrganizationRow[];
        total?: number;
        has_more?: boolean;
      }>("organization.list", {
        query,
        sort: companySort,
        scope: companyScope,
        limit: 48,
        offset: companies.length,
      });
      if (seq !== companyQuerySeqRef.current) return;
      const incoming = data.items || [];
      setCompanies((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const merged = [...prev];
        for (const item of incoming) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
      if (typeof data.total === "number") setCompaniesTotal(data.total);
      setCompaniesHasMore(Boolean(data.has_more));
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setCompaniesLoadingMore(false);
    }
  }, [tab, activeCompany, companiesHasMore, companiesLoadingMore, companies.length, query, companySort, companyScope]);

  const companyHashId = companyIdFromHash(hash);

  useEffect(() => {
    if (!signedIn || tab !== "companies") return;
    if (companyHashId) {
      void loadTab("companies", "");
      return;
    }
    if (!query.trim()) {
      void loadTab("companies", "");
      return;
    }
    const timer = window.setTimeout(() => {
      void loadTab("companies", query);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [signedIn, tab, companyHashId, query, loadTab]);

  const lastAutoRefreshRef = useRef(0);
  const trackedHashId = trackedIdFromHash(hash);

  useEffect(() => {
    if (
      signedIn &&
      tab !== "profiles" &&
      tab !== "connections" &&
      tab !== "followers" &&
      tab !== "following" &&
      tab !== "companies"
    ) {
      lastAutoRefreshRef.current = Date.now();
      const effectiveQ = tab === "messages" ? "" : query;
      void loadTab(tab, effectiveQ);
    }
  }, [signedIn, tab, trackedHashId, loadTab]);

  // Synchronize deep-linked resources (#/profiles/:id, #/posts/:id, #/messages/:id) with URL hash.
  const fetchProfileDetail = useCallback(async (id: string) => {
    if (!api.isSignedIn() || !id) return;
    try {
      const data = await api.read<{
        profile: ProfileRecord;
        posts: PostRecord[];
        messages: MessageRecord[];
        conversations?: ConversationRecord[];
        latest_conversation_id?: string;
        experiences?: ProfileExperienceRow[];
      }>("profile.get", { id });
      setSelectedProfile(data);
      setProfileNoteDraft(data.profile.notes || "");
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  }, []);

  const fetchPostDetail = useCallback(async (id: string) => {
    if (!api.isSignedIn() || !id) return;
    try {
      const data = await api.read<{ post: PostRecord; comments: CommentRecord[]; threads?: ThreadedComment[] }>(
        "post.get",
        { id },
      );
      setSelectedPost(data);
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  }, []);

  const fetchConversationDetail = useCallback(async (id: string) => {
    if (!api.isSignedIn() || !id) return;
    try {
      const data = await api.read<{
        conversation: ConversationRecord;
        messages: MessageRecord[];
        total_messages?: number;
        has_more?: boolean;
      }>("conversation.get", { id, limit: 30, offset: 0 });
      chatAnchorModeRef.current = "bottom";
      setShowChatInfo(false);
      setChatScrolledUp(false);
      setSelectedConv({
        conversation: data.conversation,
        messages: data.messages || [],
        totalMessages: data.total_messages ?? (data.messages?.length || 0),
        hasMore: Boolean(data.has_more),
        loadingOlder: false,
      });
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    const profId = resourceIdFromHash(hash, "profiles");
    if (profId) {
      if (selectedProfile?.profile.id !== profId) {
        void fetchProfileDetail(profId);
      }
    } else if (selectedProfile) {
      setSelectedProfile(null);
    }

    const postId = resourceIdFromHash(hash, "posts");
    if (postId) {
      if (selectedPost?.post.id !== postId) {
        void fetchPostDetail(postId);
      }
    } else if (selectedPost) {
      setSelectedPost(null);
    }

    const convId = resourceIdFromHash(hash, "messages");
    if (convId) {
      if (selectedConv?.conversation.id !== convId) {
        void fetchConversationDetail(convId);
      }
    } else if (tabFromHash(hash) === "messages" && selectedConv && conversations.length === 0) {
      setSelectedConv(null);
    }
  }, [signedIn, hash, fetchProfileDetail, fetchPostDetail, fetchConversationDetail]);

  // Live debounced filtering on Messages tab as you type or switch All / Direct / Groups.
  useEffect(() => {
    if (!signedIn || tab !== "messages") return;
    const ms = query.trim() ? 160 : 0;
    const t = setTimeout(() => {
      void loadTab("messages", query);
    }, ms);
    return () => clearTimeout(t);
  }, [signedIn, tab, query, chatFilter, loadTab]);

  // Auto-open the top conversation on Messages tab when none is explicitly selected (Echo ergonomics).
  useEffect(() => {
    if (!signedIn || tab !== "messages") return;
    if (resourceIdFromHash(hash, "messages")) return;
    if (!selectedConv && conversations.length > 0) {
      void fetchConversationDetail(conversations[0].id);
    }
  }, [signedIn, tab, hash, selectedConv, conversations, fetchConversationDetail]);

  // Scroll highlighted permalink message (?msg=<id>) into view when present.
  const highlightedMessageId = tab === "messages" ? messageIdFromHash(hash) : "";
  useEffect(() => {
    if (!highlightedMessageId || !selectedConv) return;
    const raf = requestAnimationFrame(() => {
      const target = chatScrollRef.current?.querySelector(
        `[data-msg-id="${CSS.escape(highlightedMessageId)}"]`,
      ) as HTMLElement | null;
      if (target) {
        target.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [highlightedMessageId, selectedConv?.conversation.id, selectedConv?.messages.length]);

  const scrollChatToBottom = useCallback((smooth = true) => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    setChatScrolledUp(false);
  }, []);

  const saveConversationNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedConv) return;
    setSavingConvNote(true);
    try {
      const res = await api.write<{ conversation: ConversationRecord }>("conversation.note", {
        id: selectedConv.conversation.id,
        notes: convNoteDraft,
      });
      const updated = res.conversation;
      setSelectedConv((prev) =>
        prev && prev.conversation.id === updated.id ? { ...prev, conversation: updated } : prev,
      );
      setConversations((prev) => prev.map((c) => (c.id === updated.id ? { ...c, notes: updated.notes } : c)));
      setEditingConvNote(false);
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setSavingConvNote(false);
    }
  };

  // Keep active conversation focused & scrolled into view inside the Messages sidebar.
  useEffect(() => {
    const activeId = selectedConv?.conversation.id;
    if (tab !== "messages" || !activeId) return;
    const raf = requestAnimationFrame(() => {
      const container = convListRef.current;
      if (!container) return;
      const target = container.querySelector(`[data-conv-id="${CSS.escape(activeId)}"]`) as HTMLElement | null;
      if (target) {
        target.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [tab, selectedConv?.conversation.id, conversations.length]);

  useEffect(() => {
    if (!selectedProfile && !selectedPost) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (selectedProfile) {
        setSelectedProfile(null);
        if (resourceIdFromHash(window.location.hash, "profiles")) {
          const prev = openedModalFromHashRef.current;
          openedModalFromHashRef.current = null;
          if (prev && prev !== window.location.hash) window.history.back();
          else window.location.hash = "#/profiles";
        }
      } else if (selectedPost) {
        setSelectedPost(null);
        if (resourceIdFromHash(window.location.hash, "posts")) {
          const prev = openedModalFromHashRef.current;
          openedModalFromHashRef.current = null;
          if (prev && prev !== window.location.hash) window.history.back();
          else window.location.hash = "#/posts";
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedProfile, selectedPost]);

  useEffect(() => {
    if (!signedIn) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastAutoRefreshRef.current < 5000) return;
      if (tab === "import" || tab === "guide") return;
      if (tab === "tracked" && trackedIdFromHash(window.location.hash)) return;
      lastAutoRefreshRef.current = Date.now();
      void loadTab(tab, query);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [signedIn, tab, query, loadTab]);

  if (!signedIn) {
    return (
      <SignIn
        onHashRestored={(restored) => {
          setHash(restored);
          setTab(tabFromHash(restored));
        }}
      />
    );
  }

  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  // Global ⌘K / Ctrl+K shortcut to jump straight to Global Search from anywhere in Pulse.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        window.location.hash = "#/search";
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const runGlobalSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setQuickSearchResp(null);
      return;
    }
    setErr("");
    setQuickSearching(true);
    try {
      const res = await api.read<GlobalSearchResponse>("search.global", {
        query: q,
        limit: 8,
        offset: 0,
      });
      setQuickSearchResp(res);
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setQuickSearching(false);
    }
  };

  const openProfile = async (id: string) => {
    if (!id) return;
    const targetHash = profileHref(id);
    if (window.location.hash !== targetHash) {
      if (!resourceIdFromHash(window.location.hash, "profiles")) {
        openedModalFromHashRef.current = window.location.hash || "#/";
      }
      window.location.hash = targetHash;
    }
    setSelectedPost(null);
    await fetchProfileDetail(id);
  };

  const closeProfileModal = () => {
    setSelectedProfile(null);
    if (resourceIdFromHash(window.location.hash, "profiles")) {
      const prev = openedModalFromHashRef.current;
      openedModalFromHashRef.current = null;
      if (prev && prev !== window.location.hash) {
        window.history.back();
      } else {
        window.location.hash = "#/profiles";
      }
    }
  };

  const saveProfileNote = async () => {
    if (!selectedProfile) return;
    try {
      await api.write("profile.note", {
        id: selectedProfile.profile.id,
        notes: profileNoteDraft,
      });
      setSelectedProfile({
        ...selectedProfile,
        profile: { ...selectedProfile.profile, notes: profileNoteDraft },
      });
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const openPost = async (id: string) => {
    if (!id) return;
    const targetHash = postHref(id);
    if (window.location.hash !== targetHash) {
      if (!resourceIdFromHash(window.location.hash, "posts")) {
        openedModalFromHashRef.current = window.location.hash || "#/";
      }
      window.location.hash = targetHash;
    }
    setSelectedProfile(null);
    await fetchPostDetail(id);
  };

  const closePostModal = () => {
    setSelectedPost(null);
    if (resourceIdFromHash(window.location.hash, "posts")) {
      const prev = openedModalFromHashRef.current;
      openedModalFromHashRef.current = null;
      if (prev && prev !== window.location.hash) {
        window.history.back();
      } else {
        window.location.hash = "#/posts";
      }
    }
  };

  const handleTrackPostSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trackUrlInput.trim()) return;
    setTrackBusy(true);
    setErr("");
    try {
      const detail = await api.write<TrackedPostDetail>("tracked_post.add", {
        url: trackUrlInput.trim(),
        title: trackTitleInput.trim(),
        is_sponsored: trackSponsoredInput,
        priority_enrich: trackPriorityInput,
      });
      setTrackUrlInput("");
      setTrackTitleInput("");
      if (detail.tracked_post?.id) {
        openTrackedPage(detail.tracked_post.id);
      } else {
        void loadTab("tracked");
      }
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setTrackBusy(false);
    }
  };

  const trackExistingPost = async (post: PostRecord) => {
    const targetUrl =
      post.url || (post.post_urn ? `https://www.linkedin.com/feed/update/${post.post_urn}/` : "");
    if (!targetUrl) {
      setErr("This post does not have a LinkedIn URL yet.");
      return;
    }
    try {
      const detail = await api.write<TrackedPostDetail>("tracked_post.add", {
        url: targetUrl,
        title: post.author_name ? `${post.author_name} post` : "",
        is_sponsored: Boolean(post.is_sponsored),
        priority_enrich: true,
      });
      if (detail.tracked_post?.id) {
        openTrackedPage(detail.tracked_post.id);
      }
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const toggleTrackedPriority = async (tp: TrackedPostRow) => {
    try {
      const updated = await api.write<TrackedPostDetail>("tracked_post.update", {
        id: tp.id,
        priority_enrich: !tp.priority_enrich,
      });
      setActiveTracked(updated);
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const removeTrackedPost = async (id: string) => {
    try {
      await api.write("tracked_post.delete", { id });
      if (activeTracked?.tracked_post?.id === id) {
        navigate("tracked");
      } else {
        void loadTab("tracked", query);
      }
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const exportAudienceCSV = (detail: TrackedPostDetail) => {
    const headers = [
      "Full Name",
      "Public ID",
      "LinkedIn URL",
      "Headline",
      "Company",
      "Title",
      "Location",
      "Degree",
      "Detail Level",
      "Comments",
    ];
    const rows = detail.audience.map((m) => [
      m.profile.full_name || "",
      m.profile.public_id || "",
      m.profile.profile_url || "",
      m.profile.headline || "",
      m.profile.current_company || "",
      m.profile.current_title || "",
      m.profile.location || "",
      m.profile.connection_degree || "",
      m.profile.detail_level || "ref",
      m.comments.map((c) => c.text).join(" | "),
    ]);
    const csv = [headers, ...rows].map((r) => r.map(csvEscapeCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pulse-post-audience-${detail.post.id}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openConversation = async (id: string) => {
    if (!id) return;
    openedModalFromHashRef.current = null;
    setSelectedProfile(null);
    setSelectedPost(null);
    if (tab !== "messages") {
      setQuery("");
      setTab("messages");
    }
    const targetHash = conversationHref(id);
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
    await fetchConversationDetail(id);
  };

  const openConversationForProfile = async (profileId: string, knownConvId?: string) => {
    if (knownConvId) {
      await openConversation(knownConvId);
      return;
    }
    if (!profileId) return;
    try {
      const res = await api.read<{ conversation_id?: string }>("conversation.for_profile", {
        profile_id: profileId,
      });
      if (res.conversation_id) {
        await openConversation(res.conversation_id);
      } else {
        navigate("messages");
      }
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const loadOlderMessages = useCallback(async () => {
    if (!selectedConv || !selectedConv.hasMore || selectedConv.loadingOlder) return;
    const convId = selectedConv.conversation.id;
    const nextOffset = selectedConv.messages.length;
    prevScrollHeightRef.current = chatScrollRef.current?.scrollHeight || 0;
    setSelectedConv((prev) => (prev && prev.conversation.id === convId ? { ...prev, loadingOlder: true } : prev));
    try {
      const data = await api.read<{
        conversation: ConversationRecord;
        messages: MessageRecord[];
        total_messages?: number;
        has_more?: boolean;
      }>("conversation.get", { id: convId, limit: 30, offset: nextOffset });
      chatAnchorModeRef.current = "prepend";
      setSelectedConv((prev) => {
        if (!prev || prev.conversation.id !== convId) return prev;
        const existingIds = new Set(prev.messages.map((m) => m.id));
        const older = (data.messages || []).filter((m) => !existingIds.has(m.id));
        return {
          ...prev,
          messages: [...older, ...prev.messages],
          totalMessages: data.total_messages ?? prev.totalMessages,
          hasMore: Boolean(data.has_more) && older.length > 0,
          loadingOlder: false,
        };
      });
    } catch (ex) {
      setSelectedConv((prev) => (prev ? { ...prev, loadingOlder: false } : prev));
      setErr(errorMessage(ex));
    }
  }, [selectedConv]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el || !selectedConv) return;
    const mode = chatAnchorModeRef.current;
    if (mode === "bottom") {
      chatAnchorModeRef.current = "none";
      requestAnimationFrame(() => {
        if (chatScrollRef.current) {
          chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
        }
      });
    } else if (mode === "prepend") {
      chatAnchorModeRef.current = "none";
      const prevH = prevScrollHeightRef.current;
      requestAnimationFrame(() => {
        if (chatScrollRef.current) {
          const delta = chatScrollRef.current.scrollHeight - prevH;
          if (delta > 0) {
            chatScrollRef.current.scrollTop += delta;
          }
        }
      });
    }
  }, [selectedConv?.conversation.id, selectedConv?.messages.length]);

  const createToken = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.write<{ token: string; meta: IngestTokenMeta }>("token.create", {
        label: newTokenLabel.trim() || "Chrome Extension",
      });
      setCreatedToken(res.token);
      setNewTokenLabel("Chrome Extension");
      void loadTab("connect");
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const revokeToken = async (id: string) => {
    try {
      await api.write("token.revoke", { id });
      void loadTab("connect");
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const handleCSVUpload = async (file: File) => {
    setCsvBusy(true);
    setCsvStatus("");
    setErr("");
    try {
      const text = await file.text();
      const res = await api.importCSV("auto", file.name, text);
      setCsvStatus(
        `Imported ${res.items_upserted} items from ${file.name} (connections: ${res.counts.connections || 0}, messages: ${res.counts.messages || 0}, skipped: ${res.items_skipped}).`,
      );
      void loadTab("overview");
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setCsvBusy(false);
    }
  };

  const origin = window.location.origin;
  const mcpUrl = `${origin}/mcp`;

  const exportMyPostsCSV = () => {
    const headers = [
      "Published At",
      "Impressions",
      "Reactions",
      "Comments (LinkedIn)",
      "Comments (Captured)",
      "Missing Comments",
      "Reposts",
      "Engagement %",
      "Tracked",
      "URL",
      "Content",
    ];
    const rows = myPosts.map((p) => [
      p.published_at || "",
      p.impressions_count || 0,
      p.reactions_count || 0,
      p.comments_count || 0,
      p.captured_comments || 0,
      p.missing_comments || 0,
      p.reposts_count || 0,
      p.engagement_rate || 0,
      p.is_tracked ? "yes" : "no",
      p.url || "",
      p.text || "",
    ]);
    const csv = [headers, ...rows].map((r) => r.map(csvEscapeCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "pulse-my-posts-analytics.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const navItems: { id: Tab; label: string; icon: typeof Activity }[] = [
    { id: "overview", label: "Overview", icon: Activity },
    { id: "search", label: "Search", icon: Search },
    { id: "profiles", label: "Profiles", icon: Users },
    { id: "connections", label: "Connections", icon: UserCheck },
    { id: "catch-up", label: "Catch Up", icon: Sparkles },
    { id: "followers", label: "Followers", icon: UserPlus },
    { id: "following", label: "Following", icon: Eye },
    { id: "companies", label: "Companies", icon: Building2 },
    { id: "posts", label: "Feed & Posts", icon: FileText },
    { id: "my-posts", label: "My Posts", icon: BarChart3 },
    { id: "tracked", label: "Tracked Posts", icon: Target },
    { id: "messages", label: "Messages", icon: MessageSquare },
    { id: "notifications", label: "Notifications", icon: Bell },
    { id: "import", label: "CSV Backfill", icon: Upload },
    { id: "connect", label: "Chrome & MCP", icon: Chrome },
    { id: "guide", label: "Guide", icon: BookOpen },
  ];

  const currentLabel = navItems.find((n) => n.id === tab)?.label || "Overview";
  const triggerLinkedInSync = useCallback(
    (url: string, kind: string, opts?: { label?: string; steps?: SyncPlanStepInput[] }) => {
      if (!url || !api.isSignedIn()) return;
      const payload: Record<string, unknown> = { url, kind };
      if (opts?.label) payload.label = opts.label;
      if (opts?.steps && opts.steps.length > 0) payload.steps = opts.steps;
      void api.write("sync.request", payload).catch(() => {});
    },
    [],
  );

  const currentHelpTopic = TAB_HELP_TOPIC[tab];

  const sidebarContent = (isDrawer: boolean) => (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3.5 flex items-center justify-between gap-2 border-b border-[var(--pc-border)]">
        <Brand href="#/" />
        {isDrawer && (
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Close navigation"
            onClick={() => setMobileMenu(false)}
          >
            <X size={16} />
          </button>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5" aria-label="Primary navigation">
        {navItems.map(({ id, label, icon: Icon }) => {
          const active = tab === id;
          const href = `#/${id === "overview" ? "" : id}`;
          return (
            <a
              key={id}
              href={href}
              aria-current={active ? "page" : undefined}
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  navigate(id);
                }
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors cursor-pointer ${
                active
                  ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                  : "text-[var(--pc-text-muted)] hover:bg-[var(--pc-surface-subtle)] hover:text-[var(--pc-text)] font-medium"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{label}</span>
            </a>
          );
        })}
      </nav>

      <div className="px-3 py-2.5 border-t border-[var(--pc-border)] flex items-center justify-between gap-1">
        <a
          href="/api/pulse/portable-backup"
          className="pc-btn pc-btn--ghost pc-btn--sm text-xs min-w-0 truncate"
          title="Download Portable Backup"
        >
          <Download size={14} />
          <span className="truncate">Backup</span>
        </a>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Toggle color theme"
            title="Toggle color theme"
            onClick={() => setScheme(scheme === "light" ? "dark" : "light")}
          >
            {scheme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          </button>
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => api.signOut()}
          >
            <LogOut size={15} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh flex bg-[var(--pc-bg)] text-[var(--pc-text)]">
      {/* Desktop sticky sidebar */}
      <aside
        hidden={navCollapsed}
        className="hidden md:block shrink-0 w-[252px] border-r border-[var(--pc-border)] bg-[var(--pc-surface)] sticky top-0 h-dvh"
      >
        {sidebarContent(false)}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileMenu && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/45 backdrop-blur-[1px]"
            onClick={() => setMobileMenu(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[min(280px,85vw)] bg-[var(--pc-surface)] h-full shadow-2xl border-r border-[var(--pc-border)]">
            {sidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Sticky top bar */}
        <header className="sticky top-0 z-20 flex items-center justify-between gap-3 px-4 md:px-6 py-3 border-b border-[var(--pc-border)] bg-[var(--pc-surface)]/95 backdrop-blur-sm">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              className="md:hidden pc-btn pc-btn--ghost pc-btn--icon"
              aria-label="Open navigation"
              onClick={() => setMobileMenu(true)}
            >
              <Menu size={18} />
            </button>
            <button
              type="button"
              className="hidden md:inline-flex pc-btn pc-btn--ghost pc-btn--icon"
              aria-label={navCollapsed ? "Show sidebar" : "Hide sidebar"}
              title={navCollapsed ? "Show sidebar" : "Hide sidebar"}
              onClick={() => setNavCollapsed((v) => !v)}
            >
              <PanelLeft size={16} />
            </button>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-sm text-[var(--pc-text-muted)] min-w-0">
              <span className="hidden sm:inline shrink-0">Pulse</span>
              <span className="hidden sm:inline opacity-45" aria-hidden="true">/</span>
              <strong className="font-semibold text-[var(--pc-text)] truncate">{currentLabel}</strong>
              {currentHelpTopic && <Help topic={currentHelpTopic} />}
            </nav>
          </div>
          {(() => {
            let syncAction: { label: string; url: string; kind: string; targetLabel?: string } | null = null;
            if (tab === "overview") {
              syncAction = { label: "Update Feed", url: "https://www.linkedin.com/feed/", kind: "feed" };
            } else if (tab === "profiles" || tab === "connections") {
              syncAction = {
                label: "Update Connections",
                url: "https://www.linkedin.com/mynetwork/invite-connect/connections/",
                kind: "connections",
              };
            } else if (tab === "catch-up") {
              syncAction = {
                label: "Update Catch Up",
                url: "https://www.linkedin.com/mynetwork/catch-up/all/",
                kind: "catchup",
              };
            } else if (tab === "followers") {
              syncAction = {
                label: "Update Followers",
                url: "https://www.linkedin.com/mynetwork/network-manager/people-follow/followers/",
                kind: "followers",
              };
            } else if (tab === "following") {
              syncAction = {
                label: "Update Following",
                url: "https://www.linkedin.com/mynetwork/network-manager/people-follow/following/",
                kind: "following",
              };
            } else if (tab === "companies") {
              if (activeCompany) {
                const target = companyLinkedInTarget(activeCompany.organization);
                syncAction = {
                  label: "Update Company",
                  url: target.updateUrl,
                  kind: target.updateKind,
                  targetLabel: activeCompany.organization.name,
                };
              } else {
                syncAction = {
                  label: "Update Companies",
                  url: "https://www.linkedin.com/search/results/companies/",
                  kind: "company_search",
                };
              }
            } else if (tab === "posts") {
              syncAction = { label: "Update Feed", url: "https://www.linkedin.com/feed/", kind: "feed" };
            } else if (tab === "my-posts") {
              syncAction = { label: "Update My Posts", url: creatorPostsUrl, kind: "my_posts" };
            } else if (tab === "tracked") {
              const tpUrl = activeTracked?.tracked_post?.url || activeTracked?.post?.url || "";
              syncAction = tpUrl
                ? { label: "Update Post & Comments", url: tpUrl, kind: "post" }
                : { label: "Update Feed", url: "https://www.linkedin.com/feed/", kind: "feed" };
            } else if (tab === "messages") {
              const chatUrl = selectedConv?.conversation.linkedin_url || "https://www.linkedin.com/messaging/";
              syncAction = {
                label: selectedConv?.conversation.linkedin_url ? "Update Chat" : "Update Messages",
                url: chatUrl,
                kind: "chat",
              };
            } else if (tab === "notifications") {
              syncAction = {
                label: "Update Notifications",
                url: "https://www.linkedin.com/notifications/",
                kind: "notifications",
              };
            }
            if (!syncAction) return null;
            return (
              <div className="flex items-center gap-2 shrink-0">
                {tab !== "search" && (
                  <a
                    href="#/search"
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        window.location.hash = "#/search";
                      }
                    }}
                    title="Global Search across everything (⌘K)"
                    className="pc-btn pc-btn--ghost pc-btn--sm no-underline hidden md:inline-flex items-center gap-1.5 text-[var(--pc-text-muted)]"
                  >
                    <Search className="h-3.5 w-3.5" />
                    <span>Search</span>
                    <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]">
                      ⌘K
                    </kbd>
                  </a>
                )}
                <a
                  href={syncAction.url}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() =>
                    triggerLinkedInSync(
                      syncAction!.url,
                      syncAction!.kind,
                      syncAction!.targetLabel ? { label: syncAction!.targetLabel } : undefined,
                    )
                  }
                  title="Open on LinkedIn — the Pulse extension will automatically scan and sync this page"
                  className="pc-btn pc-btn--secondary pc-btn--sm no-underline shrink-0"
                >
                  <span className="hidden sm:inline">{syncAction.label}</span>
                  <span className="sm:hidden">Update</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            );
          })()}
        </header>

        {/* Workspace content */}
        <main className={`flex-1 min-w-0 ${tab === "messages" ? "p-3 md:p-5" : "p-4 md:p-8"}`}>
          <div className={`${tab === "messages" ? "max-w-[1440px]" : "max-w-5xl"} mx-auto space-y-6`}>
            {err && (
              <div
                role="alert"
                className="rounded-xl px-4 py-3 text-sm bg-[var(--pc-danger-soft)] text-[var(--pc-danger)] border border-[var(--pc-danger)]/20 flex items-center justify-between gap-3"
              >
                <span className="min-w-0 break-words">{err}</span>
                <button
                  type="button"
                  onClick={() => void loadTab(tab, query)}
                  className="pc-btn pc-btn--secondary pc-btn--sm shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            {/* OVERVIEW */}
            {tab === "overview" && (
              <div className="space-y-6">
                <PageExplainer id={helpIds.page("overview")} topic="overview" />
                <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
                  {[
                    { label: "Profiles", val: counts.profiles ?? 0, target: "profiles" as Tab },
                    { label: "Connections", val: counts.connections ?? 0, target: "connections" as Tab },
                    { label: "Companies", val: counts.organizations ?? 0, target: "companies" as Tab },
                    { label: "Posts", val: counts.posts ?? 0, target: "posts" as Tab },
                    { label: "Messages", val: counts.messages ?? 0, target: "messages" as Tab },
                    { label: "Notifications", val: counts.notifications ?? 0, target: "notifications" as Tab },
                  ].map((c) => (
                    <a
                      key={c.label}
                      href={`#/${c.target}`}
                      onClick={(e) => {
                        if (isPlainLeftClick(e)) {
                          e.preventDefault();
                          navigate(c.target);
                        }
                      }}
                      className="pc-card block text-left p-4 hover:border-[var(--pc-accent)] transition-colors cursor-pointer"
                    >
                      <div className="text-xs font-medium text-[var(--pc-text-muted)]">{c.label}</div>
                      <div className="mt-1 text-2xl font-bold tracking-tight text-[var(--pc-text)]">{c.val}</div>
                    </a>
                  ))}
                </div>

                {/* Global Search Engine (Overview quick box + link to full faceted Search) */}
                <div className="pc-card p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-[var(--pc-text)]">
                      <Search className="h-4 w-4 text-[var(--pc-accent)]" />
                      Global Search
                      <Help topic="search" />
                    </div>
                    <a
                      href={searchQuery.trim() ? `#/search?q=${encodeURIComponent(searchQuery.trim())}` : "#/search"}
                      onClick={(e) => {
                        if (isPlainLeftClick(e)) {
                          e.preventDefault();
                          window.location.hash = searchQuery.trim()
                            ? `#/search?q=${encodeURIComponent(searchQuery.trim())}`
                            : "#/search";
                        }
                      }}
                      className="text-xs font-medium text-[var(--pc-accent)] hover:underline no-underline"
                    >
                      Open faceted search (⌘K) →
                    </a>
                  </div>
                  <form onSubmit={runGlobalSearch} className="flex flex-col sm:flex-row gap-2">
                    <input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder='Search people, companies, messages, posts, catch-up… (e.g. "AI agent" location:Berlin)'
                      className="pc-input flex-1"
                    />
                    <button type="submit" disabled={quickSearching} className="pc-btn pc-btn--primary">
                      {quickSearching ? "Searching…" : "Search"}
                    </button>
                  </form>

                  {quickSearchResp && (
                    <div className="space-y-3 pt-1">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--pc-text-muted)]">
                        <span>
                          Found <strong className="text-[var(--pc-text)]">{quickSearchResp.total.toLocaleString()}</strong>{" "}
                          result{quickSearchResp.total === 1 ? "" : "s"} in{" "}
                          <strong className="text-[var(--pc-text)]">{quickSearchResp.took_ms} ms</strong>
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(quickSearchResp.facets?.types || [])
                            .filter((b) => b.count > 0)
                            .map((b) => (
                              <a
                                key={b.value}
                                href={`#/search?q=${encodeURIComponent(quickSearchResp.query)}&type=${encodeURIComponent(b.value)}`}
                                onClick={(e) => {
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    window.location.hash = `#/search?q=${encodeURIComponent(quickSearchResp.query)}&type=${encodeURIComponent(b.value)}`;
                                  }
                                }}
                                className="pc-chip pc-chip--neutral hover:border-[var(--pc-accent)] text-[11px] no-underline"
                              >
                                {b.label} ({b.count})
                              </a>
                            ))}
                        </div>
                      </div>

                      {quickSearchResp.items.length === 0 ? (
                        <div className="text-sm text-[var(--pc-text-muted)] py-3">No matches found.</div>
                      ) : (
                        <div className="divide-y divide-[var(--pc-border)] rounded-xl border border-[var(--pc-border)] overflow-hidden">
                          {quickSearchResp.items.map((hit) => (
                            <div
                              key={`${hit.type}:${hit.id}`}
                              onClick={() => {
                                if (hit.type === "profile" && hit.profile_id) void openProfile(hit.profile_id);
                                else if (hit.type === "company" && hit.org_id) openCompanyPage(hit.org_id);
                                else if (hit.type === "message" && hit.conversation_id) {
                                  void openConversation(hit.conversation_id);
                                } else if (hit.tracked_id) openTrackedPage(hit.tracked_id);
                                else if (hit.post_id) void openPost(hit.post_id);
                                else window.location.hash = hit.pulse_href;
                              }}
                              className="p-3 flex items-start justify-between gap-3 hover:bg-[var(--pc-surface-subtle)]/60 cursor-pointer"
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="pc-chip pc-chip--neutral text-[10px] uppercase">{hit.type}</span>
                                  <span className="font-semibold text-sm text-[var(--pc-text)]">
                                    <HighlightedText text={hit.title} terms={quickSearchResp.highlight_terms} />
                                  </span>
                                </div>
                                {(hit.snippet || hit.subtitle) && (
                                  <div className="text-xs text-[var(--pc-text-muted)] line-clamp-2">
                                    <HighlightedText
                                      text={hit.snippet || hit.subtitle}
                                      terms={quickSearchResp.highlight_terms}
                                    />
                                  </div>
                                )}
                              </div>
                              <span className="shrink-0 text-xs font-medium text-[var(--pc-accent)] self-center">
                                Open →
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {quickSearchResp.total > quickSearchResp.items.length && (
                        <div className="flex justify-end">
                          <a
                            href={`#/search?q=${encodeURIComponent(quickSearchResp.query)}`}
                            onClick={(e) => {
                              if (isPlainLeftClick(e)) {
                                e.preventDefault();
                                window.location.hash = `#/search?q=${encodeURIComponent(quickSearchResp.query)}`;
                              }
                            }}
                            className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                          >
                            View all {quickSearchResp.total.toLocaleString()} results &amp; facets →
                          </a>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Recent Ingest Runs */}
                <div className="pc-card p-5 space-y-3">
                  <div className="flex items-center gap-1.5">
                    <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">Recent Capture Batches</h2>
                    <Help topic="ingest_runs" />
                  </div>
                  {recentRuns.length === 0 ? (
                    <p className="text-sm text-[var(--pc-text-muted)] m-0">
                      No captures yet. Go to <strong>Chrome &amp; MCP</strong> to generate an ingest token for your
                      Chrome extension, or import your LinkedIn CSV archive under <strong>CSV Backfill</strong>.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="text-[var(--pc-text-muted)] border-b border-[var(--pc-border)]">
                          <tr>
                            <th className="py-2 pr-3 font-medium">When</th>
                            <th className="py-2 pr-3 font-medium">Source</th>
                            <th className="py-2 pr-3 font-medium">Surface</th>
                            <th className="py-2 pr-3 font-medium">Upserted</th>
                            <th className="py-2 font-medium">Page / File</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--pc-border)]">
                          {recentRuns.map((run) => (
                            <tr key={run.id} className="hover:bg-[var(--pc-surface-subtle)]/50">
                              <td className="py-2.5 pr-3 text-[var(--pc-text)] whitespace-nowrap">
                                {fmtDate(run.created)}
                              </td>
                              <td className="py-2.5 pr-3">
                                <span className="pc-chip pc-chip--accent">{run.source}</span>
                              </td>
                              <td className="py-2.5 pr-3 text-[var(--pc-text)]">{run.surface}</td>
                              <td className="py-2.5 pr-3 font-mono font-semibold text-[var(--pc-text)]">
                                {run.items_upserted}
                              </td>
                              <td className="py-2.5 text-[var(--pc-text-muted)] truncate max-w-xs">
                                {run.page_url || "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* GLOBAL SEARCH */}
            {tab === "search" && (
              <GlobalSearchView
                hash={hash}
                onOpenProfile={(id) => void openProfile(id)}
                onOpenCompany={(id) => openCompanyPage(id)}
                onOpenConversation={(id) => void openConversation(id)}
                onOpenPost={(id) => void openPost(id)}
                onOpenTracked={(id) => openTrackedPage(id)}
                onNavigateHash={(h) => {
                  window.location.hash = h;
                }}
              />
            )}

            {/* PROFILES */}
            {tab === "profiles" && (
              <div className="space-y-4">
                <PageExplainer id={helpIds.page("profiles")} topic="profiles" />
                <div className="pc-card p-3 sm:p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div ref={profileSearchBoxRef} className="relative flex-1 min-w-0">
                      <Search className="h-4 w-4 text-[var(--pc-text-muted)] pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        value={query}
                        onFocus={() => {
                          if (query.trim()) setSuggestOpen(true);
                        }}
                        onChange={(e) => {
                          setQuery(e.target.value);
                          setSuggestOpen(Boolean(e.target.value.trim()));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setSuggestOpen(false);
                            return;
                          }
                          if (suggestOpen && profileSuggestions.length > 0) {
                            if (e.key === "ArrowDown") {
                              e.preventDefault();
                              setSuggestIndex((i) => (i + 1) % profileSuggestions.length);
                              return;
                            }
                            if (e.key === "ArrowUp") {
                              e.preventDefault();
                              setSuggestIndex((i) => (i <= 0 ? profileSuggestions.length - 1 : i - 1));
                              return;
                            }
                            if (e.key === "Enter" && suggestIndex >= 0 && profileSuggestions[suggestIndex]) {
                              e.preventDefault();
                              const picked = profileSuggestions[suggestIndex];
                              setSuggestOpen(false);
                              void openProfile(picked.id);
                              return;
                            }
                          }
                          if (e.key === "Enter") {
                            setSuggestOpen(false);
                            void loadTab("profiles", query);
                          }
                        }}
                        placeholder="Search by name, headline, company, role, location…"
                        aria-label="Search profiles"
                        aria-autocomplete="list"
                        aria-expanded={suggestOpen && profileSuggestions.length > 0}
                        className="pc-input w-full pl-9 pr-9"
                      />
                      {query && (
                        <button
                          type="button"
                          aria-label="Clear search"
                          onClick={() => {
                            setQuery("");
                            setProfileSuggestions([]);
                            setSuggestOpen(false);
                            setSuggestIndex(-1);
                          }}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] p-0.5 rounded"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}

                      {suggestOpen && query.trim() && profileSuggestions.length > 0 && (
                        <div
                          role="listbox"
                          className="absolute left-0 right-0 top-full mt-1.5 z-30 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] shadow-lg overflow-hidden divide-y divide-[var(--pc-border)]/70 max-h-96 overflow-y-auto"
                        >
                          {profileSuggestions.map((s, idx) => {
                            const sName = s.full_name || s.public_id || s.id;
                            const sLvl = (s.detail_level || "ref").toLowerCase();
                            const active = idx === suggestIndex;
                            return (
                              <button
                                key={s.id}
                                type="button"
                                role="option"
                                aria-selected={active}
                                onMouseEnter={() => setSuggestIndex(idx)}
                                onClick={() => {
                                  setSuggestOpen(false);
                                  void openProfile(s.id);
                                }}
                                className={`w-full text-left px-3 py-2.5 flex items-center gap-2.5 transition-colors cursor-pointer ${
                                  active ? "bg-[var(--pc-accent-soft)]" : "hover:bg-[var(--pc-surface-subtle)]"
                                }`}
                              >
                                <ProfileAvatar
                                  name={sName}
                                  avatarData={s.avatar_data}
                                  avatarUrl={s.avatar_url}
                                  seed={s.id}
                                  size="sm"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="font-semibold text-xs text-[var(--pc-text)] truncate">
                                      {sName}
                                    </span>
                                    {s.connection_degree && (
                                      <span className="pc-chip pc-chip--neutral text-[9px] shrink-0">
                                        {s.connection_degree}
                                      </span>
                                    )}
                                    <span className="ml-auto text-[9px] uppercase tracking-wider text-[var(--pc-text-muted)] shrink-0">
                                      {sLvl}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-[var(--pc-text-muted)] truncate">
                                    {s.headline || s.current_company || s.location || "Open profile"}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <select
                      aria-label="Sort profiles"
                      value={profileSort}
                      onChange={(e) => setProfileSort(e.target.value)}
                      className="pc-select w-full sm:w-52 shrink-0"
                    >
                      <option value="last_engagement">Last engagement</option>
                      <option value="relevance">Best match (search)</option>
                      <option value="last_message">Last message sent</option>
                      <option value="first_seen">Recently added</option>
                      <option value="last_seen">Last seen</option>
                      <option value="connected_at">Recently connected</option>
                      <option value="followers">Most followers</option>
                      <option value="richness">Richest profile (Full → Ref)</option>
                      <option value="name">Name (A → Z)</option>
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      { id: "", label: `All (${(profilesSummary?.total ?? profilesTotal).toLocaleString()})` },
                      { id: "full", label: `Full (${(profilesSummary?.full ?? 0).toLocaleString()})` },
                      { id: "card", label: `Card (${(profilesSummary?.card ?? 0).toLocaleString()})` },
                      { id: "ref", label: `Ref (${(profilesSummary?.ref ?? 0).toLocaleString()})` },
                    ].map((opt) => (
                      <button
                        key={opt.id || "all"}
                        type="button"
                        onClick={() => setProfileDetailFilter(opt.id)}
                        className={`pc-chip cursor-pointer ${profileDetailFilter === opt.id ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        {opt.label}
                      </button>
                    ))}
                    <span className="hidden sm:inline mx-1 text-[var(--pc-border-strong)]">|</span>
                    <button
                      type="button"
                      onClick={() => setProfileOnlyNamed((v) => !v)}
                      className={`pc-chip cursor-pointer ${profileOnlyNamed ? "pc-chip--accent" : "pc-chip--neutral"}`}
                    >
                      Named only
                    </button>
                    <button
                      type="button"
                      onClick={() => setProfileHasMessages((v) => !v)}
                      className={`pc-chip cursor-pointer ${profileHasMessages ? "pc-chip--accent" : "pc-chip--neutral"}`}
                    >
                      Messaged ({(profilesSummary?.with_messages ?? 0).toLocaleString()})
                    </button>
                    <button
                      type="button"
                      onClick={() => setProfileHasEngagement((v) => !v)}
                      className={`pc-chip cursor-pointer ${profileHasEngagement ? "pc-chip--accent" : "pc-chip--neutral"}`}
                    >
                      Engaged ({(profilesSummary?.with_engagement ?? 0).toLocaleString()})
                    </button>
                    <button
                      type="button"
                      onClick={() => setProfileConnectedOnly((v) => !v)}
                      className={`pc-chip cursor-pointer ${profileConnectedOnly ? "pc-chip--accent" : "pc-chip--neutral"}`}
                    >
                      Connected ({(profilesSummary?.connected ?? 0).toLocaleString()})
                    </button>
                    <Help topic="profile_detail_levels" />
                    <span className="ml-auto text-[11px] text-[var(--pc-text-muted)] tabular-nums">
                      {profilesSearching || !profilesLoaded
                        ? "Loading…"
                        : `Showing ${profiles.length.toLocaleString()} of ${profilesTotal.toLocaleString()}`}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {profiles.map((p) => {
                    const lvl = (p.detail_level || "ref").toLowerCase();
                    const chipClass =
                      lvl === "full"
                        ? "pc-chip pc-chip--accent"
                        : lvl === "card"
                          ? "pc-chip pc-chip--info"
                          : "pc-chip pc-chip--neutral";
                    const displayName = p.full_name || p.public_id || p.id;
                    const addedIso = p.first_seen_at || p.created;
                    return (
                      <article
                        key={p.id}
                        onClick={() => void openProfile(p.id)}
                        className="pc-card text-left hover:border-[var(--pc-accent)] p-4 flex flex-col gap-3 transition-colors cursor-pointer"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <ProfileAvatar
                            name={displayName}
                            avatarData={p.avatar_data}
                            avatarUrl={p.avatar_url}
                            seed={p.id}
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <a
                                  href={profileHref(p.id)}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isPlainLeftClick(e)) {
                                      e.preventDefault();
                                      void openProfile(p.id);
                                    }
                                  }}
                                  className="font-semibold text-sm text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline truncate"
                                >
                                  {displayName}
                                </a>
                                {p.connection_degree && (
                                  <span className="pc-chip pc-chip--neutral text-[10px] shrink-0">
                                    {p.connection_degree}
                                  </span>
                                )}
                                {p.is_connected && !p.connection_degree && (
                                  <span className="pc-chip pc-chip--accent text-[10px] shrink-0">1st</span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span className={`${chipClass} uppercase tracking-wider text-[10px]`}>
                                  {lvl}
                                </span>
                                {safeProfileLinkedInUrl(p.profile_url, p.full_name) && (
                                  <a
                                    href={safeProfileLinkedInUrl(p.profile_url, p.full_name)}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    title="Open on LinkedIn"
                                    className="text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)]"
                                  >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                  </a>
                                )}
                              </div>
                            </div>
                            <div className="text-xs text-[var(--pc-text-muted)] line-clamp-2 leading-relaxed">
                              {p.headline || "No headline captured yet"}
                            </div>
                            {(p.current_company || p.location || (p.follower_count || 0) > 0) && (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--pc-text-muted)]">
                                {p.current_company && (
                                  <span className="inline-flex items-center gap-1 truncate max-w-[200px]">
                                    <Building2 className="h-3 w-3 shrink-0" />
                                    {p.current_company}
                                  </span>
                                )}
                                {p.location && <span className="truncate max-w-[160px]">{p.location}</span>}
                                {(p.follower_count || 0) > 0 && (
                                  <span>{p.follower_count.toLocaleString()} followers</span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--pc-text-muted)] pt-2 border-t border-[var(--pc-border)]">
                          {(p.messages_count || 0) > 0 && (
                            p.latest_conversation_id ? (
                              <a
                                href={conversationHref(p.latest_conversation_id)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    void openConversation(p.latest_conversation_id!);
                                  }
                                }}
                                title="Open conversation in Pulse"
                                className="inline-flex items-center gap-1 text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline font-medium"
                              >
                                <MessageSquare className="h-3 w-3 text-[var(--pc-accent)]" />
                                {p.messages_count} msg
                                {p.last_message_at ? ` · ${fmtRelativeShort(p.last_message_at)}` : ""}
                              </a>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void openConversationForProfile(p.id);
                                }}
                                className="inline-flex items-center gap-1 text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline font-medium cursor-pointer"
                              >
                                <MessageSquare className="h-3 w-3 text-[var(--pc-accent)]" />
                                {p.messages_count} msg
                                {p.last_message_at ? ` · ${fmtRelativeShort(p.last_message_at)}` : ""}
                              </button>
                            )
                          )}
                          {p.last_engagement_at && (
                            <span className="inline-flex items-center gap-1">
                              <Zap className="h-3 w-3 text-[var(--pc-accent)]" />
                              Eng {fmtRelativeShort(p.last_engagement_at)}
                            </span>
                          )}
                          {p.connected_at && (
                            <span className="inline-flex items-center gap-1">
                              <Handshake className="h-3 w-3 text-[var(--pc-text-muted)]" />
                              {fmtRelativeShort(p.connected_at)}
                            </span>
                          )}
                          <span className="ml-auto shrink-0">
                            Added {fmtRelativeShort(addedIso) || fmtDate(addedIso)}
                          </span>
                        </div>
                      </article>
                    );
                  })}
                  {profiles.length === 0 && (profilesSearching || !profilesLoaded) && !err && (
                    <div className="col-span-full pc-card p-10 text-center text-sm text-[var(--pc-text-muted)]">
                      Loading profiles…
                    </div>
                  )}
                  {profiles.length === 0 && profilesLoaded && !profilesSearching && !err && (
                    <div className="col-span-full pc-card p-10 text-center text-sm text-[var(--pc-text-muted)]">
                      No profiles match your current filter.
                    </div>
                  )}
                </div>

                {profilesHasMore && (
                  <div ref={profilesLoadMoreRef} className="flex justify-center pt-2">
                    <button
                      type="button"
                      disabled={profilesLoadingMore}
                      onClick={() => void loadMoreProfiles()}
                      className="pc-btn pc-btn--secondary"
                    >
                      {profilesLoadingMore
                        ? "Loading more profiles…"
                        : `Load more (${Math.max(0, profilesTotal - profiles.length).toLocaleString()} remaining)`}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* CONNECTIONS */}
            {tab === "connections" && (
              <div className="space-y-4">
                <PageExplainer id={helpIds.page("connections")} topic="connections" />

                <div className="pc-card overflow-hidden">
                  {/* LinkedIn-style top header + live search/typeahead + filter chips */}
                  <div className="p-4 space-y-3 border-b border-[var(--pc-border)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-baseline gap-2">
                        <h2 className="text-base font-semibold text-[var(--pc-text)] tracking-tight">
                          {(connectionsSummary?.total ?? connectionsTotal).toLocaleString()} connections
                        </h2>
                        <span className="text-xs text-[var(--pc-text-muted)] tabular-nums">
                          {connectionsSearching || !connectionsLoaded
                            ? "Loading…"
                            : `Showing ${connections.length.toLocaleString()} of ${connectionsTotal.toLocaleString()}`}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={exportConnectionsCSV}
                          disabled={connections.length === 0}
                          className="pc-btn pc-btn--secondary pc-btn--sm"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Export CSV
                        </button>
                        <a
                          href="https://www.linkedin.com/mynetwork/invite-connect/connections/"
                          target="_blank"
                          rel="noreferrer"
                          onClick={() =>
                            triggerLinkedInSync(
                              "https://www.linkedin.com/mynetwork/invite-connect/connections/",
                              "connections",
                            )
                          }
                          title="Open LinkedIn Connections — the Pulse extension will automatically sync as you scroll"
                          className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                        >
                          LinkedIn
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2">
                      <div className="flex items-center gap-2 shrink-0">
                        <label htmlFor="conn-sort" className="text-xs text-[var(--pc-text-muted)] whitespace-nowrap">
                          Sort by:
                        </label>
                        <select
                          id="conn-sort"
                          aria-label="Sort connections"
                          value={connSort}
                          onChange={(e) => setConnSort(e.target.value)}
                          className="pc-select w-full sm:w-48"
                        >
                          <option value="connected_at">Recently added</option>
                          <option value="relevance">Best match (search)</option>
                          <option value="last_engagement">Last engagement</option>
                          <option value="last_message">Last message sent</option>
                          <option value="name">Name (A → Z)</option>
                          <option value="followers">Most followers</option>
                          <option value="richness">Richest profile (Full → Ref)</option>
                        </select>
                      </div>

                      <div ref={connSearchBoxRef} className="relative flex-1 min-w-0">
                        <Search className="h-4 w-4 text-[var(--pc-text-muted)] pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          value={query}
                          onFocus={() => {
                            if (query.trim()) setConnSuggestOpen(true);
                          }}
                          onChange={(e) => {
                            setQuery(e.target.value);
                            setConnSuggestOpen(Boolean(e.target.value.trim()));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              setConnSuggestOpen(false);
                              return;
                            }
                            if (connSuggestOpen && connSuggestions.length > 0) {
                              if (e.key === "ArrowDown") {
                                e.preventDefault();
                                setConnSuggestIndex((i) => (i + 1) % connSuggestions.length);
                                return;
                              }
                              if (e.key === "ArrowUp") {
                                e.preventDefault();
                                setConnSuggestIndex((i) => (i <= 0 ? connSuggestions.length - 1 : i - 1));
                                return;
                              }
                              if (e.key === "Enter" && connSuggestIndex >= 0 && connSuggestions[connSuggestIndex]) {
                                e.preventDefault();
                                const picked = connSuggestions[connSuggestIndex];
                                setConnSuggestOpen(false);
                                void openProfile(picked.id);
                                return;
                              }
                            }
                            if (e.key === "Enter") {
                              setConnSuggestOpen(false);
                              void loadTab("connections", query);
                            }
                          }}
                          placeholder="Search by name, headline, company, role, location…"
                          aria-label="Search connections"
                          aria-autocomplete="list"
                          aria-expanded={connSuggestOpen && connSuggestions.length > 0}
                          className="pc-input w-full pl-9 pr-9"
                        />
                        {query && (
                          <button
                            type="button"
                            aria-label="Clear search"
                            onClick={() => {
                              setQuery("");
                              setConnSuggestions([]);
                              setConnSuggestOpen(false);
                              setConnSuggestIndex(-1);
                            }}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] p-0.5 rounded"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}

                        {connSuggestOpen && query.trim() && connSuggestions.length > 0 && (
                          <div
                            role="listbox"
                            className="absolute left-0 right-0 top-full mt-1.5 z-30 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] shadow-lg overflow-hidden divide-y divide-[var(--pc-border)]/70 max-h-96 overflow-y-auto"
                          >
                            {connSuggestions.map((s, idx) => {
                              const sName = s.full_name || s.public_id || s.id;
                              const sLvl = (s.detail_level || "card").toLowerCase();
                              const active = idx === connSuggestIndex;
                              return (
                                <button
                                  key={s.id}
                                  type="button"
                                  role="option"
                                  aria-selected={active}
                                  onMouseEnter={() => setConnSuggestIndex(idx)}
                                  onClick={() => {
                                    setConnSuggestOpen(false);
                                    void openProfile(s.id);
                                  }}
                                  className={`w-full text-left px-3 py-2.5 flex items-center gap-2.5 transition-colors cursor-pointer ${
                                    active ? "bg-[var(--pc-accent-soft)]" : "hover:bg-[var(--pc-surface-subtle)]"
                                  }`}
                                >
                                  <ProfileAvatar
                                    name={sName}
                                    avatarData={s.avatar_data}
                                    avatarUrl={s.avatar_url}
                                    seed={s.id}
                                    size="sm"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span className="font-semibold text-xs text-[var(--pc-text)] truncate">
                                        {sName}
                                      </span>
                                      <span className="ml-auto text-[9px] uppercase tracking-wider text-[var(--pc-text-muted)] shrink-0">
                                        {sLvl}
                                      </span>
                                    </div>
                                    <div className="text-[11px] text-[var(--pc-text-muted)] truncate">
                                      {s.headline || cleanCompanyDisplay(s.current_company) || s.location || "Open profile"}
                                    </div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {[
                        { id: "", label: `All (${(connectionsSummary?.total ?? connectionsTotal).toLocaleString()})` },
                        { id: "full", label: `Full (${(connectionsSummary?.full ?? 0).toLocaleString()})` },
                        { id: "card", label: `Card (${(connectionsSummary?.card ?? 0).toLocaleString()})` },
                        { id: "ref", label: `Ref (${(connectionsSummary?.ref ?? 0).toLocaleString()})` },
                      ].map((opt) => (
                        <button
                          key={opt.id || "all"}
                          type="button"
                          onClick={() => setConnDetailFilter(opt.id)}
                          className={`pc-chip cursor-pointer ${connDetailFilter === opt.id ? "pc-chip--accent" : "pc-chip--neutral"}`}
                        >
                          {opt.label}
                        </button>
                      ))}
                      <span className="hidden sm:inline mx-1 text-[var(--pc-border-strong)]">|</span>
                      <button
                        type="button"
                        onClick={() => setConnHasMessages((v) => !v)}
                        className={`pc-chip cursor-pointer ${connHasMessages ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        Messaged ({(connectionsSummary?.with_messages ?? 0).toLocaleString()})
                      </button>
                      <button
                        type="button"
                        onClick={() => setConnHasEngagement((v) => !v)}
                        className={`pc-chip cursor-pointer ${connHasEngagement ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        Engaged ({(connectionsSummary?.with_engagement ?? 0).toLocaleString()})
                      </button>
                      {(connectionsSummary?.with_email ?? 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => setConnHasEmail((v) => !v)}
                          className={`pc-chip cursor-pointer ${connHasEmail ? "pc-chip--accent" : "pc-chip--neutral"}`}
                        >
                          Email ({(connectionsSummary?.with_email ?? 0).toLocaleString()})
                        </button>
                      )}
                      <span className="hidden sm:inline mx-1 text-[var(--pc-border-strong)]">|</span>
                      <button
                        type="button"
                        onClick={() => setConnSourceFilter((v) => (v === "extension" ? "" : "extension"))}
                        className={`pc-chip cursor-pointer ${connSourceFilter === "extension" ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        Extension ({(connectionsSummary?.from_extension ?? 0).toLocaleString()})
                      </button>
                      <button
                        type="button"
                        onClick={() => setConnSourceFilter((v) => (v === "csv_import" ? "" : "csv_import"))}
                        className={`pc-chip cursor-pointer ${connSourceFilter === "csv_import" ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        CSV ({(connectionsSummary?.from_csv ?? 0).toLocaleString()})
                      </button>
                    </div>
                  </div>

                  {/* LinkedIn-style Connections list with large avatars, full headlines & rich metadata */}
                  <div className="divide-y divide-[var(--pc-border)]">
                    {connections.map((c) => {
                      const displayName = c.full_name || c.public_id || c.profile_id;
                      const company = cleanCompanyDisplay(c.current_company);
                      const lvl = (c.detail_level || "card").toLowerCase();
                      const lvlChip =
                        lvl === "full"
                          ? "pc-chip pc-chip--accent"
                          : lvl === "card"
                            ? "pc-chip pc-chip--info"
                            : "pc-chip pc-chip--neutral";
                      const linkedInUrl = safeProfileLinkedInUrl(c.profile_url, c.full_name);
                      const connDate = fmtLongDate(c.connected_at);
                      return (
                        <article
                          key={c.id}
                          onClick={() => void openProfile(c.profile_id)}
                          className="p-4 hover:bg-[var(--pc-surface-subtle)]/45 transition-colors cursor-pointer flex items-start gap-3.5"
                        >
                          <ProfileAvatar
                            name={displayName}
                            avatarData={c.avatar_data}
                            avatarUrl={c.avatar_url}
                            seed={c.profile_id || c.id}
                            size="lg"
                          />

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <a
                                href={profileHref(c.profile_id)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    void openProfile(c.profile_id);
                                  }
                                }}
                                className="font-semibold text-[15px] text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline truncate"
                              >
                                {displayName}
                              </a>
                              <span className={`${lvlChip} uppercase tracking-wider text-[10px]`}>
                                {lvl}
                              </span>
                              {c.source && (
                                <span className="pc-chip pc-chip--neutral text-[10px]">
                                  {c.source === "csv_import" ? "CSV" : c.source}
                                </span>
                              )}
                            </div>

                            {c.headline && (
                              <div className="text-[13px] text-[var(--pc-text)]/90 line-clamp-2 leading-snug">
                                {c.headline}
                              </div>
                            )}

                            {(company || c.location || c.email || (c.follower_count || 0) > 0 || (c.messages_count || 0) > 0 || c.last_engagement_at) && (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--pc-text-muted)] pt-0.5">
                                {company && (
                                  <span className="inline-flex items-center gap-1 text-[var(--pc-text)]/80">
                                    <Building2 className="h-3 w-3 shrink-0 text-[var(--pc-text-muted)]" />
                                    <span className="truncate max-w-[200px]">{company}</span>
                                  </span>
                                )}
                                {c.location && <span className="truncate max-w-[180px]">{c.location}</span>}
                                {c.email && (
                                  <a
                                    href={`mailto:${c.email}`}
                                    onClick={(e) => e.stopPropagation()}
                                    className="inline-flex items-center gap-1 text-[var(--pc-accent)] hover:underline"
                                  >
                                    <Mail className="h-3 w-3 shrink-0" />
                                    {c.email}
                                  </a>
                                )}
                                {(c.follower_count || 0) > 0 && (
                                  <span>{c.follower_count?.toLocaleString()} followers</span>
                                )}
                                {(c.messages_count || 0) > 0 && (
                                  c.latest_conversation_id ? (
                                    <a
                                      href={conversationHref(c.latest_conversation_id)}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (isPlainLeftClick(e)) {
                                          e.preventDefault();
                                          void openConversation(c.latest_conversation_id!);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline font-medium"
                                    >
                                      <MessageSquare className="h-3 w-3 text-[var(--pc-accent)]" />
                                      {c.messages_count} msg
                                      {c.last_message_at ? ` · ${fmtRelativeShort(c.last_message_at)}` : ""}
                                    </a>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void openConversationForProfile(c.profile_id);
                                      }}
                                      className="inline-flex items-center gap-1 text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline font-medium cursor-pointer"
                                    >
                                      <MessageSquare className="h-3 w-3 text-[var(--pc-accent)]" />
                                      {c.messages_count} msg
                                      {c.last_message_at ? ` · ${fmtRelativeShort(c.last_message_at)}` : ""}
                                    </button>
                                  )
                                )}
                                {c.last_engagement_at && (
                                  <span className="inline-flex items-center gap-1">
                                    <Zap className="h-3 w-3 text-[var(--pc-accent)]" />
                                    Eng {fmtRelativeShort(c.last_engagement_at)}
                                  </span>
                                )}
                              </div>
                            )}

                            {connDate && (
                              <div className="text-xs text-[var(--pc-text-muted)] pt-0.5">
                                Connected on {connDate}
                              </div>
                            )}
                          </div>

                          <div
                            className="flex items-center gap-2 shrink-0 self-center"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {c.latest_conversation_id ? (
                              <a
                                href={conversationHref(c.latest_conversation_id)}
                                onClick={(e) => {
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    void openConversation(c.latest_conversation_id!);
                                  }
                                }}
                                className="rounded-full border border-[var(--pc-accent)] text-[var(--pc-accent)] hover:bg-[var(--pc-accent-soft)] px-3.5 py-1 text-xs font-semibold transition-colors cursor-pointer"
                              >
                                Message
                              </a>
                            ) : (c.messages_count || 0) > 0 ? (
                              <button
                                type="button"
                                onClick={() => void openConversationForProfile(c.profile_id)}
                                className="rounded-full border border-[var(--pc-accent)] text-[var(--pc-accent)] hover:bg-[var(--pc-accent-soft)] px-3.5 py-1 text-xs font-semibold transition-colors cursor-pointer"
                              >
                                Message
                              </button>
                            ) : linkedInUrl ? (
                              <a
                                href={linkedInUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="rounded-full border border-[var(--pc-accent)] text-[var(--pc-accent)] hover:bg-[var(--pc-accent-soft)] px-3.5 py-1 text-xs font-semibold transition-colors"
                              >
                                Message
                              </a>
                            ) : null}

                            {linkedInUrl && (
                              <a
                                href={linkedInUrl}
                                target="_blank"
                                rel="noreferrer"
                                title="Open on LinkedIn"
                                className="p-1.5 rounded-full text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] hover:bg-[var(--pc-surface-subtle)] transition-colors"
                              >
                                <ExternalLink className="h-4 w-4" />
                              </a>
                            )}
                          </div>
                        </article>
                      );
                    })}

                    {connections.length === 0 && (connectionsSearching || !connectionsLoaded) && !err && (
                      <div className="p-10 text-center text-sm text-[var(--pc-text-muted)]">
                        Loading connections…
                      </div>
                    )}
                    {connections.length === 0 && connectionsLoaded && !connectionsSearching && !err && (
                      <div className="p-10 text-center text-sm text-[var(--pc-text-muted)]">
                        No connections match your current filter. Browse LinkedIn Connections or upload Connections.csv.
                      </div>
                    )}
                  </div>
                </div>

                {connectionsHasMore && (
                  <div ref={connectionsLoadMoreRef} className="flex justify-center pt-2">
                    <button
                      type="button"
                      disabled={connectionsLoadingMore}
                      onClick={() => void loadMoreConnections()}
                      className="pc-btn pc-btn--secondary"
                    >
                      {connectionsLoadingMore
                        ? "Loading more connections…"
                        : `Load more (${Math.max(0, connectionsTotal - connections.length).toLocaleString()} remaining)`}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* FOLLOWERS & FOLLOWING */}
            {(tab === "followers" || tab === "following") && (
              <div className="space-y-4">
                <PageExplainer id={helpIds.page(tab)} topic={tab} />

                <div className="pc-card overflow-hidden">
                  {/* LinkedIn-style Network tabs (Following / Followers) + live FTS5 search & filters */}
                  <div className="border-b border-[var(--pc-border)] px-4 pt-3 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-5">
                      <button
                        type="button"
                        onClick={() => navigate("following")}
                        className={`pb-2.5 text-sm font-semibold border-b-2 transition-colors cursor-pointer ${
                          tab === "following"
                            ? "border-[var(--pc-accent)] text-[var(--pc-accent)]"
                            : "border-transparent text-[var(--pc-text-muted)] hover:text-[var(--pc-text)]"
                        }`}
                      >
                        Following
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate("followers")}
                        className={`pb-2.5 text-sm font-semibold border-b-2 transition-colors cursor-pointer ${
                          tab === "followers"
                            ? "border-[var(--pc-accent)] text-[var(--pc-accent)]"
                            : "border-transparent text-[var(--pc-text-muted)] hover:text-[var(--pc-text)]"
                        }`}
                      >
                        Followers
                      </button>
                    </div>
                    <div className="flex items-center gap-2 pb-2">
                      <button
                        type="button"
                        onClick={() => exportFollowsCSV(tab)}
                        disabled={follows.length === 0}
                        className="pc-btn pc-btn--secondary pc-btn--sm"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Export CSV
                      </button>
                      <a
                        href={
                          tab === "followers"
                            ? "https://www.linkedin.com/mynetwork/network-manager/people-follow/followers/"
                            : "https://www.linkedin.com/mynetwork/network-manager/people-follow/following/"
                        }
                        target="_blank"
                        rel="noreferrer"
                        className="pc-btn pc-btn--secondary pc-btn--sm"
                      >
                        LinkedIn
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>

                  <div className="p-4 space-y-3 border-b border-[var(--pc-border)]">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="text-sm text-[var(--pc-text-muted)]">
                        {tab === "followers" ? (
                          <>
                            <strong className="text-[var(--pc-text)]">
                              {(followsSummary?.total ?? followsTotal).toLocaleString()}
                            </strong>{" "}
                            people are following you
                          </>
                        ) : (
                          <>
                            You are following{" "}
                            <strong className="text-[var(--pc-text)]">
                              {(followsSummary?.total ?? followsTotal).toLocaleString()}
                            </strong>{" "}
                            people out of your network
                          </>
                        )}
                      </div>
                      <span className="text-xs text-[var(--pc-text-muted)] tabular-nums">
                        {followsSearching || !followsLoaded
                          ? "Loading…"
                          : `Showing ${follows.length.toLocaleString()} of ${followsTotal.toLocaleString()}`}
                      </span>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2">
                      <div ref={followSearchBoxRef} className="relative flex-1 min-w-0">
                        <Search className="h-4 w-4 text-[var(--pc-text-muted)] pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          value={query}
                          onFocus={() => {
                            if (query.trim()) setFollowSuggestOpen(true);
                          }}
                          onChange={(e) => {
                            setQuery(e.target.value);
                            setFollowSuggestOpen(Boolean(e.target.value.trim()));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              setFollowSuggestOpen(false);
                              return;
                            }
                            if (followSuggestOpen && followSuggestions.length > 0) {
                              if (e.key === "ArrowDown") {
                                e.preventDefault();
                                setFollowSuggestIndex((i) => (i + 1) % followSuggestions.length);
                                return;
                              }
                              if (e.key === "ArrowUp") {
                                e.preventDefault();
                                setFollowSuggestIndex((i) => (i <= 0 ? followSuggestions.length - 1 : i - 1));
                                return;
                              }
                              if (e.key === "Enter" && followSuggestIndex >= 0 && followSuggestions[followSuggestIndex]) {
                                e.preventDefault();
                                const picked = followSuggestions[followSuggestIndex];
                                setFollowSuggestOpen(false);
                                void openProfile(picked.id);
                                return;
                              }
                            }
                            if (e.key === "Enter") {
                              setFollowSuggestOpen(false);
                              void loadTab(tab, query);
                            }
                          }}
                          placeholder={`Search ${tab} by name, headline, company, location…`}
                          aria-label={`Search ${tab}`}
                          aria-autocomplete="list"
                          aria-expanded={followSuggestOpen && followSuggestions.length > 0}
                          className="pc-input w-full pl-9 pr-9"
                        />
                        {query && (
                          <button
                            type="button"
                            aria-label="Clear search"
                            onClick={() => {
                              setQuery("");
                              setFollowSuggestions([]);
                              setFollowSuggestOpen(false);
                              setFollowSuggestIndex(-1);
                            }}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] p-0.5 rounded"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}

                        {followSuggestOpen && query.trim() && followSuggestions.length > 0 && (
                          <div
                            role="listbox"
                            className="absolute left-0 right-0 top-full mt-1.5 z-30 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] shadow-lg overflow-hidden divide-y divide-[var(--pc-border)]/70 max-h-96 overflow-y-auto"
                          >
                            {followSuggestions.map((s, idx) => {
                              const sName = s.full_name || s.public_id || s.id;
                              const active = idx === followSuggestIndex;
                              return (
                                <button
                                  key={s.id}
                                  type="button"
                                  role="option"
                                  aria-selected={active}
                                  onMouseEnter={() => setFollowSuggestIndex(idx)}
                                  onClick={() => {
                                    setFollowSuggestOpen(false);
                                    void openProfile(s.id);
                                  }}
                                  className={`w-full text-left px-3 py-2.5 flex items-center gap-2.5 transition-colors cursor-pointer ${
                                    active ? "bg-[var(--pc-accent-soft)]" : "hover:bg-[var(--pc-surface-subtle)]"
                                  }`}
                                >
                                  <ProfileAvatar
                                    name={sName}
                                    avatarData={s.avatar_data}
                                    avatarUrl={s.avatar_url}
                                    seed={s.id}
                                    size="sm"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span className="font-semibold text-xs text-[var(--pc-text)] truncate">
                                        {sName}
                                      </span>
                                      {s.is_connected && (
                                        <span className="pc-chip pc-chip--neutral text-[9px] shrink-0">1st</span>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-[var(--pc-text-muted)] truncate">
                                      {s.headline || cleanCompanyDisplay(s.current_company) || s.location || "Open profile"}
                                    </div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <select
                        aria-label={`Sort ${tab}`}
                        value={followSort}
                        onChange={(e) => setFollowSort(e.target.value)}
                        className="pc-select w-full sm:w-52 shrink-0"
                      >
                        <option value="recent">Recently captured</option>
                        <option value="relevance">Best match (search)</option>
                        <option value="last_engagement">Last engagement</option>
                        <option value="last_message">Last message sent</option>
                        <option value="followers">Most followers</option>
                        <option value="name">Name (A → Z)</option>
                        <option value="richness">Richest profile (Full → Ref)</option>
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setFollowConnFilter("");
                          setFollowMutualOnly(false);
                          setFollowDetailFilter("");
                          setFollowHasMessages(false);
                          setFollowHasEngagement(false);
                        }}
                        className={`pc-chip cursor-pointer ${
                          !followConnFilter && !followMutualOnly && !followDetailFilter && !followHasMessages && !followHasEngagement
                            ? "pc-chip--accent"
                            : "pc-chip--neutral"
                        }`}
                      >
                        All ({(followsSummary?.total ?? followsTotal).toLocaleString()})
                      </button>
                      <button
                        type="button"
                        onClick={() => setFollowConnFilter((v) => (v === "not_connected" ? "" : "not_connected"))}
                        className={`pc-chip cursor-pointer ${followConnFilter === "not_connected" ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        Not connected ({(followsSummary?.not_connected ?? 0).toLocaleString()})
                      </button>
                      <button
                        type="button"
                        onClick={() => setFollowConnFilter((v) => (v === "connected" ? "" : "connected"))}
                        className={`pc-chip cursor-pointer ${followConnFilter === "connected" ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        Connected 1st ({(followsSummary?.connected ?? 0).toLocaleString()})
                      </button>
                      <button
                        type="button"
                        onClick={() => setFollowMutualOnly((v) => !v)}
                        className={`pc-chip cursor-pointer ${followMutualOnly ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        Mutual ({(followsSummary?.mutual ?? 0).toLocaleString()})
                      </button>
                      <span className="hidden sm:inline mx-1 text-[var(--pc-border-strong)]">|</span>
                      <button
                        type="button"
                        onClick={() => setFollowDetailFilter((v) => (v === "full" ? "" : "full"))}
                        className={`pc-chip cursor-pointer ${followDetailFilter === "full" ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        Full ({(followsSummary?.full ?? 0).toLocaleString()})
                      </button>
                      <button
                        type="button"
                        onClick={() => setFollowHasMessages((v) => !v)}
                        className={`pc-chip cursor-pointer ${followHasMessages ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        Messaged ({(followsSummary?.with_messages ?? 0).toLocaleString()})
                      </button>
                      <button
                        type="button"
                        onClick={() => setFollowHasEngagement((v) => !v)}
                        className={`pc-chip cursor-pointer ${followHasEngagement ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        Engaged ({(followsSummary?.with_engagement ?? 0).toLocaleString()})
                      </button>
                    </div>
                  </div>

                  {/* LinkedIn-style Followers / Following list rows */}
                  <div className="divide-y divide-[var(--pc-border)]">
                    {follows.map((f) => {
                      const displayName = f.full_name || f.public_id || f.profile_id;
                      const company = cleanCompanyDisplay(f.current_company);
                      const lvl = (f.detail_level || "card").toLowerCase();
                      const lvlChip =
                        lvl === "full"
                          ? "pc-chip pc-chip--accent"
                          : lvl === "card"
                            ? "pc-chip pc-chip--info"
                            : "pc-chip pc-chip--neutral";
                      const linkedInUrl = safeProfileLinkedInUrl(f.profile_url, f.full_name);
                      const showFollowingPill = tab === "following" || f.is_mutual;
                      return (
                        <article
                          key={f.id}
                          onClick={() => void openProfile(f.profile_id)}
                          className="p-4 hover:bg-[var(--pc-surface-subtle)]/45 transition-colors cursor-pointer flex items-start gap-3.5"
                        >
                          <ProfileAvatar
                            name={displayName}
                            avatarData={f.avatar_data}
                            avatarUrl={f.avatar_url}
                            seed={f.profile_id || f.id}
                            size="lg"
                          />

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <a
                                href={profileHref(f.profile_id)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    void openProfile(f.profile_id);
                                  }
                                }}
                                className="font-semibold text-[15px] text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline truncate"
                              >
                                {displayName}
                              </a>
                              {f.is_connected && (
                                <span className="pc-chip pc-chip--neutral text-[10px]">1st</span>
                              )}
                              <span className={`${lvlChip} uppercase tracking-wider text-[10px]`}>
                                {lvl}
                              </span>
                              {f.is_mutual && (
                                <span className="pc-chip pc-chip--accent text-[10px]">Mutual</span>
                              )}
                            </div>

                            {f.headline && (
                              <div className="text-[13px] text-[var(--pc-text)]/90 line-clamp-2 leading-snug">
                                {f.headline}
                              </div>
                            )}

                            {(company || f.location || (f.follower_count || 0) > 0 || (f.messages_count || 0) > 0 || f.last_engagement_at) && (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--pc-text-muted)] pt-0.5">
                                {company && (
                                  <span className="inline-flex items-center gap-1 text-[var(--pc-text)]/80">
                                    <Building2 className="h-3 w-3 shrink-0 text-[var(--pc-text-muted)]" />
                                    <span className="truncate max-w-[200px]">{company}</span>
                                  </span>
                                )}
                                {f.location && <span className="truncate max-w-[180px]">{f.location}</span>}
                                {(f.follower_count || 0) > 0 && (
                                  <span>{f.follower_count?.toLocaleString()} followers</span>
                                )}
                                {(f.messages_count || 0) > 0 && (
                                  f.latest_conversation_id ? (
                                    <a
                                      href={conversationHref(f.latest_conversation_id)}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (isPlainLeftClick(e)) {
                                          e.preventDefault();
                                          void openConversation(f.latest_conversation_id!);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline font-medium"
                                    >
                                      <MessageSquare className="h-3 w-3 text-[var(--pc-accent)]" />
                                      {f.messages_count} msg
                                      {f.last_message_at ? ` · ${fmtRelativeShort(f.last_message_at)}` : ""}
                                    </a>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void openConversationForProfile(f.profile_id);
                                      }}
                                      className="inline-flex items-center gap-1 text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline font-medium cursor-pointer"
                                    >
                                      <MessageSquare className="h-3 w-3 text-[var(--pc-accent)]" />
                                      {f.messages_count} msg
                                      {f.last_message_at ? ` · ${fmtRelativeShort(f.last_message_at)}` : ""}
                                    </button>
                                  )
                                )}
                                {f.last_engagement_at && (
                                  <span className="inline-flex items-center gap-1">
                                    <Zap className="h-3 w-3 text-[var(--pc-accent)]" />
                                    Eng {fmtRelativeShort(f.last_engagement_at)}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          <div
                            className="flex items-center gap-2 shrink-0 self-center"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {linkedInUrl && (
                              <a
                                href={linkedInUrl}
                                target="_blank"
                                rel="noreferrer"
                                className={
                                  showFollowingPill
                                    ? "rounded-full border border-[var(--pc-border-strong)] text-[var(--pc-text)] hover:bg-[var(--pc-surface-subtle)] px-3.5 py-1 text-xs font-semibold transition-colors"
                                    : "rounded-full border border-[var(--pc-accent)] text-[var(--pc-accent)] hover:bg-[var(--pc-accent-soft)] px-3.5 py-1 text-xs font-semibold transition-colors"
                                }
                              >
                                {showFollowingPill ? "Following" : "Follow"}
                              </a>
                            )}
                            {linkedInUrl && (
                              <a
                                href={linkedInUrl}
                                target="_blank"
                                rel="noreferrer"
                                title="Open on LinkedIn"
                                className="p-1.5 rounded-full text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] hover:bg-[var(--pc-surface-subtle)] transition-colors"
                              >
                                <ExternalLink className="h-4 w-4" />
                              </a>
                            )}
                          </div>
                        </article>
                      );
                    })}

                    {follows.length === 0 && (followsSearching || !followsLoaded) && !err && (
                      <div className="p-10 text-center text-sm text-[var(--pc-text-muted)]">
                        Loading {tab}…
                      </div>
                    )}
                    {follows.length === 0 && followsLoaded && !followsSearching && !err && (
                      <div className="p-10 text-center space-y-2 text-sm text-[var(--pc-text-muted)]">
                        <div>No {tab} captured yet.</div>
                        <div className="text-xs">
                          Start <strong>Autopilot</strong> in the Pulse Chrome extension (with{" "}
                          <strong>Followers &amp; Following</strong> checked), or open your LinkedIn {tab} page and click{" "}
                          <strong>Load all {tab}</strong>.
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {followsHasMore && (
                  <div ref={followsLoadMoreRef} className="flex justify-center pt-2">
                    <button
                      type="button"
                      disabled={followsLoadingMore}
                      onClick={() => void loadMoreFollows()}
                      className="pc-btn pc-btn--secondary"
                    >
                      {followsLoadingMore
                        ? `Loading more ${tab}…`
                        : `Load more (${Math.max(0, followsTotal - follows.length).toLocaleString()} remaining)`}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* COMPANIES (RECONCILED WITH PROFILE EXPERIENCES) */}
            {tab === "companies" && !activeCompany && (
              <div className="space-y-4">
                <PageExplainer id={helpIds.page("companies")} topic="companies" />

                <div className="pc-card p-3 sm:p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1 min-w-0">
                      <Search className="h-4 w-4 text-[var(--pc-text-muted)] pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void loadTab("companies", query);
                        }}
                        placeholder="Search companies by name, industry, tagline, website…"
                        aria-label="Search companies"
                        className="pc-input w-full pl-9 pr-9"
                      />
                      {query && (
                        <button
                          type="button"
                          aria-label="Clear search"
                          onClick={() => setQuery("")}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] p-0.5 rounded"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <select
                      aria-label="Sort companies"
                      value={companySort}
                      onChange={(e) => setCompanySort(e.target.value)}
                      className="pc-select w-full sm:w-52 shrink-0"
                    >
                      <option value="people">Most people</option>
                      <option value="current">Most current team</option>
                      <option value="connections">Most 1st-degree connections</option>
                      <option value="recent">Recently seen</option>
                      <option value="name">Name (A → Z)</option>
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      { id: "", label: `All (${(companiesSummary?.total ?? companiesTotal).toLocaleString()})` },
                      { id: "people", label: `With people (${(companiesSummary?.with_people ?? 0).toLocaleString()})` },
                      { id: "current", label: `Current team (${(companiesSummary?.with_current ?? 0).toLocaleString()})` },
                      { id: "connected", label: `1st-degree connections (${(companiesSummary?.with_connections ?? 0).toLocaleString()})` },
                    ].map((opt) => (
                      <button
                        key={opt.id || "all"}
                        type="button"
                        onClick={() => setCompanyScope(opt.id)}
                        className={`pc-chip cursor-pointer ${companyScope === opt.id ? "pc-chip--accent" : "pc-chip--neutral"}`}
                      >
                        {opt.label}
                      </button>
                    ))}
                    <span className="ml-auto text-[11px] text-[var(--pc-text-muted)] tabular-nums">
                      {companiesSearching || !companiesLoaded
                        ? "Loading…"
                        : `Showing ${companies.length.toLocaleString()} of ${companiesTotal.toLocaleString()}`}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {companies.map((org) => {
                    const target = companyLinkedInTarget(org);
                    return (
                      <article
                        key={org.id}
                        onClick={() => openCompanyPage(org.id)}
                        className="pc-card hover:border-[var(--pc-accent)] p-4 flex flex-col gap-3 transition-colors cursor-pointer"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <CompanyLogo name={org.name} logoData={org.logo_data} seed={org.id} size="md" />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <a
                                href={companyHref(org.id)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    openCompanyPage(org.id);
                                  }
                                }}
                                className="font-semibold text-sm text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline truncate"
                              >
                                {org.name}
                              </a>
                              <a
                                href={target.updateUrl}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  triggerLinkedInSync(target.updateUrl, target.updateKind, { label: org.name });
                                }}
                                title={
                                  target.isSearchFallback
                                    ? `Find and sync ${org.name} on LinkedIn`
                                    : `Update ${org.name} details & logo on LinkedIn`
                                }
                                className="text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] shrink-0"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            </div>
                            {(org.industry || org.tagline) && (
                              <div className="text-xs text-[var(--pc-text-muted)] line-clamp-2 leading-relaxed">
                                {org.tagline || org.industry}
                              </div>
                            )}
                            {org.industry && org.tagline && (
                              <div className="text-[11px] text-[var(--pc-text-muted)] truncate">{org.industry}</div>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--pc-text-muted)] pt-2 border-t border-[var(--pc-border)]">
                          <span className="inline-flex items-center gap-1 text-[var(--pc-text)] font-medium">
                            <Users className="h-3 w-3 text-[var(--pc-accent)]" />
                            {org.people_count} {org.people_count === 1 ? "person" : "people"}
                          </span>
                          {org.current_people_count > 0 && (
                            <span className="pc-chip pc-chip--accent text-[10px]">
                              {org.current_people_count} current
                            </span>
                          )}
                          {org.connections_count > 0 && (
                            <span className="pc-chip pc-chip--neutral text-[10px]">
                              {org.connections_count} 1st
                            </span>
                          )}
                          {org.website && (
                            <a
                              href={org.website}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="ml-auto inline-flex items-center gap-1 text-[var(--pc-accent)] hover:underline truncate max-w-[160px]"
                            >
                              <Globe className="h-3 w-3 shrink-0" />
                              {org.website.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/.*$/, "")}
                            </a>
                          )}
                        </div>
                      </article>
                    );
                  })}

                  {companies.length === 0 && (companiesSearching || !companiesLoaded) && !err && (
                    <div className="col-span-full pc-card p-10 text-center text-sm text-[var(--pc-text-muted)]">
                      Loading companies…
                    </div>
                  )}
                  {companies.length === 0 && companiesLoaded && !companiesSearching && !err && (
                    <div className="col-span-full pc-card p-10 text-center text-sm text-[var(--pc-text-muted)]">
                      No companies reconciled yet. Visit LinkedIn profiles (or run Autopilot) to extract Experience histories and reconcile them automatically.
                    </div>
                  )}
                </div>

                {companiesHasMore && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      disabled={companiesLoadingMore}
                      onClick={() => void loadMoreCompanies()}
                      className="pc-btn pc-btn--secondary"
                    >
                      {companiesLoadingMore
                        ? "Loading more companies…"
                        : `Load more (${Math.max(0, companiesTotal - companies.length).toLocaleString()} remaining)`}
                    </button>
                  </div>
                )}
              </div>
            )}

            {tab === "companies" && activeCompany && (() => {
              const org = activeCompany.organization;
              const orgTarget = companyLinkedInTarget(org);
              const allSyncPlan = buildCompanyAllSyncPlan(activeCompany);
              const needle = companyPeopleSearch.trim().toLowerCase();
              const visiblePeople = activeCompany.people.filter((p) => {
                if (companyRoleFilter === "current" && !p.is_current) return false;
                if (companyRoleFilter === "past" && p.is_current) return false;
                if (companyRoleFilter === "connected" && !p.is_connected) return false;
                if (needle) {
                  const hay = [
                    p.full_name,
                    p.title,
                    p.headline,
                    p.location,
                    p.description,
                    ...(p.skills || []),
                  ]
                    .filter(Boolean)
                    .join(" ")
                    .toLowerCase();
                  if (!hay.includes(needle)) return false;
                }
                return true;
              });

              return (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <a
                      href="#/companies"
                      onClick={(e) => {
                        if (isPlainLeftClick(e)) {
                          e.preventDefault();
                          navigate("companies");
                        }
                      }}
                      className="pc-btn pc-btn--ghost pc-btn--sm"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      All Companies
                    </a>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void copyText(`org:${org.id}`, pulseAbsoluteUrl(companyHref(org.id)))}
                        className="pc-btn pc-btn--secondary pc-btn--sm"
                      >
                        {copiedKey === `org:${org.id}` ? (
                          <Check className="h-3.5 w-3.5 text-[var(--pc-accent)]" />
                        ) : (
                          <Link2 className="h-3.5 w-3.5" />
                        )}
                        {copiedKey === `org:${org.id}` ? "Link copied" : "Copy link"}
                      </button>
                      {org.website && (
                        <a
                          href={org.website}
                          target="_blank"
                          rel="noreferrer"
                          className="pc-btn pc-btn--secondary pc-btn--sm"
                        >
                          <Globe className="h-3.5 w-3.5" />
                          Website
                        </a>
                      )}
                      <a
                        href={orgTarget.updateUrl}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() =>
                          triggerLinkedInSync(orgTarget.updateUrl, orgTarget.updateKind, { label: org.name })
                        }
                        title={
                          orgTarget.isSearchFallback
                            ? `Find ${org.name} on LinkedIn — extension automatically resolves the company page and syncs details & logo`
                            : `Open ${org.name} on LinkedIn and auto-sync details & logo`
                        }
                        className={`pc-btn ${allSyncPlan.steps.length > 1 ? "pc-btn--secondary" : "pc-btn--primary"} pc-btn--sm no-underline`}
                      >
                        Update Company <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                      {orgTarget.postsUrl && (
                        <a
                          href={orgTarget.postsUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() =>
                            triggerLinkedInSync(orgTarget.postsUrl, "company_posts", { label: org.name })
                          }
                          title={`Open ${org.name} posts on LinkedIn and auto-sync`}
                          className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                        >
                          Update Posts <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                      {allSyncPlan.steps.length > 1 && (
                        <a
                          href={allSyncPlan.firstUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() =>
                            triggerLinkedInSync(allSyncPlan.firstUrl, allSyncPlan.firstKind, {
                              label: allSyncPlan.label,
                              steps: allSyncPlan.steps,
                            })
                          }
                          title={`Open 1 LinkedIn tab to update ${org.name} and all ${activeCompany.stats.unique_people} reconciled people (profile + experience + posts)`}
                          className="pc-btn pc-btn--primary pc-btn--sm no-underline"
                        >
                          Update All ({allSyncPlan.steps.length}) <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  </div>

                  {/* Company overview card */}
                  <div className="pc-card p-5 space-y-4">
                    <div className="flex items-start gap-3.5">
                      <CompanyLogo name={org.name} logoData={org.logo_data} seed={org.id} size="lg" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <h2 className="text-lg font-semibold text-[var(--pc-text)] m-0">{org.name}</h2>
                        {org.tagline && (
                          <p className="text-sm text-[var(--pc-text-muted)] m-0 leading-relaxed">{org.tagline}</p>
                        )}
                        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--pc-text-muted)] pt-1">
                          {org.industry && <span>{org.industry}</span>}
                          <span>
                            <strong className="text-[var(--pc-text)]">{activeCompany.stats.unique_people}</strong> people
                          </span>
                          <span>
                            <strong className="text-[var(--pc-accent)]">{activeCompany.stats.current_roles}</strong> current
                          </span>
                          <span>
                            <strong className="text-[var(--pc-text)]">{activeCompany.stats.past_roles}</strong> past
                          </span>
                          <span>
                            <strong className="text-[var(--pc-text)]">{activeCompany.stats.connections}</strong> 1st-degree
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2 pt-3 border-t border-[var(--pc-border)]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {[
                          { id: "all" as const, label: `All (${activeCompany.people.length})` },
                          { id: "current" as const, label: `Current (${activeCompany.stats.current_roles})` },
                          { id: "past" as const, label: `Past (${activeCompany.stats.past_roles})` },
                          { id: "connected" as const, label: `1st-degree (${activeCompany.stats.connections})` },
                        ].map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setCompanyRoleFilter(opt.id)}
                            className={`pc-chip cursor-pointer ${companyRoleFilter === opt.id ? "pc-chip--accent" : "pc-chip--neutral"}`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      <input
                        value={companyPeopleSearch}
                        onChange={(e) => setCompanyPeopleSearch(e.target.value)}
                        placeholder="Filter people by name, title, skill…"
                        className="pc-input sm:w-64 sm:ml-auto text-xs"
                      />
                    </div>
                  </div>

                  {/* Reconciled People list */}
                  <div className="pc-card divide-y divide-[var(--pc-border)] overflow-hidden">
                    {visiblePeople.map((person) => {
                      const displayName = person.full_name || person.public_id || person.profile_id;
                      return (
                        <article
                          key={person.experience_id}
                          onClick={() => void openProfile(person.profile_id)}
                          className="p-4 hover:bg-[var(--pc-surface-subtle)]/45 transition-colors cursor-pointer flex items-start gap-3.5"
                        >
                          <a
                            href={profileHref(person.profile_id)}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isPlainLeftClick(e)) {
                                e.preventDefault();
                                void openProfile(person.profile_id);
                              }
                            }}
                            className="shrink-0 rounded-full"
                          >
                            <ProfileAvatar
                              name={displayName}
                              avatarData={person.avatar_data}
                              seed={person.profile_id}
                              size="md"
                            />
                          </a>

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <a
                                href={profileHref(person.profile_id)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    void openProfile(person.profile_id);
                                  }
                                }}
                                className="font-semibold text-sm text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline"
                              >
                                {displayName}
                              </a>
                              {person.is_current ? (
                                <span className="pc-chip pc-chip--accent text-[10px]">Current</span>
                              ) : (
                                <span className="pc-chip pc-chip--neutral text-[10px]">Past</span>
                              )}
                              {person.is_connected && (
                                <span className="pc-chip pc-chip--neutral text-[10px]">1st</span>
                              )}
                            </div>

                            {person.title && (
                              <div className="text-[13px] font-medium text-[var(--pc-text)]">
                                {person.title}
                                {person.employment_type ? ` · ${person.employment_type}` : ""}
                              </div>
                            )}

                            {(person.date_range || person.location) && (
                              <div className="text-xs text-[var(--pc-text-muted)] flex flex-wrap items-center gap-2">
                                {person.date_range && (
                                  <span>
                                    {person.date_range}
                                    {person.duration ? ` · ${person.duration}` : ""}
                                  </span>
                                )}
                                {person.location && <span>{person.location}</span>}
                              </div>
                            )}

                            {person.description && (
                              <p className="text-xs text-[var(--pc-text-muted)] whitespace-pre-wrap leading-relaxed line-clamp-3 m-0 pt-1">
                                {person.description}
                              </p>
                            )}

                            {person.skills && person.skills.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-1">
                                {person.skills.map((sk) => (
                                  <span key={sk} className="pc-chip pc-chip--neutral text-[10px]">
                                    {sk}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>

                          <div
                            className="flex flex-wrap items-center justify-end gap-1.5 shrink-0 self-center"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {(() => {
                              const profUrl = safeProfileLinkedInUrl(person.profile_url, person.full_name);
                              const expUrl = profileExperienceLinkedInUrl(person.profile_url, person.public_id);
                              return (
                                <>
                                  {profUrl && (
                                    <a
                                      href={profUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      onClick={() => triggerLinkedInSync(profUrl, "profile", { label: displayName })}
                                      title={`Update ${displayName}'s profile on LinkedIn`}
                                      className="pc-btn pc-btn--secondary pc-btn--sm text-[11px] no-underline"
                                    >
                                      Profile <ExternalLink className="h-3 w-3" />
                                    </a>
                                  )}
                                  {expUrl && (
                                    <a
                                      href={expUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      onClick={() => triggerLinkedInSync(expUrl, "experience", { label: displayName })}
                                      title={`Update ${displayName}'s full experience & company logos on LinkedIn`}
                                      className="pc-btn pc-btn--secondary pc-btn--sm text-[11px] no-underline"
                                    >
                                      Experience <ExternalLink className="h-3 w-3" />
                                    </a>
                                  )}
                                </>
                              );
                            })()}
                            {person.latest_conversation_id && (
                              <a
                                href={conversationHref(person.latest_conversation_id)}
                                onClick={(e) => {
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    void openConversation(person.latest_conversation_id!);
                                  }
                                }}
                                className="rounded-full border border-[var(--pc-accent)] text-[var(--pc-accent)] hover:bg-[var(--pc-accent-soft)] px-3 py-1 text-xs font-semibold transition-colors no-underline"
                              >
                                Message
                              </a>
                            )}
                          </div>
                        </article>
                      );
                    })}

                    {visiblePeople.length === 0 && (
                      <div className="p-8 text-center text-sm text-[var(--pc-text-muted)]">
                        No people match this filter for {org.name}.
                      </div>
                    )}
                  </div>

                  {/* Captured Company Posts */}
                  {activeCompany.posts && activeCompany.posts.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-[var(--pc-text)] m-0">
                          Captured Company Posts ({activeCompany.posts.length})
                        </h3>
                        {orgTarget.postsUrl && (
                          <a
                            href={orgTarget.postsUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={() =>
                              triggerLinkedInSync(orgTarget.postsUrl, "company_posts", { label: org.name })
                            }
                            className="text-xs font-medium text-[var(--pc-accent)] hover:underline inline-flex items-center gap-1 no-underline"
                          >
                            Sync more posts <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                      <div className="pc-card divide-y divide-[var(--pc-border)] overflow-hidden">
                        {activeCompany.posts.map((post) => {
                          const postUrl = resolveLinkedInUrl(post.url);
                          return (
                            <article key={post.id} className="p-4 space-y-2">
                              <div className="flex items-center justify-between gap-2 text-xs text-[var(--pc-text-muted)]">
                                <span>{fmtDate(post.published_at || post.last_seen_at)}</span>
                                <div className="flex items-center gap-2">
                                  {(post.reactions_count || 0) > 0 && <span>{post.reactions_count} reactions</span>}
                                  {(post.comments_count || 0) > 0 && <span>{post.comments_count} comments</span>}
                                  {postUrl && (
                                    <a
                                      href={postUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      onClick={() => triggerLinkedInSync(postUrl, "post", { label: org.name })}
                                      title="Open post on LinkedIn and auto-sync comments"
                                      className="pc-btn pc-btn--secondary pc-btn--sm text-[11px] no-underline"
                                    >
                                      Update Post <ExternalLink className="h-3 w-3" />
                                    </a>
                                  )}
                                </div>
                              </div>
                              {post.text && (
                                <p className="text-sm text-[var(--pc-text)] whitespace-pre-wrap leading-relaxed line-clamp-4 m-0">
                                  {post.text}
                                </p>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* POSTS */}
            {tab === "posts" && (
              <div className="space-y-4">
                <PageExplainer id={helpIds.page("posts")} topic="posts" />
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void loadTab("posts", query);
                  }}
                  className="flex gap-2"
                >
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter posts by author or text…"
                    className="pc-input flex-1"
                  />
                  <button type="submit" className="pc-btn pc-btn--secondary">
                    Filter
                  </button>
                </form>

                <div className="space-y-3">
                  {posts.map((post) => (
                    <article key={post.id} className="pc-card p-5 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          {post.author_profile_id ? (
                            <a
                              href={profileHref(post.author_profile_id)}
                              onClick={(e) => {
                                if (isPlainLeftClick(e)) {
                                  e.preventDefault();
                                  void openProfile(post.author_profile_id);
                                }
                              }}
                              className="shrink-0 rounded-full"
                            >
                              <ProfileAvatar
                                name={post.author_name || "LinkedIn author"}
                                avatarData={post.author_avatar_data}
                                seed={post.author_profile_id || post.author_name || post.id}
                                size="sm"
                              />
                            </a>
                          ) : (
                            <ProfileAvatar
                              name={post.author_name || "LinkedIn author"}
                              avatarData={post.author_avatar_data}
                              seed={post.author_profile_id || post.author_name || post.id}
                              size="sm"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {post.author_profile_id ? (
                                <a
                                  href={profileHref(post.author_profile_id)}
                                  onClick={(e) => {
                                    if (isPlainLeftClick(e)) {
                                      e.preventDefault();
                                      void openProfile(post.author_profile_id);
                                    }
                                  }}
                                  className="text-sm font-semibold text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline truncate"
                                >
                                  {post.author_name || "Unknown author"}
                                </a>
                              ) : (
                                <span className="text-sm font-semibold text-[var(--pc-text)] truncate">
                                  {post.author_name || "Unknown author"}
                                </span>
                              )}
                              {post.is_sponsored && (
                                <span className="pc-chip pc-chip--neutral text-[10px]">Sponsored</span>
                              )}
                            </div>
                            {post.author_headline && (
                              <div className="text-xs text-[var(--pc-text-muted)] truncate max-w-md">
                                {post.author_headline}
                              </div>
                            )}
                            <div className="flex items-center gap-1 text-[11px] text-[var(--pc-text-muted)] mt-0.5">
                              <span>{fmtDate(post.published_at || post.last_seen_at)}</span>
                              <span aria-hidden="true">·</span>
                              <Globe className="h-3 w-3" />
                            </div>
                          </div>
                        </div>
                        {post.url && (
                          <a
                            href={post.url}
                            target="_blank"
                            rel="noreferrer"
                            className="pc-btn pc-btn--ghost pc-btn--sm shrink-0"
                          >
                            LinkedIn <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>

                      <FormattedPostText text={post.text} clampLines={5} />

                      <div className="flex flex-wrap items-center gap-4 pt-2.5 border-t border-[var(--pc-border)] text-xs text-[var(--pc-text-muted)]">
                        <span className="inline-flex items-center gap-1.5">
                          <ThumbsUp className="h-3.5 w-3.5" />
                          <strong className="text-[var(--pc-text)] font-medium">{post.reactions_count}</strong>
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <MessageSquare className="h-3.5 w-3.5" />
                          <strong className="text-[var(--pc-text)] font-medium">{post.comments_count}</strong>
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <Repeat2 className="h-3.5 w-3.5" />
                          <strong className="text-[var(--pc-text)] font-medium">{post.reposts_count}</strong>
                        </span>
                        <div className="ml-auto flex items-center gap-3">
                          <a
                            href={postHref(post.id)}
                            onClick={(e) => {
                              if (isPlainLeftClick(e)) {
                                e.preventDefault();
                                void openPost(post.id);
                              }
                            }}
                            className="font-medium text-[var(--pc-accent)] hover:underline cursor-pointer"
                          >
                            Comments &amp; Details
                          </a>
                          <button
                            type="button"
                            onClick={() => void trackExistingPost(post)}
                            className="font-medium text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] hover:underline cursor-pointer"
                          >
                            Track Audience
                          </button>
                        </div>
                      </div>
                    </article>
                  ))}
                  {posts.length === 0 && (
                    <div className="text-sm text-[var(--pc-text-muted)] py-10 text-center">
                      No posts captured yet.
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* MY POSTS & CREATOR ANALYTICS */}
            {tab === "my-posts" && (() => {
              const maxImpressions = Math.max(1, ...myPosts.map((p) => p.impressions_count || 0));
              const totalImpr = myPostsSummary?.total_impressions ?? 0;
              const totalEng = myPostsSummary?.total_engagements ?? 0;
              const avgEngRate = totalImpr > 0 ? ((totalEng / totalImpr) * 100).toFixed(2) : null;
              return (
                <div className="space-y-5">
                  <PageExplainer id={helpIds.page("my-posts")} topic="my_posts" />
                  <div className="pc-card p-5 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--pc-text)]">
                          <BarChart3 className="h-4 w-4 text-[var(--pc-accent)]" />
                          My Posts &amp; Creator Analytics
                          <Help topic="my_posts" />
                        </div>
                        <p className="text-xs text-[var(--pc-text-muted)] m-0 leading-relaxed">
                          Track your published LinkedIn posts, impressions, engagement rate, and missing comments.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={exportMyPostsCSV}
                          disabled={myPosts.length === 0}
                          className="pc-btn pc-btn--secondary pc-btn--sm"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Export CSV
                        </button>
                        <a
                          href="https://www.linkedin.com/in/me/recent-activity/all/"
                          target="_blank"
                          rel="noreferrer"
                          className="pc-btn pc-btn--secondary pc-btn--sm"
                        >
                          Your Activity Feed <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                        <a
                          href={creatorPostsUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() => triggerLinkedInSync(creatorPostsUrl, "my_posts")}
                          title="Open LinkedIn Creator Posts and auto-sync impressions & comments"
                          className="pc-btn pc-btn--primary pc-btn--sm"
                        >
                          Sync Analytics on LinkedIn <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-bg)] p-3">
                        <div className="text-[11px] text-[var(--pc-text-muted)]">My Posts</div>
                        <div className="text-xl font-bold text-[var(--pc-text)] mt-0.5">
                          {myPostsSummary?.total_posts ?? myPosts.length}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-bg)] p-3">
                        <div className="text-[11px] text-[var(--pc-text-muted)]">Total Impressions</div>
                        <div className="text-xl font-bold text-[var(--pc-accent)] mt-0.5">
                          {totalImpr.toLocaleString()}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-bg)] p-3">
                        <div className="text-[11px] text-[var(--pc-text-muted)]">Total Engagements</div>
                        <div className="text-xl font-bold text-[var(--pc-text)] mt-0.5 flex items-baseline gap-1.5">
                          <span>{totalEng.toLocaleString()}</span>
                          {avgEngRate && (
                            <span className="text-xs font-medium text-[var(--pc-accent)]">
                              {avgEngRate}%
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-bg)] p-3">
                        <div className="text-[11px] text-[var(--pc-text-muted)]">Comments Captured</div>
                        <div className="text-xl font-bold text-[var(--pc-text)] mt-0.5">
                          {myPostsSummary?.total_captured_comments ?? 0}
                          <span className="text-xs font-normal text-[var(--pc-text-muted)]">
                            {" "}
                            / {myPostsSummary?.total_comments ?? 0}
                          </span>
                        </div>
                      </div>
                    </div>

                    {myPostsSummary?.last_analytics_at && (
                      <div className="text-[11px] text-[var(--pc-text-muted)] flex items-center gap-1.5 flex-wrap">
                        <span>Last analytics refresh: {fmtDate(myPostsSummary.last_analytics_at)}</span>
                        <span>·</span>
                        <span>
                          {myPostsSummary.posts_missing_comments > 0
                            ? `${myPostsSummary.posts_missing_comments} post(s) still missing comments (queued in Autopilot)`
                            : "All captured comments up to date"}
                        </span>
                        <Help topic="autopilot" />
                      </div>
                    )}
                  </div>

                  {/* Filter & Sort bar */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void loadTab("my-posts", query);
                    }}
                    className="flex flex-col sm:flex-row gap-2"
                  >
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Filter my posts by content…"
                      className="pc-input flex-1"
                    />
                    <select
                      aria-label="Sort my posts"
                      value={myPostsSort}
                      onChange={(e) => setMyPostsSort(e.target.value)}
                      className="pc-select sm:w-52"
                    >
                      <option value="impressions">Top Impressions</option>
                      <option value="engagement">Highest Engagement %</option>
                      <option value="reactions">Most Reactions</option>
                      <option value="comments">Most Comments</option>
                      <option value="missing_comments">Missing Comments First</option>
                      <option value="published">Newest Published</option>
                    </select>
                    <button type="submit" className="pc-btn pc-btn--secondary">
                      Filter
                    </button>
                  </form>

                  {/* Ranked My Posts list */}
                  <div className="space-y-3">
                    {myPosts.map((post, idx) => {
                      const impr = post.impressions_count || 0;
                      const pctWidth = impr > 0 ? Math.max(4, Math.round((impr / maxImpressions) * 100)) : 0;
                      return (
                        <article key={post.id} className="pc-card p-5 space-y-3.5">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="flex items-start gap-3 min-w-0">
                              <ProfileAvatar
                                name={post.author_name || "You"}
                                avatarData={post.author_avatar_data}
                                seed={post.author_profile_id || post.author_name || post.id}
                                size="sm"
                              />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                  <span className="font-semibold text-sm text-[var(--pc-text)]">
                                    {post.author_name || `Post #${idx + 1}`}
                                  </span>
                                  <span className="pc-chip pc-chip--neutral text-[10px]">#{idx + 1}</span>
                                  {post.missing_comments > 0 ? (
                                    <span className="pc-chip pc-chip--warn text-[10px]">
                                      Missing {post.missing_comments} comment{post.missing_comments === 1 ? "" : "s"}
                                    </span>
                                  ) : post.comments_count > 0 ? (
                                    <span className="pc-chip pc-chip--accent text-[10px]">
                                      All comments captured
                                    </span>
                                  ) : null}
                                  {post.is_tracked && (
                                    <span className="pc-chip pc-chip--accent text-[10px]">Tracked</span>
                                  )}
                                </div>
                                {post.author_headline && (
                                  <div className="text-xs text-[var(--pc-text-muted)] truncate max-w-md mt-0.5">
                                    {post.author_headline}
                                  </div>
                                )}
                                <div className="flex items-center gap-1 text-[11px] text-[var(--pc-text-muted)] mt-0.5">
                                  <span>{fmtDate(post.published_at || post.last_seen_at)}</span>
                                  <span aria-hidden="true">·</span>
                                  <Globe className="h-3 w-3" />
                                </div>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              <a
                                href={postHref(post.id)}
                                onClick={(e) => {
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    void openPost(post.id);
                                  }
                                }}
                                className="pc-btn pc-btn--ghost pc-btn--sm"
                              >
                                <MessageSquare className="h-3.5 w-3.5" />
                                Comments
                              </a>
                              {post.is_tracked && post.tracked_id ? (
                                <a
                                  href={trackedHref(post.tracked_id)}
                                  onClick={(e) => {
                                    if (isPlainLeftClick(e)) {
                                      e.preventDefault();
                                      openTrackedPage(post.tracked_id);
                                    }
                                  }}
                                  className="pc-btn pc-btn--primary pc-btn--sm"
                                >
                                  Audience ({post.captured_comments})
                                </a>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => void trackExistingPost(post)}
                                  className="pc-btn pc-btn--secondary pc-btn--sm"
                                >
                                  <Target className="h-3.5 w-3.5" />
                                  Track Post
                                </button>
                              )}
                              {post.url && (
                                <a
                                  href={post.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="pc-btn pc-btn--ghost pc-btn--sm"
                                >
                                  LinkedIn <ExternalLink className="h-3 w-3" />
                                </a>
                              )}
                            </div>
                          </div>

                          {post.text ? (
                            <FormattedPostText text={post.text} clampLines={5} />
                          ) : (
                            <p className="text-sm text-[var(--pc-text-muted)] m-0 italic">
                              No post text captured yet — open post on LinkedIn to capture full text.
                            </p>
                          )}

                          {/* Impressions visual bar */}
                          {impr > 0 && (
                            <div className="h-1.5 w-full rounded-full bg-[var(--pc-surface-subtle)] overflow-hidden">
                              <div
                                className="h-full rounded-full bg-[var(--pc-accent)]"
                                style={{ width: `${pctWidth}%` }}
                              />
                            </div>
                          )}

                          {/* Analytics metrics strip — crisp Lucide icons only */}
                          <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--pc-text-muted)] pt-2.5 border-t border-[var(--pc-border)]">
                            <span className="inline-flex items-center gap-1.5">
                              <Eye className="h-3.5 w-3.5 text-[var(--pc-accent)]" />
                              <strong className="text-[var(--pc-text)]">{impr.toLocaleString()}</strong> impressions
                            </span>
                            <span className="inline-flex items-center gap-1.5">
                              <ThumbsUp className="h-3.5 w-3.5" />
                              <strong className="text-[var(--pc-text)]">{post.reactions_count}</strong> reactions
                            </span>
                            <span className="inline-flex items-center gap-1.5">
                              <MessageSquare className="h-3.5 w-3.5" />
                              <strong className="text-[var(--pc-text)]">{post.captured_comments}</strong>
                              <span>/ {post.comments_count} comments</span>
                            </span>
                            <span className="inline-flex items-center gap-1.5">
                              <Repeat2 className="h-3.5 w-3.5" />
                              <strong className="text-[var(--pc-text)]">{post.reposts_count}</strong> reposts
                            </span>
                            {post.engagement_rate > 0 && (
                              <span className="ml-auto font-semibold text-[var(--pc-accent)]">
                                {post.engagement_rate.toFixed(2)}% engagement
                              </span>
                            )}
                          </div>
                        </article>
                      );
                    })}

                    {myPosts.length === 0 && (
                      <div className="pc-card p-10 text-center space-y-3">
                        <div className="text-sm text-[var(--pc-text-muted)]">
                          No personal posts with analytics captured yet.
                        </div>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          <a
                            href={creatorPostsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="pc-btn pc-btn--primary pc-btn--sm"
                          >
                            Open LinkedIn Creator Posts ↗
                          </a>
                          <a
                            href="https://www.linkedin.com/in/me/recent-activity/all/"
                            target="_blank"
                            rel="noreferrer"
                            className="pc-btn pc-btn--secondary pc-btn--sm"
                          >
                            Open Your Activity Feed ↗
                          </a>
                        </div>
                        <div className="text-xs text-[var(--pc-text-muted)]">
                          Open either link above (Creator Posts or your Activity Feed) and scroll or click <strong>Load all posts</strong> in the Pulse extension popup to sync your posts, impressions, and comments.
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* TRACKED POSTS & DEDICATED POST AUDIENCE PAGE */}
            {tab === "tracked" && !activeTracked && (
              <div className="space-y-6">
                <PageExplainer id={helpIds.page("tracked")} topic="tracked_posts" />
                <form onSubmit={handleTrackPostSubmit} className="pc-card p-5 space-y-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[var(--pc-text)]">
                    <Target className="h-4 w-4 text-[var(--pc-accent)]" />
                    Track a LinkedIn Post &amp; Capture Commenters
                    <Help topic="tracked_posts" />
                  </div>
                  <p className="text-xs text-[var(--pc-text-muted)] m-0 leading-relaxed">
                    Paste any LinkedIn post link (including sponsored ads like competitor campaigns). Pulse creates a dedicated audience page for that post, links every commenter you capture, and prioritizes enriching their profiles in Autopilot.
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                    <input
                      value={trackUrlInput}
                      onChange={(e) => setTrackUrlInput(e.target.value)}
                      placeholder="https://www.linkedin.com/posts/... or /feed/update/..."
                      className="pc-input md:col-span-2"
                      required
                    />
                    <input
                      value={trackTitleInput}
                      onChange={(e) => setTrackTitleInput(e.target.value)}
                      placeholder="Optional label (e.g. n8n self-host ad)"
                      className="pc-input"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--pc-text-muted)]">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={trackSponsoredInput}
                          onChange={(e) => setTrackSponsoredInput(e.target.checked)}
                          className="accent-[var(--pc-accent)]"
                        />
                        Sponsored / Ad post
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={trackPriorityInput}
                          onChange={(e) => setTrackPriorityInput(e.target.checked)}
                          className="accent-[var(--pc-accent)]"
                        />
                        Prioritize commenters in Autopilot
                      </label>
                    </div>
                    <button type="submit" disabled={trackBusy} className="pc-btn pc-btn--primary">
                      <Plus className="h-4 w-4" />
                      {trackBusy ? "Creating…" : "Track Post"}
                    </button>
                  </div>
                </form>

                <div className="space-y-3">
                  {trackedPosts.map((tp) => {
                    const authorDisplay = tp.author_name || tp.title || "LinkedIn Post";
                    return (
                      <article key={tp.id} className="pc-card p-4 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0 flex-1">
                            {tp.author_profile_id ? (
                              <a
                                href={profileHref(tp.author_profile_id)}
                                onClick={(e) => {
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    void openProfile(tp.author_profile_id!);
                                  }
                                }}
                                title={`Inspect ${authorDisplay}`}
                                className="shrink-0 rounded-full cursor-pointer"
                              >
                                <ProfileAvatar
                                  name={authorDisplay}
                                  avatarData={tp.author_avatar_data}
                                  seed={tp.author_profile_id || authorDisplay}
                                  size="md"
                                />
                              </a>
                            ) : (
                              <ProfileAvatar
                                name={authorDisplay}
                                avatarData={tp.author_avatar_data}
                                seed={tp.post_id || authorDisplay}
                                size="md"
                              />
                            )}
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <a
                                  href={trackedHref(tp.id)}
                                  onClick={(e) => {
                                    if (isPlainLeftClick(e)) {
                                      e.preventDefault();
                                      openTrackedPage(tp.id);
                                    }
                                  }}
                                  className="text-left text-sm font-semibold text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline cursor-pointer"
                                >
                                  {tp.title || tp.author_name || tp.url}
                                </a>
                                {tp.is_sponsored && (
                                  <span className="pc-chip pc-chip--neutral text-[10px]">Sponsored</span>
                                )}
                                {tp.priority_enrich && (
                                  <span className="pc-chip pc-chip--accent text-[10px]">
                                    <Sparkles className="h-3 w-3 mr-0.5 inline" />
                                    Autopilot Priority
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-[var(--pc-text-muted)] truncate">
                                <strong className="font-medium text-[var(--pc-text)]/85">
                                  {tp.author_name || "LinkedIn"}
                                </strong>
                                {tp.author_headline ? ` · ${tp.author_headline}` : ` · ${tp.url}`}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <a
                              href={tp.url}
                              target="_blank"
                              rel="noreferrer"
                              className="pc-btn pc-btn--secondary pc-btn--sm"
                            >
                              Open <ExternalLink className="h-3 w-3" />
                            </a>
                            <a
                              href={trackedHref(tp.id)}
                              onClick={(e) => {
                                if (isPlainLeftClick(e)) {
                                  e.preventDefault();
                                  openTrackedPage(tp.id);
                                }
                              }}
                              className="pc-btn pc-btn--primary pc-btn--sm"
                            >
                              Audience ({tp.unique_commenters})
                            </a>
                            <button
                              type="button"
                              aria-label="Remove tracked post"
                              title="Remove from watchlist (keeps captured data)"
                              onClick={() => void removeTrackedPost(tp.id)}
                              className="pc-btn pc-btn--ghost pc-btn--icon text-[var(--pc-text-muted)] hover:text-[var(--pc-danger)]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        {tp.post_text && (
                          <p className="text-xs text-[var(--pc-text-muted)] line-clamp-2 m-0 leading-relaxed">
                            {tp.post_text}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--pc-text-muted)] pt-1 border-t border-[var(--pc-border)]">
                          <span>
                            <strong className="text-[var(--pc-text)]">{tp.unique_commenters}</strong> commenters
                          </span>
                          <span>
                            <strong className="text-[var(--pc-text)]">{tp.captured_comments}</strong>
                            {tp.comments_count ? ` / ${tp.comments_count}` : ""} comments
                          </span>
                          <span>
                            <strong className="text-[var(--pc-text)]">{tp.enriched_commenters}</strong> enriched full
                          </span>
                        </div>
                      </article>
                    );
                  })}
                  {trackedPosts.length === 0 && (
                    <div className="pc-card p-10 text-center text-sm text-[var(--pc-text-muted)]">
                      No tracked posts yet. Paste a LinkedIn post URL above to create its dedicated commenter audience page.
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === "tracked" && activeTracked && (() => {
              const tp = activeTracked.tracked_post;
              const post = activeTracked.post;
              const postUrl = tp?.url || post.url;
              const allThreads = activeTracked.threads || [];
              const threadMatches = (t: ThreadedComment): boolean => {
                const participants = [t, ...(t.replies || [])];
                if (audienceDetailFilter !== "all") {
                  const wantFull = audienceDetailFilter === "full";
                  if (
                    !participants.some(
                      (c) => ((c.author_detail_level || "").toLowerCase() === "full") === wantFull,
                    )
                  ) {
                    return false;
                  }
                }
                if (audienceSearch.trim()) {
                  const needle = audienceSearch.trim().toLowerCase();
                  const hay = participants
                    .flatMap((c) => [
                      c.author_name,
                      c.author_headline,
                      c.author_company,
                      c.author_title,
                      c.author_public_id,
                      c.text,
                    ])
                    .filter(Boolean)
                    .join(" ")
                    .toLowerCase();
                  if (!hay.includes(needle)) return false;
                }
                return true;
              };
              const filteredThreads = allThreads.filter(threadMatches);
              const filteredAudience = activeTracked.audience.filter((m) => {
                const isFull = (m.profile.detail_level || "").toLowerCase() === "full";
                if (audienceDetailFilter === "full" && !isFull) return false;
                if (audienceDetailFilter === "missing" && isFull) return false;
                if (audienceSearch.trim()) {
                  const needle = audienceSearch.trim().toLowerCase();
                  const hay = [
                    m.profile.full_name,
                    m.profile.headline,
                    m.profile.current_company,
                    m.profile.current_title,
                    m.profile.public_id,
                    ...m.comments.map((c) => c.text),
                  ]
                    .filter(Boolean)
                    .join(" ")
                    .toLowerCase();
                  if (!hay.includes(needle)) return false;
                }
                return true;
              });

              return (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => navigate("tracked")}
                      className="pc-btn pc-btn--ghost pc-btn--sm"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      All Tracked Posts
                    </button>
                    <div className="flex flex-wrap items-center gap-2">
                      {tp && (
                        <button
                          type="button"
                          onClick={() => void copyText(`tp:${tp.id}`, pulseAbsoluteUrl(trackedHref(tp.id)))}
                          title="Copy Pulse link to this tracked post"
                          className="pc-btn pc-btn--secondary pc-btn--sm"
                        >
                          {copiedKey === `tp:${tp.id}` ? (
                            <Check className="h-3.5 w-3.5 text-[var(--pc-accent)]" />
                          ) : (
                            <Link2 className="h-3.5 w-3.5" />
                          )}
                          {copiedKey === `tp:${tp.id}` ? "Link copied" : "Copy link"}
                        </button>
                      )}
                      {tp && (
                        <button
                          type="button"
                          onClick={() => void toggleTrackedPriority(tp)}
                          className={`pc-btn pc-btn--sm ${tp.priority_enrich ? "pc-btn--primary" : "pc-btn--secondary"}`}
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          {tp.priority_enrich ? "Autopilot Priority: ON" : "Autopilot Priority: OFF"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => exportAudienceCSV(activeTracked)}
                        disabled={activeTracked.audience.length === 0}
                        className="pc-btn pc-btn--secondary pc-btn--sm"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Export CSV
                      </button>
                      {postUrl && (
                        <a
                          href={postUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() => triggerLinkedInSync(postUrl, "post")}
                          title="Open post on LinkedIn and automatically collect all comments & replies"
                          className="pc-btn pc-btn--primary pc-btn--sm"
                        >
                          Update on LinkedIn <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  </div>

                  {/* Post card styled like the original LinkedIn post + inline comment thread */}
                  <article className="pc-card overflow-hidden">
                    <div className="p-5 sm:p-6 space-y-4">
                      {/* LinkedIn-style Author Header */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <ProfileAvatar
                            name={post.author_name || tp?.title || "LinkedIn author"}
                            avatarData={post.author_avatar_data}
                            seed={post.author_profile_id || post.author_name || post.id}
                            size="lg"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {post.author_profile_id ? (
                                <a
                                  href={profileHref(post.author_profile_id)}
                                  onClick={(e) => {
                                    if (isPlainLeftClick(e)) {
                                      e.preventDefault();
                                      void openProfile(post.author_profile_id);
                                    }
                                  }}
                                  className="text-[15px] font-semibold text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline cursor-pointer text-left"
                                >
                                  {post.author_name || "LinkedIn Author"}
                                </a>
                              ) : (
                                <span className="text-[15px] font-semibold text-[var(--pc-text)]">
                                  {post.author_name || tp?.title || "Tracked LinkedIn Post"}
                                </span>
                              )}
                              {post.is_mine && (
                                <span className="text-xs text-[var(--pc-text-muted)]">· You</span>
                              )}
                              {(tp?.is_sponsored || post.is_sponsored) && (
                                <span className="pc-chip pc-chip--neutral text-[10px]">Sponsored</span>
                              )}
                            </div>
                            {post.author_headline && (
                              <div className="text-xs text-[var(--pc-text-muted)] line-clamp-1 mt-0.5">
                                {post.author_headline}
                              </div>
                            )}
                            <div className="flex items-center gap-1.5 text-xs text-[var(--pc-text-muted)] mt-0.5">
                              <span>{post.published_at ? fmtDate(post.published_at) : "Tracked post"}</span>
                              <span aria-hidden="true">·</span>
                              <Globe className="h-3 w-3" />
                            </div>
                          </div>
                        </div>
                        <Help topic="tracked_posts" />
                      </div>

                      {/* Full LinkedIn Post Body */}
                      {post.text ? (
                        <FormattedPostText text={post.text} />
                      ) : (
                        <div className="text-xs text-[var(--pc-text-muted)] bg-[var(--pc-surface-subtle)] rounded-lg p-3.5 border border-[var(--pc-border)] leading-relaxed">
                          Post content &amp; comments not captured yet. Click <strong>Open on LinkedIn</strong>, then open the <strong>Pulse Chrome extension</strong> popup on that tab and click <strong>Collect comments</strong> (or scroll/click <em>Load more comments</em>).
                        </div>
                      )}

                      {/* LinkedIn-style Engagement Bar */}
                      <div className="flex flex-wrap items-center gap-5 pt-3 border-t border-[var(--pc-border)] text-xs text-[var(--pc-text-muted)]">
                        {(post.impressions_count || 0) > 0 && (
                          <span className="inline-flex items-center gap-1.5">
                            <Eye className="h-3.5 w-3.5 text-[var(--pc-accent)]" />
                            <strong className="text-[var(--pc-text)]">
                              {(post.impressions_count || 0).toLocaleString()}
                            </strong>{" "}
                            impressions
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1.5">
                          <ThumbsUp className="h-3.5 w-3.5" />
                          <strong className="text-[var(--pc-text)]">{post.reactions_count || 0}</strong> reactions
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <MessageSquare className="h-3.5 w-3.5" />
                          <strong className="text-[var(--pc-text)]">{activeTracked.stats.captured_comments}</strong>
                          {post.comments_count ? (
                            <span>/ {post.comments_count} comments</span>
                          ) : (
                            <span>comments</span>
                          )}
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <Repeat2 className="h-3.5 w-3.5" />
                          <strong className="text-[var(--pc-text)]">{post.reposts_count || 0}</strong> reposts
                        </span>
                        <span className="ml-auto flex items-center gap-3 text-[11px]">
                          <span>
                            <strong className="text-[var(--pc-text)]">{activeTracked.stats.unique_commenters}</strong> people
                          </span>
                          <span>
                            <strong className="text-[var(--pc-accent)]">{activeTracked.stats.enriched_commenters}</strong> full
                          </span>
                          {activeTracked.stats.to_enrich > 0 && (
                            <span>
                              <strong className="text-[var(--pc-text)]">{activeTracked.stats.to_enrich}</strong> pending
                            </span>
                          )}
                        </span>
                      </div>
                    </div>

                    {/* LinkedIn-style Comments & Audience Section directly below the post */}
                    <div className="border-t border-[var(--pc-border)] bg-[var(--pc-bg)]/50 p-4 sm:p-5 space-y-4">
                      {/* Audience filter bar */}
                      <div className="space-y-2.5">
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            value={audienceSearch}
                            onChange={(e) => setAudienceSearch(e.target.value)}
                            placeholder="Search comments & commenters by name, headline, company, or text…"
                            className="pc-input flex-1 text-xs"
                          />
                          <select
                            value={audienceDetailFilter}
                            onChange={(e) => setAudienceDetailFilter(e.target.value as "all" | "full" | "missing")}
                            className="pc-select sm:w-44 text-xs"
                          >
                            <option value="all">All profiles</option>
                            <option value="full">Enriched (full)</option>
                            <option value="missing">Needs enrich</option>
                          </select>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <div className="inline-flex rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface)] p-0.5 mr-1">
                            <button
                              type="button"
                              onClick={() => setAudienceViewMode("threads")}
                              className={`px-2.5 py-0.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                                audienceViewMode === "threads"
                                  ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)]"
                                  : "text-[var(--pc-text-muted)] hover:text-[var(--pc-text)]"
                              }`}
                            >
                              Threads ({allThreads.length})
                            </button>
                            <button
                              type="button"
                              onClick={() => setAudienceViewMode("people")}
                              className={`px-2.5 py-0.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                                audienceViewMode === "people"
                                  ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)]"
                                  : "text-[var(--pc-text-muted)] hover:text-[var(--pc-text)]"
                              }`}
                            >
                              People ({activeTracked.audience.length})
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* LinkedIn-faithful Nested Comment Threads (Default) */}
                      {audienceViewMode === "threads" && (
                        <div className="space-y-5">
                          {filteredThreads.map((root) => {
                            const replies = root.replies || [];
                            const renderThreadComment = (
                              c: ThreadedComment,
                              isReply: boolean,
                              parentAuthorName?: string,
                            ) => {
                              const pid = c.author_profile_id || "";
                              const isFull = (c.author_detail_level || "").toLowerCase() === "full";
                              const mentionCandidate = isReply
                                ? parentAuthorName || (c.is_post_author ? root.author_name : post.author_name)
                                : undefined;
                              return (
                                <div className="min-w-0 flex-1 space-y-1.5">
                                  <div className="rounded-xl rounded-tl-sm bg-[var(--pc-surface)] border border-[var(--pc-border)] px-3.5 py-3 space-y-2">
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          {pid ? (
                                            <a
                                              href={profileHref(pid)}
                                              onClick={(e) => {
                                                if (isPlainLeftClick(e)) {
                                                  e.preventDefault();
                                                  void openProfile(pid);
                                                }
                                              }}
                                              className="text-[13.5px] font-semibold text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline text-left"
                                            >
                                              {c.author_name || c.author_public_id || "Unknown commenter"}
                                            </a>
                                          ) : (
                                            <span className="text-[13.5px] font-semibold text-[var(--pc-text)]">
                                              {c.author_name || "Unknown commenter"}
                                            </span>
                                          )}
                                          {c.is_post_author && (
                                            <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-[var(--pc-text)]/80 text-[var(--pc-surface)] leading-none">
                                              Author
                                            </span>
                                          )}
                                          {!c.is_post_author && c.author_connection_degree && (
                                            <span className="text-[11px] text-[var(--pc-text-muted)]">
                                              · {c.author_connection_degree}
                                            </span>
                                          )}
                                          {!c.is_post_author && (
                                            <span
                                              className={`pc-chip text-[10px] uppercase ${isFull ? "pc-chip--accent" : "pc-chip--neutral"}`}
                                            >
                                              {c.author_detail_level || "ref"}
                                            </span>
                                          )}
                                        </div>
                                        {c.author_headline && (
                                          <div className="text-xs text-[var(--pc-text-muted)] line-clamp-1 mt-0.5">
                                            {c.author_headline}
                                          </div>
                                        )}
                                      </div>
                                      <div className="flex items-center gap-2 shrink-0 text-[11px] text-[var(--pc-text-muted)]">
                                        <span>{fmtRelativeShort(c.published_at) || fmtDate(c.published_at)}</span>
                                        {c.author_profile_url && (
                                          <a
                                            href={safeProfileLinkedInUrl(c.author_profile_url, c.author_name)}
                                            target="_blank"
                                            rel="noreferrer"
                                            title="Open profile on LinkedIn"
                                            className="hover:text-[var(--pc-accent)]"
                                          >
                                            <ExternalLink className="h-3 w-3" />
                                          </a>
                                        )}
                                      </div>
                                    </div>

                                    <FormattedPostText text={c.text} leadingMention={mentionCandidate} />

                                    <div className="flex items-center gap-3 text-[11px] text-[var(--pc-text-muted)] pt-0.5">
                                      {c.reactions_count ? (
                                        <span className="inline-flex items-center gap-1">
                                          <ThumbsUp className="h-3 w-3" />
                                          {c.reactions_count}
                                        </span>
                                      ) : null}
                                      {!isReply && replies.length > 0 && (
                                        <span className="inline-flex items-center gap-1">
                                          <MessageSquare className="h-3 w-3" />
                                          {replies.length} {replies.length === 1 ? "reply" : "replies"}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              );
                            };

                            return (
                              <div key={root.id} className="flex items-stretch gap-3">
                                {/* Left column: parent avatar + LinkedIn vertical thread connector rail */}
                                <div className="flex flex-col items-center shrink-0 pt-0.5">
                                  {root.author_profile_id ? (
                                    <a
                                      href={profileHref(root.author_profile_id)}
                                      onClick={(e) => {
                                        if (isPlainLeftClick(e)) {
                                          e.preventDefault();
                                          void openProfile(root.author_profile_id!);
                                        }
                                      }}
                                      className="block rounded-full"
                                    >
                                      <ProfileAvatar
                                        name={root.author_name || root.author_public_id}
                                        avatarData={root.author_avatar_data}
                                        seed={root.author_profile_id || root.author_name || root.id}
                                        size="sm"
                                      />
                                    </a>
                                  ) : (
                                    <ProfileAvatar
                                      name={root.author_name}
                                      avatarData={root.author_avatar_data}
                                      seed={root.author_name || root.id}
                                      size="sm"
                                    />
                                  )}
                                  {replies.length > 0 && (
                                    <div className="w-[2px] flex-1 bg-[var(--pc-border-strong)]/70 rounded-full mt-1.5 mb-4" />
                                  )}
                                </div>

                                {/* Right column: root comment + nested child replies */}
                                <div className="min-w-0 flex-1 space-y-3">
                                  {renderThreadComment(root, false)}

                                  {replies.length > 0 && (
                                    <div className="space-y-3 pt-0.5">
                                      {replies.map((reply) => {
                                        const mentionTarget =
                                          reply.author_profile_id === root.author_profile_id
                                            ? post.author_name
                                            : root.author_name;
                                        return (
                                          <div key={reply.id} className="relative flex items-start gap-2.5 pl-1">
                                            {/* Horizontal branch tick connecting from the parent rail */}
                                            <span
                                              aria-hidden="true"
                                              className="absolute -left-[29px] top-4 w-6 h-[2px] bg-[var(--pc-border-strong)]/70 rounded-full"
                                            />
                                            <div className="pt-0.5 shrink-0">
                                              {reply.author_profile_id ? (
                                                <a
                                                  href={profileHref(reply.author_profile_id)}
                                                  onClick={(e) => {
                                                    if (isPlainLeftClick(e)) {
                                                      e.preventDefault();
                                                      void openProfile(reply.author_profile_id!);
                                                    }
                                                  }}
                                                  className="block rounded-full"
                                                >
                                                  <ProfileAvatar
                                                    name={reply.author_name || reply.author_public_id}
                                                    avatarData={reply.author_avatar_data}
                                                    seed={reply.author_profile_id || reply.author_name || reply.id}
                                                    size="sm"
                                                  />
                                                </a>
                                              ) : (
                                                <ProfileAvatar
                                                  name={reply.author_name}
                                                  avatarData={reply.author_avatar_data}
                                                  seed={reply.author_name || reply.id}
                                                  size="sm"
                                                />
                                              )}
                                            </div>
                                            {renderThreadComment(reply, true, mentionTarget)}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}

                          {filteredThreads.length === 0 && (
                            <div className="rounded-xl border border-dashed border-[var(--pc-border-strong)] bg-[var(--pc-surface)] p-8 text-center text-sm text-[var(--pc-text-muted)]">
                              {allThreads.length === 0
                                ? 'No comments captured yet. Open this post on LinkedIn and click "Collect comments" in the Pulse extension popup.'
                                : "No comment threads match your current filter."}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Grouped People View */}
                      {audienceViewMode === "people" && (
                      <div className="space-y-4">
                        {filteredAudience.map((member) => {
                          const p = member.profile;
                          const isFull = (p.detail_level || "").toLowerCase() === "full";
                          return (
                            <div key={member.profile_id || p.full_name} className="flex items-start gap-3">
                              <div className="pt-0.5 shrink-0">
                                {member.profile_id ? (
                                  <a
                                    href={profileHref(member.profile_id)}
                                    onClick={(e) => {
                                      if (isPlainLeftClick(e)) {
                                        e.preventDefault();
                                        void openProfile(member.profile_id);
                                      }
                                    }}
                                    className="block rounded-full"
                                  >
                                    <ProfileAvatar
                                      name={p.full_name || p.public_id}
                                      avatarData={p.avatar_data}
                                      seed={member.profile_id || p.full_name || "c"}
                                      size="sm"
                                    />
                                  </a>
                                ) : (
                                  <ProfileAvatar
                                    name={p.full_name || p.public_id}
                                    avatarData={p.avatar_data}
                                    seed={member.profile_id || p.full_name || "c"}
                                    size="sm"
                                  />
                                )}
                              </div>

                              <div className="min-w-0 flex-1 space-y-2">
                                {member.comments.map((cm, cmIdx) => (
                                  <div
                                    key={cm.id}
                                    className={`rounded-xl rounded-tl-sm bg-[var(--pc-surface)] border border-[var(--pc-border)] px-3.5 py-3 space-y-2 ${
                                      cm.parent_comment_id ? "ml-4 border-l-2 border-l-[var(--pc-accent)]/40" : ""
                                    }`}
                                  >
                                    {cmIdx === 0 && (
                                      <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            {member.profile_id ? (
                                              <a
                                                href={profileHref(member.profile_id)}
                                                onClick={(e) => {
                                                  if (isPlainLeftClick(e)) {
                                                    e.preventDefault();
                                                    void openProfile(member.profile_id);
                                                  }
                                                }}
                                                className="text-sm font-semibold text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline cursor-pointer text-left"
                                              >
                                                {p.full_name || p.public_id || "Unknown commenter"}
                                              </a>
                                            ) : (
                                              <span className="text-sm font-semibold text-[var(--pc-text)]">
                                                {p.full_name || "Unknown commenter"}
                                              </span>
                                            )}
                                            {p.connection_degree && (
                                              <span className="text-[11px] text-[var(--pc-text-muted)]">
                                                · {p.connection_degree}
                                              </span>
                                            )}
                                            <span
                                              className={`pc-chip text-[10px] uppercase ${isFull ? "pc-chip--accent" : "pc-chip--neutral"}`}
                                            >
                                              {p.detail_level || "ref"}
                                            </span>
                                          </div>
                                          {p.headline && (
                                            <div className="text-xs text-[var(--pc-text-muted)] line-clamp-1">
                                              {p.headline}
                                            </div>
                                          )}
                                          {(p.current_company || p.location) && (
                                            <div className="text-[11px] text-[var(--pc-text-muted)] flex flex-wrap items-center gap-2.5 mt-0.5">
                                              {p.current_company && (
                                                <span className="inline-flex items-center gap-1">
                                                  <Building2 className="h-3 w-3" />
                                                  {p.current_title ? `${p.current_title} @ ` : ""}
                                                  {p.current_company}
                                                </span>
                                              )}
                                              {p.location && <span>{p.location}</span>}
                                            </div>
                                          )}
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0 text-[11px] text-[var(--pc-text-muted)]">
                                          <span>{fmtRelativeShort(cm.published_at) || fmtDate(cm.published_at)}</span>
                                          {p.profile_url && (
                                            <a
                                              href={p.profile_url}
                                              target="_blank"
                                              rel="noreferrer"
                                              title="Open profile on LinkedIn"
                                              className="hover:text-[var(--pc-accent)]"
                                            >
                                              <ExternalLink className="h-3 w-3" />
                                            </a>
                                          )}
                                        </div>
                                      </div>
                                    )}

                                    <FormattedPostText text={cm.text} />

                                    <div className="flex items-center gap-3 text-[11px] text-[var(--pc-text-muted)] pt-0.5">
                                      {cmIdx > 0 && (
                                        <span>{fmtRelativeShort(cm.published_at) || fmtDate(cm.published_at)}</span>
                                      )}
                                      {cm.reactions_count ? (
                                        <span className="inline-flex items-center gap-1">
                                          <ThumbsUp className="h-3 w-3" />
                                          {cm.reactions_count}
                                        </span>
                                      ) : null}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          );
                        })}

                        {filteredAudience.length === 0 && (
                          <div className="rounded-xl border border-dashed border-[var(--pc-border-strong)] bg-[var(--pc-surface)] p-8 text-center text-sm text-[var(--pc-text-muted)]">
                            {activeTracked.audience.length === 0
                              ? 'No comments captured yet. Open this post on LinkedIn and click "Collect comments" in the Pulse extension popup.'
                              : "No comments match your current filter."}
                          </div>
                        )}
                      </div>
                      )}
                    </div>
                  </article>
                </div>
              );
            })()}

            {/* MESSAGES (Unified Wire & Echo Split Master-Detail) */}
            {tab === "messages" && (() => {
              const selectedMatchesFilter = Boolean(
                selectedConv &&
                  (chatFilter === "all" ||
                    (chatFilter === "group"
                      ? selectedConv.conversation.chat_type === "group"
                      : selectedConv.conversation.chat_type !== "group")),
              );
              const displayedConversations =
                selectedConv &&
                selectedMatchesFilter &&
                !conversations.some((c) => c.id === selectedConv.conversation.id)
                  ? [selectedConv.conversation, ...conversations]
                  : conversations;
              const activeConv = selectedMatchesFilter ? selectedConv?.conversation || null : null;
              const activeTitle = activeConv
                ? activeConv.display_title || activeConv.title || activeConv.participant_names || activeConv.conversation_urn
                : "";
              const activeParticipants: ConversationParticipant[] = activeConv?.participants || [];
              const otherParticipants = activeParticipants.filter((p) => !p.is_me);
              const isGroupChat = activeConv?.chat_type === "group";
              const headerSubtitle = activeConv
                ? isGroupChat
                  ? otherParticipants.map((p) => p.full_name).join(", ") || activeConv.participant_names || ""
                  : activeConv.counterparty_headline || ""
                : "";
              const hasChatMeta = Boolean(
                activeConv &&
                  (activeParticipants.length > 0 ||
                    activeConv.conversation_urn ||
                    activeConv.notes ||
                    activeConv.counterparty_headline),
              );
              return (
                <div className="space-y-3">
                  <PageExplainer id={helpIds.page("messages")} topic="messages" />
                  <div className="pc-card overflow-hidden flex flex-col lg:flex-row h-[calc(100dvh-6.25rem)] min-h-[520px]">
                    {/* Master List (Wire & Echo style) */}
                    <aside className="w-full lg:w-[340px] xl:w-[360px] shrink-0 border-b lg:border-b-0 lg:border-r border-[var(--pc-border)] flex flex-col max-h-[38dvh] lg:max-h-none bg-[var(--pc-surface)]">
                      <div className="p-3 border-b border-[var(--pc-border)] space-y-2.5 shrink-0">
                        <div className="relative">
                          <Search
                            size={14}
                            className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                          />
                          <input
                            type="search"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="Filter chats…"
                            className="pc-input !pl-8 !py-1.5 text-sm pr-7"
                          />
                          {query && (
                            <button
                              type="button"
                              aria-label="Clear search"
                              onClick={() => setQuery("")}
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                        <div className="pc-seg w-full" role="tablist" aria-label="Chat type">
                          {(
                            [
                              ["all", "All"],
                              ["dm", "Direct"],
                              ["group", "Groups"],
                            ] as const
                          ).map(([val, label]) => (
                            <button
                              key={val}
                              type="button"
                              role="tab"
                              aria-selected={chatFilter === val}
                              onClick={() => {
                                setChatFilter(val);
                                if (
                                  selectedConv &&
                                  ((val === "group" && selectedConv.conversation.chat_type !== "group") ||
                                    (val === "dm" && selectedConv.conversation.chat_type === "group"))
                                ) {
                                  setSelectedConv(null);
                                  setShowChatInfo(false);
                                  setEditingConvNote(false);
                                  if (window.location.hash !== "#/messages") {
                                    window.history.replaceState(null, "", "#/messages");
                                  }
                                }
                              }}
                              className="pc-seg-item flex-1"
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div ref={convListRef} className="flex-1 overflow-y-auto divide-y divide-[var(--pc-border)]">
                        {displayedConversations.length === 0 ? (
                          <p className="p-5 text-sm text-[var(--pc-text-muted)] text-center m-0">
                            No chats match this filter.
                          </p>
                        ) : (
                          displayedConversations.map((conv) => {
                            const active = activeConv?.id === conv.id;
                            const displayTitle =
                              conv.display_title || conv.title || conv.participant_names || conv.conversation_urn;
                            const ts = formatShortChatTime(conv.last_message_at);
                            const previewLine = formatConversationPreviewPrefix(conv);
                            return (
                              <a
                                key={conv.id}
                                href={conversationHref(conv.id)}
                                data-conv-id={conv.id}
                                aria-current={active ? "page" : undefined}
                                onClick={(e) => {
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    void openConversation(conv.id);
                                  }
                                }}
                                className={`w-full text-left px-3 py-2.5 transition-colors no-underline text-inherit flex items-center gap-3 ${
                                  active
                                    ? "bg-[var(--pc-accent-soft)]"
                                    : "bg-transparent hover:bg-[var(--pc-surface-subtle)]"
                                }`}
                              >
                                <ProfileAvatar
                                  name={displayTitle}
                                  avatarData={conv.avatar_data}
                                  seed={conv.counterparty_profile_id || conv.id}
                                  size="md"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-baseline justify-between gap-2">
                                    <span className="font-medium text-sm truncate text-[var(--pc-text)]">
                                      {displayTitle}
                                    </span>
                                    {ts && (
                                      <span className="text-[11px] text-[var(--pc-text-muted)] shrink-0">
                                        {ts}
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center justify-between gap-2 mt-0.5">
                                    <p className="text-xs text-[var(--pc-text-muted)] truncate m-0 flex-1">
                                      {previewLine}
                                    </p>
                                    <div className="flex items-center gap-1 shrink-0">
                                      {conv.chat_type === "group" && (
                                        <span className="pc-chip pc-chip--info !text-[10px] !py-0">Group</span>
                                      )}
                                      {conv.notes && (
                                        <span className="pc-chip pc-chip--warn !text-[10px] !py-0" title="Has private note">
                                          <StickyNote size={9} />
                                        </span>
                                      )}
                                      {conv.message_count > 0 && (
                                        <span
                                          className="inline-flex items-center justify-center rounded-full bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] text-[10px] font-semibold px-1.5 min-w-[18px] h-[18px] tabular-nums"
                                          title={`${conv.message_count} ${conv.message_count === 1 ? "message" : "messages"} captured`}
                                        >
                                          {conv.message_count}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </a>
                            );
                          })
                        )}
                      </div>
                    </aside>

                    {/* Detail Thread (Wire & Echo unified style) */}
                    <section className="flex-1 min-w-0 flex flex-col bg-[var(--pc-surface)] overflow-hidden">
                      {!selectedConv || !activeConv ? (
                        <div className="flex-1 grid place-items-center p-8 text-sm text-[var(--pc-text-muted)] bg-[var(--pc-surface-subtle)]/40">
                          Select a chat to read captured messages.
                        </div>
                      ) : (
                        <>
                          {/* Compact single-bar header */}
                          <div className="px-4 py-2.5 border-b border-[var(--pc-border)] flex items-center justify-between gap-3 shrink-0 bg-[var(--pc-surface)]">
                            <button
                              type="button"
                              onClick={() => hasChatMeta && setShowChatInfo((v) => !v)}
                              className={`flex items-center gap-3 min-w-0 flex-1 text-left bg-transparent border-0 p-0 ${
                                hasChatMeta ? "cursor-pointer" : "cursor-default"
                              }`}
                              title={hasChatMeta ? "Click to toggle chat info & participants" : undefined}
                            >
                              <ProfileAvatar
                                name={activeTitle}
                                avatarData={activeConv.avatar_data}
                                seed={activeConv.counterparty_profile_id || activeConv.id}
                                size="sm"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <h2 className="text-sm font-semibold m-0 truncate text-[var(--pc-text)]">
                                    {activeTitle}
                                  </h2>
                                  <span className="pc-chip pc-chip--accent !text-[10.5px] shrink-0">
                                    {isGroupChat ? "Group" : "Direct"}
                                  </span>
                                  <span
                                    className="pc-chip pc-chip--neutral !text-[10.5px] tabular-nums shrink-0"
                                    title={`${selectedConv.totalMessages} ${selectedConv.totalMessages === 1 ? "message" : "messages"} captured`}
                                  >
                                    {selectedConv.totalMessages}{" "}
                                    {selectedConv.totalMessages === 1 ? "msg" : "msgs"}
                                  </span>
                                </div>
                                {headerSubtitle && (
                                  <p className="text-xs text-[var(--pc-text-muted)] truncate m-0 mt-0.5">
                                    {headerSubtitle}
                                  </p>
                                )}
                              </div>
                            </button>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {!isGroupChat && activeConv.counterparty_profile_id && (
                                <a
                                  href={profileHref(activeConv.counterparty_profile_id)}
                                  onClick={(e) => {
                                    if (isPlainLeftClick(e)) {
                                      e.preventDefault();
                                      void openProfile(activeConv.counterparty_profile_id!);
                                    }
                                  }}
                                  className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                                  title="Open linked LinkedIn profile"
                                >
                                  <Users size={14} />
                                  <span className="hidden sm:inline">Profile</span>
                                </a>
                              )}
                              {hasChatMeta && (
                                <button
                                  type="button"
                                  className={`pc-btn pc-btn--sm ${
                                    showChatInfo ? "pc-btn--primary" : "pc-btn--secondary"
                                  }`}
                                  onClick={() => setShowChatInfo((v) => !v)}
                                  title="Toggle chat details & participants"
                                >
                                  <Info size={14} />
                                  <span className="hidden sm:inline">Info</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="pc-btn pc-btn--secondary pc-btn--sm"
                                onClick={() => {
                                  setConvNoteDraft(activeConv.notes || "");
                                  setEditingConvNote(true);
                                }}
                                title={activeConv.notes ? "Edit private note" : "Add private note"}
                              >
                                <StickyNote size={14} />
                                <span className="hidden sm:inline">
                                  {activeConv.notes ? "Edit note" : "Add note"}
                                </span>
                              </button>
                              <a
                                href={activeConv.linkedin_url || "https://www.linkedin.com/messaging/"}
                                target="_blank"
                                rel="noreferrer"
                                onClick={() =>
                                  triggerLinkedInSync(
                                    activeConv.linkedin_url || "https://www.linkedin.com/messaging/",
                                    "chat",
                                  )
                                }
                                className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                                title="Open this chat on LinkedIn and automatically sync latest messages"
                              >
                                <ExternalLink size={14} />
                                <span className="hidden xl:inline">Update Chat</span>
                              </a>
                              <button
                                type="button"
                                onClick={() =>
                                  void copyText(
                                    `conv:${activeConv.id}`,
                                    pulseAbsoluteUrl(conversationHref(activeConv.id)),
                                  )
                                }
                                title="Copy direct link to this conversation"
                                className="pc-btn pc-btn--secondary pc-btn--sm"
                              >
                                {copiedKey === `conv:${activeConv.id}` ? (
                                  <Check size={14} className="text-[var(--pc-accent)]" />
                                ) : (
                                  <Link2 size={14} />
                                )}
                                <span className="hidden xl:inline">
                                  {copiedKey === `conv:${activeConv.id}` ? "Copied" : "Link"}
                                </span>
                              </button>
                            </div>
                          </div>

                          {/* Collapsible Chat Info Drawer (Echo style) */}
                          {showChatInfo && hasChatMeta && (
                            <div className="px-4 py-3 border-b border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/70 max-h-56 overflow-y-auto space-y-2.5 text-xs shrink-0">
                              {activeConv.notes && (
                                <div className="bg-[var(--pc-warn-soft)] text-[var(--pc-warn)] rounded-md px-2.5 py-1.5">
                                  <strong>Private note:</strong> {activeConv.notes}
                                </div>
                              )}
                              {activeConv.counterparty_headline && !isGroupChat && (
                                <div>
                                  <div className="font-semibold text-[var(--pc-text-muted)] uppercase tracking-wider text-[10px] mb-0.5">
                                    Headline
                                  </div>
                                  <p className="m-0 text-[var(--pc-text)]">{activeConv.counterparty_headline}</p>
                                </div>
                              )}
                              {activeParticipants.length > 0 && (
                                <div>
                                  <div className="font-semibold text-[var(--pc-text-muted)] uppercase tracking-wider text-[10px] mb-1">
                                    Participants ({activeParticipants.length})
                                  </div>
                                  <div className="flex flex-wrap gap-1.5">
                                    {activeParticipants.map((p, i) =>
                                      p.id ? (
                                        <a
                                          key={p.id}
                                          href={profileHref(p.id)}
                                          onClick={(e) => {
                                            if (isPlainLeftClick(e)) {
                                              e.preventDefault();
                                              void openProfile(p.id!);
                                            }
                                          }}
                                          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[var(--pc-surface)] border border-[var(--pc-border)] text-[11px] text-[var(--pc-text)] no-underline hover:border-[var(--pc-accent)]"
                                        >
                                          <ProfileAvatar
                                            name={p.full_name}
                                            avatarData={p.avatar_data}
                                            seed={p.id}
                                            size="xs"
                                          />
                                          <span>{p.full_name}</span>
                                          {p.is_me && (
                                            <span className="text-[10px] text-[var(--pc-text-muted)]">(You)</span>
                                          )}
                                        </a>
                                      ) : (
                                        <span
                                          key={`${p.full_name}-${i}`}
                                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--pc-surface)] border border-[var(--pc-border)] text-[11px] text-[var(--pc-text)]"
                                        >
                                          {p.full_name}
                                          {p.is_me && (
                                            <span className="text-[10px] text-[var(--pc-text-muted)]">(You)</span>
                                          )}
                                        </span>
                                      ),
                                    )}
                                  </div>
                                </div>
                              )}
                              {activeConv.conversation_urn && (
                                <div className="text-[11px] font-mono text-[var(--pc-text-muted)] truncate">
                                  URN: {activeConv.conversation_urn}
                                </div>
                              )}
                            </div>
                          )}

                          {/* Compact private note strip when Info panel is closed */}
                          {!showChatInfo && activeConv.notes && (
                            <div className="px-4 py-1.5 border-b border-[var(--pc-border)] bg-[var(--pc-warn-soft)] text-[var(--pc-warn)] text-xs flex items-center justify-between gap-2 shrink-0">
                              <span className="truncate">
                                <strong>Note:</strong> {activeConv.notes}
                              </span>
                              <button
                                type="button"
                                className="text-[11px] underline bg-transparent border-0 text-current cursor-pointer shrink-0"
                                onClick={() => {
                                  setConvNoteDraft(activeConv.notes || "");
                                  setEditingConvNote(true);
                                }}
                              >
                                Edit
                              </button>
                            </div>
                          )}

                          {/* Message Thread Canvas (bottom-anchored, Wire + Echo style) */}
                          <div className="relative flex-1 min-h-0 bg-[var(--pc-surface-subtle)]/55">
                            <div
                              ref={chatScrollRef}
                              onScroll={(e) => {
                                const el = e.currentTarget;
                                const distFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
                                setChatScrolledUp(distFromBottom > 180);
                                if (el.scrollTop < 72 && selectedConv.hasMore && !selectedConv.loadingOlder) {
                                  void loadOlderMessages();
                                }
                              }}
                              className="h-full overflow-y-auto px-4 md:px-6 py-4 flex flex-col"
                            >
                              {selectedConv.messages.length === 0 ? (
                                <div className="my-auto text-sm text-[var(--pc-text-muted)] py-8 text-center">
                                  No messages captured for this chat yet. Open the conversation on LinkedIn or run
                                  Autopilot to sync its messages.
                                </div>
                              ) : (
                                <div className="mt-auto flex flex-col gap-2">
                                  {selectedConv.hasMore && (
                                    <div className="flex justify-center pb-2">
                                      <button
                                        type="button"
                                        disabled={selectedConv.loadingOlder}
                                        onClick={() => void loadOlderMessages()}
                                        className="pc-btn pc-btn--secondary pc-btn--sm text-xs"
                                      >
                                        <ChevronUp size={14} />
                                        {selectedConv.loadingOlder
                                          ? "Loading older…"
                                          : `Load older messages (${selectedConv.totalMessages - selectedConv.messages.length} more)`}
                                      </button>
                                    </div>
                                  )}

                                  {selectedConv.messages.map((m, idx) => {
                                    const prev = idx > 0 ? selectedConv.messages[idx - 1] : null;
                                    const next =
                                      idx + 1 < selectedConv.messages.length ? selectedConv.messages[idx + 1] : null;
                                    const day = localDayKey(m.sent_at);
                                    const prevDay = prev ? localDayKey(prev.sent_at) : "";
                                    const nextDay = next ? localDayKey(next.sent_at) : "";
                                    const showDayDivider = Boolean(day) && day !== prevDay;
                                    const samePrevSender =
                                      Boolean(prev) &&
                                      !prev!.is_from_me &&
                                      (prev!.sender_profile_id
                                        ? prev!.sender_profile_id === m.sender_profile_id
                                        : prev!.sender_name === m.sender_name);
                                    const sameNextSender =
                                      Boolean(next) &&
                                      !next!.is_from_me &&
                                      (next!.sender_profile_id
                                        ? next!.sender_profile_id === m.sender_profile_id
                                        : next!.sender_name === m.sender_name);
                                    const showSender = !m.is_from_me && (!samePrevSender || showDayDivider);
                                    const isLastInSenderRun =
                                      !m.is_from_me && (!sameNextSender || (Boolean(nextDay) && nextDay !== day));
                                    const emojiOnly = Boolean(m.body) && isEmojiOnlyText(m.body);
                                    const isHighlighted = Boolean(highlightedMessageId) && m.id === highlightedMessageId;
                                    const senderDisplay = m.sender_name || activeTitle || "Participant";
                                    const senderAvatar =
                                      m.sender_avatar_data || (!isGroupChat ? activeConv.avatar_data : undefined);

                                    const bubble = (
                                      <div
                                        className={`rounded-xl border px-3.5 py-2 text-sm shadow-2xs transition-shadow ${
                                          m.is_from_me
                                            ? "max-w-[78%] self-end rounded-tr-sm border-[var(--pc-accent)]/25 bg-[var(--pc-accent-soft)]"
                                            : "min-w-0 rounded-tl-sm border-[var(--pc-border)] bg-[var(--pc-surface)]"
                                        } ${isHighlighted ? "pulse-msg-highlight" : ""}`}
                                      >
                                        {showSender && (
                                          <div className="mb-0.5 leading-tight">
                                            {m.sender_profile_id ? (
                                              <a
                                                href={profileHref(m.sender_profile_id)}
                                                onClick={(e) => {
                                                  if (isPlainLeftClick(e)) {
                                                    e.preventDefault();
                                                    void openProfile(m.sender_profile_id!);
                                                  }
                                                }}
                                                className="text-[11.5px] font-semibold no-underline hover:underline"
                                                style={{
                                                  color: isGroupChat
                                                    ? senderColorFor(senderDisplay)
                                                    : "var(--pc-accent)",
                                                }}
                                              >
                                                {senderDisplay}
                                              </a>
                                            ) : (
                                              <span
                                                className="text-[11.5px] font-semibold"
                                                style={{
                                                  color: isGroupChat
                                                    ? senderColorFor(senderDisplay)
                                                    : "var(--pc-accent)",
                                                }}
                                              >
                                                {senderDisplay}
                                              </span>
                                            )}
                                          </div>
                                        )}
                                        <p
                                          className={`m-0 text-[var(--pc-text)] whitespace-pre-wrap break-words ${
                                            emojiOnly ? "text-3xl leading-none py-0.5" : "leading-relaxed"
                                          }`}
                                        >
                                          {renderChatLinkifiedText(m.body)}
                                        </p>
                                        <div className="flex items-center justify-end gap-1 text-[10.5px] text-[var(--pc-text-muted)] mt-1 select-none">
                                          <a
                                            href={messagePermalinkHref(activeConv.id, m.id)}
                                            className="text-inherit no-underline hover:underline"
                                            title={`${fmtDate(m.sent_at)} — permalink to this message`}
                                          >
                                            {formatBubbleClock(m.sent_at) || fmtDate(m.sent_at)}
                                          </a>
                                          {m.is_from_me && (
                                            <span
                                              className="text-[var(--pc-accent)] font-semibold"
                                              aria-label="Sent by you"
                                            >
                                              ✓✓
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    );

                                    return (
                                      <div key={m.id} data-msg-id={m.id} className="flex flex-col gap-2">
                                        {showDayDivider && (
                                          <div className="flex justify-center my-1.5">
                                            <span className="px-3 py-0.5 rounded-full text-[11px] font-medium bg-[var(--pc-surface)] border border-[var(--pc-border)] text-[var(--pc-text-muted)] shadow-xs">
                                              {formatDateDividerLabel(m.sent_at)}
                                            </span>
                                          </div>
                                        )}
                                        {m.is_from_me ? (
                                          bubble
                                        ) : (
                                          <div className="flex items-end gap-2 self-start max-w-[85%]">
                                            <div className="w-[30px] shrink-0">
                                              {isLastInSenderRun &&
                                                (m.sender_profile_id ? (
                                                  <a
                                                    href={profileHref(m.sender_profile_id)}
                                                    onClick={(e) => {
                                                      if (isPlainLeftClick(e)) {
                                                        e.preventDefault();
                                                        void openProfile(m.sender_profile_id!);
                                                      }
                                                    }}
                                                    title={`Open ${senderDisplay}`}
                                                    className="block rounded-full"
                                                  >
                                                    <ProfileAvatar
                                                      name={senderDisplay}
                                                      avatarData={senderAvatar}
                                                      seed={m.sender_profile_id || senderDisplay || m.id}
                                                      size="xs"
                                                    />
                                                  </a>
                                                ) : (
                                                  <ProfileAvatar
                                                    name={senderDisplay}
                                                    avatarData={senderAvatar}
                                                    seed={senderDisplay || m.id}
                                                    size="xs"
                                                  />
                                                ))}
                                            </div>
                                            {bubble}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>

                            {chatScrolledUp && (
                              <button
                                type="button"
                                onClick={() => scrollChatToBottom(true)}
                                aria-label="Jump to latest message"
                                className="absolute bottom-3 right-4 pc-btn pc-btn--primary pc-btn--sm shadow-md rounded-full"
                              >
                                <ArrowDown size={14} />
                                Latest
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </section>
                  </div>
                </div>
              );
            })()}

            {/* CATCH UP */}
            {tab === "catch-up" &&
              (() => {
                const buildDefaultCatchupDraft = (ev: CatchupEventRow): string => {
                  const firstName = (ev.person_name || "").trim().split(/\s+/)[0] || "there";
                  let stock = (ev.suggested_message || "").replace(/\.{3,}$/, "!").trim();
                  if (!stock) {
                    if (ev.category === "birthday") {
                      stock = `Happy birthday, ${firstName}! Hope you're having a great week.`;
                    } else if (ev.category === "work_anniversary") {
                      stock = ev.company_name
                        ? `Congrats on the work anniversary at ${ev.company_name}, ${firstName}!`
                        : `Congrats on your work anniversary, ${firstName}!`;
                    } else if (ev.category === "job_change") {
                      stock = ev.company_name
                        ? `Congrats on the new role at ${ev.company_name}, ${firstName}!`
                        : `Congrats on the new role, ${firstName}!`;
                    } else if (ev.category === "education") {
                      stock = `Congrats on the milestone, ${firstName}!`;
                    } else {
                      stock = `Hi ${firstName}, saw your update on LinkedIn — congrats!`;
                    }
                  } else if (!stock.toLowerCase().includes(firstName.toLowerCase())) {
                    stock = `Hi ${firstName}, ${stock.charAt(0).toLowerCase()}${stock.slice(1)}`;
                  }
                  const pitch = catchupPitch.trim();
                  return pitch ? `${stock}\n\n${pitch}` : stock;
                };

                const categoryPills: Array<{ id: string; label: string; count?: number }> = [
                  { id: "all", label: "All", count: catchupSummary?.total },
                  { id: "job_change", label: "Job changes", count: catchupSummary?.job_change },
                  { id: "birthday", label: "Birthdays", count: catchupSummary?.birthday },
                  { id: "work_anniversary", label: "Work anniversaries", count: catchupSummary?.work_anniversary },
                  { id: "education", label: "Education", count: catchupSummary?.education },
                ];

                const categoryLabel = (cat: string) => {
                  switch (cat) {
                    case "job_change":
                      return "Job change";
                    case "birthday":
                      return "Birthday";
                    case "work_anniversary":
                      return "Work anniversary";
                    case "education":
                      return "Education";
                    default:
                      return "Milestone";
                  }
                };

                return (
                  <div className="space-y-4 max-w-3xl mx-auto">
                    <PageExplainer id={helpIds.page("catch_up")} topic="catch_up" />

                    {/* LinkedIn-style category pills + scope + search */}
                    <div className="pc-card p-4 space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {categoryPills.map((pill) => {
                          const active = catchupCategory === pill.id;
                          return (
                            <button
                              key={pill.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setCatchupCategory(pill.id)}
                              className={`rounded-full px-3.5 py-1 text-[13px] font-semibold border transition-colors cursor-pointer ${
                                active
                                  ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                                  : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
                              }`}
                            >
                              {pill.label}
                              {typeof pill.count === "number" ? ` (${pill.count})` : ""}
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--pc-border)]">
                        {[
                          { id: "all" as const, label: "All people" },
                          {
                            id: "never_messaged" as const,
                            label: `Never messaged${catchupSummary ? ` (${catchupSummary.never_messaged})` : ""}`,
                          },
                          { id: "has_chat" as const, label: "Has chat history" },
                        ].map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setCatchupScope(opt.id)}
                            className={`pc-chip cursor-pointer ${
                              catchupScope === opt.id ? "pc-chip--accent" : "pc-chip--neutral"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                        <div className="relative ml-auto">
                          <Search className="h-3.5 w-3.5 text-[var(--pc-text-muted)] pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" />
                          <input
                            value={catchupSearch}
                            onChange={(e) => setCatchupSearch(e.target.value)}
                            placeholder="Filter name, company, milestone…"
                            className="pc-input h-8 min-h-0 pl-8 pr-7 py-1 text-xs w-56 rounded-full"
                          />
                          {catchupSearch && (
                            <button
                              type="button"
                              aria-label="Clear filter"
                              onClick={() => setCatchupSearch("")}
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)]"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Reusable commercial hook blended into every milestone draft */}
                      <div className="pt-2 border-t border-[var(--pc-border)] space-y-1.5">
                        <label
                          htmlFor="catchup-commercial-pitch"
                          className="text-xs font-semibold text-[var(--pc-text)] flex items-center justify-between gap-2"
                        >
                          <span>Commercial follow-up hook (blended with LinkedIn stock greeting)</span>
                          <span className="text-[11px] font-normal text-[var(--pc-text-muted)]">Saved in browser</span>
                        </label>
                        <textarea
                          id="catchup-commercial-pitch"
                          rows={2}
                          value={catchupPitch}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCatchupPitch(val);
                            try {
                              localStorage.setItem("pulse_catchup_commercial_pitch", val);
                            } catch {
                              // ignore storage quota errors
                            }
                          }}
                          placeholder="Optional: e.g. By the way, we built PocketContext for AI-operated workflows — happy to share a quick look if relevant for your team."
                          className="pc-input w-full text-xs leading-relaxed resize-y"
                        />
                      </div>
                    </div>

                    {/* Catch Up milestones feed */}
                    <div className="pc-card divide-y divide-[var(--pc-border)] overflow-hidden">
                      {catchupEvents.map((ev) => {
                        const displayName = ev.person_name || ev.person_public_id || "LinkedIn member";
                        const profUrl = safeProfileLinkedInUrl(ev.person_profile_url, ev.person_name);
                        const isDraftOpen = catchupDraftId === ev.id;
                        return (
                          <article key={ev.id} className="p-4 space-y-3 hover:bg-[var(--pc-surface-subtle)]/35 transition-colors">
                            <div className="flex items-start gap-3.5">
                              <div className="shrink-0 pt-0.5">
                                {ev.profile_id ? (
                                  <a
                                    href={profileHref(ev.profile_id)}
                                    onClick={(e) => {
                                      if (isPlainLeftClick(e)) {
                                        e.preventDefault();
                                        void openProfile(ev.profile_id!);
                                      }
                                    }}
                                    className="block rounded-full"
                                  >
                                    <ProfileAvatar
                                      name={displayName}
                                      avatarData={ev.person_avatar_data}
                                      avatarUrl={ev.person_avatar_url}
                                      seed={ev.profile_id}
                                      size="md"
                                    />
                                  </a>
                                ) : (
                                  <ProfileAvatar
                                    name={displayName}
                                    avatarData={ev.person_avatar_data}
                                    avatarUrl={ev.person_avatar_url}
                                    seed={ev.id}
                                    size="md"
                                  />
                                )}
                              </div>

                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {ev.profile_id ? (
                                    <a
                                      href={profileHref(ev.profile_id)}
                                      onClick={(e) => {
                                        if (isPlainLeftClick(e)) {
                                          e.preventDefault();
                                          void openProfile(ev.profile_id!);
                                        }
                                      }}
                                      className="font-semibold text-sm text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline"
                                    >
                                      {displayName}
                                    </a>
                                  ) : (
                                    <span className="font-semibold text-sm text-[var(--pc-text)]">{displayName}</span>
                                  )}
                                  <span className="pc-chip pc-chip--accent text-[10px]">
                                    {categoryLabel(ev.category)}
                                  </span>
                                  {ev.company_name &&
                                    (ev.organization_id ? (
                                      <a
                                        href={companyHref(ev.organization_id)}
                                        onClick={(e) => {
                                          if (isPlainLeftClick(e)) {
                                            e.preventDefault();
                                            openCompanyPage(ev.organization_id!);
                                          }
                                        }}
                                        className="pc-chip pc-chip--neutral text-[10px] hover:border-[var(--pc-accent)] no-underline"
                                      >
                                        {ev.company_name}
                                      </a>
                                    ) : (
                                      <span className="pc-chip pc-chip--neutral text-[10px]">{ev.company_name}</span>
                                    ))}
                                  {(ev.messages_count || 0) === 0 && (
                                    <span className="pc-chip pc-chip--info text-[10px]">Never messaged</span>
                                  )}
                                </div>

                                <div className="text-[13.5px] font-medium text-[var(--pc-text)] leading-snug">
                                  {ev.headline}
                                </div>

                                {ev.person_headline && (
                                  <div className="text-xs text-[var(--pc-text-muted)] line-clamp-1">
                                    {ev.person_headline}
                                  </div>
                                )}

                                {/* Stock LinkedIn prompt + engagement stats */}
                                <div className="flex flex-wrap items-center gap-2 pt-1.5">
                                  {ev.suggested_message && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (isDraftOpen) {
                                          setCatchupDraftId(null);
                                        } else {
                                          setCatchupDraftId(ev.id);
                                          setCatchupDraftText(buildDefaultCatchupDraft(ev));
                                        }
                                      }}
                                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--pc-accent)] text-[var(--pc-accent)] hover:bg-[var(--pc-accent-soft)] px-3 py-1 text-xs font-semibold transition-colors cursor-pointer"
                                    >
                                      <MessageSquare className="h-3 w-3" />
                                      {ev.suggested_message}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (isDraftOpen) {
                                        setCatchupDraftId(null);
                                      } else {
                                        setCatchupDraftId(ev.id);
                                        setCatchupDraftText(buildDefaultCatchupDraft(ev));
                                      }
                                    }}
                                    className="pc-btn pc-btn--secondary pc-btn--sm text-xs"
                                  >
                                    {isDraftOpen ? "Close draft" : "Blend & draft"}
                                  </button>
                                  {ev.latest_conversation_id && (
                                    <a
                                      href={conversationHref(ev.latest_conversation_id)}
                                      onClick={(e) => {
                                        if (isPlainLeftClick(e)) {
                                          e.preventDefault();
                                          void openConversation(ev.latest_conversation_id!);
                                        }
                                      }}
                                      className="pc-btn pc-btn--ghost pc-btn--sm text-xs no-underline"
                                    >
                                      Open Chat ({ev.messages_count || 1})
                                    </a>
                                  )}
                                  {profUrl && (
                                    <a
                                      href={profUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      onClick={() => triggerLinkedInSync(profUrl, "profile", { label: displayName })}
                                      className="pc-btn pc-btn--ghost pc-btn--sm text-xs no-underline"
                                    >
                                      LinkedIn <ExternalLink className="h-3 w-3" />
                                    </a>
                                  )}
                                  {((ev.reactions_count || 0) > 0 || (ev.comments_count || 0) > 0) && (
                                    <span className="ml-auto inline-flex items-center gap-2.5 text-xs text-[var(--pc-text-muted)]">
                                      {(ev.reactions_count || 0) > 0 && (
                                        <span className="inline-flex items-center gap-1">
                                          <ThumbsUp className="h-3 w-3" />
                                          {ev.reactions_count}
                                        </span>
                                      )}
                                      {(ev.comments_count || 0) > 0 && (
                                        <span className="inline-flex items-center gap-1">
                                          <MessageSquare className="h-3 w-3" />
                                          {ev.comments_count}
                                        </span>
                                      )}
                                    </span>
                                  )}
                                </div>

                                {ev.last_message_preview && (
                                  <div className="text-[11.5px] text-[var(--pc-text-muted)] pt-1 line-clamp-1">
                                    Last chat {fmtRelativeShort(ev.last_message_at)}: “{ev.last_message_preview}”
                                  </div>
                                )}
                              </div>
                            </div>

                            {isDraftOpen && (
                              <div className="ml-0 sm:ml-14 rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/50 p-3 space-y-2.5">
                                <textarea
                                  rows={4}
                                  value={catchupDraftText}
                                  onChange={(e) => setCatchupDraftText(e.target.value)}
                                  className="pc-input w-full text-xs leading-relaxed bg-[var(--pc-surface)]"
                                />
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[11px] text-[var(--pc-text-muted)]">
                                    Copy this message and paste it into LinkedIn Messaging (Pulse never auto-sends messages).
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => void copyText(`catchup:${ev.id}`, catchupDraftText)}
                                      className="pc-btn pc-btn--primary pc-btn--sm"
                                    >
                                      {copiedKey === `catchup:${ev.id}` ? (
                                        <Check className="h-3.5 w-3.5" />
                                      ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                      )}
                                      {copiedKey === `catchup:${ev.id}` ? "Copied!" : "Copy message"}
                                    </button>
                                    <a
                                      href={ev.target_url || profUrl || "https://www.linkedin.com/mynetwork/catch-up/all/"}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                                    >
                                      Open on LinkedIn <ExternalLink className="h-3.5 w-3.5" />
                                    </a>
                                  </div>
                                </div>
                              </div>
                            )}
                          </article>
                        );
                      })}

                      {catchupEvents.length === 0 && (
                        <div className="p-10 text-center space-y-3">
                          <div className="text-sm font-medium text-[var(--pc-text)]">No Catch Up milestones captured yet</div>
                          <p className="text-xs text-[var(--pc-text-muted)] max-w-md mx-auto m-0">
                            Open LinkedIn Catch Up to mirror birthdays, work anniversaries, job changes, and education updates—so you always have a warm reason to start a conversation.
                          </p>
                          <a
                            href="https://www.linkedin.com/mynetwork/catch-up/all/"
                            target="_blank"
                            rel="noreferrer"
                            onClick={() =>
                              triggerLinkedInSync("https://www.linkedin.com/mynetwork/catch-up/all/", "catchup")
                            }
                            className="pc-btn pc-btn--primary pc-btn--sm no-underline inline-flex"
                          >
                            Update Catch Up on LinkedIn <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

            {/* NOTIFICATIONS */}
            {tab === "notifications" &&
              (() => {
                const cleanNotifs = notifications.filter(
                  (n) => !/\(urn:li:activity:\d+\)\s*$/i.test(n.text || ""),
                );
                const baseNotifs = cleanNotifs.length > 0 ? cleanNotifs : notifications;
                const needle = notifSearch.trim().toLowerCase();
                const visibleNotifs = baseNotifs.filter((n) => {
                  const kind = (n.kind || "").toLowerCase();
                  const lowText = (n.text || "").toLowerCase();
                  if (needle) {
                    const hay = `${n.actor_name || ""} ${n.text || ""}`.toLowerCase();
                    if (!hay.includes(needle)) return false;
                  }
                  if (notifFilter === "jobs") return isJobNotif(n.kind, n.text, n.target_url);
                  if (notifFilter === "my_posts") {
                    return (
                      isAnalyticsNotif(n.kind, n.text) ||
                      kind === "reaction" ||
                      lowText.includes("your post") ||
                      lowText.includes("your comment") ||
                      lowText.includes("reacted to your") ||
                      lowText.includes("commented on your")
                    );
                  }
                  if (notifFilter === "mentions") {
                    return (
                      kind === "comment" ||
                      kind === "mention" ||
                      lowText.includes("mentioned") ||
                      lowText.includes("commented") ||
                      lowText.includes("replied")
                    );
                  }
                  return true;
                });

                const pills: Array<{ id: NotifFilter; label: string }> = [
                  { id: "all", label: "All" },
                  { id: "jobs", label: "Jobs" },
                  { id: "my_posts", label: "My posts" },
                  { id: "mentions", label: "Mentions" },
                ];

                return (
                  <div className="space-y-3 max-w-2xl mx-auto">
                    <PageExplainer id={helpIds.page("notifications")} topic="notifications" />

                    {/* LinkedIn-style rounded filter pill bar */}
                    <div className="pc-card px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        {pills.map((pill) => {
                          const active = notifFilter === pill.id;
                          return (
                            <button
                              key={pill.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setNotifFilter(pill.id)}
                              className={`rounded-full px-3.5 py-1 text-[13px] font-semibold border transition-colors cursor-pointer ${
                                active
                                  ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                                  : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
                              }`}
                            >
                              {pill.label}
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex items-center gap-2 ml-auto">
                        <div className="relative">
                          <Search className="h-3.5 w-3.5 text-[var(--pc-text-muted)] pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" />
                          <input
                            value={notifSearch}
                            onChange={(e) => setNotifSearch(e.target.value)}
                            placeholder="Filter…"
                            aria-label="Filter notifications"
                            className="pc-input h-8 min-h-0 pl-8 pr-7 py-1 text-xs w-36 sm:w-44 rounded-full"
                          />
                          {notifSearch && (
                            <button
                              type="button"
                              aria-label="Clear filter"
                              onClick={() => setNotifSearch("")}
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)]"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                        <a
                          href="https://www.linkedin.com/notifications/"
                          target="_blank"
                          rel="noreferrer"
                          title="Open LinkedIn Notifications"
                          className="pc-btn pc-btn--ghost pc-btn--icon shrink-0"
                        >
                          <ExternalLink className="h-4 w-4" />
                        </a>
                      </div>
                    </div>

                    {/* LinkedIn-style unified notifications feed */}
                    <div className="pc-card divide-y divide-[var(--pc-border)] overflow-hidden">
                      {visibleNotifs.map((n) => {
                        const { headline, quotes, engagement } = parseNotificationBlocks(n.text);
                        const isAnalytics = isAnalyticsNotif(n.kind, n.text);
                        const isJob = isJobNotif(n.kind, n.text, n.target_url);
                        const expanded = Boolean(expandedNotifs[n.id]);
                        const isLong = headline.length > 205;
                        const linkedInTarget = resolveLinkedInUrl(n.target_url);
                        const hasActorAvatar = !isAnalytics && Boolean(n.actor_avatar_data || n.actor_name);

                        return (
                          <article
                            key={n.id}
                            className="px-4 py-3.5 flex items-start gap-3.5 transition-colors hover:bg-[var(--pc-surface-subtle)]/55"
                          >
                            {/* Left 48px circular actor avatar or LinkedIn analytics bar-chart card */}
                            <div className="shrink-0 pt-0.5 relative">
                              {isAnalytics ? (
                                <LinkedInAnalyticsIcon />
                              ) : hasActorAvatar ? (
                                n.actor_profile_id ? (
                                  <a
                                    href={profileHref(n.actor_profile_id)}
                                    onClick={(e) => {
                                      if (isPlainLeftClick(e)) {
                                        e.preventDefault();
                                        void openProfile(n.actor_profile_id!);
                                      }
                                    }}
                                    title={n.actor_name ? `Inspect ${n.actor_name}` : "Inspect profile"}
                                    className="block rounded-full cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--pc-accent)]"
                                  >
                                    <ProfileAvatar
                                      name={n.actor_name}
                                      avatarData={n.actor_avatar_data}
                                      avatarUrl={n.actor_avatar_url}
                                      seed={n.actor_profile_id || n.actor_name || n.id}
                                      size="lg"
                                    />
                                  </a>
                                ) : (
                                  <ProfileAvatar
                                    name={n.actor_name}
                                    avatarData={n.actor_avatar_data}
                                    avatarUrl={n.actor_avatar_url}
                                    seed={n.actor_name || n.id}
                                    size="lg"
                                  />
                                )
                              ) : (
                                <div className="h-12 w-12 rounded-full border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] flex items-center justify-center text-[var(--pc-text-muted)]">
                                  {isJob ? (
                                    <Briefcase className="h-5 w-5 text-[var(--pc-accent)]" />
                                  ) : (n.kind || "").toLowerCase() === "company_visit" ? (
                                    <Building2 className="h-5 w-5 text-[var(--pc-warn)]" />
                                  ) : (
                                    <Bell className="h-5 w-5" />
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Center notification text (compact 3-line LinkedIn preview, expandable) */}
                            <div className="min-w-0 flex-1 space-y-2">
                              <div
                                onClick={() => {
                                  if (isLong) {
                                    setExpandedNotifs((prev) => ({ ...prev, [n.id]: !prev[n.id] }));
                                  }
                                }}
                                className={`text-[14px] leading-[1.45] break-words ${
                                  !expanded ? "line-clamp-3" : ""
                                } ${isLong ? "cursor-pointer" : ""}`}
                              >
                                {renderNotifHeadline(headline, n.actor_name)}
                              </div>

                              {isLong && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedNotifs((prev) => ({ ...prev, [n.id]: !prev[n.id] }))
                                  }
                                  className="text-xs font-medium text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] cursor-pointer"
                                >
                                  {expanded ? "Show less" : "Show more"}
                                </button>
                              )}

                              {quotes.length > 0 && (
                                <div className="space-y-1.5">
                                  {quotes.map((q, idx) => (
                                    <div
                                      key={idx}
                                      className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface)] px-3 py-2 text-[13px] leading-snug text-[var(--pc-text-muted)] line-clamp-2"
                                    >
                                      {q}
                                    </div>
                                  ))}
                                </div>
                              )}

                              {engagement && (
                                <div className="text-xs text-[var(--pc-text-muted)]">{engagement}</div>
                              )}

                              {(n.target_tracked_id || n.target_post_id || n.actor_profile_id) && (
                                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                  {n.target_tracked_id ? (
                                    <a
                                      href={trackedHref(n.target_tracked_id)}
                                      onClick={(e) => {
                                        if (isPlainLeftClick(e)) {
                                          e.preventDefault();
                                          openTrackedPage(n.target_tracked_id!);
                                        }
                                      }}
                                      className="text-xs font-medium text-[var(--pc-accent)] hover:underline"
                                    >
                                      Open Audience in Pulse
                                    </a>
                                  ) : n.target_post_id ? (
                                    <a
                                      href={postHref(n.target_post_id)}
                                      onClick={(e) => {
                                        if (isPlainLeftClick(e)) {
                                          e.preventDefault();
                                          void openPost(n.target_post_id!);
                                        }
                                      }}
                                      className="text-xs font-medium text-[var(--pc-accent)] hover:underline"
                                    >
                                      Open Post in Pulse
                                    </a>
                                  ) : null}
                                  {n.actor_profile_id && (
                                    <a
                                      href={profileHref(n.actor_profile_id)}
                                      onClick={(e) => {
                                        if (isPlainLeftClick(e)) {
                                          e.preventDefault();
                                          void openProfile(n.actor_profile_id!);
                                        }
                                      }}
                                      className="text-xs font-medium text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] hover:underline"
                                    >
                                      Profile
                                    </a>
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Right compact timestamp + subtle LinkedIn link */}
                            <div className="shrink-0 flex flex-col items-end gap-1.5 pl-1 pt-0.5">
                              <span
                                className="text-xs text-[var(--pc-text-muted)] whitespace-nowrap tabular-nums"
                                title={fmtDate(n.occurred_at || n.last_seen_at)}
                              >
                                {fmtRelativeShort(n.occurred_at || n.last_seen_at) || "—"}
                              </span>
                              {linkedInTarget && (
                                <a
                                  href={linkedInTarget}
                                  target="_blank"
                                  rel="noreferrer"
                                  title="Open on LinkedIn"
                                  aria-label="Open on LinkedIn"
                                  className="p-1 rounded-full text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] hover:bg-[var(--pc-surface-subtle)] transition-colors"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </a>
                              )}
                            </div>
                          </article>
                        );
                      })}
                      {visibleNotifs.length === 0 && (
                        <div className="text-sm text-[var(--pc-text-muted)] py-10 text-center">
                          No notifications match this filter yet.
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

            {/* CSV IMPORT */}
            {tab === "import" && (
              <div className="space-y-4">
                <PageExplainer id={helpIds.page("import")} topic="import" />
                <div className="pc-card p-6 space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-[var(--pc-text)] flex items-center gap-1.5 m-0">
                      LinkedIn GDPR CSV Backfill
                      <Help topic="import" />
                    </h2>
                  <p className="text-sm text-[var(--pc-text-muted)] mt-1 m-0">
                    Upload <code className="text-[var(--pc-accent)]">Connections.csv</code> or{" "}
                    <code className="text-[var(--pc-accent)]">messages.csv</code> from your official LinkedIn Data
                    Archive to backfill history idempotently. Your Chrome extension will keep it updated passively
                    going forward.
                  </p>
                </div>
                <label className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-[var(--pc-border-strong)] hover:border-[var(--pc-accent)] bg-[var(--pc-surface-subtle)]/50 p-10 cursor-pointer transition-colors">
                  <Upload className="h-8 w-8 text-[var(--pc-accent)] mb-2" />
                  <span className="text-sm font-medium text-[var(--pc-text)]">
                    {csvBusy ? "Importing…" : "Choose Connections.csv or messages.csv"}
                  </span>
                  <span className="text-xs text-[var(--pc-text-muted)] mt-1">
                    Safe to re-upload anytime — duplicates are merged
                  </span>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    disabled={csvBusy}
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleCSVUpload(f);
                      e.target.value = "";
                    }}
                  />
                </label>
                {csvStatus && (
                  <div className="rounded-xl bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] px-4 py-3 text-sm font-medium">
                    {csvStatus}
                  </div>
                )}
              </div>
              </div>
            )}

            {/* CHROME & MCP */}
            {tab === "connect" && (
              <div className="space-y-6">
                <PageExplainer id={helpIds.page("connect")} topic="connect" />
                {/* MCP Card */}
                <div className="pc-card p-5 space-y-3">
                  <h2 className="text-base font-semibold text-[var(--pc-text)] flex items-center gap-1.5 m-0">
                    Remote MCP (OAuth 2.1)
                    <Help topic="mcp" />
                  </h2>
                  <p className="text-xs text-[var(--pc-text-muted)] m-0">
                    Connect Antigravity, Claude, or Codex to query your LinkedIn archive via{" "}
                    <code className="text-[var(--pc-accent)]">pulse_search</code>,{" "}
                    <code className="text-[var(--pc-accent)]">pulse_query</code>,{" "}
                    <code className="text-[var(--pc-accent)]">pulse_read</code>,{" "}
                    <code className="text-[var(--pc-accent)]">pulse_schema</code>, and{" "}
                    <code className="text-[var(--pc-accent)]">pulse_write</code>.
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] px-3 py-2 text-xs text-[var(--pc-accent)] font-mono truncate">
                      {mcpUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyText("mcp", mcpUrl)}
                      className="pc-btn pc-btn--secondary pc-btn--sm"
                    >
                      {copiedKey === "mcp" ? (
                        <Check className="h-3.5 w-3.5 text-[var(--pc-accent)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedKey === "mcp" ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>

                {/* Chrome Extension Ingest Tokens */}
                <div className="pc-card p-5 space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-[var(--pc-text)] flex items-center gap-2 m-0">
                      <Key className="h-4 w-4 text-[var(--pc-accent)]" />
                      Chrome Extension Write-Only Ingest Tokens
                      <Help topic="ingest_tokens" />
                    </h2>
                    <p className="text-xs text-[var(--pc-text-muted)] mt-1 m-0">
                      Ingest tokens can <strong>only push</strong> observations to{" "}
                      <code>{origin}/api/ingest/batch</code>. They cannot read your archive or call MCP.
                    </p>
                  </div>

                  <form onSubmit={createToken} className="flex gap-2">
                    <input
                      value={newTokenLabel}
                      onChange={(e) => setNewTokenLabel(e.target.value)}
                      placeholder="Device label (e.g. MacBook Chrome)"
                      className="pc-input flex-1"
                    />
                    <button type="submit" className="pc-btn pc-btn--primary">
                      <Plus className="h-4 w-4" />
                      Generate Token
                    </button>
                  </form>

                  {createdToken && (
                    <div className="rounded-xl bg-[var(--pc-accent-soft)] border border-[var(--pc-accent)]/25 p-4 space-y-2">
                      <div className="text-xs font-semibold text-[var(--pc-accent)]">
                        Copy this token now — it will never be shown again:
                      </div>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 rounded-lg bg-[var(--pc-surface)] border border-[var(--pc-border)] px-3 py-2 text-xs font-mono text-[var(--pc-text)] break-all">
                          {createdToken}
                        </code>
                        <button
                          type="button"
                          onClick={() => void copyText("tok", createdToken)}
                          className="pc-btn pc-btn--primary pc-btn--sm"
                        >
                          {copiedKey === "tok" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                          {copiedKey === "tok" ? "Copied" : "Copy"}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="divide-y divide-[var(--pc-border)] rounded-xl border border-[var(--pc-border)] overflow-hidden">
                    {tokens.map((t) => (
                      <div key={t.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                        <div>
                          <div className="font-medium text-[var(--pc-text)]">
                            {t.label}{" "}
                            <span className="font-mono text-[var(--pc-text-muted)] ml-1">
                              {t.token_prefix}…
                            </span>
                          </div>
                          <div className="text-[var(--pc-text-muted)] mt-0.5">
                            Created {fmtDate(t.created)} · Last used {fmtDate(t.last_used_at)}
                          </div>
                        </div>
                        {t.revoked_at ? (
                          <span className="pc-chip pc-chip--danger">Revoked</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void revokeToken(t.id)}
                            className="pc-btn pc-btn--danger-soft pc-btn--sm"
                          >
                            <Trash2 className="h-3 w-3" />
                            Revoke
                          </button>
                        )}
                      </div>
                    ))}
                    {tokens.length === 0 && (
                      <div className="p-4 text-xs text-[var(--pc-text-muted)] text-center">
                        No ingest tokens created yet.
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 p-4 text-xs text-[var(--pc-text-muted)] space-y-1.5">
                    <div className="font-semibold text-[var(--pc-text)]">
                      Chrome Extension Setup (Unpacked / Developer Mode)
                    </div>
                    <ol className="list-decimal list-inside space-y-1 m-0 pl-0">
                      <li>
                        Open <code>chrome://extensions</code> and enable <strong>Developer mode</strong>.
                      </li>
                      <li>
                        Click <strong>Load unpacked</strong> and select the built <code>extension/dist</code> folder
                        from <code>pocketcontext-pulse</code>.
                      </li>
                      <li>
                        Click the Pulse icon in Chrome, paste Server URL{" "}
                        <code className="text-[var(--pc-accent)]">{origin}</code> and your Ingest Token, then browse
                        LinkedIn normally.
                      </li>
                    </ol>
                  </div>
                </div>
              </div>
            )}

            {/* GUIDE (Stock PocketContext Help Reference) */}
            {tab === "guide" && (() => {
              const focusTopic = guideTopicFromHash(hash);
              const groups: Array<{ id: "workspace" | "content" | "setup"; title: string; subtitle: string }> = [
                {
                  id: "workspace",
                  title: "Workspace & Network",
                  subtitle: "How Pulse organizes profiles, connections, messages, notifications, and full-text search.",
                },
                {
                  id: "content",
                  title: "Posts, Creator Analytics & Autopilot",
                  subtitle: "Track your own post performance, collect commenter audiences, and enrich profiles automatically.",
                },
                {
                  id: "setup",
                  title: "Setup, Backfill & AI Integrations",
                  subtitle: "Connect the Chrome extension, import LinkedIn CSV archives, and query Pulse over Remote MCP.",
                },
              ];
              return (
                <div className="space-y-6">
                  <div className="pc-card p-5 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-base font-semibold text-[var(--pc-text)]">
                        <BookOpen className="h-4 w-4 text-[var(--pc-accent)]" />
                        PocketContext Pulse Guide
                      </div>
                      <p className="text-xs text-[var(--pc-text-muted)] m-0 leading-relaxed">
                        Plain-language guide to every section, badge, and workflow. Click any <strong>?</strong> button anywhere in the app to jump straight to its topic here.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        showAllHelp();
                      }}
                      className="pc-btn pc-btn--secondary pc-btn--sm"
                    >
                      Show all help tips again
                    </button>
                  </div>

                  {groups.map((grp) => {
                    const entries = (Object.entries(helpContent) as Array<[HelpTopic, (typeof helpContent)[HelpTopic]]>)
                      .filter(([, entry]) => entry.section === grp.id);
                    return (
                      <section key={grp.id} className="space-y-3">
                        <div>
                          <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">{grp.title}</h2>
                          <p className="text-xs text-[var(--pc-text-muted)] mt-0.5 m-0">{grp.subtitle}</p>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {entries.map(([key, entry]) => {
                            const highlighted = focusTopic === key;
                            return (
                              <article
                                key={key}
                                id={`guide-${key}`}
                                className={`pc-card p-4 space-y-1.5 transition-colors ${
                                  highlighted ? "border-[var(--pc-accent)] ring-2 ring-[var(--pc-accent)]/20" : ""
                                }`}
                              >
                                <div className="text-sm font-semibold text-[var(--pc-text)]">{entry.name}</div>
                                <p className="text-xs text-[var(--pc-text)] leading-relaxed m-0">{entry.what}</p>
                                <p className="text-xs text-[var(--pc-text-muted)] leading-relaxed m-0">{entry.action}</p>
                              </article>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </main>
      </div>

      {/* Profile Detail Modal */}
      {selectedProfile && (
        <div className="pc-dialog-backdrop" onClick={() => closeProfileModal()}>
          <div className="pc-dialog-content space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3.5 min-w-0 flex-1">
                  <ProfileAvatar
                    name={selectedProfile.profile.full_name || selectedProfile.profile.public_id}
                    avatarData={selectedProfile.profile.avatar_data}
                    seed={selectedProfile.profile.id}
                    size="lg"
                  />
                  <div className="min-w-0 flex-1">
                    <h2 className="text-lg font-semibold text-[var(--pc-text)] m-0">
                      {selectedProfile.profile.full_name || selectedProfile.profile.public_id}
                    </h2>
                    {selectedProfile.profile.headline && (
                      <p className="text-sm text-[var(--pc-text-muted)] mt-1 m-0 leading-snug">
                        {selectedProfile.profile.headline}
                      </p>
                    )}
                    <div className="text-xs text-[var(--pc-text-muted)] mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
                      {selectedProfile.profile.current_company && (
                        <span>{selectedProfile.profile.current_company}</span>
                      )}
                      {selectedProfile.profile.location && <span>{selectedProfile.profile.location}</span>}
                      {selectedProfile.profile.email && <span>{selectedProfile.profile.email}</span>}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => closeProfileModal()}
                  className="pc-btn pc-btn--ghost pc-btn--icon shrink-0"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {selectedProfile.latest_conversation_id && (
                  <a
                    href={conversationHref(selectedProfile.latest_conversation_id)}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        void openConversation(selectedProfile.latest_conversation_id!);
                      }
                    }}
                    className="pc-btn pc-btn--primary pc-btn--sm"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    Messages
                  </a>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      `prof:${selectedProfile.profile.id}`,
                      pulseAbsoluteUrl(profileHref(selectedProfile.profile.id)),
                    )
                  }
                  title="Copy direct Pulse link to this profile"
                  className="pc-btn pc-btn--secondary pc-btn--sm"
                >
                  {copiedKey === `prof:${selectedProfile.profile.id}` ? (
                    <Check className="h-3.5 w-3.5 text-[var(--pc-accent)]" />
                  ) : (
                    <Link2 className="h-3.5 w-3.5" />
                  )}
                  {copiedKey === `prof:${selectedProfile.profile.id}` ? "Copied" : "Link"}
                </button>
                {(() => {
                  const profUrl = safeProfileLinkedInUrl(
                    selectedProfile.profile.profile_url,
                    selectedProfile.profile.full_name,
                  );
                  const expUrl = profileExperienceLinkedInUrl(
                    selectedProfile.profile.profile_url,
                    selectedProfile.profile.public_id,
                  );
                  return (
                    <>
                      {profUrl && (
                        <a
                          href={profUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() => triggerLinkedInSync(profUrl, "profile")}
                          title="Open profile on LinkedIn and automatically sync profile details & avatar"
                          className="pc-btn pc-btn--secondary pc-btn--sm"
                        >
                          Update Profile <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                      {expUrl && (
                        <a
                          href={expUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() => triggerLinkedInSync(expUrl, "experience")}
                          title="Open /details/experience/ on LinkedIn and automatically pull full work history & company logos"
                          className="pc-btn pc-btn--secondary pc-btn--sm"
                        >
                          Update Experience <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>

            {selectedProfile.profile.about && (
              <div className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 p-3.5 text-xs text-[var(--pc-text)] whitespace-pre-wrap leading-relaxed">
                {selectedProfile.profile.about}
              </div>
            )}

            {selectedProfile.experiences && selectedProfile.experiences.length > 0 ? (
              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--pc-text-muted)]">
                    Experience ({selectedProfile.experiences.length})
                  </span>
                  {(() => {
                    const expUrl = profileExperienceLinkedInUrl(
                      selectedProfile.profile.profile_url,
                      selectedProfile.profile.public_id,
                    );
                    if (!expUrl) return null;
                    return (
                      <a
                        href={expUrl}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() => triggerLinkedInSync(expUrl, "experience")}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--pc-accent)] hover:underline"
                        title="Open /details/experience/ on LinkedIn to pull all roles & company logos"
                      >
                        Pull all on LinkedIn <ExternalLink className="h-3 w-3" />
                      </a>
                    );
                  })()}
                </div>
                <div className="divide-y divide-[var(--pc-border)] rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/40 overflow-hidden">
                  {selectedProfile.experiences.map((exp) => (
                    <div key={exp.id} className="p-3 flex items-start gap-3">
                      {exp.organization_id ? (
                        <a
                          href={companyHref(exp.organization_id)}
                          onClick={(e) => {
                            if (isPlainLeftClick(e)) {
                              e.preventDefault();
                              openCompanyPage(exp.organization_id!);
                            }
                          }}
                          className="shrink-0"
                        >
                          <CompanyLogo
                            name={exp.company_name || exp.title}
                            logoData={exp.company_logo_data}
                            seed={exp.organization_id || exp.company_name || exp.id}
                            size="sm"
                          />
                        </a>
                      ) : (
                        <CompanyLogo
                          name={exp.company_name || exp.title}
                          logoData={exp.company_logo_data}
                          seed={exp.company_name || exp.id}
                          size="sm"
                        />
                      )}
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-[var(--pc-text)]">
                            {exp.title || exp.company_name}
                          </span>
                          {exp.is_current && (
                            <span className="pc-chip pc-chip--accent text-[9px]">Current</span>
                          )}
                        </div>
                        {exp.company_name && (
                          <div className="text-xs text-[var(--pc-text)]/90">
                            {exp.organization_id ? (
                              <a
                                href={companyHref(exp.organization_id)}
                                onClick={(e) => {
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    openCompanyPage(exp.organization_id!);
                                  }
                                }}
                                className="font-medium text-[var(--pc-accent)] hover:underline"
                              >
                                {exp.company_name}
                              </a>
                            ) : (
                              <span>{exp.company_name}</span>
                            )}
                            {exp.employment_type ? (
                              <span className="text-[var(--pc-text-muted)]"> · {exp.employment_type}</span>
                            ) : null}
                          </div>
                        )}
                        {(exp.date_range || exp.location) && (
                          <div className="text-[11px] text-[var(--pc-text-muted)] flex flex-wrap items-center gap-2">
                            {exp.date_range && (
                              <span>
                                {exp.date_range}
                                {exp.duration ? ` · ${exp.duration}` : ""}
                              </span>
                            )}
                            {exp.location && <span>{exp.location}</span>}
                          </div>
                        )}
                        {exp.description && (
                          <p className="text-xs text-[var(--pc-text)]/90 whitespace-pre-wrap leading-relaxed m-0 pt-1">
                            {exp.description}
                          </p>
                        )}
                        {exp.skills && exp.skills.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {exp.skills.map((sk) => (
                              <span key={sk} className="pc-chip pc-chip--neutral text-[10px]">
                                {sk}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[var(--pc-border-strong)] bg-[var(--pc-surface-subtle)]/35 px-3.5 py-2.5 text-xs text-[var(--pc-text-muted)] flex items-center justify-between gap-2">
                <span>
                  No Experience entries captured yet — click to pull full career history &amp; company logos from LinkedIn.
                </span>
                {(() => {
                  const expUrl = profileExperienceLinkedInUrl(
                    selectedProfile.profile.profile_url,
                    selectedProfile.profile.public_id,
                  );
                  if (!expUrl) return null;
                  return (
                    <a
                      href={expUrl}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => triggerLinkedInSync(expUrl, "experience")}
                      className="shrink-0 inline-flex items-center gap-1 font-medium text-[var(--pc-accent)] hover:underline"
                    >
                      Update Experience <ExternalLink className="h-3 w-3" />
                    </a>
                  );
                })()}
              </div>
            )}

            <div className="space-y-2">
              <label className="block text-xs font-medium text-[var(--pc-text-muted)]">
                Personal Notes (searchable via MCP)
              </label>
              <textarea
                rows={3}
                value={profileNoteDraft}
                onChange={(e) => setProfileNoteDraft(e.target.value)}
                placeholder="Add private context about this person…"
                className="pc-textarea"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => closeProfileModal()}
                  className="pc-btn pc-btn--secondary pc-btn--sm"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => void saveProfileNote()}
                  className="pc-btn pc-btn--primary pc-btn--sm"
                >
                  Save Note
                </button>
              </div>
            </div>

            {selectedProfile.conversations && selectedProfile.conversations.length > 0 && (
              <div className="space-y-2 pt-3 border-t border-[var(--pc-border)]">
                <div className="text-xs font-semibold text-[var(--pc-text-muted)]">
                  Conversations ({selectedProfile.conversations.length})
                </div>
                {selectedProfile.conversations.map((cv) => (
                  <a
                    key={cv.id}
                    href={conversationHref(cv.id)}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        void openConversation(cv.id);
                      }
                    }}
                    className="block rounded-xl border border-[var(--pc-border)] hover:border-[var(--pc-accent)] bg-[var(--pc-surface-subtle)]/60 p-3 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[var(--pc-text)] truncate">
                        {cv.display_title || cv.title || cv.participant_names || "Conversation"}
                      </span>
                      <span className="text-[var(--pc-text-muted)] shrink-0">
                        {cv.message_count > 0 ? `${cv.message_count} msg · ` : ""}
                        {fmtRelativeShort(cv.last_message_at) || fmtDate(cv.last_message_at)}
                      </span>
                    </div>
                    {cv.last_message_preview && (
                      <div className="text-xs text-[var(--pc-text-muted)] truncate mt-1">
                        {formatConversationPreviewPrefix(cv)}
                      </div>
                    )}
                  </a>
                ))}
              </div>
            )}

            {(() => {
              const substantivePosts = selectedProfile.posts.filter((p) => {
                const t = (p.text || "").trim();
                return t.length >= 16 && !/^[•·\s]*(?:following|follow|connect|pending|promoted|sponsored)$/i.test(t);
              });
              if (substantivePosts.length === 0) return null;
              return (
                <div className="space-y-2 pt-3 border-t border-[var(--pc-border)]">
                  <div className="text-xs font-semibold text-[var(--pc-text-muted)]">
                    Captured Posts ({substantivePosts.length})
                  </div>
                  {substantivePosts.slice(0, 5).map((p) => (
                    <a
                      key={p.id}
                      href={postHref(p.id)}
                      onClick={(e) => {
                        if (isPlainLeftClick(e)) {
                          e.preventDefault();
                          void openPost(p.id);
                        }
                      }}
                      className="block rounded-xl border border-[var(--pc-border)] hover:border-[var(--pc-accent)] bg-[var(--pc-surface-subtle)]/60 p-3 text-xs text-[var(--pc-text)] line-clamp-3 transition-colors"
                    >
                      {p.text}
                    </a>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Post Detail Modal (LinkedIn-style Post + Threaded Comments) */}
      {selectedPost && (
        <div className="pc-dialog-backdrop" onClick={() => closePostModal()}>
          <div className="pc-dialog-content space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                {selectedPost.post.author_profile_id ? (
                  <a
                    href={profileHref(selectedPost.post.author_profile_id)}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        void openProfile(selectedPost.post.author_profile_id);
                      }
                    }}
                    className="shrink-0 rounded-full"
                  >
                    <ProfileAvatar
                      name={selectedPost.post.author_name || "LinkedIn author"}
                      avatarData={selectedPost.post.author_avatar_data}
                      seed={selectedPost.post.author_profile_id || selectedPost.post.author_name || selectedPost.post.id}
                      size="md"
                    />
                  </a>
                ) : (
                  <ProfileAvatar
                    name={selectedPost.post.author_name || "LinkedIn author"}
                    avatarData={selectedPost.post.author_avatar_data}
                    seed={selectedPost.post.author_profile_id || selectedPost.post.author_name || selectedPost.post.id}
                    size="md"
                  />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {selectedPost.post.author_profile_id ? (
                      <a
                        href={profileHref(selectedPost.post.author_profile_id)}
                        onClick={(e) => {
                          if (isPlainLeftClick(e)) {
                            e.preventDefault();
                            void openProfile(selectedPost.post.author_profile_id);
                          }
                        }}
                        className="font-semibold text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline"
                      >
                        {selectedPost.post.author_name || "LinkedIn Post"}
                      </a>
                    ) : (
                      <span className="font-semibold text-[var(--pc-text)]">
                        {selectedPost.post.author_name || "LinkedIn Post"}
                      </span>
                    )}
                    {selectedPost.post.is_mine && (
                      <span className="text-xs text-[var(--pc-text-muted)]">· You</span>
                    )}
                    {selectedPost.post.is_sponsored && (
                      <span className="pc-chip pc-chip--neutral text-[10px]">Sponsored</span>
                    )}
                  </div>
                  {selectedPost.post.author_headline && (
                    <div className="text-xs text-[var(--pc-text-muted)] line-clamp-1">
                      {selectedPost.post.author_headline}
                    </div>
                  )}
                  <div className="flex items-center gap-1 text-[11px] text-[var(--pc-text-muted)] mt-0.5">
                    <span>{fmtDate(selectedPost.post.published_at || selectedPost.post.last_seen_at)}</span>
                    <span aria-hidden="true">·</span>
                    <Globe className="h-3 w-3" />
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      `post:${selectedPost.post.id}`,
                      pulseAbsoluteUrl(postHref(selectedPost.post.id)),
                    )
                  }
                  title="Copy direct Pulse link to this post"
                  className="pc-btn pc-btn--secondary pc-btn--sm"
                >
                  {copiedKey === `post:${selectedPost.post.id}` ? (
                    <Check className="h-3.5 w-3.5 text-[var(--pc-accent)]" />
                  ) : (
                    <Link2 className="h-3.5 w-3.5" />
                  )}
                  {copiedKey === `post:${selectedPost.post.id}` ? "Copied" : "Link"}
                </button>
                {selectedPost.post.url && (
                  <a
                    href={selectedPost.post.url}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => triggerLinkedInSync(selectedPost.post.url, "post")}
                    title="Open post on LinkedIn and automatically collect all comments & replies"
                    className="pc-btn pc-btn--secondary pc-btn--sm"
                  >
                    Update Post <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => closePostModal()}
                  className="pc-btn pc-btn--ghost pc-btn--icon"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <FormattedPostText text={selectedPost.post.text} />

            <div className="flex flex-wrap items-center gap-4 pt-2.5 border-t border-[var(--pc-border)] text-xs text-[var(--pc-text-muted)]">
              {(selectedPost.post.impressions_count || 0) > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <Eye className="h-3.5 w-3.5 text-[var(--pc-accent)]" />
                  <strong className="text-[var(--pc-text)]">
                    {(selectedPost.post.impressions_count || 0).toLocaleString()}
                  </strong>{" "}
                  impressions
                </span>
              )}
              <span className="inline-flex items-center gap-1.5">
                <ThumbsUp className="h-3.5 w-3.5" />
                <strong className="text-[var(--pc-text)]">{selectedPost.post.reactions_count}</strong> reactions
              </span>
              <span className="inline-flex items-center gap-1.5">
                <MessageSquare className="h-3.5 w-3.5" />
                <strong className="text-[var(--pc-text)]">{selectedPost.comments.length}</strong> comments
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Repeat2 className="h-3.5 w-3.5" />
                <strong className="text-[var(--pc-text)]">{selectedPost.post.reposts_count}</strong> reposts
              </span>
            </div>

            <div className="space-y-4 pt-3 border-t border-[var(--pc-border)]">
              <div className="text-xs font-semibold text-[var(--pc-text-muted)]">
                Comments ({selectedPost.comments.length})
              </div>
              {(() => {
                const modalThreads: ThreadedComment[] =
                  selectedPost.threads && selectedPost.threads.length > 0
                    ? selectedPost.threads
                    : selectedPost.comments.map((c) => ({ ...c, replies: [] }));
                const renderModalComment = (c: ThreadedComment, mentionTarget?: string) => (
                  <div className="flex-1 min-w-0 rounded-xl rounded-tl-sm border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/70 px-3 py-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {c.author_profile_id ? (
                            <a
                              href={profileHref(c.author_profile_id)}
                              onClick={(e) => {
                                if (isPlainLeftClick(e)) {
                                  e.preventDefault();
                                  void openProfile(c.author_profile_id!);
                                }
                              }}
                              className="text-xs font-semibold text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline truncate"
                            >
                              {c.author_name || "Unknown commenter"}
                            </a>
                          ) : (
                            <span className="text-xs font-semibold text-[var(--pc-text)] truncate">
                              {c.author_name || "Unknown commenter"}
                            </span>
                          )}
                          {c.is_post_author && (
                            <span className="rounded px-1.5 py-0.5 text-[9px] font-semibold bg-[var(--pc-text)]/80 text-[var(--pc-surface)] leading-none">
                              Author
                            </span>
                          )}
                        </div>
                        {c.author_headline && (
                          <div className="text-[11px] text-[var(--pc-text-muted)] truncate">
                            {c.author_headline}
                          </div>
                        )}
                      </div>
                      <span className="text-[11px] text-[var(--pc-text-muted)] shrink-0">
                        {fmtRelativeShort(c.published_at) || fmtDate(c.published_at)}
                      </span>
                    </div>
                    <FormattedPostText text={c.text} leadingMention={mentionTarget} />
                    {c.reactions_count ? (
                      <div className="inline-flex items-center gap-1 text-[11px] text-[var(--pc-text-muted)]">
                        <ThumbsUp className="h-3 w-3" />
                        {c.reactions_count}
                      </div>
                    ) : null}
                  </div>
                );
                return modalThreads.map((root) => {
                  const replies = root.replies || [];
                  return (
                    <div key={root.id} className="flex items-stretch gap-2.5">
                      <div className="flex flex-col items-center shrink-0">
                        {root.author_profile_id ? (
                          <a
                            href={profileHref(root.author_profile_id)}
                            onClick={(e) => {
                              if (isPlainLeftClick(e)) {
                                e.preventDefault();
                                void openProfile(root.author_profile_id!);
                              }
                            }}
                            className="block rounded-full"
                          >
                            <ProfileAvatar
                              name={root.author_name || "Commenter"}
                              avatarData={root.author_avatar_data}
                              seed={root.author_profile_id || root.author_name || root.id}
                              size="sm"
                            />
                          </a>
                        ) : (
                          <ProfileAvatar
                            name={root.author_name || "Commenter"}
                            avatarData={root.author_avatar_data}
                            seed={root.author_name || root.id}
                            size="sm"
                          />
                        )}
                        {replies.length > 0 && (
                          <div className="w-[2px] flex-1 bg-[var(--pc-border-strong)]/70 rounded-full mt-1.5 mb-3" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-2.5">
                        {renderModalComment(root)}
                        {replies.length > 0 && (
                          <div className="space-y-2.5">
                            {replies.map((reply) => {
                              const mentionTarget =
                                reply.author_profile_id === root.author_profile_id
                                  ? selectedPost.post.author_name
                                  : root.author_name;
                              return (
                                <div key={reply.id} className="relative flex items-start gap-2.5 pl-1">
                                  <span
                                    aria-hidden="true"
                                    className="absolute -left-[27px] top-4 w-5 h-[2px] bg-[var(--pc-border-strong)]/70 rounded-full"
                                  />
                                  {reply.author_profile_id ? (
                                    <a
                                      href={profileHref(reply.author_profile_id)}
                                      onClick={(e) => {
                                        if (isPlainLeftClick(e)) {
                                          e.preventDefault();
                                          void openProfile(reply.author_profile_id!);
                                        }
                                      }}
                                      className="shrink-0 rounded-full"
                                    >
                                      <ProfileAvatar
                                        name={reply.author_name || "Commenter"}
                                        avatarData={reply.author_avatar_data}
                                        seed={reply.author_profile_id || reply.author_name || reply.id}
                                        size="sm"
                                      />
                                    </a>
                                  ) : (
                                    <ProfileAvatar
                                      name={reply.author_name || "Commenter"}
                                      avatarData={reply.author_avatar_data}
                                      seed={reply.author_name || reply.id}
                                      size="sm"
                                    />
                                  )}
                                  {renderModalComment(reply, mentionTarget)}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                });
              })()}
              {selectedPost.comments.length === 0 && (
                <div className="text-xs text-[var(--pc-text-muted)]">
                  No comments captured for this post yet.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* PRIVATE CHAT NOTE MODAL (Wire & Echo style) */}
      {editingConvNote && selectedConv && (
        <div
          className="pc-dialog-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingConvNote(false);
          }}
        >
          <div className="pc-dialog-content space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold m-0">
                Private note —{" "}
                {selectedConv.conversation.display_title ||
                  selectedConv.conversation.title ||
                  selectedConv.conversation.participant_names}
              </h3>
              <button
                type="button"
                onClick={() => setEditingConvNote(false)}
                className="pc-btn pc-btn--ghost pc-btn--icon"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-[var(--pc-text-muted)] m-0">
              Private context saved only in your Pulse database (searchable via UI and MCP).
            </p>
            <form onSubmit={(e) => void saveConversationNote(e)} className="space-y-3">
              <textarea
                rows={4}
                value={convNoteDraft}
                onChange={(e) => setConvNoteDraft(e.target.value)}
                placeholder="Add private context, follow-up reminders, or deal notes for this conversation…"
                className="pc-textarea text-sm"
                autoFocus
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingConvNote(false)}
                  className="pc-btn pc-btn--secondary pc-btn--sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingConvNote}
                  className="pc-btn pc-btn--primary pc-btn--sm"
                >
                  {savingConvNote ? "Saving…" : "Save note"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
