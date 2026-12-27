//go:build linux && pulse_drop

package workspacecopy

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
)

func TestPlatformBackupAndRestoreRoundTrip(t *testing.T) {
	root := t.TempDir()
	projectDir := filepath.Join(root, "project")
	liveDir := filepath.Join(root, "private", "live")
	_ = os.MkdirAll(filepath.Join(projectDir, "storage", "links-assets"), 0700)
	_ = os.MkdirAll(liveDir, 0700)

	assetBytes := []byte("fake-png-bytes-for-backup-test")
	sum := sha256.Sum256(assetBytes)
	shaHex := hex.EncodeToString(sum[:])
	if err := os.WriteFile(filepath.Join(projectDir, "storage", "links-assets", shaHex), assetBytes, 0600); err != nil {
		t.Fatal(err)
	}

	liveDB := filepath.Join(liveDir, "data.db")
	db, err := sql.Open("sqlite3", liveDB)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`
		CREATE TABLE _collections (id TEXT PRIMARY KEY, name TEXT, type TEXT, options TEXT);
		CREATE TABLE _params (id TEXT PRIMARY KEY, value TEXT, created TEXT, updated TEXT);
		CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, tokenKey TEXT, created TEXT);
		CREATE TABLE _pulse_drop_identity (app_id TEXT PRIMARY KEY NOT NULL);
		CREATE TABLE short_links (id TEXT PRIMARY KEY, key TEXT, url TEXT);
		CREATE TABLE link_assets (id TEXT PRIMARY KEY, link_id TEXT, storage_key TEXT, sha256 TEXT, size_bytes INTEGER, archived_at TEXT);
		INSERT INTO users VALUES ('u1', 'old@example.test', 'tok1', '2026-01-01');
		INSERT INTO _pulse_drop_identity VALUES ('d-111111111111111');
		INSERT INTO short_links VALUES ('l1', 'launch', 'https://example.com');
		INSERT INTO link_assets VALUES ('a1', 'l1', 'links-assets/` + shaHex + `', '` + shaHex + `', 0, '');
	`); err != nil {
		t.Fatal(err)
	}
	_, _ = db.Exec(`UPDATE link_assets SET size_bytes = ? WHERE id = 'a1'`, len(assetBytes))
	_ = db.Close()

	src := Platform{
		Root:       root,
		Live:       liveDB,
		Project:    filepath.Join(projectDir, "pulse.db"),
		AppID:      "d-111111111111111",
		OwnerEmail: "old@example.test",
	}
	var buf bytes.Buffer
	if err := src.WithArchive(context.Background(), func(f *os.File) error {
		_, err := buf.ReadFrom(f)
		return err
	}); err != nil {
		t.Fatalf("WithArchive: %v", err)
	}

	// Stage into a fresh destination Drop app and verify published status & asset preserved.
	dstRoot := t.TempDir()
	_ = os.MkdirAll(filepath.Join(dstRoot, "project"), 0700)
	dst := Platform{
		Root:       dstRoot,
		Live:       filepath.Join(dstRoot, "private", "live", "data.db"),
		Project:    filepath.Join(dstRoot, "project", "pulse.db"),
		AppID:      "d-222222222222222",
		OwnerEmail: "new@example.test",
	}
	if err := dst.StagePlatform(context.Background(), "job-1", "backup", bytes.NewReader(buf.Bytes())); err != nil {
		t.Fatalf("StagePlatform: %v", err)
	}
	restoredDB := filepath.Join(dstRoot, "owner-restore", "data.db")
	rdb, err := sql.Open("sqlite3", restoredDB)
	if err != nil {
		t.Fatal(err)
	}
	defer rdb.Close()
	var email, key, appID string
	_ = rdb.QueryRow("SELECT email FROM users").Scan(&email)
	_ = rdb.QueryRow("SELECT key FROM short_links WHERE id='l1'").Scan(&key)
	_ = rdb.QueryRow("SELECT app_id FROM _pulse_drop_identity").Scan(&appID)
	if email != "new@example.test" || key != "launch" || appID != "d-222222222222222" {
		t.Fatalf("unexpected restored state: email=%q key=%q appID=%q", email, key, appID)
	}
	gotAsset, err := os.ReadFile(filepath.Join(dstRoot, "project", "storage", "links-assets", shaHex))
	if err != nil || !bytes.Equal(gotAsset, assetBytes) {
		t.Fatalf("restored asset mismatch: err=%v", err)
	}
}
