// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Serialized MV3 batch queue with drain-to-zero `syncNow` lock.
 *
 * Eliminates the concurrent flush race observed in Echo T10 (`QUEUED 25->50->25`)
 * and Pulse T69 (`QUEUED 6` after clicking Sync now): every enqueue and flush
 * serializes through `queueChain`, and `syncNow()` loops until remaining === 0
 * (or a hard server error stops it) while locking out overlapping pushes.
 */
export interface QueueStorage<T> {
  load(): Promise<T[]>;
  save(items: T[]): Promise<void>;
}

export interface FlushResult {
  ok: boolean;
  sent: number;
  remaining: number;
  statusCode?: number;
  error?: string;
}

export class SerializedBatchQueue<T> {
  private chain: Promise<void> = Promise.resolve();
  private activeFlush: Promise<FlushResult> | null = null;
  private readonly maxQueued: number;

  constructor(
    private readonly storage: QueueStorage<T>,
    private readonly sendBatch: (batch: T) => Promise<{ ok: boolean; statusCode: number; error?: string }>,
    opts?: { maxQueued?: number },
  ) {
    this.maxQueued = Math.max(1, opts?.maxQueued ?? 80);
  }

  private runSerialized<R>(fn: () => Promise<R>): Promise<R> {
    const next = this.chain.then(fn, fn);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async enqueue(item: T): Promise<number> {
    return this.runSerialized(async () => {
      const items = await this.storage.load();
      items.push(item);
      if (items.length > this.maxQueued) {
        items.splice(0, items.length - this.maxQueued);
      }
      await this.storage.save(items);
      return items.length;
    });
  }

  async size(): Promise<number> {
    return this.runSerialized(async () => (await this.storage.load()).length);
  }

  /**
   * Drains the entire queue to 0 under a single in-flight lock.
   * Concurrent callers await the same drain promise instead of double-sending
   * or returning stale non-zero `remaining` counts.
   */
  async drainAll(): Promise<FlushResult> {
    if (this.activeFlush) {
      return this.activeFlush;
    }

    const runner = (async (): Promise<FlushResult> => {
      let sent = 0;
      while (true) {
        const head = await this.runSerialized(async () => {
          const items = await this.storage.load();
          return items.length > 0 ? items[0] : undefined;
        });
        if (head === undefined) {
          return { ok: true, sent, remaining: 0 };
        }

        const res = await this.sendBatch(head);
        if (!res.ok) {
          const remaining = await this.size();
          return {
            ok: false,
            sent,
            remaining,
            statusCode: res.statusCode,
            error: res.error || `HTTP ${res.statusCode}`,
          };
        }

        sent++;
        await this.runSerialized(async () => {
          const items = await this.storage.load();
          items.shift();
          await this.storage.save(items);
        });
      }
    })();

    this.activeFlush = runner;
    try {
      return await runner;
    } finally {
      this.activeFlush = null;
    }
  }
}
