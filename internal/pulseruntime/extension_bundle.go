package pulseruntime

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	assets "github.com/pocketcontext-labs/pocketcontext-pulse"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/buildinfo"
)

const (
	// ExtensionVersionHeader is sent by the Chrome extension on every /api/ingest/* request.
	ExtensionVersionHeader = "X-Extension-Version"

	extensionStatusSettingKey     = "extension_client_status"
	extensionGithubRepo           = "pocketcontext-labs/pocketcontext-pulse"
	extensionAppID                = "pocketcontext-pulse"
	extensionDownloadPath         = "/api/pulse/extension.zip"
	extensionBundleAssetPath      = "extension/bundle/extension.zip"
	extensionVersionTouchInterval = 1 * time.Hour
)

var strictSemverRe = regexp.MustCompile(`^v?(\d+)\.(\d+)\.(\d+)$`)

type extensionClientStatus struct {
	Version    string `json:"version"`
	SeenAt     string `json:"seen_at"`
	TokenLabel string `json:"token_label,omitempty"`
}

// readEmbeddedExtensionZipFunc is overridable in tests to cover both embedded and missing-bundle states.
var readEmbeddedExtensionZipFunc = readEmbeddedExtensionZipFromAssets

func readEmbeddedExtensionZipFromAssets() ([]byte, string, bool) {
	data, err := fs.ReadFile(assets.Assets, extensionBundleAssetPath)
	if err != nil || len(data) == 0 {
		return nil, "", false
	}
	sum := sha256.Sum256(data)
	return data, hex.EncodeToString(sum[:]), true
}

// ReadEmbeddedExtensionZip returns the extension ZIP embedded into the binary,
// along with its lowercase hex SHA-256 digest, or ok=false if absent/empty.
func ReadEmbeddedExtensionZip() (data []byte, sha256Hex string, ok bool) {
	return readEmbeddedExtensionZipFunc()
}

func sanitizeExtensionVersion(raw string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		if r >= 0x20 && r <= 0x7e {
			b.WriteRune(r)
		}
	}
	s := strings.TrimSpace(b.String())
	if len(s) > 40 {
		s = strings.TrimSpace(s[:40])
	}
	return s
}

func sanitizeTokenLabel(raw string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		if r >= 0x20 && r <= 0x7e {
			b.WriteRune(r)
		}
	}
	s := strings.TrimSpace(b.String())
	if len(s) > 80 {
		s = strings.TrimSpace(s[:80])
	}
	return s
}

func parseStrictSemver(raw string) (major, minor, patch int, ok bool) {
	m := strictSemverRe.FindStringSubmatch(strings.TrimSpace(raw))
	if len(m) != 4 {
		return 0, 0, 0, false
	}
	maj, err1 := strconv.Atoi(m[1])
	min, err2 := strconv.Atoi(m[2])
	pat, err3 := strconv.Atoi(m[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return 0, 0, 0, false
	}
	return maj, min, pat, true
}

// compareStrictSemver compares two strict X.Y.Z semver strings.
// Returns -1 if a < b, 0 if equal, 1 if a > b, and ok=false if either is not strict semver.
func compareStrictSemver(a, b string) (cmp int, ok bool) {
	amaj, amin, apat, aok := parseStrictSemver(a)
	bmaj, bmin, bpat, bok := parseStrictSemver(b)
	if !aok || !bok {
		return 0, false
	}
	if amaj != bmaj {
		if amaj < bmaj {
			return -1, true
		}
		return 1, true
	}
	if amin != bmin {
		if amin < bmin {
			return -1, true
		}
		return 1, true
	}
	if apat != bpat {
		if apat < bpat {
			return -1, true
		}
		return 1, true
	}
	return 0, true
}

func readExtensionClientStatus(app core.App) extensionClientStatus {
	if app == nil {
		return extensionClientStatus{}
	}
	rec, err := app.FindFirstRecordByFilter("pulse_settings", "key = {:k}", dbx.Params{"k": extensionStatusSettingKey})
	if err != nil || rec == nil {
		return extensionClientStatus{}
	}
	var st extensionClientStatus
	if raw := strings.TrimSpace(rec.GetString("value_json")); raw != "" {
		_ = json.Unmarshal([]byte(raw), &st)
	}
	return st
}

// RecordExtensionVersion persists the last-seen Chrome extension version in pulse_settings.
// Writes are throttled to avoid write amplification on hot /api/ingest/* write routes:
// SQLite is updated only when the version changes OR seen_at is missing/older than 1 hour.
func RecordExtensionVersion(app core.App, version string, tokenLabel string) {
	recordExtensionVersion(app, version, tokenLabel, false)
}

// RecordExtensionVersionOnRead persists the Chrome extension version only when no version
// has been recorded yet or the reported version changed. On read-only (GET/HEAD) routes,
// steady-state requests with an unchanged version perform zero SQLite writes.
func RecordExtensionVersionOnRead(app core.App, version string, tokenLabel string) {
	recordExtensionVersion(app, version, tokenLabel, true)
}

func recordExtensionVersion(app core.App, version string, tokenLabel string, readOnly bool) {
	if app == nil {
		return
	}
	cleanVersion := sanitizeExtensionVersion(version)
	if cleanVersion == "" {
		return
	}
	cleanLabel := sanitizeTokenLabel(tokenLabel)
	now := time.Now().UTC()

	rec, err := app.FindFirstRecordByFilter("pulse_settings", "key = {:k}", dbx.Params{"k": extensionStatusSettingKey})
	if err == nil && rec != nil {
		var cur extensionClientStatus
		if raw := strings.TrimSpace(rec.GetString("value_json")); raw != "" {
			if jsonErr := json.Unmarshal([]byte(raw), &cur); jsonErr == nil {
				if cur.Version == cleanVersion {
					if readOnly {
						return
					}
					if cur.SeenAt != "" {
						if parsed, parseErr := time.Parse(time.RFC3339, cur.SeenAt); parseErr == nil && now.Sub(parsed) < extensionVersionTouchInterval {
							return
						}
					}
				}
			}
		}
	} else {
		col, colErr := app.FindCollectionByNameOrId("pulse_settings")
		if colErr != nil || col == nil {
			return
		}
		rec = core.NewRecord(col)
		rec.Set("key", extensionStatusSettingKey)
	}

	next := extensionClientStatus{
		Version:    cleanVersion,
		SeenAt:     now.Format(time.RFC3339),
		TokenLabel: cleanLabel,
	}
	encoded, err := json.Marshal(next)
	if err != nil {
		return
	}
	rec.Set("value_json", string(encoded))
	_ = app.Save(rec)
}

// ExtensionMetadata returns Chrome extension onboarding, download, and version-drift metadata
// for workspace.info.
func ExtensionMetadata(app core.App) map[string]any {
	appVersion := strings.TrimSpace(buildinfo.Version)
	if appVersion == "" {
		appVersion = "dev"
	}

	releaseTag := ""
	githubZipURL := ""
	githubSha256URL := ""
	if maj, min, pat, ok := parseStrictSemver(appVersion); ok {
		releaseTag = fmt.Sprintf("v%d.%d.%d", maj, min, pat)
		githubZipURL = fmt.Sprintf(
			"https://github.com/%s/releases/download/%s/%s-extension-%s.zip",
			extensionGithubRepo,
			releaseTag,
			extensionAppID,
			releaseTag,
		)
		githubSha256URL = githubZipURL + ".sha256"
	}

	embeddedData, embeddedSHA, embeddedOK := ReadEmbeddedExtensionZip()
	status := readExtensionClientStatus(app)

	updateAvailable := false
	if cmp, ok := compareStrictSemver(status.Version, appVersion); ok && cmp < 0 {
		updateAvailable = true
	}

	return map[string]any{
		"app_version":         appVersion,
		"download_path":       extensionDownloadPath,
		"embedded_available":  embeddedOK,
		"embedded_sha256":     embeddedSHA,
		"embedded_size_bytes": len(embeddedData),
		"github_repo":         extensionGithubRepo,
		"github_release_tag":  releaseTag,
		"github_zip_url":      githubZipURL,
		"github_sha256_url":   githubSha256URL,
		"install_dir":         "~/.pocketcontext/extensions/" + extensionAppID,
		"last_seen_version":   status.Version,
		"last_seen_at":        status.SeenAt,
		"last_seen_label":     status.TokenLabel,
		"update_available":    updateAvailable,
	}
}

func extensionZipFilename() string {
	if maj, min, pat, ok := parseStrictSemver(buildinfo.Version); ok {
		return fmt.Sprintf("%s-extension-v%d.%d.%d.zip", extensionAppID, maj, min, pat)
	}
	return fmt.Sprintf("%s-extension-dev.zip", extensionAppID)
}

func registerExtensionBundleRoute(e *core.ServeEvent) {
	e.Router.GET(extensionDownloadPath, func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		data, sha, ok := ReadEmbeddedExtensionZip()
		if !ok {
			return re.NotFoundError("Embedded extension bundle is not included in this build.", nil)
		}
		re.Response.Header().Set("Content-Type", "application/zip")
		re.Response.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, extensionZipFilename()))
		re.Response.Header().Set("X-Extension-SHA256", sha)
		re.Response.WriteHeader(http.StatusOK)
		_, err := re.Response.Write(data)
		return err
	}).Bind(apis.RequireAuth("users"))
}
