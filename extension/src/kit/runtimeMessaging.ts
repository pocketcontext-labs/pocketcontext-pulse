// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Safe chrome.runtime / chrome.tabs messaging wrapper.
 *
 * Prevents unhandled promise rejections like:
 *   "Unchecked runtime.lastError: The message port closed before a response was received."
 * (observed in Echo T4 when popup or tab closes mid-flight).
 */
export interface RuntimeMessengerLike {
  sendMessage: (message: unknown) => Promise<unknown>;
}

export async function safeRuntimeMessage<TResp = unknown>(
  runtime: RuntimeMessengerLike | undefined,
  message: unknown,
  fallback: TResp,
): Promise<TResp> {
  if (!runtime || typeof runtime.sendMessage !== "function") {
    return fallback;
  }
  try {
    const res = await runtime.sendMessage(message);
    return (res === undefined ? fallback : res) as TResp;
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err);
    if (
      msg.includes("message port closed") ||
      msg.includes("Receiving end does not exist") ||
      msg.includes("Extension context invalidated")
    ) {
      return fallback;
    }
    throw err;
  }
}
