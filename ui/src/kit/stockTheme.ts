// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Canonical PocketContext Stock Apps palette tokens.
 * All PocketContext mirror applications share this forest-green light/dark
 * palette so every app feels part of one cohesive suite.
 */
export const STOCK_ACCENT_LIGHT = "#275d45";
export const STOCK_ACCENT_LIGHT_HOVER = "#1f4c38";
export const STOCK_ACCENT_LIGHT_SOFT = "#e9f2ee";

export const STOCK_ACCENT_DARK = "#4c9a76";
export const STOCK_ACCENT_DARK_HOVER = "#5db089";
export const STOCK_ACCENT_DARK_SOFT = "#1a2d24";

export const STOCK_THEME_LIGHT = {
  "--pc-bg": "#f8f9fa",
  "--pc-surface": "#ffffff",
  "--pc-surface-subtle": "#f1f3f5",
  "--pc-border": "#e2e6ea",
  "--pc-border-strong": "#cbd2d9",
  "--pc-text": "#182026",
  "--pc-text-muted": "#5c6b77",
  "--pc-accent": STOCK_ACCENT_LIGHT,
  "--pc-accent-hover": STOCK_ACCENT_LIGHT_HOVER,
  "--pc-accent-text": "#ffffff",
  "--pc-accent-soft": STOCK_ACCENT_LIGHT_SOFT,
  "--pc-success": "#15803d",
  "--pc-success-soft": "#ecfdf5",
  "--pc-danger": "#b42318",
  "--pc-danger-soft": "#fef3f2",
  "--pc-warn": "#9a5b13",
  "--pc-warn-soft": "#fef6e7",
  "--pc-info": "#1d4ed8",
  "--pc-info-soft": "#eff6ff",
  "--pc-radius": "10px",
} as const;

export const STOCK_THEME_DARK = {
  "--pc-bg": "#111518",
  "--pc-surface": "#181d21",
  "--pc-surface-subtle": "#20272d",
  "--pc-border": "#2c353d",
  "--pc-border-strong": "#3d4954",
  "--pc-text": "#eef2f5",
  "--pc-text-muted": "#98a6b3",
  "--pc-accent": STOCK_ACCENT_DARK,
  "--pc-accent-hover": STOCK_ACCENT_DARK_HOVER,
  "--pc-accent-text": "#0c1712",
  "--pc-accent-soft": STOCK_ACCENT_DARK_SOFT,
  "--pc-success": "#4ade80",
  "--pc-success-soft": "#132a1d",
  "--pc-danger": "#f97066",
  "--pc-danger-soft": "#2e1717",
  "--pc-warn": "#f5b963",
  "--pc-warn-soft": "#2b2113",
  "--pc-info": "#7bb2ff",
  "--pc-info-soft": "#172438",
} as const;
