package pulseruntime

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
	"github.com/pocketcontext-labs/pocketcontext-core/sqliteuri"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/buildinfo"
)

const portableRestoreMaxBytes int64 = 256 << 20

var (
	portableScrubTables = []string{"ingest_tokens", "sync_requests"}

	// Preserve auth/tokens/transient sync/app-config tables and FTS5 virtual/shadow
	// tables (rebuilt atomically in AfterRestore) during in-place restore.
	portablePreserveTables = []string{
		"ingest_tokens",
		"sync_requests",
		"pulse_settings",
		"profiles_fts",
		"profiles_fts_data",
		"profiles_fts_idx",
		"profiles_fts_content",
		"profiles_fts_docsize",
		"profiles_fts_config",
	}
)

func resolveLiveDBPath(p *appserver.Project) string {
	if p == nil {
		return ""
	}
	liveDB := filepath.Join(p.LiveDir(), "data.db")
	if _, err := os.Stat(liveDB); err == nil {
		return liveDB
	}
	return p.DB
}

func registerPortableBackupRoute(e *core.ServeEvent) {
	e.Router.GET("/api/pulse/portable-backup", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		p, _ := re.App.Store().Get(portableBackupProjectStore).(*appserver.Project)
		if p == nil {
			return re.InternalServerError("Project unavailable.", nil)
		}
		if err := os.MkdirAll(p.Cache, 0700); err != nil {
			return re.InternalServerError("Could not prepare backup scratch.", err)
		}
		tmpDir, err := os.MkdirTemp(p.Cache, ".portable-backup-")
		if err != nil {
			return re.InternalServerError("Could not allocate backup scratch.", err)
		}
		defer os.RemoveAll(tmpDir)
		outPath := filepath.Join(tmpDir, "backup.zip")
		liveDB := resolveLiveDBPath(p)
		if err := CreatePortableBackup(re.Request.Context(), outPath, liveDB, filepath.Dir(p.DB), tmpDir, nil, portablebackup.DefaultMaxBytes); err != nil {
			log.Printf("pulse portable backup failed: %v", err)
			return re.InternalServerError("Could not create portable backup.", nil)
		}
		f, err := os.Open(outPath)
		if err != nil {
			return re.InternalServerError("Could not read backup.", nil)
		}
		defer f.Close()
		re.Response.Header().Set("Content-Type", "application/zip")
		re.Response.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="pocketcontext-pulse-%s.zip"`, time.Now().UTC().Format("20060102-150405")))
		re.Response.WriteHeader(http.StatusOK)
		_, err = io.Copy(re.Response, f)
		return err
	}).Bind(apis.RequireAuth("users"))

	e.Router.POST("/api/pulse/portable-restore", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		p, _ := re.App.Store().Get(portableBackupProjectStore).(*appserver.Project)
		if p == nil {
			return re.InternalServerError("Project unavailable.", nil)
		}
		if err := os.MkdirAll(p.Cache, 0700); err != nil {
			return re.InternalServerError("Could not prepare restore scratch.", err)
		}
		tmpDir, err := os.MkdirTemp(p.Cache, ".portable-restore-")
		if err != nil {
			return re.InternalServerError("Could not allocate restore scratch.", err)
		}
		defer os.RemoveAll(tmpDir)

		tmpZip := filepath.Join(tmpDir, "upload.zip")
		if err := streamUploadedBackupZip(re.Request, tmpZip, portableRestoreMaxBytes); err != nil {
			if errors.Is(err, portablebackup.ErrArchiveTooLarge) {
				return re.Error(http.StatusRequestEntityTooLarge, "Backup archive exceeds the 256 MiB limit.", nil)
			}
			if errors.Is(err, portablebackup.ErrInvalidArchive) {
				return re.BadRequestError(err.Error(), nil)
			}
			log.Printf("pulse portable restore upload failed: %v", err)
			return re.InternalServerError("Could not receive backup archive.", nil)
		}

		liveDB := resolveLiveDBPath(p)
		res, err := mirror.RestorePortableBackupInPlace(re.Request.Context(), mirror.RestoreInPlaceOptions{
			ExpectedApp:      "pulse",
			ArchivePath:      tmpZip,
			TargetDBPath:     liveDB,
			TargetStorageDir: p.StorageDir(),
			TempDir:          tmpDir,
			MaxBytes:         portableRestoreMaxBytes,
			PreserveTables:   portablePreserveTables,
		})
		if err != nil {
			if errors.Is(err, portablebackup.ErrArchiveTooLarge) {
				return re.Error(http.StatusRequestEntityTooLarge, "Backup archive exceeds the 256 MiB limit.", nil)
			}
			if errors.Is(err, portablebackup.ErrInvalidArchive) {
				return re.BadRequestError(err.Error(), nil)
			}
			log.Printf("pulse portable restore failed: %v", err)
			return re.InternalServerError("Could not restore portable backup.", nil)
		}
		if err := ensureProfilesFTSOnPath(re.Request.Context(), liveDB, true); err != nil {
			log.Printf("pulse portable restore rebuild profiles_fts failed: %v", err)
			return re.InternalServerError("Could not rebuild search index after restore.", nil)
		}

		return re.JSON(http.StatusOK, map[string]any{
			"ok":         true,
			"app":        res.App,
			"version":    res.Version,
			"format":     res.Format,
			"created_at": res.CreatedAt,
			"total_rows": res.TotalRows,
			"tables":     res.Tables,
		})
	}).Bind(apis.RequireAuth("users"), apis.BodyLimit(portableRestoreMaxBytes+(1<<20)))
}

// streamUploadedBackupZip streams an uploaded backup archive directly to disk
// without buffering the entire file in RAM. Accepts either multipart/form-data
// (field "file") or a raw application/zip body.
func streamUploadedBackupZip(r *http.Request, dstPath string, maxBytes int64) error {
	if r == nil || r.Body == nil {
		return fmt.Errorf("%w: empty request body", portablebackup.ErrInvalidArchive)
	}
	var src io.Reader
	mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if strings.HasPrefix(strings.ToLower(mediaType), "multipart/") {
		mr, err := r.MultipartReader()
		if err != nil {
			return fmt.Errorf("%w: invalid multipart upload: %v", portablebackup.ErrInvalidArchive, err)
		}
		for {
			part, err := mr.NextPart()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				var maxErr *http.MaxBytesError
				if errors.As(err, &maxErr) {
					return portablebackup.ErrArchiveTooLarge
				}
				return fmt.Errorf("%w: read multipart upload: %v", portablebackup.ErrInvalidArchive, err)
			}
			if part.FormName() == "file" {
				src = part
				defer part.Close()
				break
			}
			_ = part.Close()
		}
		if src == nil {
			return fmt.Errorf("%w: missing multipart field \"file\"", portablebackup.ErrInvalidArchive)
		}
	} else {
		src = r.Body
	}

	out, err := os.OpenFile(dstPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	n, copyErr := io.Copy(out, io.LimitReader(src, maxBytes+1))
	closeErr := out.Close()
	if copyErr != nil {
		var maxErr *http.MaxBytesError
		if errors.As(copyErr, &maxErr) {
			return portablebackup.ErrArchiveTooLarge
		}
		return copyErr
	}
	if closeErr != nil {
		return closeErr
	}
	if n == 0 {
		return fmt.Errorf("%w: empty backup archive", portablebackup.ErrInvalidArchive)
	}
	if n > maxBytes {
		return portablebackup.ErrArchiveTooLarge
	}
	return nil
}

// CreatePortableBackup creates a sanitized drop-backup/v1 ZIP archive.
// Both PocketBase auth secrets, write-only ingest_tokens, and derived FTS5
// virtual tables/triggers are scrubbed from the exported snapshot copy.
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
			if err := mirror.ScrubTables(ctx, dbPath, portableScrubTables...); err != nil {
				return err
			}
			return dropDerivedFTSForExport(ctx, dbPath)
		},
	})
}

func dropDerivedFTSForExport(ctx context.Context, dbPath string) error {
	u := sqliteuri.File(dbPath)
	u.RawQuery = "_busy_timeout=5000"
	db, err := sql.Open("sqlite3", u.String())
	if err != nil {
		return err
	}
	defer db.Close()
	for _, stmt := range []string{
		`DROP TRIGGER IF EXISTS trg_profiles_fts_ai`,
		`DROP TRIGGER IF EXISTS trg_profiles_fts_ad`,
		`DROP TRIGGER IF EXISTS trg_profiles_fts_au`,
		`DROP TABLE IF EXISTS profiles_fts`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("drop derived fts for export: %w", err)
		}
	}
	return nil
}

var profilesFTSDDLs = []string{
	`CREATE VIRTUAL TABLE IF NOT EXISTS profiles_fts USING fts5(
		profile_id UNINDEXED,
		full_name,
		headline,
		current_company,
		current_title,
		location,
		public_id,
		industry,
		notes,
		tokenize = 'unicode61 remove_diacritics 2',
		prefix = '2 3'
	)`,
	`DROP TRIGGER IF EXISTS trg_profiles_fts_ai`,
	`DROP TRIGGER IF EXISTS trg_profiles_fts_ad`,
	`DROP TRIGGER IF EXISTS trg_profiles_fts_au`,
	`CREATE TRIGGER trg_profiles_fts_ai AFTER INSERT ON profiles BEGIN
		INSERT INTO profiles_fts(rowid, profile_id, full_name, headline, current_company, current_title, location, public_id, industry, notes)
		VALUES (
			NEW.rowid,
			NEW.id,
			COALESCE(NEW.full_name, ''),
			COALESCE(NEW.headline, ''),
			COALESCE(NEW.current_company, ''),
			COALESCE(NEW.current_title, ''),
			COALESCE(NEW.location, ''),
			COALESCE(NEW.public_id, ''),
			COALESCE(NEW.industry, ''),
			COALESCE(NEW.notes, '')
		);
	END`,
	`CREATE TRIGGER trg_profiles_fts_ad AFTER DELETE ON profiles BEGIN
		DELETE FROM profiles_fts WHERE rowid = OLD.rowid;
	END`,
	`CREATE TRIGGER trg_profiles_fts_au AFTER UPDATE OF full_name, headline, current_company, current_title, location, public_id, industry, notes ON profiles BEGIN
		DELETE FROM profiles_fts WHERE rowid = OLD.rowid;
		INSERT INTO profiles_fts(rowid, profile_id, full_name, headline, current_company, current_title, location, public_id, industry, notes)
		VALUES (
			NEW.rowid,
			NEW.id,
			COALESCE(NEW.full_name, ''),
			COALESCE(NEW.headline, ''),
			COALESCE(NEW.current_company, ''),
			COALESCE(NEW.current_title, ''),
			COALESCE(NEW.location, ''),
			COALESCE(NEW.public_id, ''),
			COALESCE(NEW.industry, ''),
			COALESCE(NEW.notes, '')
		);
	END`,
}

const rebuildProfilesFTSInsertSQL = `INSERT INTO profiles_fts(rowid, profile_id, full_name, headline, current_company, current_title, location, public_id, industry, notes)
SELECT
	rowid,
	id,
	COALESCE(full_name, ''),
	COALESCE(headline, ''),
	COALESCE(current_company, ''),
	COALESCE(current_title, ''),
	COALESCE(location, ''),
	COALESCE(public_id, ''),
	COALESCE(industry, ''),
	COALESCE(notes, '')
FROM profiles`

func ensureProfilesFTSOnPath(ctx context.Context, dbPath string, forceRebuild bool) error {
	u := sqliteuri.File(dbPath)
	u.RawQuery = "_busy_timeout=5000"
	db, err := sql.Open("sqlite3", u.String())
	if err != nil {
		return err
	}
	defer db.Close()
	return ensureProfilesFTSOnDB(ctx, db, forceRebuild)
}

func ensureProfilesFTSOnDB(ctx context.Context, db *sql.DB, forceRebuild bool) error {
	var hasProfiles int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='profiles'").Scan(&hasProfiles); err != nil || hasProfiles == 0 {
		return err
	}
	if !forceRebuild {
		var hasFTS int
		if err := db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='profiles_fts'").Scan(&hasFTS); err != nil {
			return err
		}
		if hasFTS > 0 {
			return nil
		}
	}
	for _, ddl := range profilesFTSDDLs {
		if _, err := db.ExecContext(ctx, ddl); err != nil {
			return fmt.Errorf("ensure profiles_fts ddl: %w", err)
		}
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM profiles_fts`); err != nil {
		return fmt.Errorf("clear profiles_fts: %w", err)
	}
	if _, err := db.ExecContext(ctx, rebuildProfilesFTSInsertSQL); err != nil {
		return fmt.Errorf("rebuild profiles_fts: %w", err)
	}
	return nil
}

func ensureProfilesFTS(app core.App) error {
	var hasProfiles int
	if err := app.DB().NewQuery("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='profiles'").Row(&hasProfiles); err != nil || hasProfiles == 0 {
		return nil
	}
	var hasFTS int
	if err := app.DB().NewQuery("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='profiles_fts'").Row(&hasFTS); err != nil {
		return err
	}
	if hasFTS > 0 {
		return nil
	}
	for _, ddl := range profilesFTSDDLs {
		if _, err := app.DB().NewQuery(ddl).Execute(); err != nil {
			return fmt.Errorf("ensure profiles_fts ddl: %w", err)
		}
	}
	if _, err := app.DB().NewQuery(`DELETE FROM profiles_fts`).Execute(); err != nil {
		return fmt.Errorf("clear profiles_fts: %w", err)
	}
	if _, err := app.DB().NewQuery(rebuildProfilesFTSInsertSQL).Execute(); err != nil {
		return fmt.Errorf("rebuild profiles_fts: %w", err)
	}
	return nil
}

func ReconcileRestoredOwner(ctx context.Context, dbPath, ownerEmail string, localMode, _ bool) error {
	if err := mirror.ScrubTables(ctx, dbPath, portableScrubTables...); err != nil {
		return err
	}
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
	if err := ensureProfilesFTSOnDB(ctx, db, false); err != nil {
		return err
	}
	_ = localMode
	return nil
}
