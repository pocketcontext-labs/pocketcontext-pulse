// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * CSP-safe LRU cache converting inline `data:image/*;base64,...` URIs into
 * `blob:` ObjectURLs.
 *
 * PocketContext Drop serves reader HTML with `img-src 'self' blob:`, which
 * intentionally blocks `data:` URIs in `<img src>`. Every avatar, company
 * logo, or inline media thumbnail must pass through this cache before render.
 */
export class BlobUrlCache {
  private readonly cache = new Map<string, string>();
  private readonly maxEntries: number;

  constructor(maxEntries = 600) {
    this.maxEntries = Math.max(16, maxEntries);
  }

  resolve(dataUri: string | null | undefined): string {
    const raw = (dataUri ?? "").trim();
    if (!raw) return "";
    if (raw.startsWith("blob:") || raw.startsWith("/")) return raw;
    const match = /^data:(image\/(?:webp|jpeg|jpg|png|gif));base64,([A-Za-z0-9+/=]+)$/i.exec(raw);
    if (!match) return "";

    const existing = this.cache.get(raw);
    if (existing) {
      // Refresh LRU position.
      this.cache.delete(raw);
      this.cache.set(raw, existing);
      return existing;
    }

    try {
      const mime = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
      const binary = atob(match[2]);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      if (this.cache.size >= this.maxEntries) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) {
          const oldUrl = this.cache.get(oldest);
          this.cache.delete(oldest);
          if (oldUrl) URL.revokeObjectURL(oldUrl);
        }
      }
      this.cache.set(raw, url);
      return url;
    } catch {
      return "";
    }
  }

  clear(): void {
    for (const url of this.cache.values()) {
      URL.revokeObjectURL(url);
    }
    this.cache.clear();
  }

  get size(): number {
    return this.cache.size;
  }
}

export const defaultBlobUrlCache = new BlobUrlCache();

export function dataUriToBlobUrl(dataUri: string | null | undefined): string {
  return defaultBlobUrlCache.resolve(dataUri);
}
