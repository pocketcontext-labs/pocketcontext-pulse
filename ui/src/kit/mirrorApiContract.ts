// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

import type { ExtensionSetupInfo } from "./extensionSetup";

/**
 * Canonical API contract types shared between PocketContext mirror Go backends
 * and React UIs so parallel workers never drift on standard endpoints
 * (token.create, token.list, workspace.info, portable_backup).
 */
export interface MirrorIngestTokenMeta {
  id: string;
  label: string;
  token_prefix: string;
  last_used_at: string;
  revoked_at: string;
  created: string;
  active: boolean;
}

export interface MirrorTokenCreateResponse {
  token: MirrorIngestTokenMeta;
  secret: string;
}

export interface MirrorPortableBackupInfo {
  format: "drop-backup/v1";
  backup_path: string;
  restore_path: string;
  max_bytes: number;
}

export interface MirrorWorkspaceInfo {
  app: string;
  display_name: string;
  version: string;
  default_port?: number;
  read_ops: string[];
  write_ops: string[];
  extension?: ExtensionSetupInfo;
  portable_backup?: MirrorPortableBackupInfo;
}

/**
 * Safely extracts the one-time plaintext ingest token secret from a
 * `token.create` API response, throwing a descriptive error instead of ever
 * letting an object reach a React text node.
 */
export function extractCreatedTokenSecret(response: unknown): {
  token: MirrorIngestTokenMeta | null;
  secret: string;
} {
  if (!response || typeof response !== "object") {
    throw new Error("Invalid token.create response: expected JSON object");
  }
  const obj = response as Record<string, unknown>;
  const secret =
    (typeof obj.secret === "string" && obj.secret.trim()) ||
    (typeof obj.token_value === "string" && obj.token_value.trim()) ||
    (typeof obj.plaintext === "string" && obj.plaintext.trim()) ||
    (typeof obj.token === "string" && obj.token.trim()) ||
    "";
  if (!secret) {
    throw new Error("token.create response did not include a plaintext secret string");
  }
  const tokenMeta =
    obj.token && typeof obj.token === "object" && !Array.isArray(obj.token)
      ? (obj.token as MirrorIngestTokenMeta)
      : null;
  return { token: tokenMeta, secret };
}
