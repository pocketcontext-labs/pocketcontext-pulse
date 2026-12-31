package pulseruntime

import (
	"encoding/json"
	"net/url"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

const (
	ingestTokenPrefix        = "pulse_ing_"
	ingestTokenTouchInterval = 1 * time.Hour
)

func hashIngestToken(plain string) string {
	return mirror.HashIngestToken(plain)
}

// CreateIngestToken mints a revocable write-only ingest token for the Chrome extension.
// The plaintext secret is returned once and never stored.
func CreateIngestToken(app core.App, label string) (plain string, meta IngestTokenMeta, err error) {
	label = strings.TrimSpace(label)
	if label == "" {
		label = "Chrome Extension"
	}
	if len(label) > 80 {
		return "", IngestTokenMeta{}, badRequest("token label must be at most 80 characters")
	}
	plain, prefix, hash, err := mirror.GenerateIngestToken(ingestTokenPrefix)
	if err != nil {
		return "", IngestTokenMeta{}, err
	}

	col, err := app.FindCollectionByNameOrId("ingest_tokens")
	if err != nil {
		return "", IngestTokenMeta{}, err
	}
	rec := core.NewRecord(col)
	rec.Set("label", label)
	rec.Set("token_prefix", prefix)
	rec.Set("token_hash", hash)
	rec.Set("last_used_at", "")
	rec.Set("revoked_at", "")
	if err := app.Save(rec); err != nil {
		return "", IngestTokenMeta{}, err
	}
	meta = IngestTokenMeta{
		ID:          rec.Id,
		Label:       rec.GetString("label"),
		TokenPrefix: rec.GetString("token_prefix"),
		LastUsedAt:  rec.GetString("last_used_at"),
		RevokedAt:   rec.GetString("revoked_at"),
		Created:     rec.GetString("created"),
	}
	return plain, meta, nil
}

// ListIngestTokens returns metadata for all tokens (never hashes or secrets).
func ListIngestTokens(app core.App) ([]IngestTokenMeta, error) {
	records, err := app.FindRecordsByFilter("ingest_tokens", "", "-created", 100, 0)
	if err != nil {
		return nil, err
	}
	out := make([]IngestTokenMeta, 0, len(records))
	for _, r := range records {
		out = append(out, IngestTokenMeta{
			ID:          r.Id,
			Label:       r.GetString("label"),
			TokenPrefix: r.GetString("token_prefix"),
			LastUsedAt:  r.GetString("last_used_at"),
			RevokedAt:   r.GetString("revoked_at"),
			Created:     r.GetString("created"),
		})
	}
	return out, nil
}

// RevokeIngestToken marks a token revoked immediately.
func RevokeIngestToken(app core.App, id string) (IngestTokenMeta, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return IngestTokenMeta{}, badRequest("token id is required")
	}
	rec, err := app.FindRecordById("ingest_tokens", id)
	if err != nil {
		return IngestTokenMeta{}, notFound("ingest token not found")
	}
	if rec.GetString("revoked_at") == "" {
		rec.Set("revoked_at", NowUTC())
		if err := app.Save(rec); err != nil {
			return IngestTokenMeta{}, err
		}
	}
	return IngestTokenMeta{
		ID:          rec.Id,
		Label:       rec.GetString("label"),
		TokenPrefix: rec.GetString("token_prefix"),
		LastUsedAt:  rec.GetString("last_used_at"),
		RevokedAt:   rec.GetString("revoked_at"),
		Created:     rec.GetString("created"),
	}, nil
}

// ValidateIngestToken verifies a Bearer pulse_ing_... token and updates last_used_at
// (throttled to ingestTokenTouchInterval).
func ValidateIngestToken(app core.App, rawToken string) (*IngestTokenMeta, bool) {
	return validateIngestToken(app, rawToken, true)
}

// ValidateIngestTokenReadOnly verifies a Bearer pulse_ing_... token without writing
// last_used_at to SQLite. Used by read-only (GET/HEAD) /api/ingest/* routes so idle
// polling or status checks never cause SQLite writes or Litestream churn.
func ValidateIngestTokenReadOnly(app core.App, rawToken string) (*IngestTokenMeta, bool) {
	return validateIngestToken(app, rawToken, false)
}

func validateIngestToken(app core.App, rawToken string, touchLastUsed bool) (*IngestTokenMeta, bool) {
	token := strings.TrimSpace(rawToken)
	if !strings.HasPrefix(token, ingestTokenPrefix) || len(token) < len(ingestTokenPrefix)+16 {
		return nil, false
	}
	wantHash := hashIngestToken(token)
	rec, err := app.FindFirstRecordByFilter("ingest_tokens", "token_hash = {:h}", dbx.Params{"h": wantHash})
	if err != nil || rec == nil {
		return nil, false
	}
	gotHash := rec.GetString("token_hash")
	if !mirror.VerifyIngestTokenHash(token, gotHash) {
		return nil, false
	}
	if rec.GetString("revoked_at") != "" {
		return nil, false
	}
	lastUsed := strings.TrimSpace(rec.GetString("last_used_at"))
	if touchLastUsed {
		nowTime := time.Now().UTC()
		now := nowTime.Format(time.RFC3339)
		shouldTouch := lastUsed == ""
		if !shouldTouch {
			if parsed, err := time.Parse(time.RFC3339, lastUsed); err != nil || nowTime.Sub(parsed) >= ingestTokenTouchInterval {
				shouldTouch = true
			}
		}
		if shouldTouch {
			// Best-effort throttled last_used_at touch to avoid unnecessary SQLite writes
			// on every authenticated /api/ingest/* write request.
			rec.Set("last_used_at", now)
			if err := app.Save(rec); err == nil {
				lastUsed = now
			}
		}
	}
	return &IngestTokenMeta{
		ID:          rec.Id,
		Label:       rec.GetString("label"),
		TokenPrefix: rec.GetString("token_prefix"),
		LastUsedAt:  lastUsed,
		RevokedAt:   "",
		Created:     rec.GetString("created"),
	}, true
}

const mcpRedirectsSettingKey = "mcp_redirect_exceptions"

// MCPRedirectExceptions returns owner-configured additional OAuth redirect URIs for pocketcontext-core.
func MCPRedirectExceptions(app core.App) ([]string, error) {
	rec, err := app.FindFirstRecordByFilter("pulse_settings", "key = {:k}", dbx.Params{"k": mcpRedirectsSettingKey})
	if err != nil || rec == nil {
		return nil, nil
	}
	var out []string
	if raw := strings.TrimSpace(rec.GetString("value_json")); raw != "" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	return out, nil
}

// SetMCPRedirectExceptions saves validated HTTPS/loopback redirect URI exceptions.
func SetMCPRedirectExceptions(app core.App, uris []string) ([]string, error) {
	cleaned := make([]string, 0, len(uris))
	seen := map[string]bool{}
	for _, raw := range uris {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		u, err := url.Parse(s)
		if err != nil || (u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost"))) {
			return nil, badRequest("redirect URI must be https:// or loopback http://")
		}
		if !seen[s] {
			seen[s] = true
			cleaned = append(cleaned, s)
		}
	}
	encoded, err := json.Marshal(cleaned)
	if err != nil {
		return nil, err
	}
	rec, err := app.FindFirstRecordByFilter("pulse_settings", "key = {:k}", dbx.Params{"k": mcpRedirectsSettingKey})
	if err != nil || rec == nil {
		col, err := app.FindCollectionByNameOrId("pulse_settings")
		if err != nil {
			return nil, err
		}
		rec = core.NewRecord(col)
		rec.Set("key", mcpRedirectsSettingKey)
	}
	rec.Set("value_json", string(encoded))
	if err := app.Save(rec); err != nil {
		return nil, err
	}
	return cleaned, nil
}
