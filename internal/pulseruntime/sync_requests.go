package pulseruntime

import (
	"net/url"
	"path"
	"strings"
	"sync"
	"time"
)

// SyncRequest represents a short-lived user-initiated request from the Pulse UI
// ("Update on LinkedIn") telling the Chrome extension to automatically run the
// appropriate active scanner when that LinkedIn tab loads.
type SyncRequest struct {
	ID        string `json:"id"`
	URL       string `json:"url"`
	Kind      string `json:"kind"`
	CreatedAt string `json:"created_at"`
	ExpiresAt string `json:"expires_at"`
	expires   time.Time
}

const syncRequestTTL = 5 * time.Minute

var validSyncKinds = map[string]bool{
	"profile":       true,
	"experience":    true,
	"post":          true,
	"chat":          true,
	"company":       true,
	"connections":   true,
	"followers":     true,
	"following":     true,
	"my_posts":      true,
	"notifications": true,
	"feed":          true,
}

var (
	syncReqMu    sync.Mutex
	syncReqItems []SyncRequest
)

// sanitizeSyncRequestURL accepts all read-only LinkedIn enrichment URLs plus
// top-level mirror surfaces (/feed/, /messaging/, /notifications/, /mynetwork/invite-connect/connections/).
func sanitizeSyncRequestURL(raw string) string {
	if safe := sanitizeLinkedInEnrichmentURL(raw); safe != "" {
		return safe
	}
	s := strings.TrimSpace(raw)
	if s == "" || strings.ContainsAny(s, "\r\n\t\\") {
		return ""
	}
	if strings.HasPrefix(s, "/") {
		s = "https://www.linkedin.com" + s
	}
	u, err := url.Parse(s)
	if err != nil {
		return ""
	}
	if (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Port() != "" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if host != "www.linkedin.com" && host != "linkedin.com" {
		return ""
	}
	rawPath := u.EscapedPath()
	if rawPath == "" || strings.Contains(rawPath, "..") || strings.Contains(u.Path, "..") {
		return ""
	}
	cleaned := path.Clean(u.Path)
	if !strings.HasPrefix(cleaned, "/") {
		return ""
	}
	if !strings.HasSuffix(cleaned, "/") {
		cleaned += "/"
	}
	lowPath := strings.ToLower(cleaned)
	extraAllowed := map[string]bool{
		"/feed/":                                true,
		"/messaging/":                           true,
		"/notifications/":                       true,
		"/mynetwork/invite-connect/connections/": true,
		"/search/results/companies/":            true,
	}
	if !extraAllowed[lowPath] {
		return ""
	}
	return (&url.URL{
		Scheme: "https",
		Host:   "www.linkedin.com",
		Path:   cleaned,
	}).String()
}

func inferSyncKindFromURL(canonicalURL string) string {
	low := strings.ToLower(canonicalURL)
	switch {
	case strings.Contains(low, "/details/experience/"):
		return "experience"
	case strings.Contains(low, "/in/"):
		return "profile"
	case strings.Contains(low, "/posts/"), strings.Contains(low, "/feed/update/"), strings.Contains(low, "/pulse/"):
		return "post"
	case strings.Contains(low, "/messaging/"):
		return "chat"
	case strings.Contains(low, "/company/"), strings.Contains(low, "/school/"), strings.Contains(low, "/search/results/companies/"):
		return "company"
	case strings.Contains(low, "/people-follow/followers/"):
		return "followers"
	case strings.Contains(low, "/people-follow/following/"):
		return "following"
	case strings.Contains(low, "/invite-connect/connections/"):
		return "connections"
	case strings.Contains(low, "/creator/grow/manage-content/posts/"):
		return "my_posts"
	case strings.Contains(low, "/notifications/"):
		return "notifications"
	default:
		return "feed"
	}
}

func pruneExpiredSyncRequestsLocked(now time.Time) {
	kept := syncReqItems[:0]
	for _, it := range syncReqItems {
		if now.Before(it.expires) {
			kept = append(kept, it)
		}
	}
	syncReqItems = kept
}

// CreateSyncRequest registers a short-lived pending sync intent so the Chrome
// extension automatically activates when the user opens that LinkedIn page.
func CreateSyncRequest(rawURL, rawKind string) (*SyncRequest, error) {
	safeURL := sanitizeSyncRequestURL(rawURL)
	if safeURL == "" {
		return nil, badRequest("url must be a valid read-only linkedin.com URL")
	}
	kind := strings.ToLower(strings.TrimSpace(rawKind))
	if !validSyncKinds[kind] {
		kind = inferSyncKindFromURL(safeURL)
	}
	now := time.Now().UTC()
	exp := now.Add(syncRequestTTL)
	item := SyncRequest{
		ID:        "sr_" + ShortHash(safeURL, kind, now.Format(time.RFC3339Nano)),
		URL:       safeURL,
		Kind:      kind,
		CreatedAt: now.Format(time.RFC3339),
		ExpiresAt: exp.Format(time.RFC3339),
		expires:   exp,
	}

	syncReqMu.Lock()
	defer syncReqMu.Unlock()
	pruneExpiredSyncRequestsLocked(now)
	// Replace any existing pending entry for the same canonical URL.
	filtered := syncReqItems[:0]
	for _, ex := range syncReqItems {
		if !strings.EqualFold(ex.URL, safeURL) {
			filtered = append(filtered, ex)
		}
	}
	syncReqItems = append(filtered, item)
	if len(syncReqItems) > 64 {
		syncReqItems = syncReqItems[len(syncReqItems)-64:]
	}
	cp := item
	return &cp, nil
}

func syncURLMatches(pendingURL, tabURL string) bool {
	safeTab := sanitizeSyncRequestURL(tabURL)
	if safeTab != "" && strings.EqualFold(pendingURL, safeTab) {
		return true
	}
	// Handle LinkedIn post URL redirects (/posts/...-749033... <-> /feed/update/urn:li:activity:749033...).
	pURN, _, _ := ExtractPostRefFromURL(pendingURL)
	tURN, _, _ := ExtractPostRefFromURL(tabURL)
	if pURN != "" && tURN != "" {
		if strings.EqualFold(pURN, tURN) {
			return true
		}
		pDigits := extractSnowflakeDigits(pURN)
		tDigits := extractSnowflakeDigits(tURN)
		if pDigits != "" && pDigits == tDigits {
			return true
		}
	}
	// Handle LinkedIn /messaging/ thread redirects or /in/<slug>/ case differences.
	pu, perr := url.Parse(pendingURL)
	tu, terr := url.Parse(tabURL)
	if perr == nil && terr == nil {
		pp := strings.TrimSuffix(strings.ToLower(pu.Path), "/")
		tp := strings.TrimSuffix(strings.ToLower(tu.Path), "/")
		if pp != "" && pp == tp {
			return true
		}
		// Match /messaging/ intent even if LinkedIn immediately redirects to /messaging/thread/.../
		if pp == "/messaging" && strings.HasPrefix(tp, "/messaging/") {
			return true
		}
	}
	return false
}

func extractSnowflakeDigits(urn string) string {
	idx := strings.LastIndexByte(urn, ':')
	if idx < 0 || idx+1 >= len(urn) {
		return ""
	}
	d := urn[idx+1:]
	if len(d) < 15 || len(d) > 22 {
		return ""
	}
	for _, r := range d {
		if r < '0' || r > '9' {
			return ""
		}
	}
	return d
}

// MatchSyncRequest checks whether a newly loaded LinkedIn tab matches a pending
// sync request created from Pulse, optionally consuming it so reloads don't re-run.
func MatchSyncRequest(tabURL string, consume bool) (*SyncRequest, bool) {
	now := time.Now().UTC()
	syncReqMu.Lock()
	defer syncReqMu.Unlock()
	pruneExpiredSyncRequestsLocked(now)
	for i := len(syncReqItems) - 1; i >= 0; i-- {
		if syncURLMatches(syncReqItems[i].URL, tabURL) {
			matched := syncReqItems[i]
			if consume {
				syncReqItems = append(syncReqItems[:i], syncReqItems[i+1:]...)
			}
			return &matched, true
		}
	}
	return nil, false
}

// ListPendingSyncRequests returns all active non-expired sync requests.
func ListPendingSyncRequests() []SyncRequest {
	now := time.Now().UTC()
	syncReqMu.Lock()
	defer syncReqMu.Unlock()
	pruneExpiredSyncRequestsLocked(now)
	out := make([]SyncRequest, len(syncReqItems))
	copy(out, syncReqItems)
	return out
}

func resetSyncRequestsForTest() {
	syncReqMu.Lock()
	syncReqItems = nil
	syncReqMu.Unlock()
}
