// Runs in the MAIN world of https://*.linkedin.com/* at document_start.
// Strictly passive & read-only: NEVER initiates extra requests, NEVER modifies
// LinkedIn requests/responses, and NEVER mutates the DOM.

import {
  classifySurface,
  explainEntityPayload,
  explainVoyagerURL,
  fingerprintPayload,
  isFlagshipWebURL,
  isStaticAssetURL,
  probeBodyStructure,
  sanitizeUrlForDiagnostics,
  type CapturedVoyagerItem,
  type PulseDiagEvent,
  type PulsePageDiag,
  type PulsePerfEntry,
  type PulseScriptStats,
} from "./filter";
import { extractStructuredBatchFromDOM } from "./dom";
import { countStructuredEntities, extractFlagshipBatch } from "./flagship";

const MSG_SOURCE = "pocketcontext-pulse-main";
const MAX_DIAG_EVENTS = 40;
const seenBprIds = new Set<string>();
const seenComoHashes = new Set<string>();
const seenDomHashes = new Set<string>();

let fetchWrapperRef: typeof window.fetch | null = null;
let xhrSendRef: typeof XMLHttpRequest.prototype.send | null = null;

const diag: PulsePageDiag = {
  isIframe: window !== window.top,
  pagePath: sanitizeUrlForDiagnostics(window.location.href),
  readyState: document.readyState,
  bootedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  fetchStillPatched: false,
  xhrStillPatched: false,
  serviceWorker: "",
  iframes: [],
  fetchSeen: 0,
  xhrSeen: 0,
  bprNodesFound: 0,
  allCodeNodes: 0,
  scriptStats: {
    total: 0,
    jsonType: 0,
    withEntityUrn: 0,
    withIncluded: 0,
    withRscHints: 0,
    sampleTags: [],
  },
  perfResources: [],
  voyagerMatched: 0,
  flagshipMatched: 0,
  emitted: 0,
  dropReasons: {},
  recent: [],
};

let diagTimer: ReturnType<typeof setTimeout> | null = null;

function collectEnvironmentStats() {
  diag.pagePath = sanitizeUrlForDiagnostics(window.location.href);
  diag.readyState = document.readyState;
  diag.fetchStillPatched = fetchWrapperRef !== null && window.fetch === fetchWrapperRef;
  diag.xhrStillPatched = xhrSendRef !== null && XMLHttpRequest.prototype.send === xhrSendRef;
  try {
    const swUrl = navigator.serviceWorker?.controller?.scriptURL || "";
    diag.serviceWorker = swUrl ? sanitizeUrlForDiagnostics(swUrl) : "";
  } catch {
    diag.serviceWorker = "";
  }

  try {
    const frames = Array.from(document.querySelectorAll("iframe"));
    diag.iframes = frames.slice(0, 10).map((f) => {
      const src = f.getAttribute("src") || "";
      const id = f.id ? `#${f.id}` : "";
      const name = f.name ? `[name=${f.name.slice(0, 30)}]` : "";
      return `${id}${name} ${src ? sanitizeUrlForDiagnostics(src) : "(no-src)"}`.trim();
    });
  } catch {
    diag.iframes = [];
  }

  try {
    const scripts = Array.from(document.querySelectorAll("script"));
    const stats: PulseScriptStats = {
      total: scripts.length,
      jsonType: 0,
      withEntityUrn: 0,
      withIncluded: 0,
      withRscHints: 0,
      sampleTags: [],
    };
    for (const s of scripts) {
      const t = (s.type || "").toLowerCase();
      if (t.includes("json")) stats.jsonType += 1;
      const txt = s.textContent || "";
      if (!txt) continue;
      let hit = false;
      if (txt.includes("entityUrn")) {
        stats.withEntityUrn += 1;
        hit = true;
      }
      if (txt.includes('"included"')) {
        stats.withIncluded += 1;
        hit = true;
      }
      if (
        txt.includes("__next_f") ||
        txt.includes("rsc") ||
        txt.includes("flagship") ||
        txt.includes("rehydrate") ||
        txt.includes("voyager")
      ) {
        stats.withRscHints += 1;
        hit = true;
      }
      if (hit && stats.sampleTags.length < 8) {
        const tagDesc = `id=${s.id || "-"} type=${s.type || "js"} len=${txt.length} head=${txt
          .trimStart()
          .slice(0, 40)
          .replace(/\s+/g, " ")
          .replace(/[^a-zA-Z0-9_.$:({[\]"'=/ -]/g, "_")}`;
        stats.sampleTags.push(tagDesc);
      }
    }
    diag.scriptStats = stats;
  } catch {
    // Ignore script inspection errors.
  }

  try {
    const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    const perf: PulsePerfEntry[] = [];
    for (const e of entries) {
      if (!e.name || isStaticAssetURL(e.name)) continue;
      if (!e.name.includes("linkedin.com")) continue;
      perf.push({
        initiator: e.initiatorType || "",
        path: sanitizeUrlForDiagnostics(e.name),
        size: e.decodedBodySize || e.transferSize || 0,
      });
    }
    diag.perfResources = perf.slice(-35);
  } catch {
    // Ignore performance API errors.
  }
}

function pushDiag(immediate = false) {
  const send = () => {
    diagTimer = null;
    collectEnvironmentStats();
    diag.updatedAt = new Date().toISOString();
    try {
      window.postMessage(
        {
          source: MSG_SOURCE,
          diag: {
            ...diag,
            dropReasons: { ...diag.dropReasons },
            recent: diag.recent.slice(-MAX_DIAG_EVENTS),
            perfResources: diag.perfResources.slice(-35),
            iframes: diag.iframes.slice(0, 10),
            scriptStats: { ...diag.scriptStats, sampleTags: [...diag.scriptStats.sampleTags] },
          },
        },
        window.location.origin,
      );
    } catch {
      // Ignore cross-origin or serialization errors silently.
    }
  };
  if (immediate) {
    if (diagTimer !== null) clearTimeout(diagTimer);
    send();
    return;
  }
  if (diagTimer === null) {
    diagTimer = setTimeout(send, 1200);
  }
}

function recordDrop(reason: string) {
  diag.dropReasons[reason] = (diag.dropReasons[reason] || 0) + 1;
}

function signalRateLimit(status: number, url: string) {
  if (status !== 429 && status !== 999) return;
  try {
    window.postMessage(
      {
        source: MSG_SOURCE,
        rateLimit: {
          status,
          path: sanitizeUrlForDiagnostics(url),
        },
      },
      window.location.origin,
    );
  } catch {
    // Ignore cross-origin errors silently.
  }
}

function recordEvent(ev: PulseDiagEvent) {
  diag.recent.push(ev);
  if (diag.recent.length > MAX_DIAG_EVENTS) {
    diag.recent.shift();
  }
  pushDiag(false);
}

function emitStructured(kind: "fetch" | "bpr", url: string, rawText: string, status = 200, contentType = "") {
  const pageUrl = window.location.href;
  const structured = extractFlagshipBatch(rawText, url, pageUrl);
  const count = countStructuredEntities(structured);
  const isCreatorPage =
    pageUrl.toLowerCase().includes("/creator/grow/manage-content/posts") ||
    pageUrl.toLowerCase().includes("/analytics/creator/");
  if (count === 0) {
    recordDrop("flagship-no-entities");
    recordEvent({
      kind,
      path: sanitizeUrlForDiagnostics(url),
      status,
      contentType,
      bytes: rawText.length,
      decision: "flagship-no-entities",
      probe: rawText.length > 2000 ? probeBodyStructure(rawText) : undefined,
    });
    return;
  }

  const serialized = JSON.stringify(structured);
  const item: CapturedVoyagerItem = {
    kind: "structured",
    url,
    page_url: pageUrl,
    captured_at: new Date().toISOString(),
    surface: classifySurface(pageUrl, url),
    fingerprint: fingerprintPayload(url, serialized),
    body_text: "",
    structured,
  };
  diag.emitted += 1;
  recordEvent({
    kind,
    path: sanitizeUrlForDiagnostics(url),
    status,
    contentType,
    bytes: serialized.length,
    decision: `flagship-emitted:p=${structured.profiles.length},c=${structured.connections.length},post=${structured.posts.length},o=${structured.organizations.length},n=${structured.notifications.length}`,
    probe: isCreatorPage && structured.posts.length === 0 && rawText.length > 2000 ? probeBodyStructure(rawText) : undefined,
  });
  try {
    window.postMessage({ source: MSG_SOURCE, item }, window.location.origin);
  } catch {
    // Ignore cross-origin or serialization errors silently.
  }
}

function emit(kind: "fetch" | "xhr" | "bpr", url: string, bodyText: string, status = 200, contentType = "") {
  const check = explainEntityPayload(bodyText);
  if (!check.ok) {
    recordDrop(check.reason);
    recordEvent({
      kind,
      path: sanitizeUrlForDiagnostics(url),
      status,
      contentType,
      bytes: bodyText.length,
      decision: check.reason,
    });
    return;
  }

  const pageUrl = window.location.href;
  const item: CapturedVoyagerItem = {
    kind: "voyager",
    url,
    page_url: pageUrl,
    captured_at: new Date().toISOString(),
    surface: classifySurface(pageUrl, url),
    fingerprint: fingerprintPayload(url, bodyText),
    body_text: bodyText,
  };
  diag.emitted += 1;
  recordEvent({
    kind,
    path: sanitizeUrlForDiagnostics(url),
    status,
    contentType,
    bytes: bodyText.length,
    decision: "emitted",
  });
  try {
    window.postMessage({ source: MSG_SOURCE, item }, window.location.origin);
  } catch {
    // Ignore cross-origin or serialization errors silently.
  }
}

// 1. Passive read-only wrapper on window.fetch
const origFetch = window.fetch;
if (typeof origFetch === "function") {
  fetchWrapperRef = function pulseFetchWrapper(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const reqUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input?.url || "";

    diag.fetchSeen += 1;
    const promise = origFetch.call(window, input, init);
    promise
      .then((res) => {
        const effectiveUrl = res.url || reqUrl;
        if (res.status === 429 || res.status === 999) {
          signalRateLimit(res.status, effectiveUrl);
        }
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        const urlCheck = explainVoyagerURL(effectiveUrl);
        const reqCheck = urlCheck.ok ? urlCheck : explainVoyagerURL(reqUrl);

        if (!reqCheck.ok) {
          if (isFlagshipWebURL(effectiveUrl) && res.ok) {
            diag.flagshipMatched += 1;
            try {
              const clonedFlagship = res.clone();
              void clonedFlagship
                .text()
                .then((text) => {
                  if (text.length < 40) return;
                  emitStructured("fetch", effectiveUrl || reqUrl, text, res.status, ct.split(";")[0]);
                })
                .catch(() => {
                  recordDrop("flagship-read-error");
                });
            } catch {
              recordDrop("flagship-clone-error");
            }
          } else {
            recordDrop(reqCheck.reason);
            if (!isStaticAssetURL(effectiveUrl)) {
              recordEvent({
                kind: "fetch",
                path: sanitizeUrlForDiagnostics(effectiveUrl),
                status: res.status,
                contentType: ct.split(";")[0],
                bytes: Number(res.headers.get("content-length") || 0),
                decision: reqCheck.reason,
              });
            }
          }
          return;
        }

        diag.voyagerMatched += 1;
        if (!res.ok) {
          const r = `status:${res.status}`;
          recordDrop(r);
          recordEvent({
            kind: "fetch",
            path: sanitizeUrlForDiagnostics(effectiveUrl),
            status: res.status,
            contentType: ct.split(";")[0],
            bytes: 0,
            decision: r,
          });
          return;
        }

        if (
          ct &&
          !ct.includes("json") &&
          !ct.includes("graphql") &&
          !ct.includes("vnd.linkedin") &&
          !ct.includes("text/plain")
        ) {
          const r = `ct:${ct.split(";")[0]}`;
          recordDrop(r);
          recordEvent({
            kind: "fetch",
            path: sanitizeUrlForDiagnostics(effectiveUrl),
            status: res.status,
            contentType: ct.split(";")[0],
            bytes: 0,
            decision: r,
          });
          return;
        }

        let cloned: Response;
        try {
          cloned = res.clone();
        } catch {
          recordDrop("clone-error");
          recordEvent({
            kind: "fetch",
            path: sanitizeUrlForDiagnostics(effectiveUrl),
            status: res.status,
            contentType: ct.split(";")[0],
            bytes: 0,
            decision: "clone-error",
          });
          return;
        }
        return cloned
          .text()
          .then((text) => emit("fetch", effectiveUrl || reqUrl, text, res.status, ct.split(";")[0]))
          .catch(() => {
            recordDrop("read-error");
          });
      })
      .catch(() => {});
    return promise;
  };
  window.fetch = fetchWrapperRef;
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

xhrSendRef = function pulseXhrSend(this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
  const url = xhrUrls.get(this) || "";
  diag.xhrSeen += 1;
  this.addEventListener("load", () => {
    try {
      const finalUrl = this.responseURL || url;
      if (this.status === 429 || this.status === 999) {
        signalRateLimit(this.status, finalUrl);
      }
      const ct = (this.getResponseHeader("content-type") || "").toLowerCase().split(";")[0];
      const urlCheck = explainVoyagerURL(finalUrl);
      const reqCheck = urlCheck.ok ? urlCheck : explainVoyagerURL(url);
      if (!reqCheck.ok) {
        recordDrop(reqCheck.reason);
        if (!isStaticAssetURL(finalUrl)) {
          recordEvent({
            kind: "xhr",
            path: sanitizeUrlForDiagnostics(finalUrl),
            status: this.status,
            contentType: ct,
            bytes: 0,
            decision: reqCheck.reason,
          });
        }
        return;
      }

      diag.voyagerMatched += 1;
      if (this.status < 200 || this.status >= 300) {
        const r = `status:${this.status}`;
        recordDrop(r);
        recordEvent({
          kind: "xhr",
          path: sanitizeUrlForDiagnostics(finalUrl),
          status: this.status,
          contentType: ct,
          bytes: 0,
          decision: r,
        });
        return;
      }

      if (this.responseType === "" || this.responseType === "text") {
        emit("xhr", finalUrl, this.responseText || "", this.status, ct);
      } else if (this.responseType === "json" && this.response) {
        emit("xhr", finalUrl, JSON.stringify(this.response), this.status, ct);
      } else if (this.responseType === "blob" && this.response instanceof Blob) {
        void this.response
          .text()
          .then((t) => emit("xhr", finalUrl, t, this.status, ct))
          .catch(() => recordDrop("xhr-blob-error"));
      } else if (this.responseType === "arraybuffer" && this.response instanceof ArrayBuffer) {
        const text = new TextDecoder("utf-8", { fatal: false }).decode(this.response);
        emit("xhr", finalUrl, text, this.status, ct);
      } else {
        const r = `xhr-type:${this.responseType}`;
        recordDrop(r);
        recordEvent({
          kind: "xhr",
          path: sanitizeUrlForDiagnostics(finalUrl),
          status: this.status,
          contentType: ct,
          bytes: 0,
          decision: r,
        });
      }
    } catch {
      recordDrop("xhr-read-error");
    }
  });
  return origSend.call(this, body);
};
XMLHttpRequest.prototype.send = xhrSendRef;

// 3. Passive reader of LinkedIn SSR embedded JSON (<code id="bpr-guid-...">)
//    and Flagship Web SSR Flight scripts (window.__como_rehydration__.push(...)).
function scanEmbeddedBprBlocks() {
  const allCodes = document.querySelectorAll("code");
  diag.allCodeNodes = allCodes.length;
  const nodes = document.querySelectorAll<HTMLElement>('code[id^="bpr-guid-"]');
  diag.bprNodesFound = Math.max(diag.bprNodesFound, nodes.length);
  for (const node of nodes) {
    if (!node.id || seenBprIds.has(node.id)) continue;
    const text = (node.textContent || "").trim();
    const check = explainEntityPayload(text);
    if (!check.ok) continue;
    seenBprIds.add(node.id);
    emit("bpr", `ssr://linkedin/${node.id}`, text, 200, "ssr/bpr");
  }

  // Passively read Flagship SSR chunks already pushed into window.__como_rehydration__.
  // LinkedIn slices long Flight lines across multiple 4KB .push() calls without
  // newlines between slices (while complete lines already end with '\n'), so we
  // MUST concatenate with "" instead of "\n" to avoid corrupting JSON strings.
  try {
    const win = window as unknown as { __como_rehydration__?: unknown };
    const como = win.__como_rehydration__;
    if (Array.isArray(como) && como.length > 0) {
      const joined = como.filter((c): c is string => typeof c === "string").join("");
      if (joined.length >= 200) {
        const fp = fingerprintPayload(window.location.pathname, joined);
        if (!seenComoHashes.has(fp)) {
          seenComoHashes.add(fp);
          diag.flagshipMatched += 1;
          emitStructured("bpr", `ssr://flagship${window.location.pathname}`, joined, 200, "ssr/como");
        }
      }
    }
  } catch {
    // Ignore if __como_rehydration__ is not an array.
  }

  pushDiag(true);
}

let lastCreatorDomProbePath = "";

function probeCreatorDomStructure(pageUrl: string) {
  const low = pageUrl.toLowerCase();
  if (!low.includes("/creator/grow/manage-content/posts") && !low.includes("/analytics/creator/")) {
    return;
  }
  const path = sanitizeUrlForDiagnostics(pageUrl);
  if (lastCreatorDomProbePath === path) return;
  lastCreatorDomProbePath = path;

  const main = document.querySelector("main") || document.body;
  if (!main) return;
  const hrefShapes: Record<string, number> = {};
  for (const a of Array.from(main.querySelectorAll("a[href]")).slice(0, 120)) {
    const raw = a.getAttribute("href") || "";
    const shape = sanitizeUrlForDiagnostics(raw).slice(0, 70);
    if (shape) hrefShapes[shape] = (hrefShapes[shape] || 0) + 1;
  }
  const ckPrefixes: Record<string, number> = {};
  for (const el of Array.from(main.querySelectorAll("[componentkey]")).slice(0, 120)) {
    const ck = (el.getAttribute("componentkey") || "").replace(/[0-9a-f]{8,}/gi, "<id>").slice(0, 48);
    if (ck) ckPrefixes[ck] = (ckPrefixes[ck] || 0) + 1;
  }
  const textSample = (main.textContent || "");
  const hasImpr = /impressions?|impressioni/i.test(textSample);
  const topHrefs = Object.entries(hrefShapes)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);
  const topCks = Object.entries(ckPrefixes)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);
  recordEvent({
    kind: "bpr",
    path: sanitizeUrlForDiagnostics(`dom://linkedin${window.location.pathname}`),
    status: 200,
    contentType: "dom/probe",
    bytes: textSample.length,
    decision: `dom-creator-empty:tr=${main.querySelectorAll("tr").length},art=${main.querySelectorAll("article").length},li=${main.querySelectorAll("li").length},row=${main.querySelectorAll('[role="row"]').length},impr=${hasImpr ? 1 : 0}`,
    probe: {
      bytes: textSample.length,
      isText: true,
      lineCount: 0,
      lineTags: [],
      urnCounts: {},
      keyCounts: {},
      topTypes: topHrefs,
      topComponentKeys: topCks,
    },
  });
}

let emittedListPath = "";
const emittedConnSigs = new Map<string, string>();
const emittedFollowSigs = new Map<string, string>();
const knownServerConnSlugs = new Set<string>();
const knownServerFollowSlugs = new Set<string>();

function resetListDeltaCachesIfPathChanged(pathname: string) {
  const low = pathname.toLowerCase();
  if (low !== emittedListPath) {
    emittedListPath = low;
    emittedConnSigs.clear();
    emittedFollowSigs.clear();
    knownServerConnSlugs.clear();
    knownServerFollowSlugs.clear();
  }
}

function scanPassiveDOM(force = false): number {
  try {
    const isTop = window === window.top;
    // Inside /preload/ iframe, only scan when Messaging DOM is present.
    if (!isTop && !window.location.href.toLowerCase().includes("/messaging") && !document.querySelector(".msg-s-message-list")) {
      return 0;
    }
    const pageUrl = window.location.href;
    resetListDeltaCachesIfPathChanged(window.location.pathname);
    const structured = extractStructuredBatchFromDOM(document, pageUrl);
    const commentsCount = structured.comments?.length || 0;
    const count = countStructuredEntities(structured);
    if (count === 0) {
      if (isTop && document.readyState === "complete") {
        probeCreatorDomStructure(pageUrl);
      }
      return 0;
    }

    // On Connections / Followers / Following pages, emit crisp incremental deltas
    // whenever new cards appear (works for both infinite-append AND virtualized lists,
    // and prevents multi-MB re-uploads after scrolling through hundreds/thousands of rows).
    let listDeltaInfo: { kind: "connections" | "followers" | "following"; added: number; total: number } | null = null;
    const lowPath = window.location.pathname.toLowerCase();
    if (lowPath.includes("/mynetwork/invite-connect/connections") && structured.connections.length > 0) {
      const freshConns = [];
      const freshSlugs = new Set<string>();
      for (const c of structured.connections) {
        const key = (c.profile_public_id || c.profile_url || c.profile_name || "").toLowerCase();
        if (!key) continue;
        const pubSlug = (c.profile_public_id || "").toLowerCase();
        if (pubSlug && knownServerConnSlugs.has(pubSlug)) {
          emittedConnSigs.set(key, `${c.connected_at || ""}|${c.headline || ""}|${c.profile_name || ""}`);
          continue;
        }
        const sig = `${c.connected_at || ""}|${c.headline || ""}|${c.profile_name || ""}`;
        if (emittedConnSigs.get(key) !== sig) {
          emittedConnSigs.set(key, sig);
          freshConns.push(c);
          freshSlugs.add(key);
        }
      }
      if (freshConns.length === 0) {
        return commentsCount;
      }
      structured.connections = freshConns;
      structured.profiles = structured.profiles.filter((p) => {
        const key = (p.public_id || p.profile_url || p.full_name || "").toLowerCase();
        return freshSlugs.has(key);
      });
      listDeltaInfo = { kind: "connections", added: freshConns.length, total: emittedConnSigs.size };
    } else if (
      (lowPath.includes("/mynetwork/network-manager/people-follow/followers") ||
        lowPath.includes("/mynetwork/network-manager/people-follow/following")) &&
      (structured.follows?.length || 0) > 0
    ) {
      const freshFollows = [];
      const freshSlugs = new Set<string>();
      for (const f of structured.follows || []) {
        const key = (f.profile_public_id || f.profile_url || f.profile_name || "").toLowerCase();
        if (!key) continue;
        const pubSlug = (f.profile_public_id || "").toLowerCase();
        if (pubSlug && knownServerFollowSlugs.has(pubSlug)) {
          emittedFollowSigs.set(key, `${f.direction}|${f.is_mutual ? 1 : 0}|${f.headline || ""}|${f.profile_name || ""}`);
          continue;
        }
        const sig = `${f.direction}|${f.is_mutual ? 1 : 0}|${f.headline || ""}|${f.profile_name || ""}`;
        if (emittedFollowSigs.get(key) !== sig) {
          emittedFollowSigs.set(key, sig);
          freshFollows.push(f);
          freshSlugs.add(key);
        }
      }
      if (freshFollows.length === 0) {
        return commentsCount;
      }
      structured.follows = freshFollows;
      structured.profiles = structured.profiles.filter((p) => {
        const key = (p.public_id || p.profile_url || p.full_name || "").toLowerCase();
        return freshSlugs.has(key);
      });
      listDeltaInfo = {
        kind: lowPath.includes("/followers") ? "followers" : "following",
        added: freshFollows.length,
        total: emittedFollowSigs.size,
      };
    }

    const emitStructuredChunk = (chunk: typeof structured, chunkIdx: number) => {
      const serialized = JSON.stringify(chunk);
      const fp = fingerprintPayload(`dom://${window.location.pathname}#${chunkIdx}`, serialized);
      if (!force && !listDeltaInfo && seenDomHashes.has(fp)) return;
      seenDomHashes.add(fp);

      const item: CapturedVoyagerItem = {
        kind: "structured",
        url: `dom://linkedin${window.location.pathname}`,
        page_url: pageUrl,
        captured_at: new Date().toISOString(),
        surface: classifySurface(pageUrl, pageUrl),
        fingerprint: force || listDeltaInfo ? `${fp}:${Date.now()}:${chunkIdx}` : fp,
        body_text: "",
        structured: chunk,
      };
      diag.emitted += 1;
      recordEvent({
        kind: "bpr",
        path: sanitizeUrlForDiagnostics(`dom://linkedin${window.location.pathname}`),
        status: 200,
        contentType: "dom/passive",
        bytes: serialized.length,
        decision: `dom-emitted:p=${chunk.profiles.length},c=${chunk.connections.length},f=${chunk.follows?.length || 0},post=${chunk.posts.length},cm=${chunk.comments?.length || 0},o=${chunk.organizations.length},n=${chunk.notifications.length},m=${chunk.messages?.length || 0}`,
      });
      window.postMessage({ source: MSG_SOURCE, item }, window.location.origin);
    };

    // Chunk large Connection / Follow deltas into small 25-row slices so every POST /api/ingest/batch
    // stays tiny, fast, and memory-safe on compact Drop instances.
    const LIST_CHUNK_SIZE = 25;
    if (listDeltaInfo?.kind === "connections" && structured.connections.length > LIST_CHUNK_SIZE) {
      const profByKey = new Map<string, (typeof structured.profiles)[number]>();
      for (const p of structured.profiles) {
        const key = (p.public_id || p.profile_url || p.full_name || "").toLowerCase();
        if (key) profByKey.set(key, p);
      }
      for (let i = 0; i < structured.connections.length; i += LIST_CHUNK_SIZE) {
        const connSlice = structured.connections.slice(i, i + LIST_CHUNK_SIZE);
        const profSlice = [];
        for (const c of connSlice) {
          const key = (c.profile_public_id || c.profile_url || c.profile_name || "").toLowerCase();
          const p = key ? profByKey.get(key) : undefined;
          if (p) profSlice.push(p);
        }
        emitStructuredChunk(
          {
            organizations: i === 0 ? structured.organizations : [],
            profiles: profSlice,
            connections: connSlice,
            follows: [],
            posts: [],
            comments: [],
            notifications: [],
            conversations: [],
            messages: [],
          },
          i / LIST_CHUNK_SIZE,
        );
      }
    } else if (
      (listDeltaInfo?.kind === "followers" || listDeltaInfo?.kind === "following") &&
      (structured.follows?.length || 0) > LIST_CHUNK_SIZE
    ) {
      const allFollows = structured.follows || [];
      const profByKey = new Map<string, (typeof structured.profiles)[number]>();
      for (const p of structured.profiles) {
        const key = (p.public_id || p.profile_url || p.full_name || "").toLowerCase();
        if (key) profByKey.set(key, p);
      }
      for (let i = 0; i < allFollows.length; i += LIST_CHUNK_SIZE) {
        const fSlice = allFollows.slice(i, i + LIST_CHUNK_SIZE);
        const profSlice = [];
        for (const f of fSlice) {
          const key = (f.profile_public_id || f.profile_url || f.profile_name || "").toLowerCase();
          const p = key ? profByKey.get(key) : undefined;
          if (p) profSlice.push(p);
        }
        emitStructuredChunk(
          {
            organizations: i === 0 ? structured.organizations : [],
            profiles: profSlice,
            connections: [],
            follows: fSlice,
            posts: [],
            comments: [],
            notifications: [],
            conversations: [],
            messages: [],
          },
          i / LIST_CHUNK_SIZE,
        );
      }
    } else {
      emitStructuredChunk(structured, 0);
    }

    if (listDeltaInfo) {
      window.postMessage({ source: MSG_SOURCE, type: "LIST_DELTA", ...listDeltaInfo }, window.location.origin);
    }
    return commentsCount;
  } catch {
    // Never disturb LinkedIn rendering on DOM read errors.
    return 0;
  }
}

// Allow content.ts to trigger an explicit read-only DOM rescan or seed already-synced
// slugs so Connections / Followers / Following collectors skip known rows cleanly.
window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as { source?: string; type?: string; kind?: string; slugs?: string[] } | null;
  if (data?.source !== "pocketcontext-pulse-iso") return;
  if (data.type === "SEED_KNOWN_LIST_SLUGS" && Array.isArray(data.slugs)) {
    const targetSet = data.kind === "connections" ? knownServerConnSlugs : knownServerFollowSlugs;
    for (const s of data.slugs) {
      if (typeof s === "string" && s.trim()) {
        targetSet.add(s.trim().toLowerCase());
      }
    }
    return;
  }
  if (data.type === "RESCAN_DOM") {
    const commentsCount = scanPassiveDOM(true);
    window.postMessage({ source: MSG_SOURCE, type: "RESCAN_RESULT", commentsCount }, window.location.origin);
  }
});

// Send initial boot pings after content.ts attaches its message listener.
setTimeout(() => pushDiag(true), 100);
setTimeout(() => pushDiag(true), 1000);
setTimeout(() => pushDiag(true), 3500);

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    scanEmbeddedBprBlocks();
    setTimeout(() => {
      scanEmbeddedBprBlocks();
      scanPassiveDOM();
    }, 700);
    setTimeout(() => {
      scanEmbeddedBprBlocks();
      scanPassiveDOM();
    }, 1600);
    setTimeout(scanPassiveDOM, 3500);
  });
} else {
  scanEmbeddedBprBlocks();
  setTimeout(scanPassiveDOM, 700);
  setTimeout(scanPassiveDOM, 1600);
  setTimeout(scanPassiveDOM, 3200);
}

// Re-scan gently on passive user scroll (capturing both window and nested scroll containers,
// strictly read-only) so lazily rendered connections/people/experience cards get synced as the user scrolls.
let scrollScanTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleScrollOrDomScan(delayMs: number) {
  if (scrollScanTimer !== null) clearTimeout(scrollScanTimer);
  scrollScanTimer = setTimeout(() => {
    scrollScanTimer = null;
    scanPassiveDOM();
  }, delayMs);
}

document.addEventListener(
  "scroll",
  () => {
    scheduleScrollOrDomScan(650);
  },
  { capture: true, passive: true },
);

// Observe dynamic list appends (e.g. infinite scroll or clicking "Show more results" on
// Connections, Followers/Following, Experience, Company, or Post pages) and passively re-scan.
let mutationScanTimer: ReturnType<typeof setTimeout> | null = null;
function isDynamicListPage(pathname: string): boolean {
  const low = pathname.toLowerCase();
  return (
    low.includes("/mynetwork/invite-connect/connections") ||
    low.includes("/mynetwork/network-manager/people-follow/") ||
    low.includes("/mynetwork/catch-up") ||
    low.includes("/details/experience") ||
    low.includes("/company/") ||
    low.includes("/school/") ||
    low.includes("/posts/") ||
    low.includes("/feed/update/")
  );
}

function installDynamicListObserver() {
  if (window !== window.top || typeof MutationObserver === "undefined" || !document.body) return;
  const obs = new MutationObserver((mutations) => {
    if (!isDynamicListPage(window.location.pathname)) return;
    let addedElements = false;
    for (const m of mutations) {
      if (m.addedNodes.length > 0) {
        for (const n of Array.from(m.addedNodes)) {
          if (n.nodeType === 1) {
            addedElements = true;
            break;
          }
        }
      }
      if (addedElements) break;
    }
    if (!addedElements) return;
    if (mutationScanTimer !== null) clearTimeout(mutationScanTimer);
    mutationScanTimer = setTimeout(() => {
      mutationScanTimer = null;
      scanPassiveDOM();
    }, 850);
  });
  obs.observe(document.body, { childList: true, subtree: true });
}

if (document.body) {
  installDynamicListObserver();
} else {
  document.addEventListener("DOMContentLoaded", installDynamicListObserver, { once: true });
}

// Re-scan gently on SPA route transitions and refresh perf diagnostics periodically.
let lastHref = window.location.href;
let lastPerfCount = 0;
setInterval(() => {
  if (window.location.href !== lastHref) {
    lastHref = window.location.href;
    setTimeout(() => {
      scanEmbeddedBprBlocks();
      scanPassiveDOM();
    }, 1200);
    setTimeout(scanPassiveDOM, 3200);
  }
  try {
    const perfCount = performance.getEntriesByType("resource").length;
    if (perfCount !== lastPerfCount) {
      lastPerfCount = perfCount;
      pushDiag(false);
    }
  } catch {
    // Ignore performance API errors.
  }
}, 2000);
