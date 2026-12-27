import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Bell,
  Building2,
  Check,
  Chrome,
  Copy,
  ExternalLink,
  FileText,
  Key,
  LogOut,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  UserCheck,
  Users,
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
import SignIn from "./SignIn";
import { isSigninHash, oauthTargetFromHash } from "./oauthReturn";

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

export default function App() {
  const [signedIn, setSignedIn] = useState(() => api.isSignedIn());
  const [hash, setHash] = useState(() => window.location.hash);
  const [tab, setTab] = useState<Tab>(() => tabFromHash(window.location.hash));

  const [counts, setCounts] = useState<Record<string, number>>({});
  const [recentRuns, setRecentRuns] = useState<IngestRunRecord[]>([]);
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [connections, setConnections] = useState<ConnectionRow[]>([]);
  const [posts, setPosts] = useState<PostRecord[]>([]);
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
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

  return (
    <div className="min-h-screen flex bg-slate-950 text-slate-100">
      {/* Sidebar */}
      <aside className="w-60 shrink-0 border-r border-slate-800/80 bg-slate-950/90 flex flex-col">
        <div className="flex items-center gap-2.5 px-5 py-5 border-b border-slate-800/80">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
            <Activity className="h-4 w-4" />
          </div>
          <div>
            <div className="text-sm font-semibold text-white leading-tight">Pulse</div>
            <div className="text-[11px] text-slate-400">LinkedIn Memory</div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => navigate(id)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium transition cursor-pointer ${
                tab === id
                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/25"
                  : "text-slate-400 hover:text-slate-100 hover:bg-slate-900"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {label}
            </button>
          ))}
        </nav>

        <div className="p-3 border-t border-slate-800/80 space-y-1.5">
          <a
            href="/api/pulse/portable-backup"
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-slate-400 hover:text-slate-100 hover:bg-slate-900"
          >
            <Building2 className="h-3.5 w-3.5" />
            Download Portable Backup
          </a>
          <button
            type="button"
            onClick={() => api.signOut()}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-slate-400 hover:text-rose-300 hover:bg-slate-900 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </aside>

      {/* Main content */}
      <main className="flex-1 min-w-0 p-6 md:p-8 overflow-y-auto">
        <div className="max-w-5xl mx-auto space-y-6">
          <div className="flex items-center justify-between gap-4">
            <h1 className="text-xl font-semibold text-white capitalize">
              {navItems.find((n) => n.id === tab)?.label}
            </h1>
            <button
              type="button"
              onClick={() => void loadTab(tab, query)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>

          {err && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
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
                    className="text-left rounded-2xl border border-slate-800 bg-slate-900/70 hover:border-emerald-500/40 p-4 transition cursor-pointer"
                  >
                    <div className="text-xs text-slate-400">{c.label}</div>
                    <div className="mt-1 text-2xl font-bold text-white">{c.val}</div>
                  </button>
                ))}
              </div>

              {/* Global FTS5 Search */}
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
                <div className="flex items-center gap-2 text-sm font-medium text-white">
                  <Search className="h-4 w-4 text-emerald-400" />
                  Instant Full-Text Search (FTS5)
                </div>
                <form onSubmit={runGlobalSearch} className="flex flex-col sm:flex-row gap-2">
                  <select
                    value={searchIndex}
                    onChange={(e) => setSearchIndex(e.target.value)}
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-200"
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
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold px-4 py-2 text-sm cursor-pointer"
                  >
                    Search
                  </button>
                </form>

                {searchResults && (
                  <div className="space-y-2 pt-2">
                    <div className="text-xs text-slate-400">
                      {searchResults.length} result{searchResults.length === 1 ? "" : "s"} in{" "}
                      <span className="font-mono text-emerald-300">{searchIndex}</span>
                    </div>
                    {searchResults.length === 0 ? (
                      <div className="text-sm text-slate-500 py-3">No matches found.</div>
                    ) : (
                      <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-950/60">
                        {searchResults.map((r) => (
                          <div
                            key={r.id}
                            className="p-3 flex items-center justify-between gap-3 hover:bg-slate-900/60"
                          >
                            <div className="text-sm text-slate-200 line-clamp-2">{r.excerpt || r.snippet || r.id}</div>
                            {searchIndex === "profiles" && (
                              <button
                                type="button"
                                onClick={() => void openProfile(r.id)}
                                className="shrink-0 text-xs text-emerald-400 hover:underline cursor-pointer"
                              >
                                Inspect
                              </button>
                            )}
                            {searchIndex === "posts" && (
                              <button
                                type="button"
                                onClick={() => void openPost(r.id)}
                                className="shrink-0 text-xs text-emerald-400 hover:underline cursor-pointer"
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
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
                <h2 className="text-sm font-medium text-white">Recent Capture Batches</h2>
                {recentRuns.length === 0 ? (
                  <p className="text-sm text-slate-400">
                    No captures yet. Go to <strong>Chrome &amp; MCP</strong> to generate an ingest token for your Chrome extension, or import your LinkedIn CSV archive under <strong>CSV Backfill</strong>.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="py-2 pr-3">When</th>
                          <th className="py-2 pr-3">Source</th>
                          <th className="py-2 pr-3">Surface</th>
                          <th className="py-2 pr-3">Upserted</th>
                          <th className="py-2">Page / File</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {recentRuns.map((run) => (
                          <tr key={run.id}>
                            <td className="py-2 pr-3 text-slate-300 whitespace-nowrap">{fmtDate(run.created)}</td>
                            <td className="py-2 pr-3">
                              <span className="rounded-md bg-slate-800 px-2 py-0.5 text-emerald-300">{run.source}</span>
                            </td>
                            <td className="py-2 pr-3 text-slate-300">{run.surface}</td>
                            <td className="py-2 pr-3 font-mono text-white">{run.items_upserted}</td>
                            <td className="py-2 text-slate-400 truncate max-w-xs">{run.page_url || "—"}</td>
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
                  className="flex-1 rounded-xl border border-slate-800 bg-slate-900 px-3.5 py-2 text-sm text-white"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-slate-800 hover:bg-slate-700 px-4 py-2 text-sm text-white cursor-pointer"
                >
                  Filter
                </button>
              </form>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {profiles.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void openProfile(p.id)}
                    className="text-left rounded-2xl border border-slate-800 bg-slate-900/70 hover:border-emerald-500/40 p-4 space-y-1.5 transition cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-semibold text-white truncate">{p.full_name || p.public_id || p.id}</div>
                      <span className="text-[10px] uppercase tracking-wider rounded-md bg-slate-800 px-2 py-0.5 text-slate-300">
                        {p.detail_level || "ref"}
                      </span>
                    </div>
                    <div className="text-xs text-slate-300 line-clamp-2">{p.headline || "—"}</div>
                    <div className="flex items-center gap-3 text-[11px] text-slate-500 pt-1">
                      {p.current_company && <span>{p.current_company}</span>}
                      {p.location && <span>{p.location}</span>}
                      <span className="ml-auto">Seen {fmtDate(p.last_seen_at)}</span>
                    </div>
                  </button>
                ))}
                {profiles.length === 0 && (
                  <div className="col-span-full text-sm text-slate-500 py-8 text-center">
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
                  className="flex-1 rounded-xl border border-slate-800 bg-slate-900 px-3.5 py-2 text-sm text-white"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-slate-800 hover:bg-slate-700 px-4 py-2 text-sm text-white cursor-pointer"
                >
                  Filter
                </button>
              </form>

              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="p-3">Person</th>
                      <th className="p-3">Headline / Role</th>
                      <th className="p-3">Company</th>
                      <th className="p-3">Connected</th>
                      <th className="p-3">Source</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {connections.map((c) => (
                      <tr key={c.id} className="hover:bg-slate-800/40">
                        <td className="p-3 font-medium text-white">
                          <button
                            type="button"
                            onClick={() => void openProfile(c.profile_id)}
                            className="hover:text-emerald-300 text-left cursor-pointer"
                          >
                            {c.full_name || c.profile_id}
                          </button>
                        </td>
                        <td className="p-3 text-slate-300 max-w-xs truncate">{c.headline || c.current_title || "—"}</td>
                        <td className="p-3 text-slate-300">{c.current_company || "—"}</td>
                        <td className="p-3 text-slate-400 whitespace-nowrap">{fmtDate(c.connected_at)}</td>
                        <td className="p-3">
                          <span className="rounded-md bg-slate-800 px-2 py-0.5 text-slate-300">{c.source}</span>
                        </td>
                      </tr>
                    ))}
                    {connections.length === 0 && (
                      <tr>
                        <td colSpan={5} className="p-8 text-center text-slate-500">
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
                  className="flex-1 rounded-xl border border-slate-800 bg-slate-900 px-3.5 py-2 text-sm text-white"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-slate-800 hover:bg-slate-700 px-4 py-2 text-sm text-white cursor-pointer"
                >
                  Filter
                </button>
              </form>

              <div className="space-y-3">
                {posts.map((post) => (
                  <div
                    key={post.id}
                    className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-semibold text-white">{post.author_name || "Unknown author"}</div>
                      <div className="text-xs text-slate-500">{fmtDate(post.published_at || post.last_seen_at)}</div>
                    </div>
                    <p className="text-sm text-slate-200 whitespace-pre-wrap line-clamp-5">{post.text}</p>
                    <div className="flex items-center gap-4 pt-1 text-xs text-slate-400">
                      <span>👍 {post.reactions_count}</span>
                      <span>💬 {post.comments_count}</span>
                      <span>🔁 {post.reposts_count}</span>
                      <button
                        type="button"
                        onClick={() => void openPost(post.id)}
                        className="text-emerald-400 hover:underline cursor-pointer"
                      >
                        Comments &amp; Details
                      </button>
                      {post.url && (
                        <a
                          href={post.url}
                          target="_blank"
                          rel="noreferrer"
                          className="ml-auto inline-flex items-center gap-1 text-slate-400 hover:text-white"
                        >
                          LinkedIn <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
                {posts.length === 0 && (
                  <div className="text-sm text-slate-500 py-8 text-center">No posts captured yet.</div>
                )}
              </div>
            </div>
          )}

          {/* MESSAGES */}
          {tab === "messages" && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 min-h-[520px]">
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-hidden flex flex-col">
                <div className="p-3 border-b border-slate-800">
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void loadTab("messages", query);
                    }}
                    placeholder="Search conversations…"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                  />
                </div>
                <div className="divide-y divide-slate-800/70 overflow-y-auto flex-1">
                  {conversations.map((conv) => (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => void openConversation(conv.id)}
                      className={`w-full text-left p-3 hover:bg-slate-800/50 transition cursor-pointer ${
                        selectedConv?.conversation.id === conv.id ? "bg-emerald-500/10" : ""
                      }`}
                    >
                      <div className="text-sm font-medium text-white truncate">
                        {conv.title || conv.participant_names || conv.conversation_urn}
                      </div>
                      <div className="text-xs text-slate-400 truncate mt-0.5">
                        {conv.last_message_preview || "—"}
                      </div>
                      <div className="text-[10px] text-slate-500 mt-1">{fmtDate(conv.last_message_at)}</div>
                    </button>
                  ))}
                  {conversations.length === 0 && (
                    <div className="p-6 text-xs text-slate-500 text-center">No conversations yet.</div>
                  )}
                </div>
              </div>

              <div className="md:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col">
                {selectedConv ? (
                  <>
                    <div className="pb-3 mb-3 border-b border-slate-800">
                      <div className="text-sm font-semibold text-white">
                        {selectedConv.conversation.title || selectedConv.conversation.participant_names}
                      </div>
                      <div className="text-xs text-slate-500">
                        {selectedConv.messages.length} messages captured
                      </div>
                    </div>
                    <div className="space-y-3 overflow-y-auto flex-1">
                      {selectedConv.messages.map((m) => (
                        <div key={m.id} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                          <div className="flex items-center justify-between text-xs mb-1">
                            <span className="font-semibold text-emerald-300">{m.sender_name || "Unknown"}</span>
                            <span className="text-slate-500">{fmtDate(m.sent_at)}</span>
                          </div>
                          <div className="text-sm text-slate-200 whitespace-pre-wrap">{m.body}</div>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="flex-1 flex items-center justify-center text-sm text-slate-500">
                    Select a conversation to read captured messages.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* NOTIFICATIONS */}
          {tab === "notifications" && (
            <div className="space-y-2.5">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 flex items-start justify-between gap-4"
                >
                  <div className="space-y-1">
                    <div className="text-sm text-slate-100">{n.text}</div>
                    <div className="text-xs text-slate-500">
                      {n.kind} · {fmtDate(n.occurred_at)}
                    </div>
                  </div>
                  {n.target_url && (
                    <a
                      href={n.target_url}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0 text-xs text-emerald-400 hover:underline inline-flex items-center gap-1"
                    >
                      Open <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              ))}
              {notifications.length === 0 && (
                <div className="text-sm text-slate-500 py-8 text-center">No notifications captured yet.</div>
              )}
            </div>
          )}

          {/* CSV IMPORT */}
          {tab === "import" && (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-white">LinkedIn GDPR CSV Backfill</h2>
                <p className="text-sm text-slate-400 mt-1">
                  Upload <code className="text-emerald-300">Connections.csv</code> or{" "}
                  <code className="text-emerald-300">messages.csv</code> from your official LinkedIn Data Archive to
                  backfill history idempotently. Your Chrome extension will keep it updated passively going forward.
                </p>
              </div>
              <label className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-700 hover:border-emerald-500/50 bg-slate-950/60 p-10 cursor-pointer transition">
                <Upload className="h-8 w-8 text-emerald-400 mb-2" />
                <span className="text-sm font-medium text-white">
                  {csvBusy ? "Importing…" : "Choose Connections.csv or messages.csv"}
                </span>
                <span className="text-xs text-slate-500 mt-1">Safe to re-upload anytime — duplicates are merged</span>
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
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
                  {csvStatus}
                </div>
              )}
            </div>
          )}

          {/* CHROME & MCP */}
          {tab === "connect" && (
            <div className="space-y-6">
              {/* MCP Card */}
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
                <h2 className="text-base font-semibold text-white">Remote MCP (OAuth 2.1)</h2>
                <p className="text-xs text-slate-400">
                  Connect Antigravity, Claude, or Codex to query your LinkedIn archive via{" "}
                  <code className="text-emerald-300">pulse_search</code>,{" "}
                  <code className="text-emerald-300">pulse_query</code>,{" "}
                  <code className="text-emerald-300">pulse_read</code>,{" "}
                  <code className="text-emerald-300">pulse_schema</code>, and{" "}
                  <code className="text-emerald-300">pulse_write</code>.
                </p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2 text-xs text-emerald-300 font-mono truncate">
                    {mcpUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyText("mcp", mcpUrl)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 px-3 py-2 text-xs text-white cursor-pointer"
                  >
                    {copiedKey === "mcp" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    Copy
                  </button>
                </div>
              </div>

              {/* Chrome Extension Ingest Tokens */}
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <Key className="h-4 w-4 text-emerald-400" />
                    Chrome Extension Write-Only Ingest Tokens
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Ingest tokens can <strong>only push</strong> observations to{" "}
                    <code className="text-slate-300">{origin}/api/ingest/batch</code>. They cannot read your archive
                    or call MCP.
                  </p>
                </div>

                <form onSubmit={createToken} className="flex gap-2">
                  <input
                    value={newTokenLabel}
                    onChange={(e) => setNewTokenLabel(e.target.value)}
                    placeholder="Device label (e.g. MacBook Chrome)"
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold px-4 py-2 text-sm cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    Generate Token
                  </button>
                </form>

                {createdToken && (
                  <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 space-y-2">
                    <div className="text-xs font-semibold text-emerald-300">
                      Copy this token now — it will never be shown again:
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 rounded-lg bg-slate-950 px-3 py-2 text-xs font-mono text-white break-all">
                        {createdToken}
                      </code>
                      <button
                        type="button"
                        onClick={() => void copyText("tok", createdToken)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 text-slate-950 font-semibold px-3 py-2 text-xs cursor-pointer"
                      >
                        {copiedKey === "tok" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        Copy
                      </button>
                    </div>
                  </div>
                )}

                <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-950/60">
                  {tokens.map((t) => (
                    <div key={t.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                      <div>
                        <div className="font-medium text-white">
                          {t.label}{" "}
                          <span className="font-mono text-slate-400 ml-1">{t.token_prefix}…</span>
                        </div>
                        <div className="text-slate-500 mt-0.5">
                          Created {fmtDate(t.created)} · Last used {fmtDate(t.last_used_at)}
                        </div>
                      </div>
                      {t.revoked_at ? (
                        <span className="text-rose-400 font-medium">Revoked</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void revokeToken(t.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 px-2.5 py-1.5 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                  {tokens.length === 0 && (
                    <div className="p-4 text-xs text-slate-500 text-center">No ingest tokens created yet.</div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-300 space-y-1.5">
                  <div className="font-semibold text-white">Chrome Extension Setup (Unpacked / Developer Mode)</div>
                  <ol className="list-decimal list-inside space-y-1 text-slate-400">
                    <li>Open <code className="text-slate-200">chrome://extensions</code> and enable <strong>Developer mode</strong>.</li>
                    <li>Click <strong>Load unpacked</strong> and select the built <code className="text-slate-200">extension/dist</code> folder from <code className="text-slate-200">pocketcontext-pulse</code>.</li>
                    <li>Click the Pulse icon in Chrome, paste Server URL <code className="text-emerald-300">{origin}</code> and your Ingest Token, then browse LinkedIn normally.</li>
                  </ol>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Profile Detail Modal */}
      {selectedProfile && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setSelectedProfile(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-white">{selectedProfile.profile.full_name}</h2>
                <p className="text-sm text-slate-300">{selectedProfile.profile.headline}</p>
                <div className="text-xs text-slate-400 mt-1 flex flex-wrap gap-3">
                  {selectedProfile.profile.current_company && <span>{selectedProfile.profile.current_company}</span>}
                  {selectedProfile.profile.location && <span>{selectedProfile.profile.location}</span>}
                  {selectedProfile.profile.email && <span>{selectedProfile.profile.email}</span>}
                </div>
              </div>
              {selectedProfile.profile.profile_url && (
                <a
                  href={selectedProfile.profile.profile_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-700 px-3 py-1.5 text-xs text-emerald-300 hover:bg-slate-800"
                >
                  LinkedIn <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </div>

            {selectedProfile.profile.about && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs text-slate-300 whitespace-pre-wrap">
                {selectedProfile.profile.about}
              </div>
            )}

            <div className="space-y-2">
              <label className="text-xs font-medium text-slate-300">Personal Notes (searchable via MCP)</label>
              <textarea
                rows={3}
                value={profileNoteDraft}
                onChange={(e) => setProfileNoteDraft(e.target.value)}
                placeholder="Add private context about this person…"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-sm text-white"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedProfile(null)}
                  className="rounded-xl border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300 cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => void saveProfileNote()}
                  className="rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold px-3.5 py-1.5 text-xs cursor-pointer"
                >
                  Save Note
                </button>
              </div>
            </div>

            {selectedProfile.posts.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-800">
                <div className="text-xs font-semibold text-slate-300">Captured Posts ({selectedProfile.posts.length})</div>
                {selectedProfile.posts.slice(0, 5).map((p) => (
                  <div key={p.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-300 line-clamp-3">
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
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setSelectedPost(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="font-semibold text-white">{selectedPost.post.author_name}</div>
              <button
                type="button"
                onClick={() => setSelectedPost(null)}
                className="text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                Close
              </button>
            </div>
            <p className="text-sm text-slate-200 whitespace-pre-wrap">{selectedPost.post.text}</p>
            <div className="space-y-2 pt-3 border-t border-slate-800">
              <div className="text-xs font-semibold text-slate-400">
                Comments ({selectedPost.comments.length})
              </div>
              {selectedPost.comments.map((c) => (
                <div key={c.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs space-y-1">
                  <div className="font-semibold text-emerald-300">{c.author_name}</div>
                  <div className="text-slate-200">{c.text}</div>
                </div>
              ))}
              {selectedPost.comments.length === 0 && (
                <div className="text-xs text-slate-500">No comments captured for this post yet.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
