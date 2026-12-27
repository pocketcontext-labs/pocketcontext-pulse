// Runs in the ISOLATED world on https://www.linkedin.com/*.
// Bridges captured Voyager payloads from injected.ts to the background Service Worker.

import type { CapturedVoyagerItem } from "./filter";

const MSG_SOURCE = "pocketcontext-pulse-main";

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  if (event.origin !== window.location.origin) return;
  const data = event.data as { source?: string; item?: CapturedVoyagerItem } | null;
  if (!data || data.source !== MSG_SOURCE || !data.item) return;

  try {
    chrome.runtime.sendMessage({ type: "PULSE_CAPTURE", item: data.item }, () => {
      // Suppress unchecked runtime.lastError when service worker restarts.
      void chrome.runtime.lastError;
    });
  } catch {
    // Ignore extension context invalidation after reload.
  }
});
