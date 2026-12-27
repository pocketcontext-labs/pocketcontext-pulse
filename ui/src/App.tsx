import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  BarChart3,
  Bell,
  Building2,
  Check,
  Chrome,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Key,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  Sun,
  ThumbsUp,
  Trash2,
  Upload,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import {
  api,
  errorMessage,
  type CommentRecord,
  type ConnectionRow,
  type ConversationRecord,
  type IngestRunRecord,
  type IngestTokenMeta,
  type MessageRecord,
  type NotificationRecord,
  type PostRecord,
  type ProfileRecord,
  type SearchResultItem,
} from "./api";
import Brand from "./Brand";
import SignIn from "./SignIn";
import { isSigninHash, oauthTargetFromHash } from "./oauthReturn";
import { useColorScheme } from "./theme";

type Tab =
  | "overview"
  | "profiles"
  | "connections"
  | "posts"
  | "messages"
  | "notifications"
  | "import"
  | "connect";

function tabFromHash(hash: string): Tab {
  const clean = hash.replace(/^#\/?/, "").split("?")[0];
  switch (clean) {
    case "profiles":
    case "connections":
    case "posts":
    case "messages":
    case "notifications":
    case "import":
    case "connect":
      return clean;
    default:
      return "overview";
  }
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
  const headline = parts[0].replace(/^>\s*/, "");
  const quotes: string[] = [];
  let engagement = "";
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
  const cleanActor = (actorName || "").trim();
  if (cleanActor && headline.toLowerCase().startsWith(cleanActor.toLowerCase())) {
    const rest = headline.slice(cleanActor.length);
    return (
      <>
        <strong className="font-semibold text-[var(--pc-text)]">
          {headline.slice(0, cleanActor.length)}
        </strong>
        <span className="text-[var(--pc-text)]">{rest}</span>
      </>
    );
  }
  return <span className="text-[var(--pc-text)]">{headline}</span>;
}

function initialsFrom(name?: string): string {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

type NotifFilter = "all" | "unread" | "comments" | "reactions" | "posts";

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
  const [connections, setConnections] = useState<ConnectionRow[]>([]);
  const [posts, setPosts] = useState<PostRecord[]>([]);
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [notifFilter, setNotifFilter] = useState<NotifFilter>("all");
  const [tokens, setTokens] = useState<IngestTokenMeta[]>([]);

  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  // Global FTS5 search state
  const [searchIndex, setSearchIndex] = useState("profiles");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResultItem[] | null>(null);

  // Detail drawers
  const [selectedProfile, setSelectedProfile] = useState<{
    profile: ProfileRecord;
    posts: PostRecord[];
    messages: MessageRecord[];
  } | null>(null);
  const [profileNoteDraft, setProfileNoteDraft] = useState("");
  const [selectedPost, setSelectedPost] = useState<{
    post: PostRecord;
    comments: CommentRecord[];
  } | null>(null);
  const [selectedConv, setSelectedConv] = useState<{
    conversation: ConversationRecord;
    messages: MessageRecord[];
  } | null>(null);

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

  const navigate = (next: Tab) => {
    window.location.hash = `#/${next === "overview" ? "" : next}`;
    setTab(next);
    setMobileMenu(false);
    setQuery("");
    setErr("");
  };

  const loadTab = useCallback(async (activeTab: Tab, q = "") => {
    if (!api.isSignedIn()) return;
    setLoading(true);
    setErr("");
    try {
      if (activeTab === "overview") {
        const data = await api.read<{ counts: Record<string, number>; recent_runs: IngestRunRecord[] }>(
          "stats.overview",
        );
        setCounts(data.counts || {});
        setRecentRuns(data.recent_runs || []);
      } else if (activeTab === "profiles") {
        const data = await api.read<{ items: ProfileRecord[] }>("profile.list", { query: q, limit: 100 });
        setProfiles(data.items || []);
      } else if (activeTab === "connections") {
        const data = await api.read<{ items: ConnectionRow[] }>("connection.list", { query: q, limit: 100 });
        setConnections(data.items || []);
      } else if (activeTab === "posts") {
        const data = await api.read<{ items: PostRecord[] }>("post.list", { query: q, limit: 80 });
        setPosts(data.items || []);
      } else if (activeTab === "messages") {
        const data = await api.read<{ items: ConversationRecord[] }>("conversation.list", { query: q, limit: 80 });
        setConversations(data.items || []);
      } else if (activeTab === "notifications") {
        const data = await api.read<{ items: NotificationRecord[] }>("notification.list", { query: q, limit: 80 });
        setNotifications(data.items || []);
      } else if (activeTab === "connect") {
        const data = await api.read<{ items: IngestTokenMeta[] }>("token.list");
        setTokens(data.items || []);
      }
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (signedIn) {
      void loadTab(tab, query);
    }
  }, [signedIn, tab, loadTab]);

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

  const runGlobalSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setLoading(true);
    setErr("");
    try {
      const res = await api.search(searchIndex, searchQuery.trim(), 25);
      setSearchResults(res.hits || res.results || []);
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setLoading(false);
    }
  };

  const openProfile = async (id: string) => {
    try {
      const data = await api.read<{
        profile: ProfileRecord;
        posts: PostRecord[];
        messages: MessageRecord[];
      }>("profile.get", { id });
      setSelectedProfile(data);
      setProfileNoteDraft(data.profile.notes || "");
    } catch (ex) {
      setErr(errorMessage(ex));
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
    try {
      const data = await api.read<{ post: PostRecord; comments: CommentRecord[] }>("post.get", { id });
      setSelectedPost(data);
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

  const openConversation = async (id: string) => {
    try {
      const data = await api.read<{
        conversation: ConversationRecord;
        messages: MessageRecord[];
      }>("conversation.get", { id });
      setSelectedConv(data);
    } catch (ex) {
      setErr(errorMessage(ex));
    }
  };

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

  const navItems: { id: Tab; label: string; icon: typeof Activity }[] = [
    { id: "overview", label: "Overview", icon: Activity },
    { id: "profiles", label: "Profiles", icon: Users },
    { id: "connections", label: "Connections", icon: UserCheck },
    { id: "posts", label: "Feed & Posts", icon: FileText },
    { id: "messages", label: "Messages", icon: MessageSquare },
    { id: "notifications", label: "Notifications", icon: Bell },
    { id: "import", label: "CSV Backfill", icon: Upload },
    { id: "connect", label: "Chrome & MCP", icon: Chrome },
  ];

  const currentLabel = navItems.find((n) => n.id === tab)?.label || "Overview";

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
          return (
            <button
              key={id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => navigate(id)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors cursor-pointer ${
                active
                  ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                  : "text-[var(--pc-text-muted)] hover:bg-[var(--pc-surface-subtle)] hover:text-[var(--pc-text)] font-medium"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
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
            </nav>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadTab(tab, query)}
              className="pc-btn pc-btn--secondary pc-btn--sm"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </header>

        {/* Workspace content */}
        <main className="flex-1 min-w-0 p-4 md:p-8">
          <div className="max-w-5xl mx-auto space-y-6">
            {err && (
              <div
                role="alert"
                className="rounded-xl px-4 py-3 text-sm bg-[var(--pc-danger-soft)] text-[var(--pc-danger)] border border-[var(--pc-danger)]/20"
              >
                {err}
              </div>
            )}

            {/* OVERVIEW */}
            {tab === "overview" && (
              <div className="space-y-6">
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  {[
                    { label: "Profiles", val: counts.profiles ?? 0, target: "profiles" as Tab },
                    { label: "Connections", val: counts.connections ?? 0, target: "connections" as Tab },
                    { label: "Posts", val: counts.posts ?? 0, target: "posts" as Tab },
                    { label: "Messages", val: counts.messages ?? 0, target: "messages" as Tab },
                    { label: "Notifications", val: counts.notifications ?? 0, target: "notifications" as Tab },
                  ].map((c) => (
                    <button
                      key={c.label}
                      type="button"
                      onClick={() => navigate(c.target)}
                      className="pc-card text-left p-4 hover:border-[var(--pc-accent)] transition-colors cursor-pointer"
                    >
                      <div className="text-xs font-medium text-[var(--pc-text-muted)]">{c.label}</div>
                      <div className="mt-1 text-2xl font-bold tracking-tight text-[var(--pc-text)]">{c.val}</div>
                    </button>
                  ))}
                </div>

                {/* Global FTS5 Search */}
                <div className="pc-card p-5 space-y-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[var(--pc-text)]">
                    <Search className="h-4 w-4 text-[var(--pc-accent)]" />
                    Instant Full-Text Search (FTS5)
                  </div>
                  <form onSubmit={runGlobalSearch} className="flex flex-col sm:flex-row gap-2">
                    <select
                      value={searchIndex}
                      onChange={(e) => setSearchIndex(e.target.value)}
                      className="pc-select sm:w-44"
                    >
                      <option value="profiles">Profiles</option>
                      <option value="posts">Posts</option>
                      <option value="comments">Comments</option>
                      <option value="messages">Messages</option>
                      <option value="notifications">Notifications</option>
                      <option value="organizations">Organizations</option>
                    </select>
                    <input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search people, posts, topics, or messages…"
                      className="pc-input flex-1"
                    />
                    <button type="submit" className="pc-btn pc-btn--primary">
                      Search
                    </button>
                  </form>

                  {searchResults && (
                    <div className="space-y-2 pt-2">
                      <div className="text-xs text-[var(--pc-text-muted)]">
                        {searchResults.length} result{searchResults.length === 1 ? "" : "s"} in{" "}
                        <span className="font-mono text-[var(--pc-accent)]">{searchIndex}</span>
                      </div>
                      {searchResults.length === 0 ? (
                        <div className="text-sm text-[var(--pc-text-muted)] py-3">No matches found.</div>
                      ) : (
                        <div className="divide-y divide-[var(--pc-border)] rounded-xl border border-[var(--pc-border)] overflow-hidden">
                          {searchResults.map((r) => (
                            <div
                              key={r.id}
                              className="p-3 flex items-center justify-between gap-3 hover:bg-[var(--pc-surface-subtle)]/60"
                            >
                              <div className="text-sm text-[var(--pc-text)] line-clamp-2">
                                {r.excerpt || r.snippet || r.id}
                              </div>
                              {searchIndex === "profiles" && (
                                <button
                                  type="button"
                                  onClick={() => void openProfile(r.id)}
                                  className="shrink-0 text-xs font-medium text-[var(--pc-accent)] hover:underline cursor-pointer"
                                >
                                  Inspect
                                </button>
                              )}
                              {searchIndex === "posts" && (
                                <button
                                  type="button"
                                  onClick={() => void openPost(r.id)}
                                  className="shrink-0 text-xs font-medium text-[var(--pc-accent)] hover:underline cursor-pointer"
                                >
                                  Inspect
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Recent Ingest Runs */}
                <div className="pc-card p-5 space-y-3">
                  <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">Recent Capture Batches</h2>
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

            {/* PROFILES */}
            {tab === "profiles" && (
              <div className="space-y-4">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void loadTab("profiles", query);
                  }}
                  className="flex gap-2"
                >
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter by name, headline, company, location…"
                    className="pc-input flex-1"
                  />
                  <button type="submit" className="pc-btn pc-btn--secondary">
                    Filter
                  </button>
                </form>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {profiles.map((p) => {
                    const lvl = (p.detail_level || "ref").toLowerCase();
                    const chipClass =
                      lvl === "full"
                        ? "pc-chip pc-chip--accent"
                        : lvl === "card"
                          ? "pc-chip pc-chip--info"
                          : "pc-chip pc-chip--neutral";
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => void openProfile(p.id)}
                        className="pc-card text-left hover:border-[var(--pc-accent)] p-4 space-y-1.5 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-semibold text-sm text-[var(--pc-text)] truncate">
                            {p.full_name || p.public_id || p.id}
                          </div>
                          <span className={`${chipClass} uppercase tracking-wider text-[10px]`}>
                            {lvl}
                          </span>
                        </div>
                        <div className="text-xs text-[var(--pc-text-muted)] line-clamp-2">
                          {p.headline || "—"}
                        </div>
                        <div className="flex items-center gap-3 text-[11px] text-[var(--pc-text-muted)] pt-1">
                          {p.current_company && <span className="truncate">{p.current_company}</span>}
                          {p.location && <span className="truncate">{p.location}</span>}
                          <span className="ml-auto shrink-0">Seen {fmtDate(p.last_seen_at)}</span>
                        </div>
                      </button>
                    );
                  })}
                  {profiles.length === 0 && (
                    <div className="col-span-full text-sm text-[var(--pc-text-muted)] py-10 text-center">
                      No profiles captured yet.
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* CONNECTIONS */}
            {tab === "connections" && (
              <div className="space-y-4">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void loadTab("connections", query);
                  }}
                  className="flex gap-2"
                >
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter connections by name, company, headline…"
                    className="pc-input flex-1"
                  />
                  <button type="submit" className="pc-btn pc-btn--secondary">
                    Filter
                  </button>
                </form>

                <div className="pc-card overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="text-[var(--pc-text-muted)] border-b border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/50">
                      <tr>
                        <th className="p-3 font-medium">Person</th>
                        <th className="p-3 font-medium">Headline / Role</th>
                        <th className="p-3 font-medium">Company</th>
                        <th className="p-3 font-medium">Connected</th>
                        <th className="p-3 font-medium">Source</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--pc-border)]">
                      {connections.map((c) => (
                        <tr key={c.id} className="hover:bg-[var(--pc-surface-subtle)]/50">
                          <td className="p-3 font-medium text-[var(--pc-text)]">
                            <button
                              type="button"
                              onClick={() => void openProfile(c.profile_id)}
                              className="hover:text-[var(--pc-accent)] hover:underline text-left cursor-pointer"
                            >
                              {c.full_name || c.public_id || c.profile_id}
                            </button>
                          </td>
                          <td className="p-3 text-[var(--pc-text-muted)] max-w-xs truncate">
                            {c.headline || c.current_title || "—"}
                          </td>
                          <td className="p-3 text-[var(--pc-text)]">{c.current_company || "—"}</td>
                          <td className="p-3 text-[var(--pc-text-muted)] whitespace-nowrap">
                            {fmtDate(c.connected_at)}
                          </td>
                          <td className="p-3">
                            <span className="pc-chip pc-chip--neutral">{c.source}</span>
                          </td>
                        </tr>
                      ))}
                      {connections.length === 0 && (
                        <tr>
                          <td colSpan={5} className="p-8 text-center text-[var(--pc-text-muted)]">
                            No connections yet. Browse LinkedIn Connections or upload Connections.csv.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* POSTS */}
            {tab === "posts" && (
              <div className="space-y-4">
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
                    <article key={post.id} className="pc-card p-4 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-sm font-semibold text-[var(--pc-text)]">
                          {post.author_name || "Unknown author"}
                        </div>
                        <div className="text-xs text-[var(--pc-text-muted)]">
                          {fmtDate(post.published_at || post.last_seen_at)}
                        </div>
                      </div>
                      <p className="text-sm text-[var(--pc-text)] whitespace-pre-wrap line-clamp-5 m-0 leading-relaxed">
                        {post.text}
                      </p>
                      <div className="flex items-center gap-4 pt-1 text-xs text-[var(--pc-text-muted)]">
                        <span>👍 {post.reactions_count}</span>
                        <span>💬 {post.comments_count}</span>
                        <span>🔁 {post.reposts_count}</span>
                        <button
                          type="button"
                          onClick={() => void openPost(post.id)}
                          className="font-medium text-[var(--pc-accent)] hover:underline cursor-pointer"
                        >
                          Comments &amp; Details
                        </button>
                        {post.url && (
                          <a
                            href={post.url}
                            target="_blank"
                            rel="noreferrer"
                            className="ml-auto inline-flex items-center gap-1 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)]"
                          >
                            LinkedIn <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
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

            {/* MESSAGES */}
            {tab === "messages" && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 min-h-[540px]">
                <div className="pc-card overflow-hidden flex flex-col">
                  <div className="p-3 border-b border-[var(--pc-border)]">
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void loadTab("messages", query);
                      }}
                      placeholder="Search conversations…"
                      className="pc-input text-xs"
                    />
                  </div>
                  <div className="divide-y divide-[var(--pc-border)] overflow-y-auto flex-1">
                    {conversations.map((conv) => {
                      const active = selectedConv?.conversation.id === conv.id;
                      return (
                        <button
                          key={conv.id}
                          type="button"
                          onClick={() => void openConversation(conv.id)}
                          className={`w-full text-left p-3.5 transition-colors cursor-pointer ${
                            active
                              ? "bg-[var(--pc-accent-soft)]"
                              : "hover:bg-[var(--pc-surface-subtle)]/70"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div
                              className={`text-sm font-semibold truncate ${
                                active ? "text-[var(--pc-accent)]" : "text-[var(--pc-text)]"
                              }`}
                            >
                              {conv.title || conv.participant_names || conv.conversation_urn}
                            </div>
                            {conv.message_count > 0 && (
                              <span className="pc-chip pc-chip--neutral text-[10px]">
                                {conv.message_count}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[var(--pc-text-muted)] truncate mt-0.5">
                            {conv.last_message_preview || "—"}
                          </div>
                          <div className="text-[11px] text-[var(--pc-text-muted)] mt-1">
                            {fmtDate(conv.last_message_at)}
                          </div>
                        </button>
                      );
                    })}
                    {conversations.length === 0 && (
                      <div className="p-6 text-xs text-[var(--pc-text-muted)] text-center">
                        No conversations yet.
                      </div>
                    )}
                  </div>
                </div>

                <div className="md:col-span-2 pc-card p-5 flex flex-col">
                  {selectedConv ? (
                    <>
                      <div className="pb-3 mb-4 border-b border-[var(--pc-border)]">
                        <div className="text-sm font-semibold text-[var(--pc-text)]">
                          {selectedConv.conversation.title || selectedConv.conversation.participant_names}
                        </div>
                        <div className="text-xs text-[var(--pc-text-muted)] mt-0.5">
                          {selectedConv.messages.length} message{selectedConv.messages.length === 1 ? "" : "s"} captured
                        </div>
                      </div>
                      <div className="space-y-3 overflow-y-auto flex-1">
                        {selectedConv.messages.map((m) => (
                          <div
                            key={m.id}
                            className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 p-3.5"
                          >
                            <div className="flex items-center justify-between text-xs mb-1.5 gap-2">
                              <span className="font-semibold text-[var(--pc-accent)]">
                                {m.sender_name || "Unknown"}
                              </span>
                              <span className="text-[var(--pc-text-muted)]">{fmtDate(m.sent_at)}</span>
                            </div>
                            <div className="text-sm text-[var(--pc-text)] whitespace-pre-wrap leading-relaxed">
                              {m.body}
                            </div>
                          </div>
                        ))}
                        {selectedConv.messages.length === 0 && (
                          <div className="text-sm text-[var(--pc-text-muted)] py-8 text-center">
                            No messages captured for this conversation yet.
                          </div>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="flex-1 flex items-center justify-center text-sm text-[var(--pc-text-muted)]">
                      Select a conversation to read captured messages.
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* NOTIFICATIONS */}
            {tab === "notifications" &&
              (() => {
                const cleanNotifs = notifications.filter(
                  (n) => !/\(urn:li:activity:\d+\)\s*$/i.test(n.text || ""),
                );
                const visibleNotifs = (cleanNotifs.length > 0 ? cleanNotifs : notifications).filter((n) => {
                  const kind = (n.kind || "").toLowerCase();
                  const lowText = (n.text || "").toLowerCase();
                  if (notifFilter === "unread") return !n.is_read;
                  if (notifFilter === "comments") {
                    return (
                      kind === "comment" ||
                      kind === "mention" ||
                      lowText.includes("comment") ||
                      lowText.includes("mentioned")
                    );
                  }
                  if (notifFilter === "reactions") {
                    return kind === "reaction" || lowText.includes("reacted") || lowText.includes("liked");
                  }
                  if (notifFilter === "posts") {
                    return (
                      kind === "post" ||
                      kind === "analytics" ||
                      lowText.includes("posted:") ||
                      lowText.includes("impressions")
                    );
                  }
                  return true;
                });

                const pills: Array<{ id: NotifFilter; label: string }> = [
                  { id: "all", label: "All" },
                  { id: "unread", label: "Unread" },
                  { id: "comments", label: "Comments & Mentions" },
                  { id: "reactions", label: "Reactions" },
                  { id: "posts", label: "My Posts & Analytics" },
                ];

                return (
                  <div className="space-y-4 max-w-3xl">
                    <div className="pc-seg flex-wrap">
                      {pills.map((pill) => (
                        <button
                          key={pill.id}
                          type="button"
                          aria-pressed={notifFilter === pill.id}
                          onClick={() => setNotifFilter(pill.id)}
                          className="pc-seg-item"
                        >
                          {pill.label}
                        </button>
                      ))}
                    </div>

                    <div className="pc-card divide-y divide-[var(--pc-border)] overflow-hidden">
                      {visibleNotifs.map((n) => {
                        const { headline, quotes, engagement } = parseNotificationBlocks(n.text);
                        const kind = (n.kind || "card").toLowerCase();
                        const initials = initialsFrom(n.actor_name);
                        const isUnread = !n.is_read;

                        const badgeIcon =
                          kind === "analytics" ? (
                            <BarChart3 className="h-4 w-4 text-[var(--pc-info)]" />
                          ) : kind === "profile_view" ? (
                            <Eye className="h-4 w-4 text-[var(--pc-info)]" />
                          ) : kind === "company_visit" ? (
                            <Building2 className="h-4 w-4 text-[var(--pc-warn)]" />
                          ) : kind === "reaction" ? (
                            <ThumbsUp className="h-4 w-4 text-[var(--pc-accent)]" />
                          ) : kind === "comment" || kind === "mention" ? (
                            <MessageSquare className="h-4 w-4 text-[var(--pc-info)]" />
                          ) : kind === "post" ? (
                            <FileText className="h-4 w-4 text-[var(--pc-accent)]" />
                          ) : (
                            <Bell className="h-4 w-4 text-[var(--pc-text-muted)]" />
                          );

                        return (
                          <div
                            key={n.id}
                            className={`p-4 flex items-start gap-3.5 transition-colors hover:bg-[var(--pc-surface-subtle)]/50 ${
                              isUnread ? "bg-[var(--pc-accent-soft)]/45" : ""
                            }`}
                          >
                            <div className="flex items-center gap-2 shrink-0 pt-0.5">
                              <span
                                className={`h-2 w-2 rounded-full ${
                                  isUnread ? "bg-[var(--pc-accent)]" : "bg-transparent"
                                }`}
                                title={isUnread ? "Unread" : "Read"}
                              />
                              <div className="h-10 w-10 rounded-full border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] flex items-center justify-center text-xs font-semibold text-[var(--pc-accent)]">
                                {initials &&
                                (kind === "comment" ||
                                  kind === "mention" ||
                                  kind === "reaction" ||
                                  kind === "post")
                                  ? initials
                                  : badgeIcon}
                              </div>
                            </div>

                            <div className="min-w-0 flex-1 space-y-2">
                              <div className="text-sm leading-snug">
                                {renderNotifHeadline(headline, n.actor_name)}
                              </div>

                              {quotes.length > 0 && (
                                <div className="space-y-1.5">
                                  {quotes.map((q, idx) => (
                                    <div
                                      key={idx}
                                      className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/70 px-3 py-2 text-xs leading-relaxed text-[var(--pc-text-muted)] line-clamp-3"
                                    >
                                      {q}
                                    </div>
                                  ))}
                                </div>
                              )}

                              <div className="flex items-center gap-3 text-xs text-[var(--pc-text-muted)]">
                                {engagement ? (
                                  <span>{engagement}</span>
                                ) : (
                                  <span className="capitalize">{kind.replace(/_/g, " ")}</span>
                                )}
                              </div>
                            </div>

                            <div className="shrink-0 flex flex-col items-end gap-2 pl-2">
                              <span
                                className="text-xs text-[var(--pc-text-muted)] whitespace-nowrap"
                                title={fmtDate(n.occurred_at)}
                              >
                                {fmtRelativeShort(n.occurred_at) || "—"}
                              </span>
                              {n.target_url && (
                                <a
                                  href={n.target_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-xs font-medium text-[var(--pc-accent)] hover:underline inline-flex items-center gap-1"
                                >
                                  Open <ExternalLink className="h-3 w-3" />
                                </a>
                              )}
                            </div>
                          </div>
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
              <div className="pc-card p-6 space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-[var(--pc-text)] m-0">
                    LinkedIn GDPR CSV Backfill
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
            )}

            {/* CHROME & MCP */}
            {tab === "connect" && (
              <div className="space-y-6">
                {/* MCP Card */}
                <div className="pc-card p-5 space-y-3">
                  <h2 className="text-base font-semibold text-[var(--pc-text)] m-0">
                    Remote MCP (OAuth 2.1)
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
          </div>
        </main>
      </div>

      {/* Profile Detail Modal */}
      {selectedProfile && (
        <div className="pc-dialog-backdrop" onClick={() => setSelectedProfile(null)}>
          <div className="pc-dialog-content space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-[var(--pc-text)] m-0">
                  {selectedProfile.profile.full_name || selectedProfile.profile.public_id}
                </h2>
                {selectedProfile.profile.headline && (
                  <p className="text-sm text-[var(--pc-text-muted)] mt-1 m-0">
                    {selectedProfile.profile.headline}
                  </p>
                )}
                <div className="text-xs text-[var(--pc-text-muted)] mt-1.5 flex flex-wrap gap-3">
                  {selectedProfile.profile.current_company && (
                    <span>{selectedProfile.profile.current_company}</span>
                  )}
                  {selectedProfile.profile.location && <span>{selectedProfile.profile.location}</span>}
                  {selectedProfile.profile.email && <span>{selectedProfile.profile.email}</span>}
                </div>
              </div>
              {selectedProfile.profile.profile_url && (
                <a
                  href={selectedProfile.profile.profile_url}
                  target="_blank"
                  rel="noreferrer"
                  className="pc-btn pc-btn--secondary pc-btn--sm"
                >
                  LinkedIn <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </div>

            {selectedProfile.profile.about && (
              <div className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 p-3.5 text-xs text-[var(--pc-text)] whitespace-pre-wrap leading-relaxed">
                {selectedProfile.profile.about}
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
                  onClick={() => setSelectedProfile(null)}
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

            {selectedProfile.posts.length > 0 && (
              <div className="space-y-2 pt-3 border-t border-[var(--pc-border)]">
                <div className="text-xs font-semibold text-[var(--pc-text-muted)]">
                  Captured Posts ({selectedProfile.posts.length})
                </div>
                {selectedProfile.posts.slice(0, 5).map((p) => (
                  <div
                    key={p.id}
                    className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 p-3 text-xs text-[var(--pc-text)] line-clamp-3"
                  >
                    {p.text}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Post Detail Modal */}
      {selectedPost && (
        <div className="pc-dialog-backdrop" onClick={() => setSelectedPost(null)}>
          <div className="pc-dialog-content space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold text-[var(--pc-text)]">{selectedPost.post.author_name}</div>
              <button
                type="button"
                onClick={() => setSelectedPost(null)}
                className="pc-btn pc-btn--ghost pc-btn--sm"
              >
                Close
              </button>
            </div>
            <p className="text-sm text-[var(--pc-text)] whitespace-pre-wrap leading-relaxed m-0">
              {selectedPost.post.text}
            </p>
            <div className="space-y-2 pt-3 border-t border-[var(--pc-border)]">
              <div className="text-xs font-semibold text-[var(--pc-text-muted)]">
                Comments ({selectedPost.comments.length})
              </div>
              {selectedPost.comments.map((c) => (
                <div
                  key={c.id}
                  className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 p-3 text-xs space-y-1"
                >
                  <div className="font-semibold text-[var(--pc-accent)]">{c.author_name}</div>
                  <div className="text-[var(--pc-text)]">{c.text}</div>
                </div>
              ))}
              {selectedPost.comments.length === 0 && (
                <div className="text-xs text-[var(--pc-text-muted)]">
                  No comments captured for this post yet.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
