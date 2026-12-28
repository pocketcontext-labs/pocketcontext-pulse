package pulseruntime

import (
	"net/url"
	"path"
	"sort"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// EnrichmentKind identifies one category of missing LinkedIn content eligible
// for opt-in browser Autopilot visits.
type EnrichmentKind string

const (
	EnrichmentKindProfiles      EnrichmentKind = "profiles"
	EnrichmentKindConversations EnrichmentKind = "conversations"
	EnrichmentKindPosts         EnrichmentKind = "posts"
	EnrichmentKindOrganizations EnrichmentKind = "organizations"
	EnrichmentKindFollows       EnrichmentKind = "follows"
)

const (
	LinkedInFollowersURL = "https://www.linkedin.com/mynetwork/network-manager/people-follow/followers/"
	LinkedInFollowingURL = "https://www.linkedin.com/mynetwork/network-manager/people-follow/following/"
)

// EnrichmentItem is a minimal, PII-free navigation target returned by
// GET /api/ingest/enrichment-queue for the Chrome extension Autopilot.
type EnrichmentItem struct {
	Key      string         `json:"key"`
	Kind     EnrichmentKind `json:"kind"`
	URL      string         `json:"url"`
	Priority int            `json:"priority"`
}

// EnrichmentQueueResponse summarizes pending enrichment items and per-kind totals.
type EnrichmentQueueResponse struct {
	Items  []EnrichmentItem `json:"items"`
	Counts map[string]int   `json:"counts"`
}

type enrichmentCandidate struct {
	item   EnrichmentItem
	sortAt string
}

// ParseEnrichmentKinds parses a comma-separated kinds query param.
// An empty input selects all four supported kinds.
func ParseEnrichmentKinds(raw string) map[EnrichmentKind]bool {
	all := map[EnrichmentKind]bool{
		EnrichmentKindProfiles:      true,
		EnrichmentKindConversations: true,
		EnrichmentKindPosts:         true,
		EnrichmentKindOrganizations: true,
		EnrichmentKindFollows:       true,
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return all
	}
	out := map[EnrichmentKind]bool{}
	for _, part := range strings.Split(trimmed, ",") {
		switch EnrichmentKind(strings.ToLower(strings.TrimSpace(part))) {
		case EnrichmentKindProfiles:
			out[EnrichmentKindProfiles] = true
		case EnrichmentKindConversations:
			out[EnrichmentKindConversations] = true
		case EnrichmentKindPosts:
			out[EnrichmentKindPosts] = true
		case EnrichmentKindOrganizations:
			out[EnrichmentKindOrganizations] = true
		case EnrichmentKindFollows:
			out[EnrichmentKindFollows] = true
		}
	}
	return out
}

// BuildEnrichmentQueue queries SQLite for incomplete entities across the
// selected kinds, returns only safe canonical https://www.linkedin.com/... URLs
// (never private text, emails, or notes), ordered by priority and recency.
func BuildEnrichmentQueue(app core.App, kinds map[EnrichmentKind]bool, limit int) (*EnrichmentQueueResponse, error) {
	return BuildEnrichmentQueueWithOptions(app, kinds, limit, false)
}

// BuildEnrichmentQueueWithOptions is like BuildEnrichmentQueue, with an optional
// flag to include FULL profiles that still lack a stored avatar_data image.
func BuildEnrichmentQueueWithOptions(app core.App, kinds map[EnrichmentKind]bool, limit int, includeMissingAvatars bool) (*EnrichmentQueueResponse, error) {
	if limit <= 0 {
		limit = 25
	}
	if limit > 100 {
		limit = 100
	}
	if len(kinds) == 0 {
		return &EnrichmentQueueResponse{
			Items: []EnrichmentItem{},
			Counts: map[string]int{
				string(EnrichmentKindProfiles):      0,
				string(EnrichmentKindConversations): 0,
				string(EnrichmentKindPosts):         0,
				string(EnrichmentKindOrganizations): 0,
				string(EnrichmentKindFollows):       0,
			},
		}, nil
	}

	profiles, err := collectProfileEnrichmentsWithOptions(app, includeMissingAvatars)
	if err != nil {
		return nil, err
	}
	conversations, err := collectConversationEnrichments(app)
	if err != nil {
		return nil, err
	}
	posts, err := collectPostEnrichments(app)
	if err != nil {
		return nil, err
	}
	orgs, err := collectOrganizationEnrichmentsWithOptions(app, includeMissingAvatars)
	if err != nil {
		return nil, err
	}
	follows, err := collectFollowEnrichments(app)
	if err != nil {
		return nil, err
	}

	counts := map[string]int{
		string(EnrichmentKindProfiles):      len(profiles),
		string(EnrichmentKindConversations): len(conversations),
		string(EnrichmentKindPosts):         len(posts),
		string(EnrichmentKindOrganizations): len(orgs),
		string(EnrichmentKindFollows):       len(follows),
	}

	var combined []enrichmentCandidate
	if kinds[EnrichmentKindProfiles] {
		combined = append(combined, profiles...)
	}
	if kinds[EnrichmentKindConversations] {
		combined = append(combined, conversations...)
	}
	if kinds[EnrichmentKindPosts] {
		combined = append(combined, posts...)
	}
	if kinds[EnrichmentKindOrganizations] {
		combined = append(combined, orgs...)
	}
	if kinds[EnrichmentKindFollows] {
		combined = append(combined, follows...)
	}

	sort.Slice(combined, func(i, j int) bool {
		if combined[i].item.Priority != combined[j].item.Priority {
			return combined[i].item.Priority > combined[j].item.Priority
		}
		if combined[i].sortAt != combined[j].sortAt {
			return combined[i].sortAt > combined[j].sortAt
		}
		return combined[i].item.Key < combined[j].item.Key
	})

	items := make([]EnrichmentItem, 0, min(limit, len(combined)))
	seenURLs := map[string]bool{}
	for _, cand := range combined {
		if seenURLs[cand.item.URL] {
			continue
		}
		seenURLs[cand.item.URL] = true
		items = append(items, cand.item)
		if len(items) >= limit {
			break
		}
	}

	return &EnrichmentQueueResponse{
		Items:  items,
		Counts: counts,
	}, nil
}

var reservedProfileSlugs = map[string]bool{
	"me":              true,
	"unavailable":     true,
	"unknown":         true,
	"null":            true,
	"undefined":       true,
	"404":             true,
	"edit":            true,
	"details":         true,
	"overlay":         true,
	"recent-activity": true,
	"<redacted>":      true,
}

var reservedOrgSlugs = map[string]bool{
	"unavailable": true,
	"unknown":     true,
	"null":        true,
	"undefined":   true,
	"404":         true,
	"setup":       true,
	"new":         true,
}

func collectProfileEnrichmentsWithOptions(app core.App, includeMissingAvatars bool) ([]enrichmentCandidate, error) {
	var rows []struct {
		ID                string `db:"id"`
		MemberURN         string `db:"member_urn"`
		PublicID          string `db:"public_id"`
		ProfileURL        string `db:"profile_url"`
		DetailLevel       string `db:"detail_level"`
		HasAvatarData     int    `db:"has_avatar_data"`
		HasCompany        int    `db:"has_company"`
		ExperiencesSynced int    `db:"experiences_synced"`
		LastSeenAt        string `db:"last_seen_at"`
		TrackedComment    int    `db:"tracked_comment"`
		HasRelation       int    `db:"has_relation"`
	}
	detailClause := `(lower(COALESCE(p.detail_level, '')) != 'full'
		OR (
			TRIM(COALESCE(p.experiences_synced_at, '')) = ''
			AND (
				TRIM(COALESCE(p.current_company, '')) != ''
				OR EXISTS (SELECT 1 FROM connections c WHERE c.profile_id = p.id)
				OR EXISTS (SELECT 1 FROM messages m WHERE m.sender_profile_id = p.id)
				OR EXISTS (
					SELECT 1 FROM comments cm
					JOIN tracked_posts tp ON tp.post_id = cm.post_id
					WHERE cm.author_profile_id = p.id
					  AND COALESCE(tp.priority_enrich, 0) = 1
					  AND COALESCE(tp.status, 'active') = 'active'
				)
			)
		))`
	if includeMissingAvatars {
		detailClause = `(lower(COALESCE(p.detail_level, '')) != 'full'
			OR TRIM(COALESCE(p.avatar_data, '')) = ''
			OR TRIM(COALESCE(p.experiences_synced_at, '')) = '')`
	}
	sql := `SELECT p.id,
		COALESCE(p.member_urn, '') AS member_urn,
		COALESCE(p.public_id, '') AS public_id,
		COALESCE(p.profile_url, '') AS profile_url,
		COALESCE(p.detail_level, '') AS detail_level,
		CASE WHEN TRIM(COALESCE(p.avatar_data, '')) != '' THEN 1 ELSE 0 END AS has_avatar_data,
		CASE WHEN TRIM(COALESCE(p.current_company, '')) != '' THEN 1 ELSE 0 END AS has_company,
		CASE WHEN TRIM(COALESCE(p.experiences_synced_at, '')) != '' THEN 1 ELSE 0 END AS experiences_synced,
		COALESCE(p.last_seen_at, '') AS last_seen_at,
		CASE WHEN EXISTS (
			SELECT 1 FROM comments cm
			JOIN tracked_posts tp ON tp.post_id = cm.post_id
			WHERE cm.author_profile_id = p.id
			  AND COALESCE(tp.priority_enrich, 0) = 1
			  AND COALESCE(tp.status, 'active') = 'active'
		) THEN 1 ELSE 0 END AS tracked_comment,
		CASE WHEN EXISTS (SELECT 1 FROM connections c WHERE c.profile_id = p.id)
			OR EXISTS (SELECT 1 FROM messages m WHERE m.sender_profile_id = p.id)
		THEN 1 ELSE 0 END AS has_relation
		FROM profiles p
		WHERE ` + detailClause + `
		  AND (
			TRIM(COALESCE(p.public_id, '')) != ''
			OR lower(COALESCE(p.profile_url, '')) LIKE '%linkedin.com/in/%'
			OR TRIM(COALESCE(p.member_urn, '')) LIKE 'urn:li:fsd_profile:AC%'
		  )
		ORDER BY tracked_comment DESC,
		         CASE WHEN lower(COALESCE(p.detail_level, '')) != 'full' THEN 1 ELSE 0 END DESC,
		         has_relation DESC,
		         p.last_seen_at DESC
		LIMIT 250`
	if err := app.DB().NewQuery(sql).All(&rows); err != nil {
		return nil, err
	}
	out := make([]enrichmentCandidate, 0, len(rows))
	seen := map[string]bool{}
	for _, r := range rows {
		slug, canonical := ExtractProfilePublicID(r.ProfileURL, r.PublicID)
		// Recover case-sensitive ACoAA.../ACwAA... IDs from member_urn if public_id
		// was previously lowercased (lowercased opaque IDs always 404 on LinkedIn).
		if slug == "" || IsCorruptedLowerOpaqueID(slug) {
			if exactID := ExtractMemberIDFromURN(r.MemberURN); exactID != "" {
				slug = exactID
				canonical = "https://www.linkedin.com/in/" + url.PathEscape(exactID) + "/"
			} else {
				continue
			}
		}
		if reservedProfileSlugs[strings.ToLower(slug)] {
			continue
		}
		safeURL := sanitizeLinkedInEnrichmentURL(canonical)
		if safeURL == "" {
			continue
		}
		isFull := strings.EqualFold(r.DetailLevel, "full")
		if !isFull {
			if seen[safeURL] {
				continue
			}
			seen[safeURL] = true
			prio := 70
			if r.TrackedComment == 1 {
				prio = 110
			} else if r.HasRelation == 1 {
				prio = 100
			}
			out = append(out, enrichmentCandidate{
				item: EnrichmentItem{
					Key:      "profile:" + strings.ToLower(slug),
					Kind:     EnrichmentKindProfiles,
					URL:      safeURL,
					Priority: prio,
				},
				sortAt: r.LastSeenAt,
			})
			continue
		}

		// Profile is already FULL:
		// 1) If full experience history hasn't been pulled via /details/experience/ yet, queue it.
		if r.ExperiencesSynced == 0 && (r.HasRelation == 1 || r.TrackedComment == 1 || r.HasCompany == 1 || includeMissingAvatars) {
			expURL := sanitizeLinkedInEnrichmentURL(strings.TrimRight(safeURL, "/") + "/details/experience/")
			if expURL != "" && !seen[expURL] {
				seen[expURL] = true
				prio := 42
				if r.HasRelation == 1 || r.TrackedComment == 1 {
					prio = 68
				} else if r.HasCompany == 1 {
					prio = 55
				}
				out = append(out, enrichmentCandidate{
					item: EnrichmentItem{
						Key:      "profile-exp:" + strings.ToLower(slug),
						Kind:     EnrichmentKindProfiles,
						URL:      expURL,
						Priority: prio,
					},
					sortAt: r.LastSeenAt,
				})
			}
		}

		// 2) If includeMissingAvatars was opted in and avatar_data is still empty, revisit /in/<slug>/.
		if includeMissingAvatars && r.HasAvatarData == 0 && !seen[safeURL] {
			seen[safeURL] = true
			out = append(out, enrichmentCandidate{
				item: EnrichmentItem{
					Key:      "profile:" + strings.ToLower(slug),
					Kind:     EnrichmentKindProfiles,
					URL:      safeURL,
					Priority: 40,
				},
				sortAt: r.LastSeenAt,
			})
		}
	}
	return out, nil
}

func collectConversationEnrichments(app core.App) ([]enrichmentCandidate, error) {
	var rows []struct {
		ID              string `db:"id"`
		NaturalKey      string `db:"natural_key"`
		ConversationURN string `db:"conversation_urn"`
		LastMessageAt   string `db:"last_message_at"`
		LastSeenAt      string `db:"last_seen_at"`
	}
	sql := `SELECT id,
		COALESCE(natural_key, '') AS natural_key,
		COALESCE(conversation_urn, '') AS conversation_urn,
		COALESCE(last_message_at, '') AS last_message_at,
		COALESCE(last_seen_at, '') AS last_seen_at
		FROM conversations
		WHERE COALESCE(message_count, 0) = 0
		ORDER BY last_message_at DESC, last_seen_at DESC
		LIMIT 150`
	if err := app.DB().NewQuery(sql).All(&rows); err != nil {
		return nil, err
	}
	out := make([]enrichmentCandidate, 0, len(rows))
	seen := map[string]bool{}
	for _, r := range rows {
		canon := CanonicalConversationKey(r.ConversationURN)
		if canon == "" {
			canon = CanonicalConversationKey(r.NaturalKey)
		}
		threadID := extractMessagingThreadID(canon)
		if threadID == "" {
			continue
		}
		rawURL := "https://www.linkedin.com/messaging/thread/" + url.PathEscape(threadID) + "/"
		safeURL := sanitizeLinkedInEnrichmentURL(rawURL)
		if safeURL == "" || seen[safeURL] {
			continue
		}
		seen[safeURL] = true
		sortAt := r.LastMessageAt
		if sortAt == "" {
			sortAt = r.LastSeenAt
		}
		out = append(out, enrichmentCandidate{
			item: EnrichmentItem{
				Key:      "conversation:" + threadID,
				Kind:     EnrichmentKindConversations,
				URL:      safeURL,
				Priority: 90,
			},
			sortAt: sortAt,
		})
	}
	return out, nil
}

func collectPostEnrichments(app core.App) ([]enrichmentCandidate, error) {
	// Collect already-rich posts so notification targets pointing to them are skipped.
	var richPosts []struct {
		PostURN string `db:"post_urn"`
		URL     string `db:"url"`
	}
	richSQL := `SELECT COALESCE(post_urn, '') AS post_urn, COALESCE(url, '') AS url
		FROM posts
		WHERE LENGTH(TRIM(COALESCE(text, ''))) >= 40
		  AND (COALESCE(comments_count, 0) = 0 OR EXISTS (SELECT 1 FROM comments cm WHERE cm.post_id = posts.id))`
	_ = app.DB().NewQuery(richSQL).All(&richPosts)
	richURLs := map[string]bool{}
	richURNs := map[string]bool{}
	for _, rp := range richPosts {
		if u := sanitizeLinkedInEnrichmentURL(rp.URL); u != "" {
			richURLs[u] = true
		}
		if urn := CanonicalURN(rp.PostURN); urn != "" {
			richURNs[urn] = true
		}
	}

	var postRows []struct {
		ID            string `db:"id"`
		PostURN       string `db:"post_urn"`
		URL           string `db:"url"`
		PublishedAt   string `db:"published_at"`
		LastSeenAt    string `db:"last_seen_at"`
	}
	postSQL := `SELECT id,
		COALESCE(post_urn, '') AS post_urn,
		COALESCE(url, '') AS url,
		COALESCE(published_at, '') AS published_at,
		COALESCE(last_seen_at, '') AS last_seen_at
		FROM posts
		WHERE COALESCE(is_sponsored, 0) = 0
		  AND (
		    LENGTH(TRIM(COALESCE(text, ''))) < 40
		    OR (COALESCE(comments_count, 0) > 0 AND NOT EXISTS (SELECT 1 FROM comments cm WHERE cm.post_id = posts.id))
		  )
		ORDER BY published_at DESC, last_seen_at DESC
		LIMIT 150`
	if err := app.DB().NewQuery(postSQL).All(&postRows); err != nil {
		return nil, err
	}

	out := make([]enrichmentCandidate, 0, len(postRows))
	seen := map[string]bool{}

	// 1. Refresh owner's LinkedIn Creator Posts analytics page when stale (>12h) or never synced.
	var latestAnalytics struct {
		LastAt string `db:"last_at"`
	}
	_ = app.DB().NewQuery(
		`SELECT COALESCE(MAX(analytics_updated_at), '') AS last_at FROM posts WHERE COALESCE(is_mine, 0) = 1`,
	).One(&latestAnalytics)
	analyticsStale := true
	if latestAnalytics.LastAt != "" {
		if t, err := time.Parse(time.RFC3339, latestAnalytics.LastAt); err == nil {
			if time.Since(t) < 12*time.Hour {
				analyticsStale = false
			}
		}
	}
	if analyticsStale {
		seen[CreatorManagePostsURL] = true
		out = append(out, enrichmentCandidate{
			item: EnrichmentItem{
				Key:      "creator:my-posts-analytics",
				Kind:     EnrichmentKindPosts,
				URL:      CreatorManagePostsURL,
				Priority: 99,
			},
			sortAt: NowUTC(),
		})
	}

	// 2. Owner's own posts (is_mine = true) with missing comments (or short text) get top post priority 98
	// so every comment on the user's posts is collected.
	var myPostRows []struct {
		PostURN     string `db:"post_urn"`
		URL         string `db:"url"`
		PublishedAt string `db:"published_at"`
		LastSeenAt  string `db:"last_seen_at"`
	}
	myPostSQL := `SELECT COALESCE(post_urn, '') AS post_urn,
		COALESCE(url, '') AS url,
		COALESCE(published_at, '') AS published_at,
		COALESCE(last_seen_at, '') AS last_seen_at
		FROM posts
		WHERE COALESCE(is_mine, 0) = 1
		  AND (
		    COALESCE(comments_count, 0) > (SELECT COUNT(*) FROM comments cm WHERE cm.post_id = posts.id)
		    OR LENGTH(TRIM(COALESCE(text, ''))) < 40
		  )
		ORDER BY published_at DESC, last_seen_at DESC
		LIMIT 100`
	if err := app.DB().NewQuery(myPostSQL).All(&myPostRows); err == nil {
		for _, r := range myPostRows {
			target := sanitizeLinkedInEnrichmentURL(r.URL)
			if target == "" {
				if urn := CanonicalURN(r.PostURN); isPostUpdateURN(urn) {
					target = sanitizeLinkedInEnrichmentURL("https://www.linkedin.com/feed/update/" + urn + "/")
				}
			}
			if target == "" || !isPostEnrichmentPath(target) || seen[target] {
				continue
			}
			seen[target] = true
			sortAt := r.PublishedAt
			if sortAt == "" {
				sortAt = r.LastSeenAt
			}
			out = append(out, enrichmentCandidate{
				item: EnrichmentItem{
					Key:      "post:" + ShortHash(target),
					Kind:     EnrichmentKindPosts,
					URL:      target,
					Priority: 98,
				},
				sortAt: sortAt,
			})
		}
	}

	// 3. Active tracked posts (even if sponsored) that have 0 captured comments yet.
	var trackedRows []struct {
		URL     string `db:"url"`
		Updated string `db:"updated"`
	}
	trackedSQL := `SELECT COALESCE(tp.url, '') AS url, COALESCE(tp.updated, '') AS updated
		FROM tracked_posts tp
		WHERE COALESCE(tp.status, 'active') = 'active'
		  AND NOT EXISTS (SELECT 1 FROM comments cm WHERE cm.post_id = tp.post_id)
		ORDER BY tp.updated DESC
		LIMIT 50`
	if err := app.DB().NewQuery(trackedSQL).All(&trackedRows); err == nil {
		for _, tr := range trackedRows {
			target := sanitizeLinkedInEnrichmentURL(tr.URL)
			if target == "" || !isPostEnrichmentPath(target) || seen[target] {
				continue
			}
			seen[target] = true
			out = append(out, enrichmentCandidate{
				item: EnrichmentItem{
					Key:      "post:" + ShortHash(target),
					Kind:     EnrichmentKindPosts,
					URL:      target,
					Priority: 95,
				},
				sortAt: tr.Updated,
			})
		}
	}

	for _, r := range postRows {
		target := sanitizeLinkedInEnrichmentURL(r.URL)
		if target == "" {
			if urn := CanonicalURN(r.PostURN); isPostUpdateURN(urn) {
				target = sanitizeLinkedInEnrichmentURL("https://www.linkedin.com/feed/update/" + urn + "/")
			}
		}
		if target == "" || !isPostEnrichmentPath(target) || seen[target] {
			continue
		}
		seen[target] = true
		sortAt := r.PublishedAt
		if sortAt == "" {
			sortAt = r.LastSeenAt
		}
		out = append(out, enrichmentCandidate{
			item: EnrichmentItem{
				Key:      "post:" + ShortHash(target),
				Kind:     EnrichmentKindPosts,
				URL:      target,
				Priority: 80,
			},
			sortAt: sortAt,
		})
	}

	// Also surface LinkedIn post/update URLs referenced by notifications that we haven't captured richly yet.
	var notifRows []struct {
		TargetURL  string `db:"target_url"`
		OccurredAt string `db:"occurred_at"`
		LastSeenAt string `db:"last_seen_at"`
	}
	notifSQL := `SELECT COALESCE(target_url, '') AS target_url,
		COALESCE(occurred_at, '') AS occurred_at,
		COALESCE(last_seen_at, '') AS last_seen_at
		FROM notifications
		WHERE TRIM(COALESCE(target_url, '')) != ''
		ORDER BY occurred_at DESC, last_seen_at DESC
		LIMIT 150`
	if err := app.DB().NewQuery(notifSQL).All(&notifRows); err != nil {
		return nil, err
	}

	for _, n := range notifRows {
		target := sanitizeLinkedInEnrichmentURL(n.TargetURL)
		if target == "" || !isPostEnrichmentPath(target) || seen[target] || richURLs[target] {
			continue
		}
		if urn := extractURNFromPostURL(target); urn != "" && richURNs[urn] {
			continue
		}
		seen[target] = true
		sortAt := n.OccurredAt
		if sortAt == "" {
			sortAt = n.LastSeenAt
		}
		out = append(out, enrichmentCandidate{
			item: EnrichmentItem{
				Key:      "post:" + ShortHash(target),
				Kind:     EnrichmentKindPosts,
				URL:      target,
				Priority: 65,
			},
			sortAt: sortAt,
		})
	}

	return out, nil
}

func collectOrganizationEnrichmentsWithOptions(app core.App, includeMissingAvatars bool) ([]enrichmentCandidate, error) {
	var rows []struct {
		ID          string `db:"id"`
		Slug        string `db:"slug"`
		OrgURL      string `db:"org_url"`
		LastSeenAt  string `db:"last_seen_at"`
		MissingMeta int    `db:"missing_meta"`
	}
	missingClause := `(
			TRIM(COALESCE(o.industry, '')) = ''
			OR TRIM(COALESCE(o.tagline, '')) = ''
			OR TRIM(COALESCE(o.website, '')) = ''
		)`
	if includeMissingAvatars {
		missingClause = `(
			TRIM(COALESCE(o.industry, '')) = ''
			OR TRIM(COALESCE(o.tagline, '')) = ''
			OR TRIM(COALESCE(o.website, '')) = ''
			OR TRIM(COALESCE(o.logo_data, '')) = ''
		)`
	}
	sql := `SELECT o.id,
		COALESCE(o.slug, '') AS slug,
		COALESCE(o.org_url, '') AS org_url,
		COALESCE(o.last_seen_at, '') AS last_seen_at,
		CASE WHEN TRIM(COALESCE(o.industry, '')) = ''
		       OR TRIM(COALESCE(o.tagline, '')) = ''
		       OR TRIM(COALESCE(o.website, '')) = ''
		     THEN 1 ELSE 0 END AS missing_meta
		FROM organizations o
		WHERE ` + missingClause + `
		  AND (
			TRIM(COALESCE(o.slug, '')) != ''
			OR lower(COALESCE(o.org_url, '')) LIKE '%linkedin.com/company/%'
			OR lower(COALESCE(o.org_url, '')) LIKE '%linkedin.com/school/%'
		  )
		ORDER BY (SELECT COUNT(DISTINCT pe.profile_id) FROM profile_experiences pe WHERE pe.organization_id = o.id) DESC,
		         o.last_seen_at DESC
		LIMIT 150`
	if err := app.DB().NewQuery(sql).All(&rows); err != nil {
		return nil, err
	}

	out := make([]enrichmentCandidate, 0, len(rows))
	seen := map[string]bool{}
	for _, r := range rows {
		slug, canonical := ExtractOrgSlug(r.OrgURL, r.Slug)
		if slug == "" || reservedOrgSlugs[strings.ToLower(slug)] {
			continue
		}
		if strings.Contains(strings.ToLower(r.OrgURL), "/school/") {
			canonical = "https://www.linkedin.com/school/" + url.PathEscape(slug) + "/"
		}
		safeURL := sanitizeLinkedInEnrichmentURL(canonical)
		if safeURL == "" || seen[safeURL] {
			continue
		}
		seen[safeURL] = true
		prio := 60
		if r.MissingMeta == 0 {
			prio = 45
		}
		out = append(out, enrichmentCandidate{
			item: EnrichmentItem{
				Key:      "org:" + slug,
				Kind:     EnrichmentKindOrganizations,
				URL:      safeURL,
				Priority: prio,
			},
			sortAt: r.LastSeenAt,
		})
	}
	return out, nil
}

func extractMessagingThreadID(canon string) string {
	s := strings.TrimSpace(canon)
	if !strings.HasPrefix(s, "urn:li:messagingThread:") {
		return ""
	}
	id := strings.TrimSpace(strings.TrimPrefix(s, "urn:li:messagingThread:"))
	if !strings.HasPrefix(id, "2-") || id == "." || id == ".." || strings.Contains(id, "..") || strings.ContainsAny(id, " /\\?#\t\r\n") {
		return ""
	}
	return id
}

func isPostUpdateURN(urn string) bool {
	return strings.HasPrefix(urn, "urn:li:activity:") ||
		strings.HasPrefix(urn, "urn:li:ugcPost:") ||
		strings.HasPrefix(urn, "urn:li:share:")
}

func isPostEnrichmentPath(rawURL string) bool {
	u, err := url.Parse(rawURL)
	if err != nil {
		return false
	}
	p := strings.ToLower(u.Path)
	return strings.HasPrefix(p, "/feed/update/") ||
		strings.HasPrefix(p, "/posts/") ||
		strings.HasPrefix(p, "/pulse/")
}

func extractURNFromPostURL(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return ""
	}
	const prefix = "/feed/update/"
	if !strings.HasPrefix(strings.ToLower(u.Path), prefix) {
		return ""
	}
	rest := strings.Trim(u.Path[len(prefix):], "/")
	if idx := strings.IndexByte(rest, '/'); idx >= 0 {
		rest = rest[:idx]
	}
	if dec, err := url.PathUnescape(rest); err == nil && dec != "" {
		rest = dec
	}
	return CanonicalURN(rest)
}

// sanitizeLinkedInEnrichmentURL ensures the enrichment queue only ever emits
// safe, canonical, properly percent-encoded read-only https://www.linkedin.com/...
// URLs belonging to an explicit allowlist of entity paths (with query, fragment,
// credentials, traversal segments, and sensitive paths rejected).
func sanitizeLinkedInEnrichmentURL(raw string) string {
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
	if u.Scheme != "https" && u.Scheme != "http" {
		return ""
	}
	if u.User != nil || u.Port() != "" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if host != "www.linkedin.com" && host != "linkedin.com" {
		return ""
	}
	// Reject any raw or decoded dot-segment / traversal attempts before cleaning.
	rawPath := u.EscapedPath()
	if rawPath == "" || rawPath == "/" || strings.Contains(rawPath, "..") || strings.Contains(u.Path, "..") {
		return ""
	}
	for _, seg := range strings.Split(u.Path, "/") {
		if seg == "." || seg == ".." {
			return ""
		}
		for _, r := range seg {
			if r < 0x20 || r == 0x7f {
				return ""
			}
		}
	}
	cleaned := path.Clean(u.Path)
	if !strings.HasPrefix(cleaned, "/") || cleaned == "/" {
		return ""
	}
	if !strings.HasSuffix(cleaned, "/") {
		cleaned += "/"
	}
	lowPath := strings.ToLower(cleaned)
	for _, blocked := range []string{
		"/checkpoint",
		"/authwall",
		"/login",
		"/uas/",
		"/settings",
		"/logout",
		"/premium",
		"/sales/",
		"/voyager/",
		"/flagship-web/",
		"/challenge/",
		"/security/",
		"/signup",
	} {
		if strings.HasPrefix(lowPath, blocked) || strings.Contains(lowPath, blocked) {
			return ""
		}
	}

	// Enforce strict allowlist of read-only entity path prefixes with a non-empty target segment.
	allowed := false
	exactAllowed := map[string]bool{
		"/creator/grow/manage-content/posts/":                true,
		"/mynetwork/network-manager/people-follow/followers/": true,
		"/mynetwork/network-manager/people-follow/following/": true,
	}
	if exactAllowed[lowPath] {
		allowed = true
	} else {
		for _, prefix := range []string{
			"/in/",
			"/messaging/thread/",
			"/feed/update/",
			"/posts/",
			"/pulse/",
			"/company/",
			"/school/",
		} {
			if strings.HasPrefix(lowPath, prefix) {
				rest := strings.Trim(cleaned[len(prefix):], "/")
				if rest != "" {
					allowed = true
				}
				break
			}
		}
	}
	if !allowed {
		return ""
	}

	canonical := &url.URL{
		Scheme: "https",
		Host:   "www.linkedin.com",
		Path:   cleaned,
	}
	return canonical.String()
}

// collectFollowEnrichments schedules LinkedIn's Followers and Following pages
// whenever they have not been refreshed within the last 12 hours.
func collectFollowEnrichments(app core.App) ([]enrichmentCandidate, error) {
	staleBefore := time.Now().UTC().Add(-12 * time.Hour).Format(time.RFC3339)
	out := make([]enrichmentCandidate, 0, 2)

	checkDir := func(dir, key, targetURL string, priority int) {
		var row struct {
			LastSeen string `db:"last_seen"`
		}
		_ = app.DB().NewQuery(`SELECT COALESCE(MAX(last_seen_at), '') AS last_seen FROM follows WHERE direction = {:dir}`).Bind(map[string]any{"dir": dir}).One(&row)
		if row.LastSeen == "" || row.LastSeen < staleBefore {
			out = append(out, enrichmentCandidate{
				item: EnrichmentItem{
					Key:      key,
					Kind:     EnrichmentKindFollows,
					URL:      targetURL,
					Priority: priority,
				},
				sortAt: NowUTC(),
			})
		}
	}

	checkDir("follower", "follows:followers", LinkedInFollowersURL, 98)
	checkDir("following", "follows:following", LinkedInFollowingURL, 97)
	return out, nil
}
