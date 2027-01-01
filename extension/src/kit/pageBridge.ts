// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Safe, namespaced MAIN-world <-> ISOLATED content-script `window.postMessage`
 * bridge for reading structured SPA globals or invoking read-only page APIs.
 */
export interface PageBridgeEnvelope<T = unknown> {
  source: string;
  requestId: string;
  kind: "request" | "response";
  action: string;
  payload?: T;
  error?: string;
}

export interface PageBridgeClientOptions {
  namespace: string;
  timeoutMs?: number;
  win?: Pick<Window, "postMessage" | "addEventListener" | "removeEventListener">;
}

export function createPageBridgeClient(opts: PageBridgeClientOptions) {
  const namespace = opts.namespace.trim();
  const timeoutMs = opts.timeoutMs ?? 5000;
  const win = opts.win ?? (typeof window !== "undefined" ? window : undefined);
  let seq = 0;

  return {
    request<TReq = unknown, TRes = unknown>(action: string, payload?: TReq): Promise<TRes> {
      if (!win) {
        return Promise.reject(new Error("Page bridge unavailable outside window context"));
      }
      const requestId = `${namespace}:${Date.now()}:${++seq}`;
      return new Promise<TRes>((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error(`Page bridge request timed out (${action})`));
        }, timeoutMs);

        const onMessage = (event: MessageEvent) => {
          if (event.source !== win) return;
          const data = event.data as Partial<PageBridgeEnvelope<TRes>> | null;
          if (!data || typeof data !== "object") return;
          if (data.source !== namespace || data.kind !== "response" || data.requestId !== requestId) {
            return;
          }
          cleanup();
          if (data.error) {
            reject(new Error(data.error));
          } else {
            resolve(data.payload as TRes);
          }
        };

        const cleanup = () => {
          clearTimeout(timer);
          win.removeEventListener("message", onMessage as EventListener);
        };

        win.addEventListener("message", onMessage as EventListener);
        const envelope: PageBridgeEnvelope<TReq> = {
          source: namespace,
          requestId,
          kind: "request",
          action,
          payload,
        };
        win.postMessage(envelope, "*");
      });
    },
  };
}
