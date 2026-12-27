// Runs in the ISOLATED world on https://*.linkedin.com/*.
// Bridges captured Voyager payloads and passive diagnostics from injected.ts
// to the background Service Worker.

import { sanitizeUrlForDiagnostics, type CapturedVoyagerItem, type PulsePageDiag } from "./filter";

const MSG_SOURCE = "pocketcontext-pulse-main";

try {
  chrome.runtime.sendMessage(
    {
      type: "PULSE_CONTENT_BOOT",
      pagePath: sanitizeUrlForDiagnostics(window.location.href),
    },
    () => {
      void chrome.runtime.lastError;
    },
  );
} catch {
  // Ignore extension context invalidation after reload.
}

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  if (event.origin !== window.location.origin) return;
  const data = event.data as {
    source?: string;
    item?: CapturedVoyagerItem;
    diag?: PulsePageDiag;
  } | null;
  if (!data || data.source !== MSG_SOURCE) return;

  try {
    if (data.item) {
      chrome.runtime.sendMessage({ type: "PULSE_CAPTURE", item: data.item }, () => {
        // Suppress unchecked runtime.lastError when service worker restarts.
        void chrome.runtime.lastError;
      });
    } else if (data.diag) {
      chrome.runtime.sendMessage({ type: "PULSE_DIAG", diag: data.diag }, () => {
        void chrome.runtime.lastError;
      });
    }
  } catch {
    // Ignore extension context invalidation after reload.
  }
});
