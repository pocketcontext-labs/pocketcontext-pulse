import PocketBase, { BaseAuthStore, LocalAuthStore, type RecordAuthResponse } from "pocketbase";
import { retryReadFetch, type ExtensionSetupInfo } from "./kit";

export const sessionKey = "pocketcontext.pulse.reader.auth";
export const ACCOUNT_EMAIL = "account@local.invalid";

function makeAuthStore(): BaseAuthStore {
  try {
    const k = `${sessionKey}.probe`;
    window.localStorage.setItem(k, "1");
    window.localStorage.removeItem(k);
    return new LocalAuthStore(sessionKey);
  } catch {
    return new BaseAuthStore();
  }
}

const authStore = makeAuthStore();
if (authStore.record?.collectionName !== "users" || !authStore.isValid) {
  authStore.clear();
}

export const pb = new PocketBase(
  typeof window === "undefined" ? "http://localhost" : window.location.origin,
  authStore,
);
pb.autoCancellation(false);

export type AuthMode = "password" | "email";

export interface AuthModeInfo {
  mode: AuthMode;
  identitySignIn: boolean;
  codeOnly: boolean;
}

export interface ProfileRecord {
  id: string;
  natural_key: string;
  member_urn: string;
  public_id: string;
  profile_url: string;
  full_name: string;
  headline: string;
  location: string;
  current_company: string;
  current_title: string;
  about: string;
  industry: string;
  email: string;
  follower_count: number;
  connection_degree: string;
  avatar_url?: string;
  avatar_data?: string;
  detail_level: string;
  notes: string;
  first_seen_at: string;
  last_seen_at: string;
  created?: string;
  connected_at?: string;
  is_connected?: boolean;
  messages_count?: number;
  last_message_at?: string;
  posts_count?: number;
  comments_count?: number;
  notifications_count?: number;
  engagements_count?: number;
  last_engagement_at?: string;
  latest_conversation_id?: string;
}

export interface ProfileExperienceRow {
  id: string;
  profile_id: string;
  organization_id?: string;
  title: string;
  company_name: string;
  company_slug?: string;
  company_url?: string;
  company_logo_data?: string;
  employment_type?: string;
  date_range?: string;
  duration?: string;
  location?: string;
  description?: string;
  skills?: string[];
  is_current?: boolean;
  sort_order?: number;
}

export interface OrganizationRow {
  id: string;
  natural_key?: string;
  org_urn?: string;
  slug?: string;
  name: string;
  industry?: string;
  tagline?: string;
  website?: string;
  org_url?: string;
  logo_url?: string;
  logo_data?: string;
  first_seen_at?: string;
  last_seen_at?: string;
  people_count: number;
  current_people_count: number;
  connections_count: number;
}

export interface OrganizationsSummary {
  total: number;
  with_people: number;
  with_current: number;
  with_connections: number;
}

export interface OrganizationPersonRow {
  experience_id: string;
  profile_id: string;
  title: string;
  employment_type?: string;
  date_range?: string;
  duration?: string;
  location?: string;
  description?: string;
  skills?: string[];
  is_current: boolean;
  full_name: string;
  public_id?: string;
  profile_url?: string;
  headline?: string;
  profile_location?: string;
  connection_degree?: string;
  is_connected: boolean;
  detail_level?: string;
  avatar_data?: string;
  messages_count?: number;
  last_engagement_at?: string;
  latest_conversation_id?: string;
}

export interface OrganizationDetail {
  organization: OrganizationRow;
  people: OrganizationPersonRow[];
  posts: PostRecord[];
  stats: {
    unique_people: number;
    current_roles: number;
    past_roles: number;
    connections: number;
  };
}

export interface ProfilesSummary {
  total: number;
  full: number;
  card: number;
  ref: number;
  with_messages: number;
  with_engagement: number;
  connected: number;
}

export interface ProfileSuggestion {
  id: string;
  public_id: string;
  full_name: string;
  headline: string;
  current_company: string;
  location: string;
  detail_level: string;
  connection_degree: string;
  is_connected: boolean;
  avatar_url?: string;
  avatar_data?: string;
  messages_count?: number;
  last_engagement_at?: string;
}

export interface ConnectionRow {
  id: string;
  profile_id: string;
  public_id?: string;
  member_urn?: string;
  connected_at: string;
  connected_precision?: string;
  source: string;
  status: string;
  notes: string;
  first_seen_at?: string;
  last_seen_at?: string;
  full_name: string;
  headline: string;
  current_company: string;
  current_title: string;
  location: string;
  industry?: string;
  profile_url: string;
  email: string;
  follower_count?: number;
  connection_degree?: string;
  detail_level?: string;
  avatar_url?: string;
  avatar_data?: string;
  messages_count?: number;
  last_message_at?: string;
  posts_count?: number;
  comments_count?: number;
  notifications_count?: number;
  engagements_count?: number;
  last_engagement_at?: string;
  latest_conversation_id?: string;
}

export interface ConnectionsSummary {
  total: number;
  full: number;
  card: number;
  ref: number;
  with_messages: number;
  with_engagement: number;
  with_email: number;
  from_extension: number;
  from_csv: number;
}

export interface FollowRow {
  id: string;
  profile_id: string;
  direction: "follower" | "following";
  is_mutual: boolean;
  source: string;
  first_seen_at: string;
  last_seen_at: string;
  public_id?: string;
  member_urn?: string;
  full_name: string;
  headline: string;
  current_company: string;
  current_title: string;
  location: string;
  industry?: string;
  profile_url: string;
  email: string;
  follower_count?: number;
  connection_degree?: string;
  is_connected?: boolean;
  detail_level?: string;
  avatar_url?: string;
  avatar_data?: string;
  messages_count?: number;
  last_message_at?: string;
  engagements_count?: number;
  last_engagement_at?: string;
  latest_conversation_id?: string;
}

export interface FollowsSummary {
  total: number;
  connected: number;
  not_connected: number;
  mutual: number;
  full: number;
  card: number;
  ref: number;
  with_messages: number;
  with_engagement: number;
}

export interface PostRecord {
  id: string;
  post_urn: string;
  author_profile_id: string;
  author_name: string;
  author_headline?: string;
  author_avatar_data?: string;
  author_profile_url?: string;
  author_public_id?: string;
  text: string;
  url: string;
  published_at: string;
  reactions_count: number;
  comments_count: number;
  reposts_count: number;
  impressions_count?: number;
  is_sponsored: boolean;
  is_mine?: boolean;
  analytics_updated_at?: string;
  source: string;
  last_seen_at: string;
}

export interface MyPostRow extends PostRecord {
  captured_comments: number;
  missing_comments: number;
  engagements_count: number;
  engagement_rate: number;
  is_tracked: boolean;
  tracked_id: string;
}

export interface MyPostsSummary {
  total_posts: number;
  total_impressions: number;
  total_reactions: number;
  total_comments: number;
  total_reposts: number;
  total_engagements: number;
  total_captured_comments: number;
  posts_missing_comments: number;
  last_analytics_at: string;
}

export interface MyPostsResponse {
  items: MyPostRow[];
  total: number;
  creator_posts_url: string;
  summary: MyPostsSummary;
}

export interface CommentRecord {
  id: string;
  post_id: string;
  parent_comment_id?: string;
  author_profile_id?: string;
  author_name: string;
  author_headline?: string;
  author_avatar_data?: string;
  author_profile_url?: string;
  text: string;
  published_at: string;
  reactions_count?: number;
}

export interface ThreadedComment extends CommentRecord {
  author_public_id?: string;
  author_connection_degree?: string;
  author_detail_level?: string;
  author_company?: string;
  author_title?: string;
  author_location?: string;
  is_post_author?: boolean;
  replies?: ThreadedComment[];
}

export interface TrackedPostRow {
  id: string;
  post_id: string;
  post_urn: string;
  url: string;
  title: string;
  notes: string;
  is_sponsored: boolean;
  priority_enrich: boolean;
  status: string;
  author_name?: string;
  author_profile_id?: string;
  author_avatar_data?: string;
  author_headline?: string;
  author_profile_url?: string;
  post_text?: string;
  reactions_count?: number;
  comments_count?: number;
  reposts_count?: number;
  published_at?: string;
  captured_comments: number;
  unique_commenters: number;
  enriched_commenters: number;
  created?: string;
  updated?: string;
}

export interface AudienceMember {
  profile_id: string;
  profile: Partial<ProfileRecord>;
  comments: CommentRecord[];
  comment_count: number;
  total_reactions: number;
  latest_at: string;
}

export interface TrackedPostDetail {
  tracked_post: TrackedPostRow | null;
  post: PostRecord;
  audience: AudienceMember[];
  threads?: ThreadedComment[];
  stats: {
    captured_comments: number;
    unique_commenters: number;
    enriched_commenters: number;
    to_enrich: number;
  };
}

export interface ConversationParticipant {
  id?: string;
  full_name: string;
  headline?: string;
  avatar_data?: string;
  profile_url?: string;
  is_me?: boolean;
}

export interface ConversationRecord {
  id: string;
  conversation_urn: string;
  title: string;
  display_title?: string;
  chat_type?: "dm" | "group";
  participant_names: string;
  participants?: ConversationParticipant[];
  avatar_data?: string;
  counterparty_profile_id?: string;
  counterparty_headline?: string;
  counterparty_profile_url?: string;
  linkedin_url?: string;
  last_message_at: string;
  last_message_preview: string;
  last_sender_name?: string;
  last_message_is_from_me?: boolean;
  message_count: number;
  notes?: string;
}

export interface MessageRecord {
  id: string;
  conversation_id: string;
  sender_profile_id?: string;
  sender_name: string;
  sender_avatar_data?: string;
  sender_headline?: string;
  body: string;
  sent_at: string;
  is_from_me: boolean;
  source: string;
}

export interface NotificationRecord {
  id: string;
  kind: string;
  actor_profile_id?: string;
  actor_name: string;
  actor_public_id?: string;
  actor_profile_url?: string;
  actor_headline?: string;
  actor_avatar_url?: string;
  actor_avatar_data?: string;
  text: string;
  target_url: string;
  target_post_id?: string;
  target_tracked_id?: string;
  occurred_at: string;
  last_seen_at?: string;
}

export interface CatchupEventRow {
  id: string;
  profile_id?: string;
  person_name: string;
  person_public_id?: string;
  person_profile_url?: string;
  person_headline?: string;
  person_current_company?: string;
  person_location?: string;
  person_avatar_data?: string;
  person_avatar_url?: string;
  person_detail_level?: string;
  messages_count?: number;
  last_engagement_at?: string;
  category: "job_change" | "birthday" | "work_anniversary" | "education" | "other";
  headline: string;
  company_name?: string;
  organization_id?: string;
  org_logo_data?: string;
  suggested_message?: string;
  event_date?: string;
  reactions_count?: number;
  comments_count?: number;
  target_url?: string;
  latest_conversation_id?: string;
  last_message_at?: string;
  last_message_preview?: string;
  first_seen_at?: string;
  last_seen_at?: string;
}

export interface CatchupSummary {
  total: number;
  job_change: number;
  birthday: number;
  work_anniversary: number;
  education: number;
  never_messaged: number;
}

export interface GlobalSearchHit {
  id: string;
  type: "profile" | "company" | "message" | "post" | "comment" | "notification" | "catchup" | string;
  title: string;
  subtitle?: string;
  snippet?: string;
  matched_fields?: string[];
  score: number;
  timestamp?: string;
  popularity?: number;
  avatar_data?: string;
  avatar_url?: string;
  logo_data?: string;
  company?: string;
  location?: string;
  profile_id?: string;
  org_id?: string;
  conversation_id?: string;
  post_id?: string;
  tracked_id?: string;
  linkedin_url?: string;
  pulse_href: string;
  badges?: string[];
}

export interface SearchFacetBucket {
  value: string;
  label: string;
  count: number;
}

export interface GlobalSearchResponse {
  query: string;
  highlight_terms: string[];
  items: GlobalSearchHit[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
  took_ms: number;
  facets: {
    types: SearchFacetBucket[];
    companies: SearchFacetBucket[];
    locations: SearchFacetBucket[];
    attributes: Record<string, number>;
    dates: Record<string, number>;
  };
}

export interface IngestRunRecord {
  id: string;
  source: string;
  surface: string;
  items_received: number;
  items_upserted: number;
  items_skipped: number;
  page_url: string;
  created: string;
}

export interface IngestTokenMeta {
  id: string;
  label: string;
  token_prefix: string;
  last_used_at: string;
  revoked_at: string;
  created: string;
}

export interface SearchResultItem {
  id: string;
  excerpt?: string;
  snippet?: string;
  score?: number;
}

export interface SearchResponse {
  query?: string;
  generation: string;
  hits?: SearchResultItem[];
  results?: SearchResultItem[];
  hasMore: boolean;
}

export interface PortableRestoreResult {
  ok: boolean;
  app: string;
  version?: string;
  format: string;
  created_at?: string;
  total_rows: number;
  tables: Record<string, number>;
}

export interface WorkspaceInfo {
  app?: string;
  display_name?: string;
  version?: string;
  commit?: string;
  drop_domain?: string;
  drop_app_manage_url?: string;
  drop_app_support_url?: string;
  mcp_redirect_exceptions?: string[];
  counts?: Record<string, number>;
  read_ops?: string[];
  write_ops?: string[];
  extension?: ExtensionSetupInfo;
  portable_backup?: {
    format: string;
    backup_path: string;
    restore_path: string;
    max_bytes: number;
  };
}

export function errorMessage(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { response?: { message?: string }; message?: string };
    if (e.response?.message) return e.response.message;
    if (e.message) return e.message;
  }
  return "Request failed";
}

function saveAuth(auth: RecordAuthResponse) {
  pb.authStore.save(auth.token, auth.record);
}

export const api = {
  isSignedIn(): boolean {
    return pb.authStore.isValid && pb.authStore.record?.collectionName === "users";
  },
  signOut(): void {
    pb.authStore.clear();
  },
  onAuthChange(cb: () => void): () => void {
    return pb.authStore.onChange(() => cb());
  },
  async loginMode(): Promise<AuthModeInfo> {
    const res = await pb.send<{ mode?: string; identitySignIn?: boolean; codeOnly?: boolean }>(
      "/api/bundle/auth-mode",
      { method: "GET", fetch: (url, config) => retryReadFetch(url, config) },
    );
    return {
      mode: res.mode === "email" ? "email" : "password",
      identitySignIn: Boolean(res.identitySignIn),
      codeOnly: Boolean(res.codeOnly),
    };
  },
  async loginPassword(password: string): Promise<void> {
    const res = await pb.collection("users").authWithPassword(ACCOUNT_EMAIL, password);
    saveAuth(res);
  },
  async loginCode(code: string): Promise<void> {
    const res = await pb.send<RecordAuthResponse>("/api/bundle/redeem", {
      method: "POST",
      body: { code: code.trim() },
    });
    saveAuth(res);
  },
  async requestEmailLogin(email: string): Promise<string> {
    const res = await pb.send<{ otpId: string }>("/api/collections/users/request-otp", {
      method: "POST",
      body: { email: email.trim() },
    });
    return res.otpId;
  },
  async loginEmailCode(otpId: string, code: string): Promise<void> {
    const res = await pb.send<RecordAuthResponse>("/api/collections/users/auth-with-otp-code", {
      method: "POST",
      body: { otpId, code: code.trim() },
    });
    saveAuth(res);
  },
  async loginEmailLink(otpId: string, password: string): Promise<void> {
    const res = await pb.collection("users").authWithOTP(otpId, password);
    saveAuth(res);
  },
  async loginWithDrop(code: string, state: string): Promise<void> {
    const res = await pb.send<RecordAuthResponse>("/api/drop/sign-in", {
      method: "POST",
      body: { code, state },
    });
    saveAuth(res);
  },
  async read<T = unknown>(op: string, input: Record<string, unknown> = {}): Promise<T> {
    return pb.send<T>("/api/pulse/read", {
      method: "POST",
      headers: { "X-PC-Idempotent-Read": "1" },
      body: { op, input },
      fetch: (url, config) => retryReadFetch(url, config),
    });
  },
  async write<T = unknown>(op: string, input: Record<string, unknown> = {}): Promise<T> {
    return pb.send<T>("/api/pulse/write", {
      method: "POST",
      body: { op, input },
    });
  },
  async importCSV(kind: string, filename: string, csvText: string): Promise<{
    items_received: number;
    items_upserted: number;
    items_skipped: number;
    counts: Record<string, number>;
  }> {
    return pb.send("/api/pulse/import-csv", {
      method: "POST",
      body: { kind, filename, csv_text: csvText },
    });
  },
  async search(index: string, query: string, limit = 25): Promise<SearchResponse> {
    return pb.send<SearchResponse>("/api/context/search", {
      method: "POST",
      headers: { "X-PC-Idempotent-Read": "1" },
      body: { index, query, limit },
      fetch: (url, config) => retryReadFetch(url, config),
    });
  },
  async downloadPortableBackup(): Promise<void> {
    const token = pb.authStore.token;
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = token;
    }
    const res = await fetch("/api/pulse/portable-backup", {
      method: "GET",
      headers,
      credentials: "same-origin",
    });
    if (!res.ok) {
      let msg = `Backup download failed (${res.status})`;
      try {
        const body = (await res.json()) as { message?: string };
        if (body?.message) msg = body.message;
      } catch {
        // ignore non-JSON body
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const cd = res.headers.get("Content-Disposition") || "";
    const match = /filename="?([^";\r\n]+)"?/i.exec(cd);
    const filename =
      match?.[1]?.trim() || `pocketcontext-pulse-${new Date().toISOString().slice(0, 10)}.zip`;
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  },
  async downloadExtensionZip(filename?: string): Promise<void> {
    const token = pb.authStore.token;
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = token;
    }
    const res = await fetch("/api/pulse/extension.zip", {
      method: "GET",
      headers,
      credentials: "same-origin",
    });
    if (!res.ok) {
      let msg = `Extension download failed (${res.status})`;
      try {
        const body = (await res.json()) as { message?: string };
        if (body?.message) msg = body.message;
      } catch {
        // ignore non-JSON body
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const cd = res.headers.get("Content-Disposition") || "";
    const match = /filename="?([^";\r\n]+)"?/i.exec(cd);
    const outName = match?.[1]?.trim() || filename?.trim() || "pocketcontext-pulse-extension.zip";
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = outName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  },
  async restorePortableBackup(file: File): Promise<PortableRestoreResult> {
    const form = new FormData();
    form.append("file", file, file.name);
    const token = pb.authStore.token;
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = token;
    }
    const res = await fetch("/api/pulse/portable-restore", {
      method: "POST",
      headers,
      body: form,
      credentials: "same-origin",
    });
    const data = (await res.json().catch(() => null)) as
      | (PortableRestoreResult & { message?: string })
      | null;
    if (!res.ok) {
      throw new Error(data?.message || `Backup restore failed (${res.status})`);
    }
    if (!data || !data.ok) {
      throw new Error("Unexpected response from backup restore.");
    }
    return data;
  },
};
