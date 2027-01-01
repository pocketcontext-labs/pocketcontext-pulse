// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Standardized Stock Apps contextual Help (?) and Guide contract.
 * Enforces every PocketContext mirror ships clear non-technical onboarding
 * from day 1 instead of adding it retroactively.
 */
export interface HelpTopic {
  id: string;
  title: string;
  summary: string;
  steps?: string[];
  caveat?: string;
}

export interface MirrorHelpRegistry {
  appName: string;
  sourceName: string;
  topics: Record<string, HelpTopic>;
}

/**
 * Formats a compact single-line tip bar string from a HelpTopic so screens keep
 * above-the-fold content visible (~40px bar instead of 150px explainer boxes).
 */
export function formatCompactTipText(topic: HelpTopic, maxChars = 160): string {
  const raw = `${topic.title}: ${topic.summary}`.replace(/\s+/g, " ").trim();
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function validateHelpRegistry(registry: MirrorHelpRegistry, requiredTopicIds: string[]): string[] {
  const missing: string[] = [];
  for (const id of requiredTopicIds) {
    const topic = registry.topics[id];
    if (!topic || !topic.title.trim() || !topic.summary.trim()) {
      missing.push(id);
    }
  }
  return missing;
}
