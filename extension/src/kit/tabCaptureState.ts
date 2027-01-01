// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Per-tab live capture state store & Chrome action badge helper.
 *
 * Gives every mirror extension a consistent green "✓" capture badge on captured
 * tabs and a structured "Current Page" status card for the popup UI (including
 * a 1-click "Open in Mirror" deep link).
 */
export type TabCaptureStatus = "idle" | "pending" | "captured" | "skipped" | "error";

export interface TabCaptureEntry {
  tabId: number;
  status: TabCaptureStatus;
  entityKey?: string;
  title?: string;
  subtitle?: string;
  mirrorDeepLink?: string;
  detail?: string;
  updatedAt: number;
}

export interface ActionBadgeLike {
  setBadgeText(details: { tabId?: number; text: string }): Promise<void> | void;
  setBadgeBackgroundColor?(details: { tabId?: number; color: string }): Promise<void> | void;
  setBadgeTextColor?(details: { tabId?: number; color: string }): Promise<void> | void;
}

const BADGE_STYLE: Record<TabCaptureStatus, { text: string; bg: string; fg: string }> = {
  idle: { text: "", bg: "#275d45", fg: "#ffffff" },
  pending: { text: "…", bg: "#5c6b77", fg: "#ffffff" },
  captured: { text: "✓", bg: "#275d45", fg: "#ffffff" },
  skipped: { text: "", bg: "#5c6b77", fg: "#ffffff" },
  error: { text: "!", bg: "#b42318", fg: "#ffffff" },
};

export async function updateTabCaptureBadge(
  actionApi: ActionBadgeLike | undefined,
  tabId: number,
  status: TabCaptureStatus,
): Promise<void> {
  if (!actionApi || typeof tabId !== "number" || tabId < 0) return;
  const style = BADGE_STYLE[status] ?? BADGE_STYLE.idle;
  try {
    await actionApi.setBadgeText({ tabId, text: style.text });
    if (style.text && actionApi.setBadgeBackgroundColor) {
      await actionApi.setBadgeBackgroundColor({ tabId, color: style.bg });
    }
    if (style.text && actionApi.setBadgeTextColor) {
      await actionApi.setBadgeTextColor({ tabId, color: style.fg });
    }
  } catch {
    // Tab may have closed mid-update; ignore benign MV3 badge errors.
  }
}

export class TabCaptureStateStore {
  private readonly entries = new Map<number, TabCaptureEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = 100) {
    this.maxEntries = Math.max(10, maxEntries);
  }

  set(entry: Omit<TabCaptureEntry, "updatedAt"> & { updatedAt?: number }): TabCaptureEntry {
    const full: TabCaptureEntry = {
      ...entry,
      updatedAt: entry.updatedAt ?? Date.now(),
    };
    this.entries.delete(entry.tabId);
    this.entries.set(entry.tabId, full);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return full;
  }

  get(tabId: number): TabCaptureEntry | undefined {
    return this.entries.get(tabId);
  }

  delete(tabId: number): void {
    this.entries.delete(tabId);
  }

  size(): number {
    return this.entries.size;
  }
}
