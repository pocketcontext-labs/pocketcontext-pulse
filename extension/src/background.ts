// Manifest V3 Background Service Worker for PocketContext Pulse.
// Owns persistent queue (chrome.storage.local), local dedup ring buffer,
// Drop sleep/wake-friendly batching, exponential retry, passive diagnostics,
// and popup state API.

import { classifySurface, type CapturedVoyagerItem, type PulsePageDiag } from "./filter";
import { buildIngestHeaders, startDevHotReloadPolling } from "./kit";
import {
  defaultAutopilotConfig,
  defaultAutopilotState,
  filterUnattempted,
  isBlockedLinkedInURL,
  isRateLimitHTTPStatus,
  isSafeEnrichmentURL,
  pruneAttempted,
  sanitizeAutopilotConfig,
  selectedKindsList,
  type AttemptedMap,
  type AutopilotConfig,
  type AutopilotState,
  type EnrichmentItem,
  type EnrichmentKind,
} from "./autopilot";
import type {
  StructuredCatchupEvent,
  StructuredComment,
  StructuredConnection,
  StructuredConversation,
  StructuredFollow,
  StructuredMessage,
  StructuredNotification,
  StructuredOrganization,
  StructuredPost,
  StructuredProfile,
} from "./flagship";

export interface PulseConfig {
  serverUrl: string;
  ingestToken: string;
  enabled: boolean;
}

export interface PulseStats {
  dayKey: string;
  capturedToday: number;
  upsertedToday: number;
  lastSyncAt: string;
  lastError: string;
  backoffUntil: number;
  consecutiveFailures: number;
}

export interface PulseDiagnostics {
  contentBoots: number;
  injectedPings: number;
  bgCapturesReceived: number;
  bgDeduped: number;
  bgDisabledDrops: number;
  lastContentBootAt: string;
  lastContentPagePath: string;
  lastPageDiag: PulsePageDiag | null;
  pagesBySurface: Record<string, PulsePageDiag>;
}

export interface LastTrackedPost {
  id: string;
  post_id: string;
  url: string;
  title: string;
  pulseUrl: string;
  trackedAt: string;
  error?: string;
}

const STORAGE_CONFIG = "pulse_config";
const STORAGE_QUEUE = "pulse_queue";
const STORAGE_SEEN = "pulse_seen_hashes";
const STORAGE_STATS = "pulse_stats";
const STORAGE_DIAG = "pulse_diag";
const STORAGE_AUTOPILOT_CFG = "pulse_autopilot_config";
const STORAGE_AUTOPILOT_STATE = "pulse_autopilot_state";
const STORAGE_AUTOPILOT_ATTEMPTED = "pulse_autopilot_attempted";
const STORAGE_LAST_TRACKED = "pulse_last_tracked_post";

const MAX_QUEUE_ITEMS = 240;
const MAX_SEEN_HASHES = 600;
const BATCH_SIZE = 6;
const MAX_BATCH_BYTES = 450_000; // keep POST payloads lean to prevent memory spikes on compact Drop VMs
const FLUSH_ALARM = "pulse_periodic_flush";
const AUTOPILOT_STEP_ALARM = "pulse_autopilot_step";
const CONTEXT_MENU_TRACK_POST = "pulse_track_post";

let flushing = false;
let activeFlushPromise: Promise<{ ok: boolean; upserted: number; remaining: number; error?: string }> | null = null;
let manualSyncLock = false;
let activeManualSyncPromise: Promise<{ ok: boolean; upserted: number; remaining: number; batches: number; error?: string }> | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let enqueueChain: Promise<void> = Promise.resolve();
let diagChain: Promise<void> = Promise.resolve();
let autopilotStateChain: Promise<unknown> = Promise.resolve();
let autopilotStepPromise: Promise<void> | null = null;
let autopilotCancelEpoch = 0;
const avatarDataCache = new Map<string, string>();
const MAX_AVATAR_CACHE = 400;

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function fetchAndShrinkAvatarDetailed(rawUrl: string): Promise<{ dataUri: string; expired: boolean }> {
  const url = (rawUrl || "").trim();
  if (!url.startsWith("https://media.licdn.com/dms/image/")) return { dataUri: "", expired: false };
  const cached = avatarDataCache.get(url);
  if (cached !== undefined) return { dataUri: cached, expired: false };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const resp = await fetch(url, { signal: controller.signal, credentials: "omit" });
    if (resp.status === 403 || resp.status === 404 || resp.status === 410) {
      avatarDataCache.set(url, "");
      return { dataUri: "", expired: true };
    }
    if (!resp.ok) {
      return { dataUri: "", expired: false };
    }
    const blob = await resp.blob();
    if (!blob.size || blob.size > 4_000_000) {
      avatarDataCache.set(url, "");
      return { dataUri: "", expired: false };
    }
    let outBlob: Blob = blob;
    let mime = blob.type || "image/jpeg";
    if (typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined") {
      const bitmap = await createImageBitmap(blob);
      try {
        const size = 96;
        const canvas = new OffscreenCanvas(size, size);
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const side = Math.min(bitmap.width, bitmap.height);
          const sx = Math.floor((bitmap.width - side) / 2);
          const sy = Math.floor((bitmap.height - side) / 2);
          ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
          try {
            outBlob = await canvas.convertToBlob({ type: "image/webp", quality: 0.78 });
            mime = "image/webp";
          } catch {
            outBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
            mime = "image/jpeg";
          }
        }
      } finally {
        bitmap.close();
      }
    }
    if (mime !== "image/webp" && mime !== "image/jpeg" && mime !== "image/png") {
      avatarDataCache.set(url, "");
      return { dataUri: "", expired: false };
    }
    const buf = new Uint8Array(await outBlob.arrayBuffer());
    if (buf.length < 24 || buf.length > 34_000) {
      avatarDataCache.set(url, "");
      return { dataUri: "", expired: false };
    }
    const dataUri = `data:${mime};base64,${bytesToBase64(buf)}`;
    if (avatarDataCache.size >= MAX_AVATAR_CACHE) {
      const oldest = avatarDataCache.keys().next().value;
      if (oldest) avatarDataCache.delete(oldest);
    }
    avatarDataCache.set(url, dataUri);
    return { dataUri, expired: false };
  } catch {
    return { dataUri: "", expired: false };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAndShrinkAvatar(rawUrl: string): Promise<string> {
  const res = await fetchAndShrinkAvatarDetailed(rawUrl);
  return res.dataUri;
}

async function hydrateOrganizationLogos(orgs: StructuredOrganization[]): Promise<void> {
  const targets = orgs.filter((o) => o.logo_url && !o.logo_data).slice(0, 10);
  if (targets.length === 0) return;
  const concurrency = 4;
  let idx = 0;
  const worker = async () => {
    while (idx < targets.length) {
      const cur = targets[idx++];
      if (!cur.logo_url) continue;
      const dataUri = await fetchAndShrinkAvatar(cur.logo_url);
      if (dataUri) {
        cur.logo_data = dataUri;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));
}

async function hydrateProfileAvatars(profiles: StructuredProfile[]): Promise<void> {
  const targets = profiles.filter((p) => p.avatar_url && !p.avatar_data).slice(0, 12);
  if (targets.length === 0) return;
  const concurrency = 4;
  let idx = 0;
  const worker = async () => {
    while (idx < targets.length) {
      const cur = targets[idx++];
      if (!cur.avatar_url) continue;
      const dataUri = await fetchAndShrinkAvatar(cur.avatar_url);
      if (dataUri) {
        cur.avatar_data = dataUri;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));
}

async function backfillAvatarsFromServer(maxRounds = 4): Promise<{
  ok: boolean;
  updated: number;
  cleared: number;
  remaining: number;
  error?: string;
}> {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return { ok: false, updated: 0, cleared: 0, remaining: 0, error: "Configure Server URL and Ingest Token first." };
  }
  let totalUpdated = 0;
  let totalCleared = 0;
  let remaining = 0;

  for (let round = 0; round < maxRounds; round++) {
    const qResp = await fetch(`${cfg.serverUrl}/api/ingest/avatar-queue?limit=50`, {
      method: "GET",
      headers: buildIngestHeaders("X-Pulse-Ingest-Token", cfg.ingestToken),
    });
    if (!qResp.ok) {
      return {
        ok: false,
        updated: totalUpdated,
        cleared: totalCleared,
        remaining,
        error: `Avatar queue returned HTTP ${qResp.status}`,
      };
    }
    const qData = (await qResp.json()) as {
      items?: Array<{ profile_id?: string; org_id?: string; avatar_url: string }>;
      total_pending?: number;
    };
    const items = Array.isArray(qData.items) ? qData.items : [];
    remaining = Number(qData.total_pending || 0);
    if (items.length === 0) break;

    const payloadItems: Array<{ profile_id?: string; org_id?: string; avatar_data?: string; expired?: boolean }> = [];
    let idx = 0;
    const worker = async () => {
      while (idx < items.length) {
        const it = items[idx++];
        const idFields = it.org_id ? { org_id: it.org_id } : { profile_id: it.profile_id };
        const res = await fetchAndShrinkAvatarDetailed(it.avatar_url);
        if (res.dataUri) {
          payloadItems.push({ ...idFields, avatar_data: res.dataUri });
        } else if (res.expired) {
          payloadItems.push({ ...idFields, expired: true });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, items.length) }, () => worker()));

    if (payloadItems.length === 0) break;

    const pResp = await fetch(`${cfg.serverUrl}/api/ingest/avatars`, {
      method: "POST",
      headers: buildIngestHeaders("X-Pulse-Ingest-Token", cfg.ingestToken, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({ items: payloadItems }),
    });
    if (!pResp.ok) {
      return {
        ok: false,
        updated: totalUpdated,
        cleared: totalCleared,
        remaining,
        error: `Avatar upload returned HTTP ${pResp.status}`,
      };
    }
    const pData = (await pResp.json()) as { updated?: number; cleared?: number };
    totalUpdated += Number(pData.updated || 0);
    totalCleared += Number(pData.cleared || 0);
    remaining = Math.max(0, remaining - payloadItems.length);
    if (remaining === 0) break;
  }

  return { ok: true, updated: totalUpdated, cleared: totalCleared, remaining };
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function defaultConfig(): PulseConfig {
  return { serverUrl: "", ingestToken: "", enabled: true };
}

function defaultStats(): PulseStats {
  return {
    dayKey: todayKey(),
    capturedToday: 0,
    upsertedToday: 0,
    lastSyncAt: "",
    lastError: "",
    backoffUntil: 0,
    consecutiveFailures: 0,
  };
}

function defaultDiagnostics(): PulseDiagnostics {
  return {
    contentBoots: 0,
    injectedPings: 0,
    bgCapturesReceived: 0,
    bgDeduped: 0,
    bgDisabledDrops: 0,
    lastContentBootAt: "",
    lastContentPagePath: "",
    lastPageDiag: null,
    pagesBySurface: {},
  };
}

async function getConfig(): Promise<PulseConfig> {
  const res = await chrome.storage.local.get(STORAGE_CONFIG);
  return { ...defaultConfig(), ...(res[STORAGE_CONFIG] || {}) };
}

function normalizeServerOrigin(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    if (u.protocol === "https:" || u.protocol === "http:") {
      return u.origin;
    }
  } catch {
    // Fall back to trimmed input if partially typed.
  }
  return trimmed;
}

async function setConfig(partial: Partial<PulseConfig>): Promise<PulseConfig> {
  const next = { ...(await getConfig()), ...partial };
  next.serverUrl = normalizeServerOrigin(next.serverUrl);
  next.ingestToken = next.ingestToken.trim();
  await chrome.storage.local.set({ [STORAGE_CONFIG]: next });
  if (!next.enabled) {
    const apState = await getAutopilotState();
    if (apState.status === "running") {
      await stopAutopilot();
    }
  }
  return next;
}

async function getStats(): Promise<PulseStats> {
  const res = await chrome.storage.local.get(STORAGE_STATS);
  const s: PulseStats = { ...defaultStats(), ...(res[STORAGE_STATS] || {}) };
  if (s.dayKey !== todayKey()) {
    s.dayKey = todayKey();
    s.capturedToday = 0;
    s.upsertedToday = 0;
  }
  return s;
}

async function saveStats(stats: PulseStats): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_STATS]: stats });
}

async function getDiagnostics(): Promise<PulseDiagnostics> {
  const res = await chrome.storage.local.get(STORAGE_DIAG);
  return { ...defaultDiagnostics(), ...(res[STORAGE_DIAG] || {}) };
}

function updateDiagnostics(mutator: (d: PulseDiagnostics) => void): Promise<void> {
  diagChain = diagChain
    .then(async () => {
      const d = await getDiagnostics();
      mutator(d);
      await chrome.storage.local.set({ [STORAGE_DIAG]: d });
    })
    .catch(() => {});
  return diagChain;
}

async function getQueue(): Promise<CapturedVoyagerItem[]> {
  const res = await chrome.storage.local.get(STORAGE_QUEUE);
  return Array.isArray(res[STORAGE_QUEUE]) ? res[STORAGE_QUEUE] : [];
}

async function saveQueue(queue: CapturedVoyagerItem[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_QUEUE]: queue });
}

async function getSeen(): Promise<string[]> {
  const res = await chrome.storage.local.get(STORAGE_SEEN);
  return Array.isArray(res[STORAGE_SEEN]) ? res[STORAGE_SEEN] : [];
}

async function saveSeen(seen: string[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_SEEN]: seen.slice(-MAX_SEEN_HASHES) });
}

function scheduleDebounceFlush() {
  if (debounceTimer !== null) return;
  // Flush passive captures within 3.5 seconds so scrolled connections/posts sync promptly.
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void flushQueue(false);
  }, 3_500);
}

function enqueueItem(item: CapturedVoyagerItem): Promise<void> {
  if (manualSyncLock) {
    // Pause incoming captures while manual Sync now drains the queue to 0.
    return Promise.resolve();
  }
  enqueueChain = enqueueChain
    .then(async () => {
      if (manualSyncLock) return;
      await updateDiagnostics((d) => {
        d.bgCapturesReceived += 1;
      });
      const cfg = await getConfig();
      if (!cfg.enabled) {
        await updateDiagnostics((d) => {
          d.bgDisabledDrops += 1;
        });
        return;
      }

      const seen = await getSeen();
      if (seen.includes(item.fingerprint)) {
        await updateDiagnostics((d) => {
          d.bgDeduped += 1;
        });
        return;
      }
      seen.push(item.fingerprint);
      await saveSeen(seen);

      const queue = await getQueue();
      queue.push(item);
      while (queue.length > MAX_QUEUE_ITEMS) {
        queue.shift();
      }
      await saveQueue(queue);

      const stats = await getStats();
      stats.capturedToday += 1;
      await saveStats(stats);

      if (queue.length >= BATCH_SIZE) {
        void flushQueue(false);
      } else {
        scheduleDebounceFlush();
      }
    })
    .catch(() => {});
  return enqueueChain;
}

async function flushQueue(manual: boolean): Promise<{ ok: boolean; upserted: number; remaining: number; error?: string }> {
  if (flushing) {
    if (manual && activeFlushPromise) {
      return activeFlushPromise;
    }
    const q = await getQueue();
    return { ok: true, upserted: 0, remaining: q.length };
  }
  flushing = true;
  const run = (async (): Promise<{ ok: boolean; upserted: number; remaining: number; error?: string }> => {
    try {
      const cfg = await getConfig();
      const queue = await getQueue();
      if (!cfg.serverUrl || !cfg.ingestToken) {
        return { ok: false, upserted: 0, remaining: queue.length, error: "Server URL or ingest token not configured" };
      }
      if (queue.length === 0) {
        return { ok: true, upserted: 0, remaining: 0 };
      }
      const stats = await getStats();
      if (!manual && stats.backoffUntil > Date.now()) {
        return { ok: false, upserted: 0, remaining: queue.length, error: stats.lastError };
      }

      // Build a bounded batch respecting MAX_BATCH_BYTES.
      const batch: CapturedVoyagerItem[] = [];
      let batchBytes = 0;
      for (const item of queue) {
        if (batch.length >= BATCH_SIZE) break;
        const itemBytes =
          (item.body_text ? item.body_text.length : item.structured ? JSON.stringify(item.structured).length : 0) +
          item.url.length +
          256;
        if (batch.length > 0 && batchBytes + itemBytes > MAX_BATCH_BYTES) break;
        batch.push(item);
        batchBytes += itemBytes;
      }

      const voyagerPayloads: Array<{ url: string; page_url: string; captured_at: string; body: unknown }> = [];
      const organizations: StructuredOrganization[] = [];
      const profiles: StructuredProfile[] = [];
      const connections: StructuredConnection[] = [];
      const follows: StructuredFollow[] = [];
      const posts: StructuredPost[] = [];
      const comments: StructuredComment[] = [];
      const notifications: StructuredNotification[] = [];
      const catchupEvents: StructuredCatchupEvent[] = [];
      const conversations: StructuredConversation[] = [];
      const messages: StructuredMessage[] = [];

      for (const item of batch) {
        if (item.kind === "structured" && item.structured) {
          organizations.push(...item.structured.organizations);
          profiles.push(...item.structured.profiles);
          connections.push(...item.structured.connections);
          if (item.structured.follows) follows.push(...item.structured.follows);
          posts.push(...item.structured.posts);
          if (item.structured.comments) comments.push(...item.structured.comments);
          notifications.push(...item.structured.notifications);
          if (item.structured.catchup_events) catchupEvents.push(...item.structured.catchup_events);
          if (item.structured.conversations) conversations.push(...item.structured.conversations);
          if (item.structured.messages) messages.push(...item.structured.messages);
        } else if (item.body_text) {
          try {
            voyagerPayloads.push({
              url: item.url,
              page_url: item.page_url,
              captured_at: item.captured_at,
              body: JSON.parse(item.body_text),
            });
          } catch {
            // Skip malformed JSON item.
          }
        }
      }

      const hasStructured =
        organizations.length +
          profiles.length +
          connections.length +
          follows.length +
          posts.length +
          comments.length +
          notifications.length +
          catchupEvents.length +
          conversations.length +
          messages.length >
        0;

      if (voyagerPayloads.length === 0 && !hasStructured) {
        const rest = queue.slice(batch.length);
        await saveQueue(rest);
        return { ok: true, upserted: 0, remaining: rest.length };
      }

      if (profiles.length > 0) {
        await hydrateProfileAvatars(profiles);
      }
      if (organizations.length > 0) {
        await hydrateOrganizationLogos(organizations);
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 25_000); // generous for Drop cold wake
      try {
        const reqBody: Record<string, unknown> = {
          source: "extension",
          surface: batch[0].surface,
          page_url: batch[0].page_url,
          observed_at: new Date().toISOString(),
        };
        if (voyagerPayloads.length > 0) reqBody.voyager_payloads = voyagerPayloads;
        if (organizations.length > 0) reqBody.organizations = organizations;
        if (profiles.length > 0) reqBody.profiles = profiles;
        if (connections.length > 0) reqBody.connections = connections;
        if (follows.length > 0) reqBody.follows = follows;
        if (posts.length > 0) reqBody.posts = posts;
        if (comments.length > 0) reqBody.comments = comments;
        if (notifications.length > 0) reqBody.notifications = notifications;
        if (catchupEvents.length > 0) reqBody.catchup_events = catchupEvents;
        if (conversations.length > 0) reqBody.conversations = conversations;
        if (messages.length > 0) reqBody.messages = messages;

        const resp = await fetch(`${cfg.serverUrl}/api/ingest/batch`, {
          method: "POST",
          headers: buildIngestHeaders("X-Pulse-Ingest-Token", cfg.ingestToken, {
            "Content-Type": "application/json",
          }),
          body: JSON.stringify(reqBody),
          signal: controller.signal,
        });

        if (resp.status === 401) {
          const latestStats = await getStats();
          latestStats.lastError = "Ingest token rejected or revoked (HTTP 401). Generate a new token in Pulse.";
          latestStats.consecutiveFailures += 1;
          latestStats.backoffUntil = Date.now() + 5 * 60_000;
          await saveStats(latestStats);
          return { ok: false, upserted: 0, remaining: queue.length, error: latestStats.lastError };
        }

        if (resp.status === 403) {
          const detail = (await resp.text().catch(() => "")).trim().slice(0, 120);
          const latestStats = await getStats();
          latestStats.lastError = `Server rejected request (HTTP 403${detail ? `: ${detail}` : ""}).`;
          latestStats.consecutiveFailures += 1;
          latestStats.backoffUntil = Date.now() + 2 * 60_000;
          await saveStats(latestStats);
          return { ok: false, upserted: 0, remaining: queue.length, error: latestStats.lastError };
        }

        if (!resp.ok) {
          const latestStats = await getStats();
          const delayMs = Math.min(300_000, 15_000 * Math.pow(2, latestStats.consecutiveFailures));
          latestStats.lastError = `Server returned HTTP ${resp.status}; retrying automatically`;
          latestStats.consecutiveFailures += 1;
          latestStats.backoffUntil = Date.now() + delayMs;
          await saveStats(latestStats);
          return { ok: false, upserted: 0, remaining: queue.length, error: latestStats.lastError };
        }

        const data = (await resp.json()) as { items_upserted?: number };
        const upserted = Number(data.items_upserted || 0);
        // Re-read queue so items captured during fetch are never lost.
        const latestQueue = await getQueue();
        const sentFps = new Set(batch.map((b) => b.fingerprint).filter(Boolean));
        let rest = latestQueue.filter((item) => !item.fingerprint || !sentFps.has(item.fingerprint));
        if (rest.length >= latestQueue.length && batch.length > 0) {
          // Defensive fallback: always drop the sent prefix so a batch can never stall.
          rest = latestQueue.slice(batch.length);
        }
        await saveQueue(rest);

        const latestStats = await getStats();
        latestStats.upsertedToday += upserted;
        latestStats.lastSyncAt = new Date().toISOString();
        latestStats.lastError = "";
        latestStats.consecutiveFailures = 0;
        latestStats.backoffUntil = 0;
        await saveStats(latestStats);

        return { ok: true, upserted, remaining: rest.length };
      } catch (err) {
        const latestStats = await getStats();
        const delayMs = Math.min(300_000, 15_000 * Math.pow(2, latestStats.consecutiveFailures));
        latestStats.lastError = err instanceof Error ? err.message : "Network error";
        latestStats.consecutiveFailures += 1;
        latestStats.backoffUntil = Date.now() + delayMs;
        await saveStats(latestStats);
        return { ok: false, upserted: 0, remaining: queue.length, error: latestStats.lastError };
      } finally {
        clearTimeout(timeoutId);
      }
    } finally {
      flushing = false;
      activeFlushPromise = null;
    }
  })();
  activeFlushPromise = run;
  return run;
}

async function flushAllQueued(
  manual: boolean,
  maxBatches = manual ? 200 : 4,
): Promise<{ ok: boolean; upserted: number; remaining: number; batches: number; error?: string }> {
  if (manual && activeManualSyncPromise) {
    return activeManualSyncPromise;
  }

  const execute = async (): Promise<{
    ok: boolean;
    upserted: number;
    remaining: number;
    batches: number;
    error?: string;
  }> => {
    if (manual) {
      // Lock incoming queue pushes so Sync now drains strictly to 0 without new items refilling mid-push.
      manualSyncLock = true;
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      // Wait for any pending enqueue write or in-flight background flush to finish first.
      await enqueueChain.catch(() => {});
      if (activeFlushPromise) {
        await activeFlushPromise.catch(() => {});
      }
    }
    try {
      let totalUpserted = 0;
      let batches = 0;
      let remaining = (await getQueue()).length;
      for (let i = 0; i < maxBatches && remaining > 0; i++) {
        const prevRemaining = remaining;
        const res = await flushQueue(manual);
        totalUpserted += res.upserted;
        remaining = res.remaining;
        if (!res.ok) {
          return { ok: false, upserted: totalUpserted, remaining, batches, error: res.error };
        }
        batches += 1;
        if (remaining === 0 || (!manual && remaining >= prevRemaining)) {
          break;
        }
      }
      // Opportunistically hydrate any pending media.licdn.com avatar/logo URLs stored in SQLite,
      // but never wake an idle Drop microVM on an automatic empty-queue alarm tick.
      if (manual || totalUpserted > 0) {
        void backfillAvatarsFromServer(manual ? 4 : 2).catch(() => {});
      }
      return { ok: true, upserted: totalUpserted, remaining, batches };
    } finally {
      if (manual) {
        manualSyncLock = false;
        activeManualSyncPromise = null;
      }
    }
  };

  const p = execute();
  if (manual) {
    activeManualSyncPromise = p;
  }
  return p;
}

async function pingServer(): Promise<{ ok: boolean; label?: string; error?: string }> {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return { ok: false, error: "Enter Server URL and Ingest Token first" };
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15_000);
  try {
    const resp = await fetch(`${cfg.serverUrl}/api/ingest/ping`, {
      method: "GET",
      headers: buildIngestHeaders("X-Pulse-Ingest-Token", cfg.ingestToken),
      signal: controller.signal,
    });
    if (!resp.ok) {
      return { ok: false, error: `HTTP ${resp.status} — check URL and ingest token` };
    }
    const data = (await resp.json()) as { label?: string };
    return { ok: true, label: data.label || "Connected" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Connection failed" };
  } finally {
    clearTimeout(timeoutId);
  }
}

// --- Opt-in Autopilot (ON/OFF in current tab, DOM-ready speed, circuit breaker) ---

async function getAutopilotConfig(): Promise<AutopilotConfig> {
  const res = await chrome.storage.local.get(STORAGE_AUTOPILOT_CFG);
  const base = defaultAutopilotConfig();
  return sanitizeAutopilotConfig((res[STORAGE_AUTOPILOT_CFG] || {}) as Partial<AutopilotConfig>, base);
}

async function setAutopilotConfig(partial: Partial<AutopilotConfig>): Promise<AutopilotConfig> {
  const cur = await getAutopilotConfig();
  const next = sanitizeAutopilotConfig(partial, cur);
  await chrome.storage.local.set({ [STORAGE_AUTOPILOT_CFG]: next });
  return next;
}

async function getAutopilotState(): Promise<AutopilotState> {
  const res = await chrome.storage.local.get(STORAGE_AUTOPILOT_STATE);
  const today = todayKey();
  const raw = (res[STORAGE_AUTOPILOT_STATE] || {}) as Partial<AutopilotState> & { status?: string };
  const s: AutopilotState = {
    ...defaultAutopilotState(today),
    ...raw,
    status: raw.status === "running" || raw.status === "blocked" ? raw.status : "idle",
  };
  if (!s.serverCounts) {
    s.serverCounts = { profiles: 0, conversations: 0, posts: 0, organizations: 0, follows: 0 };
  } else if (typeof s.serverCounts.follows !== "number") {
    s.serverCounts.follows = 0;
  }
  if (s.dayKey !== today) {
    s.dayKey = today;
    s.visitedToday = 0;
  }
  return s;
}

async function saveAutopilotState(state: AutopilotState): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_AUTOPILOT_STATE]: state });
}

function mutateAutopilotState(mutator: (state: AutopilotState) => void): Promise<AutopilotState> {
  const next = autopilotStateChain.then(async () => {
    const state = await getAutopilotState();
    mutator(state);
    await saveAutopilotState(state);
    return state;
  });
  autopilotStateChain = next.catch(() => {});
  return next;
}

async function getAttemptedMap(): Promise<AttemptedMap> {
  const res = await chrome.storage.local.get(STORAGE_AUTOPILOT_ATTEMPTED);
  return pruneAttempted((res[STORAGE_AUTOPILOT_ATTEMPTED] || {}) as AttemptedMap, Date.now());
}

async function markItemAttempted(item: EnrichmentItem): Promise<void> {
  const map = await getAttemptedMap();
  const now = Date.now();
  map[item.key] = now;
  map[item.url] = now;
  await chrome.storage.local.set({ [STORAGE_AUTOPILOT_ATTEMPTED]: map });
}

async function clearAttemptedHistory(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_AUTOPILOT_ATTEMPTED]: {} });
}

async function closeAutopilotTab(tabId: number | null): Promise<void> {
  if (tabId === null) return;
  try {
    await chrome.tabs.remove(tabId);
  } catch {
    // Tab may already be closed.
  }
}

async function fetchEnrichmentQueue(
  kinds: EnrichmentKind[],
  limit: number,
  includeMissingAvatars = false,
): Promise<{
  ok: boolean;
  items: EnrichmentItem[];
  counts: Record<EnrichmentKind, number>;
  error?: string;
}> {
  const emptyCounts: Record<EnrichmentKind, number> = {
    profiles: 0,
    conversations: 0,
    posts: 0,
    organizations: 0,
    follows: 0,
  };
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return { ok: false, items: [], counts: emptyCounts, error: "Configure Pulse Server URL and Ingest Token first." };
  }
  if (kinds.length === 0) {
    return { ok: true, items: [], counts: emptyCounts };
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 20_000);
  try {
    const qs = new URLSearchParams({
      kinds: kinds.join(","),
      limit: String(Math.min(100, Math.max(1, limit))),
    });
    if (includeMissingAvatars) {
      qs.set("include_missing_avatars", "1");
    }
    const resp = await fetch(`${cfg.serverUrl}/api/ingest/enrichment-queue?${qs.toString()}`, {
      method: "GET",
      headers: buildIngestHeaders("X-Pulse-Ingest-Token", cfg.ingestToken),
      signal: controller.signal,
    });
    if (resp.status === 401) {
      return { ok: false, items: [], counts: emptyCounts, error: "Ingest token rejected (HTTP 401)." };
    }
    if (!resp.ok) {
      return { ok: false, items: [], counts: emptyCounts, error: `Server returned HTTP ${resp.status}.` };
    }
    const data = (await resp.json()) as {
      items?: EnrichmentItem[];
      counts?: Partial<Record<EnrichmentKind, number>>;
    };
    const counts: Record<EnrichmentKind, number> = {
      profiles: Number(data.counts?.profiles || 0),
      conversations: Number(data.counts?.conversations || 0),
      posts: Number(data.counts?.posts || 0),
      organizations: Number(data.counts?.organizations || 0),
      follows: Number(data.counts?.follows || 0),
    };
    return {
      ok: true,
      items: Array.isArray(data.items) ? data.items : [],
      counts,
    };
  } catch (err) {
    return {
      ok: false,
      items: [],
      counts: emptyCounts,
      error: err instanceof Error ? err.message : "Failed to fetch enrichment queue",
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function tripAutopilotCircuitBreaker(reason: string): Promise<AutopilotState> {
  autopilotCancelEpoch += 1;
  await chrome.alarms.clear(AUTOPILOT_STEP_ALARM);
  let tabIdToClose: number | null = null;
  const state = await mutateAutopilotState((s) => {
    tabIdToClose = s.tabOwnedByAutopilot ? s.tabId : null;
    s.status = "blocked";
    s.tabId = null;
    s.tabOwnedByAutopilot = false;
    s.currentItem = null;
    s.blockedReason = reason;
    s.lastMessage = reason;
    s.lastActionAt = new Date().toISOString();
  });
  await closeAutopilotTab(tabIdToClose);
  return state;
}

async function finishAutopilot(message: string): Promise<AutopilotState> {
  autopilotCancelEpoch += 1;
  await chrome.alarms.clear(AUTOPILOT_STEP_ALARM);
  let tabIdToClose: number | null = null;
  const state = await mutateAutopilotState((s) => {
    tabIdToClose = s.tabOwnedByAutopilot ? s.tabId : null;
    s.status = "idle";
    s.tabId = null;
    s.tabOwnedByAutopilot = false;
    s.currentItem = null;
    s.queue = [];
    s.lastMessage = message;
    s.lastActionAt = new Date().toISOString();
  });
  await closeAutopilotTab(tabIdToClose);
  return state;
}

async function sleepCancelable(ms: number, epoch: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (autopilotCancelEpoch !== epoch) return false;
    const chunk = Math.min(500, deadline - Date.now());
    await new Promise((r) => setTimeout(r, chunk));
  }
  return autopilotCancelEpoch === epoch;
}

function waitForTabComplete(
  tabId: number,
  timeoutMs: number,
  epoch: number,
): Promise<{ ok: boolean; blockedReason?: string; closed?: boolean; canceled?: boolean }> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: { ok: boolean; blockedReason?: string; closed?: boolean; canceled?: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(cancelPoll);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      resolve(result);
    };

    const onUpdated = (id: number, changeInfo: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => {
      if (id !== tabId) return;
      const urlToCheck = changeInfo.url || tab.url || "";
      const blocked = isBlockedLinkedInURL(urlToCheck);
      if (blocked) {
        done({ ok: false, blockedReason: blocked });
        return;
      }
      if (changeInfo.status === "complete") {
        done({ ok: true });
      }
    };

    const onRemoved = (id: number) => {
      if (id !== tabId) return;
      done({ ok: false, closed: true });
    };

    const cancelPoll = setInterval(() => {
      if (autopilotCancelEpoch !== epoch) {
        done({ ok: false, canceled: true });
      }
    }, 400);

    const timer = setTimeout(() => {
      done({ ok: true });
    }, timeoutMs);

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
  });
}

async function scheduleAutopilotRetryAlarm(delayMs: number, message: string): Promise<void> {
  let scheduledAt = 0;
  await mutateAutopilotState((s) => {
    if (s.status !== "running") return;
    scheduledAt = Date.now() + Math.max(30_000, delayMs);
    s.lastMessage = message;
    s.lastActionAt = new Date().toISOString();
  });
  if (scheduledAt > 0) {
    await chrome.alarms.create(AUTOPILOT_STEP_ALARM, { when: scheduledAt });
  }
}

function triggerAutopilotStep(): Promise<void> {
  if (autopilotStepPromise) return autopilotStepPromise;
  const p = runAutopilotStep().finally(() => {
    if (autopilotStepPromise === p) {
      autopilotStepPromise = null;
    }
  });
  autopilotStepPromise = p;
  return p;
}

async function runAutopilotStep(): Promise<void> {
  const myEpoch = autopilotCancelEpoch;
  try {
    // Loop continuously page-after-page at full Chrome speed (DOM-ready + brief settle, no throttle).
    while (autopilotCancelEpoch === myEpoch) {
      const [cfg, apCfg, state] = await Promise.all([getConfig(), getAutopilotConfig(), getAutopilotState()]);
      if (state.status !== "running") return;

      if (!cfg.enabled || !cfg.serverUrl || !cfg.ingestToken) {
        await finishAutopilot("Stopped: capture paused or server not configured.");
        return;
      }

      // Refill queue from server if local queue is empty.
      let currentQueueLen = state.queue.length;
      if (currentQueueLen === 0) {
        const kinds = selectedKindsList(apCfg);
        if (kinds.length === 0) {
          await finishAutopilot("Stopped: no categories selected.");
          return;
        }
        const fetched = await fetchEnrichmentQueue(kinds, 100, apCfg.includeMissingAvatars);
        if (autopilotCancelEpoch !== myEpoch) return;
        if (!fetched.ok) {
          await scheduleAutopilotRetryAlarm(30_000, `Queue fetch error: ${fetched.error || "retrying"}`);
          return;
        }
        const attempted = await getAttemptedMap();
        const freshItems = filterUnattempted(fetched.items, attempted, Date.now());
        const updated = await mutateAutopilotState((s) => {
          s.serverCounts = fetched.counts;
          if (s.status === "running") {
            s.queue = freshItems;
          }
        });
        if (updated.status !== "running" || autopilotCancelEpoch !== myEpoch) return;
        currentQueueLen = updated.queue.length;
        if (currentQueueLen === 0) {
          await finishAutopilot("Done! All missing items for selected categories have been visited.");
          return;
        }
      }

      let nextItem: EnrichmentItem | undefined;
      let tabId: number | null = null;
      await mutateAutopilotState((s) => {
        if (s.status !== "running") return;
        nextItem = s.queue.shift();
        tabId = s.tabId;
        if (nextItem && isSafeEnrichmentURL(nextItem.url)) {
          s.currentItem = nextItem;
          s.lastMessage = `Visiting ${nextItem.kind}: ${nextItem.url.replace("https://www.linkedin.com", "")}`;
          s.lastActionAt = new Date().toISOString();
        }
      });
      if (!nextItem || autopilotCancelEpoch !== myEpoch) return;

      if (!isSafeEnrichmentURL(nextItem.url)) {
        continue;
      }

      await markItemAttempted(nextItem);

      // Verify existing autopilot tab is still open; if missing, attach to current active
      // LinkedIn tab or open a dedicated tab (never steals focus once attached).
      if (tabId !== null) {
        try {
          await chrome.tabs.get(tabId);
        } catch {
          tabId = null;
        }
      }

      if (tabId === null) {
        const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        const curTab = activeTabs[0];
        if (curTab?.id !== undefined && typeof curTab.url === "string" && /^https:\/\/([^/]+\.)?linkedin\.com\//i.test(curTab.url)) {
          tabId = curTab.id;
          await mutateAutopilotState((s) => {
            s.tabId = tabId;
            s.tabOwnedByAutopilot = false;
          });
        } else {
          const created = await chrome.tabs.create({ url: "about:blank", active: true });
          if (created.id === undefined) {
            await finishAutopilot("Stopped: failed to open tab.");
            return;
          }
          tabId = created.id;
          await mutateAutopilotState((s) => {
            s.tabId = tabId;
            s.tabOwnedByAutopilot = true;
          });
          if (autopilotCancelEpoch !== myEpoch) {
            await closeAutopilotTab(tabId);
            return;
          }
        }
      }

      // Register load listener BEFORE calling tabs.update so fast/cached loads or instant redirects are never missed.
      // Omit `active` so the tab stays visible if the user is watching it, and stays in background if they switched tabs.
      const loadPromise = waitForTabComplete(tabId, 25_000, myEpoch);
      await chrome.tabs.update(tabId, { url: nextItem.url });
      const loadRes = await loadPromise;
      if (loadRes.canceled || autopilotCancelEpoch !== myEpoch) {
        return;
      }
      if (loadRes.blockedReason) {
        await tripAutopilotCircuitBreaker(loadRes.blockedReason);
        return;
      }
      if (loadRes.closed) {
        await finishAutopilot("Stopped: Autopilot tab was closed.");
        return;
      }

      // Verify current URL after navigation settled (catches client-side redirects).
      try {
        const currentTab = await chrome.tabs.get(tabId);
        const blocked = isBlockedLinkedInURL(currentTab.url || "");
        if (blocked) {
          await tripAutopilotCircuitBreaker(blocked);
          return;
        }
      } catch {
        await finishAutopilot("Stopped: Autopilot tab was closed.");
        return;
      }

      // Brief settle for LinkedIn DOM/Flight capture before moving to the next page.
      const stillRunning = await sleepCancelable(apCfg.settleMs, myEpoch);
      if (!stillRunning) return;

      // For paginated Connections / Followers / Following lists, auto-scroll to extract ALL entries.
      if (
        /\/mynetwork\/invite-connect\/connections/i.test(nextItem.url) ||
        /\/mynetwork\/network-manager\/people-follow\/(?:followers|following)/i.test(nextItem.url)
      ) {
        const lowNext = nextItem.url.toLowerCase();
        const listKind = lowNext.includes("/connections")
          ? "connections"
          : lowNext.includes("/followers")
            ? "followers"
            : "following";
        await mutateAutopilotState((s) => {
          if (s.status === "running") {
            s.lastMessage = `Loading all ${listKind}…`;
            s.lastActionAt = new Date().toISOString();
          }
        });
        try {
          await chrome.tabs.sendMessage(tabId, { type: "PULSE_AUTOPILOT_SCROLL_LIST", maxScrolls: 250 });
        } catch {
          // Tab closed or navigated away; final check below handles it.
        }
        if (autopilotCancelEpoch !== myEpoch) return;
      } else if (/\/(?:posts|feed\/update)\//i.test(nextItem.url)) {
        // For LinkedIn post pages, automatically switch to Most recent, scroll down,
        // expand inline "... more" text, and click "See reply" / "Load more comments".
        await mutateAutopilotState((s) => {
          if (s.status === "running") {
            s.lastMessage = "Sorting by Most recent & collecting all comments/replies…";
            s.lastActionAt = new Date().toISOString();
          }
        });
        try {
          await chrome.tabs.sendMessage(tabId, { type: "PULSE_AUTOPILOT_COLLECT_POST", maxExpansions: 60 });
        } catch {
          // Tab closed or navigated away; final check below handles it.
        }
        if (autopilotCancelEpoch !== myEpoch) return;
      } else if (/\/in\/[^/?#]+/i.test(nextItem.url)) {
        const isDetailsExp = /\/details\/experience(?:\/|$)/i.test(nextItem.url);
        // For LinkedIn profile & /details/experience/ pages, scroll and expand "... more"
        // so full descriptions, every experience role, and company logos are captured.
        await mutateAutopilotState((s) => {
          if (s.status === "running") {
            s.lastMessage = isDetailsExp
              ? "Pulling full Experience history & company logos…"
              : "Expanding About & Experience sections…";
            s.lastActionAt = new Date().toISOString();
          }
        });
        try {
          await chrome.tabs.sendMessage(tabId, { type: "PULSE_AUTOPILOT_EXPAND_PROFILE" });
        } catch {
          // Best-effort; continue smoothly.
        }
        if (autopilotCancelEpoch !== myEpoch) return;
      }

      // Final URL check after settle before counting the visit.
      let finalTabUrl = nextItem.url;
      try {
        const postTab = await chrome.tabs.get(tabId);
        finalTabUrl = postTab.url || nextItem.url;
        const blocked = isBlockedLinkedInURL(finalTabUrl);
        if (blocked) {
          await tripAutopilotCircuitBreaker(blocked);
          return;
        }
      } catch {
        await finishAutopilot("Stopped: Autopilot tab was closed.");
        return;
      }

      const visitedShortPath = nextItem.url.replace("https://www.linkedin.com", "");
      const was404 = /\/404(?:\/|$)/i.test(finalTabUrl);

      // Flush captured entities promptly to Drop without blocking navigation.
      void flushAllQueued(false, 4);

      const latest = await mutateAutopilotState((s) => {
        if (s.status !== "running") return;
        s.visitedToday += 1;
        s.currentItem = null;
        s.lastVisitedPath = was404 ? `404: ${visitedShortPath}` : visitedShortPath;
        s.lastActionAt = new Date().toISOString();
      });
      if (latest.status !== "running" || autopilotCancelEpoch !== myEpoch) return;

      let remainingQueue = latest.queue.length;
      if (remainingQueue === 0) {
        const kinds = selectedKindsList(apCfg);
        const refill = await fetchEnrichmentQueue(kinds, 100, apCfg.includeMissingAvatars);
        if (autopilotCancelEpoch !== myEpoch) return;
        if (refill.ok) {
          const attempted = await getAttemptedMap();
          const freshItems = filterUnattempted(refill.items, attempted, Date.now());
          const afterRefill = await mutateAutopilotState((s) => {
            s.serverCounts = refill.counts;
            if (s.status === "running") {
              s.queue = freshItems;
            }
          });
          if (afterRefill.status !== "running" || autopilotCancelEpoch !== myEpoch) return;
          remainingQueue = afterRefill.queue.length;
        }
        if (remainingQueue === 0) {
          await finishAutopilot(`Done! Visited ${latest.visitedToday} pages. Passive mode now tracks deltas.`);
          return;
        }
      }

      // Zero throttling: keep watchdog alarm in case SW sleeps, and immediately continue loop.
      await mutateAutopilotState((s) => {
        s.lastMessage = `Running: ${latest.visitedToday} visited (${remainingQueue} left) · last: ${latest.lastVisitedPath}`;
      });
      await chrome.alarms.create(AUTOPILOT_STEP_ALARM, { delayInMinutes: 1 });
    }
  } catch (err) {
    if (autopilotCancelEpoch !== myEpoch) return;
    const msg = err instanceof Error ? err.message : "Autopilot step failed";
    await scheduleAutopilotRetryAlarm(30_000, `Error: ${msg}; retrying.`);
  }
}

async function startAutopilot(): Promise<{ ok: boolean; state: AutopilotState; error?: string }> {
  const cfg = await getConfig();
  const apCfg = await getAutopilotConfig();
  const state = await getAutopilotState();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return { ok: false, state, error: "Configure Pulse Server URL and Ingest Token first." };
  }
  if (!cfg.enabled) {
    return { ok: false, state, error: "Enable Pulse capture (Active) before starting Autopilot." };
  }
  const kinds = selectedKindsList(apCfg);
  if (kinds.length === 0) {
    return { ok: false, state, error: "Select at least one category to enrich." };
  }

  const fetched = await fetchEnrichmentQueue(kinds, 100, apCfg.includeMissingAvatars);
  if (!fetched.ok) {
    return { ok: false, state: await getAutopilotState(), error: fetched.error || "Could not load enrichment queue." };
  }
  const attempted = await getAttemptedMap();
  const filtered = filterUnattempted(fetched.items, attempted, Date.now());

  if (filtered.length === 0) {
    const empty = await mutateAutopilotState((s) => {
      s.serverCounts = fetched.counts;
      s.blockedReason = "";
      s.status = "idle";
      s.queue = [];
      s.lastMessage = "No unvisited missing items left for selected categories.";
    });
    return { ok: true, state: empty };
  }

  // Attach to the current active LinkedIn tab so the user can watch Autopilot in real time
  // (and switch to another tab anytime while it keeps running in background).
  let attachTabId: number | null = null;
  let ownedTab = false;
  try {
    const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const cur = activeTabs[0];
    if (cur?.id !== undefined && typeof cur.url === "string" && /^https:\/\/([^/]+\.)?linkedin\.com\//i.test(cur.url)) {
      attachTabId = cur.id;
      ownedTab = false;
    }
  } catch {
    // Ignore tab query errors.
  }

  autopilotCancelEpoch += 1;
  await chrome.alarms.clear(AUTOPILOT_STEP_ALARM);
  // Wait for any canceling in-flight step to release before starting the new step.
  if (autopilotStepPromise) {
    await autopilotStepPromise.catch(() => {});
  }

  const started = await mutateAutopilotState((s) => {
    s.serverCounts = fetched.counts;
    s.blockedReason = "";
    s.status = "running";
    s.tabId = attachTabId;
    s.tabOwnedByAutopilot = ownedTab;
    s.queue = filtered;
    s.lastMessage = `Starting Autopilot (${filtered.length} queued)…`;
    s.lastActionAt = new Date().toISOString();
  });

  void triggerAutopilotStep();
  return { ok: true, state: started };
}

async function stopAutopilot(): Promise<AutopilotState> {
  const prev = await getAutopilotState();
  if (prev.tabId !== null) {
    try {
      await chrome.tabs.sendMessage(prev.tabId, { type: "PULSE_COLLECT_COMMENTS_STOP" });
    } catch {
      // Ignore if tab has no active collector.
    }
  }
  return finishAutopilot("Stopped by user.");
}

async function refreshAutopilotCounts(): Promise<{ ok: boolean; state: AutopilotState; error?: string }> {
  const apCfg = await getAutopilotConfig();
  const kinds = selectedKindsList(apCfg);
  const fetched = await fetchEnrichmentQueue(
    kinds.length > 0 ? kinds : ["profiles", "conversations", "posts", "organizations", "follows"],
    10,
    apCfg.includeMissingAvatars,
  );
  if (!fetched.ok) {
    return { ok: false, state: await getAutopilotState(), error: fetched.error };
  }
  const updated = await mutateAutopilotState((s) => {
    s.serverCounts = fetched.counts;
  });
  return { ok: true, state: updated };
}

async function getLastTrackedPost(): Promise<LastTrackedPost | null> {
  const res = await chrome.storage.local.get(STORAGE_LAST_TRACKED);
  return (res[STORAGE_LAST_TRACKED] as LastTrackedPost | undefined) || null;
}

async function saveLastTrackedPost(info: LastTrackedPost): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_LAST_TRACKED]: info });
}

function flashBadge(text: string, color: string) {
  try {
    void chrome.action.setBadgeBackgroundColor({ color });
    void chrome.action.setBadgeText({ text });
    setTimeout(() => {
      void chrome.action.setBadgeText({ text: "" });
    }, 4500);
  } catch {
    // Ignore badge errors.
  }
}

function isLinkedInPostUrl(rawUrl: string): boolean {
  return /^https:\/\/([^/]+\.)?linkedin\.com\/(posts|feed\/update|pulse)\//i.test(rawUrl.trim());
}

async function trackPostOnServer(params: {
  url: string;
  title?: string;
  isSponsored?: boolean;
  priorityEnrich?: boolean;
}): Promise<{ ok: boolean; tracked?: LastTrackedPost; error?: string }> {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return { ok: false, error: "Configure Pulse Server URL and Ingest Token first." };
  }
  const cleanUrl = params.url.trim();
  if (!isLinkedInPostUrl(cleanUrl)) {
    return { ok: false, error: "Not a LinkedIn post URL (/posts/, /feed/update/, or /pulse/)." };
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 20_000);
  try {
    const resp = await fetch(`${cfg.serverUrl}/api/ingest/track-post`, {
      method: "POST",
      headers: buildIngestHeaders("X-Pulse-Ingest-Token", cfg.ingestToken, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({
        url: cleanUrl,
        title: params.title || "",
        is_sponsored: Boolean(params.isSponsored),
        priority_enrich: params.priorityEnrich ?? true,
      }),
      signal: controller.signal,
    });
    if (resp.status === 401) {
      return { ok: false, error: "Ingest token rejected (HTTP 401)." };
    }
    if (!resp.ok) {
      const detail = (await resp.text().catch(() => "")).trim().slice(0, 120);
      return { ok: false, error: `HTTP ${resp.status}${detail ? `: ${detail}` : ""}` };
    }
    const data = (await resp.json()) as {
      id?: string;
      post_id?: string;
      url?: string;
      title?: string;
    };
    const tracked: LastTrackedPost = {
      id: data.id || "",
      post_id: data.post_id || "",
      url: data.url || cleanUrl,
      title: data.title || params.title || "Tracked post",
      pulseUrl: data.id ? `${cfg.serverUrl}/#/tracked/${encodeURIComponent(data.id)}` : `${cfg.serverUrl}/#/tracked`,
      trackedAt: new Date().toISOString(),
    };
    await saveLastTrackedPost(tracked);
    flashBadge("✓", "#275d45");
    void refreshAutopilotCounts();
    return { ok: true, tracked };
  } catch (err) {
    const error = err instanceof Error ? err.message : "Failed to track post";
    flashBadge("!", "#b42318");
    return { ok: false, error };
  } finally {
    clearTimeout(timeoutId);
  }
}

function registerTrackPostContextMenu() {
  try {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      chrome.contextMenus.create(
        {
          id: CONTEXT_MENU_TRACK_POST,
          title: "Track post in PocketContext Pulse",
          contexts: ["page", "link", "selection", "image"],
          documentUrlPatterns: ["https://*.linkedin.com/*"],
        },
        () => {
          void chrome.runtime.lastError;
        },
      );
    });
  } catch {
    // Ignore if contextMenus unavailable.
  }
}

// Keep periodic flush alarm registered so queued items sync even if MV3 worker sleeps.
chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
  registerTrackPostContextMenu();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
  registerTrackPostContextMenu();
  // Autopilot is strictly manual opt-in: after a browser restart, reset cleanly to idle.
  void chrome.alarms.clear(AUTOPILOT_STEP_ALARM);
  void mutateAutopilotState((s) => {
    if (s.status === "running") {
      s.status = "idle";
      s.tabId = null;
      s.tabOwnedByAutopilot = false;
      s.currentItem = null;
      s.lastMessage = "Idle. Click Start to visit missing items until you Stop.";
    }
  });
});

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_TRACK_POST) return;
  void (async () => {
    let url = "";
    let title = "";
    let isSponsored = false;

    if (typeof info.linkUrl === "string" && isLinkedInPostUrl(info.linkUrl)) {
      url = info.linkUrl;
    }
    if (!url && tab?.id !== undefined) {
      try {
        const resp = (await chrome.tabs.sendMessage(tab.id, { type: "PULSE_GET_CONTEXT_POST" })) as {
          hint?: { url?: string; title?: string; isSponsored?: boolean } | null;
        } | null;
        if (resp?.hint?.url) {
          url = resp.hint.url;
          title = resp.hint.title || "";
          isSponsored = Boolean(resp.hint.isSponsored);
        }
      } catch {
        // Content script may not be loaded on older tab before reload.
      }
    }
    if (!url && typeof tab?.url === "string" && isLinkedInPostUrl(tab.url)) {
      url = tab.url;
    }

    if (!url) {
      flashBadge("!", "#b42318");
      await saveLastTrackedPost({
        id: "",
        post_id: "",
        url: "",
        title: "",
        pulseUrl: "",
        trackedAt: new Date().toISOString(),
        error: "Could not detect post link on this feed card (common on some sponsored ads). Open the post or right-click its link and retry.",
      });
      return;
    }

    const res = await trackPostOnServer({ url, title, isSponsored, priorityEnrich: true });
    if (!res.ok) {
      await saveLastTrackedPost({
        id: "",
        post_id: "",
        url,
        title,
        pulseUrl: "",
        trackedAt: new Date().toISOString(),
        error: res.error || "Failed to track post",
      });
    }
  })();
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) {
    void flushAllQueued(false, 5);
  } else if (alarm.name === AUTOPILOT_STEP_ALARM) {
    void triggerAutopilotStep();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const urlToCheck = changeInfo.url || tab.url || "";
  const blocked = isBlockedLinkedInURL(urlToCheck);
  if (!blocked) return;
  cancelTabSyncSequence(tabId);
  void getAutopilotState().then((state) => {
    if (state.status === "running" && state.tabId !== null && state.tabId === tabId) {
      void tripAutopilotCircuitBreaker(blocked);
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  cancelTabSyncSequence(tabId);
  void getAutopilotState().then((state) => {
    if (state.tabId !== null && state.tabId === tabId) {
      if (state.status === "running") {
        void finishAutopilot("Stopped: Autopilot background tab was closed.");
      } else {
        void mutateAutopilotState((s) => {
          if (s.tabId === tabId) s.tabId = null;
        });
      }
    }
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "PULSE_CAPTURE" && msg.item) {
    void enqueueItem(msg.item as CapturedVoyagerItem);
    return false;
  }
  if (msg.type === "PULSE_CONTENT_BOOT") {
    void updateDiagnostics((d) => {
      d.contentBoots += 1;
      d.lastContentBootAt = new Date().toISOString();
      d.lastContentPagePath = typeof msg.pagePath === "string" ? msg.pagePath : "";
    });
    return false;
  }
  if (msg.type === "PULSE_SYNC_SEQUENCE_STOP") {
    if (sender.tab?.id !== undefined) {
      cancelTabSyncSequence(sender.tab.id);
    }
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === "PULSE_RATE_LIMIT") {
    const status = Number(msg.status || 0);
    const path = typeof msg.path === "string" ? msg.path : "";
    if (isRateLimitHTTPStatus(status)) {
      if (sender.tab?.id !== undefined) {
        cancelTabSyncSequence(sender.tab.id);
      }
      void getAutopilotState().then((state) => {
        if (state.status === "running" || (state.tabId !== null && sender.tab?.id === state.tabId)) {
          void tripAutopilotCircuitBreaker(`Circuit breaker: LinkedIn returned HTTP ${status}${path ? ` (${path})` : ""}`);
        }
      });
    }
    return false;
  }
  if (msg.type === "PULSE_DIAG" && msg.diag) {
    const pageDiag = msg.diag as PulsePageDiag;
    void updateDiagnostics((d) => {
      d.injectedPings += 1;
      if (!pageDiag.isIframe) {
        d.lastPageDiag = pageDiag;
      }
      if (!d.pagesBySurface) d.pagesBySurface = {};
      const surf = pageDiag.isIframe
        ? `iframe:${classifySurface(pageDiag.pagePath || "", "")}`
        : classifySurface(pageDiag.pagePath || "", "");
      d.pagesBySurface[surf] = pageDiag;
    });
    return false;
  }
  if (msg.type === "PULSE_GET_STATE") {
    Promise.all([
      getConfig(),
      getStats(),
      getQueue(),
      getDiagnostics(),
      getAutopilotConfig(),
      getAutopilotState(),
      getLastTrackedPost(),
    ]).then(([config, stats, queue, diag, autopilotConfig, autopilotState, lastTrackedPost]) => {
      sendResponse({
        config,
        stats,
        queueLength: queue.length,
        syncing: manualSyncLock || flushing,
        diag,
        autopilotConfig,
        autopilotState,
        lastTrackedPost,
      });
    });
    return true;
  }
  if (msg.type === "PULSE_SET_CONFIG") {
    setConfig(msg.config || {}).then((config) => sendResponse({ ok: true, config }));
    return true;
  }
  if (msg.type === "PULSE_PING") {
    pingServer().then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === "PULSE_FLUSH_NOW") {
    flushAllQueued(true, 200).then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === "PULSE_SYNC_AVATARS") {
    backfillAvatarsFromServer(6).then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === "PULSE_CLEAR_QUEUE") {
    saveQueue([]).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === "PULSE_AUTOPILOT_SET_CONFIG") {
    setAutopilotConfig(msg.config || {}).then((autopilotConfig) => sendResponse({ ok: true, autopilotConfig }));
    return true;
  }
  if (msg.type === "PULSE_AUTOPILOT_REFRESH") {
    refreshAutopilotCounts().then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === "PULSE_AUTOPILOT_START") {
    startAutopilot().then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === "PULSE_AUTOPILOT_STOP") {
    stopAutopilot().then((state) => sendResponse({ ok: true, state }));
    return true;
  }
  if (msg.type === "PULSE_AUTOPILOT_CLEAR_HISTORY") {
    clearAttemptedHistory().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === "PULSE_TRACK_CURRENT_POST") {
    chrome.tabs
      .query({ active: true, lastFocusedWindow: true })
      .then(async (tabs) => {
        const activeTab = tabs[0];
        let url = typeof activeTab?.url === "string" ? activeTab.url : "";
        let isSponsored = false;
        let title = "";
        if (activeTab?.id !== undefined) {
          try {
            const resp = (await chrome.tabs.sendMessage(activeTab.id, { type: "PULSE_GET_PAGE_POST" })) as {
              hint?: { url?: string; title?: string; isSponsored?: boolean } | null;
            } | null;
            if (resp?.hint?.url) url = resp.hint.url;
            if (resp?.hint?.title) title = resp.hint.title;
            isSponsored = Boolean(resp?.hint?.isSponsored);
          } catch {
            // Fall back to tab.url directly.
          }
        }
        const res = await trackPostOnServer({ url, title, isSponsored, priorityEnrich: true });
        sendResponse(res);
      })
      .catch(() => sendResponse({ ok: false, error: "Could not read active tab." }));
    return true;
  }
  if (msg.type === "PULSE_GET_KNOWN_SLUGS") {
    const kind = typeof msg.kind === "string" ? msg.kind.toLowerCase() : "connections";
    getConfig()
      .then(async (cfg) => {
        if (!cfg.serverUrl || !cfg.ingestToken) {
          sendResponse({ ok: false, total: 0, slugs: [] });
          return;
        }
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 8_000);
        try {
          const resp = await fetch(
            `${cfg.serverUrl}/api/ingest/sync-requests?known=${encodeURIComponent(kind)}`,
            {
              method: "GET",
              headers: buildIngestHeaders("X-Pulse-Ingest-Token", cfg.ingestToken),
              signal: controller.signal,
            },
          );
          if (!resp.ok) {
            sendResponse({ ok: false, total: 0, slugs: [] });
            return;
          }
          const data = (await resp.json()) as { total?: number; slugs?: string[] };
          sendResponse({
            ok: true,
            total: Number(data.total || 0),
            slugs: Array.isArray(data.slugs) ? data.slugs : [],
          });
        } catch {
          sendResponse({ ok: false, total: 0, slugs: [] });
        } finally {
          clearTimeout(tid);
        }
      })
      .catch(() => sendResponse({ ok: false, total: 0, slugs: [] }));
    return true;
  }
  if (msg.type === "PULSE_COLLECT_COMMENTS_START" || msg.type === "PULSE_COLLECT_COMMENTS_STOP" || msg.type === "PULSE_COLLECT_COMMENTS_STATUS") {
    chrome.tabs
      .query({ active: true, lastFocusedWindow: true })
      .then(async (tabs) => {
        const activeTab = tabs[0];
        const url = activeTab?.url || "";
        const isPost =
          /^https:\/\/([^/]+\.)?linkedin\.com\/(posts|feed\/update|pulse)\//i.test(url);
        const isCreatorPosts =
          /^https:\/\/([^/]+\.)?linkedin\.com\/(creator\/grow\/manage-content\/posts|analytics\/creator\/|in\/[^/]+\/recent-activity)/i.test(url);
        const isConnectionsPage =
          /^https:\/\/([^/]+\.)?linkedin\.com\/mynetwork\/invite-connect\/connections/i.test(url);
        const isCatchupPage =
          /^https:\/\/([^/]+\.)?linkedin\.com\/mynetwork\/catch-up/i.test(url);
        const isFollowersPage =
          /^https:\/\/([^/]+\.)?linkedin\.com\/mynetwork\/network-manager\/people-follow\/followers/i.test(url);
        const isFollowingPage =
          /^https:\/\/([^/]+\.)?linkedin\.com\/mynetwork\/network-manager\/people-follow\/following/i.test(url);
        if (!activeTab?.id || (!isPost && !isCreatorPosts && !isConnectionsPage && !isCatchupPage && !isFollowersPage && !isFollowingPage)) {
          sendResponse({ ok: false, isPostPage: false, isCreatorPosts: false, isConnectionsPage: false, isCatchupPage: false, isFollowersPage: false, isFollowingPage: false, running: false, expanded: 0, maxExpansions: 20, message: "Open a LinkedIn post, Creator Posts, Connections, Catch Up, or Followers/Following page first." });
          return;
        }
        try {
          const resp = await chrome.tabs.sendMessage(activeTab.id, {
            type: msg.type,
            maxExpansions: typeof msg.maxExpansions === "number" ? msg.maxExpansions : (isCatchupPage ? 80 : isConnectionsPage || isFollowersPage || isFollowingPage ? 250 : 20),
          });
          sendResponse({ ok: true, isPostPage: isPost, isCreatorPosts, isConnectionsPage, isCatchupPage, isFollowersPage, isFollowingPage, ...(resp || {}) });
        } catch {
          sendResponse({ ok: false, isPostPage: isPost, isCreatorPosts, isConnectionsPage, isCatchupPage, isFollowersPage, isFollowingPage, running: false, expanded: 0, maxExpansions: 20, message: "Reload this LinkedIn tab once, then retry." });
        }
      })
      .catch(() => sendResponse({ ok: false, isPostPage: false, isCreatorPosts: false, running: false, expanded: 0, maxExpansions: 20 }));
    return true;
  }
  return false;
});

// --- Backend-coordinated "Update on LinkedIn" auto-sync (single & multi-resource plans) ---
const recentSyncCheckMap = new Map<string, number>();

interface SyncPlanStep {
  url: string;
  kind: string;
  label?: string;
}

interface TabSyncSequence {
  label: string;
  steps: SyncPlanStep[];
  index: number;
  isMultiResourcePlan: boolean;
  cancelled: boolean;
  runningStep: boolean;
}

const activeTabSyncSequences = new Map<number, TabSyncSequence>();

function cancelTabSyncSequence(tabId: number): void {
  const seq = activeTabSyncSequences.get(tabId);
  if (seq) {
    seq.cancelled = true;
    activeTabSyncSequences.delete(tabId);
  }
}

async function isPulseAppOpenInBrowser(serverUrl: string): Promise<boolean> {
  if (!serverUrl) return false;
  try {
    const origin = new URL(serverUrl).origin.toLowerCase();
    const tabs = await chrome.tabs.query({});
    return tabs.some((t) => typeof t.url === "string" && t.url.toLowerCase().startsWith(origin));
  } catch {
    return false;
  }
}

async function executeTabSyncStep(tabId: number, seq: TabSyncSequence): Promise<void> {
  if (seq.cancelled || seq.runningStep) return;
  if (seq.index >= seq.steps.length) {
    activeTabSyncSequences.delete(tabId);
    return;
  }
  seq.runningStep = true;
  const step = seq.steps[seq.index];

  try {
    // Brief settle for LinkedIn React hydration before starting active scan.
    await new Promise((r) => setTimeout(r, 900));
    if (seq.cancelled) return;

    const hasMoreAfterCurrent = seq.index + 1 < seq.steps.length;
    const resp = (await chrome.tabs.sendMessage(tabId, {
      type: "PULSE_SYNC_PAGE",
      kind: step.kind,
      url: step.url,
      label: step.label || seq.label,
      stepIndex: seq.index + 1,
      stepTotal: seq.steps.length,
      keepToastOpen: hasMoreAfterCurrent,
    })) as { ok?: boolean; resolvedCompanyUrl?: string } | undefined;

    if (seq.cancelled) return;

    // If a company search step resolved to a canonical /company/<slug>/ page,
    // automatically insert /about/ (and /posts/ for multi-resource plans) right after this step!
    const resolvedBase = typeof resp?.resolvedCompanyUrl === "string" ? resp.resolvedCompanyUrl.trim() : "";
    if (
      step.kind === "company_search" &&
      resolvedBase &&
      /^https:\/\/www\.linkedin\.com\/(company|school)\/[^/?#]+\/$/i.test(resolvedBase)
    ) {
      const toInsert: SyncPlanStep[] = [
        {
          url: `${resolvedBase}about/`,
          kind: "company",
          label: seq.label || step.label || "Company",
        },
      ];
      if (seq.isMultiResourcePlan) {
        toInsert.push({
          url: `${resolvedBase}posts/`,
          kind: "company_posts",
          label: seq.label || step.label || "Company",
        });
      }
      const existingUrls = new Set(seq.steps.map((s) => s.url.toLowerCase()));
      const fresh = toInsert.filter((s) => !existingUrls.has(s.url.toLowerCase()));
      if (fresh.length > 0) {
        seq.steps.splice(seq.index + 1, 0, ...fresh);
      }
    }

    await flushAllQueued(false, 6);
    if (seq.cancelled) return;

    seq.index += 1;
    if (seq.index < seq.steps.length) {
      const nextStep = seq.steps[seq.index];
      seq.runningStep = false;
      try {
        await chrome.tabs.update(tabId, { url: nextStep.url });
      } catch {
        cancelTabSyncSequence(tabId);
      }
      return;
    }

    // All steps finished!
    activeTabSyncSequences.delete(tabId);
    await flushAllQueued(true, 10);
    if (seq.steps.length > 1) {
      try {
        await chrome.tabs.sendMessage(tabId, {
          type: "PULSE_SYNC_TOAST",
          message: `Pulse · Updated ${seq.label || "all resources"} (${seq.steps.length} pages) ✓`,
          state: "done",
        });
      } catch {
        // Tab may have navigated or closed.
      }
    }
  } catch {
    cancelTabSyncSequence(tabId);
  }
}

async function checkAndTriggerPendingSync(tabId: number, tabUrl: string): Promise<void> {
  if (!tabUrl || !/^https:\/\/([^/]+\.)?linkedin\.com\//i.test(tabUrl)) return;
  if (isBlockedLinkedInURL(tabUrl)) {
    cancelTabSyncSequence(tabId);
    return;
  }

  // If this tab is already executing a multi-step sync plan (e.g., Company + Posts + People),
  // advance to the next step directly without re-polling the backend.
  const activeSeq = activeTabSyncSequences.get(tabId);
  if (activeSeq) {
    if (!activeSeq.cancelled && !activeSeq.runningStep) {
      void executeTabSyncStep(tabId, activeSeq);
    }
    return;
  }

  const dedupeKey = `${tabId}:${tabUrl.split("?")[0].split("#")[0].toLowerCase()}`;
  const now = Date.now();
  const prevAt = recentSyncCheckMap.get(dedupeKey) || 0;
  if (now - prevAt < 8_000) return;
  recentSyncCheckMap.set(dedupeKey, now);
  if (recentSyncCheckMap.size > 100) {
    for (const [k, ts] of recentSyncCheckMap) {
      if (now - ts > 30_000) recentSyncCheckMap.delete(k);
    }
  }

  const [cfg, apState] = await Promise.all([getConfig(), getAutopilotState()]);
  if (!cfg.enabled || !cfg.serverUrl || !cfg.ingestToken) return;
  // Don't collide with Autopilot if it owns this tab right now.
  if (apState.status === "running" && apState.tabId === tabId) return;

  // Only query Pulse backend when a Pulse UI tab is open in the browser (never wakes sleeping Drop during unrelated browsing).
  const pulseOpen = await isPulseAppOpenInBrowser(cfg.serverUrl);
  if (!pulseOpen) return;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6_000);
  try {
    const qs = new URLSearchParams({ url: tabUrl, consume: "1" });
    const resp = await fetch(`${cfg.serverUrl}/api/ingest/sync-requests?${qs.toString()}`, {
      method: "GET",
      headers: buildIngestHeaders("X-Pulse-Ingest-Token", cfg.ingestToken),
      signal: controller.signal,
    });
    if (!resp.ok) return;
    const data = (await resp.json()) as {
      matched?: boolean;
      request?: {
        id: string;
        url: string;
        kind: string;
        label?: string;
        steps?: SyncPlanStep[];
      };
    };
    if (!data.matched || !data.request) return;

    const req = data.request;
    const steps: SyncPlanStep[] =
      Array.isArray(req.steps) && req.steps.length > 0
        ? req.steps.map((s) => ({ url: s.url, kind: s.kind, label: s.label }))
        : [{ url: req.url, kind: req.kind, label: req.label }];

    const seq: TabSyncSequence = {
      label: req.label || "",
      steps,
      index: 0,
      isMultiResourcePlan: steps.length > 1,
      cancelled: false,
      runningStep: false,
    };
    activeTabSyncSequences.set(tabId, seq);
    void executeTabSyncStep(tabId, seq);
  } catch {
    // Ignore transient network errors.
  } finally {
    clearTimeout(timeoutId);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  const url = tab.url || "";
  if (!/^https:\/\/([^/]+\.)?linkedin\.com\//i.test(url)) return;
  void checkAndTriggerPendingSync(tabId, url);
});

if (process.env.DEV_HOT_RELOAD === "1") {
  startDevHotReloadPolling(
    { bridgeUrl: "http://127.0.0.1:18999" },
    { reloadExtension: () => chrome.runtime.reload() },
  );
}
