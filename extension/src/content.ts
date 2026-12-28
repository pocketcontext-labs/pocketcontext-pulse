// Runs in the ISOLATED world on https://*.linkedin.com/*.
// Bridges captured Voyager payloads and passive diagnostics from injected.ts
// to the background Service Worker.

import { sanitizeUrlForDiagnostics, type CapturedVoyagerItem, type PulsePageDiag } from "./filter";

const MSG_SOURCE = "pocketcontext-pulse-main";
const ISO_SOURCE = "pocketcontext-pulse-iso";

interface TrackablePostHint {
  url: string;
  title?: string;
  isSponsored?: boolean;
}

let lastContextPost: { hint: TrackablePostHint; at: number } | null = null;

function normalizeTrackablePostUrl(rawHref: string): string {
  if (!rawHref) return "";
  try {
    const u = new URL(rawHref, window.location.origin);
    if (!u.hostname.toLowerCase().endsWith("linkedin.com")) return "";
    const low = u.pathname.toLowerCase();
    if (!low.startsWith("/posts/") && !low.startsWith("/feed/update/") && !low.startsWith("/pulse/")) {
      return "";
    }
    const cleanPath = u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`;
    return `https://www.linkedin.com${cleanPath}`;
  } catch {
    return "";
  }
}

function urnToFeedUpdateUrl(raw: string): string {
  const m = raw.match(/(urn:li:(?:activity|share|ugcPost):\d{15,20})/);
  if (!m) return "";
  return `https://www.linkedin.com/feed/update/${m[1]}/`;
}

function extractPostHintFromElement(startEl: Element | null): TrackablePostHint | null {
  if (!startEl) return null;
  // 1. Direct link under cursor
  const directAnchor = startEl.closest("a[href]");
  if (directAnchor) {
    const directUrl = normalizeTrackablePostUrl(directAnchor.getAttribute("href") || "");
    if (directUrl) {
      return { url: directUrl };
    }
  }

  // 2. Walk up to find the enclosing post card container (<article>, [data-urn], [data-id], etc.)
  let card: Element | null = null;
  let cur: Element | null = startEl;
  let urnUrl = "";
  for (let d = 0; d < 16 && cur && cur !== document.body; d++) {
    const dataUrn = cur.getAttribute("data-urn") || cur.getAttribute("data-id") || "";
    if (!urnUrl && dataUrn) {
      const candidate = urnToFeedUpdateUrl(dataUrn);
      if (candidate) {
        urnUrl = candidate;
        card = cur;
        break;
      }
    }
    if (cur.tagName.toLowerCase() === "article") {
      card = cur;
      break;
    }
    cur = cur.parentElement;
  }

  const scope = card || startEl.closest("main") || document.body;
  let postUrl = urnUrl;
  if (!postUrl && scope) {
    const links = Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/posts/"], a[href*="/feed/update/"], a[href*="/pulse/"]'));
    for (const a of links) {
      const cand = normalizeTrackablePostUrl(a.getAttribute("href") || "");
      if (cand) {
        postUrl = cand;
        break;
      }
    }
  }
  if (!postUrl) {
    postUrl = normalizeTrackablePostUrl(window.location.href);
  }
  if (!postUrl) return null;

  const rawText = (scope?.textContent || "").replace(/\s+/g, " ").trim();
  const isSponsored = /\b(?:promoted|sponsorizzato|promosso)\b/i.test(rawText.slice(0, 600));
  let title = "";
  if (card) {
    const authorEl = card.querySelector('a[href*="/in/"], a[href*="/company/"]');
    const author = (authorEl?.textContent || "").replace(/\s+/g, " ").trim().split("•")[0]?.trim() || "";
    if (author && author.length >= 2 && author.length <= 60) {
      title = isSponsored ? `${author} (Sponsored)` : `${author} post`;
    }
  }
  return { url: postUrl, title: title || undefined, isSponsored };
}

function getCurrentPagePostHint(): TrackablePostHint | null {
  const url = normalizeTrackablePostUrl(window.location.href);
  if (!url) return null;
  const main = document.querySelector("main") || document.body;
  const rawText = (main?.textContent || "").replace(/\s+/g, " ").trim();
  const isSponsored = /\b(?:promoted|sponsorizzato|promosso)\b/i.test(rawText.slice(0, 800));
  return { url, isSponsored };
}

if (window === window.top) {
  window.addEventListener(
    "contextmenu",
    (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      const hint = extractPostHintFromElement(target);
      if (hint) {
        lastContextPost = { hint, at: Date.now() };
      } else {
        lastContextPost = null;
      }
    },
    { passive: true, capture: true },
  );
}

// Explicit opt-in Level B comment collector (runs ONLY when the user clicks
// "Collect comments" in the popup on a LinkedIn post page). Strictly read-only:
// ONLY clicks pagination/reply-expansion buttons ("Load more comments" / "See replies").
const LOAD_MORE_BUTTON_RE =
  /^(?:load\s+(?:\d+\s+)?(?:more|previous)(?:\s+(?:comments?|repl(?:y|ies)|results?|posts?))?|see\s+(?:more|previous)?\s*(?:\d+\s+)?(?:more\s+|previous\s+)?(?:comments?|repl(?:y|ies))|show\s+(?:more|previous)?\s*(?:\d+\s+)?(?:more\s+|previous\s+)?(?:comments?|repl(?:y|ies)|results?|posts?)|view\s+(?:\d+\s+)?(?:more\s+|previous\s+)?(?:comments?|repl(?:y|ies))|carica\s+(?:\d+\s+)?(?:altri|altre|precedenti)(?:\s+(?:commenti|rispost[ae]|risultati|post))?|mostra\s+(?:altri|altre|precedenti)?\s*(?:\d+\s+)?(?:commenti|rispost[ae]|risultati|post)|vedi\s+(?:altri|altre|precedenti)?\s*(?:\d+\s+)?(?:commenti|rispost[ae])|visualizza\s+(?:altri|altre|precedenti)?\s*(?:\d+\s+)?(?:commenti|rispost[ae])|\d+\s+(?:more\s+|previous\s+)?(?:repl(?:y|ies)|comments?|rispost[ae]|commenti))(?:\s*(?:\(\d+\)|[·•]\s*\d+))?$/i;

// Controls that LinkedIn React frequently REUSES in place across multiple pagination fetches
// (e.g. "Load more comments" stays mounted at the bottom while new comments are inserted above it).
const REUSABLE_PAGINATION_RE =
  /^(?:load\s+(?:\d+\s+)?(?:more|previous)|show\s+(?:\d+\s+)?(?:more|previous)|see\s+(?:\d+\s+)?(?:more|previous)|view\s+(?:\d+\s+)?(?:more|previous)|carica\s+(?:altri|altre|precedenti)|mostra\s+(?:altri|altre|precedenti)|vedi\s+(?:altri|altre|precedenti))/i;

// Safe aria-label matcher for Flagship Web icon-only reply-count buttons (e.g. `💬 1` with aria-label "1 reply" / "See 2 replies").
// Explicitly NEVER matches "Reply to ...", "Add a comment", "Hide replies", or "Comment on ...".
const ARIA_LOAD_MORE_RE =
  /^(?:(?:load|see|show|view)\s+(?:\d+\s+)?(?:more\s+|previous\s+)?(?:comments?|repl(?:y|ies))|\d+\s+(?:more\s+|previous\s+)?(?:repl(?:y|ies)|rispost[ae])|(?:carica|mostra|vedi)\s+(?:\d+\s+)?(?:altri|altre|precedenti)?\s*(?:commenti|rispost[ae]))$/i;

const OPEN_COMMENTS_TOGGLE_RE = /^(?:[\d,.]+\s+comments?|[\d,.]+\s+commenti|comment|commenta)$/i;

const INLINE_MORE_TEXT_RE = /^(?:…|\.\.\.)?\s*(?:more|see\s+more|show\s+more|altro|vedi\s+altro|mostra\s+altro)$/i;

const SORT_TRIGGER_RE = /^(?:most\s+relevant|most\s+recent|più\s+rilevanti|più\s+recenti)(?:\s*[▾▼])?$/i;
const SORT_MOST_RECENT_RE = /^(?:most\s+recent|più\s+recenti)\b/i;

function isFollowListURL(url: string): boolean {
  return /\/mynetwork\/network-manager\/people-follow\/(?:followers|following)/i.test(url);
}

function countRenderedProfileLinks(): number {
  const main = document.querySelector("main") || document.body;
  if (!main) return 0;
  const seen = new Set<string>();
  for (const a of Array.from(main.querySelectorAll('a[href*="/in/"]'))) {
    const href = (a.getAttribute("href") || "").split("?")[0].split("#")[0].toLowerCase();
    if (href) seen.add(href);
  }
  return seen.size;
}

let collectRunning = false;
let collectStopRequested = false;
let collectExpanded = 0;
let collectMaxExpansions = 20;
let collectMessage = "Ready on this post.";

function isElementVisible(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isInsideSidebarOrNav(el: HTMLElement): boolean {
  return Boolean(el.closest("header, nav, aside"));
}

function resolveClickableTarget(el: HTMLElement): HTMLElement {
  const interactive = el.closest<HTMLElement>("button, [role='button'], a");
  if (interactive && isElementVisible(interactive) && !isInsideSidebarOrNav(interactive)) {
    return interactive;
  }
  return el;
}

function isLikelyInteractive(el: HTMLElement): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === "button" || tag === "a") return true;
  if (el.getAttribute("role") === "button") return true;
  if (el.closest("button, [role='button'], a")) return true;
  try {
    if (window.getComputedStyle(el).cursor === "pointer") return true;
  } catch {
    // ignore
  }
  return false;
}

interface PaginationClickRecord {
  clicks: number;
  lastClickAt: number;
  lastLabel: string;
}

function canClickPaginationControl(
  el: HTMLElement,
  label: string,
  records?: WeakMap<HTMLElement, PaginationClickRecord>,
): boolean {
  if (!records) return true;
  const rec = records.get(el);
  if (!rec) return true;
  // If LinkedIn updated the button's label (e.g. "See 3 replies" -> "See 1 more reply"), allow clicking again.
  const labelChanged = Boolean(label && rec.lastLabel && label.toLowerCase() !== rec.lastLabel.toLowerCase());
  const isReusable = REUSABLE_PAGINATION_RE.test(label);
  const maxClicks = isReusable ? 30 : 3;
  if (!labelChanged && rec.clicks >= maxClicks) return false;
  // Wait a short cooldown before re-clicking the exact same DOM node so React can finish its fetch.
  if (Date.now() - rec.lastClickAt < 650) return false;
  return true;
}

function recordPaginationClick(
  el: HTMLElement,
  label: string,
  records: WeakMap<HTMLElement, PaginationClickRecord>,
) {
  const prev = records.get(el);
  const labelChanged = Boolean(prev && label && prev.lastLabel && label.toLowerCase() !== prev.lastLabel.toLowerCase());
  records.set(el, {
    clicks: labelChanged ? 1 : (prev?.clicks || 0) + 1,
    lastClickAt: Date.now(),
    lastLabel: label,
  });
}

function matchCommentLoadMoreLabel(el: HTMLElement): string {
  const label = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  if (label && label.length <= 72 && LOAD_MORE_BUTTON_RE.test(label)) {
    return label;
  }
  const aria = (el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
  if (aria && aria.length <= 72 && ARIA_LOAD_MORE_RE.test(aria)) {
    // Guard against Reply composer / Hide replies buttons.
    const lowAria = aria.toLowerCase();
    if (!lowAria.includes("reply to") && !lowAria.includes("hide") && !lowAria.includes("add a comment")) {
      return aria;
    }
  }
  return "";
}

function findNextCommentLoadMoreButton(
  records?: WeakMap<HTMLElement, PaginationClickRecord>,
): { el: HTMLElement; label: string } | null {
  const main = document.querySelector("main") || document.body;
  if (!main) return null;
  // Prefer clicking specific reply expanders first or top-to-bottom visible controls,
  // and always re-check reusable "Load more comments" buttons even if React kept the same DOM node!
  const controls = Array.from(
    main.querySelectorAll<HTMLElement>("button, [role='button'], a[role='button'], span[role='button'], a"),
  );
  let reusableFallback: { el: HTMLElement; label: string } | null = null;
  for (const btn of controls) {
    if (!isElementVisible(btn) || isInsideSidebarOrNav(btn)) continue;
    const matched = matchCommentLoadMoreLabel(btn);
    if (!matched) continue;
    if (!canClickPaginationControl(btn, matched, records)) continue;
    // Prefer clicking non-reusable reply buttons first if present, or fall back to "Load more comments".
    if (REUSABLE_PAGINATION_RE.test(matched)) {
      if (!reusableFallback) reusableFallback = { el: btn, label: matched };
    } else {
      return { el: btn, label: matched };
    }
  }
  // Pass 2: Flagship Web SDUI leaf <span>/<p>/<div> controls rendered without role="button" (e.g. "See reply", "Load more comments")
  const leaves = Array.from(main.querySelectorAll<HTMLElement>("span, p, div"));
  for (const el of leaves) {
    if (el.children.length > 1) continue;
    if (!isElementVisible(el) || isInsideSidebarOrNav(el)) continue;
    const label = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    if (!label || label.length > 64) continue;
    if (!LOAD_MORE_BUTTON_RE.test(label)) continue;
    const target = resolveClickableTarget(el);
    if (!canClickPaginationControl(target, label, records)) continue;
    if (isLikelyInteractive(el) || isLikelyInteractive(target)) {
      if (REUSABLE_PAGINATION_RE.test(label)) {
        if (!reusableFallback) reusableFallback = { el: target, label };
      } else {
        return { el: target, label };
      }
    }
  }
  return reusableFallback;
}

function findVisibleInlineMoreButtons(clicked: WeakSet<HTMLElement>): HTMLElement[] {
  const main = document.querySelector("main") || document.body;
  if (!main) return [];
  const seen = new Set<HTMLElement>();
  const out: HTMLElement[] = [];

  const checkEl = (el: HTMLElement, requireLeaf: boolean) => {
    if (requireLeaf && el.children.length > 0) return;
    if (!isElementVisible(el) || isInsideSidebarOrNav(el)) return;
    const target = resolveClickableTarget(el);
    if (clicked.has(el) || clicked.has(target) || seen.has(target)) return;
    // Never click dropdown menus, overflow "..." menus, or action triggers.
    if (target.getAttribute("aria-haspopup") || el.getAttribute("aria-haspopup")) return;
    if (target.getAttribute("aria-expanded") === "true" || el.getAttribute("aria-expanded") === "true") return;
    const aria = `${target.getAttribute("aria-label") || ""} ${el.getAttribute("aria-label") || ""}`.toLowerCase();
    if (
      aria.includes("option") ||
      aria.includes("action") ||
      aria.includes("menu") ||
      aria.includes("report") ||
      aria.includes("share") ||
      aria.includes("setting") ||
      aria.includes("control")
    ) {
      return;
    }
    const label = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    if (!label || label.length > 24) return;
    if (!INLINE_MORE_TEXT_RE.test(label)) return;
    if (requireLeaf && !isLikelyInteractive(el) && !isLikelyInteractive(target)) return;
    seen.add(target);
    out.push(target);
  };

  for (const btn of Array.from(main.querySelectorAll<HTMLElement>("button, [role='button'], span[role='button'], a[role='button']"))) {
    checkEl(btn, false);
  }
  // Flagship Web SDUI often renders inline "... more" as a clickable <span> without role="button".
  for (const span of Array.from(main.querySelectorAll<HTMLElement>("span, a"))) {
    checkEl(span, true);
  }
  return out;
}

async function ensureMostRecentCommentSort(startUrl: string): Promise<boolean> {
  const main = document.querySelector("main") || document.body;
  if (!main) return false;
  const controls = Array.from(
    main.querySelectorAll<HTMLElement>("button, [role='button'], span[role='button']"),
  );
  let sortTrigger: HTMLElement | null = null;
  for (const el of controls) {
    if (!isElementVisible(el) || isInsideSidebarOrNav(el)) continue;
    const label = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    const aria = (el.getAttribute("aria-label") || "").toLowerCase();
    if (SORT_TRIGGER_RE.test(label) || aria.includes("sort comments") || aria.includes("ordina i commenti")) {
      sortTrigger = el;
      break;
    }
  }
  if (!sortTrigger) {
    for (const el of Array.from(main.querySelectorAll<HTMLElement>("span, p, div"))) {
      if (el.children.length > 1) continue;
      if (!isElementVisible(el) || isInsideSidebarOrNav(el)) continue;
      const label = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (!label || label.length > 32) continue;
      if (SORT_TRIGGER_RE.test(label)) {
        sortTrigger = resolveClickableTarget(el);
        break;
      }
    }
  }
  if (!sortTrigger) return false;

  const currentLabel = (sortTrigger.innerText || sortTrigger.textContent || "").replace(/\s+/g, " ").trim();
  if (SORT_MOST_RECENT_RE.test(currentLabel)) {
    return false;
  }

  collectMessage = "Switching comments to Most recent…";
  sortTrigger.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
  await new Promise((r) => setTimeout(r, 250));
  if (collectStopRequested || window.location.href !== startUrl) return false;
  sortTrigger.click();

  // Wait up to 1.2s for the sort dropdown menu (often rendered in a portal under document.body) to appear.
  let recentOption: HTMLElement | null = null;
  const menuDeadline = Date.now() + 1200;
  while (Date.now() < menuDeadline && !collectStopRequested) {
    await new Promise((r) => setTimeout(r, 150));
    const candidates = Array.from(
      document.body.querySelectorAll<HTMLElement>(
        "[role='menuitem'], [role='menuitemradio'], [role='option'], [role='listbox'] button, [role='menu'] button, [role='menu'] div[role='button'], li, button, div[role='button']",
      ),
    );
    for (const opt of candidates) {
      if (opt === sortTrigger || sortTrigger.contains(opt)) continue;
      if (!isElementVisible(opt)) continue;
      const rawText = (opt.innerText || opt.textContent || "").trim();
      if (!rawText || rawText.length > 160) continue;
      const firstLine = rawText.split(/\r?\n/)[0]?.replace(/\s+/g, " ").trim() || "";
      if (SORT_MOST_RECENT_RE.test(firstLine)) {
        if (!recentOption || recentOption.contains(opt)) {
          recentOption = opt;
        }
      }
    }
    if (recentOption) break;
  }

  if (!recentOption || collectStopRequested || window.location.href !== startUrl) {
    return false;
  }

  recentOption.click();
  // Give LinkedIn ~1.6s to fetch and render the chronological comment list.
  const reloadDeadline = Date.now() + 1600;
  while (Date.now() < reloadDeadline && !collectStopRequested) {
    await new Promise((r) => setTimeout(r, 200));
  }
  return true;
}

function scrollCommentsContainerDown() {
  window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" as ScrollBehavior });
  const mainEl = document.querySelector<HTMLElement>("main");
  if (mainEl && mainEl.scrollHeight > mainEl.clientHeight + 20) {
    mainEl.scrollTop = mainEl.scrollHeight;
  }
}

function findCollapsedCommentsToggleButton(): HTMLElement | null {
  const main = document.querySelector("main") || document.body;
  if (!main) return null;
  // If the comment sort bar ("Most relevant"/"Most recent") or comment composer is already rendered, comments are open.
  const controls = Array.from(main.querySelectorAll<HTMLElement>("button, [role='button'], [role='textbox'], [contenteditable='true']"));
  for (const el of controls) {
    const label = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
    const aria = (el.getAttribute("aria-label") || el.getAttribute("placeholder") || "").toLowerCase();
    if (
      label === "most relevant" ||
      label === "most recent" ||
      label === "più rilevanti" ||
      label === "più recenti" ||
      label.startsWith("add a comment") ||
      label.startsWith("aggiungi un commento") ||
      aria.includes("add a comment") ||
      aria.includes("aggiungi un commento")
    ) {
      return null;
    }
  }
  // Prefer the explicit "13 comments" count toggle over the generic "Comment" action button.
  let fallbackBtn: HTMLElement | null = null;
  for (const btn of controls) {
    if ((btn as HTMLButtonElement).disabled) continue;
    const rect = btn.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const label = (btn.innerText || btn.textContent || "").replace(/\s+/g, " ").trim();
    if (!label || label.length > 32) continue;
    if (/^[\d,.]+\s+(?:comments?|commenti)$/i.test(label)) {
      return btn;
    }
    if (!fallbackBtn && OPEN_COMMENTS_TOGGLE_RE.test(label)) {
      fallbackBtn = btn;
    }
  }
  return fallbackBtn;
}

let lastRescanCommentsCount = -1;

window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as { source?: string; type?: string; commentsCount?: number } | null;
  if (data && data.source === MSG_SOURCE && data.type === "RESCAN_RESULT" && typeof data.commentsCount === "number") {
    lastRescanCommentsCount = data.commentsCount;
  }
});

async function requestMainRescanAndWait(timeoutMs = 700): Promise<number> {
  lastRescanCommentsCount = -1;
  requestMainRescan();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && lastRescanCommentsCount === -1) {
    await new Promise((r) => setTimeout(r, 80));
  }
  return Math.max(0, lastRescanCommentsCount);
}

function requestMainRescan() {
  try {
    window.postMessage({ source: ISO_SOURCE, type: "RESCAN_DOM" }, window.location.origin);
  } catch {
    // Ignore errors.
  }
}

async function runFollowListCollector(maxScrolls: number): Promise<{ cardsSeen: number; batches: number; stopped: boolean }> {
  if (collectRunning) {
    return { cardsSeen: countRenderedProfileLinks(), batches: collectExpanded, stopped: false };
  }
  collectRunning = true;
  collectStopRequested = false;
  collectExpanded = 0;
  collectMaxExpansions = Math.min(250, Math.max(5, maxScrolls));
  const isFollowers = window.location.pathname.toLowerCase().includes("/followers");
  const kindLabel = isFollowers ? "followers" : "following";
  collectMessage = `Scanning ${kindLabel}…`;
  const startUrl = window.location.href;

  let lastCount = 0;
  let stagnantRounds = 0;

  try {
    requestMainRescan();
    await new Promise((r) => setTimeout(r, 900));
    lastCount = countRenderedProfileLinks();

    while (!collectStopRequested && collectExpanded < collectMaxExpansions) {
      if (window.location.href !== startUrl) {
        collectMessage = `Stopped: navigated away from ${kindLabel}.`;
        break;
      }

      // 1. Click "Show more results" / "Load more" pagination button if present (strictly read-only).
      const btnMatch = findNextCommentLoadMoreButton();
      if (btnMatch) {
        btnMatch.el.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
        await new Promise((r) => setTimeout(r, 250));
        if (collectStopRequested || window.location.href !== startUrl) break;
        btnMatch.el.click();
      } else {
        // 2. Otherwise scroll to the bottom of the page / scrolling container to trigger infinite scroll.
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" as ScrollBehavior });
        const mainEl = document.querySelector<HTMLElement>("main");
        if (mainEl && mainEl.scrollHeight > mainEl.clientHeight + 20) {
          mainEl.scrollTop = mainEl.scrollHeight;
        }
      }

      collectExpanded += 1;
      collectMessage = `Loading ${kindLabel}: ${lastCount} captured (scroll ${collectExpanded})…`;

      // Wait ~1.5s for LinkedIn to render the next batch of cards.
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline && !collectStopRequested) {
        await new Promise((r) => setTimeout(r, 200));
      }
      if (collectStopRequested || window.location.href !== startUrl) break;

      requestMainRescan();
      await new Promise((r) => setTimeout(r, 250));

      const nowCount = countRenderedProfileLinks();
      if (nowCount > lastCount) {
        lastCount = nowCount;
        stagnantRounds = 0;
      } else {
        stagnantRounds += 1;
      }

      // Periodically flush captured items so thousands of rows stream cleanly to Pulse.
      if (collectExpanded % 4 === 0) {
        try {
          chrome.runtime.sendMessage({ type: "PULSE_FLUSH_NOW" }, () => {
            void chrome.runtime.lastError;
          });
        } catch {
          // ignore
        }
      }

      if (stagnantRounds >= 3) {
        collectMessage = `Done! Captured ${lastCount} ${kindLabel}.`;
        break;
      }
    }

    if (collectStopRequested) {
      collectMessage = `Stopped after ${lastCount} ${kindLabel}.`;
    } else if (collectExpanded >= collectMaxExpansions) {
      collectMessage = `Captured ${lastCount} ${kindLabel} (${collectExpanded} scrolls).`;
    }

    // Final rescan & flush.
    requestMainRescan();
    await new Promise((r) => setTimeout(r, 350));
    try {
      chrome.runtime.sendMessage({ type: "PULSE_FLUSH_NOW" }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // ignore
    }
    return { cardsSeen: lastCount, batches: collectExpanded, stopped: collectStopRequested };
  } finally {
    collectRunning = false;
  }
}

function flushNowAndWait(timeoutMs = 15000): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    try {
      chrome.runtime.sendMessage({ type: "PULSE_FLUSH_NOW" }, () => {
        void chrome.runtime.lastError;
        clearTimeout(timer);
        done();
      });
    } catch {
      clearTimeout(timer);
      done();
    }
  });
}

function readExpectedPostCommentsCount(): number {
  const main = document.querySelector("main") || document.body;
  if (!main) return 0;
  for (const el of Array.from(main.querySelectorAll<HTMLElement>("button, [role='button'], span, a")).slice(0, 260)) {
    if (isInsideSidebarOrNav(el)) continue;
    const label = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    const m = /^([\d,.]+)\s+(?:comments?|commenti)$/i.exec(label);
    if (m) {
      const n = Number.parseInt(m[1].replace(/[,.]/g, ""), 10);
      if (Number.isFinite(n) && n > 0 && n < 100000) return n;
    }
  }
  return 0;
}

async function runCommentCollector(maxExpansions: number): Promise<{ commentsCaptured: number; rounds: number }> {
  if (collectRunning) {
    return { commentsCaptured: Math.max(0, lastRescanCommentsCount), rounds: collectExpanded };
  }
  collectRunning = true;
  collectStopRequested = false;
  collectExpanded = 0;
  collectMaxExpansions = Math.min(120, Math.max(10, maxExpansions));
  collectMessage = "Opening comments & sorting by Most recent…";
  const startUrl = window.location.href;
  const paginationClicks = new WeakMap<HTMLElement, PaginationClickRecord>();
  const clickedMore = new WeakSet<HTMLElement>();

  try {
    // 1. Open collapsed comments section if not already expanded (strictly read-only).
    const openBtn = findCollapsedCommentsToggleButton();
    if (openBtn) {
      collectMessage = "Opening comments section…";
      openBtn.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
      await new Promise((r) => setTimeout(r, 300));
      if (!collectStopRequested && window.location.href === startUrl) {
        openBtn.click();
        const openDeadline = Date.now() + 1800;
        while (Date.now() < openDeadline && !collectStopRequested) {
          await new Promise((r) => setTimeout(r, 200));
        }
      }
    }

    // 2. Always switch comment sort order to "Most recent" so LinkedIn shows ALL comments.
    if (!collectStopRequested && window.location.href === startUrl) {
      await ensureMostRecentCommentSort(startUrl);
    }

    const expectedTotal = readExpectedPostCommentsCount();
    let capturedCount = await requestMainRescanAndWait(800);
    let profileLinksCount = countRenderedProfileLinks();
    let moreClickedTotal = 0;
    let repliesClickedTotal = 0;
    let stagnantRounds = 0;

    // 3. Loop: expand Load More / See reply buttons, click inline "more" on every comment, and scroll down.
    while (!collectStopRequested && collectExpanded < collectMaxExpansions) {
      if (window.location.href !== startUrl) {
        collectMessage = "Stopped: navigated away from post.";
        break;
      }

      let didActionInRound = false;

      // 3a. Expand up to 8 visible "Load more comments" / "See reply" / "See replies" buttons per round.
      // Reusable pagination buttons (e.g. "Load more comments") can be clicked repeatedly as LinkedIn
      // keeps the same React button mounted across pages.
      for (let k = 0; k < 8 && !collectStopRequested; k++) {
        if (window.location.href !== startUrl) break;
        const nextBtn = findNextCommentLoadMoreButton(paginationClicks);
        if (!nextBtn) break;
        recordPaginationClick(nextBtn.el, nextBtn.label, paginationClicks);
        didActionInRound = true;
        repliesClickedTotal += 1;
        nextBtn.el.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
        await new Promise((r) => setTimeout(r, 220));
        if (collectStopRequested || window.location.href !== startUrl) break;
        nextBtn.el.click();
        await new Promise((r) => setTimeout(r, 1100));
      }

      // 3b. Click every visible inline "... more" / "see more" button to reveal full untruncated comment text.
      const moreButtons = findVisibleInlineMoreButtons(clickedMore);
      if (moreButtons.length > 0 && !collectStopRequested && window.location.href === startUrl) {
        for (const mb of moreButtons) {
          if (collectStopRequested || window.location.href !== startUrl) break;
          clickedMore.add(mb);
          didActionInRound = true;
          moreClickedTotal += 1;
          mb.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
          await new Promise((r) => setTimeout(r, 100));
          mb.click();
          await new Promise((r) => setTimeout(r, 120));
        }
      }

      // 3c. Scroll down to trigger LinkedIn infinite-scroll lazy loading for older comments.
      const prevHeight = document.documentElement.scrollHeight;
      scrollCommentsContainerDown();

      collectExpanded += 1;
      const targetSuffix = expectedTotal > 0 ? ` / ${expectedTotal}` : "";
      collectMessage = `Collecting (${capturedCount}${targetSuffix} comments · ${repliesClickedTotal} replies/pages · ${moreClickedTotal} expanded)…`;

      // Wait for LinkedIn to render newly loaded comments/replies after clicks/scroll.
      const waitMs = didActionInRound ? 1250 : 1450;
      const deadline = Date.now() + waitMs;
      while (Date.now() < deadline && !collectStopRequested) {
        await new Promise((r) => setTimeout(r, 200));
      }
      if (collectStopRequested || window.location.href !== startUrl) break;

      const nextCount = await requestMainRescanAndWait(900);
      const nextHeight = document.documentElement.scrollHeight;
      const nextLinksCount = countRenderedProfileLinks();

      if (
        nextCount > capturedCount ||
        nextLinksCount > profileLinksCount ||
        didActionInRound ||
        nextHeight > prevHeight + 40
      ) {
        capturedCount = Math.max(capturedCount, nextCount);
        profileLinksCount = Math.max(profileLinksCount, nextLinksCount);
        stagnantRounds = 0;
      } else {
        stagnantRounds += 1;
      }

      // Periodically flush batches to Pulse so progress streams cleanly.
      if (collectExpanded % 3 === 0) {
        try {
          chrome.runtime.sendMessage({ type: "PULSE_FLUSH_NOW" }, () => {
            void chrome.runtime.lastError;
          });
        } catch {
          // ignore
        }
      }

      // Only stop once 3 consecutive rounds find no pagination buttons, no new comments, and no DOM growth.
      if (stagnantRounds >= 3) {
        break;
      }
    }

    // 4. Final sweep of any remaining inline "more" buttons revealed at the bottom + forced rescan & awaited sync.
    if (!collectStopRequested && window.location.href === startUrl) {
      const tailMore = findVisibleInlineMoreButtons(clickedMore);
      for (const mb of tailMore) {
        clickedMore.add(mb);
        moreClickedTotal += 1;
        mb.click();
        await new Promise((r) => setTimeout(r, 100));
      }
      const finalCount = await requestMainRescanAndWait(1000);
      capturedCount = Math.max(capturedCount, finalCount);
      // Allow PULSE_CAPTURE postMessage -> background queue to settle before flushing.
      await new Promise((r) => setTimeout(r, 400));
    }

    // Wait for the final batch to actually reach Pulse before reporting "Done!"
    collectMessage = `Syncing ${capturedCount} comments to Pulse…`;
    await flushNowAndWait(15000);

    if (collectStopRequested) {
      collectMessage = `Stopped (${capturedCount} comments synced).`;
    } else if (collectExpanded >= collectMaxExpansions) {
      collectMessage = `Synced ${capturedCount} comments (hit ${collectMaxExpansions}-round cap). Click again for more.`;
    } else if (capturedCount > 0) {
      collectMessage = `Done! Synced ${capturedCount} comment${capturedCount === 1 ? "" : "s"} (Most recent · ${repliesClickedTotal} replies/pages · ${moreClickedTotal} more).`;
    } else {
      collectMessage = "No comments visible on this post yet (scroll to comments and retry).";
    }

    return { commentsCaptured: capturedCount, rounds: collectExpanded };
  } finally {
    collectRunning = false;
  }
}

function findProfileInlineMoreButtons(clicked: WeakSet<HTMLElement>): HTMLElement[] {
  const main = document.querySelector("main") || document.body;
  if (!main) return [];
  const isDetailsExp = /\/in\/[^/?#]+\/details\/experience(?:\/|$)/i.test(window.location.pathname);
  // Only expand inline "... more" / "see more" inside About and Experience sections
  // (NEVER touch the top profile card's "More" action dropdown button!).
  const wantHeadings = new Set(["about", "informazioni", "experience", "esperienza", "berufserfahrung"]);
  const scopes: Element[] = isDetailsExp ? [main] : [];
  if (!isDetailsExp) {
    for (const sec of Array.from(main.querySelectorAll("section"))) {
      const hs = Array.from(sec.querySelectorAll("h2, h3, span, p")).slice(0, 12);
      if (hs.some((h) => wantHeadings.has((h.textContent || "").replace(/\s+/g, " ").trim().toLowerCase()))) {
        scopes.push(sec);
      }
    }
  }
  if (!isDetailsExp && scopes.length < 2) {
    for (const h of Array.from(main.querySelectorAll("h2, h3, p, span"))) {
      if (h.children && h.children.length > 1) continue;
      const txt = (h.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
      if (!wantHeadings.has(txt)) continue;
      let cur: Element | null = h.parentElement;
      let best: Element | null = null;
      for (let d = 0; d < 8 && cur && cur !== main; d++) {
        const len = (cur.textContent || "").length;
        if (len > 18000) break;
        if (len > txt.length + 50) {
          best = cur;
        }
        cur = cur.parentElement;
      }
      if (best && !scopes.some((s) => s === best || s.contains(best!))) {
        scopes.push(best);
      }
    }
  }
  const seen = new Set<HTMLElement>();
  const out: HTMLElement[] = [];
  for (const scope of scopes) {
    const candidates = Array.from(
      scope.querySelectorAll<HTMLElement>("button, [role='button'], span[role='button'], a[role='button'], span, a"),
    );
    for (const el of candidates) {
      const tag = el.tagName.toLowerCase();
      if ((tag === "span" || tag === "a") && el.children.length > 0) continue;
      if (!isElementVisible(el) || isInsideSidebarOrNav(el)) continue;
      const target = resolveClickableTarget(el);
      if (clicked.has(el) || clicked.has(target) || seen.has(target)) continue;
      if (target.getAttribute("aria-haspopup") || el.getAttribute("aria-haspopup")) continue;
      if (target.getAttribute("aria-expanded") === "true" || el.getAttribute("aria-expanded") === "true") continue;
      const aria = `${target.getAttribute("aria-label") || ""} ${el.getAttribute("aria-label") || ""}`.toLowerCase();
      if (aria.includes("option") || aria.includes("action") || aria.includes("menu") || aria.includes("share")) {
        continue;
      }
      const label = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (!label || label.length > 24) continue;
      if (!INLINE_MORE_TEXT_RE.test(label)) continue;
      if ((tag === "span" || tag === "a") && !isLikelyInteractive(el) && !isLikelyInteractive(target)) continue;
      seen.add(target);
      out.push(target);
    }
  }
  return out;
}

let lastExpandedProfileHref = "";

function findShowMoreExperienceResultsButton(clicked: WeakSet<HTMLElement>): HTMLElement | null {
  const main = document.querySelector("main") || document.body;
  if (!main) return null;
  for (const btn of Array.from(main.querySelectorAll<HTMLElement>("button, [role='button']"))) {
    if (!isElementVisible(btn) || isInsideSidebarOrNav(btn) || clicked.has(btn)) continue;
    const label = (btn.innerText || btn.textContent || "").replace(/\s+/g, " ").trim();
    if (/^(?:show\s+more\s+results|load\s+more|mostra\s+altri\s+risultati|carica\s+altro)$/i.test(label)) {
      return btn;
    }
  }
  return null;
}

async function expandProfileSectionsAndRescan(): Promise<{ expanded: number }> {
  if (!/\/in\/[^/?#]+/i.test(window.location.pathname)) return { expanded: 0 };
  const startUrl = window.location.href;
  const isDetailsExp = /\/in\/[^/?#]+\/details\/experience(?:\/|$)/i.test(window.location.pathname);
  const clicked = new WeakSet<HTMLElement>();
  let expanded = 0;

  if (isDetailsExp) {
    // On /in/<slug>/details/experience/, scroll progressively all the way to the bottom,
    // click any "Show more results" pagination button, and expand every inline "... more" description.
    let stagnantRounds = 0;
    for (let round = 0; round < 14; round++) {
      if (window.location.href !== startUrl) return { expanded };
      const prevHeight = document.documentElement.scrollHeight;

      const btns = findProfileInlineMoreButtons(clicked);
      for (const btn of btns) {
        if (window.location.href !== startUrl) break;
        clicked.add(btn);
        btn.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
        await new Promise((r) => setTimeout(r, 90));
        btn.click();
        expanded += 1;
        await new Promise((r) => setTimeout(r, 130));
      }

      const showMoreBtn = findShowMoreExperienceResultsButton(clicked);
      if (showMoreBtn) {
        clicked.add(showMoreBtn);
        showMoreBtn.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
        await new Promise((r) => setTimeout(r, 120));
        showMoreBtn.click();
        expanded += 1;
        stagnantRounds = 0;
        await new Promise((r) => setTimeout(r, 750));
        continue;
      }

      const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const nextY = Math.min(maxY, window.scrollY + Math.max(700, Math.floor(window.innerHeight * 0.85)));
      window.scrollTo({ top: nextY, behavior: "instant" as ScrollBehavior });
      await new Promise((r) => setTimeout(r, 420));

      const afterHeight = document.documentElement.scrollHeight;
      if (nextY >= maxY && afterHeight <= prevHeight + 20) {
        stagnantRounds += 1;
        if (stagnantRounds >= 2) break;
      } else {
        stagnantRounds = 0;
      }
    }
  } else {
    // Step-scroll down the profile so LinkedIn Flagship Web hydrates BOTH About and Experience
    // (Experience often sits below Activity at y = 1800-3000px!).
    const scrollTargets = [850, 1850, 2900];
    for (const y of scrollTargets) {
      if (window.location.href !== startUrl) return { expanded };
      const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo({ top: Math.min(y, maxY), behavior: "instant" as ScrollBehavior });
      await new Promise((r) => setTimeout(r, 420));
      const btns = findProfileInlineMoreButtons(clicked);
      for (const btn of btns) {
        if (window.location.href !== startUrl) break;
        clicked.add(btn);
        btn.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
        await new Promise((r) => setTimeout(r, 110));
        btn.click();
        expanded += 1;
        await new Promise((r) => setTimeout(r, 160));
      }
      if (y >= maxY) break;
    }
  }

  // Trigger a fresh DOM extraction now that About & Experience sections are hydrated & expanded,
  // and immediately flush to Pulse.
  await requestMainRescanAndWait(950);
  await new Promise((r) => setTimeout(r, 300));
  await flushNowAndWait(8000);
  return { expanded };
}

let syncToastTimer: ReturnType<typeof setTimeout> | null = null;

function showPulseSyncToast(message: string, state: "syncing" | "done") {
  if (window !== window.top || !document.body) return;
  let el = document.getElementById("pulse-sync-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "pulse-sync-toast";
    el.style.cssText = [
      "position:fixed",
      "right:18px",
      "bottom:18px",
      "z-index:2147483647",
      "pointer-events:none",
      "font-family:Inter,system-ui,-apple-system,sans-serif",
      "font-size:12.5px",
      "font-weight:600",
      "line-height:1.3",
      "padding:8px 13px",
      "border-radius:999px",
      "box-shadow:0 8px 24px rgba(0,0,0,0.22)",
      "transition:opacity 240ms ease",
      "display:flex",
      "align-items:center",
      "gap:7px",
    ].join(";");
    document.body.appendChild(el);
  }
  if (syncToastTimer !== null) {
    clearTimeout(syncToastTimer);
    syncToastTimer = null;
  }
  el.style.background = state === "done" ? "#1f4c38" : "#275d45";
  el.style.color = "#ffffff";
  el.style.opacity = "1";
  el.textContent = message;
  if (state === "done") {
    syncToastTimer = setTimeout(() => {
      if (el) el.style.opacity = "0";
      syncToastTimer = setTimeout(() => {
        el?.remove();
      }, 280);
    }, 3500);
  }
}

async function runRequestedPageSync(kind: string): Promise<{ ok: boolean; kind: string }> {
  const labels: Record<string, string> = {
    profile: "profile",
    experience: "full experience & logos",
    post: "post & all comments",
    chat: "conversation messages",
    company: "company details & logo",
    connections: "connections",
    followers: "followers",
    following: "following",
    my_posts: "my posts analytics",
    notifications: "notifications",
    feed: "feed",
  };
  const label = labels[kind] || "page";
  showPulseSyncToast(`Pulse · Syncing ${label}…`, "syncing");
  const startUrl = window.location.href;

  try {
    if (kind === "profile" || kind === "experience") {
      await expandProfileSectionsAndRescan();
    } else if (kind === "post") {
      await runCommentCollector(60);
    } else if (kind === "my_posts") {
      await runCommentCollector(20);
    } else if (kind === "followers" || kind === "following") {
      await runFollowListCollector(150);
    } else if (kind === "connections") {
      // Scroll connections list gently to capture recent/updated connections & avatars.
      for (let i = 0; i < 8; i++) {
        if (window.location.href !== startUrl) break;
        const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const nextY = Math.min(maxY, window.scrollY + Math.max(700, Math.floor(window.innerHeight * 0.85)));
        window.scrollTo({ top: nextY, behavior: "instant" as ScrollBehavior });
        await new Promise((r) => setTimeout(r, 450));
        if (nextY >= maxY) break;
      }
      await requestMainRescanAndWait(950);
      await flushNowAndWait(10000);
    } else if (kind === "chat") {
      // Let LinkedIn Messaging hydrate active thread + scroll slightly to trigger Voyager message fetch.
      await new Promise((r) => setTimeout(r, 900));
      await requestMainRescanAndWait(950);
      await flushNowAndWait(10000);
    } else {
      // company, notifications, feed: scroll a couple steps, expand any inline "... more", rescan & flush.
      const clicked = new WeakSet<HTMLElement>();
      for (const y of [0, 750, 1500]) {
        if (window.location.href !== startUrl) break;
        const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo({ top: Math.min(y, maxY), behavior: "instant" as ScrollBehavior });
        await new Promise((r) => setTimeout(r, 400));
        if (kind === "company") {
          const moreBtns = findVisibleInlineMoreButtons(clicked);
          for (const b of moreBtns.slice(0, 4)) {
            clicked.add(b);
            b.click();
            await new Promise((r) => setTimeout(r, 120));
          }
        }
        if (y >= maxY) break;
      }
      await requestMainRescanAndWait(950);
      await flushNowAndWait(10000);
    }
    showPulseSyncToast(`Pulse · Synced ${label} ✓`, "done");
    return { ok: true, kind };
  } catch {
    showPulseSyncToast(`Pulse · Sync finished`, "done");
    return { ok: false, kind };
  }
}

function scheduleAutoExpandOnProfilePage() {
  if (window !== window.top) return;
  if (!/\/in\/[^/?#]+/i.test(window.location.pathname)) return;
  const href = window.location.href.split("?")[0].split("#")[0];
  if (lastExpandedProfileHref === href) return;
  lastExpandedProfileHref = href;
  setTimeout(() => {
    if (window.location.href.split("?")[0].split("#")[0] === href && !collectRunning) {
      void expandProfileSectionsAndRescan();
    }
  }, 1500);
}

if (window === window.top) {
  scheduleAutoExpandOnProfilePage();
  setInterval(() => {
    if (/\/in\/[^/?#]+/i.test(window.location.pathname)) {
      const href = window.location.href.split("?")[0].split("#")[0];
      if (lastExpandedProfileHref !== href) {
        scheduleAutoExpandOnProfilePage();
      }
    }
  }, 2000);
}

if (window === window.top) {
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;
    if (msg.type === "PULSE_GET_CONTEXT_POST") {
      const fresh = lastContextPost && Date.now() - lastContextPost.at < 30_000 ? lastContextPost.hint : null;
      sendResponse({ ok: true, hint: fresh || getCurrentPagePostHint() });
      return true;
    }
    if (msg.type === "PULSE_GET_PAGE_POST") {
      sendResponse({ ok: true, hint: getCurrentPagePostHint() });
      return true;
    }
    if (msg.type === "PULSE_COLLECT_COMMENTS_STATUS") {
      sendResponse({
        running: collectRunning,
        expanded: collectExpanded,
        maxExpansions: collectMaxExpansions,
        message: collectMessage,
      });
      return true;
    }
    if (msg.type === "PULSE_COLLECT_COMMENTS_START") {
      if (!collectRunning) {
        if (isFollowListURL(window.location.href)) {
          void runFollowListCollector(typeof msg.maxExpansions === "number" ? msg.maxExpansions : 150);
        } else {
          void runCommentCollector(typeof msg.maxExpansions === "number" ? msg.maxExpansions : 20);
        }
      }
      sendResponse({
        running: true,
        expanded: collectExpanded,
        maxExpansions: collectMaxExpansions,
        message: collectMessage,
      });
      return true;
    }
    if (msg.type === "PULSE_AUTOPILOT_SCROLL_LIST") {
      const maxScrolls = typeof msg.maxScrolls === "number" ? msg.maxScrolls : 150;
      void runFollowListCollector(maxScrolls).then((res) => {
        sendResponse({ ok: true, ...res });
      });
      return true;
    }
    if (msg.type === "PULSE_AUTOPILOT_COLLECT_POST") {
      const maxExp = typeof msg.maxExpansions === "number" ? msg.maxExpansions : 60;
      void runCommentCollector(maxExp).then((res) => {
        sendResponse({ ok: true, ...res });
      });
      return true;
    }
    if (msg.type === "PULSE_AUTOPILOT_EXPAND_PROFILE") {
      void expandProfileSectionsAndRescan().then((res) => {
        sendResponse({ ok: true, ...res });
      });
      return true;
    }
    if (msg.type === "PULSE_SYNC_PAGE") {
      const kind = typeof msg.kind === "string" ? msg.kind : "feed";
      void runRequestedPageSync(kind).then((res) => {
        sendResponse(res);
      });
      return true;
    }
    if (msg.type === "PULSE_COLLECT_COMMENTS_STOP") {
      collectStopRequested = true;
      sendResponse({
        running: false,
        expanded: collectExpanded,
        maxExpansions: collectMaxExpansions,
        message: `Stopping after ${collectExpanded} expansions…`,
      });
      return true;
    }
    return false;
  });
}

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
    rateLimit?: { status: number; path: string };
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
    } else if (data.rateLimit) {
      chrome.runtime.sendMessage(
        { type: "PULSE_RATE_LIMIT", status: data.rateLimit.status, path: data.rateLimit.path },
        () => {
          void chrome.runtime.lastError;
        },
      );
    }
  } catch {
    // Ignore extension context invalidation after reload.
  }
});
