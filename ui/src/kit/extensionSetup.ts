// SYNCED FROM pocketcontext-mirror-kit — DO NOT EDIT DIRECTLY.
// Re-sync with: node ../pocketcontext-mirror-kit/packages/parity-oracle/src/cli.mjs sync-kit --dir <repo>

/**
 * Product-agnostic Chrome MV3 extension onboarding & update plan builder for
 * PocketContext Mirror apps (Pulse, Wire, Echo, Mail, and custom Enterprise Mirrors).
 *
 * Design invariants:
 * - Always pins the exact running server version (never `latest`) so Drop instances
 *   and their Chrome extensions stay schema-compatible.
 * - Uses a fixed local install folder (`~/.pocketcontext/extensions/<appId>`) so
 *   in-place updates preserve Chrome's Extension ID, Server URL, and Ingest Token.
 * - Never embeds an Ingest Token inside the copyable AI agent prompt.
 * - Supports both public GitHub Release downloads (with `.sha256` verification)
 *   and authenticated embedded-binary fallback (`/api/<app>/extension.zip`) for
 *   private Enterprise Mirrors and local dev builds.
 */

export interface ExtensionSetupInfo {
  app_version?: string;
  download_path?: string;
  embedded_available?: boolean;
  embedded_sha256?: string;
  embedded_size_bytes?: number;
  github_repo?: string;
  github_release_tag?: string;
  github_zip_url?: string;
  github_sha256_url?: string;
  install_dir?: string;
  last_seen_version?: string;
  last_seen_at?: string;
  last_seen_label?: string;
  update_available?: boolean;
}

export interface ExtensionSetupOptions {
  appId: string;
  displayName: string;
  sourceName: string;
  tokenPrefix: string;
  serverOrigin: string;
}

export interface ExtensionSetupPlan {
  versionLabel: string;
  cleanVersion: string;
  isReleaseVersion: boolean;
  installDir: string;
  zipFilename: string;
  githubZipUrl: string;
  githubSha256Url: string;
  embeddedDownloadPath: string;
  embeddedAvailable: boolean;
  embeddedSizeBytes: number;
  directDownloadUrl: string;
  expectedSha256: string;
  hasUpdate: boolean;
  lastSeenVersion: string;
  lastSeenAt: string;
  lastSeenLabel: string;
  usesEmbeddedFallback: boolean;
  agentPrompt: string;
  terminalCommand: string;
}

const STRICT_SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

/** Returns true only for clean tagged semver releases like `0.8.0` or `v0.8.0`. */
export function isTaggedReleaseVersion(raw: string | undefined | null): boolean {
  return STRICT_SEMVER_RE.test(String(raw ?? "").trim());
}

/** Strips a leading `v` and trims whitespace. */
export function normalizeSemver(raw: string | undefined | null): string {
  const s = String(raw ?? "").trim();
  const m = s.match(STRICT_SEMVER_RE);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : s.replace(/^v(?=\d)/, "");
}

/**
 * Compares two strict `X.Y.Z` semver strings.
 * Returns -1 if a < b, 0 if equal, 1 if a > b, or null if either is not strict semver.
 */
export function compareSemver(a: string | undefined | null, b: string | undefined | null): number | null {
  const ma = String(a ?? "").trim().match(STRICT_SEMVER_RE);
  const mb = String(b ?? "").trim().match(STRICT_SEMVER_RE);
  if (!ma || !mb) return null;
  for (let i = 1; i <= 3; i++) {
    const na = Number(ma[i]);
    const nb = Number(mb[i]);
    if (na < nb) return -1;
    if (na > nb) return 1;
  }
  return 0;
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildExtensionSetupPlan(
  info: ExtensionSetupInfo | null | undefined,
  opts: ExtensionSetupOptions,
): ExtensionSetupPlan {
  const appId = opts.appId.trim();
  const displayName = opts.displayName.trim();
  const sourceName = opts.sourceName.trim();
  const tokenPrefix = opts.tokenPrefix.trim();
  const serverOrigin = opts.serverOrigin.trim().replace(/\/+$/, "");

  const rawVersion = String(info?.app_version ?? "").trim() || "dev";
  const isReleaseVersion = isTaggedReleaseVersion(rawVersion);
  const cleanVersion = normalizeSemver(rawVersion);
  const versionLabel = isReleaseVersion ? `v${cleanVersion}` : rawVersion;

  const installDir = String(info?.install_dir ?? "").trim() || `~/.pocketcontext/extensions/${appId}`;
  const zipFilename = isReleaseVersion
    ? `${appId}-extension-v${cleanVersion}.zip`
    : `${appId}-extension-dev.zip`;

  const githubZipUrl = String(info?.github_zip_url ?? "").trim();
  const githubSha256Url = String(info?.github_sha256_url ?? "").trim();
  const embeddedAvailable = Boolean(info?.embedded_available);
  const embeddedDownloadPath = embeddedAvailable ? String(info?.download_path ?? "").trim() : "";
  const embeddedSizeBytes = Number(info?.embedded_size_bytes ?? 0) || 0;
  const expectedSha256 = String(info?.embedded_sha256 ?? "").trim().toLowerCase();

  const lastSeenVersion = String(info?.last_seen_version ?? "").trim();
  const lastSeenAt = String(info?.last_seen_at ?? "").trim();
  const lastSeenLabel = String(info?.last_seen_label ?? "").trim();

  const computedDrift =
    isReleaseVersion && lastSeenVersion
      ? (compareSemver(lastSeenVersion, cleanVersion) ?? 0) < 0
      : false;
  const hasUpdate = typeof info?.update_available === "boolean" ? info.update_available : computedDrift;

  const usesEmbeddedFallback = !githubZipUrl;
  const directDownloadUrl = githubZipUrl || embeddedDownloadPath;

  const installDirRelFromHome = installDir.startsWith("~/") ? installDir.slice(2) : installDir;
  const bashInstallDir = installDir.startsWith("~/") ? `"$HOME/${installDirRelFromHome}"` : shellSingleQuote(installDir);

  const actionVerb = hasUpdate
    ? `Update the ${displayName} Chrome extension from v${normalizeSemver(lastSeenVersion)} to ${versionLabel}`
    : `Install the ${displayName} Chrome extension (${versionLabel})`;

  let agentPrompt: string;
  let terminalCommand: string;

  if (githubZipUrl) {
    const verifyStep = expectedSha256
      ? `Verify its SHA-256 matches \`${expectedSha256}\` (also published at ${githubSha256Url || `${githubZipUrl}.sha256`}). Refuse to extract if the checksum does not match.`
      : githubSha256Url
        ? `Download ${githubSha256Url} and verify the ZIP's SHA-256 checksum matches before extracting.`
        : `Verify the downloaded file is a valid ZIP archive before extracting.`;

    agentPrompt = [
      `${actionVerb} on my computer so it matches my running ${displayName} server (${serverOrigin}).`,
      ``,
      `Details:`,
      `- App version: ${versionLabel} (pin this exact release — do NOT download \`latest\`)`,
      `- Extension ZIP URL: ${githubZipUrl}`,
      ...(expectedSha256 ? [`- Expected SHA-256: ${expectedSha256}`] : []),
      ...(githubSha256Url ? [`- Checksum file URL: ${githubSha256Url}`] : []),
      `- Fixed install folder: ${installDir}`,
      `- Server URL: ${serverOrigin}`,
      ``,
      `Security rule: Do NOT ask for, read, or store my \`${tokenPrefix}*\` Ingest Token — I will paste it directly into Chrome myself.`,
      ``,
      `Steps to execute:`,
      `1. Download \`${zipFilename}\` from the exact URL above into a temporary directory.`,
      `2. ${verifyStep}`,
      `3. Create \`${installDir}\` (expand \`~\` to my home directory on macOS/Linux/Windows). Remove any old files inside that folder and extract the ZIP cleanly into it so the directory path never changes across upgrades (preserving my Chrome Extension ID and saved settings).`,
      `4. Confirm \`manifest.json\` exists inside \`${installDir}\`, clean up the temporary download, and print the resolved absolute path of \`${installDir}\` (copy it to my clipboard or reveal it in Finder/Explorer if available).`,
      `5. Then show me the exact final clicks in Chrome:`,
      hasUpdate
        ? `   - Since this is an update in the same folder: open \`chrome://extensions\` and click the **Reload (↻)** button on **${displayName}**. Your Server URL and Ingest Token stay saved.`
        : `   - First-time install: open \`chrome://extensions\`, turn on **Developer mode**, click **Load unpacked**, and select the resolved \`${installDir}\` folder.`,
      hasUpdate
        ? `   - If it wasn't installed yet: enable **Developer mode** → **Load unpacked** → select \`${installDir}\`, then open the extension popup, paste Server URL \`${serverOrigin}\` and your \`${tokenPrefix}*\` Ingest Token, and click **Test connection**.`
        : `   - Click the **${displayName}** icon in Chrome, paste Server URL \`${serverOrigin}\` and a new \`${tokenPrefix}*\` Ingest Token created in the app, click **Test connection**, and browse ${sourceName} normally.`,
    ].join("\n");

    const verifyCmd = expectedSha256
      ? `printf '%s  %s\\n' ${shellSingleQuote(expectedSha256)} "$TMP/ext.zip" | (sha256sum -c - 2>/dev/null || shasum -a 256 -c -)`
      : githubSha256Url
        ? `curl -fsSL ${shellSingleQuote(githubSha256Url)} -o "$TMP/ext.sha256" && EXPECTED=$(awk '{print $1}' "$TMP/ext.sha256") && printf '%s  %s\\n' "$EXPECTED" "$TMP/ext.zip" | (sha256sum -c - 2>/dev/null || shasum -a 256 -c -)`
        : `true`;

    terminalCommand = [
      `DIR=${bashInstallDir}`,
      `TMP=$(mktemp -d)`,
      `trap 'rm -rf "$TMP"' EXIT`,
      `curl -fsSL ${shellSingleQuote(githubZipUrl)} -o "$TMP/ext.zip"`,
      verifyCmd,
      `mkdir -p "$DIR" && rm -rf "$DIR"/*`,
      `unzip -oq "$TMP/ext.zip" -d "$DIR"`,
      `echo "Ready for Chrome Load unpacked: $DIR"`,
    ].join(" && ");
  } else if (embeddedDownloadPath) {
    const verifyStep = expectedSha256
      ? `Verify its SHA-256 matches \`${expectedSha256}\` before extracting.`
      : `Verify it is a valid ZIP archive before extracting.`;

    agentPrompt = [
      `${actionVerb} on my computer from the ZIP bundle served by my private ${displayName} instance (${serverOrigin}).`,
      ``,
      `Details:`,
      `- App version: ${versionLabel}`,
      `- Downloaded ZIP filename: ${zipFilename} (downloaded via the "Download .zip" button in ${displayName})`,
      ...(expectedSha256 ? [`- Expected SHA-256: ${expectedSha256}`] : []),
      `- Fixed install folder: ${installDir}`,
      `- Server URL: ${serverOrigin}`,
      ``,
      `Security rule: Do NOT ask for, read, or store my \`${tokenPrefix}*\` Ingest Token or browser session cookies.`,
      ``,
      `Steps to execute:`,
      `1. Look for \`${zipFilename}\` (or the newest \`${appId}-extension-*.zip\`) in my \`~/Downloads\` folder. If it is not there yet, pause and ask me to click **Download .zip** in ${displayName} first.`,
      `2. ${verifyStep}`,
      `3. Create \`${installDir}\` (expand \`~\` to my home directory). Clear any old unpacked files inside that folder and extract the ZIP cleanly into it so the folder path stays fixed across upgrades.`,
      `4. Confirm \`manifest.json\` exists inside \`${installDir}\` and print its resolved absolute path.`,
      `5. Then show me the final clicks in Chrome: open \`chrome://extensions\` → enable **Developer mode** → click **Load unpacked** (or **Reload ↻** if updating) → select \`${installDir}\` → open the extension popup, paste Server URL \`${serverOrigin}\` and your \`${tokenPrefix}*\` Ingest Token, and click **Test connection**.`,
    ].join("\n");

    const verifyCmd = expectedSha256
      ? `printf '%s  %s\\n' ${shellSingleQuote(expectedSha256)} "$ZIP" | (sha256sum -c - 2>/dev/null || shasum -a 256 -c -)`
      : `true`;

    terminalCommand = [
      `# Click "Download .zip" above first, then run:`,
      `DIR=${bashInstallDir} && ZIP=$(ls -t "$HOME/Downloads/${appId}-extension-"*.zip 2>/dev/null | head -n 1) && [ -n "$ZIP" ] && ${verifyCmd} && mkdir -p "$DIR" && rm -rf "$DIR"/* && unzip -oq "$ZIP" -d "$DIR" && echo "Ready for Chrome Load unpacked: $DIR"`,
    ].join("\n");
  } else {
    agentPrompt = [
      `Build and prepare the ${displayName} Chrome extension from a local checkout so I can load it into Chrome for ${serverOrigin}.`,
      ``,
      `1. Run \`make ext\` (or \`cd extension && pnpm install && pnpm build\`) in the \`${appId}\` repository.`,
      `2. Copy \`extension/dist\` into \`${installDir}\` and print its absolute path.`,
      `3. Guide me to open \`chrome://extensions\`, enable **Developer mode**, click **Load unpacked**, select \`${installDir}\`, and configure Server URL \`${serverOrigin}\` with a \`${tokenPrefix}*\` Ingest Token.`,
    ].join("\n");

    terminalCommand = "";
  }

  return {
    versionLabel,
    cleanVersion,
    isReleaseVersion,
    installDir,
    zipFilename,
    githubZipUrl,
    githubSha256Url,
    embeddedDownloadPath,
    embeddedAvailable,
    embeddedSizeBytes,
    directDownloadUrl,
    expectedSha256,
    hasUpdate,
    lastSeenVersion,
    lastSeenAt,
    lastSeenLabel,
    usesEmbeddedFallback,
    agentPrompt,
    terminalCommand,
  };
}
