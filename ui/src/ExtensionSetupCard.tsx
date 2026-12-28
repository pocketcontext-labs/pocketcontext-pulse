import { useState } from "react";
import { AlertTriangle, Check, Chrome, Copy, Download, Sparkles, Terminal } from "lucide-react";
import { api, errorMessage } from "./api";
import { buildExtensionSetupPlan, normalizeSemver, type ExtensionSetupInfo } from "./kit";

interface ExtensionSetupCardProps {
  info?: ExtensionSetupInfo | null;
  origin: string;
}

function formatSeenAt(raw: string): string {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function ExtensionSetupCard({ info, origin }: ExtensionSetupCardProps) {
  const [copiedKey, setCopiedKey] = useState<"prompt" | "terminal" | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadErr, setDownloadErr] = useState("");

  const plan = buildExtensionSetupPlan(info, {
    appId: "pocketcontext-pulse",
    displayName: "PocketContext Pulse",
    sourceName: "LinkedIn",
    tokenPrefix: "pulse_ing_",
    serverOrigin: origin,
  });

  const copyValue = async (key: "prompt" | "terminal", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      // ignore clipboard denial
    }
  };

  const handleServerDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    setDownloadErr("");
    try {
      await api.downloadExtensionZip(plan.zipFilename);
    } catch (e) {
      setDownloadErr(errorMessage(e));
    } finally {
      setDownloading(false);
    }
  };

  const seenVersionClean = plan.lastSeenVersion ? normalizeSemver(plan.lastSeenVersion) : "";

  return (
    <div className="pc-card p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-[var(--pc-text)] flex items-center gap-2 m-0">
              <Chrome className="h-4 w-4 text-[var(--pc-accent)]" />
              Chrome Extension Setup
            </h2>
            <span className="pc-chip pc-chip--accent">{plan.versionLabel}</span>
            {plan.hasUpdate && <span className="pc-chip pc-chip--warn">Update available</span>}
          </div>
          <p className="text-xs text-[var(--pc-text-muted)] m-0">
            Pins exact server version <code>{plan.versionLabel}</code>, verifies SHA-256, extracts to{" "}
            <code>{plan.installDir}</code>, and never touches your Ingest Token.
          </p>
        </div>
      </div>

      {plan.hasUpdate && (
        <div
          role="status"
          className="rounded-xl border border-[var(--pc-warn)]/35 bg-[var(--pc-warn-soft)] px-3.5 py-2.5 text-xs text-[var(--pc-warn)] flex items-start gap-2.5"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div className="font-semibold">
              Chrome extension v{seenVersionClean} → update to {plan.versionLabel}
            </div>
            <div className="opacity-90">
              Extract into the same folder (<code>{plan.installDir}</code>) and click{" "}
              <strong>Reload (↻)</strong> in <code>chrome://extensions</code> — your Extension ID, Server URL, and
              Ingest Token stay saved.
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => void copyValue("prompt", plan.agentPrompt)}
          className="pc-btn pc-btn--primary"
        >
          {copiedKey === "prompt" ? <Check className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
          {copiedKey === "prompt" ? "Copied!" : "Copy Agent Prompt"}
        </button>

        {plan.githubZipUrl ? (
          <a
            href={plan.githubZipUrl}
            target="_blank"
            rel="noopener noreferrer"
            download={plan.zipFilename}
            className="pc-btn pc-btn--secondary"
          >
            <Download className="h-4 w-4" />
            Download .zip ({plan.versionLabel})
          </a>
        ) : plan.embeddedAvailable ? (
          <button
            type="button"
            onClick={() => void handleServerDownload()}
            disabled={downloading}
            className="pc-btn pc-btn--secondary"
          >
            <Download className="h-4 w-4" />
            {downloading ? "Downloading…" : `Download .zip (${plan.versionLabel})`}
          </button>
        ) : null}

        {plan.githubZipUrl && plan.embeddedAvailable && (
          <button
            type="button"
            onClick={() => void handleServerDownload()}
            disabled={downloading}
            className="text-xs text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] underline underline-offset-2 bg-transparent border-0 p-1 cursor-pointer"
          >
            {downloading ? "downloading…" : "or download from this server"}
          </button>
        )}
      </div>

      {downloadErr && (
        <div className="rounded-lg border border-[var(--pc-danger)]/30 bg-[var(--pc-danger-soft)] px-3 py-2 text-xs text-[var(--pc-danger)]">
          {downloadErr}
        </div>
      )}

      {plan.terminalCommand && (
        <details className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/50 px-3.5 py-2.5 text-xs">
          <summary className="cursor-pointer select-none font-medium text-[var(--pc-text)] flex items-center gap-1.5">
            <Terminal className="h-3.5 w-3.5 text-[var(--pc-text-muted)]" />
            Terminal one-liner
          </summary>
          <div className="mt-2.5 space-y-2">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void copyValue("terminal", plan.terminalCommand)}
                className="pc-btn pc-btn--secondary pc-btn--sm"
              >
                {copiedKey === "terminal" ? (
                  <Check className="h-3.5 w-3.5 text-[var(--pc-accent)]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedKey === "terminal" ? "Copied!" : "Copy command"}
              </button>
            </div>
            <pre className="m-0 overflow-x-auto rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface)] p-2.5 text-[11px] leading-relaxed text-[var(--pc-text)]">
              <code>{plan.terminalCommand}</code>
            </pre>
          </div>
        </details>
      )}

      <div className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 p-3.5 text-xs text-[var(--pc-text-muted)] space-y-1.5">
        <div className="font-semibold text-[var(--pc-text)]">Load into Chrome</div>
        <ol className="list-decimal list-inside space-y-1 m-0 pl-0">
          <li>
            Open <code>chrome://extensions</code> and enable <strong>Developer mode</strong>.
          </li>
          <li>
            Click <strong>Load unpacked</strong> and select <code>{plan.installDir}</code> (or click{" "}
            <strong>Reload (↻)</strong> if updating in place).
          </li>
          <li>
            Click the Pulse icon in Chrome, paste Server URL{" "}
            <code className="text-[var(--pc-accent)]">{origin}</code> and a <code>pulse_ing_*</code> token, then click{" "}
            <strong>Test connection</strong>.
          </li>
        </ol>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--pc-text-muted)]">
        <span>
          Folder: <code>{plan.installDir}</code>
        </span>
        {plan.lastSeenVersion && (
          <span>
            Last-seen Chrome extension: <code>v{seenVersionClean}</code>
            {plan.lastSeenAt ? ` (${formatSeenAt(plan.lastSeenAt)})` : ""}
          </span>
        )}
        {plan.expectedSha256 && (
          <span title={plan.expectedSha256}>
            SHA-256: <code>{plan.expectedSha256.slice(0, 12)}…</code>
          </span>
        )}
      </div>
    </div>
  );
}
