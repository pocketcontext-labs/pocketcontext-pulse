// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Standardized popup contract shared across PocketContext mirror extensions
 * (Pulse, Wire, Echo, Mail, ...). Eliminates cross-app naming drift and
 * ensures `Sync now` disables cleanly when queued === 0.
 */
export interface StandardPopupState {
  active: boolean;
  autopilotRunning: boolean;
  skipUnchanged: boolean;
  queuedCount: number;
  syncingNow: boolean;
  lastError: string;
}

export interface PopupControlsView {
  primaryAutopilotLabel: "Start" | "Stop";
  syncButtonLabel: "Sync now" | "Syncing…" | "Synced";
  syncButtonDisabled: boolean;
  showErrorBanner: boolean;
}

export function derivePopupControls(state: StandardPopupState): PopupControlsView {
  const syncButtonDisabled = state.syncingNow || state.queuedCount <= 0;
  const syncButtonLabel = state.syncingNow
    ? "Syncing…"
    : state.queuedCount > 0
      ? "Sync now"
      : "Synced";

  return {
    primaryAutopilotLabel: state.autopilotRunning ? "Stop" : "Start",
    syncButtonLabel,
    syncButtonDisabled,
    showErrorBanner: state.lastError.trim().length > 0,
  };
}
