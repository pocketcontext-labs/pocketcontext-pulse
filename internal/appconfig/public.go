package appconfig

import (
	"net/http"
	"regexp"
	"strings"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
)

var (
	eventIDPattern    = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	eventPathPattern  = regexp.MustCompile(`^/api/events/[A-Za-z0-9_-]{1,128}/(snapshot|stream|commands|votes|questions|report\.csv)$`)
	screenPathPattern = regexp.MustCompile(`^/(join|present|moderate)(?:/[A-Za-z0-9_-]{1,128})?$`)
)

func PublicRoute(core.App) func(method, path string) bool {
	return func(method, path string) bool {
		read := method == http.MethodGet || method == http.MethodHead
		if read {
			switch path {
			case "/", "/bundle/login", "/bundle/login.js", "/api/bundle/auth-mode", "/api/drop/sign-in":
				return true
			}
			if screenPathPattern.MatchString(path) {
				return true
			}
			if name, ok := strings.CutPrefix(path, "/assets/"); ok {
				return appserver.ReaderAssetName(name)
			}
		}

		// Owner and moderator routes must be reachable on the main origin
		// for the hosted console. Handlers check the caller's role.
		if path == "/api/events" {
			return method == http.MethodGet || method == http.MethodPost
		}
		if method == http.MethodPost {
			switch path {
			case "/api/join", "/api/bundle/redeem", "/api/drop/sign-in",
				"/api/collections/users/auth-with-password", "/api/collections/users/auth-refresh":
				return true
			}
		}
		if match := eventPathPattern.FindStringSubmatch(path); match != nil {
			switch match[1] {
			case "snapshot", "stream", "report.csv":
				return method == http.MethodGet
			default:
				return method == http.MethodPost
			}
		}
		return false
	}
}
