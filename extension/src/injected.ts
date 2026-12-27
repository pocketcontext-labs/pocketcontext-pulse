// Runs in the MAIN world of https://*.linkedin.com/* at document_start.
// Strictly passive & read-only: NEVER initiates extra requests, NEVER modifies
// LinkedIn requests/responses, and NEVER mutates the DOM.

import {
  classifySurface,
  fingerprintPayload,
  isRelevantVoyagerURL,
  looksLikeEntityPayload,
  type CapturedVoyagerItem,
} from "./filter";

const MSG_SOURCE = "pocketcontext-pulse-main";
const seenBprIds = new Set<string>();

function emit(url: string, bodyText: string) {
  if (!looksLikeEntityPayload(bodyText)) return;
  const pageUrl = window.location.href;
  const item: CapturedVoyagerItem = {
    url,
    page_url: pageUrl,
    captured_at: new Date().toISOString(),
    surface: classifySurface(pageUrl, url),
    fingerprint: fingerprintPayload(url, bodyText),
    body_text: bodyText,
  };
  try {
    window.postMessage({ source: MSG_SOURCE, item }, window.location.origin);
  } catch {
    // Ignore cross-origin or serialization errors silently.
  }
}

// 1. Passive read-only wrapper on window.fetch
const origFetch = window.fetch;
if (typeof origFetch === "function") {
  window.fetch = function pulseFetchWrapper(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const reqUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input?.url || "";

    const promise = origFetch.call(this, input, init);
    promise
      .then((res) => {
        if (!res.ok) return;
        const effectiveUrl = res.url || reqUrl;
        if (!isRelevantVoyagerURL(effectiveUrl) && !isRelevantVoyagerURL(reqUrl)) return;
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (ct && !ct.includes("json") && !ct.includes("vnd.linkedin") && !ct.includes("text/plain")) {
          return;
        }
        return res
          .clone()
          .text()
          .then((text) => emit(effectiveUrl || reqUrl, text))
          .catch(() => {});
      })
      .catch(() => {});
    return promise;
  };
}

// 2. Passive read-only wrapper on XMLHttpRequest
const origOpen = XMLHttpRequest.prototype.open;
const origSend = XMLHttpRequest.prototype.send;
const xhrUrls = new WeakMap<XMLHttpRequest, string>();

XMLHttpRequest.prototype.open = function pulseXhrOpen(
  method: string,
  url: string | URL,
  async?: boolean,
  username?: string | null,
  password?: string | null,
) {
  xhrUrls.set(this, typeof url === "string" ? url : url.toString());
  return origOpen.call(this, method, url, async ?? true, username ?? null, password ?? null);
};

XMLHttpRequest.prototype.send = function pulseXhrSend(body?: Document | XMLHttpRequestBodyInit | null) {
  const url = xhrUrls.get(this) || "";
  if (isRelevantVoyagerURL(url)) {
    this.addEventListener("load", () => {
      try {
        if (this.status < 200 || this.status >= 300) return;
        const finalUrl = this.responseURL || url;
        if (this.responseType === "" || this.responseType === "text") {
          emit(finalUrl, this.responseText || "");
        } else if (this.responseType === "json" && this.response) {
          emit(finalUrl, JSON.stringify(this.response));
        } else if (this.responseType === "blob" && this.response instanceof Blob) {
          void this.response
            .text()
            .then((t) => emit(finalUrl, t))
            .catch(() => {});
        }
      } catch {
        // Ignore read failures.
      }
    });
  }
  return origSend.call(this, body);
};

// 3. Passive reader of LinkedIn SSR embedded JSON (<code id="bpr-guid-...">)
function scanEmbeddedBprBlocks() {
  const nodes = document.querySelectorAll<HTMLElement>('code[id^="bpr-guid-"]');
  for (const node of nodes) {
    if (!node.id || seenBprIds.has(node.id)) continue;
    const text = (node.textContent || "").trim();
    if (!looksLikeEntityPayload(text)) continue;
    seenBprIds.add(node.id);
    emit(`ssr://linkedin/${node.id}`, text);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    scanEmbeddedBprBlocks();
    setTimeout(scanEmbeddedBprBlocks, 1500);
  });
} else {
  scanEmbeddedBprBlocks();
}

// Re-scan gently on SPA route transitions.
let lastHref = window.location.href;
setInterval(() => {
  if (window.location.href !== lastHref) {
    lastHref = window.location.href;
    setTimeout(scanEmbeddedBprBlocks, 1200);
  }
}, 2000);
