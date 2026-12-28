// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Midnight-safe incremental skip watermark engine for DOM-walking Autopilots
 * (Wire T17/19, Echo T16, and future messaging/email mirrors).
 *
 * Rules:
 * - Never skip a thread/chat whose previous capture had 0 messages (`messageCount === 0`),
 *   fixing the Forum Supergroup emptyHistory trap (Wire T20).
 * - If the preview text or latest message fingerprint changed -> never skip.
 * - If time label rolled over midnight (e.g. "23:55" -> "Yesterday") with identical
 *   preview fingerprint and `syncedAt` within the same 48h window -> safe to skip.
 */
export interface TrackedThreadWatermark {
  fingerprint: string;
  previewHash: string;
  timeLabel: string;
  messageCount: number;
  syncedAtMs: number;
}

export interface LiveThreadSummary {
  key: string;
  previewHash: string;
  timeLabel: string;
  hasUnread?: boolean;
}

const RELATIVE_TIME_RE = /^(\d{1,2}:\d{2}(?:\s*[ap]m)?|yesterday|today|ieri|oggi)$/i;

export function shouldSkipUnchangedThread(
  live: LiveThreadSummary,
  tracked: TrackedThreadWatermark | undefined,
  opts: { skipUnchanged: boolean; skipUnread?: boolean; nowMs?: number },
): { skip: boolean; reason: string } {
  if (opts.skipUnread && live.hasUnread) {
    return { skip: true, reason: "unread-protected" };
  }
  if (!opts.skipUnchanged || !tracked) {
    return { skip: false, reason: "not-tracked" };
  }
  if (tracked.messageCount <= 0) {
    return { skip: false, reason: "previously-empty" };
  }
  if (!live.previewHash || live.previewHash !== tracked.previewHash) {
    return { skip: false, reason: "preview-changed" };
  }
  if (live.timeLabel === tracked.timeLabel) {
    return { skip: true, reason: "unchanged-exact" };
  }
  const nowMs = opts.nowMs ?? Date.now();
  const ageHours = (nowMs - tracked.syncedAtMs) / 3_600_000;
  if (
    ageHours >= 0 &&
    ageHours <= 48 &&
    RELATIVE_TIME_RE.test(live.timeLabel.trim()) &&
    RELATIVE_TIME_RE.test(tracked.timeLabel.trim())
  ) {
    return { skip: true, reason: "unchanged-midnight-rollover" };
  }
  return { skip: false, reason: "time-changed" };
}
