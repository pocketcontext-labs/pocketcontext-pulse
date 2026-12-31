package pulseruntime

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	assets "github.com/pocketcontext-labs/pocketcontext-pulse"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/buildinfo"
)

const portableBackupProjectStore = "pulse.portable.project"

var (
	uiDevMu  sync.RWMutex
	uiDevURL string
)

// SetUIDevURL configures an optional loopback Vite dev server URL for local Loop 1 UI iteration.
func SetUIDevURL(raw string) {
	uiDevMu.Lock()
	uiDevURL = strings.TrimSpace(raw)
	uiDevMu.Unlock()
}

func getUIDevURL() string {
	uiDevMu.RLock()
	defer uiDevMu.RUnlock()
	return uiDevURL
}

// Register wires all PocketContext Pulse routes onto PocketBase.
func Register(app core.App, ctx appserver.RegisterContext) error {
	app.Store().Set(portableBackupProjectStore, ctx.Project)

	uiFS, err := fs.Sub(assets.Assets, "ui/dist")
	if err != nil {
		uiFS = assets.Assets
	}

	app.OnServe().BindFunc(func(e *core.ServeEvent) error {
		if err := ensureProfilesFTS(e.App); err != nil {
			return err
		}
		registerAuthenticatedRoutes(e)
		registerIngestRoutes(e)
		registerExtensionBundleRoute(e)
		registerPortableBackupRoute(e)
		registerReaderRoutes(e, uiFS)
		return e.Next()
	})
	return nil
}

func registerAuthenticatedRoutes(e *core.ServeEvent) {
	e.Router.POST("/api/pulse/read", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		var req struct {
			Op    string         `json:"op"`
			Input map[string]any `json:"input"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(re.Response, re.Request.Body, 1<<20)).Decode(&req); err != nil {
			return re.BadRequestError("Invalid JSON request.", err)
		}
		if req.Input == nil {
			req.Input = map[string]any{}
		}
		out, err := DispatchRead(re.App, re.Request, strings.TrimSpace(req.Op), req.Input)
		if err != nil {
			return writeAPIError(re, err)
		}
		return re.JSON(http.StatusOK, out)
	}).Bind(apis.RequireAuth("users"))

	writeHandler := func(actor string) func(*core.RequestEvent) error {
		return func(re *core.RequestEvent) error {
			re.Response.Header().Set("Cache-Control", "no-store")
			var req struct {
				Op             string         `json:"op"`
				Input          map[string]any `json:"input"`
				IdempotencyKey string         `json:"idempotency_key"`
				ReportedAgent  string         `json:"reported_agent"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(re.Response, re.Request.Body, 16<<20)).Decode(&req); err != nil {
				return re.BadRequestError("Invalid JSON request.", err)
			}
			if req.Input == nil {
				req.Input = map[string]any{}
			}
			out, err := DispatchWrite(re.App, re.Request, strings.TrimSpace(req.Op), req.Input, actor, req.ReportedAgent, req.IdempotencyKey)
			if err != nil {
				return writeAPIError(re, err)
			}
			return re.JSON(http.StatusOK, out)
		}
	}

	e.Router.POST("/api/pulse/write", writeHandler("owner")).Bind(apis.RequireAuth("users"))
	e.Router.POST("/api/pulse/agent-write", writeHandler("agent")).Bind(apis.RequireAuth("users"))

	e.Router.POST("/api/pulse/import-csv", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		var req struct {
			Kind     string `json:"kind"`
			Filename string `json:"filename"`
			CSVText  string `json:"csv_text"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(re.Response, re.Request.Body, 16<<20)).Decode(&req); err != nil {
			return re.BadRequestError("Invalid JSON request.", err)
		}
		out, err := ImportLinkedInCSV(re.App, req.Kind, req.Filename, []byte(req.CSVText))
		if err != nil {
			return writeAPIError(re, err)
		}
		return re.JSON(http.StatusOK, out)
	}).Bind(apis.RequireAuth("users"))
}

// registerIngestRoutes registers the write-only Chrome extension endpoints.
// They accept either an owner PocketBase session JWT OR a revocable write-only
// X-Pulse-Ingest-Token (pulse_ing_...) header.
func registerIngestRoutes(e *core.ServeEvent) {
	authorizeIngest := func(re *core.RequestEvent) (source string, tokenLabel string, ok bool) {
		isReadOnly := re.Request != nil && (re.Request.Method == http.MethodGet || re.Request.Method == http.MethodHead)
		recordVersion := func(label string) {
			if extVer := strings.TrimSpace(re.Request.Header.Get(ExtensionVersionHeader)); extVer != "" {
				if isReadOnly {
					RecordExtensionVersionOnRead(re.App, extVer, label)
				} else {
					RecordExtensionVersion(re.App, extVer, label)
				}
			}
		}
		if re.Auth != nil && re.Auth.Collection().Name == "users" {
			recordVersion("owner-session")
			return "owner", "owner-session", true
		}
		token := strings.TrimSpace(re.Request.Header.Get("X-Pulse-Ingest-Token"))
		if token == "" {
			// Fallback for direct router unit tests without pocketcontext-core's JWT middleware.
			authHeader := strings.TrimSpace(re.Request.Header.Get("Authorization"))
			if strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
				token = strings.TrimSpace(authHeader[7:])
			}
		}
		var (
			meta  *IngestTokenMeta
			valid bool
		)
		if isReadOnly {
			meta, valid = ValidateIngestTokenReadOnly(re.App, token)
		} else {
			meta, valid = ValidateIngestToken(re.App, token)
		}
		if valid && meta != nil {
			recordVersion(meta.Label)
			return "extension", meta.Label, true
		}
		return "", "", false
	}

	e.Router.GET("/api/ingest/ping", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		src, label, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		return re.JSON(http.StatusOK, map[string]any{
			"ok":      true,
			"app":     "pocketcontext-pulse",
			"version": buildinfo.Version,
			"source":  src,
			"label":   label,
		})
	})

	e.Router.GET("/api/ingest/enrichment-queue", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		_, _, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		kinds := ParseEnrichmentKinds(re.Request.URL.Query().Get("kinds"))
		limit := 25
		if rawLimit := strings.TrimSpace(re.Request.URL.Query().Get("limit")); rawLimit != "" {
			if n, err := strconv.Atoi(rawLimit); err == nil && n > 0 {
				limit = n
			}
		}
		rawAv := strings.ToLower(strings.TrimSpace(re.Request.URL.Query().Get("include_missing_avatars")))
		includeMissingAvatars := rawAv == "1" || rawAv == "true"
		out, err := BuildEnrichmentQueueWithOptions(re.App, kinds, limit, includeMissingAvatars)
		if err != nil {
			return writeAPIError(re, err)
		}
		return re.JSON(http.StatusOK, out)
	})

	e.Router.GET("/api/ingest/avatar-queue", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		_, _, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		limit := 50
		if rawLimit := strings.TrimSpace(re.Request.URL.Query().Get("limit")); rawLimit != "" {
			if n, err := strconv.Atoi(rawLimit); err == nil && n > 0 {
				limit = n
			}
		}
		out, err := BuildAvatarBackfillQueue(re.App, limit)
		if err != nil {
			return writeAPIError(re, err)
		}
		return re.JSON(http.StatusOK, out)
	})

	e.Router.GET("/api/ingest/sync-requests", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		_, _, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		if knownKind := strings.ToLower(strings.TrimSpace(re.Request.URL.Query().Get("known"))); knownKind != "" {
			slugs, total, err := listKnownProfileSlugsForSync(re.App, knownKind)
			if err != nil {
				return writeAPIError(re, err)
			}
			return re.JSON(http.StatusOK, map[string]any{
				"kind":  knownKind,
				"total": total,
				"slugs": slugs,
			})
		}
		rawURL := strings.TrimSpace(re.Request.URL.Query().Get("url"))
		if rawURL != "" {
			consumeRaw := strings.ToLower(strings.TrimSpace(re.Request.URL.Query().Get("consume")))
			consume := consumeRaw == "1" || consumeRaw == "true"
			if req, matched := MatchSyncRequest(rawURL, consume); matched {
				return re.JSON(http.StatusOK, map[string]any{
					"matched": true,
					"request": req,
				})
			}
			return re.JSON(http.StatusOK, map[string]any{
				"matched": false,
			})
		}
		return re.JSON(http.StatusOK, map[string]any{
			"items": ListPendingSyncRequests(),
		})
	})

	e.Router.POST("/api/ingest/avatars", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		_, _, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		var req struct {
			Items []AvatarBackfillItem `json:"items"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(re.Response, re.Request.Body, 4<<20)).Decode(&req); err != nil {
			return re.BadRequestError("Invalid avatars payload JSON.", err)
		}
		out, err := ApplyAvatarBackfill(re.App, req.Items)
		if err != nil {
			return writeAPIError(re, err)
		}
		return re.JSON(http.StatusOK, out)
	})

	e.Router.POST("/api/ingest/batch", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		src, _, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		body, err := io.ReadAll(http.MaxBytesReader(re.Response, re.Request.Body, 5<<20))
		if err != nil {
			return re.BadRequestError("Batch payload exceeds 5 MiB limit or could not be read.", err)
		}
		var req IngestBatchRequest
		if err := json.Unmarshal(body, &req); err != nil {
			return re.BadRequestError("Invalid ingest batch JSON.", err)
		}
		out, err := IngestBatch(re.App, req, src)
		if err != nil {
			return writeAPIError(re, err)
		}
		return re.JSON(http.StatusOK, out)
	})

	e.Router.POST("/api/ingest/track-post", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		_, _, ok := authorizeIngest(re)
		if !ok {
			return re.UnauthorizedError("Valid ingest token or owner session required.", nil)
		}
		var input map[string]any
		if err := json.NewDecoder(http.MaxBytesReader(re.Response, re.Request.Body, 64<<10)).Decode(&input); err != nil {
			return re.BadRequestError("Invalid track-post JSON.", err)
		}
		detail, err := addTrackedPost(re.App, input)
		if err != nil {
			return writeAPIError(re, err)
		}
		tp, _ := detail["tracked_post"].(map[string]any)
		// Return minimal non-sensitive metadata only (never comments, profiles, or private notes).
		return re.JSON(http.StatusOK, map[string]any{
			"ok":           true,
			"id":           tp["id"],
			"post_id":      tp["post_id"],
			"url":          tp["url"],
			"title":        tp["title"],
			"is_sponsored": tp["is_sponsored"],
		})
	})
}

func registerReaderRoutes(e *core.ServeEvent, uiFS fs.FS) {
	e.Router.GET("/up", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		return re.String(http.StatusOK, "ok\n")
	})

	devTarget := getUIDevURL()
	if devTarget != "" {
		if targetURL, err := url.Parse(devTarget); err == nil {
			proxy := httputil.NewSingleHostReverseProxy(targetURL)
			e.Router.GET("/", func(re *core.RequestEvent) error {
				proxy.ServeHTTP(re.Response, re.Request)
				return nil
			})
			e.Router.GET("/assets/{path...}", func(re *core.RequestEvent) error {
				proxy.ServeHTTP(re.Response, re.Request)
				return nil
			})
			return
		}
	}

	e.Router.GET("/", func(re *core.RequestEvent) error {
		data, err := fs.ReadFile(uiFS, "index.html")
		if err != nil {
			return re.String(http.StatusOK, "PocketContext Pulse UI is not built yet.")
		}
		re.Response.Header().Set("Content-Type", "text/html; charset=utf-8")
		re.Response.Header().Set("Cache-Control", "no-store")
		re.Response.WriteHeader(http.StatusOK)
		_, err = re.Response.Write(data)
		return err
	})

	fileServer := http.FileServer(http.FS(uiFS))
	e.Router.GET("/assets/{path...}", func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		fileServer.ServeHTTP(re.Response, re.Request)
		return nil
	})

	registerReaderIcons(e, uiFS)
}

func writeAPIError(re *core.RequestEvent, err error) error {
	var ae *apiError
	if errors.As(err, &ae) {
		return re.Error(ae.Status, ae.Message, nil)
	}
	method, path := "", ""
	if re.Request != nil {
		method = re.Request.Method
		if re.Request.URL != nil {
			path = re.Request.URL.Path
		}
	}
	log.Printf("pulse api internal error method=%s path=%s err=%v", method, path, err)
	return re.InternalServerError("Request failed.", err)
}
