import type { AutopilotConfig, AutopilotState, EnrichmentKind } from "./autopilot";
import type { LastTrackedPost, PulseConfig, PulseDiagnostics, PulseStats } from "./background";
import { derivePopupControls, normalizeBackendUrl, openBackendTab, safeRuntimeMessage } from "./kit";

function sendRuntime<TResp = Record<string, unknown> | null>(
  message: unknown,
  fallback: TResp = null as TResp,
): Promise<TResp> {
  return safeRuntimeMessage<TResp>(chrome.runtime, message, fallback);
}

const enabledToggle = document.getElementById("enabledToggle") as HTMLInputElement;
const enabledLabel = document.getElementById("enabledLabel") as HTMLSpanElement;
const openPulseBtn = document.getElementById("openPulseBtn") as HTMLButtonElement;
const queueCount = document.getElementById("queueCount") as HTMLDivElement;
const capturedCount = document.getElementById("capturedCount") as HTMLDivElement;
const upsertedCount = document.getElementById("upsertedCount") as HTMLDivElement;
const statusBox = document.getElementById("statusBox") as HTMLDivElement;
const diagSummary = document.getElementById("diagSummary") as HTMLSpanElement;
const copyDiagBtn = document.getElementById("copyDiagBtn") as HTMLButtonElement;
const serverUrl = document.getElementById("serverUrl") as HTMLInputElement;
const ingestToken = document.getElementById("ingestToken") as HTMLInputElement;
const lastSync = document.getElementById("lastSync") as HTMLSpanElement;
const saveBtn = document.getElementById("saveBtn") as HTMLButtonElement;
const syncBtn = document.getElementById("syncBtn") as HTMLButtonElement;
const testBtn = document.getElementById("testBtn") as HTMLButtonElement;
const settingsToggleBtn = document.getElementById("settingsToggleBtn") as HTMLButtonElement;
const settingsBackBtn = document.getElementById("settingsBackBtn") as HTMLButtonElement;
const settingsTestBtn = document.getElementById("settingsTestBtn") as HTMLButtonElement;
const mainView = document.getElementById("mainView") as HTMLDivElement;
const settingsView = document.getElementById("settingsView") as HTMLDivElement;

// Autopilot UI controls
const apBadge = document.getElementById("apBadge") as HTMLSpanElement;
const apQuota = document.getElementById("apQuota") as HTMLSpanElement;
const apMessage = document.getElementById("apMessage") as HTMLDivElement;
const apStartBtn = document.getElementById("apStartBtn") as HTMLButtonElement;
const apStopBtn = document.getElementById("apStopBtn") as HTMLButtonElement;
const apMissingAvatarsToggle = document.getElementById("apMissingAvatarsToggle") as HTMLInputElement;

// Post comment collector & quick-track UI controls (shown only on LinkedIn post pages)
const postCollectCard = document.getElementById("postCollectCard") as HTMLDivElement;
const pcBadge = document.getElementById("pcBadge") as HTMLSpanElement;
const pcMessage = document.getElementById("pcMessage") as HTMLDivElement;
const pcTrackBtn = document.getElementById("pcTrackBtn") as HTMLButtonElement;
const pcOpenPulseLink = document.getElementById("pcOpenPulseLink") as HTMLAnchorElement;
const pcStartBtn = document.getElementById("pcStartBtn") as HTMLButtonElement;
const pcStopBtn = document.getElementById("pcStopBtn") as HTMLButtonElement;
const lastTrackedBanner = document.getElementById("lastTrackedBanner") as HTMLDivElement;
const lastTrackedText = document.getElementById("lastTrackedText") as HTMLSpanElement;
const lastTrackedLink = document.getElementById("lastTrackedLink") as HTMLAnchorElement;

const kindInputs: Record<EnrichmentKind, HTMLInputElement> = {
  profiles: document.getElementById("apKindProfiles") as HTMLInputElement,
  conversations: document.getElementById("apKindConversations") as HTMLInputElement,
  posts: document.getElementById("apKindPosts") as HTMLInputElement,
  organizations: document.getElementById("apKindOrganizations") as HTMLInputElement,
  follows: document.getElementById("apKindFollows") as HTMLInputElement,
};

const kindCounts: Record<EnrichmentKind, HTMLSpanElement> = {
  profiles: document.getElementById("apCountProfiles") as HTMLSpanElement,
  conversations: document.getElementById("apCountConversations") as HTMLSpanElement,
  posts: document.getElementById("apCountPosts") as HTMLSpanElement,
  organizations: document.getElementById("apCountOrganizations") as HTMLSpanElement,
  follows: document.getElementById("apCountFollows") as HTMLSpanElement,
};

let latestDiag: PulseDiagnostics | null = null;
let latestApConfig: AutopilotConfig | null = null;
let latestServerUrl = "";
let pollTimer: ReturnType<typeof setInterval> | null = null;
let pcPollTimer: ReturnType<typeof setInterval> | null = null;
let syncPollTimer: ReturnType<typeof setInterval> | null = null;
let manualSyncInFlight = false;
let settingsOpen = false;
let settingsAutoChecked = false;

function setSettingsOpen(open: boolean) {
  settingsOpen = open;
  mainView.hidden = open;
  settingsView.hidden = !open;
  settingsToggleBtn.classList.toggle("active", open);
  settingsToggleBtn.textContent = open ? "Back" : "Settings";
}

function setStatus(kind: "ok" | "err" | "info", msg: string) {
  statusBox.className = `status ${kind}`;
  statusBox.textContent = msg;
}

function renderDiag(diag?: PulseDiagnostics) {
  latestDiag = diag || null;
  if (!diag || (diag.contentBoots === 0 && diag.injectedPings === 0)) {
    diagSummary.textContent = "Hook: none yet (reload LinkedIn tab)";
    return;
  }
  const p = diag.lastPageDiag;
  if (!p) {
    diagSummary.textContent = `Hook: content=${diag.contentBoots}, main=0`;
    return;
  }
  diagSummary.textContent = `Hook: fetch=${p.fetchSeen} flag=${p.flagshipMatched || 0} voy=${p.voyagerMatched} emit=${p.emitted}`;
}

function renderAutopilot(cfg?: AutopilotConfig, state?: AutopilotState, configured?: boolean) {
  if (!cfg || !state) return;
  latestApConfig = cfg;

  const statusLabels: Record<AutopilotState["status"], string> = {
    idle: "Idle",
    running: "Running",
    blocked: "Blocked",
  };
  apBadge.textContent = statusLabels[state.status] || "Idle";
  apBadge.className = `ap-badge ${state.status}`;
  apQuota.textContent = `${state.visitedToday} visited`;

  const isRunning = state.status === "running";
  for (const kind of Object.keys(kindInputs) as EnrichmentKind[]) {
    kindInputs[kind].checked = Boolean(cfg.kinds[kind]);
    kindInputs[kind].disabled = isRunning;
    kindCounts[kind].textContent = String(state.serverCounts?.[kind] ?? 0);
  }
  apMissingAvatarsToggle.checked = Boolean(cfg.includeMissingAvatars);

  apMessage.textContent = state.blockedReason || state.lastMessage || "Idle.";
  apMessage.className = state.status === "blocked" ? "ap-msg err" : "ap-msg";

  apStartBtn.hidden = isRunning;
  apStartBtn.disabled = !configured;
  apStopBtn.hidden = !isRunning;

  if (isRunning && pollTimer === null) {
    pollTimer = setInterval(() => {
      void refresh();
    }, 2000);
  } else if (!isRunning && pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function renderLastTracked(last?: LastTrackedPost | null) {
  if (!last || (!last.id && !last.error)) {
    lastTrackedBanner.hidden = true;
    return;
  }
  // Only show recent right-click track results (within last 15 minutes) when not on that post card.
  const ageMs = last.trackedAt ? Date.now() - Date.parse(last.trackedAt) : Number.POSITIVE_INFINITY;
  if (ageMs > 15 * 60_000) {
    lastTrackedBanner.hidden = true;
    return;
  }
  lastTrackedBanner.hidden = false;
  if (last.error) {
    lastTrackedText.textContent = last.error;
    lastTrackedLink.hidden = true;
  } else {
    lastTrackedText.textContent = `Tracked: ${last.title || last.url}`;
    lastTrackedLink.href = last.pulseUrl;
    lastTrackedLink.hidden = !last.pulseUrl;
  }
}

function renderState(res: {
  config: PulseConfig;
  stats: PulseStats;
  queueLength: number;
  syncing?: boolean;
  diag?: PulseDiagnostics;
  autopilotConfig?: AutopilotConfig;
  autopilotState?: AutopilotState;
  lastTrackedPost?: LastTrackedPost | null;
}) {
  latestServerUrl = res.config.serverUrl || "";
  enabledToggle.checked = res.config.enabled;
  enabledLabel.textContent = res.config.enabled ? "Active" : "Paused";
  const normalizedBackendUrl = normalizeBackendUrl(latestServerUrl);
  openPulseBtn.disabled = !normalizedBackendUrl;
  openPulseBtn.title = normalizedBackendUrl
    ? `Open ${normalizedBackendUrl}`
    : "Configure Pulse Server URL in Settings first";
  if (document.activeElement !== serverUrl) {
    serverUrl.value = res.config.serverUrl || "";
  }
  if (document.activeElement !== ingestToken) {
    ingestToken.value = res.config.ingestToken || "";
  }
  queueCount.textContent = String(res.queueLength);
  capturedCount.textContent = String(res.stats.capturedToday);
  upsertedCount.textContent = String(res.stats.upsertedToday);
  lastSync.textContent = res.stats.lastSyncAt
    ? `Last sync: ${new Date(res.stats.lastSyncAt).toLocaleTimeString()}`
    : "Last sync: —";
  renderDiag(res.diag);

  const configured = Boolean(res.config.serverUrl && res.config.ingestToken);
  if (!settingsAutoChecked) {
    settingsAutoChecked = true;
    if (!configured) setSettingsOpen(true);
  }
  renderAutopilot(res.autopilotConfig, res.autopilotState, configured);
  renderLastTracked(res.lastTrackedPost);
  pcTrackBtn.disabled = !configured;

  const isSyncing = Boolean(res.syncing) || manualSyncInFlight;
  const popupControls = derivePopupControls({
    active: res.config.enabled,
    autopilotRunning: res.autopilotState?.status === "running",
    skipUnchanged: false,
    queuedCount: res.queueLength,
    syncingNow: isSyncing,
    lastError: res.stats.lastError || "",
  });
  syncBtn.disabled = !configured || popupControls.syncButtonDisabled;
  syncBtn.textContent = isSyncing
    ? res.queueLength > 0
      ? `Syncing (${res.queueLength} left)…`
      : popupControls.syncButtonLabel
    : popupControls.syncButtonLabel;

  if (isSyncing && syncPollTimer === null) {
    syncPollTimer = setInterval(() => {
      void refresh();
    }, 500);
  } else if (!isSyncing && syncPollTimer !== null) {
    clearInterval(syncPollTimer);
    syncPollTimer = null;
  }

  if (!configured) {
    setStatus("info", "Paste your Pulse Server URL and Ingest Token below.");
  } else if (isSyncing) {
    setStatus(
      "info",
      res.queueLength > 0
        ? `Pushing queue to Pulse (${res.queueLength} remaining)… New captures paused until 0.`
        : "Finishing sync to Pulse…",
    );
  } else if (popupControls.showErrorBanner) {
    setStatus("err", res.stats.lastError);
  } else if (!res.config.enabled) {
    setStatus("info", "Capture paused. Toggle Active to resume.");
  } else {
    setStatus("ok", "Ready. Passive capture active on linkedin.com.");
  }
}

async function refresh() {
  const res = await sendRuntime<Parameters<typeof renderState>[0] | null>({ type: "PULSE_GET_STATE" }, null);
  if (res) renderState(res);
}

enabledToggle.addEventListener("change", async () => {
  await sendRuntime({
    type: "PULSE_SET_CONFIG",
    config: { enabled: enabledToggle.checked },
  });
  await refresh();
});

openPulseBtn.addEventListener("click", (e) => {
  void (async () => {
    const res = await openBackendTab(latestServerUrl, {
      forceNewTab: e.metaKey || e.ctrlKey || e.shiftKey,
    });
    if (!res.ok) setSettingsOpen(true);
  })();
});

settingsToggleBtn.addEventListener("click", () => {
  setSettingsOpen(!settingsOpen);
});

settingsBackBtn.addEventListener("click", () => {
  setSettingsOpen(false);
});

saveBtn.addEventListener("click", async () => {
  const url = serverUrl.value.trim().replace(/\/+$/, "");
  const token = ingestToken.value.trim();
  await sendRuntime({
    type: "PULSE_SET_CONFIG",
    config: { serverUrl: url, ingestToken: token },
  });
  setStatus("ok", "Settings saved.");
  if (url && token) setSettingsOpen(false);
  await refresh();
});

async function runConnectionTest() {
  setStatus("info", "Testing connection (waking Drop if sleeping)…");
  const res = await sendRuntime<{ ok?: boolean; label?: string; error?: string } | null>({ type: "PULSE_PING" }, null);
  if (res?.ok) {
    setStatus("ok", `Connected to Pulse (${res.label || "OK"}).`);
    await sendRuntime({ type: "PULSE_AUTOPILOT_REFRESH" });
    await refresh();
  } else {
    setStatus("err", res?.error || "Connection failed.");
  }
}

testBtn.addEventListener("click", () => void runConnectionTest());
settingsTestBtn.addEventListener("click", () => void runConnectionTest());

syncBtn.addEventListener("click", async () => {
  if (manualSyncInFlight || syncBtn.disabled) return;
  manualSyncInFlight = true;
  syncBtn.disabled = true;
  syncBtn.textContent = "Syncing…";
  setStatus("info", "Pushing queue to Pulse until 0… New captures paused.");
  if (syncPollTimer === null) {
    syncPollTimer = setInterval(() => {
      void refresh();
    }, 500);
  }
  try {
    const res = await sendRuntime<{ ok?: boolean; batches?: number; upserted?: number; remaining?: number; error?: string } | null>({ type: "PULSE_FLUSH_NOW" }, null);
    manualSyncInFlight = false;
    await refresh();
    if (res?.ok) {
      const batchTxt = (res.batches ?? 0) > 1 ? ` in ${res.batches} batches` : "";
      setStatus("ok", `Synced${batchTxt}! Upserted ${res.upserted ?? 0} records (${res.remaining ?? 0} remaining).`);
    } else {
      setStatus("err", res?.error || "Sync failed.");
    }
  } finally {
    manualSyncInFlight = false;
    if (syncPollTimer !== null) {
      clearInterval(syncPollTimer);
      syncPollTimer = null;
    }
  }
});

copyDiagBtn.addEventListener("click", async () => {
  const payload = JSON.stringify(latestDiag || { note: "no diagnostics yet" }, null, 2);
  try {
    await navigator.clipboard.writeText(payload);
    copyDiagBtn.textContent = "Copied!";
    setTimeout(() => {
      copyDiagBtn.textContent = "Copy debug";
    }, 1500);
  } catch {
    setStatus("err", "Clipboard write failed.");
  }
});

for (const kind of Object.keys(kindInputs) as EnrichmentKind[]) {
  kindInputs[kind].addEventListener("change", async () => {
    const nextKinds = {
      ...(latestApConfig?.kinds || {
        profiles: true,
        conversations: true,
        posts: true,
        organizations: true,
        follows: true,
      }),
      [kind]: kindInputs[kind].checked,
    };
    await sendRuntime({
      type: "PULSE_AUTOPILOT_SET_CONFIG",
      config: { kinds: nextKinds },
    });
    await refresh();
  });
}

apMissingAvatarsToggle.addEventListener("change", async () => {
  await sendRuntime({
    type: "PULSE_AUTOPILOT_SET_CONFIG",
    config: { includeMissingAvatars: apMissingAvatarsToggle.checked },
  });
  await sendRuntime({ type: "PULSE_AUTOPILOT_REFRESH" });
  await refresh();
});

apStartBtn.addEventListener("click", async () => {
  apMessage.textContent = "Loading enrichment queue…";
  apMessage.className = "ap-msg";
  const res = await sendRuntime<{ ok?: boolean; error?: string } | null>({ type: "PULSE_AUTOPILOT_START" }, null);
  if (!res?.ok && res?.error) {
    apMessage.textContent = res.error;
    apMessage.className = "ap-msg err";
  }
  await refresh();
});

apStopBtn.addEventListener("click", async () => {
  await sendRuntime({ type: "PULSE_AUTOPILOT_STOP" });
  await refresh();
});

async function refreshPostCollector() {
  const res = await sendRuntime<{
    ok?: boolean;
    isPostPage?: boolean;
    isCreatorPosts?: boolean;
    isConnectionsPage?: boolean;
    isCatchupPage?: boolean;
    isFollowersPage?: boolean;
    isFollowingPage?: boolean;
    running?: boolean;
    expanded?: number;
    maxExpansions?: number;
    message?: string;
  } | null>({ type: "PULSE_COLLECT_COMMENTS_STATUS" }, null);
  if (
    !res ||
    (!res.isPostPage &&
      !res.isCreatorPosts &&
      !res.isConnectionsPage &&
      !res.isCatchupPage &&
      !res.isFollowersPage &&
      !res.isFollowingPage)
  ) {
    postCollectCard.hidden = true;
    if (pcPollTimer !== null) {
      clearInterval(pcPollTimer);
      pcPollTimer = null;
    }
    return;
  }
  postCollectCard.hidden = false;
  const running = Boolean(res.running);
  const titleEl = postCollectCard.querySelector(".ap-title");
  if (res.isConnectionsPage || res.isCatchupPage || res.isFollowersPage || res.isFollowingPage) {
    const label = res.isConnectionsPage
      ? "Connections"
      : res.isCatchupPage
        ? "Catch Up"
        : res.isFollowersPage
          ? "Followers"
          : "Following";
    if (titleEl) titleEl.textContent = `LinkedIn ${label}`;
    pcTrackBtn.hidden = true;
    pcStartBtn.textContent = `Load all ${label.toLowerCase()}`;
    pcBadge.textContent = running ? `Loading (${res.expanded || 0})` : label;
    pcMessage.textContent =
      res.message || `Scroll & click Load more automatically to sync all ${label.toLowerCase()} into Pulse.`;
  } else if (res.isCreatorPosts) {
    if (titleEl) titleEl.textContent = "My Posts Analytics";
    pcTrackBtn.hidden = true;
    pcStartBtn.textContent = "Load all posts";
    pcBadge.textContent = running ? `Loading (${res.expanded || 0}/${res.maxExpansions || 20})` : "Creator";
    pcMessage.textContent =
      res.message || "Load more posts slowly (3.5–6.5s) to sync all post analytics to Pulse.";
  } else {
    if (titleEl) titleEl.textContent = "This LinkedIn Post";
    pcTrackBtn.hidden = false;
    pcStartBtn.textContent = "Collect comments";
    pcBadge.textContent = running ? `Running (${res.expanded || 0}/${res.maxExpansions || 60})` : "Post";
    pcMessage.textContent =
      res.message || "Sorts by Most recent, scrolls down, clicks More & See reply to capture every comment.";
  }
  pcBadge.className = running ? "ap-badge running" : "ap-badge";
  pcStartBtn.hidden = running;
  pcStopBtn.hidden = !running;

  if (running && pcPollTimer === null) {
    pcPollTimer = setInterval(() => {
      void refreshPostCollector();
      void refresh();
    }, 1500);
  } else if (!running && pcPollTimer !== null) {
    clearInterval(pcPollTimer);
    pcPollTimer = null;
  }
}

pcTrackBtn.addEventListener("click", async () => {
  pcTrackBtn.disabled = true;
  pcMessage.textContent = "Adding post to Pulse Tracked Posts…";
  pcMessage.className = "ap-msg";
  const res = await sendRuntime<{
    ok?: boolean;
    tracked?: LastTrackedPost;
    error?: string;
  } | null>({ type: "PULSE_TRACK_CURRENT_POST" }, null);
  pcTrackBtn.disabled = false;
  if (res?.ok && res.tracked) {
    pcBadge.textContent = "Tracked ✓";
    pcBadge.className = "ap-badge running";
    pcMessage.textContent = `Tracked: ${res.tracked.title}. Sorting by Most recent & collecting all comments…`;
    if (res.tracked.pulseUrl) {
      pcOpenPulseLink.href = res.tracked.pulseUrl;
      pcOpenPulseLink.hidden = false;
    }
    await sendRuntime({ type: "PULSE_COLLECT_COMMENTS_START", maxExpansions: 60 });
    await refreshPostCollector();
    await refresh();
  } else {
    pcMessage.textContent = res?.error || "Failed to track post.";
    pcMessage.className = "ap-msg err";
  }
});

pcStartBtn.addEventListener("click", async () => {
  pcMessage.textContent = "Starting automatic capture…";
  await sendRuntime({ type: "PULSE_COLLECT_COMMENTS_START" });
  await refreshPostCollector();
});

pcStopBtn.addEventListener("click", async () => {
  await sendRuntime({ type: "PULSE_COLLECT_COMMENTS_STOP" });
  await refreshPostCollector();
});

// Live popup auto-refresh: update QUEUED / CAPTURED / UPSERTED / status / collector
// automatically whenever background storage changes or every 2s while popup is open.
let storageRefreshTimer: ReturnType<typeof setTimeout> | null = null;
const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
  if (areaName !== "local") return;
  if (
    changes.pulse_queue ||
    changes.pulse_stats ||
    changes.pulse_diag ||
    changes.pulse_autopilot_state ||
    changes.pulse_last_tracked_post
  ) {
    if (storageRefreshTimer !== null) clearTimeout(storageRefreshTimer);
    storageRefreshTimer = setTimeout(() => {
      storageRefreshTimer = null;
      void refresh();
    }, 150);
  }
};
chrome.storage.onChanged.addListener(onStorageChanged);

const livePopupTimer = setInterval(() => {
  void refresh();
  void refreshPostCollector();
}, 2000);

window.addEventListener("unload", () => {
  chrome.storage.onChanged.removeListener(onStorageChanged);
  clearInterval(livePopupTimer);
  if (storageRefreshTimer !== null) clearTimeout(storageRefreshTimer);
  if (pollTimer !== null) clearInterval(pollTimer);
  if (pcPollTimer !== null) clearInterval(pcPollTimer);
  if (syncPollTimer !== null) clearInterval(syncPollTimer);
});

void refreshPostCollector();
void refresh().then(() => {
  // Opportunistically fetch fresh missing-item counts when popup opens and server is configured.
  if (serverUrl.value.trim() && ingestToken.value.trim()) {
    void sendRuntime({ type: "PULSE_AUTOPILOT_REFRESH" }).then(() => refresh());
  }
});
