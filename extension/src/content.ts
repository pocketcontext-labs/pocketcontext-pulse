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

function isConnectionsListURL(url: string): boolean {
  return /\/mynetwork\/invite-connect\/connections/i.test(url);
}

function isCatchupListURL(url: string): boolean {
  return /\/mynetwork\/catch-up/i.test(url);
}

function isFollowListURL(url: string): boolean {
  return (
    isConnectionsListURL(url) ||
    isCatchupListURL(url) ||
    /\/mynetwork\/network-manager\/people-follow\/(?:followers|following)/i.test(url)
  );
}

function collectRenderedProfileHrefSet(): Set<string> {
  const main = document.querySelector("main") || document.body;
  const seen = new Set<string>();
  if (!main) return seen;
  for (const a of Array.from(main.querySelectorAll('a[href*="/in/"]'))) {
    const href = (a.getAttribute("href") || "").split("?")[0].split("#")[0].toLowerCase();
    if (href) seen.add(href);
  }
  return seen;
}

function countRenderedProfileLinks(): number {
  return collectRenderedProfileHrefSet().size;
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

const LIST_PAGINATION_LABEL_RE =
  /^(?:load\s+(?:\d+\s+)?more(?:\s+(?:connections?|results?|people|followers?|following))?|show\s+(?:\d+\s+)?more(?:\s+(?:results?|connections?|people|followers?|following))?|see\s+(?:\d+\s+)?more(?:\s+(?:results?|connections?|people|followers?|following))?|view\s+(?:\d+\s+)?more(?:\s+(?:results?|connections?|people))?|carica\s+(?:altri?|altre)(?:\s+(?:risultati|collegamenti|connessioni))?|mostra\s+(?:altri?|altre)(?:\s+(?:risultati|collegamenti|connessioni))?)$/i;

function readExpectedListTotal(kindLabel: string): number {
  const main = document.querySelector("main") || document.body;
  if (!main) return 0;
  const kw =
    kindLabel === "connections"
      ? "(?:connections?|collegamenti|connessioni)"
      : kindLabel === "followers"
        ? "(?:followers?|follower)"
        : "(?:following|seguiti)";
  const re = new RegExp(`^([\\d,.]+)\\s+${kw}\\b`, "i");
  for (const el of Array.from(main.querySelectorAll<HTMLElement>("h1, h2, h3, header, span, p, div")).slice(0, 120)) {
    if (el.children.length > 2) continue;
    const txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    if (!txt || txt.length > 60) continue;
    const m = re.exec(txt);
    if (m) {
      const n = Number.parseInt(m[1].replace(/[,.]/g, ""), 10);
      if (Number.isFinite(n) && n > 0 && n < 500000) return n;
    }
  }
  return 0;
}

function hasVisibleLoadingSpinner(): boolean {
  const main = document.querySelector("main") || document.body;
  if (!main) return false;
  for (const el of Array.from(
    main.querySelectorAll<HTMLElement>('[role="progressbar"], [aria-busy="true"], .artdeco-loader'),
  )) {
    if (isElementVisible(el)) return true;
  }
  return false;
}

function findListLoadMoreButton(): HTMLElement | null {
  const main = document.querySelector("main") || document.body;
  if (!main) return null;
  // Pass 1: standard buttons, role=button, links (matching text OR aria-label).
  for (const btn of Array.from(main.querySelectorAll<HTMLElement>("button, [role='button'], a"))) {
    if (!isElementVisible(btn) || isInsideSidebarOrNav(btn)) continue;
    const label = (btn.innerText || btn.textContent || "").replace(/\s+/g, " ").trim();
    const aria = (btn.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    if ((label && label.length <= 48 && LIST_PAGINATION_LABEL_RE.test(label)) || (aria && aria.length <= 64 && LIST_PAGINATION_LABEL_RE.test(aria))) {
      return btn;
    }
  }
  // Pass 2: Flagship Web SDUI leaf <span>/<p>/<div> controls rendered without role="button".
  for (const el of Array.from(main.querySelectorAll<HTMLElement>("span, p, div"))) {
    if (el.children.length > 1) continue;
    if (!isElementVisible(el) || isInsideSidebarOrNav(el)) continue;
    const label = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    if (!label || label.length > 48 || !LIST_PAGINATION_LABEL_RE.test(label)) continue;
    const target = resolveClickableTarget(el);
    if (isLikelyInteractive(el) || isLikelyInteractive(target)) {
      return target;
    }
  }
  const fallback = findNextCommentLoadMoreButton();
  return fallback ? fallback.el : null;
}

function getScrollableListContainers(): HTMLElement[] {
  const out: HTMLElement[] = [];
  const mainEl = document.querySelector<HTMLElement>("main");
  if (!mainEl) return out;
  if (mainEl.scrollHeight > mainEl.clientHeight + 20) {
    out.push(mainEl);
  }
  for (const el of Array.from(mainEl.querySelectorAll<HTMLElement>("div, section, ul")).slice(0, 160)) {
    if (el.scrollHeight > el.clientHeight + 80) {
      const style = window.getComputedStyle(el);
      if (style.overflowY === "auto" || style.overflowY === "scroll") {
        out.push(el);
      }
    }
  }
  return out;
}

function extractProfileSlugFromHrefFast(href: string): string {
  const m = /\/in\/([^/?#]+)/i.exec(href);
  if (!m || !m[1]) return "";
  try {
    return decodeURIComponent(m[1]).trim().toLowerCase();
  } catch {
    return m[1].trim().toLowerCase();
  }
}

function fetchKnownListSlugs(kind: string): Promise<{ total: number; slugs: Set<string> }> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: "PULSE_GET_KNOWN_SLUGS", kind }, (resp) => {
        void chrome.runtime.lastError;
        const list: string[] = Array.isArray(resp?.slugs) ? resp.slugs : [];
        const set = new Set<string>();
        for (const s of list) {
          if (typeof s === "string" && s.trim()) set.add(s.trim().toLowerCase());
        }
        resolve({ total: Number(resp?.total || set.size), slugs: set });
      });
    } catch {
      resolve({ total: 0, slugs: new Set<string>() });
    }
  });
}

async function scrollAllListContainersDown(nudgeUpFirst: boolean, fastMode = false) {
  const containers = getScrollableListContainers();
  if (nudgeUpFirst) {
    // Nudge slightly up then back down so IntersectionObserver sentinels re-enter the viewport.
    window.scrollBy({ top: -450, behavior: "instant" as ScrollBehavior });
    for (const c of containers) {
      c.scrollTop = Math.max(0, c.scrollTop - 450);
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  if (!fastMode || nudgeUpFirst) {
    // Bring the last rendered /in/ connection card into view so lazy sentinels right below it trigger.
    const mainEl = document.querySelector("main") || document.body;
    if (mainEl) {
      const links = mainEl.querySelectorAll<HTMLElement>('a[href*="/in/"]');
      const lastLink = links.length > 0 ? links[links.length - 1] : null;
      if (lastLink) {
        lastLink.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
        await new Promise((r) => setTimeout(r, fastMode ? 60 : 120));
      }
    }
  }

  window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" as ScrollBehavior });
  for (const c of containers) {
    c.scrollTop = c.scrollHeight;
  }
}

async function runFollowListCollector(maxScrolls: number): Promise<{ cardsSeen: number; batches: number; stopped: boolean }> {
  if (collectRunning) {
    return { cardsSeen: countRenderedProfileLinks(), batches: collectExpanded, stopped: false };
  }
  collectRunning = true;
  collectStopRequested = false;
  collectExpanded = 0;
  collectMaxExpansions = Math.min(500, Math.max(5, maxScrolls));
  const lowPath = window.location.pathname.toLowerCase();
  const kindLabel = lowPath.includes("/connections")
    ? "connections"
    : lowPath.includes("/catch-up")
      ? "catch-up"
      : lowPath.includes("/followers")
        ? "followers"
        : "following";
  collectMessage = `Checking already-synced ${kindLabel}…`;
  const startUrl = window.location.href;

  const seenProfileHrefs = new Set<string>();
  let stagnantRounds = 0;
  let newCapturedCount = 0;
  let skippedKnownCount = 0;
  let consecutiveKnownCount = 0;
  let pendingNewPages = 0;

  try {
    showPulseSyncToast(`Pulse · Checking synced ${kindLabel}…`, "syncing", { stoppable: true });

    // 1. Fetch already-synced slugs from Pulse so we NEVER re-upload known items
    //    and can fast-skip already-synced pages (or auto-stop immediately on incremental syncs!).
    const known =
      kindLabel === "catch-up"
        ? { total: 0, slugs: new Set<string>() }
        : await fetchKnownListSlugs(kindLabel);
    if (known.slugs.size > 0) {
      window.postMessage(
        {
          source: "pocketcontext-pulse-iso",
          type: "SEED_KNOWN_LIST_SLUGS",
          kind: kindLabel,
          slugs: Array.from(known.slugs),
        },
        window.location.origin,
      );
    }

    const inspectNewVisibleLinks = (): { addedTotal: number; addedNew: number; addedKnown: number } => {
      let addedTotal = 0;
      let addedNew = 0;
      let addedKnown = 0;
      for (const h of collectRenderedProfileHrefSet()) {
        if (seenProfileHrefs.has(h)) continue;
        seenProfileHrefs.add(h);
        addedTotal += 1;
        const slug = extractProfileSlugFromHrefFast(h);
        if (slug && known.slugs.has(slug)) {
          addedKnown += 1;
          skippedKnownCount += 1;
          consecutiveKnownCount += 1;
        } else {
          addedNew += 1;
          newCapturedCount += 1;
          consecutiveKnownCount = 0;
        }
      }
      return { addedTotal, addedNew, addedKnown };
    };

    const initial = inspectNewVisibleLinks();
    if (initial.addedNew > 0 || known.slugs.size === 0) {
      requestMainRescan();
      pendingNewPages += 1;
    }

    let expectedTotal = readExpectedListTotal(kindLabel);
    const totalSuffix = () => (expectedTotal > 0 ? ` / ${expectedTotal.toLocaleString()}` : "");

    // On LinkedIn Connections (sorted newest-first), if Pulse already has almost all
    // connections (allowing a small buffer for deactivated/hibernated accounts that
    // LinkedIn's header counter still includes), stop as soon as we hit 25 consecutive
    // already-synced connections — turning daily syncs from minutes into ~2 seconds!
    const incrementalStopEnabled = () => {
      if (kindLabel !== "connections" || known.total <= 0) return false;
      if (expectedTotal === 0) return true;
      const missingTolerance = Math.max(10, Math.ceil(expectedTotal * 0.02));
      return known.total >= expectedTotal - missingTolerance;
    };

    let consecutiveEmptyRounds = 0;

    while (!collectStopRequested && collectExpanded < collectMaxExpansions) {
      if (window.location.href !== startUrl) {
        collectMessage = `Stopped: navigated away from ${kindLabel}.`;
        break;
      }
      if (expectedTotal === 0) {
        expectedTotal = readExpectedListTotal(kindLabel);
      }

      if (incrementalStopEnabled() && consecutiveKnownCount >= 25) {
        collectMessage =
          newCapturedCount > 0
            ? `Up to date! +${newCapturedCount.toLocaleString()} new ${kindLabel} synced (${skippedKnownCount.toLocaleString()} already synced skipped).`
            : `Already up to date! All recent ${kindLabel} are already in Pulse.`;
        break;
      }

      const prevSeenSize = seenProfileHrefs.size;
      const prevHeight = document.documentElement.scrollHeight;
      const isFastSkipping = known.slugs.size > 0 && consecutiveKnownCount >= 10;

      // 1. Click "Load more" / "Show more results" pagination button if present (strictly read-only).
      let loadMoreBtn = findListLoadMoreButton();
      if (!loadMoreBtn) {
        // 2. Scroll window + nested scroll containers (with fast-skip speed on known pages
        //    and up/down nudge on stagnant rounds).
        await scrollAllListContainersDown(stagnantRounds >= 1, isFastSkipping);
        if (!isFastSkipping) {
          await new Promise((r) => setTimeout(r, 150));
        }
        loadMoreBtn = findListLoadMoreButton();
      }
      if (loadMoreBtn && !collectStopRequested && window.location.href === startUrl) {
        loadMoreBtn.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "center" });
        await new Promise((r) => setTimeout(r, isFastSkipping ? 100 : 180));
        if (collectStopRequested || window.location.href !== startUrl) break;
        loadMoreBtn.click();
      }

      collectExpanded += 1;

      // Event-driven fast wait: poll every 100ms until new cards appear (usually 250-450ms!)
      // instead of wasting a fixed 1.6s on every single page.
      const maxWaitMs = stagnantRounds >= 2 ? 2400 : 1600;
      const waitDeadline = Date.now() + maxWaitMs;
      let delta = { addedTotal: 0, addedNew: 0, addedKnown: 0 };
      while (Date.now() < waitDeadline && !collectStopRequested && window.location.href === startUrl) {
        await new Promise((r) => setTimeout(r, 100));
        const stepDelta = inspectNewVisibleLinks();
        delta.addedTotal += stepDelta.addedTotal;
        delta.addedNew += stepDelta.addedNew;
        delta.addedKnown += stepDelta.addedKnown;
        if (delta.addedTotal > 0) {
          // Give React one brief tick (120ms) to finish mounting the rest of the batch.
          await new Promise((r) => setTimeout(r, 120));
          const tail = inspectNewVisibleLinks();
          delta.addedTotal += tail.addedTotal;
          delta.addedNew += tail.addedNew;
          delta.addedKnown += tail.addedKnown;
          break;
        }
      }

      if (delta.addedTotal === 0 && hasVisibleLoadingSpinner() && !collectStopRequested && window.location.href === startUrl) {
        const extraDeadline = Date.now() + 2400;
        while (Date.now() < extraDeadline && !collectStopRequested && hasVisibleLoadingSpinner()) {
          await new Promise((r) => setTimeout(r, 180));
          const stepDelta = inspectNewVisibleLinks();
          delta.addedTotal += stepDelta.addedTotal;
          delta.addedNew += stepDelta.addedNew;
          delta.addedKnown += stepDelta.addedKnown;
          if (delta.addedTotal > 0) break;
        }
      }
      if (collectStopRequested || window.location.href !== startUrl) break;

      // Only run full DOM extraction & flush when brand-new unsynced connections appeared!
      // When every card on this page is already in Pulse, skip DOM parsing + HTTP completely!
      if (delta.addedNew > 0) {
        requestMainRescan();
        pendingNewPages += 1;
      }

      if (delta.addedTotal > 0) {
        stagnantRounds = 0;
        consecutiveEmptyRounds = 0;
      } else {
        consecutiveEmptyRounds += 1;
        if (document.documentElement.scrollHeight > prevHeight + 40) {
          stagnantRounds = Math.min(stagnantRounds + 1, 2);
        } else if (seenProfileHrefs.size === prevSeenSize) {
          stagnantRounds += 1;
        }
      }

      const modeVerb = delta.addedNew === 0 && skippedKnownCount > 0 ? "Fast-skipping known" : `Loading ${kindLabel}`;
      collectMessage = `${modeVerb}: +${newCapturedCount.toLocaleString()} new · ${skippedKnownCount.toLocaleString()} skipped (${seenProfileHrefs.size.toLocaleString()}${totalSuffix()})…`;
      showPulseSyncToast(
        `Pulse · ${modeVerb}: +${newCapturedCount.toLocaleString()} new (${seenProfileHrefs.size.toLocaleString()}${totalSuffix()})`,
        "syncing",
        { stoppable: true },
      );

      // Flush every 3 pages that actually had NEW items (zero wasted flushes during fast-skip!).
      if (pendingNewPages >= 3) {
        pendingNewPages = 0;
        try {
          chrome.runtime.sendMessage({ type: "PULSE_FLUSH_NOW" }, () => {
            void chrome.runtime.lastError;
          });
        } catch {
          // ignore
        }
      }

      // Stop cleanly once 3 consecutive rounds yield 0 new cards (or 5 if we're still well below LinkedIn's header count).
      // Note: LinkedIn's header total often exceeds renderable cards by a few deactivated/hibernated accounts.
      const nearEnd = expectedTotal > 0 && seenProfileHrefs.size >= expectedTotal - Math.max(15, Math.ceil(expectedTotal * 0.02));
      const maxStagnant = nearEnd || expectedTotal === 0 ? 3 : 5;
      if (stagnantRounds >= maxStagnant || consecutiveEmptyRounds >= maxStagnant + 1) {
        collectMessage = `Done! +${newCapturedCount.toLocaleString()} new ${kindLabel} (${skippedKnownCount.toLocaleString()} skipped, ${seenProfileHrefs.size.toLocaleString()}${totalSuffix()} total).`;
        break;
      }
    }

    if (collectStopRequested) {
      collectMessage = `Stopped: +${newCapturedCount.toLocaleString()} new ${kindLabel} (${skippedKnownCount.toLocaleString()} skipped).`;
    } else if (collectExpanded >= collectMaxExpansions) {
      collectMessage = `Captured +${newCapturedCount.toLocaleString()} new ${kindLabel} (${seenProfileHrefs.size.toLocaleString()}${totalSuffix()} scanned).`;
    }

    // Final rescan & flush ONLY if we captured any new unsynced items.
    if (newCapturedCount > 0 || pendingNewPages > 0) {
      requestMainRescan();
      await new Promise((r) => setTimeout(r, 300));
      await flushNowAndWait(15000);
    }
    showPulseSyncToast(
      newCapturedCount > 0
        ? `Pulse · Synced +${newCapturedCount.toLocaleString()} new ${kindLabel} ✓`
        : `Pulse · All ${kindLabel} already up to date ✓`,
      "done",
    );
    return { cardsSeen: seenProfileHrefs.size, batches: collectExpanded, stopped: collectStopRequested };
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

function showPulseSyncToast(
  message: string,
  state: "syncing" | "done",
  opts?: { stoppable?: boolean },
) {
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
      "gap:8px",
    ].join(";");
    document.body.appendChild(el);
  }
  if (syncToastTimer !== null) {
    clearTimeout(syncToastTimer);
    syncToastTimer = null;
  }
  const stoppable = Boolean(opts?.stoppable) && state === "syncing";
  el.style.pointerEvents = stoppable ? "auto" : "none";
  el.style.background = state === "done" ? "#1f4c38" : "#275d45";
  el.style.color = "#ffffff";
  el.style.opacity = "1";
  el.textContent = "";
  const textSpan = document.createElement("span");
  textSpan.textContent = message;
  el.appendChild(textSpan);
  if (stoppable) {
    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.textContent = "Stop";
    stopBtn.style.cssText = [
      "margin-left:4px",
      "padding:2px 8px",
      "border-radius:999px",
      "border:1px solid rgba(255,255,255,0.45)",
      "background:rgba(255,255,255,0.16)",
      "color:#ffffff",
      "font-size:11px",
      "font-weight:600",
      "cursor:pointer",
    ].join(";");
    stopBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      collectStopRequested = true;
      try {
        chrome.runtime.sendMessage({ type: "PULSE_SYNC_SEQUENCE_STOP" }, () => {
          void chrome.runtime.lastError;
        });
      } catch {
        // ignore
      }
      showPulseSyncToast("Pulse · Sync stopped", "done");
    });
    el.appendChild(stopBtn);
  }
  if (state === "done") {
    syncToastTimer = setTimeout(() => {
      if (el) el.style.opacity = "0";
      syncToastTimer = setTimeout(() => {
        el?.remove();
      }, 280);
    }, 3500);
  }
}

function normalizeCompanyMatchName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|limited|gmbh|s\.?r\.?l\.?|s\.?p\.?a\.?|corp|corporation|co|plc|bv|b\.v\.|ag|sa)\b\.?/gi, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function findMatchingCompanyUrlOnSearchPage(targetName: string): string {
  const main = document.querySelector("main") || document.body;
  if (!main) return "";
  const queryNorm = normalizeCompanyMatchName(targetName);
  const candidates: Array<{ url: string; name: string; score: number }> = [];
  const seen = new Set<string>();

  for (const a of Array.from(main.querySelectorAll('a[href*="/company/"], a[href*="/school/"]'))) {
    const href = (a.getAttribute("href") || "").trim();
    if (!href) continue;
    let abs = href;
    if (abs.startsWith("/")) abs = `https://www.linkedin.com${abs}`;
    let kind = "";
    let slug = "";
    try {
      const u = new URL(abs);
      if (!u.hostname.toLowerCase().endsWith("linkedin.com")) continue;
      const m = /^\/(company|school)\/([^/?#]+)/i.exec(u.pathname);
      if (!m || !m[2]) continue;
      kind = m[1].toLowerCase();
      slug = m[2];
    } catch {
      continue;
    }
    const baseUrl = `https://www.linkedin.com/${kind}/${slug}/`;
    if (seen.has(baseUrl.toLowerCase())) continue;
    seen.add(baseUrl.toLowerCase());

    const card = a.closest("li, article, [role='listitem']") || a.parentElement || a;
    const rawText = ((a.textContent || "").trim().split("\n")[0] || "").trim() ||
      ((card.textContent || "").trim().split("\n")[0] || "").trim();
    const candNorm = normalizeCompanyMatchName(rawText);
    const slugNorm = normalizeCompanyMatchName(decodeURIComponent(slug).replace(/[-_]+/g, " "));

    let score = 0;
    if (queryNorm) {
      if (candNorm === queryNorm || slugNorm === queryNorm) score = 100;
      else if (candNorm.startsWith(queryNorm) || queryNorm.startsWith(candNorm)) score = 70;
      else if (candNorm.includes(queryNorm) || slugNorm.includes(queryNorm)) score = 45;
    }
    candidates.push({ url: baseUrl, name: rawText, score });
  }

  if (candidates.length === 0) return "";
  candidates.sort((a, b) => b.score - a.score);
  if (candidates[0].score >= 45) return candidates[0].url;
  return "";
}

async function runRequestedPageSync(
  kind: string,
  opts?: { stepIndex?: number; stepTotal?: number; label?: string; keepToastOpen?: boolean },
): Promise<{ ok: boolean; kind: string; resolvedCompanyUrl?: string }> {
  const labels: Record<string, string> = {
    profile: "profile",
    experience: "full experience & logos",
    post: "post & all comments",
    chat: "conversation messages",
    company: "company details & logo",
    company_posts: "company posts",
    company_search: "company lookup",
    connections: "connections",
    followers: "followers",
    following: "following",
    catchup: "catch-up milestones",
    my_posts: "my posts analytics",
    notifications: "notifications",
    feed: "feed",
  };
  const baseLabel = opts?.label ? `${opts.label} · ${labels[kind] || kind}` : (labels[kind] || "page");
  const isMulti = Boolean(opts?.stepTotal && opts.stepTotal > 1);
  const progressPrefix = isMulti ? `${opts?.stepIndex || 1}/${opts?.stepTotal} · ` : "";
  showPulseSyncToast(`Pulse · ${progressPrefix}Syncing ${baseLabel}…`, "syncing", { stoppable: isMulti });
  const startUrl = window.location.href;
  let resolvedCompanyUrl = "";

  try {
    if (kind === "profile" || kind === "experience") {
      await expandProfileSectionsAndRescan();
    } else if (kind === "post") {
      await runCommentCollector(60);
    } else if (kind === "my_posts") {
      await runCommentCollector(20);
    } else if (kind === "followers" || kind === "following" || kind === "connections" || kind === "catchup") {
      await runFollowListCollector(kind === "catchup" ? 80 : 250);
    } else if (kind === "chat") {
      // Let LinkedIn Messaging hydrate active thread + scroll slightly to trigger Voyager message fetch.
      await new Promise((r) => setTimeout(r, 900));
      await requestMainRescanAndWait(950);
      await flushNowAndWait(10000);
    } else if (kind === "company_search") {
      // Wait briefly for search cards, scroll once, capture results, and locate the matching company URL.
      await new Promise((r) => setTimeout(r, 700));
      const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (maxY > 0) {
        window.scrollTo({ top: Math.min(600, maxY), behavior: "instant" as ScrollBehavior });
        await new Promise((r) => setTimeout(r, 450));
      }
      await requestMainRescanAndWait(950);
      await flushNowAndWait(10000);
      let kw = opts?.label || "";
      try {
        const u = new URL(window.location.href);
        kw = u.searchParams.get("keywords") || kw;
      } catch {
        // ignore
      }
      if (kw) {
        resolvedCompanyUrl = findMatchingCompanyUrlOnSearchPage(kw);
      }
    } else if (kind === "company_posts") {
      // Scroll company posts feed to capture recent posts & inline "... more" text.
      const clicked = new WeakSet<HTMLElement>();
      for (let i = 0; i < 6; i++) {
        if (window.location.href !== startUrl) break;
        const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const nextY = Math.min(maxY, i * 850);
        window.scrollTo({ top: nextY, behavior: "instant" as ScrollBehavior });
        await new Promise((r) => setTimeout(r, 450));
        const moreBtns = findVisibleInlineMoreButtons(clicked);
        for (const b of moreBtns.slice(0, 4)) {
          clicked.add(b);
          b.click();
          await new Promise((r) => setTimeout(r, 120));
        }
        if (nextY >= maxY && i > 0) break;
      }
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
    if (!opts?.keepToastOpen && !resolvedCompanyUrl) {
      showPulseSyncToast(`Pulse · ${progressPrefix}Synced ${baseLabel} ✓`, "done");
    }
    return { ok: true, kind, resolvedCompanyUrl: resolvedCompanyUrl || undefined };
  } catch {
    if (!opts?.keepToastOpen) {
      showPulseSyncToast(`Pulse · Sync finished`, "done");
    }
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
  let watchedListPath = "";
  const watchedListHrefs = new Set<string>();
  setInterval(() => {
    if (/\/in\/[^/?#]+/i.test(window.location.pathname)) {
      const href = window.location.href.split("?")[0].split("#")[0];
      if (lastExpandedProfileHref !== href) {
        scheduleAutoExpandOnProfilePage();
      }
    }
    // Live manual-scroll watcher on Connections / Followers / Following:
    // detects ANY newly rendered /in/<slug> card (even inside virtualized or nested scrollers)
    // and immediately triggers rescan + background sync.
    if (document.visibilityState === "visible" && !collectRunning && isFollowListURL(window.location.href)) {
      const p = window.location.pathname.toLowerCase();
      if (p !== watchedListPath) {
        watchedListPath = p;
        watchedListHrefs.clear();
      }
      let newlySeen = 0;
      for (const h of collectRenderedProfileHrefSet()) {
        if (!watchedListHrefs.has(h)) {
          watchedListHrefs.add(h);
          newlySeen += 1;
        }
      }
      if (newlySeen > 0) {
        requestMainRescan();
      }
    }
  }, 1500);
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
      void runRequestedPageSync(kind, {
        stepIndex: typeof msg.stepIndex === "number" ? msg.stepIndex : undefined,
        stepTotal: typeof msg.stepTotal === "number" ? msg.stepTotal : undefined,
        label: typeof msg.label === "string" ? msg.label : undefined,
        keepToastOpen: Boolean(msg.keepToastOpen),
      }).then((res) => {
        sendResponse(res);
      });
      return true;
    }
    if (msg.type === "PULSE_SYNC_TOAST") {
      const message = typeof msg.message === "string" ? msg.message : "Pulse · Sync complete ✓";
      const state = msg.state === "syncing" ? "syncing" : "done";
      showPulseSyncToast(message, state, { stoppable: Boolean(msg.stoppable) });
      sendResponse({ ok: true });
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
    type?: string;
    kind?: string;
    added?: number;
    total?: number;
    item?: CapturedVoyagerItem;
    diag?: PulsePageDiag;
    rateLimit?: { status: number; path: string };
  } | null;
  if (!data || data.source !== MSG_SOURCE) return;

  try {
    if (data.type === "LIST_DELTA" && typeof data.added === "number" && data.added > 0) {
      const kind = data.kind || "items";
      const total = typeof data.total === "number" ? data.total : data.added;
      if (!collectRunning) {
        showPulseSyncToast(`Pulse · Syncing +${data.added} ${kind} (${total} seen)…`, "done");
        // Immediately flush manual-scroll delta to Pulse without waiting for debounce.
        setTimeout(() => {
          try {
            chrome.runtime.sendMessage({ type: "PULSE_FLUSH_NOW" }, () => {
              void chrome.runtime.lastError;
            });
          } catch {
            // ignore
          }
        }, 450);
      }
      return;
    }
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
