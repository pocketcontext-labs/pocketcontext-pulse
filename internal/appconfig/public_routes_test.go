package appconfig

import (
	"net/http"
	"testing"
)

func TestPublicRouteAllowlistAndSecretIsolation(t *testing.T) {
	cfg, err := LoadPublicConfig()
	if err != nil {
		t.Fatalf("LoadPublicConfig failed: %v", err)
	}

	// Internal security collections must NEVER be exposed in server.json.
	for _, secret := range []string{"users", "ingest_tokens", "pulse_settings", "sync_requests"} {
		if cfg.Listed(secret) {
			t.Fatalf("secret/internal collection %q must NOT be listed in server.json", secret)
		}
	}

	// profile_experiences and conversations.notes must be exposed; binary blobs must NOT be exposed.
	if !cfg.Listed("profile_experiences") {
		t.Fatalf("expected profile_experiences to be listed in server.json")
	}
	hasConvNotes := false
	for _, col := range cfg.Columns["conversations"] {
		if col == "notes" {
			hasConvNotes = true
			break
		}
	}
	if !hasConvNotes {
		t.Fatalf("expected conversations.notes to be listed in server.json")
	}
	for table, cols := range cfg.Columns {
		for _, col := range cols {
			if col == "avatar_data" || col == "logo_data" {
				t.Fatalf("binary blob column %s.%s must NOT be exposed in server.json", table, col)
			}
		}
	}

	// Expected allowed public routes.
	allowed := [][2]string{
		{http.MethodGet, "/"},
		{http.MethodGet, "/api/drop/sign-in"},
		{http.MethodPost, "/api/drop/sign-in"},
		{http.MethodGet, "/api/context/schema"},
		{http.MethodPost, "/api/context/query"},
		{http.MethodPost, "/api/context/search"},
		{http.MethodPost, "/api/pulse/read"},
		{http.MethodPost, "/api/pulse/write"},
		{http.MethodPost, "/api/pulse/agent-write"},
		{http.MethodPost, "/api/pulse/import-csv"},
		{http.MethodGet, "/api/pulse/portable-backup"},
		{http.MethodGet, "/api/pulse/extension.zip"},
		{http.MethodHead, "/api/pulse/extension.zip"},
		{http.MethodPost, "/api/pulse/portable-restore"},
		{http.MethodGet, "/api/ingest/ping"},
		{http.MethodGet, "/api/ingest/enrichment-queue"},
		{http.MethodGet, "/api/ingest/avatar-queue"},
		{http.MethodGet, "/api/ingest/sync-requests"},
		{http.MethodPost, "/api/ingest/batch"},
		{http.MethodPost, "/api/ingest/track-post"},
		{http.MethodPost, "/api/ingest/avatars"},
		{http.MethodGet, "/favicon.ico"},
		{http.MethodGet, "/apple-touch-icon.png"},
		{http.MethodGet, "/icon-192.png"},
		{http.MethodGet, "/icon-512.png"},
		{http.MethodGet, "/icon-maskable-512.png"},
		{http.MethodGet, "/manifest.webmanifest"},
	}
	for _, tc := range allowed {
		if !cfg.Route(tc[0], tc[1]) {
			t.Errorf("expected route %s %s to be allowed", tc[0], tc[1])
		}
	}

	// Generic PocketBase REST collection routes and admin routes MUST stay blocked.
	blocked := [][2]string{
		{http.MethodPost, "/api/ingest/enrichment-queue"},
		{http.MethodDelete, "/api/ingest/enrichment-queue"},
		{http.MethodPost, "/api/ingest/avatar-queue"},
		{http.MethodPost, "/api/ingest/sync-requests"},
		{http.MethodGet, "/api/ingest/avatars"},
		{http.MethodGet, "/api/ingest/track-post"},
		{http.MethodGet, "/api/pulse/portable-restore"},
		{http.MethodPost, "/api/pulse/extension.zip"},
		{http.MethodGet, "/api/collections/profiles/records"},
		{http.MethodGet, "/api/collections/ingest_tokens/records"},
		{http.MethodPost, "/api/collections/ingest_tokens/records"},
		{http.MethodDelete, "/api/collections/profiles/records/123"},
		{http.MethodGet, "/_/"},
		{http.MethodPost, "/api/bundle/token"},
		{http.MethodPost, "/api/bundle/flush"},
	}
	for _, tc := range blocked {
		if cfg.Route(tc[0], tc[1]) {
			t.Errorf("expected route %s %s to be blocked", tc[0], tc[1])
		}
	}
}
