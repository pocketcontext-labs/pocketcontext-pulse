import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  Building2,
  Calendar,
  Check,
  Clock,
  ExternalLink,
  FileText,
  Filter,
  Link2,
  MapPin,
  MessageSquare,
  Search,
  Sparkles,
  User,
  X,
} from "lucide-react";
import {
  api,
  errorMessage,
  type GlobalSearchHit,
  type GlobalSearchResponse,
} from "./api";
import { helpIds, PageExplainer } from "./HideHelp";

const RECENT_SEARCHES_KEY = "pulse_recent_global_searches";

function loadRecentSearches(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string" && x.trim()).slice(0, 8) : [];
  } catch {
    return [];
  }
}

function saveRecentSearch(q: string): string[] {
  const clean = q.trim();
  if (clean.length < 2) return loadRecentSearches();
  const prev = loadRecentSearches().filter((x) => x.toLowerCase() !== clean.toLowerCase());
  const next = [clean, ...prev].slice(0, 8);
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function HighlightedText({
  text,
  terms,
  className = "",
}: {
  text?: string;
  terms: string[];
  className?: string;
}) {
  const src = text || "";
  if (!src) return null;
  const active = terms.filter((t) => t && t.length >= 2);
  if (active.length === 0) {
    return <span className={className}>{src}</span>;
  }
  const pattern = new RegExp(`(${active.map(escapeRegExp).join("|")})`, "gi");
  const parts = src.split(pattern);
  return (
    <span className={className}>
      {parts.map((part, idx) => {
        const isHit = active.some((t) => t.toLowerCase() === part.toLowerCase());
        return isHit ? (
          <mark
            key={idx}
            className="bg-amber-200/80 dark:bg-amber-400/30 text-[var(--pc-text)] rounded px-0.5 font-semibold"
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        );
      })}
    </span>
  );
}

function formatSearchTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d ago`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function typeLabel(t: string): string {
  switch (t) {
    case "profile":
      return "Profile";
    case "company":
      return "Company";
    case "message":
      return "Message";
    case "post":
      return "Post";
    case "comment":
      return "Comment";
    case "notification":
      return "Notification";
    case "catchup":
      return "Catch Up";
    default:
      return t;
  }
}

function TypeIcon({ type }: { type: string }) {
  const cls = "h-4 w-4 text-[var(--pc-accent)]";
  switch (type) {
    case "profile":
      return <User className={cls} />;
    case "company":
      return <Building2 className={cls} />;
    case "message":
      return <MessageSquare className={cls} />;
    case "post":
    case "comment":
      return <FileText className={cls} />;
    case "notification":
      return <Bell className={cls} />;
    case "catchup":
      return <Sparkles className={cls} />;
    default:
      return <Search className={cls} />;
  }
}

function initialsOf(name: string): string {
  const parts = (name || "?").trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return (parts[0] || "?").slice(0, 2).toUpperCase();
}

function parseSearchHashParams(hash: string): {
  q: string;
  type: string;
  sort: string;
  date: string;
  company: string;
  location: string;
  connected: boolean;
  withMessages: boolean;
  fullOnly: boolean;
  myPosts: boolean;
} {
  const idx = hash.indexOf("?");
  const sp = new URLSearchParams(idx >= 0 ? hash.slice(idx + 1) : "");
  return {
    q: sp.get("q") || "",
    type: sp.get("type") || "",
    sort: sp.get("sort") || "relevance",
    date: sp.get("date") || "any",
    company: sp.get("company") || "",
    location: sp.get("location") || "",
    connected: sp.get("connected") === "1",
    withMessages: sp.get("messaged") === "1",
    fullOnly: sp.get("full") === "1",
    myPosts: sp.get("mine") === "1",
  };
}

export interface GlobalSearchViewProps {
  hash: string;
  onOpenProfile: (id: string) => void;
  onOpenCompany: (id: string) => void;
  onOpenConversation: (id: string, focusMsgId?: string) => void;
  onOpenPost: (id: string) => void;
  onOpenTracked: (id: string) => void;
  onNavigateHash: (hash: string) => void;
}

export default function GlobalSearchView({
  hash,
  onOpenProfile,
  onOpenCompany,
  onOpenConversation,
  onOpenPost,
  onOpenTracked,
  onNavigateHash,
}: GlobalSearchViewProps) {
  const initial = parseSearchHashParams(hash);
  const [queryInput, setQueryInput] = useState(initial.q);
  const [typeFilter, setTypeFilter] = useState(initial.type);
  const [sortBy, setSortBy] = useState(initial.sort);
  const [dateRange, setDateRange] = useState(initial.date);
  const [companyFilter, setCompanyFilter] = useState(initial.company);
  const [locationFilter, setLocationFilter] = useState(initial.location);
  const [connectedOnly, setConnectedOnly] = useState(initial.connected);
  const [withMessagesOnly, setWithMessagesOnly] = useState(initial.withMessages);
  const [fullOnly, setFullOnly] = useState(initial.fullOnly);
  const [myPostsOnly, setMyPostsOnly] = useState(initial.myPosts);

  const [data, setData] = useState<GlobalSearchResponse | null>(null);
  const [items, setItems] = useState<GlobalSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());
  const [mobileFacetsOpen, setMobileFacetsOpen] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const seqRef = useRef(0);

  // Sync URL hash query into state when navigating externally (e.g. from Overview search).
  useEffect(() => {
    const p = parseSearchHashParams(hash);
    setQueryInput(p.q);
    setTypeFilter(p.type);
    setSortBy(p.sort);
    setDateRange(p.date);
    setCompanyFilter(p.company);
    setLocationFilter(p.location);
    setConnectedOnly(p.connected);
    setWithMessagesOnly(p.withMessages);
    setFullOnly(p.fullOnly);
    setMyPostsOnly(p.myPosts);
  }, [hash]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const buildHashForState = useCallback(
    (overrides?: Partial<{
      q: string;
      type: string;
      sort: string;
      date: string;
      company: string;
      location: string;
      connected: boolean;
      withMessages: boolean;
      fullOnly: boolean;
      myPosts: boolean;
    }>) => {
      const q = overrides?.q !== undefined ? overrides.q : queryInput;
      const type = overrides?.type !== undefined ? overrides.type : typeFilter;
      const sort = overrides?.sort !== undefined ? overrides.sort : sortBy;
      const date = overrides?.date !== undefined ? overrides.date : dateRange;
      const company = overrides?.company !== undefined ? overrides.company : companyFilter;
      const location = overrides?.location !== undefined ? overrides.location : locationFilter;
      const connected = overrides?.connected !== undefined ? overrides.connected : connectedOnly;
      const withMessages = overrides?.withMessages !== undefined ? overrides.withMessages : withMessagesOnly;
      const full = overrides?.fullOnly !== undefined ? overrides.fullOnly : fullOnly;
      const mine = overrides?.myPosts !== undefined ? overrides.myPosts : myPostsOnly;

      const sp = new URLSearchParams();
      if (q.trim()) sp.set("q", q.trim());
      if (type) sp.set("type", type);
      if (sort && sort !== "relevance") sp.set("sort", sort);
      if (date && date !== "any") sp.set("date", date);
      if (company) sp.set("company", company);
      if (location) sp.set("location", location);
      if (connected) sp.set("connected", "1");
      if (withMessages) sp.set("messaged", "1");
      if (full) sp.set("full", "1");
      if (mine) sp.set("mine", "1");
      const qs = sp.toString();
      return qs ? `#/search?${qs}` : "#/search";
    },
    [
      queryInput,
      typeFilter,
      sortBy,
      dateRange,
      companyFilter,
      locationFilter,
      connectedOnly,
      withMessagesOnly,
      fullOnly,
      myPostsOnly,
    ],
  );

  const hasAnyActiveFilter = Boolean(
    queryInput.trim() ||
      typeFilter ||
      (dateRange && dateRange !== "any") ||
      companyFilter ||
      locationFilter ||
      connectedOnly ||
      withMessagesOnly ||
      fullOnly ||
      myPostsOnly,
  );

  const executeSearch = useCallback(
    async (offsetVal = 0, append = false) => {
      if (!api.isSignedIn()) return;
      if (!hasAnyActiveFilter) {
        setData(null);
        setItems([]);
        setLoading(false);
        return;
      }
      const seq = ++seqRef.current;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setErr("");
      try {
        const res = await api.read<GlobalSearchResponse>("search.global", {
          query: queryInput.trim(),
          type: typeFilter,
          sort: sortBy,
          date_range: dateRange,
          company: companyFilter,
          location: locationFilter,
          connected_only: connectedOnly,
          with_messages: withMessagesOnly,
          full_only: fullOnly,
          my_posts_only: myPostsOnly,
          limit: 30,
          offset: offsetVal,
        });
        if (seq !== seqRef.current) return;
        setData(res);
        setItems((prev) => (append ? [...prev, ...(res.items || [])] : res.items || []));
        if (!append && queryInput.trim().length >= 2) {
          setRecentSearches(saveRecentSearch(queryInput.trim()));
        }
      } catch (e) {
        if (seq !== seqRef.current) return;
        setErr(errorMessage(e));
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [
      hasAnyActiveFilter,
      queryInput,
      typeFilter,
      sortBy,
      dateRange,
      companyFilter,
      locationFilter,
      connectedOnly,
      withMessagesOnly,
      fullOnly,
      myPostsOnly,
    ],
  );

  // Live debounced search + URL hash sync.
  useEffect(() => {
    const nextHash = buildHashForState();
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, "", nextHash);
    }
    const t = setTimeout(() => {
      void executeSearch(0, false);
    }, 180);
    return () => clearTimeout(t);
  }, [buildHashForState, executeSearch]);

  const clearAllFilters = () => {
    setTypeFilter("");
    setDateRange("any");
    setCompanyFilter("");
    setLocationFilter("");
    setConnectedOnly(false);
    setWithMessagesOnly(false);
    setFullOnly(false);
    setMyPostsOnly(false);
    setSortBy("relevance");
  };

  const openHitPrimary = (hit: GlobalSearchHit) => {
    if (hit.type === "profile" && hit.profile_id) {
      onOpenProfile(hit.profile_id);
      return;
    }
    if (hit.type === "company" && hit.org_id) {
      onOpenCompany(hit.org_id);
      return;
    }
    if (hit.type === "message" && hit.conversation_id) {
      onOpenConversation(hit.conversation_id, hit.id);
      return;
    }
    if ((hit.type === "post" || hit.type === "comment") && hit.tracked_id) {
      onOpenTracked(hit.tracked_id);
      return;
    }
    if (hit.type === "post" && hit.post_id) {
      onOpenPost(hit.post_id);
      return;
    }
    if (hit.type === "comment" && hit.post_id) {
      onOpenPost(hit.post_id);
      return;
    }
    if (hit.profile_id) {
      onOpenProfile(hit.profile_id);
      return;
    }
    onNavigateHash(hit.pulse_href || "#/search");
  };

  const insertOperator = (snippet: string) => {
    const trimmed = queryInput.trim();
    const next = trimmed ? `${trimmed} ${snippet}` : snippet;
    setQueryInput(next);
    inputRef.current?.focus();
  };

  const copySearchLink = async () => {
    try {
      const abs = `${window.location.origin}${window.location.pathname}${buildHashForState()}`;
      await navigator.clipboard.writeText(abs);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // ignore
    }
  };

  const facets = data?.facets;
  const totalAcrossTypes = (facets?.types || []).reduce((acc, b) => acc + b.count, 0);
  const highlightTerms = data?.highlight_terms || [];

  const activeChips: Array<{ label: string; onClear: () => void }> = [];
  if (typeFilter) activeChips.push({ label: `Type: ${typeLabel(typeFilter)}`, onClear: () => setTypeFilter("") });
  if (companyFilter) activeChips.push({ label: `Company: ${companyFilter}`, onClear: () => setCompanyFilter("") });
  if (locationFilter) activeChips.push({ label: `Location: ${locationFilter}`, onClear: () => setLocationFilter("") });
  if (dateRange && dateRange !== "any") {
    const dl: Record<string, string> = { "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", "365d": "Last year" };
    activeChips.push({ label: `Date: ${dl[dateRange] || dateRange}`, onClear: () => setDateRange("any") });
  }
  if (connectedOnly) activeChips.push({ label: "1st-degree", onClear: () => setConnectedOnly(false) });
  if (withMessagesOnly) activeChips.push({ label: "With chat history", onClear: () => setWithMessagesOnly(false) });
  if (fullOnly) activeChips.push({ label: "Full profile", onClear: () => setFullOnly(false) });
  if (myPostsOnly) activeChips.push({ label: "My posts", onClear: () => setMyPostsOnly(false) });

  return (
    <div className="space-y-4">
      <PageExplainer id={helpIds.page("search")} topic="search" />

      {/* Main Search Bar + Syntax Helpers */}
      <div className="pc-card p-4 space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeSearch(0, false);
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-[var(--pc-text-muted)] pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              ref={inputRef}
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder='Search everything… e.g. "AI agent" company:Talon location:Berlin -recruiter'
              aria-label="Global search"
              className="pc-input !pl-9 !pr-9 w-full text-sm"
            />
            {queryInput && (
              <button
                type="button"
                aria-label="Clear search query"
                onClick={() => setQueryInput("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label="Sort results"
              className="pc-select text-xs h-9"
            >
              <option value="relevance">Sort: Relevance</option>
              <option value="newest">Sort: Newest</option>
              <option value="popular">Sort: Most popular</option>
            </select>
            <button type="submit" className="pc-btn pc-btn--primary pc-btn--sm h-9 px-4">
              Search
            </button>
            <button
              type="button"
              onClick={() => void copySearchLink()}
              title="Copy shareable Pulse link for this search"
              className="pc-btn pc-btn--secondary pc-btn--sm h-9"
            >
              {copiedLink ? <Check className="h-3.5 w-3.5 text-[var(--pc-accent)]" /> : <Link2 className="h-3.5 w-3.5" />}
              <span className="hidden md:inline">{copiedLink ? "Copied" : "Link"}</span>
            </button>
          </div>
        </form>

        {/* Search engine operator chips */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--pc-text-muted)]">
          <span className="font-medium mr-0.5">Operators:</span>
          {[
            { label: '"exact phrase"', insert: '""' },
            { label: "-exclude", insert: "-" },
            { label: "company:", insert: "company:" },
            { label: "location:", insert: "location:" },
            { label: "type:message", insert: "type:message" },
            { label: "is:connected", insert: "is:connected" },
          ].map((op) => (
            <button
              key={op.label}
              type="button"
              onClick={() => insertOperator(op.insert)}
              className="font-mono px-2 py-0.5 rounded-md border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 hover:border-[var(--pc-accent)] text-[var(--pc-text)] cursor-pointer transition-colors"
            >
              {op.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setMobileFacetsOpen((v) => !v)}
            className="lg:hidden ml-auto pc-btn pc-btn--secondary pc-btn--sm text-xs"
          >
            <Filter className="h-3.5 w-3.5" />
            Facets
          </button>
        </div>

        {/* Entity-Type Facet Bar */}
        {hasAnyActiveFilter && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--pc-border)]">
            <button
              type="button"
              onClick={() => setTypeFilter("")}
              className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors cursor-pointer ${
                typeFilter === ""
                  ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                  : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
              }`}
            >
              All ({totalAcrossTypes.toLocaleString()})
            </button>
            {(facets?.types || []).map((b) => {
              const active = typeFilter === b.value;
              return (
                <button
                  key={b.value}
                  type="button"
                  onClick={() => setTypeFilter(active ? "" : b.value)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                      : b.count === 0
                        ? "bg-[var(--pc-surface)] text-[var(--pc-text-muted)] border-[var(--pc-border)] opacity-60 hover:opacity-100"
                        : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
                  }`}
                >
                  {b.label} ({b.count.toLocaleString()})
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Empty initial state: recent searches + quick starter queries */}
      {!hasAnyActiveFilter && (
        <div className="pc-card p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">Search across your entire LinkedIn archive</h2>
            <p className="text-xs text-[var(--pc-text-muted)] m-0">
              Ranks results across Profiles, Companies, Messages, Posts, Comments, Notifications, and Catch Up with live facets, date ranges, and highlighted snippets.
            </p>
          </div>
          {recentSearches.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--pc-text-muted)] flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" />
                Recent searches
              </div>
              <div className="flex flex-wrap gap-2">
                {recentSearches.map((rs) => (
                  <button
                    key={rs}
                    type="button"
                    onClick={() => setQueryInput(rs)}
                    className="pc-chip pc-chip--neutral hover:border-[var(--pc-accent)] cursor-pointer text-xs"
                  >
                    {rs}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--pc-text-muted)]">Try searching</div>
            <div className="flex flex-wrap gap-2">
              {[
                "founder location:berlin",
                "is:connected is:messaged",
                "type:company AI",
                "type:message demo",
                "type:catchup anniversary",
              ].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setQueryInput(sample)}
                  className="font-mono text-xs px-2.5 py-1 rounded-lg border border-[var(--pc-border)] hover:border-[var(--pc-accent)] bg-[var(--pc-surface-subtle)]/50 text-[var(--pc-text)] cursor-pointer"
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {err && <div className="pc-card p-4 text-sm text-red-600">{err}</div>}

      {/* Faceted Search Workspace */}
      {hasAnyActiveFilter && (
        <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-4 items-start">
          {/* Left Facets Sidebar */}
          <aside
            className={`${mobileFacetsOpen ? "block" : "hidden"} lg:block pc-card p-4 space-y-5 lg:sticky lg:top-16`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--pc-text-muted)]">
                Facets &amp; Filters
              </span>
              {activeChips.length > 0 && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="text-xs text-[var(--pc-accent)] hover:underline cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>

            {/* Date range facet */}
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[var(--pc-text)] flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-[var(--pc-text-muted)]" />
                Timeframe
              </div>
              <div className="space-y-1">
                {[
                  { id: "any", label: "Any time", count: undefined },
                  { id: "7d", label: "Last 7 days", count: facets?.dates?.["7d"] },
                  { id: "30d", label: "Last 30 days", count: facets?.dates?.["30d"] },
                  { id: "90d", label: "Last 90 days", count: facets?.dates?.["90d"] },
                  { id: "365d", label: "Last year", count: facets?.dates?.["365d"] },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDateRange(opt.id)}
                    className={`w-full flex items-center justify-between text-xs px-2 py-1 rounded-md cursor-pointer transition-colors ${
                      dateRange === opt.id
                        ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                        : "text-[var(--pc-text)] hover:bg-[var(--pc-surface-subtle)]"
                    }`}
                  >
                    <span>{opt.label}</span>
                    {typeof opt.count === "number" && (
                      <span className="text-[11px] tabular-nums opacity-75">{opt.count}</span>
                    )}
                  </button>
                ))}
              </div>
            </div>

            {/* Attribute filters */}
            <div className="space-y-1.5 pt-3 border-t border-[var(--pc-border)]">
              <div className="text-xs font-semibold text-[var(--pc-text)]">Attributes</div>
              {[
                {
                  label: "1st-degree connections",
                  checked: connectedOnly,
                  toggle: () => setConnectedOnly((v) => !v),
                  count: facets?.attributes?.connected,
                },
                {
                  label: "With chat history",
                  checked: withMessagesOnly,
                  toggle: () => setWithMessagesOnly((v) => !v),
                  count: facets?.attributes?.with_messages,
                },
                {
                  label: "Full profile captured",
                  checked: fullOnly,
                  toggle: () => setFullOnly((v) => !v),
                  count: facets?.attributes?.full_profile,
                },
                {
                  label: "My posts only",
                  checked: myPostsOnly,
                  toggle: () => setMyPostsOnly((v) => !v),
                  count: facets?.attributes?.my_posts,
                },
              ].map((attr) => (
                <label
                  key={attr.label}
                  className="flex items-center justify-between gap-2 text-xs text-[var(--pc-text)] py-1 px-1 rounded hover:bg-[var(--pc-surface-subtle)] cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={attr.checked}
                      onChange={attr.toggle}
                      className="accent-[var(--pc-accent)]"
                    />
                    <span className="truncate">{attr.label}</span>
                  </span>
                  {typeof attr.count === "number" && (
                    <span className="text-[11px] text-[var(--pc-text-muted)] tabular-nums">{attr.count}</span>
                  )}
                </label>
              ))}
            </div>

            {/* Company facets */}
            {facets && facets.companies.length > 0 && (
              <div className="space-y-1.5 pt-3 border-t border-[var(--pc-border)]">
                <div className="text-xs font-semibold text-[var(--pc-text)] flex items-center gap-1.5">
                  <Building2 className="h-3.5 w-3.5 text-[var(--pc-text-muted)]" />
                  Companies
                </div>
                <div className="space-y-0.5 max-h-52 overflow-y-auto">
                  {facets.companies.map((c) => {
                    const active = companyFilter.toLowerCase() === c.value.toLowerCase();
                    return (
                      <button
                        key={c.value}
                        type="button"
                        onClick={() => setCompanyFilter(active ? "" : c.value)}
                        className={`w-full flex items-center justify-between gap-2 text-xs px-2 py-1 rounded-md cursor-pointer transition-colors ${
                          active
                            ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                            : "text-[var(--pc-text)] hover:bg-[var(--pc-surface-subtle)]"
                        }`}
                      >
                        <span className="truncate text-left">{c.label}</span>
                        <span className="text-[11px] tabular-nums opacity-75 shrink-0">{c.count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Location facets */}
            {facets && facets.locations.length > 0 && (
              <div className="space-y-1.5 pt-3 border-t border-[var(--pc-border)]">
                <div className="text-xs font-semibold text-[var(--pc-text)] flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-[var(--pc-text-muted)]" />
                  Locations
                </div>
                <div className="space-y-0.5 max-h-44 overflow-y-auto">
                  {facets.locations.map((loc) => {
                    const active = locationFilter.toLowerCase() === loc.value.toLowerCase();
                    return (
                      <button
                        key={loc.value}
                        type="button"
                        onClick={() => setLocationFilter(active ? "" : loc.value)}
                        className={`w-full flex items-center justify-between gap-2 text-xs px-2 py-1 rounded-md cursor-pointer transition-colors ${
                          active
                            ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                            : "text-[var(--pc-text)] hover:bg-[var(--pc-surface-subtle)]"
                        }`}
                      >
                        <span className="truncate text-left">{loc.label}</span>
                        <span className="text-[11px] tabular-nums opacity-75 shrink-0">{loc.count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </aside>

          {/* Right Results Column */}
          <section className="space-y-3 min-w-0">
            {/* Result meta bar + active chips */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--pc-text-muted)] px-1">
              <div>
                {loading ? (
                  <span>Searching archive…</span>
                ) : data ? (
                  <span>
                    Found <strong className="text-[var(--pc-text)]">{data.total.toLocaleString()}</strong> result
                    {data.total === 1 ? "" : "s"} in <strong className="text-[var(--pc-text)]">{data.took_ms} ms</strong>
                  </span>
                ) : null}
              </div>
              {activeChips.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeChips.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={chip.onClear}
                      className="pc-chip pc-chip--accent text-[11px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      {chip.label}
                      <X className="h-3 w-3" />
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="text-[11px] text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] underline cursor-pointer ml-1"
                  >
                    Clear all
                  </button>
                </div>
              )}
            </div>

            {/* Results list */}
            <div className="pc-card divide-y divide-[var(--pc-border)] overflow-hidden">
              {items.map((hit) => (
                <article
                  key={`${hit.type}:${hit.id}`}
                  onClick={() => openHitPrimary(hit)}
                  className="p-4 hover:bg-[var(--pc-surface-subtle)]/45 transition-colors cursor-pointer flex items-start gap-3.5"
                >
                  {/* Visual icon / avatar / logo */}
                  <div className="shrink-0 pt-0.5">
                    {hit.type === "company" && hit.logo_data ? (
                      <img
                        src={hit.logo_data}
                        alt={hit.title}
                        className="h-10 w-10 rounded-lg object-cover border border-[var(--pc-border)] bg-white"
                      />
                    ) : hit.avatar_data ? (
                      <img
                        src={hit.avatar_data}
                        alt={hit.title}
                        className="h-10 w-10 rounded-full object-cover border border-[var(--pc-border)]"
                      />
                    ) : hit.type === "profile" || hit.type === "company" ? (
                      <div
                        className={`h-10 w-10 ${hit.type === "company" ? "rounded-lg" : "rounded-full"} bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] flex items-center justify-center text-xs font-bold border border-[var(--pc-border)]`}
                      >
                        {initialsOf(hit.title)}
                      </div>
                    ) : (
                      <div className="h-10 w-10 rounded-full bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] flex items-center justify-center">
                        <TypeIcon type={hit.type} />
                      </div>
                    )}
                  </div>

                  {/* Hit content */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="pc-chip pc-chip--neutral text-[10px] uppercase tracking-wider">
                        {typeLabel(hit.type)}
                      </span>
                      <a
                        href={hit.pulse_href}
                        onClick={(e) => {
                          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                            e.preventDefault();
                            e.stopPropagation();
                            openHitPrimary(hit);
                          }
                        }}
                        className="font-semibold text-sm text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline"
                      >
                        <HighlightedText text={hit.title} terms={highlightTerms} />
                      </a>
                      {(hit.badges || []).slice(0, 3).map((b) => (
                        <span key={b} className="pc-chip pc-chip--accent text-[10px]">
                          {b}
                        </span>
                      ))}
                      {hit.timestamp && (
                        <span className="ml-auto text-[11px] text-[var(--pc-text-muted)] shrink-0">
                          {formatSearchTime(hit.timestamp)}
                        </span>
                      )}
                    </div>

                    {hit.subtitle && (
                      <div className="text-xs text-[var(--pc-text-muted)] line-clamp-1">
                        <HighlightedText text={hit.subtitle} terms={highlightTerms} />
                      </div>
                    )}

                    {hit.snippet && hit.snippet !== hit.subtitle && (
                      <p className="text-[13px] text-[var(--pc-text)]/90 leading-relaxed m-0 line-clamp-3">
                        <HighlightedText text={hit.snippet} terms={highlightTerms} />
                      </p>
                    )}

                    {/* Metadata + Deep links row */}
                    <div
                      className="flex flex-wrap items-center gap-2 pt-1.5 text-[11px] text-[var(--pc-text-muted)]"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {hit.company && hit.type !== "company" && (
                        <button
                          type="button"
                          onClick={() => setCompanyFilter(hit.company || "")}
                          className="inline-flex items-center gap-1 hover:text-[var(--pc-accent)] cursor-pointer"
                        >
                          <Building2 className="h-3 w-3" />
                          <HighlightedText text={hit.company} terms={highlightTerms} />
                        </button>
                      )}
                      {hit.location && (
                        <button
                          type="button"
                          onClick={() => setLocationFilter(hit.location || "")}
                          className="inline-flex items-center gap-1 hover:text-[var(--pc-accent)] cursor-pointer"
                        >
                          <MapPin className="h-3 w-3" />
                          <HighlightedText text={hit.location} terms={highlightTerms} />
                        </button>
                      )}
                      {hit.matched_fields && hit.matched_fields.length > 0 && (
                        <span className="opacity-75">
                          matched: {hit.matched_fields.join(", ")}
                        </span>
                      )}
                      <div className="ml-auto flex flex-wrap items-center gap-1.5">
                        {hit.profile_id && hit.type !== "profile" && (
                          <button
                            type="button"
                            onClick={() => onOpenProfile(hit.profile_id!)}
                            className="pc-btn pc-btn--ghost pc-btn--sm text-[11px]"
                          >
                            Profile
                          </button>
                        )}
                        {hit.conversation_id && (
                          <button
                            type="button"
                            onClick={() => onOpenConversation(hit.conversation_id!, hit.type === "message" ? hit.id : undefined)}
                            className="pc-btn pc-btn--secondary pc-btn--sm text-[11px]"
                          >
                            {hit.type === "message" ? "Jump to Message" : "Open Chat"}
                          </button>
                        )}
                        {hit.org_id && hit.type !== "company" && (
                          <button
                            type="button"
                            onClick={() => onOpenCompany(hit.org_id!)}
                            className="pc-btn pc-btn--ghost pc-btn--sm text-[11px]"
                          >
                            Company
                          </button>
                        )}
                        {hit.linkedin_url && (
                          <a
                            href={hit.linkedin_url}
                            target="_blank"
                            rel="noreferrer"
                            className="pc-btn pc-btn--ghost pc-btn--sm text-[11px] no-underline"
                          >
                            LinkedIn <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              ))}

              {!loading && items.length === 0 && (
                <div className="p-10 text-center space-y-2">
                  <div className="text-sm font-medium text-[var(--pc-text)]">No matching results</div>
                  <p className="text-xs text-[var(--pc-text-muted)] m-0">
                    Try broadening your query, removing a facet filter, or searching across All types.
                  </p>
                  {activeChips.length > 0 && (
                    <button
                      type="button"
                      onClick={clearAllFilters}
                      className="pc-btn pc-btn--secondary pc-btn--sm mt-2"
                    >
                      Clear all filters
                    </button>
                  )}
                </div>
              )}
            </div>

            {data?.has_more && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void executeSearch(items.length, true)}
                  className="pc-btn pc-btn--secondary"
                >
                  {loadingMore
                    ? "Loading more…"
                    : `Load more (${Math.max(0, data.total - items.length).toLocaleString()} remaining)`}
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
