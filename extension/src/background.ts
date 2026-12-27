// Manifest V3 Background Service Worker for PocketContext Pulse.
// Owns persistent queue (chrome.storage.local), local dedup ring buffer,
// Drop sleep/wake-friendly batching, exponential retry, and popup state API.

import type { CapturedVoyagerItem } from "./filter";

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

const STORAGE_CONFIG = "pulse_config";
const STORAGE_QUEUE = "pulse_queue";
const STORAGE_SEEN = "pulse_seen_hashes";
const STORAGE_STATS = "pulse_stats";

const MAX_QUEUE_ITEMS = 180;
const MAX_SEEN_HASHES = 600;
const BATCH_SIZE = 12;
const MAX_BATCH_BYTES = 3_200_000; // stay well below server 5 MiB limit
const FLUSH_ALARM = "pulse_periodic_flush";

let flushing = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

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
  // Wait 20 seconds so rapid scrolling batches into one request and avoids waking Drop repeatedly.
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void flushQueue(false);
  }, 20_000);
}

async function enqueueItem(item: CapturedVoyagerItem) {
  const cfg = await getConfig();
  if (!cfg.enabled) return;

  const seen = await getSeen();
  if (seen.includes(item.fingerprint)) return;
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
}

async function flushQueue(manual: boolean): Promise<{ ok: boolean; upserted: number; remaining: number; error?: string }> {
  if (flushing) {
    const q = await getQueue();
    return { ok: true, upserted: 0, remaining: q.length };
  }
  flushing = true;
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
      const itemBytes = item.body_text.length + item.url.length + 256;
      if (batch.length > 0 && batchBytes + itemBytes > MAX_BATCH_BYTES) break;
      batch.push(item);
      batchBytes += itemBytes;
    }

    const voyagerPayloads = batch
      .map((item) => {
        try {
          return {
            url: item.url,
            page_url: item.page_url,
            captured_at: item.captured_at,
            body: JSON.parse(item.body_text),
          };
        } catch {
          return null;
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (voyagerPayloads.length === 0) {
      const rest = queue.slice(batch.length);
      await saveQueue(rest);
      return { ok: true, upserted: 0, remaining: rest.length };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25_000); // generous for Drop cold wake
    try {
      const resp = await fetch(`${cfg.serverUrl}/api/ingest/batch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Pulse-Ingest-Token": cfg.ingestToken,
        },
        body: JSON.stringify({
          source: "extension",
          surface: batch[0].surface,
          page_url: batch[0].page_url,
          observed_at: new Date().toISOString(),
          voyager_payloads: voyagerPayloads,
        }),
        signal: controller.signal,
      });

      if (resp.status === 401 || resp.status === 403) {
        stats.lastError = "Ingest token rejected or revoked (HTTP 401). Generate a new token in Pulse.";
        stats.consecutiveFailures += 1;
        stats.backoffUntil = Date.now() + 5 * 60_000;
        await saveStats(stats);
        return { ok: false, upserted: 0, remaining: queue.length, error: stats.lastError };
      }

      if (!resp.ok) {
        const delayMs = Math.min(300_000, 15_000 * Math.pow(2, stats.consecutiveFailures));
        stats.lastError = `Server returned HTTP ${resp.status}; retrying automatically`;
        stats.consecutiveFailures += 1;
        stats.backoffUntil = Date.now() + delayMs;
        await saveStats(stats);
        return { ok: false, upserted: 0, remaining: queue.length, error: stats.lastError };
      }

      const data = (await resp.json()) as { items_upserted?: number };
      const upserted = Number(data.items_upserted || 0);
      const rest = queue.slice(batch.length);
      await saveQueue(rest);

      stats.upsertedToday += upserted;
      stats.lastSyncAt = new Date().toISOString();
      stats.lastError = "";
      stats.consecutiveFailures = 0;
      stats.backoffUntil = 0;
      await saveStats(stats);

      return { ok: true, upserted, remaining: rest.length };
    } catch (err) {
      const delayMs = Math.min(300_000, 15_000 * Math.pow(2, stats.consecutiveFailures));
      stats.lastError = err instanceof Error ? err.message : "Network error";
      stats.consecutiveFailures += 1;
      stats.backoffUntil = Date.now() + delayMs;
      await saveStats(stats);
      return { ok: false, upserted: 0, remaining: queue.length, error: stats.lastError };
    } finally {
      clearTimeout(timeoutId);
    }
  } finally {
    flushing = false;
  }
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
      headers: { "X-Pulse-Ingest-Token": cfg.ingestToken },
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

// Keep periodic flush alarm registered so queued items sync even if MV3 worker sleeps.
chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) {
    void flushQueue(false);
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "PULSE_CAPTURE" && msg.item) {
    void enqueueItem(msg.item as CapturedVoyagerItem);
    return false;
  }
  if (msg.type === "PULSE_GET_STATE") {
    Promise.all([getConfig(), getStats(), getQueue()]).then(([config, stats, queue]) => {
      sendResponse({ config, stats, queueLength: queue.length });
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
    flushQueue(true).then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === "PULSE_CLEAR_QUEUE") {
    saveQueue([]).then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});
