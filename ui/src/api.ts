import PocketBase, { BaseAuthStore, LocalAuthStore, type RecordAuthResponse } from "pocketbase";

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
  detail_level: string;
  notes: string;
  first_seen_at: string;
  last_seen_at: string;
}

export interface ConnectionRow {
  id: string;
  profile_id: string;
  public_id?: string;
  connected_at: string;
  source: string;
  status: string;
  notes: string;
  full_name: string;
  headline: string;
  current_company: string;
  current_title: string;
  location: string;
  profile_url: string;
  email: string;
}

export interface PostRecord {
  id: string;
  post_urn: string;
  author_profile_id: string;
  author_name: string;
  text: string;
  url: string;
  published_at: string;
  reactions_count: number;
  comments_count: number;
  reposts_count: number;
  is_sponsored: boolean;
  source: string;
  last_seen_at: string;
}

export interface CommentRecord {
  id: string;
  post_id: string;
  author_name: string;
  text: string;
  published_at: string;
}

export interface ConversationRecord {
  id: string;
  conversation_urn: string;
  title: string;
  participant_names: string;
  last_message_at: string;
  last_message_preview: string;
  message_count: number;
}

export interface MessageRecord {
  id: string;
  conversation_id: string;
  sender_name: string;
  body: string;
  sent_at: string;
  is_from_me: boolean;
  source: string;
}

export interface NotificationRecord {
  id: string;
  kind: string;
  actor_name: string;
  text: string;
  target_url: string;
  occurred_at: string;
  is_read: boolean;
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
      { method: "GET" },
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
      body: { op, input },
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
      body: { index, query, limit },
    });
  },
};
