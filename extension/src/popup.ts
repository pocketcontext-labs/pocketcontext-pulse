import type { PulseConfig, PulseDiagnostics, PulseStats } from "./background";

const enabledToggle = document.getElementById("enabledToggle") as HTMLInputElement;
const enabledLabel = document.getElementById("enabledLabel") as HTMLSpanElement;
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

let latestDiag: PulseDiagnostics | null = null;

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

function renderState(res: {
  config: PulseConfig;
  stats: PulseStats;
  queueLength: number;
  diag?: PulseDiagnostics;
}) {
  enabledToggle.checked = res.config.enabled;
  enabledLabel.textContent = res.config.enabled ? "Active" : "Paused";
  serverUrl.value = res.config.serverUrl || "";
  ingestToken.value = res.config.ingestToken || "";
  queueCount.textContent = String(res.queueLength);
  capturedCount.textContent = String(res.stats.capturedToday);
  upsertedCount.textContent = String(res.stats.upsertedToday);
  lastSync.textContent = res.stats.lastSyncAt
    ? `Last sync: ${new Date(res.stats.lastSyncAt).toLocaleTimeString()}`
    : "Last sync: —";
  renderDiag(res.diag);

  if (!res.config.serverUrl || !res.config.ingestToken) {
    setStatus("info", "Paste your Pulse Server URL and Ingest Token below.");
  } else if (res.stats.lastError) {
    setStatus("err", res.stats.lastError);
  } else if (!res.config.enabled) {
    setStatus("info", "Capture paused. Toggle Active to resume.");
  } else {
    setStatus("ok", "Ready. Passive capture active on linkedin.com.");
  }
}

async function refresh() {
  const res = await chrome.runtime.sendMessage({ type: "PULSE_GET_STATE" });
  if (res) renderState(res);
}

enabledToggle.addEventListener("change", async () => {
  await chrome.runtime.sendMessage({
    type: "PULSE_SET_CONFIG",
    config: { enabled: enabledToggle.checked },
  });
  await refresh();
});

saveBtn.addEventListener("click", async () => {
  const url = serverUrl.value.trim().replace(/\/+$/, "");
  const token = ingestToken.value.trim();
  await chrome.runtime.sendMessage({
    type: "PULSE_SET_CONFIG",
    config: { serverUrl: url, ingestToken: token },
  });
  setStatus("ok", "Settings saved.");
  await refresh();
});

testBtn.addEventListener("click", async () => {
  setStatus("info", "Testing connection (waking Drop if sleeping)…");
  const res = await chrome.runtime.sendMessage({ type: "PULSE_PING" });
  if (res?.ok) {
    setStatus("ok", `Connected to Pulse (${res.label || "OK"}).`);
  } else {
    setStatus("err", res?.error || "Connection failed.");
  }
});

syncBtn.addEventListener("click", async () => {
  setStatus("info", "Syncing queued captures…");
  const res = await chrome.runtime.sendMessage({ type: "PULSE_FLUSH_NOW" });
  if (res?.ok) {
    setStatus("ok", `Synced! Upserted ${res.upserted} records (${res.remaining} remaining).`);
  } else {
    setStatus("err", res?.error || "Sync failed.");
  }
  await refresh();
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

void refresh();
