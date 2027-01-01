// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Passive SPA navigation + dwell capture controller.
 *
 * Designed for 100% passive mirror extensions on single-page web apps (e.g.
 * video players, short-form feeds, article readers) where items should only be
 * captured after the user genuinely dwells on a route for a configurable
 * duration, cancelling automatically if they navigate away or hide the tab.
 */
export interface SpaRouteTarget {
  /** Stable deduplication key (e.g. video ID, article slug). */
  key: string;
  /** Route archetype (e.g. "watch", "short", "article"). */
  kind: string;
  /** Dwell duration in milliseconds before capture triggers. */
  dwellMs: number;
}

export interface SpaDwellCaptureOptions {
  /** Called once dwell completes. Return "captured" to mark done, "retry" to retry hydration, or "skip". */
  onCapture: (target: SpaRouteTarget, attempt: number) => Promise<"captured" | "retry" | "skip">;
  maxHydrationRetries?: number;
  retryDelayMs?: number;
  isVisible?: () => boolean;
}

export class SpaDwellCaptureController {
  private readonly onCapture: SpaDwellCaptureOptions["onCapture"];
  private readonly maxHydrationRetries: number;
  private readonly retryDelayMs: number;
  private readonly isVisible: () => boolean;

  private activeTarget: SpaRouteTarget | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private capturedKeys = new Set<string>();
  private generation = 0;

  constructor(opts: SpaDwellCaptureOptions) {
    this.onCapture = opts.onCapture;
    this.maxHydrationRetries = opts.maxHydrationRetries ?? 3;
    this.retryDelayMs = opts.retryDelayMs ?? 1500;
    this.isVisible =
      opts.isVisible ??
      (() => (typeof document === "undefined" ? true : document.visibilityState === "visible"));
  }

  /**
   * Notifies the controller of the current SPA route target (or `null` when
   * leaving capturable routes). Resets any pending dwell timer for prior keys.
   */
  onRouteChange(target: SpaRouteTarget | null, opts: { force?: boolean } = {}): void {
    const prevKey = this.activeTarget?.key ?? null;
    const nextKey = target?.key ?? null;
    if (!opts.force && prevKey === nextKey) {
      return;
    }

    this.cancelPending();
    this.activeTarget = target;
    if (!target) return;
    if (!opts.force && this.capturedKeys.has(target.key)) {
      return;
    }
    this.scheduleDwell(target, 1);
  }

  /** Call when tab visibility changes to pause/resume pending dwell timers. */
  onVisibilityChange(): void {
    if (!this.activeTarget) return;
    if (!this.isVisible()) {
      this.cancelPending();
    } else if (!this.capturedKeys.has(this.activeTarget.key) && this.timer === null) {
      this.scheduleDwell(this.activeTarget, 1);
    }
  }

  hasCaptured(key: string): boolean {
    return this.capturedKeys.has(key);
  }

  resetCaptured(): void {
    this.capturedKeys.clear();
  }

  dispose(): void {
    this.cancelPending();
    this.activeTarget = null;
  }

  private cancelPending(): void {
    this.generation++;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleDwell(target: SpaRouteTarget, attempt: number): void {
    if (!this.isVisible()) return;
    const gen = ++this.generation;
    const delay = attempt === 1 ? Math.max(0, target.dwellMs) : this.retryDelayMs;
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (gen !== this.generation || !this.isVisible()) return;
      try {
        const outcome = await this.onCapture(target, attempt);
        if (gen !== this.generation) return;
        if (outcome === "captured") {
          this.capturedKeys.add(target.key);
        } else if (outcome === "retry" && attempt <= this.maxHydrationRetries) {
          this.scheduleDwell(target, attempt + 1);
        }
      } catch {
        if (gen === this.generation && attempt <= this.maxHydrationRetries) {
          this.scheduleDwell(target, attempt + 1);
        }
      }
    }, delay);
  }
}
