import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Loader2, Upload, X } from "lucide-react";
import { api, errorMessage, type PortableRestoreResult } from "./api";

interface BackupRestoreModalProps {
  open: boolean;
  onClose: () => void;
  onRestored?: (result: PortableRestoreResult) => void;
}

export default function BackupRestoreModal({
  open,
  onClose,
  onRestored,
}: BackupRestoreModalProps) {
  const [downloading, setDownloading] = useState(false);
  const [downloadErr, setDownloadErr] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreErr, setRestoreErr] = useState("");
  const [restoreResult, setRestoreResult] = useState<PortableRestoreResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const busy = downloading || restoring;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onClose]);

  if (!open) return null;

  const handleDownload = async () => {
    setDownloadErr("");
    setDownloading(true);
    try {
      await api.downloadPortableBackup();
    } catch (e) {
      setDownloadErr(errorMessage(e));
    } finally {
      setDownloading(false);
    }
  };

  const handleRestore = async () => {
    if (!selectedFile || restoring) return;
    setRestoreErr("");
    setRestoreResult(null);
    setRestoring(true);
    try {
      const res = await api.restorePortableBackup(selectedFile);
      setRestoreResult(res);
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      onRestored?.(res);
    } catch (e) {
      setRestoreErr(errorMessage(e));
    } finally {
      setRestoring(false);
    }
  };

  const restoredTableCount = restoreResult
    ? Object.values(restoreResult.tables || {}).filter((n) => n > 0).length
    : 0;

  return (
    <div
      className="pc-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pulse-backup-restore-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div className="pc-dialog-content space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="pulse-backup-restore-title" className="text-base font-semibold m-0">
              Backup &amp; Restore
            </h2>
            <p className="text-xs text-[var(--pc-text-muted)] mt-1 mb-0">
              Export or restore portable <code>drop-backup/v1</code> ZIP archives between
              PocketContext Drop and standalone local installs.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Close Backup & Restore"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Download Portable Backup */}
        <section className="pc-card p-4 space-y-3">
          <div>
            <h3 className="text-sm font-semibold m-0">Download Portable Backup</h3>
            <p className="text-xs text-[var(--pc-text-muted)] mt-1 mb-0">
              Creates a sanitized <code>drop-backup/v1</code> ZIP archive containing your full
              Pulse workspace (profiles, connections, posts, comments, messages, and media).
              Sign-in credentials and Chrome ingest tokens are automatically scrubbed so archives
              move safely between PocketContext Drop and local installs.
            </p>
          </div>
          {downloadErr && (
            <div
              role="alert"
              className="rounded-lg px-3 py-2 text-xs border"
              style={{
                background: "var(--pc-danger-soft)",
                color: "var(--pc-danger)",
                borderColor: "color-mix(in srgb, var(--pc-danger) 28%, transparent)",
              }}
            >
              {downloadErr}
            </div>
          )}
          <div>
            <button
              type="button"
              onClick={() => void handleDownload()}
              disabled={busy}
              className="pc-btn pc-btn--primary pc-btn--sm"
            >
              {downloading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              <span>{downloading ? "Preparing Backup…" : "Download Backup (.zip)"}</span>
            </button>
          </div>
        </section>

        {/* Restore from Backup */}
        <section className="pc-card p-4 space-y-3">
          <div>
            <h3 className="text-sm font-semibold m-0">Restore from Backup</h3>
            <p className="text-xs text-[var(--pc-text-muted)] mt-1 mb-0">
              Upload any Pulse <code>drop-backup/v1</code> ZIP file exported from Drop or a local
              instance.
            </p>
          </div>

          <div
            className="rounded-lg px-3 py-2.5 text-xs flex items-start gap-2.5 border"
            style={{
              background: "var(--pc-warn-soft)",
              color: "var(--pc-warn)",
              borderColor: "color-mix(in srgb, var(--pc-warn) 30%, transparent)",
            }}
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              Restoring replaces all current workspace data in this Pulse instance with the
              selected archive, while preserving your active sign-in session and Chrome extension
              ingest tokens.
            </span>
          </div>

          <div className="space-y-2">
            <label htmlFor="pulse-restore-file" className="block text-xs font-medium">
              Backup archive (.zip)
            </label>
            <input
              ref={fileInputRef}
              id="pulse-restore-file"
              type="file"
              accept=".zip,application/zip"
              disabled={busy}
              onChange={(e) => {
                setRestoreErr("");
                setRestoreResult(null);
                setSelectedFile(e.target.files?.[0] ?? null);
              }}
              className="pc-input text-xs"
            />
          </div>

          {restoreErr && (
            <div
              role="alert"
              className="rounded-lg px-3 py-2 text-xs border"
              style={{
                background: "var(--pc-danger-soft)",
                color: "var(--pc-danger)",
                borderColor: "color-mix(in srgb, var(--pc-danger) 28%, transparent)",
              }}
            >
              {restoreErr}
            </div>
          )}

          {restoreResult && (
            <div
              role="status"
              className="rounded-lg px-3 py-2.5 text-xs flex items-start gap-2 border"
              style={{
                background: "var(--pc-accent-soft)",
                color: "var(--pc-accent)",
                borderColor: "color-mix(in srgb, var(--pc-accent) 28%, transparent)",
              }}
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold">
                  Backup restored — {restoreResult.total_rows.toLocaleString()} rows across{" "}
                  {restoredTableCount} {restoredTableCount === 1 ? "table" : "tables"}
                </div>
                <div className="opacity-85">
                  Format: <code>{restoreResult.format}</code>
                  {restoreResult.version ? ` · v${restoreResult.version}` : ""}
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="pc-btn pc-btn--secondary pc-btn--sm"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => void handleRestore()}
              disabled={busy || !selectedFile}
              className="pc-btn pc-btn--primary pc-btn--sm"
            >
              {restoring ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              <span>{restoring ? "Restoring…" : "Restore Backup"}</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
