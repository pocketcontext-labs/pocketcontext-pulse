//go:build linux && pulse_drop

package client

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/appconfig"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/dropfiles"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/workspacecopy"
)

func dropPolicy() appserver.Policy {
	policy := appconfig.Policy()
	base := policy.PublicRoute
	policy.PublicRoute = func(app core.App) func(string, string) bool {
		allowed := base(app)
		return func(method, path string) bool {
			switch path {
			case "/api/workspace/copies":
				return method == http.MethodGet || method == http.MethodPost
			case "/api/workspace/copies/restore":
				return method == http.MethodPost
			default:
				return allowed(method, path)
			}
		}
	}
	return policy
}

func registerWorkspaceCopies(e *core.ServeEvent, p *appserver.Project, id string) error {
	objects, err := dropfiles.FromEnvironment()
	if err != nil {
		return err
	}
	return workspacecopy.Register(e, workspacecopy.Config{
		Root:          filepath.Dir(p.Cache),
		AppID:         id,
		IdentityTable: "_pulse_drop_identity",
		Files:         copyOriginals,
		Objects:       objects,
		Confirm:       confirmCopy,
	})
}

func copyOriginals(_ context.Context, _ *sql.DB) ([]workspacecopy.File, error) {
	// Pulse stores text and metadata only in SQLite (no external binary blobs).
	return nil, nil
}

func confirmCopy(ctx context.Context) error {
	port := os.Getenv("NIBRUN_HOOK_PORT")
	if port == "" {
		port = "8081"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://127.0.0.1:"+port+"/control/sync", nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+os.Getenv("NIBRUN_HOOK_TOKEN"))
	client := http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("replica sync returned HTTP %d", resp.StatusCode)
	}
	return nil
}
