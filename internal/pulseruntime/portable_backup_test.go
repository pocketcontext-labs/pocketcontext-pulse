package pulseruntime

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tests"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/router"

	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
	"github.com/pocketcontext-labs/pocketcontext-core/sqliteuri"
)

func newPortableBackupTestApp(t *testing.T) (*tests.TestApp, *appserver.Project, http.Handler, *core.Record) {
	t.Helper()
	app, err := tests.NewTestApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Cleanup)

	// Create an owner user record for auth tests.
	usersCol, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatalf("find users collection: %v", err)
	}
	owner := core.NewRecord(usersCol)
	owner.SetEmail("owner@example.test")
	owner.SetPassword("StrongTestPass!123")
	if err := app.Save(owner); err != nil {
		t.Fatalf("save owner user: %v", err)
	}

	rootDir := t.TempDir()
	cacheDir := filepath.Join(rootDir, "cache")
	if err := os.MkdirAll(cacheDir, 0700); err != nil {
		t.Fatal(err)
	}
	p := &appserver.Project{
		DB:    filepath.Join(app.DataDir(), "data.db"),
		Cache: cacheDir,
	}
	app.Store().Set(portableBackupProjectStore, p)

	r := router.NewRouter(func(w http.ResponseWriter, req *http.Request) (*core.RequestEvent, router.EventCleanupFunc) {
		ev := &core.RequestEvent{App: app}
		ev.Response = w
		ev.Request = req
		if req.Header.Get("X-Test-Auth") == "owner" {
			ev.Auth = owner
		}
		return ev, nil
	})
	se := &core.ServeEvent{App: app, Router: r}
	registerPortableBackupRoute(se)

	mux, err := r.BuildMux()
	if err != nil {
		t.Fatal(err)
	}
	return app, p, mux, owner
}

func TestPortableBackupAndInPlaceRestoreRoundTrip(t *testing.T) {
	srcApp, srcProj, srcMux, _ := newPortableBackupTestApp(t)

	// Seed rich domain data in source app.
	_, err := IngestBatch(srcApp, IngestBatchRequest{
		Source:  "extension",
		Surface: "feed",
		PageURL: "https://www.linkedin.com/feed/",
		Profiles: []ProfileInput{{
			ProfileURL: "https://www.linkedin.com/in/ada-lovelace/",
			PublicID:   "ada-lovelace",
			FullName:   "Ada Lovelace",
			Headline:   "Analytical Engine Architect",
			Location:   "London, UK",
		}},
		Posts: []PostInput{{
			PostURN:    "urn:li:activity:7280000000000000001",
			AuthorName: "Ada Lovelace",
			Text:       "Portable backups should work seamlessly between Drop and local.",
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("seed source IngestBatch: %v", err)
	}

	// Seed source ingest token (must be scrubbed from archive) and pulse_settings.
	if _, _, err := CreateIngestToken(srcApp, "source-chrome"); err != nil {
		t.Fatalf("create source ingest token: %v", err)
	}

	// 1. Verify GET /api/pulse/portable-backup rejects unauthenticated requests.
	unauthReq := httptest.NewRequest(http.MethodGet, "/api/pulse/portable-backup", nil)
	unauthRec := httptest.NewRecorder()
	srcMux.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated backup GET, got %d", unauthRec.Code)
	}

	// 2. Download portable backup via authenticated HTTP GET.
	getReq := httptest.NewRequest(http.MethodGet, "/api/pulse/portable-backup", nil)
	getReq.Header.Set("X-Test-Auth", "owner")
	getRec := httptest.NewRecorder()
	srcMux.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for backup GET, got %d: %s", getRec.Code, getRec.Body.String())
	}
	if ct := getRec.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("expected application/zip, got %q", ct)
	}
	zipBytes := getRec.Body.Bytes()
	backupPath := filepath.Join(t.TempDir(), "pulse-backup.zip")
	if err := os.WriteFile(backupPath, zipBytes, 0600); err != nil {
		t.Fatal(err)
	}

	// Verify exported archive passes ValidateSafeSQLiteSchema and scrubbed ingest_tokens.
	extDir := t.TempDir()
	ext, err := portablebackup.ExtractAndValidate(context.Background(), backupPath, extDir, portablebackup.ExtractOptions{
		ExpectedApp: "pulse",
		MaxBytes:    portableRestoreMaxBytes,
		ValidateDB: func(dbPath string) error {
			return portablebackup.ValidateSafeSQLiteSchema(context.Background(), dbPath, portablebackup.SafeSchemaOptions{})
		},
	})
	if err != nil {
		t.Fatalf("exported archive failed ExtractAndValidate + ValidateSafeSQLiteSchema: %v", err)
	}
	u := sqliteuri.File(ext.DBPath)
	u.RawQuery = "mode=ro"
	extDB, err := sql.Open("sqlite3", u.String())
	if err != nil {
		t.Fatal(err)
	}
	var exportedTokens int
	if err := extDB.QueryRow("SELECT count(*) FROM ingest_tokens").Scan(&exportedTokens); err != nil {
		t.Fatalf("count exported ingest_tokens: %v", err)
	}
	_ = extDB.Close()
	if exportedTokens != 0 {
		t.Fatalf("expected 0 ingest_tokens in exported backup, got %d", exportedTokens)
	}

	// 3. Create target app with its OWN owner, ingest token, settings, and stale profile.
	dstApp, dstProj, dstMux, dstOwner := newPortableBackupTestApp(t)
	_ = srcProj
	dstOwner.SetEmail("target-owner@example.test")
	if err := dstApp.Save(dstOwner); err != nil {
		t.Fatalf("update target owner email: %v", err)
	}
	dstTokenPlain, dstTokenRec, err := CreateIngestToken(dstApp, "target-chrome")
	if err != nil {
		t.Fatalf("create target ingest token: %v", err)
	}
	settingsCol, err := dstApp.FindCollectionByNameOrId("pulse_settings")
	if err != nil {
		t.Fatalf("find pulse_settings: %v", err)
	}
	settingRec := core.NewRecord(settingsCol)
	settingRec.Set("key", "custom_flag")
	settingRec.Set("value_json", `{"keep":true}`)
	if err := dstApp.Save(settingRec); err != nil {
		t.Fatalf("save target pulse_settings: %v", err)
	}
	_, err = IngestBatch(dstApp, IngestBatchRequest{
		Source: "extension",
		Profiles: []ProfileInput{{
			ProfileURL: "https://www.linkedin.com/in/stale-user/",
			PublicID:   "stale-user",
			FullName:   "Stale User",
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("seed stale target profile: %v", err)
	}

	// Capture target owner password hash and tokenKey before restore.
	var origPass, origTokenKey string
	if err := dstApp.DB().NewQuery("SELECT password, tokenKey FROM users WHERE id = {:id}").Bind(map[string]any{"id": dstOwner.Id}).Row(&origPass, &origTokenKey); err != nil {
		t.Fatalf("read target owner credentials: %v", err)
	}

	// 4. Verify POST /api/pulse/portable-restore rejects unauthenticated requests.
	unauthPost := httptest.NewRequest(http.MethodPost, "/api/pulse/portable-restore", bytes.NewReader(zipBytes))
	unauthPostRec := httptest.NewRecorder()
	dstMux.ServeHTTP(unauthPostRec, unauthPost)
	if unauthPostRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated restore POST, got %d", unauthPostRec.Code)
	}

	// 5. Restore via multipart/form-data ("file" field).
	var mpBody bytes.Buffer
	mw := multipart.NewWriter(&mpBody)
	part, err := mw.CreateFormFile("file", "pulse-backup.zip")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(part, bytes.NewReader(zipBytes)); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}

	postReq := httptest.NewRequest(http.MethodPost, "/api/pulse/portable-restore", &mpBody)
	postReq.Header.Set("Content-Type", mw.FormDataContentType())
	postReq.Header.Set("X-Test-Auth", "owner")
	postRec := httptest.NewRecorder()
	dstMux.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for multipart restore POST, got %d: %s", postRec.Code, postRec.Body.String())
	}
	var restoreResp struct {
		OK        bool             `json:"ok"`
		App       string           `json:"app"`
		Format    string           `json:"format"`
		TotalRows int64            `json:"total_rows"`
		Tables    map[string]int64 `json:"tables"`
	}
	if err := json.Unmarshal(postRec.Body.Bytes(), &restoreResp); err != nil {
		t.Fatalf("decode restore response: %v", err)
	}
	if !restoreResp.OK || restoreResp.App != "pulse" || restoreResp.Format != portablebackup.FormatV1 || restoreResp.TotalRows == 0 {
		t.Fatalf("unexpected restore response: %+v", restoreResp)
	}

	// 6. Verify restored domain rows replaced stale rows.
	adaRows, err := dstApp.FindRecordsByFilter("profiles", "public_id = 'ada-lovelace'", "", 10, 0)
	if err != nil || len(adaRows) != 1 {
		t.Fatalf("expected Ada Lovelace restored, got %d (err=%v)", len(adaRows), err)
	}
	staleRows, err := dstApp.FindRecordsByFilter("profiles", "public_id = 'stale-user'", "", 10, 0)
	if err != nil || len(staleRows) != 0 {
		t.Fatalf("expected stale-user removed, got %d (err=%v)", len(staleRows), err)
	}
	postRows, err := dstApp.FindAllRecords("posts")
	if err != nil || len(postRows) != 1 {
		t.Fatalf("expected 1 restored post, got %d (err=%v)", len(postRows), err)
	}

	// Verify profiles_fts works immediately after in-place restore.
	var ftsHits int
	if err := dstApp.DB().NewQuery("SELECT count(*) FROM profiles_fts WHERE profiles_fts MATCH 'analytical*'").Row(&ftsHits); err != nil || ftsHits != 1 {
		t.Fatalf("expected 1 profiles_fts match after restore, got %d (err=%v)", ftsHits, err)
	}

	// 7. Verify users, ingest_tokens, and pulse_settings were preserved untouched.
	var afterEmail, afterPass, afterTokenKey string
	if err := dstApp.DB().NewQuery("SELECT email, password, tokenKey FROM users WHERE id = {:id}").Bind(map[string]any{"id": dstOwner.Id}).Row(&afterEmail, &afterPass, &afterTokenKey); err != nil {
		t.Fatalf("read target owner after restore: %v", err)
	}
	if afterEmail != "target-owner@example.test" || afterPass != origPass || afterTokenKey != origTokenKey {
		t.Fatalf("target owner user was modified by restore")
	}
	if meta, valid := ValidateIngestToken(dstApp, dstTokenPlain); !valid || meta == nil || meta.ID != dstTokenRec.ID {
		t.Fatalf("target ingest token was not preserved after restore")
	}
	keptSetting, err := dstApp.FindFirstRecordByFilter("pulse_settings", "key = 'custom_flag'")
	if err != nil || keptSetting == nil || keptSetting.GetString("value_json") != `{"keep":true}` {
		t.Fatalf("target pulse_settings was not preserved: err=%v", err)
	}

	// 8. Verify raw application/zip POST also succeeds.
	rawReq := httptest.NewRequest(http.MethodPost, "/api/pulse/portable-restore", bytes.NewReader(zipBytes))
	rawReq.Header.Set("Content-Type", "application/zip")
	rawReq.Header.Set("X-Test-Auth", "owner")
	rawRec := httptest.NewRecorder()
	dstMux.ServeHTTP(rawRec, rawReq)
	if rawRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for raw application/zip restore POST, got %d: %s", rawRec.Code, rawRec.Body.String())
	}

	// 9. Verify wrong-app archive is rejected with HTTP 400.
	wrongZip := filepath.Join(t.TempDir(), "other-app.zip")
	if err := portablebackup.Create(context.Background(), wrongZip, portablebackup.CreateOptions{
		App:     "mail",
		Version: "0.1.0",
		LiveDB:  dstProj.DB,
		TempDir: t.TempDir(),
	}); err != nil {
		t.Fatalf("create wrong-app archive: %v", err)
	}
	wrongBytes, err := os.ReadFile(wrongZip)
	if err != nil {
		t.Fatal(err)
	}
	wrongReq := httptest.NewRequest(http.MethodPost, "/api/pulse/portable-restore", bytes.NewReader(wrongBytes))
	wrongReq.Header.Set("Content-Type", "application/zip")
	wrongReq.Header.Set("X-Test-Auth", "owner")
	wrongRec := httptest.NewRecorder()
	dstMux.ServeHTTP(wrongRec, wrongReq)
	if wrongRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for wrong-app archive, got %d: %s", wrongRec.Code, wrongRec.Body.String())
	}

	// 10. Verify offline CLI restore path: ReconcileRestoredOwner + PreserveLocalUserAuth.
	cliDir := t.TempDir()
	cliExt, err := portablebackup.ExtractAndValidate(context.Background(), backupPath, cliDir, portablebackup.ExtractOptions{
		ExpectedApp: "pulse",
		MaxBytes:    portableRestoreMaxBytes,
	})
	if err != nil {
		t.Fatalf("extract for CLI restore test: %v", err)
	}
	if err := ReconcileRestoredOwner(context.Background(), cliExt.DBPath, "account@local.invalid", true, false); err != nil {
		t.Fatalf("ReconcileRestoredOwner: %v", err)
	}
	if err := mirror.PreserveLocalUserAuth(context.Background(), dstProj.DB, cliExt.DBPath, "account@local.invalid"); err != nil {
		t.Fatalf("PreserveLocalUserAuth: %v", err)
	}
	cliURI := sqliteuri.File(cliExt.DBPath)
	cliURI.RawQuery = "mode=ro"
	cliDB, err := sql.Open("sqlite3", cliURI.String())
	if err != nil {
		t.Fatal(err)
	}
	defer cliDB.Close()
	var cliEmail, cliPass, cliTokenKey string
	if err := cliDB.QueryRow("SELECT email, password, tokenKey FROM users ORDER BY created ASC LIMIT 1").Scan(&cliEmail, &cliPass, &cliTokenKey); err != nil {
		t.Fatalf("read reconciled CLI user: %v", err)
	}
	if cliEmail != "account@local.invalid" || cliPass != origPass || cliTokenKey != origTokenKey {
		t.Fatalf("CLI restore did not preserve local password hash/tokenKey: email=%q", cliEmail)
	}
	var cliFTS int
	if err := cliDB.QueryRow("SELECT count(*) FROM profiles_fts WHERE profiles_fts MATCH 'analytical*'").Scan(&cliFTS); err != nil || cliFTS != 1 {
		t.Fatalf("CLI restore did not rebuild profiles_fts: hits=%d err=%v", cliFTS, err)
	}
}
