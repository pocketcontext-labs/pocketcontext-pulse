package dropsupervisor

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRewriteExtensionIngestOrigin(t *testing.T) {
	if err := pulseExtensionOriginPolicy.Validate(); err != nil {
		t.Fatalf("pulseExtensionOriginPolicy.Validate() failed: %v", err)
	}
	t.Run("allows chrome-extension origin on POST /api/ingest/batch with ingest token and strips ambient creds", func(t *testing.T) {
		in := httptest.NewRequest(http.MethodPost, "https://pulse.example/api/ingest/batch", nil)
		in.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
		in.Header.Set("X-Pulse-Ingest-Token", "pulse_ing_1234567890abcdef")
		in.Header.Set("Cookie", "pb_auth=secret")
		in.Header.Set("Authorization", "Bearer jwt")
		out := in.Clone(in.Context())

		rewriteExtensionIngestOrigin(in, out)

		if got := out.Header.Get("Origin"); got != "" {
			t.Fatalf("expected Origin stripped, got %q", got)
		}
		if got := out.Header.Get("Cookie"); got != "" {
			t.Fatalf("expected Cookie stripped, got %q", got)
		}
		if got := out.Header.Get("Authorization"); got != "" {
			t.Fatalf("expected Authorization stripped, got %q", got)
		}
		if got := out.Header.Get("X-Pulse-Ingest-Token"); got != "pulse_ing_1234567890abcdef" {
			t.Fatalf("expected X-Pulse-Ingest-Token preserved, got %q", got)
		}
	})

	t.Run("allows chrome-extension origin on GET and HEAD /api/ingest/ping and /api/ingest/enrichment-queue with ingest token and strips ambient creds", func(t *testing.T) {
		for _, method := range []string{http.MethodGet, http.MethodHead} {
			for _, path := range []string{"/api/ingest/ping", "/api/ingest/enrichment-queue?kinds=profiles&limit=25", "/api/ingest/avatar-queue?limit=50", "/api/ingest/sync-requests?url=https%3A%2F%2Fwww.linkedin.com%2Fin%2Falice%2F&consume=1"} {
				in := httptest.NewRequest(method, "https://pulse.example"+path, nil)
				in.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
				in.Header.Set("X-Pulse-Ingest-Token", "pulse_ing_1234567890abcdef")
				in.Header.Set("Cookie", "pb_auth=secret")
				in.Header.Set("Authorization", "Bearer jwt")
				out := in.Clone(in.Context())

				rewriteExtensionIngestOrigin(in, out)

				if got := out.Header.Get("Origin"); got != "" {
					t.Fatalf("%s %s: expected Origin stripped, got %q", method, path, got)
				}
				if got := out.Header.Get("Cookie"); got != "" {
					t.Fatalf("%s %s: expected Cookie stripped, got %q", method, path, got)
				}
				if got := out.Header.Get("Authorization"); got != "" {
					t.Fatalf("%s %s: expected Authorization stripped, got %q", method, path, got)
				}
				if got := out.Header.Get("X-Pulse-Ingest-Token"); got != "pulse_ing_1234567890abcdef" {
					t.Fatalf("%s %s: expected X-Pulse-Ingest-Token preserved, got %q", method, path, got)
				}
			}
		}
	})

	t.Run("preserves chrome-extension origin on wrong method for /api/ingest/enrichment-queue and web origins", func(t *testing.T) {
		inWrongMethod := httptest.NewRequest(http.MethodPost, "https://pulse.example/api/ingest/enrichment-queue", nil)
		inWrongMethod.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
		inWrongMethod.Header.Set("X-Pulse-Ingest-Token", "pulse_ing_1234567890abcdef")
		outWrongMethod := inWrongMethod.Clone(inWrongMethod.Context())
		rewriteExtensionIngestOrigin(inWrongMethod, outWrongMethod)
		if got := outWrongMethod.Header.Get("Origin"); got != "chrome-extension://abcdefghijklmnop" {
			t.Fatalf("POST /api/ingest/enrichment-queue: expected Origin preserved, got %q", got)
		}

		inWeb := httptest.NewRequest(http.MethodGet, "https://pulse.example/api/ingest/enrichment-queue", nil)
		inWeb.Header.Set("Origin", "https://evil.example")
		inWeb.Header.Set("X-Pulse-Ingest-Token", "pulse_ing_1234567890abcdef")
		outWeb := inWeb.Clone(inWeb.Context())
		rewriteExtensionIngestOrigin(inWeb, outWeb)
		if got := outWeb.Header.Get("Origin"); got != "https://evil.example" {
			t.Fatalf("web origin on enrichment-queue: expected Origin preserved, got %q", got)
		}
	})

	t.Run("allows chrome-extension origin on POST /api/ingest/track-post and /api/ingest/avatars with ingest token and strips ambient creds", func(t *testing.T) {
		for _, postPath := range []string{"/api/ingest/track-post", "/api/ingest/avatars"} {
			in := httptest.NewRequest(http.MethodPost, "https://pulse.example"+postPath, nil)
			in.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
			in.Header.Set("X-Pulse-Ingest-Token", "pulse_ing_1234567890abcdef")
			in.Header.Set("Cookie", "pb_auth=secret")
			in.Header.Set("Authorization", "Bearer jwt")
			out := in.Clone(in.Context())

			rewriteExtensionIngestOrigin(in, out)

			if got := out.Header.Get("Origin"); got != "" {
				t.Fatalf("%s: expected Origin stripped, got %q", postPath, got)
			}
			if got := out.Header.Get("Cookie"); got != "" {
				t.Fatalf("%s: expected Cookie stripped, got %q", postPath, got)
			}
			if got := out.Header.Get("Authorization"); got != "" {
				t.Fatalf("%s: expected Authorization stripped, got %q", postPath, got)
			}

			// GET method must NOT be stripped.
			inGet := httptest.NewRequest(http.MethodGet, "https://pulse.example"+postPath, nil)
			inGet.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
			inGet.Header.Set("X-Pulse-Ingest-Token", "pulse_ing_1234567890abcdef")
			outGet := inGet.Clone(inGet.Context())
			rewriteExtensionIngestOrigin(inGet, outGet)
			if got := outGet.Header.Get("Origin"); got != "chrome-extension://abcdefghijklmnop" {
				t.Fatalf("GET %s: expected Origin preserved, got %q", postPath, got)
			}
		}
	})

	t.Run("preserves web origins so core rejects cross-site browser requests", func(t *testing.T) {
		in := httptest.NewRequest(http.MethodPost, "https://pulse.example/api/ingest/batch", nil)
		in.Header.Set("Origin", "https://evil.example")
		in.Header.Set("X-Pulse-Ingest-Token", "pulse_ing_1234567890abcdef")
		out := in.Clone(in.Context())

		rewriteExtensionIngestOrigin(in, out)

		if got := out.Header.Get("Origin"); got != "https://evil.example" {
			t.Fatalf("expected web Origin preserved, got %q", got)
		}
	})

	t.Run("preserves chrome-extension origin when ingest token is missing", func(t *testing.T) {
		in := httptest.NewRequest(http.MethodPost, "https://pulse.example/api/ingest/batch", nil)
		in.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
		out := in.Clone(in.Context())

		rewriteExtensionIngestOrigin(in, out)

		if got := out.Header.Get("Origin"); got != "chrome-extension://abcdefghijklmnop" {
			t.Fatalf("expected Origin preserved without ingest token, got %q", got)
		}
	})

	t.Run("preserves chrome-extension origin on non-ingest routes", func(t *testing.T) {
		for _, path := range []string{"/api/pulse/write", "/api/pulse/read", "/api/context/query", "/mcp"} {
			in := httptest.NewRequest(http.MethodPost, "https://pulse.example"+path, nil)
			in.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
			in.Header.Set("X-Pulse-Ingest-Token", "pulse_ing_1234567890abcdef")
			out := in.Clone(in.Context())

			rewriteExtensionIngestOrigin(in, out)

			if got := out.Header.Get("Origin"); got != "chrome-extension://abcdefghijklmnop" {
				t.Fatalf("path %s: expected Origin preserved, got %q", path, got)
			}
		}
	})
}
