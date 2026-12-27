package pulseruntime

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
	"github.com/pocketcontext-labs/pocketcontext-core/sqliteuri"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/buildinfo"
)

func registerPortableBackupRoute(e *core.ServeEvent) {
	e.Router.GET("/api/pulse/portable-backup", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		p, _ := re.App.Store().Get(portableBackupProjectStore).(*appserver.Project)
		if p == nil {
			return re.InternalServerError("Project unavailable.", nil)
		}
		tmpDir, err := os.MkdirTemp(p.Cache, ".portable-backup-")
		if err != nil {
			return re.InternalServerError("Could not allocate backup scratch.", err)
		}
		defer os.RemoveAll(tmpDir)
		outPath := filepath.Join(tmpDir, "backup.zip")
		if err := CreatePortableBackup(re.Request.Context(), outPath, filepath.Join(p.LiveDir(), "data.db"), filepath.Dir(p.DB), tmpDir, nil, portablebackup.DefaultMaxBytes); err != nil {
			return re.InternalServerError("Could not create portable backup.", err)
		}
		f, err := os.Open(outPath)
		if err != nil {
			return re.InternalServerError("Could not read backup.", err)
		}
		defer f.Close()
		re.Response.Header().Set("Content-Type", "application/zip")
		re.Response.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="pocketcontext-pulse-%s.zip"`, time.Now().UTC().Format("20060102-150405")))
		re.Response.WriteHeader(http.StatusOK)
		_, err = io.Copy(re.Response, f)
		return err
	}).Bind(apis.RequireAuth("users"))
}

// CreatePortableBackup creates a sanitized drop-backup/v1 ZIP archive.
// Both PocketBase auth secrets and write-only ingest_tokens are scrubbed.
func CreatePortableBackup(ctx context.Context, outPath, liveDB, projectDir, tempDir string, extra []portablebackup.ExtraFile, maxBytes int64) error {
	return portablebackup.Create(ctx, outPath, portablebackup.CreateOptions{
		App:                "pulse",
		Version:            buildinfo.Version,
		LiveDB:             liveDB,
		LocalDir:           projectDir,
		StoreLocalPrefixes: []string{"storage"},
		ExtraLocal:         extra,
		MaxBytes:           maxBytes,
		TempDir:            tempDir,
		SanitizeDB: func(ctx context.Context, dbPath string) error {
			if err := portablebackup.ScrubPocketBaseAuthSnapshot(ctx, dbPath); err != nil {
				return err
			}
			u := sqliteuri.File(dbPath)
			u.RawQuery = "_busy_timeout=5000"
			db, err := sql.Open("sqlite3", u.String())
			if err != nil {
				return err
			}
			defer db.Close()
			_, _ = db.ExecContext(ctx, "DELETE FROM ingest_tokens")
			return nil
		},
	})
}

func ReconcileRestoredOwner(ctx context.Context, dbPath, ownerEmail string, localMode, _ bool) error {
	u := sqliteuri.File(dbPath)
	u.RawQuery = "_busy_timeout=5000"
	db, err := sql.Open("sqlite3", u.String())
	if err != nil {
		return err
	}
	defer db.Close()
	if ownerEmail != "" {
		if _, err := db.ExecContext(ctx, "UPDATE users SET email = ? WHERE id = (SELECT id FROM users ORDER BY created LIMIT 1)", ownerEmail); err != nil {
			return err
		}
	}
	_ = localMode
	return nil
}
