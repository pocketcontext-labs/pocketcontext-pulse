package pulseruntime

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tests"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/router"
	_ "github.com/mattn/go-sqlite3"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/buildinfo"
)

func newExtensionTestApp(t *testing.T) (*tests.TestApp, http.Handler, *core.Record) {
	t.Helper()
	app, err := tests.NewTestApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Cleanup)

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
	registerAuthenticatedRoutes(se)
	registerIngestRoutes(se)
	registerExtensionBundleRoute(se)

	mux, err := r.BuildMux()
	if err != nil {
		t.Fatal(err)
	}
	return app, mux, owner
}

func makeFakeExtensionZip(t *testing.T, manifestVersion string) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte(`{"manifest_version":3,"name":"PocketContext Pulse","version":"` + manifestVersion + `"}`)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(buf.Bytes())
	return buf.Bytes(), hex.EncodeToString(sum[:])
}

func TestRecordExtensionVersionThrottlingAndUpdateDetection(t *testing.T) {
	app, _, _ := newExtensionTestApp(t)

	origVersion := buildinfo.Version
	t.Cleanup(func() { buildinfo.Version = origVersion })

	// Empty or whitespace version is a no-op.
	RecordExtensionVersion(app, "   \n\t ", "Laptop")
	if st := readExtensionClientStatus(app); st.Version != "" {
		t.Fatalf("expected empty version to be ignored, got %+v", st)
	}

	// Initial write stores version, seen_at, and token_label.
	RecordExtensionVersion(app, "0.7.0", "Work Chrome")
	st1 := readExtensionClientStatus(app)
	if st1.Version != "0.7.0" || st1.TokenLabel != "Work Chrome" || st1.SeenAt == "" {
		t.Fatalf("unexpected initial status: %+v", st1)
	}

	// Backdate seen_at to 30 minutes ago (within 1-hour throttle window) and confirm same version does not overwrite.
	recent := time.Now().UTC().Add(-30 * time.Minute).Format(time.RFC3339)
	rec, err := app.FindFirstRecordByFilter("pulse_settings", "key = {:k}", dbx.Params{"k": extensionStatusSettingKey})
	if err != nil || rec == nil {
		t.Fatalf("find extension_client_status: %v", err)
	}
	encodedRecent, _ := json.Marshal(extensionClientStatus{Version: "0.7.0", SeenAt: recent, TokenLabel: "Work Chrome"})
	rec.Set("value_json", string(encodedRecent))
	if err := app.Save(rec); err != nil {
		t.Fatalf("save backdated status: %v", err)
	}

	RecordExtensionVersion(app, "0.7.0", "Work Chrome")
	st2 := readExtensionClientStatus(app)
	if st2.SeenAt != recent {
		t.Fatalf("expected throttled write to preserve seen_at %q, got %q", recent, st2.SeenAt)
	}

	// Version change bypasses throttle immediately.
	RecordExtensionVersion(app, "0.7.5", "Home Chrome")
	st3 := readExtensionClientStatus(app)
	if st3.Version != "0.7.5" || st3.TokenLabel != "Home Chrome" || st3.SeenAt == recent {
		t.Fatalf("expected version change to write immediately, got %+v", st3)
	}

	// Stale seen_at (> 1 hour): RecordExtensionVersionOnRead must NOT write when version is unchanged,
	// whereas RecordExtensionVersion (POST path) refreshes seen_at.
	stale := time.Now().UTC().Add(-65 * time.Minute).Format(time.RFC3339)
	encodedStale, _ := json.Marshal(extensionClientStatus{Version: "0.7.5", SeenAt: stale, TokenLabel: "Home Chrome"})
	rec.Set("value_json", string(encodedStale))
	if err := app.Save(rec); err != nil {
		t.Fatalf("save stale status: %v", err)
	}
	RecordExtensionVersionOnRead(app, "0.7.5", "Home Chrome")
	stReadOnly := readExtensionClientStatus(app)
	if stReadOnly.SeenAt != stale {
		t.Fatalf("expected read-only version check to preserve stale seen_at %q, got %q", stale, stReadOnly.SeenAt)
	}
	RecordExtensionVersion(app, "0.7.5", "Home Chrome")
	st4 := readExtensionClientStatus(app)
	if st4.SeenAt == stale {
		t.Fatalf("expected stale seen_at %q to be refreshed", stale)
	}

	// Strict tagged release: 0.7.5 < 0.8.0 => update_available=true and GitHub release URLs set.
	buildinfo.Version = "0.8.0"
	meta := ExtensionMetadata(app)
	if meta["update_available"] != true {
		t.Fatalf("expected update_available=true for 0.7.5 < 0.8.0, got %+v", meta)
	}
	if meta["github_release_tag"] != "v0.8.0" {
		t.Fatalf("expected github_release_tag v0.8.0, got %v", meta["github_release_tag"])
	}
	wantZipURL := "https://github.com/pocketcontext-labs/pocketcontext-pulse/releases/download/v0.8.0/pocketcontext-pulse-extension-v0.8.0.zip"
	if meta["github_zip_url"] != wantZipURL {
		t.Fatalf("expected github_zip_url %q, got %v", wantZipURL, meta["github_zip_url"])
	}
	if meta["github_sha256_url"] != wantZipURL+".sha256" {
		t.Fatalf("expected github_sha256_url %q, got %v", wantZipURL+".sha256", meta["github_sha256_url"])
	}

	// Matching version => update_available=false.
	RecordExtensionVersion(app, "0.8.0", "Home Chrome")
	metaEq := ExtensionMetadata(app)
	if metaEq["update_available"] != false {
		t.Fatalf("expected update_available=false when versions match, got %+v", metaEq)
	}

	// Newer extension version => update_available=false.
	RecordExtensionVersion(app, "0.9.0", "Home Chrome")
	metaNewer := ExtensionMetadata(app)
	if metaNewer["update_available"] != false {
		t.Fatalf("expected update_available=false when extension is newer, got %+v", metaNewer)
	}

	// Dev / untagged build => GitHub URLs MUST be omitted and update_available=false.
	RecordExtensionVersion(app, "0.7.0", "Home Chrome")
	for _, devVer := range []string{"dev", "0.8.0-dirty", "0.8.0-rc1", ""} {
		buildinfo.Version = devVer
		devMeta := ExtensionMetadata(app)
		if devMeta["github_release_tag"] != "" || devMeta["github_zip_url"] != "" || devMeta["github_sha256_url"] != "" {
			t.Fatalf("expected empty GitHub URLs for dev version %q, got %+v", devVer, devMeta)
		}
		if devMeta["update_available"] != false {
			t.Fatalf("expected update_available=false for dev version %q, got %+v", devVer, devMeta)
		}
	}
}

func TestIngestPingRecordsExtensionVersionAndReturnsServerVersion(t *testing.T) {
	app, mux, _ := newExtensionTestApp(t)

	origVersion := buildinfo.Version
	buildinfo.Version = "0.8.0"
	t.Cleanup(func() { buildinfo.Version = origVersion })

	plain, _, err := CreateIngestToken(app, "MacBook Chrome")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/ingest/ping", nil)
	req.Header.Set("X-Pulse-Ingest-Token", plain)
	req.Header.Set(ExtensionVersionHeader, "0.7.4")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/ingest/ping, got %d: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		OK      bool   `json:"ok"`
		App     string `json:"app"`
		Version string `json:"version"`
		Source  string `json:"source"`
		Label   string `json:"label"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode ping response: %v", err)
	}
	if !resp.OK || resp.Version != "0.8.0" || resp.Source != "extension" || resp.Label != "MacBook Chrome" {
		t.Fatalf("unexpected ping response: %+v", resp)
	}

	st := readExtensionClientStatus(app)
	if st.Version != "0.7.4" || st.TokenLabel != "MacBook Chrome" || st.SeenAt == "" {
		t.Fatalf("expected ping to record extension version 0.7.4, got %+v", st)
	}

	// Verify workspace.info exposes extension metadata cleanly.
	infoAny, err := DispatchRead(app, nil, "workspace.info", map[string]any{})
	if err != nil {
		t.Fatalf("DispatchRead workspace.info: %v", err)
	}
	infoMap, ok := infoAny.(map[string]any)
	if !ok {
		t.Fatalf("expected map from workspace.info, got %T", infoAny)
	}
	extMap, ok := infoMap["extension"].(map[string]any)
	if !ok {
		t.Fatalf("expected extension map in workspace.info, got %T", infoMap["extension"])
	}
	if extMap["app_version"] != "0.8.0" || extMap["last_seen_version"] != "0.7.4" || extMap["update_available"] != true {
		t.Fatalf("unexpected workspace.info extension metadata: %+v", extMap)
	}
	if extMap["download_path"] != "/api/pulse/extension.zip" || extMap["install_dir"] != "~/.pocketcontext/extensions/pocketcontext-pulse" {
		t.Fatalf("unexpected download_path/install_dir: %+v", extMap)
	}
}

func TestExtensionBundleDownloadRouteAuthAndPayload(t *testing.T) {
	_, mux, _ := newExtensionTestApp(t)

	origVersion := buildinfo.Version
	origReader := readEmbeddedExtensionZipFunc
	t.Cleanup(func() {
		buildinfo.Version = origVersion
		readEmbeddedExtensionZipFunc = origReader
	})
	buildinfo.Version = "0.8.0"

	// 1. Unauthenticated request must return 401.
	unauthReq := httptest.NewRequest(http.MethodGet, "/api/pulse/extension.zip", nil)
	unauthRec := httptest.NewRecorder()
	mux.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated extension.zip GET, got %d", unauthRec.Code)
	}

	// 2. When embedded zip is absent, authenticated request returns 404 JSON.
	readEmbeddedExtensionZipFunc = func() ([]byte, string, bool) { return nil, "", false }
	missReq := httptest.NewRequest(http.MethodGet, "/api/pulse/extension.zip", nil)
	missReq.Header.Set("X-Test-Auth", "owner")
	missRec := httptest.NewRecorder()
	mux.ServeHTTP(missRec, missReq)
	if missRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when embedded extension zip is absent, got %d: %s", missRec.Code, missRec.Body.String())
	}

	// 3. When embedded zip is present, authenticated request returns 200 valid ZIP with SHA header.
	fakeZip, fakeSHA := makeFakeExtensionZip(t, "0.8.0")
	readEmbeddedExtensionZipFunc = func() ([]byte, string, bool) { return fakeZip, fakeSHA, true }
	okReq := httptest.NewRequest(http.MethodGet, "/api/pulse/extension.zip", nil)
	okReq.Header.Set("X-Test-Auth", "owner")
	okRec := httptest.NewRecorder()
	mux.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for authenticated extension.zip GET, got %d: %s", okRec.Code, okRec.Body.String())
	}
	if ct := okRec.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("expected Content-Type application/zip, got %q", ct)
	}
	if cc := okRec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("expected Cache-Control no-store, got %q", cc)
	}
	if sha := okRec.Header().Get("X-Extension-SHA256"); sha != fakeSHA {
		t.Fatalf("expected X-Extension-SHA256 %q, got %q", fakeSHA, sha)
	}
	if cd := okRec.Header().Get("Content-Disposition"); !strings.Contains(cd, "pocketcontext-pulse-extension-v0.8.0.zip") {
		t.Fatalf("unexpected Content-Disposition %q", cd)
	}
	zr, err := zip.NewReader(bytes.NewReader(okRec.Body.Bytes()), int64(okRec.Body.Len()))
	if err != nil {
		t.Fatalf("response is not a valid zip: %v", err)
	}
	if len(zr.File) != 1 || zr.File[0].Name != "manifest.json" {
		t.Fatalf("unexpected zip entries: %d", len(zr.File))
	}
}

func TestIngestReadOnlyRoutesPerformZeroSQLiteWrites(t *testing.T) {
	app, mux, _ := newExtensionTestApp(t)

	plain, tokenMeta, err := CreateIngestToken(app, "Idle Chrome")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}

	// Seed stale (> 2h old) last_used_at and extension_client_status so that any
	// throttle-based write would definitely fire if read-only routes were still writing.
	stale := time.Now().UTC().Add(-2 * time.Hour).Format(time.RFC3339)

	tokRec, err := app.FindRecordById("ingest_tokens", tokenMeta.ID)
	if err != nil {
		t.Fatalf("FindRecordById ingest_tokens: %v", err)
	}
	tokRec.Set("last_used_at", stale)
	if err := app.Save(tokRec); err != nil {
		t.Fatalf("save stale ingest token: %v", err)
	}

	RecordExtensionVersion(app, "0.8.1", "Idle Chrome")
	extRec, err := app.FindFirstRecordByFilter("pulse_settings", "key = {:k}", dbx.Params{"k": extensionStatusSettingKey})
	if err != nil || extRec == nil {
		t.Fatalf("find extension_client_status: %v", err)
	}
	encodedStale, _ := json.Marshal(extensionClientStatus{Version: "0.8.1", SeenAt: stale, TokenLabel: "Idle Chrome"})
	extRec.Set("value_json", string(encodedStale))
	if err := app.Save(extRec); err != nil {
		t.Fatalf("save stale extension_client_status: %v", err)
	}

	tokUpdatedBefore := tokRec.GetString("updated")
	extUpdatedBefore := extRec.GetString("updated")

	// Open a separate read-only observer connection to detect any SQLite commit via PRAGMA data_version.
	observerDB, err := sql.Open("sqlite3", filepath.Join(app.DataDir(), "data.db"))
	if err != nil {
		t.Fatalf("open observer sqlite db: %v", err)
	}
	t.Cleanup(func() { _ = observerDB.Close() })
	observerDB.SetMaxOpenConns(1)

	readDataVersion := func() int64 {
		t.Helper()
		var v int64
		if err := observerDB.QueryRow("PRAGMA data_version").Scan(&v); err != nil {
			t.Fatalf("PRAGMA data_version: %v", err)
		}
		return v
	}
	dataVersionBefore := readDataVersion()

	recordWrites := 0
	app.OnRecordCreate().BindFunc(func(e *core.RecordEvent) error {
		recordWrites++
		return e.Next()
	})
	app.OnRecordUpdate().BindFunc(func(e *core.RecordEvent) error {
		recordWrites++
		return e.Next()
	})
	app.OnRecordDelete().BindFunc(func(e *core.RecordEvent) error {
		recordWrites++
		return e.Next()
	})

	// Repeated GET /api/ingest/avatar-queue and GET /api/ingest/ping with unchanged X-Extension-Version
	// must perform ZERO SQLite writes.
	for i := 0; i < 3; i++ {
		for _, target := range []string{"/api/ingest/avatar-queue?limit=50", "/api/ingest/ping"} {
			req := httptest.NewRequest(http.MethodGet, target, nil)
			req.Header.Set("X-Pulse-Ingest-Token", plain)
			req.Header.Set(ExtensionVersionHeader, "0.8.1")
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("GET %s (iter %d): expected 200, got %d: %s", target, i, rec.Code, rec.Body.String())
			}
		}
	}

	if recordWrites != 0 {
		t.Fatalf("expected 0 SQLite record writes during repeated GET /api/ingest/* requests, got %d", recordWrites)
	}
	if dvAfter := readDataVersion(); dvAfter != dataVersionBefore {
		t.Fatalf("expected PRAGMA data_version to remain %d across read-only GETs, got %d", dataVersionBefore, dvAfter)
	}

	tokAfter, err := app.FindRecordById("ingest_tokens", tokenMeta.ID)
	if err != nil {
		t.Fatalf("reload ingest_tokens: %v", err)
	}
	if tokAfter.GetString("last_used_at") != stale {
		t.Fatalf("expected last_used_at untouched (%q), got %q", stale, tokAfter.GetString("last_used_at"))
	}
	if tokAfter.GetString("updated") != tokUpdatedBefore {
		t.Fatalf("expected ingest_tokens.updated untouched (%q), got %q", tokUpdatedBefore, tokAfter.GetString("updated"))
	}

	extAfter, err := app.FindFirstRecordByFilter("pulse_settings", "key = {:k}", dbx.Params{"k": extensionStatusSettingKey})
	if err != nil || extAfter == nil {
		t.Fatalf("reload extension_client_status: %v", err)
	}
	if stAfter := readExtensionClientStatus(app); stAfter.SeenAt != stale || stAfter.Version != "0.8.1" {
		t.Fatalf("expected extension_client_status untouched (version=0.8.1, seen_at=%q), got %+v", stale, stAfter)
	}
	if extAfter.GetString("updated") != extUpdatedBefore {
		t.Fatalf("expected pulse_settings.updated untouched (%q), got %q", extUpdatedBefore, extAfter.GetString("updated"))
	}

	// Verify that a version upgrade on GET still records the new version, without touching last_used_at.
	upgradeReq := httptest.NewRequest(http.MethodGet, "/api/ingest/ping", nil)
	upgradeReq.Header.Set("X-Pulse-Ingest-Token", plain)
	upgradeReq.Header.Set(ExtensionVersionHeader, "0.8.2")
	upgradeRec := httptest.NewRecorder()
	mux.ServeHTTP(upgradeRec, upgradeReq)
	if upgradeRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on version-upgrade ping, got %d", upgradeRec.Code)
	}
	if stUpgraded := readExtensionClientStatus(app); stUpgraded.Version != "0.8.2" {
		t.Fatalf("expected GET with new extension version to record 0.8.2, got %+v", stUpgraded)
	}
	if dvUpgraded := readDataVersion(); dvUpgraded == dataVersionBefore {
		t.Fatalf("expected PRAGMA data_version to advance after version-upgrade write (sanity check)")
	}
	tokAfterUpgrade, err := app.FindRecordById("ingest_tokens", tokenMeta.ID)
	if err != nil {
		t.Fatalf("reload ingest_tokens after upgrade ping: %v", err)
	}
	if tokAfterUpgrade.GetString("last_used_at") != stale {
		t.Fatalf("expected GET ping never to update last_used_at even on version change, got %q", tokAfterUpgrade.GetString("last_used_at"))
	}
}
