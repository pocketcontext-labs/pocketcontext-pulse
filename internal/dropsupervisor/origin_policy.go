package dropsupervisor

import (
	"net/http"

	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

var pulseExtensionOriginPolicy = mirror.ExtensionOriginPolicy{
	TokenHeader: "X-Pulse-Ingest-Token",
	Routes: []mirror.RouteRule{
		{Method: http.MethodPost, Path: "/api/ingest/batch"},
		{Method: http.MethodPost, Path: "/api/ingest/track-post"},
		{Method: http.MethodPost, Path: "/api/ingest/avatars"},
		{Method: http.MethodGet, Path: "/api/ingest/ping"},
		{Method: http.MethodHead, Path: "/api/ingest/ping"},
		{Method: http.MethodGet, Path: "/api/ingest/enrichment-queue"},
		{Method: http.MethodHead, Path: "/api/ingest/enrichment-queue"},
		{Method: http.MethodGet, Path: "/api/ingest/avatar-queue"},
		{Method: http.MethodHead, Path: "/api/ingest/avatar-queue"},
		{Method: http.MethodGet, Path: "/api/ingest/sync-requests"},
		{Method: http.MethodHead, Path: "/api/ingest/sync-requests"},
	},
}

// rewriteExtensionIngestOrigin allows Chrome extension background fetches
// (Origin: chrome-extension://...) to reach Pulse's write-only ingest endpoints
// without triggering pocketcontext-core's browser-website Origin guard.
func rewriteExtensionIngestOrigin(in *http.Request, out *http.Request) {
	pulseExtensionOriginPolicy.Rewrite(in, out)
}
