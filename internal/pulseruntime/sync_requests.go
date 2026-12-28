package pulseruntime

import (
	"net/url"
	"path"
	"strings"
	"sync"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// SyncStep is one LinkedIn URL inside a multi-resource sync plan (for example,
// updating a company profile together with its posts and reconciled people).
type SyncStep struct {
	URL   string `json:"url"`
	Kind  string `json:"kind"`
	Label string `json:"label,omitempty"`
}

// SyncRequest represents a short-lived user-initiated request from the Pulse UI
// ("Update on LinkedIn") telling the Chrome extension to automatically run the
// appropriate active scanner when that LinkedIn tab loads.
type SyncRequest struct {
	ID        string     `json:"id"`
	URL       string     `json:"url"`
	Kind      string     `json:"kind"`
	Label     string     `json:"label,omitempty"`
	Steps     []SyncStep `json:"steps,omitempty"`
	CreatedAt string     `json:"created_at"`
	ExpiresAt string     `json:"expires_at"`
	expires   time.Time
}

const syncRequestTTL = 5 * time.Minute
const maxSyncPlanSteps = 60

var validSyncKinds = map[string]bool{
	"profile":        true,
	"experience":     true,
	"post":           true,
	"chat":           true,
	"company":        true,
	"company_posts":  true,
	"company_search": true,
	"connections":    true,
	"followers":      true,
	"following":      true,
	"catchup":        true,
	"my_posts":       true,
	"notifications":  true,
	"feed":           true,
}

var (
	syncReqMu    sync.Mutex
	syncReqItems []SyncRequest
)

// sanitizeSyncRequestURL accepts all read-only LinkedIn enrichment URLs plus
// top-level mirror surfaces (/feed/, /messaging/, /notifications/, /mynetwork/invite-connect/connections/,
// /search/results/companies/, /search/results/people/).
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
		"/mynetwork/invite-connect/connections/":  true,
		"/mynetwork/catch-up/all/":                true,
		"/mynetwork/catch-up/job_changes/":        true,
		"/mynetwork/catch-up/birthdays/":          true,
		"/mynetwork/catch-up/work_anniversaries/": true,
		"/mynetwork/catch-up/education/":          true,
		"/search/results/companies/":              true,
		"/search/results/people/":               true,
	}
	if !extraAllowed[lowPath] {
		return ""
	}
	out := &url.URL{
		Scheme: "https",
		Host:   "www.linkedin.com",
		Path:   cleaned,
	}
	if lowPath == "/search/results/companies/" || lowPath == "/search/results/people/" {
		kw := sanitizeSearchKeyword(u.Query().Get("keywords"))
		if kw != "" {
			q := url.Values{}
			q.Set("keywords", kw)
			out.RawQuery = q.Encode()
		}
	}
	return out.String()
}

func sanitizeSearchKeyword(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	var b strings.Builder
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			continue
		}
		b.WriteRune(r)
		if b.Len() >= 120 {
			break
		}
	}
	return strings.TrimSpace(b.String())
}

func sanitizeSyncLabel(raw string) string {
	s := sanitizeSearchKeyword(raw)
	if len(s) > 100 {
		s = s[:100]
	}
	return s
}

func inferSyncKindFromURL(canonicalURL string) string {
	low := strings.ToLower(canonicalURL)
	switch {
	case strings.Contains(low, "/details/experience/"):
		return "experience"
	case strings.Contains(low, "/in/"):
		return "profile"
	case (strings.Contains(low, "/company/") || strings.Contains(low, "/school/")) && strings.Contains(low, "/posts/"):
		return "company_posts"
	case strings.Contains(low, "/search/results/companies/"):
		return "company_search"
	case strings.Contains(low, "/company/"), strings.Contains(low, "/school/"):
		return "company"
	case strings.Contains(low, "/posts/"), strings.Contains(low, "/feed/update/"), strings.Contains(low, "/pulse/"):
		return "post"
	case strings.Contains(low, "/messaging/"):
		return "chat"
	case strings.Contains(low, "/people-follow/followers/"):
		return "followers"
	case strings.Contains(low, "/people-follow/following/"):
		return "following"
	case strings.Contains(low, "/invite-connect/connections/"):
		return "connections"
	case strings.Contains(low, "/mynetwork/catch-up/"):
		return "catchup"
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
	return CreateSyncRequestWithPlan(rawURL, rawKind, "", nil)
}

// CreateSyncRequestWithPlan registers a single-page or multi-step sync intent
// (e.g., updating a company page together with its posts and reconciled people).
func CreateSyncRequestWithPlan(rawURL, rawKind, rawLabel string, rawSteps []SyncStep) (*SyncRequest, error) {
	safeURL := sanitizeSyncRequestURL(rawURL)
	if safeURL == "" {
		return nil, badRequest("url must be a valid read-only linkedin.com URL")
	}
	kind := strings.ToLower(strings.TrimSpace(rawKind))
	if !validSyncKinds[kind] {
		kind = inferSyncKindFromURL(safeURL)
	}
	label := sanitizeSyncLabel(rawLabel)

	var steps []SyncStep
	if len(rawSteps) > 0 {
		seen := make(map[string]bool, len(rawSteps))
		for _, st := range rawSteps {
			if len(steps) >= maxSyncPlanSteps {
				break
			}
			su := sanitizeSyncRequestURL(st.URL)
			if su == "" {
				continue
			}
			sk := strings.ToLower(strings.TrimSpace(st.Kind))
			if !validSyncKinds[sk] {
				sk = inferSyncKindFromURL(su)
			}
			dedupeKey := strings.ToLower(su) + "|" + sk
			if seen[dedupeKey] {
				continue
			}
			seen[dedupeKey] = true
			steps = append(steps, SyncStep{
				URL:   su,
				Kind:  sk,
				Label: sanitizeSyncLabel(st.Label),
			})
		}
	}

	now := time.Now().UTC()
	exp := now.Add(syncRequestTTL)
	item := SyncRequest{
		ID:        "sr_" + ShortHash(safeURL, kind, now.Format(time.RFC3339Nano)),
		URL:       safeURL,
		Kind:      kind,
		Label:     label,
		Steps:     steps,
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
	if len(item.Steps) > 0 {
		cp.Steps = append([]SyncStep(nil), item.Steps...)
	}
	return &cp, nil
}

func companyBasePrefix(cleanPath string) string {
	low := strings.Trim(strings.ToLower(cleanPath), "/")
	parts := strings.Split(low, "/")
	if len(parts) >= 2 && (parts[0] == "company" || parts[0] == "school") && parts[1] != "" {
		return "/" + parts[0] + "/" + parts[1]
	}
	return ""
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
	// Handle LinkedIn /messaging/ thread redirects, /company/<slug>/about/ redirects,
	// search query parameter normalization, or /in/<slug>/ case differences.
	pu, perr := url.Parse(pendingURL)
	tu, terr := url.Parse(tabURL)
	if perr == nil && terr == nil {
		pp := strings.TrimSuffix(strings.ToLower(pu.Path), "/")
		tp := strings.TrimSuffix(strings.ToLower(tu.Path), "/")
		if pp != "" && pp == tp {
			if pp == "/search/results/companies" || pp == "/search/results/people" {
				pkw := strings.ToLower(sanitizeSearchKeyword(pu.Query().Get("keywords")))
				tkw := strings.ToLower(sanitizeSearchKeyword(tu.Query().Get("keywords")))
				if pkw == "" || tkw == "" || pkw == tkw {
					return true
				}
				return false
			}
			return true
		}
		// Match /company/<slug>/about <-> /company/<slug> if LinkedIn redirects an about/overview page.
		pComp := companyBasePrefix(pp)
		tComp := companyBasePrefix(tp)
		if pComp != "" && pComp == tComp {
			pIsPosts := strings.HasSuffix(pp, "/posts")
			tIsPosts := strings.HasSuffix(tp, "/posts")
			if pIsPosts == tIsPosts {
				return true
			}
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

// listKnownProfileSlugsForSync returns the already-stored public_id slugs for
// connections, followers, or following so the Chrome extension can fast-skip
// already-synced cards and stop immediately on incremental updates.
func listKnownProfileSlugsForSync(app core.App, kind string) ([]string, int, error) {
	var rows []struct {
		Slug string `db:"slug"`
	}
	var total int
	switch kind {
	case "connections":
		_ = app.DB().NewQuery(`SELECT COUNT(*) FROM connections`).Row(&total)
		err := app.DB().NewQuery(`
			SELECT DISTINCT lower(TRIM(COALESCE(p.public_id, ''))) AS slug
			FROM connections c
			JOIN profiles p ON p.id = c.profile_id
			WHERE TRIM(COALESCE(p.public_id, '')) != ''
			LIMIT 25000
		`).All(&rows)
		if err != nil {
			return nil, 0, err
		}
	case "followers", "following":
		dir := "follower"
		if kind == "following" {
			dir = "following"
		}
		_ = app.DB().NewQuery(`SELECT COUNT(*) FROM follows WHERE direction = {:dir}`).Bind(dbx.Params{"dir": dir}).Row(&total)
		err := app.DB().NewQuery(`
			SELECT DISTINCT lower(TRIM(COALESCE(p.public_id, ''))) AS slug
			FROM follows f
			JOIN profiles p ON p.id = f.profile_id
			WHERE f.direction = {:dir}
			  AND TRIM(COALESCE(p.public_id, '')) != ''
			LIMIT 25000
		`).Bind(dbx.Params{"dir": dir}).All(&rows)
		if err != nil {
			return nil, 0, err
		}
	default:
		return nil, 0, badRequest("known must be connections, followers, or following")
	}
	slugs := make([]string, 0, len(rows))
	for _, r := range rows {
		if r.Slug != "" {
			slugs = append(slugs, r.Slug)
		}
	}
	return slugs, total, nil
}
