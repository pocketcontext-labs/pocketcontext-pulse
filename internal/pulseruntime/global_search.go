package pulseruntime

import (
	"math"
	"sort"
	"strings"
	"time"
	"unicode"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// GlobalSearchHit is one ranked, facetable result returned by `search.global`.
type GlobalSearchHit struct {
	ID            string         `json:"id"`
	Type          string         `json:"type"` // profile, company, message, post, comment, notification, catchup
	Title         string         `json:"title"`
	Subtitle      string         `json:"subtitle,omitempty"`
	Snippet       string         `json:"snippet,omitempty"`
	MatchedFields []string       `json:"matched_fields,omitempty"`
	Score         float64        `json:"score"`
	Timestamp     string         `json:"timestamp,omitempty"`
	Popularity    int            `json:"popularity,omitempty"`
	AvatarData    string         `json:"avatar_data,omitempty"`
	AvatarURL     string         `json:"avatar_url,omitempty"`
	LogoData      string         `json:"logo_data,omitempty"`
	Company       string         `json:"company,omitempty"`
	Location      string         `json:"location,omitempty"`
	ProfileID     string         `json:"profile_id,omitempty"`
	OrgID         string         `json:"org_id,omitempty"`
	ConversationID string        `json:"conversation_id,omitempty"`
	PostID        string         `json:"post_id,omitempty"`
	TrackedID     string         `json:"tracked_id,omitempty"`
	LinkedInURL   string         `json:"linkedin_url,omitempty"`
	PulseHref     string         `json:"pulse_href"`
	Badges        []string       `json:"badges,omitempty"`
	Meta          map[string]any `json:"meta,omitempty"`

	// Internal facet flags
	isConnected  bool
	withMessages bool
	isFull       bool
	isMine       bool
}

type SearchFacetBucket struct {
	Value string `json:"value"`
	Label string `json:"label"`
	Count int    `json:"count"`
}

type GlobalSearchFacets struct {
	Types      []SearchFacetBucket `json:"types"`
	Companies  []SearchFacetBucket `json:"companies"`
	Locations  []SearchFacetBucket `json:"locations"`
	Attributes map[string]int      `json:"attributes"`
	Dates      map[string]int      `json:"dates"`
}

type parsedSearchQuery struct {
	Raw             string
	Terms           []string // positive lowercase tokens
	Phrases         []string // positive lowercase quoted phrases
	Excludes        []string // negative lowercase terms/phrases
	HighlightTerms  []string // ordered unique positive phrases + terms for UI <mark>
	OpTypes         []string
	OpCompany       string
	OpLocation      string
	OpAuthor        string
	OpConnectedOnly bool
	OpWithMessages  bool
	OpFullOnly      bool
	OpMyPostsOnly   bool
}

func normalizeEntityTypeToken(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "profile", "profiles", "person", "people":
		return "profile"
	case "company", "companies", "org", "orgs", "organization", "organizations":
		return "company"
	case "message", "messages", "chat", "chats", "dm", "dms":
		return "message"
	case "post", "posts", "feed":
		return "post"
	case "comment", "comments":
		return "comment"
	case "notification", "notifications", "notif", "notifs":
		return "notification"
	case "catchup", "catch-up", "catch_up", "milestone", "milestones":
		return "catchup"
	default:
		return ""
	}
}

// parseGlobalSearchQuery supports quoted phrases ("ai agent"), exclusions (-recruiter),
// and search engine operators (type:message, company:talon, location:berlin, author:vamsi, is:connected).
func parseGlobalSearchQuery(raw string) parsedSearchQuery {
	pq := parsedSearchQuery{Raw: strings.TrimSpace(raw)}
	s := pq.Raw
	if s == "" {
		return pq
	}

	var tokens []struct {
		text   string
		quoted bool
		neg    bool
	}

	i := 0
	n := len(s)
	for i < n {
		for i < n && unicode.IsSpace(rune(s[i])) {
			i++
		}
		if i >= n {
			break
		}
		neg := false
		if s[i] == '-' && i+1 < n && !unicode.IsSpace(rune(s[i+1])) {
			neg = true
			i++
		}
		if i < n && s[i] == '"' {
			i++
			start := i
			for i < n && s[i] != '"' {
				i++
			}
			val := strings.TrimSpace(s[start:i])
			if i < n && s[i] == '"' {
				i++
			}
			if val != "" {
				tokens = append(tokens, struct {
					text   string
					quoted bool
					neg    bool
				}{text: val, quoted: true, neg: neg})
			}
			continue
		}
		start := i
		for i < n && !unicode.IsSpace(rune(s[i])) {
			// Allow operator:"quoted value"
			if s[i] == '"' {
				i++
				for i < n && s[i] != '"' {
					i++
				}
				if i < n && s[i] == '"' {
					i++
				}
				break
			}
			i++
		}
		val := strings.TrimSpace(s[start:i])
		if val != "" {
			tokens = append(tokens, struct {
				text   string
				quoted bool
				neg    bool
			}{text: val, quoted: false, neg: neg})
		}
	}

	seenHighlight := map[string]bool{}
	addHighlight := func(v string) {
		low := strings.ToLower(strings.TrimSpace(v))
		if len(low) < 2 || seenHighlight[low] {
			return
		}
		seenHighlight[low] = true
		pq.HighlightTerms = append(pq.HighlightTerms, low)
	}

	for _, tok := range tokens {
		if !tok.quoted && !tok.neg {
			if colon := strings.IndexByte(tok.text, ':'); colon > 0 && colon < len(tok.text)-1 {
				key := strings.ToLower(tok.text[:colon])
				val := strings.Trim(strings.TrimSpace(tok.text[colon+1:]), `"`)
				lowVal := strings.ToLower(val)
				handled := true
				switch key {
				case "type", "in", "kind":
					if t := normalizeEntityTypeToken(lowVal); t != "" {
						pq.OpTypes = append(pq.OpTypes, t)
					} else {
						handled = false
					}
				case "company", "org":
					pq.OpCompany = val
					addHighlight(val)
				case "location", "loc", "city":
					pq.OpLocation = val
					addHighlight(val)
				case "author", "from", "by":
					pq.OpAuthor = val
					addHighlight(val)
				case "is", "has":
					switch lowVal {
					case "connected", "1st", "connection":
						pq.OpConnectedOnly = true
					case "messaged", "chat", "chats", "messages":
						pq.OpWithMessages = true
					case "full":
						pq.OpFullOnly = true
					case "mine", "my_post", "mypost":
						pq.OpMyPostsOnly = true
					default:
						handled = false
					}
				default:
					handled = false
				}
				if handled {
					continue
				}
			}
		}

		low := strings.ToLower(strings.TrimSpace(tok.text))
		if low == "" {
			continue
		}
		if tok.neg {
			pq.Excludes = append(pq.Excludes, low)
			continue
		}
		if tok.quoted {
			pq.Phrases = append(pq.Phrases, low)
			addHighlight(low)
			continue
		}
		// Clean mild trailing punctuation for free-text matching while keeping C++ / .NET / n8n intact.
		clean := strings.Trim(low, ",;!?()[]{}")
		if clean == "" {
			continue
		}
		pq.Terms = append(pq.Terms, clean)
		addHighlight(clean)
	}

	// Sort highlight terms longest-first so multi-word phrases highlight before individual words.
	sort.SliceStable(pq.HighlightTerms, func(i, j int) bool {
		return len(pq.HighlightTerms[i]) > len(pq.HighlightTerms[j])
	})
	return pq
}

func (pq parsedSearchQuery) hasTextQuery() bool {
	return len(pq.Terms) > 0 || len(pq.Phrases) > 0
}

func (pq parsedSearchQuery) hasAnyConstraint() bool {
	return pq.hasTextQuery() ||
		len(pq.Excludes) > 0 ||
		len(pq.OpTypes) > 0 ||
		pq.OpCompany != "" ||
		pq.OpLocation != "" ||
		pq.OpAuthor != "" ||
		pq.OpConnectedOnly ||
		pq.OpWithMessages ||
		pq.OpFullOnly ||
		pq.OpMyPostsOnly
}

func matchesExcludes(haystackLower string, excludes []string) bool {
	for _, ex := range excludes {
		if ex != "" && strings.Contains(haystackLower, ex) {
			return true
		}
	}
	return false
}

func containsWholeWord(hayLower, term string) bool {
	idx := 0
	for {
		pos := strings.Index(hayLower[idx:], term)
		if pos < 0 {
			return false
		}
		abs := idx + pos
		end := abs + len(term)
		leftOK := abs == 0 || !isWordChar(hayLower[abs-1])
		rightOK := end >= len(hayLower) || !isWordChar(hayLower[end])
		if leftOK && rightOK {
			return true
		}
		idx = abs + 1
	}
}

func isWordChar(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9') || b == '_'
}

type scoredField struct {
	Name   string
	Text   string
	Weight float64
}

// scoreTextFields evaluates multi-field relevance (exact match, prefix, whole-word,
// phrase match, term coverage, and matched field list).
func scoreTextFields(pq parsedSearchQuery, fields []scoredField) (score float64, matched bool, matchedFields []string) {
	// Combine all fields into one lowercase haystack for exclude & AND-coverage checks.
	var sb strings.Builder
	lowFields := make([]string, len(fields))
	for i, f := range fields {
		lf := strings.ToLower(strings.TrimSpace(f.Text))
		lowFields[i] = lf
		if lf != "" {
			if sb.Len() > 0 {
				sb.WriteByte(' ')
			}
			sb.WriteString(lf)
		}
	}
	combined := sb.String()
	if matchesExcludes(combined, pq.Excludes) {
		return 0, false, nil
	}
	if !pq.hasTextQuery() {
		return 10.0, true, nil
	}

	// Enforce AND semantics for all quoted phrases and positive terms across all fields.
	for _, ph := range pq.Phrases {
		if !strings.Contains(combined, ph) {
			return 0, false, nil
		}
	}
	for _, t := range pq.Terms {
		if !strings.Contains(combined, t) {
			return 0, false, nil
		}
	}

	fullQuery := strings.ToLower(strings.TrimSpace(strings.Join(append(append([]string{}, pq.Phrases...), pq.Terms...), " ")))
	matchedSet := map[string]bool{}
	for i, f := range fields {
		lf := lowFields[i]
		if lf == "" {
			continue
		}
		fieldHit := false
		if fullQuery != "" {
			if lf == fullQuery {
				score += 120.0 * f.Weight
				fieldHit = true
			} else if strings.HasPrefix(lf, fullQuery) {
				score += 75.0 * f.Weight
				fieldHit = true
			} else if len(pq.Terms) > 1 && strings.Contains(lf, fullQuery) {
				score += 55.0 * f.Weight
				fieldHit = true
			}
		}
		for _, ph := range pq.Phrases {
			if strings.Contains(lf, ph) {
				score += 48.0 * f.Weight
				fieldHit = true
			}
		}
		for _, t := range pq.Terms {
			if strings.Contains(lf, t) {
				fieldHit = true
				if containsWholeWord(lf, t) {
					score += 26.0 * f.Weight
				} else {
					score += 14.0 * f.Weight
				}
				if strings.HasPrefix(lf, t) {
					score += 12.0 * f.Weight
				}
			}
		}
		if fieldHit && !matchedSet[f.Name] {
			matchedSet[f.Name] = true
			matchedFields = append(matchedFields, f.Name)
		}
	}

	if len(matchedFields) > 1 {
		score += float64(len(matchedFields)-1) * 12.0
	}
	return score, score > 0, matchedFields
}

func recencyScoreBoost(iso string, now time.Time) float64 {
	ts := parseFlexibleTimestamp(iso)
	if ts.IsZero() {
		return 0
	}
	age := now.Sub(ts)
	switch {
	case age < 7*24*time.Hour:
		return 18.0
	case age < 30*24*time.Hour:
		return 12.0
	case age < 90*24*time.Hour:
		return 6.0
	case age < 365*24*time.Hour:
		return 2.0
	default:
		return 0
	}
}

func parseFlexibleTimestamp(raw string) time.Time {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999Z",
		"2006-01-02 15:04:05Z",
		"2006-01-02 15:04:05",
		"2006-01-02",
	}
	for _, l := range layouts {
		if t, err := time.Parse(l, s); err == nil {
			return t.UTC()
		}
	}
	return time.Time{}
}

// buildCenteredSnippet extracts a readable ~220-character window centered around
// the first matched search term/phrase so highlights are immediately visible.
func buildCenteredSnippet(text string, highlightTerms []string, maxLen int) string {
	clean := strings.Join(strings.Fields(strings.TrimSpace(text)), " ")
	if clean == "" {
		return ""
	}
	if maxLen <= 0 {
		maxLen = 220
	}
	runes := []rune(clean)
	if len(runes) <= maxLen {
		return clean
	}

	low := strings.ToLower(clean)
	bestBytePos := -1
	for _, t := range highlightTerms {
		if p := strings.Index(low, t); p >= 0 {
			if bestBytePos < 0 || p < bestBytePos {
				bestBytePos = p
			}
		}
	}
	if bestBytePos < 0 {
		return strings.TrimSpace(string(runes[:maxLen])) + "…"
	}

	matchRunePos := len([]rune(clean[:bestBytePos]))
	start := matchRunePos - maxLen/3
	if start < 0 {
		start = 0
	}
	end := start + maxLen
	if end > len(runes) {
		end = len(runes)
		start = end - maxLen
		if start < 0 {
			start = 0
		}
	}

	// Snap cleanly to word boundaries when possible.
	if start > 0 {
		for k := start; k < start+24 && k < end; k++ {
			if unicode.IsSpace(runes[k]) {
				start = k + 1
				break
			}
		}
	}
	if end < len(runes) {
		for k := end; k > end-24 && k > start; k-- {
			if unicode.IsSpace(runes[k]) {
				end = k
				break
			}
		}
	}

	snippet := strings.TrimSpace(string(runes[start:end]))
	if start > 0 {
		snippet = "…" + snippet
	}
	if end < len(runes) {
		snippet += "…"
	}
	return snippet
}

func sqlLikeTokenClauses(cols []string, pq parsedSearchQuery, params dbx.Params, prefix string) string {
	clauses := []string{}
	addLike := func(val, key string) {
		if val == "" {
			return
		}
		parts := make([]string, 0, len(cols))
		for _, c := range cols {
			parts = append(parts, "lower(COALESCE("+c+", '')) LIKE {:"+key+"}")
		}
		params[key] = "%" + strings.ToLower(val) + "%"
		clauses = append(clauses, "("+strings.Join(parts, " OR ")+")")
	}
	idx := 0
	for _, ph := range pq.Phrases {
		idx++
		addLike(ph, prefix+"p"+itoa(idx))
	}
	for _, t := range pq.Terms {
		idx++
		addLike(t, prefix+"t"+itoa(idx))
	}
	if len(clauses) == 0 {
		return ""
	}
	return strings.Join(clauses, " AND ")
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [16]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}

func matchesDateWindow(iso string, dateRange string, now time.Time) bool {
	if dateRange == "" || dateRange == "any" {
		return true
	}
	ts := parseFlexibleTimestamp(iso)
	if ts.IsZero() {
		return false
	}
	age := now.Sub(ts)
	switch dateRange {
	case "7d":
		return age <= 7*24*time.Hour
	case "30d":
		return age <= 30*24*time.Hour
	case "90d":
		return age <= 90*24*time.Hour
	case "365d":
		return age <= 365*24*time.Hour
	default:
		return true
	}
}

// globalSearch runs a unified, multi-entity ranked search across Profiles,
// Companies, Messages, Posts, Comments, Notifications, and Catch Up with live
// facets, date/attribute/company/location filters, and highlight-ready snippets.
func globalSearch(app core.App, input map[string]any, limit, offset int) (map[string]any, error) {
	started := time.Now()
	now := started.UTC()

	rawQuery := strings.TrimSpace(stringArg(input, "query"))
	pq := parseGlobalSearchQuery(rawQuery)

	// Merge explicit filter arguments with inline query operators.
	selectedTypes := map[string]bool{}
	if t := normalizeEntityTypeToken(stringArg(input, "type")); t != "" {
		selectedTypes[t] = true
	}
	if list, ok := input["types"].([]any); ok {
		for _, el := range list {
			if s, ok := el.(string); ok {
				if t := normalizeEntityTypeToken(s); t != "" {
					selectedTypes[t] = true
				}
			}
		}
	}
	for _, t := range pq.OpTypes {
		selectedTypes[t] = true
	}

	companyFilter := strings.TrimSpace(stringArg(input, "company"))
	if companyFilter == "" {
		companyFilter = pq.OpCompany
	}
	locationFilter := strings.TrimSpace(stringArg(input, "location"))
	if locationFilter == "" {
		locationFilter = pq.OpLocation
	}
	authorFilter := strings.TrimSpace(stringArg(input, "author"))
	if authorFilter == "" {
		authorFilter = pq.OpAuthor
	}
	dateRange := strings.ToLower(strings.TrimSpace(stringArg(input, "date_range")))
	sortBy := strings.ToLower(strings.TrimSpace(stringArg(input, "sort")))
	if sortBy == "" {
		sortBy = "relevance"
	}
	connectedOnly := boolArg(input, "connected_only") || pq.OpConnectedOnly
	withMessagesOnly := boolArg(input, "with_messages") || pq.OpWithMessages
	fullOnly := boolArg(input, "full_only") || pq.OpFullOnly
	myPostsOnly := boolArg(input, "my_posts_only") || pq.OpMyPostsOnly

	hasAnyFilter := pq.hasAnyConstraint() ||
		len(selectedTypes) > 0 ||
		companyFilter != "" ||
		locationFilter != "" ||
		authorFilter != "" ||
		(dateRange != "" && dateRange != "any") ||
		connectedOnly || withMessagesOnly || fullOnly || myPostsOnly

	if !hasAnyFilter {
		return map[string]any{
			"query":           rawQuery,
			"highlight_terms": []string{},
			"items":           []GlobalSearchHit{},
			"total":           0,
			"limit":           limit,
			"offset":          offset,
			"has_more":        false,
			"took_ms":         0,
			"facets": GlobalSearchFacets{
				Types:      defaultEmptyTypeFacets(),
				Companies:  []SearchFacetBucket{},
				Locations:  []SearchFacetBucket{},
				Attributes: map[string]int{"connected": 0, "with_messages": 0, "full_profile": 0, "my_posts": 0},
				Dates:      map[string]int{"7d": 0, "30d": 0, "90d": 0, "365d": 0},
			},
		}, nil
	}

	// Collect candidate hits across all 7 entity types (always scan all types for accurate
	// type-facet counts, bounded cleanly per collection so latency stays <30ms).
	allHits := make([]GlobalSearchHit, 0, 180)
	allHits = append(allHits, searchProfileHits(app, pq, now)...)
	allHits = append(allHits, searchOrganizationHits(app, pq, now)...)
	allHits = append(allHits, searchMessageHits(app, pq, now)...)
	allHits = append(allHits, searchPostHits(app, pq, now)...)
	allHits = append(allHits, searchCommentHits(app, pq, now)...)
	allHits = append(allHits, searchNotificationHits(app, pq, now)...)
	allHits = append(allHits, searchCatchupHits(app, pq, now)...)

	// Apply author filter across all hits first if specified.
	if authorFilter != "" {
		lowAuth := strings.ToLower(authorFilter)
		kept := allHits[:0]
		for _, h := range allHits {
			if strings.Contains(strings.ToLower(h.Title), lowAuth) ||
				strings.Contains(strings.ToLower(h.Subtitle), lowAuth) {
				kept = append(kept, h)
			}
		}
		allHits = kept
	}

	// Helper predicates for cross-facet counting (disjunctive faceting: type facet
	// ignores the active type filter so users can always switch tabs cleanly!).
	matchesNonTypeFilters := func(h GlobalSearchHit, ignoreCompany, ignoreLocation, ignoreDate bool) bool {
		if !ignoreCompany && companyFilter != "" {
			if !strings.Contains(strings.ToLower(h.Company), strings.ToLower(companyFilter)) &&
				!(h.Type == "company" && strings.Contains(strings.ToLower(h.Title), strings.ToLower(companyFilter))) {
				return false
			}
		}
		if !ignoreLocation && locationFilter != "" {
			if !strings.Contains(strings.ToLower(h.Location), strings.ToLower(locationFilter)) {
				return false
			}
		}
		if !ignoreDate && !matchesDateWindow(h.Timestamp, dateRange, now) {
			return false
		}
		if connectedOnly && !h.isConnected {
			return false
		}
		if withMessagesOnly && !h.withMessages {
			return false
		}
		if fullOnly && !h.isFull {
			return false
		}
		if myPostsOnly && !h.isMine {
			return false
		}
		return true
	}

	matchesTypeFilter := func(h GlobalSearchHit) bool {
		if len(selectedTypes) == 0 {
			return true
		}
		return selectedTypes[h.Type]
	}

	// Build facets.
	typeCounts := map[string]int{}
	companyCounts := map[string]int{}
	companyLabels := map[string]string{}
	locationCounts := map[string]int{}
	locationLabels := map[string]string{}
	attrCounts := map[string]int{"connected": 0, "with_messages": 0, "full_profile": 0, "my_posts": 0}
	dateCounts := map[string]int{"7d": 0, "30d": 0, "90d": 0, "365d": 0}

	filtered := make([]GlobalSearchHit, 0, len(allHits))
	for _, h := range allHits {
		if matchesNonTypeFilters(h, false, false, false) {
			typeCounts[h.Type]++
		}
		if matchesTypeFilter(h) && matchesNonTypeFilters(h, true, false, false) {
			comp := strings.TrimSpace(h.Company)
			if comp == "" && h.Type == "company" {
				comp = strings.TrimSpace(h.Title)
			}
			if comp != "" && isValidCompanyName(comp) {
				lk := strings.ToLower(comp)
				companyCounts[lk]++
				if companyLabels[lk] == "" {
					companyLabels[lk] = comp
				}
			}
		}
		if matchesTypeFilter(h) && matchesNonTypeFilters(h, false, true, false) {
			loc := strings.TrimSpace(h.Location)
			if loc != "" {
				lk := strings.ToLower(loc)
				locationCounts[lk]++
				if locationLabels[lk] == "" {
					locationLabels[lk] = loc
				}
			}
		}
		if matchesTypeFilter(h) && matchesNonTypeFilters(h, false, false, true) {
			if matchesDateWindow(h.Timestamp, "7d", now) {
				dateCounts["7d"]++
			}
			if matchesDateWindow(h.Timestamp, "30d", now) {
				dateCounts["30d"]++
			}
			if matchesDateWindow(h.Timestamp, "90d", now) {
				dateCounts["90d"]++
			}
			if matchesDateWindow(h.Timestamp, "365d", now) {
				dateCounts["365d"]++
			}
		}

		if !matchesTypeFilter(h) || !matchesNonTypeFilters(h, false, false, false) {
			continue
		}
		if h.isConnected {
			attrCounts["connected"]++
		}
		if h.withMessages {
			attrCounts["with_messages"]++
		}
		if h.isFull {
			attrCounts["full_profile"]++
		}
		if h.isMine {
			attrCounts["my_posts"]++
		}
		filtered = append(filtered, h)
	}

	// Sort filtered hits according to selected ranking mode.
	sort.SliceStable(filtered, func(i, j int) bool {
		a, b := filtered[i], filtered[j]
		switch sortBy {
		case "newest":
			if a.Timestamp != b.Timestamp {
				return a.Timestamp > b.Timestamp
			}
			return a.Score > b.Score
		case "popular":
			if a.Popularity != b.Popularity {
				return a.Popularity > b.Popularity
			}
			return a.Score > b.Score
		default: // relevance
			if math.Abs(a.Score-b.Score) > 0.01 {
				return a.Score > b.Score
			}
			return a.Timestamp > b.Timestamp
		}
	})

	total := len(filtered)
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	pageItems := filtered[offset:end]

	typeOrder := []struct{ val, label string }{
		{"profile", "Profiles"},
		{"company", "Companies"},
		{"message", "Messages"},
		{"post", "Posts"},
		{"comment", "Comments"},
		{"notification", "Notifications"},
		{"catchup", "Catch Up"},
	}
	typeFacets := make([]SearchFacetBucket, 0, len(typeOrder))
	for _, t := range typeOrder {
		typeFacets = append(typeFacets, SearchFacetBucket{
			Value: t.val,
			Label: t.label,
			Count: typeCounts[t.val],
		})
	}

	buildTopBuckets := func(counts map[string]int, labels map[string]string, maxN int) []SearchFacetBucket {
		out := make([]SearchFacetBucket, 0, len(counts))
		for k, cnt := range counts {
			out = append(out, SearchFacetBucket{Value: labels[k], Label: labels[k], Count: cnt})
		}
		sort.Slice(out, func(i, j int) bool {
			if out[i].Count != out[j].Count {
				return out[i].Count > out[j].Count
			}
			return strings.ToLower(out[i].Label) < strings.ToLower(out[j].Label)
		})
		if len(out) > maxN {
			out = out[:maxN]
		}
		return out
	}

	tookMs := time.Since(started).Milliseconds()
	if tookMs < 1 {
		tookMs = 1
	}

	return map[string]any{
		"query":           rawQuery,
		"highlight_terms": pq.HighlightTerms,
		"items":           pageItems,
		"total":           total,
		"limit":           limit,
		"offset":          offset,
		"has_more":        end < total,
		"took_ms":         tookMs,
		"facets": GlobalSearchFacets{
			Types:      typeFacets,
			Companies:  buildTopBuckets(companyCounts, companyLabels, 12),
			Locations:  buildTopBuckets(locationCounts, locationLabels, 10),
			Attributes: attrCounts,
			Dates:      dateCounts,
		},
	}, nil
}

func defaultEmptyTypeFacets() []SearchFacetBucket {
	return []SearchFacetBucket{
		{Value: "profile", Label: "Profiles", Count: 0},
		{Value: "company", Label: "Companies", Count: 0},
		{Value: "message", Label: "Messages", Count: 0},
		{Value: "post", Label: "Posts", Count: 0},
		{Value: "comment", Label: "Comments", Count: 0},
		{Value: "notification", Label: "Notifications", Count: 0},
		{Value: "catchup", Label: "Catch Up", Count: 0},
	}
}

func searchProfileHits(app core.App, pq parsedSearchQuery, now time.Time) []GlobalSearchHit {
	params := dbx.Params{"limit": 120}
	where := sqlLikeTokenClauses([]string{
		"p.full_name", "p.headline", "p.current_company", "p.current_title",
		"p.location", "p.about", "p.industry", "p.notes", "p.public_id",
	}, pq, params, "pr_")
	whereSQL := ""
	if where != "" {
		whereSQL = " WHERE " + where
	}
	var rows []struct {
		ID               string `db:"id"`
		PublicID         string `db:"public_id"`
		ProfileURL       string `db:"profile_url"`
		FullName         string `db:"full_name"`
		Headline         string `db:"headline"`
		CurrentCompany   string `db:"current_company"`
		CurrentTitle     string `db:"current_title"`
		Location         string `db:"location"`
		About            string `db:"about"`
		Notes            string `db:"notes"`
		DetailLevel      string `db:"detail_level"`
		IsConnected      bool   `db:"is_connected"`
		FollowerCount    int    `db:"follower_count"`
		MessagesCount    int    `db:"messages_count"`
		LastEngagementAt string `db:"last_engagement_at"`
		LastSeenAt       string `db:"last_seen_at"`
		AvatarData       string `db:"avatar_data"`
		AvatarURL        string `db:"avatar_url"`
		LatestConvID     string `db:"latest_conv_id"`
	}
	_ = app.DB().NewQuery(`
		SELECT
			p.id,
			COALESCE(p.public_id, '') AS public_id,
			COALESCE(p.profile_url, '') AS profile_url,
			COALESCE(p.full_name, '') AS full_name,
			COALESCE(p.headline, '') AS headline,
			COALESCE(p.current_company, '') AS current_company,
			COALESCE(p.current_title, '') AS current_title,
			COALESCE(p.location, '') AS location,
			COALESCE(p.about, '') AS about,
			COALESCE(p.notes, '') AS notes,
			COALESCE(p.detail_level, 'ref') AS detail_level,
			COALESCE(p.is_connected, 0) AS is_connected,
			CAST(COALESCE(NULLIF(p.follower_count, ''), 0) AS INTEGER) AS follower_count,
			CAST(COALESCE(NULLIF(p.messages_count, ''), 0) AS INTEGER) AS messages_count,
			COALESCE(p.last_engagement_at, '') AS last_engagement_at,
			COALESCE(p.last_seen_at, '') AS last_seen_at,
			COALESCE(p.avatar_data, '') AS avatar_data,
			COALESCE(p.avatar_url, '') AS avatar_url,
			COALESCE((
				SELECT cv.id FROM conversations cv
				WHERE cv.participant_profile_ids_json LIKE '%' || p.id || '%'
				ORDER BY COALESCE(NULLIF(cv.last_message_at, ''), cv.last_seen_at) DESC LIMIT 1
			), '') AS latest_conv_id
		FROM profiles p` + whereSQL + `
		ORDER BY COALESCE(p.is_connected, 0) DESC, CAST(COALESCE(NULLIF(p.messages_count, ''), 0) AS INTEGER) DESC, p.last_seen_at DESC
		LIMIT {:limit}
	`).Bind(params).All(&rows)

	hits := make([]GlobalSearchHit, 0, len(rows))
	for _, r := range rows {
		title := strings.TrimSpace(r.FullName)
		if title == "" {
			title = r.PublicID
		}
		if title == "" {
			continue
		}
		score, ok, matchedFields := scoreTextFields(pq, []scoredField{
			{Name: "name", Text: title, Weight: 2.2},
			{Name: "headline", Text: r.Headline, Weight: 1.4},
			{Name: "company", Text: r.CurrentCompany, Weight: 1.5},
			{Name: "title", Text: r.CurrentTitle, Weight: 1.2},
			{Name: "location", Text: r.Location, Weight: 1.0},
			{Name: "about", Text: r.About, Weight: 0.9},
			{Name: "notes", Text: r.Notes, Weight: 1.3},
			{Name: "slug", Text: r.PublicID, Weight: 0.8},
		})
		if !ok {
			continue
		}
		if r.IsConnected {
			score += 14
		}
		if strings.EqualFold(r.DetailLevel, "full") {
			score += 8
		}
		if r.MessagesCount > 0 {
			score += math.Log1p(float64(r.MessagesCount)) * 5.0
		}
		if r.FollowerCount > 0 {
			score += math.Log1p(float64(r.FollowerCount)) * 1.4
		}
		ts := r.LastEngagementAt
		if ts == "" {
			ts = r.LastSeenAt
		}
		score += recencyScoreBoost(ts, now)

		// Pick the most informative snippet field (prefer matched About/Notes, else Headline).
		snippetSrc := r.Headline
		for _, mf := range matchedFields {
			if mf == "notes" && r.Notes != "" {
				snippetSrc = r.Notes
				break
			}
			if mf == "about" && r.About != "" {
				snippetSrc = r.About
				break
			}
		}
		if snippetSrc == "" {
			snippetSrc = r.About
		}

		badges := []string{}
		if r.IsConnected {
			badges = append(badges, "1st")
		}
		if r.DetailLevel != "" {
			badges = append(badges, strings.ToUpper(r.DetailLevel))
		}
		if r.MessagesCount > 0 {
			badges = append(badges, itoa(r.MessagesCount)+" msgs")
		}

		hits = append(hits, GlobalSearchHit{
			ID:             r.ID,
			Type:           "profile",
			Title:          title,
			Subtitle:       strings.TrimSpace(r.Headline),
			Snippet:        buildCenteredSnippet(snippetSrc, pq.HighlightTerms, 220),
			MatchedFields:  matchedFields,
			Score:          math.Round(score*10) / 10,
			Timestamp:      ts,
			Popularity:     r.MessagesCount*20 + r.FollowerCount/100,
			AvatarData:     r.AvatarData,
			AvatarURL:      r.AvatarURL,
			Company:        strings.TrimSpace(r.CurrentCompany),
			Location:       strings.TrimSpace(r.Location),
			ProfileID:      r.ID,
			ConversationID: r.LatestConvID,
			LinkedInURL:    r.ProfileURL,
			PulseHref:      "#/profiles/" + r.ID,
			Badges:         badges,
			isConnected:    r.IsConnected,
			withMessages:   r.MessagesCount > 0,
			isFull:         strings.EqualFold(r.DetailLevel, "full"),
		})
	}
	return hits
}

func searchOrganizationHits(app core.App, pq parsedSearchQuery, now time.Time) []GlobalSearchHit {
	params := dbx.Params{"limit": 80}
	where := sqlLikeTokenClauses([]string{"o.name", "o.industry", "o.tagline", "o.website", "o.slug"}, pq, params, "org_")
	whereSQL := ""
	if where != "" {
		whereSQL = " WHERE " + where
	}
	var rows []struct {
		ID           string `db:"id"`
		Name         string `db:"name"`
		Slug         string `db:"slug"`
		Industry     string `db:"industry"`
		Tagline      string `db:"tagline"`
		Website      string `db:"website"`
		OrgURL       string `db:"org_url"`
		LogoData     string `db:"logo_data"`
		LastSeenAt   string `db:"last_seen_at"`
		PeopleCount  int    `db:"people_count"`
		CurrentCount int    `db:"current_count"`
		ConnCount    int    `db:"conn_count"`
	}
	_ = app.DB().NewQuery(`
		SELECT
			o.id,
			COALESCE(o.name, '') AS name,
			COALESCE(o.slug, '') AS slug,
			COALESCE(o.industry, '') AS industry,
			COALESCE(o.tagline, '') AS tagline,
			COALESCE(o.website, '') AS website,
			COALESCE(o.org_url, '') AS org_url,
			COALESCE(o.logo_data, '') AS logo_data,
			COALESCE(o.last_seen_at, '') AS last_seen_at,
			(SELECT COUNT(DISTINCT pe.profile_id) FROM profile_experiences pe WHERE pe.organization_id = o.id) AS people_count,
			(SELECT COUNT(DISTINCT pe.profile_id) FROM profile_experiences pe WHERE pe.organization_id = o.id AND COALESCE(pe.is_current, 0) = 1) AS current_count,
			(SELECT COUNT(DISTINCT pe.profile_id) FROM profile_experiences pe JOIN profiles p ON p.id = pe.profile_id WHERE pe.organization_id = o.id AND COALESCE(p.is_connected, 0) = 1) AS conn_count
		FROM organizations o` + whereSQL + `
		ORDER BY people_count DESC, o.last_seen_at DESC
		LIMIT {:limit}
	`).Bind(params).All(&rows)

	hits := make([]GlobalSearchHit, 0, len(rows))
	for _, r := range rows {
		if strings.TrimSpace(r.Name) == "" {
			continue
		}
		score, ok, matchedFields := scoreTextFields(pq, []scoredField{
			{Name: "name", Text: r.Name, Weight: 2.3},
			{Name: "industry", Text: r.Industry, Weight: 1.4},
			{Name: "tagline", Text: r.Tagline, Weight: 1.1},
			{Name: "website", Text: r.Website, Weight: 1.0},
			{Name: "slug", Text: r.Slug, Weight: 0.9},
		})
		if !ok {
			continue
		}
		score += math.Log1p(float64(r.PeopleCount)) * 8.0
		score += math.Log1p(float64(r.ConnCount)) * 5.0
		score += recencyScoreBoost(r.LastSeenAt, now)

		badges := []string{}
		if r.PeopleCount > 0 {
			badges = append(badges, itoa(r.PeopleCount)+" people")
		}
		if r.ConnCount > 0 {
			badges = append(badges, itoa(r.ConnCount)+" 1st")
		}
		if r.Industry != "" {
			badges = append(badges, r.Industry)
		}

		hits = append(hits, GlobalSearchHit{
			ID:            r.ID,
			Type:          "company",
			Title:         r.Name,
			Subtitle:      r.Industry,
			Snippet:       buildCenteredSnippet(r.Tagline, pq.HighlightTerms, 220),
			MatchedFields: matchedFields,
			Score:         math.Round(score*10) / 10,
			Timestamp:     r.LastSeenAt,
			Popularity:    r.PeopleCount*25 + r.ConnCount*15,
			LogoData:      r.LogoData,
			Company:       r.Name,
			OrgID:         r.ID,
			LinkedInURL:   r.OrgURL,
			PulseHref:     "#/companies/" + r.ID,
			Badges:        badges,
			isConnected:   r.ConnCount > 0,
		})
	}
	return hits
}

func searchMessageHits(app core.App, pq parsedSearchQuery, now time.Time) []GlobalSearchHit {
	params := dbx.Params{"limit": 120}
	where := sqlLikeTokenClauses([]string{"m.body", "m.sender_name", "cv.title", "cv.participant_names"}, pq, params, "msg_")
	whereSQL := ""
	if where != "" {
		whereSQL = " WHERE " + where
	}
	var rows []struct {
		ID               string `db:"id"`
		ConversationID   string `db:"conversation_id"`
		SenderProfileID  string `db:"sender_profile_id"`
		SenderName       string `db:"sender_name"`
		Body             string `db:"body"`
		SentAt           string `db:"sent_at"`
		LastSeenAt       string `db:"last_seen_at"`
		IsFromMe         bool   `db:"is_from_me"`
		ConvTitle        string `db:"conv_title"`
		ConvParticipants string `db:"conv_participants"`
		SenderAvatar     string `db:"sender_avatar"`
		SenderCompany    string `db:"sender_company"`
		SenderLocation   string `db:"sender_location"`
		SenderConnected  bool   `db:"sender_connected"`
	}
	_ = app.DB().NewQuery(`
		SELECT
			m.id,
			COALESCE(m.conversation_id, '') AS conversation_id,
			COALESCE(m.sender_profile_id, '') AS sender_profile_id,
			COALESCE(m.sender_name, '') AS sender_name,
			COALESCE(m.body, '') AS body,
			COALESCE(m.sent_at, '') AS sent_at,
			COALESCE(m.last_seen_at, '') AS last_seen_at,
			COALESCE(m.is_from_me, 0) AS is_from_me,
			COALESCE(cv.title, '') AS conv_title,
			COALESCE(cv.participant_names, '') AS conv_participants,
			COALESCE(p.avatar_data, '') AS sender_avatar,
			COALESCE(p.current_company, '') AS sender_company,
			COALESCE(p.location, '') AS sender_location,
			COALESCE(p.is_connected, 0) AS sender_connected
		FROM messages m
		LEFT JOIN conversations cv ON cv.id = m.conversation_id
		LEFT JOIN profiles p ON p.id = m.sender_profile_id` + whereSQL + `
		ORDER BY COALESCE(NULLIF(m.sent_at, ''), m.last_seen_at) DESC
		LIMIT {:limit}
	`).Bind(params).All(&rows)

	hits := make([]GlobalSearchHit, 0, len(rows))
	for _, r := range rows {
		if strings.TrimSpace(r.Body) == "" {
			continue
		}
		chatTitle := strings.TrimSpace(r.ConvTitle)
		if chatTitle == "" {
			chatTitle = strings.TrimSpace(r.ConvParticipants)
		}
		if chatTitle == "" {
			chatTitle = strings.TrimSpace(r.SenderName)
		}
		score, ok, matchedFields := scoreTextFields(pq, []scoredField{
			{Name: "body", Text: r.Body, Weight: 1.8},
			{Name: "sender", Text: r.SenderName, Weight: 1.3},
			{Name: "chat", Text: chatTitle, Weight: 1.2},
		})
		if !ok {
			continue
		}
		ts := r.SentAt
		if ts == "" {
			ts = r.LastSeenAt
		}
		score += recencyScoreBoost(ts, now) + 6.0

		href := "#/messages"
		if r.ConversationID != "" {
			href = "#/messages/" + r.ConversationID + "?msg=" + r.ID
		}
		badges := []string{"Message"}
		if r.IsFromMe {
			badges = append(badges, "Sent by you")
		}

		hits = append(hits, GlobalSearchHit{
			ID:             r.ID,
			Type:           "message",
			Title:          chatTitle,
			Subtitle:       r.SenderName,
			Snippet:        buildCenteredSnippet(r.Body, pq.HighlightTerms, 230),
			MatchedFields:  matchedFields,
			Score:          math.Round(score*10) / 10,
			Timestamp:      ts,
			Popularity:     10,
			AvatarData:     r.SenderAvatar,
			Company:        strings.TrimSpace(r.SenderCompany),
			Location:       strings.TrimSpace(r.SenderLocation),
			ProfileID:      r.SenderProfileID,
			ConversationID: r.ConversationID,
			PulseHref:      href,
			Badges:         badges,
			isConnected:    r.SenderConnected,
			withMessages:   true,
		})
	}
	return hits
}

func searchPostHits(app core.App, pq parsedSearchQuery, now time.Time) []GlobalSearchHit {
	params := dbx.Params{"limit": 90}
	where := sqlLikeTokenClauses([]string{"po.text", "po.author_name", "po.url"}, pq, params, "po_")
	whereSQL := ""
	if where != "" {
		whereSQL = " WHERE " + where
	}
	var rows []struct {
		ID               string `db:"id"`
		AuthorProfileID  string `db:"author_profile_id"`
		AuthorOrgID      string `db:"author_org_id"`
		AuthorName       string `db:"author_name"`
		Text             string `db:"text"`
		URL              string `db:"url"`
		PublishedAt      string `db:"published_at"`
		LastSeenAt       string `db:"last_seen_at"`
		ReactionsCount   int    `db:"reactions_count"`
		CommentsCount    int    `db:"comments_count"`
		ImpressionsCount int    `db:"impressions_count"`
		IsMine           bool   `db:"is_mine"`
		AuthorAvatar     string `db:"author_avatar"`
		AuthorCompany    string `db:"author_company"`
		AuthorLocation   string `db:"author_location"`
		AuthorConnected  bool   `db:"author_connected"`
		TrackedID        string `db:"tracked_id"`
	}
	_ = app.DB().NewQuery(`
		SELECT
			po.id,
			COALESCE(po.author_profile_id, '') AS author_profile_id,
			COALESCE(po.author_org_id, '') AS author_org_id,
			COALESCE(po.author_name, '') AS author_name,
			COALESCE(po.text, '') AS text,
			COALESCE(po.url, '') AS url,
			COALESCE(po.published_at, '') AS published_at,
			COALESCE(po.last_seen_at, '') AS last_seen_at,
			CAST(COALESCE(NULLIF(po.reactions_count, ''), 0) AS INTEGER) AS reactions_count,
			CAST(COALESCE(NULLIF(po.comments_count, ''), 0) AS INTEGER) AS comments_count,
			CAST(COALESCE(NULLIF(po.impressions_count, ''), 0) AS INTEGER) AS impressions_count,
			COALESCE(po.is_mine, 0) AS is_mine,
			COALESCE(p.avatar_data, '') AS author_avatar,
			COALESCE(p.current_company, '') AS author_company,
			COALESCE(p.location, '') AS author_location,
			COALESCE(p.is_connected, 0) AS author_connected,
			COALESCE((SELECT tp.id FROM tracked_posts tp WHERE tp.post_id = po.id LIMIT 1), '') AS tracked_id
		FROM posts po
		LEFT JOIN profiles p ON p.id = po.author_profile_id` + whereSQL + `
		ORDER BY COALESCE(NULLIF(po.published_at, ''), po.last_seen_at) DESC
		LIMIT {:limit}
	`).Bind(params).All(&rows)

	hits := make([]GlobalSearchHit, 0, len(rows))
	for _, r := range rows {
		if strings.TrimSpace(r.Text) == "" && strings.TrimSpace(r.AuthorName) == "" {
			continue
		}
		score, ok, matchedFields := scoreTextFields(pq, []scoredField{
			{Name: "text", Text: r.Text, Weight: 1.7},
			{Name: "author", Text: r.AuthorName, Weight: 1.4},
			{Name: "url", Text: r.URL, Weight: 0.7},
		})
		if !ok {
			continue
		}
		eng := r.ReactionsCount + r.CommentsCount*2
		score += math.Log1p(float64(eng)) * 4.0
		if r.IsMine {
			score += 8
		}
		ts := r.PublishedAt
		if ts == "" {
			ts = r.LastSeenAt
		}
		score += recencyScoreBoost(ts, now)

		href := "#/posts"
		if r.TrackedID != "" {
			href = "#/tracked/" + r.TrackedID
		} else if r.IsMine {
			href = "#/my-posts"
		}
		badges := []string{}
		if r.IsMine {
			badges = append(badges, "My post")
		}
		if r.TrackedID != "" {
			badges = append(badges, "Tracked")
		}
		if r.ReactionsCount > 0 {
			badges = append(badges, itoa(r.ReactionsCount)+" reactions")
		}
		if r.CommentsCount > 0 {
			badges = append(badges, itoa(r.CommentsCount)+" comments")
		}

		title := strings.TrimSpace(r.AuthorName)
		if title == "" {
			title = "LinkedIn Post"
		}
		hits = append(hits, GlobalSearchHit{
			ID:            r.ID,
			Type:          "post",
			Title:         title,
			Subtitle:      r.AuthorCompany,
			Snippet:       buildCenteredSnippet(r.Text, pq.HighlightTerms, 240),
			MatchedFields: matchedFields,
			Score:         math.Round(score*10) / 10,
			Timestamp:     ts,
			Popularity:    eng + r.ImpressionsCount/100,
			AvatarData:    r.AuthorAvatar,
			Company:       strings.TrimSpace(r.AuthorCompany),
			Location:      strings.TrimSpace(r.AuthorLocation),
			ProfileID:     r.AuthorProfileID,
			OrgID:         r.AuthorOrgID,
			PostID:        r.ID,
			TrackedID:     r.TrackedID,
			LinkedInURL:   r.URL,
			PulseHref:     href,
			Badges:        badges,
			isConnected:   r.AuthorConnected,
			isMine:        r.IsMine,
		})
	}
	return hits
}

func searchCommentHits(app core.App, pq parsedSearchQuery, now time.Time) []GlobalSearchHit {
	params := dbx.Params{"limit": 80}
	where := sqlLikeTokenClauses([]string{"cm.text", "cm.author_name"}, pq, params, "cm_")
	whereSQL := ""
	if where != "" {
		whereSQL = " WHERE " + where
	}
	var rows []struct {
		ID              string `db:"id"`
		PostID          string `db:"post_id"`
		AuthorProfileID string `db:"author_profile_id"`
		AuthorName      string `db:"author_name"`
		Text            string `db:"text"`
		PublishedAt     string `db:"published_at"`
		LastSeenAt      string `db:"last_seen_at"`
		ReactionsCount  int    `db:"reactions_count"`
		AuthorAvatar    string `db:"author_avatar"`
		AuthorCompany   string `db:"author_company"`
		AuthorLocation  string `db:"author_location"`
		AuthorConnected bool   `db:"author_connected"`
		TrackedID       string `db:"tracked_id"`
		PostURL         string `db:"post_url"`
	}
	_ = app.DB().NewQuery(`
		SELECT
			cm.id,
			COALESCE(cm.post_id, '') AS post_id,
			COALESCE(cm.author_profile_id, '') AS author_profile_id,
			COALESCE(cm.author_name, '') AS author_name,
			COALESCE(cm.text, '') AS text,
			COALESCE(cm.published_at, '') AS published_at,
			COALESCE(cm.last_seen_at, '') AS last_seen_at,
			CAST(COALESCE(NULLIF(cm.reactions_count, ''), 0) AS INTEGER) AS reactions_count,
			COALESCE(p.avatar_data, '') AS author_avatar,
			COALESCE(p.current_company, '') AS author_company,
			COALESCE(p.location, '') AS author_location,
			COALESCE(p.is_connected, 0) AS author_connected,
			COALESCE((SELECT tp.id FROM tracked_posts tp WHERE tp.post_id = cm.post_id LIMIT 1), '') AS tracked_id,
			COALESCE(po.url, '') AS post_url
		FROM comments cm
		LEFT JOIN profiles p ON p.id = cm.author_profile_id
		LEFT JOIN posts po ON po.id = cm.post_id` + whereSQL + `
		ORDER BY COALESCE(NULLIF(cm.published_at, ''), cm.last_seen_at) DESC
		LIMIT {:limit}
	`).Bind(params).All(&rows)

	hits := make([]GlobalSearchHit, 0, len(rows))
	for _, r := range rows {
		if strings.TrimSpace(r.Text) == "" {
			continue
		}
		score, ok, matchedFields := scoreTextFields(pq, []scoredField{
			{Name: "comment", Text: r.Text, Weight: 1.6},
			{Name: "author", Text: r.AuthorName, Weight: 1.3},
		})
		if !ok {
			continue
		}
		ts := r.PublishedAt
		if ts == "" {
			ts = r.LastSeenAt
		}
		score += math.Log1p(float64(r.ReactionsCount))*3.0 + recencyScoreBoost(ts, now)

		href := "#/posts"
		if r.TrackedID != "" {
			href = "#/tracked/" + r.TrackedID + "?comment=" + r.ID
		} else if r.AuthorProfileID != "" {
			href = "#/profiles/" + r.AuthorProfileID
		}
		badges := []string{"Comment"}
		if r.ReactionsCount > 0 {
			badges = append(badges, itoa(r.ReactionsCount)+" reactions")
		}

		hits = append(hits, GlobalSearchHit{
			ID:            r.ID,
			Type:          "comment",
			Title:         r.AuthorName,
			Subtitle:      r.AuthorCompany,
			Snippet:       buildCenteredSnippet(r.Text, pq.HighlightTerms, 230),
			MatchedFields: matchedFields,
			Score:         math.Round(score*10) / 10,
			Timestamp:     ts,
			Popularity:    r.ReactionsCount * 5,
			AvatarData:    r.AuthorAvatar,
			Company:       strings.TrimSpace(r.AuthorCompany),
			Location:      strings.TrimSpace(r.AuthorLocation),
			ProfileID:     r.AuthorProfileID,
			PostID:        r.PostID,
			TrackedID:     r.TrackedID,
			LinkedInURL:   r.PostURL,
			PulseHref:     href,
			Badges:        badges,
			isConnected:   r.AuthorConnected,
		})
	}
	return hits
}

func searchNotificationHits(app core.App, pq parsedSearchQuery, now time.Time) []GlobalSearchHit {
	params := dbx.Params{"limit": 60}
	where := sqlLikeTokenClauses([]string{"n.text", "n.actor_name", "n.kind"}, pq, params, "nf_")
	whereSQL := ""
	if where != "" {
		whereSQL = " WHERE " + where
	}
	var rows []struct {
		ID             string `db:"id"`
		Kind           string `db:"kind"`
		ActorProfileID string `db:"actor_profile_id"`
		ActorName      string `db:"actor_name"`
		Text           string `db:"text"`
		TargetURL      string `db:"target_url"`
		OccurredAt     string `db:"occurred_at"`
		LastSeenAt     string `db:"last_seen_at"`
		ActorAvatar    string `db:"actor_avatar"`
		ActorCompany   string `db:"actor_company"`
		ActorLocation  string `db:"actor_location"`
		ActorConnected bool   `db:"actor_connected"`
	}
	_ = app.DB().NewQuery(`
		SELECT
			n.id,
			COALESCE(n.kind, '') AS kind,
			COALESCE(n.actor_profile_id, '') AS actor_profile_id,
			COALESCE(n.actor_name, '') AS actor_name,
			COALESCE(n.text, '') AS text,
			COALESCE(n.target_url, '') AS target_url,
			COALESCE(n.occurred_at, '') AS occurred_at,
			COALESCE(n.last_seen_at, '') AS last_seen_at,
			COALESCE(p.avatar_data, '') AS actor_avatar,
			COALESCE(p.current_company, '') AS actor_company,
			COALESCE(p.location, '') AS actor_location,
			COALESCE(p.is_connected, 0) AS actor_connected
		FROM notifications n
		LEFT JOIN profiles p ON p.id = n.actor_profile_id` + whereSQL + `
		ORDER BY COALESCE(NULLIF(n.occurred_at, ''), n.last_seen_at) DESC
		LIMIT {:limit}
	`).Bind(params).All(&rows)

	hits := make([]GlobalSearchHit, 0, len(rows))
	for _, r := range rows {
		if strings.TrimSpace(r.Text) == "" {
			continue
		}
		score, ok, matchedFields := scoreTextFields(pq, []scoredField{
			{Name: "text", Text: r.Text, Weight: 1.4},
			{Name: "actor", Text: r.ActorName, Weight: 1.3},
			{Name: "kind", Text: r.Kind, Weight: 0.8},
		})
		if !ok {
			continue
		}
		ts := r.OccurredAt
		if ts == "" {
			ts = r.LastSeenAt
		}
		score += recencyScoreBoost(ts, now)

		title := strings.TrimSpace(r.ActorName)
		if title == "" {
			title = "LinkedIn Notification"
		}
		href := "#/notifications"
		if r.ActorProfileID != "" {
			href = "#/profiles/" + r.ActorProfileID
		}
		hits = append(hits, GlobalSearchHit{
			ID:            r.ID,
			Type:          "notification",
			Title:         title,
			Subtitle:      r.Kind,
			Snippet:       buildCenteredSnippet(r.Text, pq.HighlightTerms, 220),
			MatchedFields: matchedFields,
			Score:         math.Round(score*10) / 10,
			Timestamp:     ts,
			AvatarData:    r.ActorAvatar,
			Company:       strings.TrimSpace(r.ActorCompany),
			Location:      strings.TrimSpace(r.ActorLocation),
			ProfileID:     r.ActorProfileID,
			LinkedInURL:   r.TargetURL,
			PulseHref:     href,
			Badges:        []string{"Notification"},
			isConnected:   r.ActorConnected,
		})
	}
	return hits
}

func searchCatchupHits(app core.App, pq parsedSearchQuery, now time.Time) []GlobalSearchHit {
	if _, err := app.FindCollectionByNameOrId("catchup_events"); err != nil {
		return nil
	}
	params := dbx.Params{"limit": 60}
	where := sqlLikeTokenClauses([]string{"ce.person_name", "ce.headline", "ce.company_name", "ce.suggested_message", "ce.category"}, pq, params, "cu_")
	whereSQL := ""
	if where != "" {
		whereSQL = " WHERE " + where
	}
	var rows []struct {
		ID               string `db:"id"`
		ProfileID        string `db:"profile_id"`
		OrganizationID   string `db:"organization_id"`
		PersonName       string `db:"person_name"`
		Category         string `db:"category"`
		Headline         string `db:"headline"`
		CompanyName      string `db:"company_name"`
		SuggestedMessage string `db:"suggested_message"`
		EventDate        string `db:"event_date"`
		LastSeenAt       string `db:"last_seen_at"`
		PersonAvatar     string `db:"person_avatar"`
		PersonLocation   string `db:"person_location"`
		PersonProfileURL string `db:"person_profile_url"`
		MessagesCount    int    `db:"messages_count"`
	}
	_ = app.DB().NewQuery(`
		SELECT
			ce.id,
			COALESCE(ce.profile_id, '') AS profile_id,
			COALESCE(ce.organization_id, '') AS organization_id,
			COALESCE(ce.person_name, '') AS person_name,
			COALESCE(ce.category, '') AS category,
			COALESCE(ce.headline, '') AS headline,
			COALESCE(ce.company_name, '') AS company_name,
			COALESCE(ce.suggested_message, '') AS suggested_message,
			COALESCE(ce.event_date, '') AS event_date,
			COALESCE(ce.last_seen_at, '') AS last_seen_at,
			COALESCE(p.avatar_data, '') AS person_avatar,
			COALESCE(p.location, '') AS person_location,
			COALESCE(NULLIF(p.profile_url, ''), COALESCE(ce.person_profile_url, '')) AS person_profile_url,
			CAST(COALESCE(NULLIF(p.messages_count, ''), 0) AS INTEGER) AS messages_count
		FROM catchup_events ce
		LEFT JOIN profiles p ON p.id = ce.profile_id` + whereSQL + `
		ORDER BY COALESCE(NULLIF(ce.event_date, ''), ce.last_seen_at) DESC
		LIMIT {:limit}
	`).Bind(params).All(&rows)

	hits := make([]GlobalSearchHit, 0, len(rows))
	for _, r := range rows {
		score, ok, matchedFields := scoreTextFields(pq, []scoredField{
			{Name: "person", Text: r.PersonName, Weight: 1.8},
			{Name: "milestone", Text: r.Headline, Weight: 1.6},
			{Name: "company", Text: r.CompanyName, Weight: 1.4},
			{Name: "message", Text: r.SuggestedMessage, Weight: 1.0},
		})
		if !ok {
			continue
		}
		ts := r.EventDate
		if ts == "" {
			ts = r.LastSeenAt
		}
		score += recencyScoreBoost(ts, now) + 4.0

		hits = append(hits, GlobalSearchHit{
			ID:            r.ID,
			Type:          "catchup",
			Title:         r.PersonName,
			Subtitle:      r.Headline,
			Snippet:       r.SuggestedMessage,
			MatchedFields: matchedFields,
			Score:         math.Round(score*10) / 10,
			Timestamp:     ts,
			AvatarData:    r.PersonAvatar,
			Company:       strings.TrimSpace(r.CompanyName),
			Location:      strings.TrimSpace(r.PersonLocation),
			ProfileID:     r.ProfileID,
			OrgID:         r.OrganizationID,
			LinkedInURL:   r.PersonProfileURL,
			PulseHref:     "#/catch-up",
			Badges:        []string{"Catch Up", strings.ReplaceAll(r.Category, "_", " ")},
			isConnected:   true,
			withMessages:  r.MessagesCount > 0,
		})
	}
	return hits
}
