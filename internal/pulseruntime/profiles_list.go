package pulseruntime

import (
	"regexp"
	"strings"
	"unicode"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

type enrichedProfileRow struct {
	ID               string `db:"id" json:"id"`
	NaturalKey       string `db:"natural_key" json:"natural_key"`
	MemberURN        string `db:"member_urn" json:"member_urn"`
	PublicID         string `db:"public_id" json:"public_id"`
	ProfileURL       string `db:"profile_url" json:"profile_url"`
	FullName         string `db:"full_name" json:"full_name"`
	Headline         string `db:"headline" json:"headline"`
	Location         string `db:"location" json:"location"`
	CurrentCompany   string `db:"current_company" json:"current_company"`
	CurrentTitle     string `db:"current_title" json:"current_title"`
	Industry         string `db:"industry" json:"industry"`
	Email            string `db:"email" json:"email"`
	FollowerCount    int    `db:"follower_count" json:"follower_count"`
	ConnectionDegree string `db:"connection_degree" json:"connection_degree"`
	AvatarURL        string `db:"avatar_url" json:"avatar_url"`
	AvatarData       string `db:"avatar_data" json:"avatar_data"`
	DetailLevel      string `db:"detail_level" json:"detail_level"`
	Notes            string `db:"notes" json:"notes"`
	FirstSeenAt      string `db:"first_seen_at" json:"first_seen_at"`
	LastSeenAt       string `db:"last_seen_at" json:"last_seen_at"`
	Created          string `db:"created" json:"created"`
	ConnectedAt      string `db:"connected_at" json:"connected_at"`
	IsConnected      bool   `db:"is_connected" json:"is_connected"`
	MessagesCount    int    `db:"messages_count" json:"messages_count"`
	LastMessageAt    string `db:"last_message_at" json:"last_message_at"`
	PostsCount       int    `db:"posts_count" json:"posts_count"`
	CommentsCount    int    `db:"comments_count" json:"comments_count"`
	NotificationsCnt     int    `db:"notifications_count" json:"notifications_count"`
	EngagementsCount     int    `db:"engagements_count" json:"engagements_count"`
	LastEngagementAt     string `db:"last_engagement_at" json:"last_engagement_at"`
	LatestConversationID string `db:"latest_conversation_id" json:"latest_conversation_id"`
}

type profileSuggestRow struct {
	ID               string `db:"id" json:"id"`
	PublicID         string `db:"public_id" json:"public_id"`
	FullName         string `db:"full_name" json:"full_name"`
	Headline         string `db:"headline" json:"headline"`
	CurrentCompany   string `db:"current_company" json:"current_company"`
	Location         string `db:"location" json:"location"`
	DetailLevel      string `db:"detail_level" json:"detail_level"`
	ConnectionDegree string `db:"connection_degree" json:"connection_degree"`
	IsConnected      bool   `db:"is_connected" json:"is_connected"`
	AvatarURL        string `db:"avatar_url" json:"avatar_url"`
	AvatarData       string `db:"avatar_data" json:"avatar_data"`
	MessagesCount    int    `db:"messages_count" json:"messages_count"`
	LastEngagementAt string `db:"last_engagement_at" json:"last_engagement_at"`
}

// buildProfilesFTSQuery converts arbitrary user input into a safe FTS5 prefix
// query ("tok1"* "tok2"*) so punctuation or FTS5 keywords never cause syntax errors.
func buildProfilesFTSQuery(raw string) string {
	var tokens []string
	var cur strings.Builder
	flush := func() {
		if cur.Len() > 0 {
			tokens = append(tokens, `"`+cur.String()+`"*`)
			cur.Reset()
		}
	}
	for _, r := range strings.ToLower(strings.TrimSpace(raw)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			cur.WriteRune(r)
		} else {
			flush()
		}
		if len(tokens) >= 8 {
			break
		}
	}
	flush()
	return strings.Join(tokens, " ")
}

// backfillAllProfileRollups recomputes materialized rollup columns and detail_rank
// for every profile in SQLite using indexed set-based aggregates.
func backfillAllProfileRollups(app core.App) error {
	return app.RunInTransaction(func(tx core.App) error {
		_, err := tx.DB().NewQuery(`
			UPDATE profiles
			SET
				detail_rank = CASE lower(COALESCE(detail_level, 'ref'))
					WHEN 'full' THEN 3
					WHEN 'card' THEN 2
					ELSE 1
				END,
				is_connected = EXISTS (SELECT 1 FROM connections c WHERE c.profile_id = profiles.id),
				connected_at = COALESCE((SELECT MAX(c.connected_at) FROM connections c WHERE c.profile_id = profiles.id), ''),
				messages_count = COALESCE((SELECT COUNT(*) FROM messages m WHERE m.sender_profile_id = profiles.id), 0),
				last_message_at = COALESCE((SELECT MAX(COALESCE(NULLIF(m.sent_at, ''), m.last_seen_at)) FROM messages m WHERE m.sender_profile_id = profiles.id), ''),
				posts_count = COALESCE((SELECT COUNT(*) FROM posts po WHERE po.author_profile_id = profiles.id), 0),
				last_post_at = COALESCE((SELECT MAX(COALESCE(NULLIF(po.published_at, ''), po.last_seen_at)) FROM posts po WHERE po.author_profile_id = profiles.id), ''),
				comments_count = COALESCE((SELECT COUNT(*) FROM comments cm WHERE cm.author_profile_id = profiles.id), 0),
				last_comment_at = COALESCE((SELECT MAX(COALESCE(NULLIF(cm.published_at, ''), cm.last_seen_at)) FROM comments cm WHERE cm.author_profile_id = profiles.id), ''),
				notifications_count = COALESCE((SELECT COUNT(*) FROM notifications n WHERE n.actor_profile_id = profiles.id), 0),
				last_notification_at = COALESCE((SELECT MAX(COALESCE(NULLIF(n.occurred_at, ''), n.last_seen_at)) FROM notifications n WHERE n.actor_profile_id = profiles.id), '')
		`).Execute()
		if err != nil {
			return err
		}
		_, err = tx.DB().NewQuery(`
			UPDATE profiles
			SET
				engagements_count = COALESCE(messages_count, 0) + COALESCE(posts_count, 0) + COALESCE(comments_count, 0) + COALESCE(notifications_count, 0),
				last_engagement_at = MAX(
					COALESCE(last_message_at, ''),
					COALESCE(last_post_at, ''),
					COALESCE(last_comment_at, ''),
					COALESCE(last_notification_at, '')
				)
		`).Execute()
		return err
	})
}

// refreshProfileRollups updates materialized engagement/message/connection columns
// for a set of profile IDs touched during an ingest transaction. Only rollup columns
// are updated, so the FTS5 text trigger does not refire.
func refreshProfileRollups(tx core.App, profileIDs []string) error {
	for _, pid := range profileIDs {
		if pid == "" {
			continue
		}
		_, err := tx.DB().NewQuery(`
			UPDATE profiles
			SET
				detail_rank = CASE lower(COALESCE(detail_level, 'ref'))
					WHEN 'full' THEN 3
					WHEN 'card' THEN 2
					ELSE 1
				END,
				is_connected = EXISTS (SELECT 1 FROM connections c WHERE c.profile_id = {:pid}),
				connected_at = COALESCE((SELECT MAX(c.connected_at) FROM connections c WHERE c.profile_id = {:pid}), ''),
				is_follower = EXISTS (SELECT 1 FROM follows fl WHERE fl.profile_id = {:pid} AND fl.direction = 'follower'),
				is_following = EXISTS (SELECT 1 FROM follows fl WHERE fl.profile_id = {:pid} AND fl.direction = 'following'),
				followed_at = COALESCE((SELECT MAX(fl.last_seen_at) FROM follows fl WHERE fl.profile_id = {:pid}), ''),
				messages_count = COALESCE((SELECT COUNT(*) FROM messages m WHERE m.sender_profile_id = {:pid}), 0),
				last_message_at = COALESCE((SELECT MAX(COALESCE(NULLIF(m.sent_at, ''), m.last_seen_at)) FROM messages m WHERE m.sender_profile_id = {:pid}), ''),
				posts_count = COALESCE((SELECT COUNT(*) FROM posts po WHERE po.author_profile_id = {:pid}), 0),
				last_post_at = COALESCE((SELECT MAX(COALESCE(NULLIF(po.published_at, ''), po.last_seen_at)) FROM posts po WHERE po.author_profile_id = {:pid}), ''),
				comments_count = COALESCE((SELECT COUNT(*) FROM comments cm WHERE cm.author_profile_id = {:pid}), 0),
				last_comment_at = COALESCE((SELECT MAX(COALESCE(NULLIF(cm.published_at, ''), cm.last_seen_at)) FROM comments cm WHERE cm.author_profile_id = {:pid}), ''),
				notifications_count = COALESCE((SELECT COUNT(*) FROM notifications n WHERE n.actor_profile_id = {:pid}), 0),
				last_notification_at = COALESCE((SELECT MAX(COALESCE(NULLIF(n.occurred_at, ''), n.last_seen_at)) FROM notifications n WHERE n.actor_profile_id = {:pid}), '')
			WHERE id = {:pid}
		`).Bind(dbx.Params{"pid": pid}).Execute()
		if err != nil {
			return err
		}
		_, err = tx.DB().NewQuery(`
			UPDATE profiles
			SET
				engagements_count = COALESCE(messages_count, 0) + COALESCE(posts_count, 0) + COALESCE(comments_count, 0) + COALESCE(notifications_count, 0),
				last_engagement_at = MAX(
					COALESCE(last_message_at, ''),
					COALESCE(last_post_at, ''),
					COALESCE(last_comment_at, ''),
					COALESCE(last_notification_at, '')
				)
			WHERE id = {:pid}
		`).Bind(dbx.Params{"pid": pid}).Execute()
		if err != nil {
			return err
		}
	}
	return nil
}

// listProfilesEnriched executes an indexed, paginated SQL query over profiles
// (backed by FTS5 prefix search + materialized engagement/message rollups) so
// filtering, sorting, and pagination stay fast across thousands of profiles.
func listProfilesEnriched(app core.App, input map[string]any, limit, offset int) (map[string]any, error) {
	q := strings.TrimSpace(stringArg(input, "query"))
	detailFilter := strings.ToLower(strings.TrimSpace(stringArg(input, "detail_level")))
	sortBy := strings.ToLower(strings.TrimSpace(stringArg(input, "sort")))
	onlyNamed := boolArg(input, "only_named")
	hasMessages := boolArg(input, "has_messages")
	hasEngagement := boolArg(input, "has_engagement")
	connectedOnly := boolArg(input, "connected_only")

	ftsQuery := buildProfilesFTSQuery(q)
	useFTS := ftsQuery != ""

	fromClause := "FROM profiles p"
	baseClauses := []string{}
	baseParams := dbx.Params{}

	if useFTS {
		fromClause = "FROM profiles_fts f JOIN profiles p ON p.rowid = f.rowid"
		baseClauses = append(baseClauses, "profiles_fts MATCH {:fts}")
		baseParams["fts"] = ftsQuery
	} else if q != "" {
		// Rare punctuation-only query fallback
		baseClauses = append(baseClauses, `(lower(COALESCE(p.full_name,'')) LIKE {:q} OR lower(COALESCE(p.headline,'')) LIKE {:q} OR lower(COALESCE(p.public_id,'')) LIKE {:q})`)
		baseParams["q"] = "%" + strings.ToLower(q) + "%"
	}
	if onlyNamed {
		baseClauses = append(baseClauses, `TRIM(COALESCE(p.full_name, '')) != ''`)
	}

	baseWhere := ""
	if len(baseClauses) > 0 {
		baseWhere = " WHERE " + strings.Join(baseClauses, " AND ")
	}

	// 1. Summary chip counts for the current search + named scope (single indexed aggregate).
	var summary struct {
		Total          int `db:"total"`
		Full           int `db:"full_cnt"`
		Card           int `db:"card_cnt"`
		Ref            int `db:"ref_cnt"`
		WithMessages   int `db:"msg_cnt"`
		WithEngagement int `db:"eng_cnt"`
		Connected      int `db:"conn_cnt"`
	}
	summarySQL := `SELECT
		COUNT(*) AS total,
		COALESCE(SUM(CASE WHEN COALESCE(p.detail_rank, 1) = 3 THEN 1 ELSE 0 END), 0) AS full_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.detail_rank, 1) = 2 THEN 1 ELSE 0 END), 0) AS card_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.detail_rank, 1) <= 1 THEN 1 ELSE 0 END), 0) AS ref_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.messages_count, 0) > 0 THEN 1 ELSE 0 END), 0) AS msg_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.engagements_count, 0) > 0 THEN 1 ELSE 0 END), 0) AS eng_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.is_connected, 0) = 1 THEN 1 ELSE 0 END), 0) AS conn_cnt
		` + fromClause + baseWhere
	if err := app.DB().NewQuery(summarySQL).Bind(baseParams).One(&summary); err != nil {
		return nil, err
	}

	// 2. Apply active filter chips for the paginated result set.
	filterClauses := append([]string{}, baseClauses...)
	filterParams := dbx.Params{}
	for k, v := range baseParams {
		filterParams[k] = v
	}
	switch detailFilter {
	case "full":
		filterClauses = append(filterClauses, "p.detail_rank = 3")
	case "card":
		filterClauses = append(filterClauses, "p.detail_rank = 2")
	case "ref":
		filterClauses = append(filterClauses, "p.detail_rank <= 1")
	}
	if hasMessages {
		filterClauses = append(filterClauses, "p.messages_count > 0")
	}
	if hasEngagement {
		filterClauses = append(filterClauses, "p.engagements_count > 0")
	}
	if connectedOnly {
		filterClauses = append(filterClauses, "p.is_connected = 1")
	}
	filterWhere := ""
	if len(filterClauses) > 0 {
		filterWhere = " WHERE " + strings.Join(filterClauses, " AND ")
	}

	// Exact filtered total (fast if no chip filters are active: reuse summary.Total!).
	filteredTotal := summary.Total
	if detailFilter != "" || hasMessages || hasEngagement || connectedOnly {
		var cntRow struct {
			Cnt int `db:"cnt"`
		}
		if err := app.DB().NewQuery(`SELECT COUNT(*) AS cnt ` + fromClause + filterWhere).Bind(filterParams).One(&cntRow); err != nil {
			return nil, err
		}
		filteredTotal = cntRow.Cnt
	}

	// 3. Indexed SQL ORDER BY + LIMIT/OFFSET (never loads full table into Go!).
	var orderBy string
	switch sortBy {
	case "relevance":
		if useFTS {
			orderBy = `bm25(profiles_fts, 0.0, 12.0, 4.0, 6.0, 3.0, 2.0, 5.0, 2.0, 1.0) ASC, p.detail_rank DESC, p.last_engagement_at DESC`
		} else {
			orderBy = `p.last_engagement_at DESC, p.engagements_count DESC, p.last_seen_at DESC`
		}
	case "last_engagement":
		orderBy = `p.last_engagement_at DESC, p.engagements_count DESC, p.last_seen_at DESC`
	case "last_message":
		orderBy = `p.last_message_at DESC, p.messages_count DESC, p.last_seen_at DESC`
	case "first_seen", "added":
		orderBy = `COALESCE(NULLIF(p.first_seen_at, ''), p.created) DESC, p.last_seen_at DESC`
	case "connected_at":
		orderBy = `p.connected_at DESC, p.is_connected DESC, p.last_seen_at DESC`
	case "followers":
		orderBy = `p.follower_count DESC, p.last_seen_at DESC`
	case "name":
		orderBy = `CASE WHEN TRIM(COALESCE(p.full_name, '')) = '' THEN 1 ELSE 0 END ASC, p.full_name COLLATE NOCASE ASC, p.id ASC`
	case "richness":
		orderBy = `p.detail_rank DESC, p.follower_count DESC, p.last_seen_at DESC`
	default: // "last_seen"
		orderBy = `p.last_seen_at DESC, p.detail_rank DESC`
	}

	pageParams := dbx.Params{"limit": limit, "offset": offset}
	for k, v := range filterParams {
		pageParams[k] = v
	}

	selectSQL := `SELECT
		p.id,
		COALESCE(p.natural_key, '') AS natural_key,
		COALESCE(p.member_urn, '') AS member_urn,
		COALESCE(p.public_id, '') AS public_id,
		COALESCE(p.profile_url, '') AS profile_url,
		COALESCE(p.full_name, '') AS full_name,
		COALESCE(p.headline, '') AS headline,
		COALESCE(p.location, '') AS location,
		COALESCE(p.current_company, '') AS current_company,
		COALESCE(p.current_title, '') AS current_title,
		COALESCE(p.industry, '') AS industry,
		COALESCE(p.email, '') AS email,
		CAST(COALESCE(NULLIF(p.follower_count, ''), 0) AS INTEGER) AS follower_count,
		COALESCE(p.connection_degree, '') AS connection_degree,
		COALESCE(p.avatar_url, '') AS avatar_url,
		COALESCE(p.avatar_data, '') AS avatar_data,
		COALESCE(p.detail_level, 'ref') AS detail_level,
		COALESCE(p.notes, '') AS notes,
		COALESCE(p.first_seen_at, '') AS first_seen_at,
		COALESCE(p.last_seen_at, '') AS last_seen_at,
		COALESCE(p.created, '') AS created,
		COALESCE(p.connected_at, '') AS connected_at,
		COALESCE(p.is_connected, 0) AS is_connected,
		CAST(COALESCE(NULLIF(p.messages_count, ''), 0) AS INTEGER) AS messages_count,
		COALESCE(p.last_message_at, '') AS last_message_at,
		CAST(COALESCE(NULLIF(p.posts_count, ''), 0) AS INTEGER) AS posts_count,
		CAST(COALESCE(NULLIF(p.comments_count, ''), 0) AS INTEGER) AS comments_count,
		CAST(COALESCE(NULLIF(p.notifications_count, ''), 0) AS INTEGER) AS notifications_count,
		CAST(COALESCE(NULLIF(p.engagements_count, ''), 0) AS INTEGER) AS engagements_count,
		COALESCE(p.last_engagement_at, '') AS last_engagement_at,
		COALESCE(
			(SELECT m.conversation_id FROM messages m WHERE m.sender_profile_id = p.id AND TRIM(COALESCE(m.conversation_id, '')) != '' ORDER BY COALESCE(NULLIF(m.sent_at, ''), m.last_seen_at) DESC LIMIT 1),
			(SELECT cv.id FROM conversations cv WHERE cv.participant_profile_ids_json LIKE '%' || p.id || '%' ORDER BY COALESCE(NULLIF(cv.last_message_at, ''), cv.last_seen_at) DESC LIMIT 1),
			''
		) AS latest_conversation_id
		` + fromClause + filterWhere + ` ORDER BY ` + orderBy + ` LIMIT {:limit} OFFSET {:offset}`

	rows := make([]enrichedProfileRow, 0, limit)
	if err := app.DB().NewQuery(selectSQL).Bind(pageParams).All(&rows); err != nil {
		return nil, err
	}

	return map[string]any{
		"items":    rows,
		"total":    filteredTotal,
		"limit":    limit,
		"offset":   offset,
		"has_more": offset+len(rows) < filteredTotal,
		"summary": map[string]any{
			"total":           summary.Total,
			"full":            summary.Full,
			"card":            summary.Card,
			"ref":             summary.Ref,
			"with_messages":   summary.WithMessages,
			"with_engagement": summary.WithEngagement,
			"connected":       summary.Connected,
		},
	}, nil
}

// suggestProfiles provides sub-millisecond FTS5 prefix typeahead results for
// instant search dropdowns across thousands of profiles.
func suggestProfiles(app core.App, q string, limit int) (map[string]any, error) {
	if limit <= 0 {
		limit = 8
	}
	if limit > 20 {
		limit = 20
	}
	ftsQuery := buildProfilesFTSQuery(q)
	if ftsQuery == "" {
		return map[string]any{"items": []profileSuggestRow{}}, nil
	}
	rows := make([]profileSuggestRow, 0, limit)
	err := app.DB().NewQuery(`
		SELECT
			p.id,
			COALESCE(p.public_id, '') AS public_id,
			COALESCE(p.full_name, '') AS full_name,
			COALESCE(p.headline, '') AS headline,
			COALESCE(p.current_company, '') AS current_company,
			COALESCE(p.location, '') AS location,
			COALESCE(p.detail_level, 'ref') AS detail_level,
			COALESCE(p.connection_degree, '') AS connection_degree,
			COALESCE(p.is_connected, 0) AS is_connected,
			COALESCE(p.avatar_url, '') AS avatar_url,
			COALESCE(p.avatar_data, '') AS avatar_data,
			COALESCE(p.messages_count, 0) AS messages_count,
			COALESCE(p.last_engagement_at, '') AS last_engagement_at
		FROM profiles_fts f
		JOIN profiles p ON p.rowid = f.rowid
		WHERE profiles_fts MATCH {:fts}
		ORDER BY bm25(profiles_fts, 0.0, 12.0, 4.0, 6.0, 3.0, 2.0, 5.0, 2.0, 1.0) ASC, p.detail_rank DESC, p.last_engagement_at DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"fts": ftsQuery, "limit": limit}).All(&rows)
	if err != nil {
		return nil, err
	}
	return map[string]any{"items": rows}, nil
}

type enrichedConnectionRow struct {
	ID                 string `db:"id" json:"id"`
	ProfileID          string `db:"profile_id" json:"profile_id"`
	ConnectedAt        string `db:"connected_at" json:"connected_at"`
	ConnectedPrecision string `db:"connected_precision" json:"connected_precision"`
	Source             string `db:"source" json:"source"`
	Status             string `db:"status" json:"status"`
	Notes              string `db:"notes" json:"notes"`
	FirstSeenAt        string `db:"first_seen_at" json:"first_seen_at"`
	LastSeenAt         string `db:"last_seen_at" json:"last_seen_at"`
	PublicID           string `db:"public_id" json:"public_id"`
	MemberURN          string `db:"member_urn" json:"member_urn"`
	FullName           string `db:"full_name" json:"full_name"`
	Headline           string `db:"headline" json:"headline"`
	CurrentCompany     string `db:"current_company" json:"current_company"`
	CurrentTitle       string `db:"current_title" json:"current_title"`
	Location           string `db:"location" json:"location"`
	Industry           string `db:"industry" json:"industry"`
	ProfileURL         string `db:"profile_url" json:"profile_url"`
	Email              string `db:"email" json:"email"`
	FollowerCount      int    `db:"follower_count" json:"follower_count"`
	ConnectionDegree   string `db:"connection_degree" json:"connection_degree"`
	DetailLevel        string `db:"detail_level" json:"detail_level"`
	AvatarURL          string `db:"avatar_url" json:"avatar_url"`
	AvatarData         string `db:"avatar_data" json:"avatar_data"`
	MessagesCount      int    `db:"messages_count" json:"messages_count"`
	LastMessageAt      string `db:"last_message_at" json:"last_message_at"`
	PostsCount         int    `db:"posts_count" json:"posts_count"`
	CommentsCount      int    `db:"comments_count" json:"comments_count"`
	NotificationsCnt   int    `db:"notifications_count" json:"notifications_count"`
	EngagementsCount     int    `db:"engagements_count" json:"engagements_count"`
	LastEngagementAt     string `db:"last_engagement_at" json:"last_engagement_at"`
	LatestConversationID string `db:"latest_conversation_id" json:"latest_conversation_id"`
}

// listConnectionsEnriched returns paginated, FTS5-searchable connections joined
// with full profile metadata and precomputed engagement/message rollups.
func listConnectionsEnriched(app core.App, input map[string]any, limit, offset int) (map[string]any, error) {
	q := strings.TrimSpace(stringArg(input, "query"))
	detailFilter := strings.ToLower(strings.TrimSpace(stringArg(input, "detail_level")))
	sourceFilter := strings.ToLower(strings.TrimSpace(stringArg(input, "source")))
	sortBy := strings.ToLower(strings.TrimSpace(stringArg(input, "sort")))
	hasMessages := boolArg(input, "has_messages")
	hasEngagement := boolArg(input, "has_engagement")
	hasEmail := boolArg(input, "has_email")

	ftsQuery := buildProfilesFTSQuery(q)
	useFTS := ftsQuery != ""

	fromClause := "FROM connections c LEFT JOIN profiles p ON p.id = c.profile_id"
	baseClauses := []string{}
	baseParams := dbx.Params{}

	if useFTS {
		fromClause = "FROM profiles_fts f JOIN profiles p ON p.rowid = f.rowid JOIN connections c ON c.profile_id = p.id"
		baseClauses = append(baseClauses, "profiles_fts MATCH {:fts}")
		baseParams["fts"] = ftsQuery
	} else if q != "" {
		baseClauses = append(baseClauses, `(lower(COALESCE(p.full_name,'')) LIKE {:q} OR lower(COALESCE(p.headline,'')) LIKE {:q} OR lower(COALESCE(p.current_company,'')) LIKE {:q} OR lower(COALESCE(p.email,'')) LIKE {:q})`)
		baseParams["q"] = "%" + strings.ToLower(q) + "%"
	}

	baseWhere := ""
	if len(baseClauses) > 0 {
		baseWhere = " WHERE " + strings.Join(baseClauses, " AND ")
	}

	// 1. Summary counts for filter chips (fast indexed aggregate).
	var summary struct {
		Total          int `db:"total"`
		Full           int `db:"full_cnt"`
		Card           int `db:"card_cnt"`
		Ref            int `db:"ref_cnt"`
		WithMessages   int `db:"msg_cnt"`
		WithEngagement int `db:"eng_cnt"`
		WithEmail      int `db:"email_cnt"`
		FromExtension  int `db:"ext_cnt"`
		FromCSV        int `db:"csv_cnt"`
	}
	summarySQL := `SELECT
		COUNT(*) AS total,
		COALESCE(SUM(CASE WHEN COALESCE(p.detail_rank, 1) = 3 THEN 1 ELSE 0 END), 0) AS full_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.detail_rank, 1) = 2 THEN 1 ELSE 0 END), 0) AS card_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.detail_rank, 1) <= 1 THEN 1 ELSE 0 END), 0) AS ref_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.messages_count, 0) > 0 THEN 1 ELSE 0 END), 0) AS msg_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.engagements_count, 0) > 0 THEN 1 ELSE 0 END), 0) AS eng_cnt,
		COALESCE(SUM(CASE WHEN TRIM(COALESCE(p.email, '')) != '' THEN 1 ELSE 0 END), 0) AS email_cnt,
		COALESCE(SUM(CASE WHEN lower(COALESCE(c.source, '')) = 'extension' THEN 1 ELSE 0 END), 0) AS ext_cnt,
		COALESCE(SUM(CASE WHEN lower(COALESCE(c.source, '')) = 'csv_import' THEN 1 ELSE 0 END), 0) AS csv_cnt
		` + fromClause + baseWhere
	if err := app.DB().NewQuery(summarySQL).Bind(baseParams).One(&summary); err != nil {
		return nil, err
	}

	// 2. Active filter chips.
	filterClauses := append([]string{}, baseClauses...)
	filterParams := dbx.Params{}
	for k, v := range baseParams {
		filterParams[k] = v
	}
	switch detailFilter {
	case "full":
		filterClauses = append(filterClauses, "COALESCE(p.detail_rank, 1) = 3")
	case "card":
		filterClauses = append(filterClauses, "COALESCE(p.detail_rank, 1) = 2")
	case "ref":
		filterClauses = append(filterClauses, "COALESCE(p.detail_rank, 1) <= 1")
	}
	if sourceFilter == "extension" || sourceFilter == "csv_import" {
		filterClauses = append(filterClauses, "lower(COALESCE(c.source, '')) = {:src}")
		filterParams["src"] = sourceFilter
	}
	if hasMessages {
		filterClauses = append(filterClauses, "COALESCE(p.messages_count, 0) > 0")
	}
	if hasEngagement {
		filterClauses = append(filterClauses, "COALESCE(p.engagements_count, 0) > 0")
	}
	if hasEmail {
		filterClauses = append(filterClauses, "TRIM(COALESCE(p.email, '')) != ''")
	}

	filterWhere := ""
	if len(filterClauses) > 0 {
		filterWhere = " WHERE " + strings.Join(filterClauses, " AND ")
	}

	filteredTotal := summary.Total
	if detailFilter != "" || sourceFilter != "" || hasMessages || hasEngagement || hasEmail {
		var cntRow struct {
			Cnt int `db:"cnt"`
		}
		if err := app.DB().NewQuery(`SELECT COUNT(*) AS cnt ` + fromClause + filterWhere).Bind(filterParams).One(&cntRow); err != nil {
			return nil, err
		}
		filteredTotal = cntRow.Cnt
	}

	// 3. Indexed SQL ORDER BY + LIMIT/OFFSET.
	var orderBy string
	switch sortBy {
	case "relevance":
		if useFTS {
			orderBy = `bm25(profiles_fts, 0.0, 12.0, 4.0, 6.0, 3.0, 2.0, 5.0, 2.0, 1.0) ASC, c.connected_at DESC, c.last_seen_at DESC`
		} else {
			orderBy = `c.connected_at DESC, c.last_seen_at DESC`
		}
	case "last_engagement":
		orderBy = `COALESCE(p.last_engagement_at, '') DESC, COALESCE(p.engagements_count, 0) DESC, c.connected_at DESC`
	case "last_message":
		orderBy = `COALESCE(p.last_message_at, '') DESC, COALESCE(p.messages_count, 0) DESC, c.connected_at DESC`
	case "name":
		orderBy = `CASE WHEN TRIM(COALESCE(p.full_name, '')) = '' THEN 1 ELSE 0 END ASC, COALESCE(p.full_name, '') COLLATE NOCASE ASC, c.id ASC`
	case "followers":
		orderBy = `COALESCE(p.follower_count, 0) DESC, c.connected_at DESC`
	case "richness":
		orderBy = `COALESCE(p.detail_rank, 1) DESC, COALESCE(p.follower_count, 0) DESC, c.connected_at DESC`
	default: // "connected_at"
		orderBy = `c.connected_at DESC, c.last_seen_at DESC`
	}

	pageParams := dbx.Params{"limit": limit, "offset": offset}
	for k, v := range filterParams {
		pageParams[k] = v
	}

	selectSQL := `SELECT
		c.id,
		c.profile_id,
		COALESCE(c.connected_at, '') AS connected_at,
		COALESCE(c.connected_precision, '') AS connected_precision,
		COALESCE(c.source, '') AS source,
		COALESCE(c.status, '') AS status,
		COALESCE(c.notes, '') AS notes,
		COALESCE(c.first_seen_at, '') AS first_seen_at,
		COALESCE(c.last_seen_at, '') AS last_seen_at,
		COALESCE(p.public_id, '') AS public_id,
		COALESCE(p.member_urn, '') AS member_urn,
		COALESCE(p.full_name, '') AS full_name,
		COALESCE(p.headline, '') AS headline,
		COALESCE(p.current_company, '') AS current_company,
		COALESCE(p.current_title, '') AS current_title,
		COALESCE(p.location, '') AS location,
		COALESCE(p.industry, '') AS industry,
		COALESCE(p.profile_url, '') AS profile_url,
		COALESCE(p.email, '') AS email,
		CAST(COALESCE(NULLIF(p.follower_count, ''), 0) AS INTEGER) AS follower_count,
		COALESCE(NULLIF(p.connection_degree, ''), '1st') AS connection_degree,
		COALESCE(NULLIF(p.detail_level, ''), 'card') AS detail_level,
		COALESCE(p.avatar_url, '') AS avatar_url,
		COALESCE(p.avatar_data, '') AS avatar_data,
		CAST(COALESCE(NULLIF(p.messages_count, ''), 0) AS INTEGER) AS messages_count,
		COALESCE(p.last_message_at, '') AS last_message_at,
		CAST(COALESCE(NULLIF(p.posts_count, ''), 0) AS INTEGER) AS posts_count,
		CAST(COALESCE(NULLIF(p.comments_count, ''), 0) AS INTEGER) AS comments_count,
		CAST(COALESCE(NULLIF(p.notifications_count, ''), 0) AS INTEGER) AS notifications_count,
		CAST(COALESCE(NULLIF(p.engagements_count, ''), 0) AS INTEGER) AS engagements_count,
		COALESCE(p.last_engagement_at, '') AS last_engagement_at,
		COALESCE(
			(SELECT m.conversation_id FROM messages m WHERE m.sender_profile_id = c.profile_id AND TRIM(COALESCE(m.conversation_id, '')) != '' ORDER BY COALESCE(NULLIF(m.sent_at, ''), m.last_seen_at) DESC LIMIT 1),
			(SELECT cv.id FROM conversations cv WHERE cv.participant_profile_ids_json LIKE '%' || c.profile_id || '%' ORDER BY COALESCE(NULLIF(cv.last_message_at, ''), cv.last_seen_at) DESC LIMIT 1),
			''
		) AS latest_conversation_id
		` + fromClause + filterWhere + ` ORDER BY ` + orderBy + ` LIMIT {:limit} OFFSET {:offset}`

	rows := make([]enrichedConnectionRow, 0, limit)
	if err := app.DB().NewQuery(selectSQL).Bind(pageParams).All(&rows); err != nil {
		return nil, err
	}

	return map[string]any{
		"items":    rows,
		"total":    filteredTotal,
		"limit":    limit,
		"offset":   offset,
		"has_more": offset+len(rows) < filteredTotal,
		"summary": map[string]any{
			"total":           summary.Total,
			"full":            summary.Full,
			"card":            summary.Card,
			"ref":             summary.Ref,
			"with_messages":   summary.WithMessages,
			"with_engagement": summary.WithEngagement,
			"with_email":      summary.WithEmail,
			"from_extension":  summary.FromExtension,
			"from_csv":        summary.FromCSV,
		},
	}, nil
}

// suggestConnections provides sub-millisecond FTS5 prefix typeahead restricted
// to 1st-degree connections.
func suggestConnections(app core.App, q string, limit int) (map[string]any, error) {
	if limit <= 0 {
		limit = 8
	}
	if limit > 20 {
		limit = 20
	}
	ftsQuery := buildProfilesFTSQuery(q)
	if ftsQuery == "" {
		return map[string]any{"items": []profileSuggestRow{}}, nil
	}
	rows := make([]profileSuggestRow, 0, limit)
	err := app.DB().NewQuery(`
		SELECT
			p.id,
			COALESCE(p.public_id, '') AS public_id,
			COALESCE(p.full_name, '') AS full_name,
			COALESCE(p.headline, '') AS headline,
			COALESCE(p.current_company, '') AS current_company,
			COALESCE(p.location, '') AS location,
			COALESCE(p.detail_level, 'card') AS detail_level,
			COALESCE(p.connection_degree, '1st') AS connection_degree,
			COALESCE(p.is_connected, 1) AS is_connected,
			COALESCE(p.avatar_url, '') AS avatar_url,
			COALESCE(p.avatar_data, '') AS avatar_data,
			COALESCE(p.messages_count, 0) AS messages_count,
			COALESCE(p.last_engagement_at, '') AS last_engagement_at
		FROM profiles_fts f
		JOIN profiles p ON p.rowid = f.rowid
		JOIN connections c ON c.profile_id = p.id
		WHERE profiles_fts MATCH {:fts}
		ORDER BY bm25(profiles_fts, 0.0, 12.0, 4.0, 6.0, 3.0, 2.0, 5.0, 2.0, 1.0) ASC, c.connected_at DESC, c.last_seen_at DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"fts": ftsQuery, "limit": limit}).All(&rows)
	if err != nil {
		return nil, err
	}
	return map[string]any{"items": rows}, nil
}

type enrichedFollowRow struct {
	ID               string `db:"id" json:"id"`
	ProfileID        string `db:"profile_id" json:"profile_id"`
	Direction        string `db:"direction" json:"direction"`
	IsMutual         bool   `db:"is_mutual" json:"is_mutual"`
	Source           string `db:"source" json:"source"`
	FirstSeenAt      string `db:"first_seen_at" json:"first_seen_at"`
	LastSeenAt       string `db:"last_seen_at" json:"last_seen_at"`
	PublicID         string `db:"public_id" json:"public_id"`
	MemberURN        string `db:"member_urn" json:"member_urn"`
	FullName         string `db:"full_name" json:"full_name"`
	Headline         string `db:"headline" json:"headline"`
	CurrentCompany   string `db:"current_company" json:"current_company"`
	CurrentTitle     string `db:"current_title" json:"current_title"`
	Location         string `db:"location" json:"location"`
	Industry         string `db:"industry" json:"industry"`
	ProfileURL       string `db:"profile_url" json:"profile_url"`
	Email            string `db:"email" json:"email"`
	FollowerCount    int    `db:"follower_count" json:"follower_count"`
	ConnectionDegree string `db:"connection_degree" json:"connection_degree"`
	IsConnected      bool   `db:"is_connected" json:"is_connected"`
	DetailLevel      string `db:"detail_level" json:"detail_level"`
	AvatarURL        string `db:"avatar_url" json:"avatar_url"`
	AvatarData       string `db:"avatar_data" json:"avatar_data"`
	MessagesCount        int    `db:"messages_count" json:"messages_count"`
	LastMessageAt        string `db:"last_message_at" json:"last_message_at"`
	EngagementsCount     int    `db:"engagements_count" json:"engagements_count"`
	LastEngagementAt     string `db:"last_engagement_at" json:"last_engagement_at"`
	LatestConversationID string `db:"latest_conversation_id" json:"latest_conversation_id"`
}

// listFollowsEnriched returns paginated, FTS5-searchable followers or following
// records joined with rich profile metadata and precomputed engagement rollups.
func listFollowsEnriched(app core.App, input map[string]any, limit, offset int) (map[string]any, error) {
	dir := strings.ToLower(strings.TrimSpace(stringArg(input, "direction")))
	if dir != "follower" && dir != "following" {
		dir = "follower"
	}
	q := strings.TrimSpace(stringArg(input, "query"))
	detailFilter := strings.ToLower(strings.TrimSpace(stringArg(input, "detail_level")))
	connFilter := strings.ToLower(strings.TrimSpace(stringArg(input, "connected_filter")))
	sortBy := strings.ToLower(strings.TrimSpace(stringArg(input, "sort")))
	mutualOnly := boolArg(input, "mutual_only")
	hasMessages := boolArg(input, "has_messages")
	hasEngagement := boolArg(input, "has_engagement")

	ftsQuery := buildProfilesFTSQuery(q)
	useFTS := ftsQuery != ""

	fromClause := "FROM follows fl LEFT JOIN profiles p ON p.id = fl.profile_id"
	baseClauses := []string{"fl.direction = {:dir}"}
	baseParams := dbx.Params{"dir": dir}

	if useFTS {
		fromClause = "FROM profiles_fts f JOIN profiles p ON p.rowid = f.rowid JOIN follows fl ON fl.profile_id = p.id"
		baseClauses = append(baseClauses, "profiles_fts MATCH {:fts}")
		baseParams["fts"] = ftsQuery
	} else if q != "" {
		baseClauses = append(baseClauses, `(lower(COALESCE(p.full_name,'')) LIKE {:q} OR lower(COALESCE(p.headline,'')) LIKE {:q} OR lower(COALESCE(p.current_company,'')) LIKE {:q})`)
		baseParams["q"] = "%" + strings.ToLower(q) + "%"
	}
	baseWhere := " WHERE " + strings.Join(baseClauses, " AND ")

	// 1. Summary chip counts (single indexed aggregate).
	var summary struct {
		Total          int `db:"total"`
		Connected      int `db:"conn_cnt"`
		NotConnected   int `db:"not_conn_cnt"`
		Mutual         int `db:"mutual_cnt"`
		Full           int `db:"full_cnt"`
		Card           int `db:"card_cnt"`
		Ref            int `db:"ref_cnt"`
		WithMessages   int `db:"msg_cnt"`
		WithEngagement int `db:"eng_cnt"`
	}
	summarySQL := `SELECT
		COUNT(*) AS total,
		COALESCE(SUM(CASE WHEN COALESCE(p.is_connected, 0) = 1 THEN 1 ELSE 0 END), 0) AS conn_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.is_connected, 0) = 0 THEN 1 ELSE 0 END), 0) AS not_conn_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(fl.is_mutual, 0) = 1 THEN 1 ELSE 0 END), 0) AS mutual_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.detail_rank, 1) = 3 THEN 1 ELSE 0 END), 0) AS full_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.detail_rank, 1) = 2 THEN 1 ELSE 0 END), 0) AS card_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.detail_rank, 1) <= 1 THEN 1 ELSE 0 END), 0) AS ref_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.messages_count, 0) > 0 THEN 1 ELSE 0 END), 0) AS msg_cnt,
		COALESCE(SUM(CASE WHEN COALESCE(p.engagements_count, 0) > 0 THEN 1 ELSE 0 END), 0) AS eng_cnt
		` + fromClause + baseWhere
	if err := app.DB().NewQuery(summarySQL).Bind(baseParams).One(&summary); err != nil {
		return nil, err
	}

	// 2. Apply active filter chips.
	filterClauses := append([]string{}, baseClauses...)
	filterParams := dbx.Params{}
	for k, v := range baseParams {
		filterParams[k] = v
	}
	switch detailFilter {
	case "full":
		filterClauses = append(filterClauses, "COALESCE(p.detail_rank, 1) = 3")
	case "card":
		filterClauses = append(filterClauses, "COALESCE(p.detail_rank, 1) = 2")
	case "ref":
		filterClauses = append(filterClauses, "COALESCE(p.detail_rank, 1) <= 1")
	}
	switch connFilter {
	case "connected":
		filterClauses = append(filterClauses, "COALESCE(p.is_connected, 0) = 1")
	case "not_connected":
		filterClauses = append(filterClauses, "COALESCE(p.is_connected, 0) = 0")
	}
	if mutualOnly {
		filterClauses = append(filterClauses, "COALESCE(fl.is_mutual, 0) = 1")
	}
	if hasMessages {
		filterClauses = append(filterClauses, "COALESCE(p.messages_count, 0) > 0")
	}
	if hasEngagement {
		filterClauses = append(filterClauses, "COALESCE(p.engagements_count, 0) > 0")
	}
	filterWhere := " WHERE " + strings.Join(filterClauses, " AND ")

	filteredTotal := summary.Total
	if detailFilter != "" || connFilter != "" || mutualOnly || hasMessages || hasEngagement {
		var cntRow struct {
			Cnt int `db:"cnt"`
		}
		if err := app.DB().NewQuery(`SELECT COUNT(*) AS cnt ` + fromClause + filterWhere).Bind(filterParams).One(&cntRow); err != nil {
			return nil, err
		}
		filteredTotal = cntRow.Cnt
	}

	// 3. Indexed SQL ORDER BY + LIMIT/OFFSET.
	var orderBy string
	switch sortBy {
	case "relevance":
		if useFTS {
			orderBy = `bm25(profiles_fts, 0.0, 12.0, 4.0, 6.0, 3.0, 2.0, 5.0, 2.0, 1.0) ASC, fl.last_seen_at DESC`
		} else {
			orderBy = `fl.first_seen_at DESC, fl.last_seen_at DESC`
		}
	case "last_engagement":
		orderBy = `p.last_engagement_at DESC, p.engagements_count DESC, fl.last_seen_at DESC`
	case "last_message":
		orderBy = `p.last_message_at DESC, p.messages_count DESC, fl.last_seen_at DESC`
	case "followers":
		orderBy = `p.follower_count DESC, fl.last_seen_at DESC`
	case "name":
		orderBy = `CASE WHEN TRIM(COALESCE(p.full_name, '')) = '' THEN 1 ELSE 0 END ASC, p.full_name COLLATE NOCASE ASC, fl.id ASC`
	case "richness":
		orderBy = `p.detail_rank DESC, p.follower_count DESC, fl.last_seen_at DESC`
	default: // "recent"
		orderBy = `fl.first_seen_at DESC, fl.last_seen_at DESC`
	}

	pageParams := dbx.Params{"limit": limit, "offset": offset}
	for k, v := range filterParams {
		pageParams[k] = v
	}

	selectSQL := `SELECT
		fl.id,
		fl.profile_id,
		fl.direction,
		COALESCE(fl.is_mutual, 0) AS is_mutual,
		COALESCE(fl.source, '') AS source,
		COALESCE(fl.first_seen_at, '') AS first_seen_at,
		COALESCE(fl.last_seen_at, '') AS last_seen_at,
		COALESCE(p.public_id, '') AS public_id,
		COALESCE(p.member_urn, '') AS member_urn,
		COALESCE(p.full_name, '') AS full_name,
		COALESCE(p.headline, '') AS headline,
		COALESCE(p.current_company, '') AS current_company,
		COALESCE(p.current_title, '') AS current_title,
		COALESCE(p.location, '') AS location,
		COALESCE(p.industry, '') AS industry,
		COALESCE(p.profile_url, '') AS profile_url,
		COALESCE(p.email, '') AS email,
		CAST(COALESCE(NULLIF(p.follower_count, ''), 0) AS INTEGER) AS follower_count,
		COALESCE(p.connection_degree, '') AS connection_degree,
		COALESCE(p.is_connected, 0) AS is_connected,
		COALESCE(NULLIF(p.detail_level, ''), 'card') AS detail_level,
		COALESCE(p.avatar_url, '') AS avatar_url,
		COALESCE(p.avatar_data, '') AS avatar_data,
		CAST(COALESCE(NULLIF(p.messages_count, ''), 0) AS INTEGER) AS messages_count,
		COALESCE(p.last_message_at, '') AS last_message_at,
		CAST(COALESCE(NULLIF(p.engagements_count, ''), 0) AS INTEGER) AS engagements_count,
		COALESCE(p.last_engagement_at, '') AS last_engagement_at,
		COALESCE(
			(SELECT m.conversation_id FROM messages m WHERE m.sender_profile_id = fl.profile_id AND TRIM(COALESCE(m.conversation_id, '')) != '' ORDER BY COALESCE(NULLIF(m.sent_at, ''), m.last_seen_at) DESC LIMIT 1),
			(SELECT cv.id FROM conversations cv WHERE cv.participant_profile_ids_json LIKE '%' || fl.profile_id || '%' ORDER BY COALESCE(NULLIF(cv.last_message_at, ''), cv.last_seen_at) DESC LIMIT 1),
			''
		) AS latest_conversation_id
		` + fromClause + filterWhere + ` ORDER BY ` + orderBy + ` LIMIT {:limit} OFFSET {:offset}`

	rows := make([]enrichedFollowRow, 0, limit)
	if err := app.DB().NewQuery(selectSQL).Bind(pageParams).All(&rows); err != nil {
		return nil, err
	}

	return map[string]any{
		"items":     rows,
		"direction": dir,
		"total":     filteredTotal,
		"limit":     limit,
		"offset":    offset,
		"has_more":  offset+len(rows) < filteredTotal,
		"summary": map[string]any{
			"total":           summary.Total,
			"connected":       summary.Connected,
			"not_connected":   summary.NotConnected,
			"mutual":          summary.Mutual,
			"full":            summary.Full,
			"card":            summary.Card,
			"ref":             summary.Ref,
			"with_messages":   summary.WithMessages,
			"with_engagement": summary.WithEngagement,
		},
	}, nil
}

// suggestFollows provides sub-millisecond FTS5 prefix typeahead scoped to
// either "follower" or "following".
func suggestFollows(app core.App, dir, q string, limit int) (map[string]any, error) {
	dir = strings.ToLower(strings.TrimSpace(dir))
	if dir != "follower" && dir != "following" {
		dir = "follower"
	}
	if limit <= 0 {
		limit = 8
	}
	if limit > 20 {
		limit = 20
	}
	ftsQuery := buildProfilesFTSQuery(q)
	if ftsQuery == "" {
		return map[string]any{"items": []profileSuggestRow{}}, nil
	}
	rows := make([]profileSuggestRow, 0, limit)
	err := app.DB().NewQuery(`
		SELECT
			p.id,
			COALESCE(p.public_id, '') AS public_id,
			COALESCE(p.full_name, '') AS full_name,
			COALESCE(p.headline, '') AS headline,
			COALESCE(p.current_company, '') AS current_company,
			COALESCE(p.location, '') AS location,
			COALESCE(p.detail_level, 'card') AS detail_level,
			COALESCE(p.connection_degree, '') AS connection_degree,
			COALESCE(p.is_connected, 0) AS is_connected,
			COALESCE(p.avatar_url, '') AS avatar_url,
			COALESCE(p.avatar_data, '') AS avatar_data,
			COALESCE(p.messages_count, 0) AS messages_count,
			COALESCE(p.last_engagement_at, '') AS last_engagement_at
		FROM profiles_fts f
		JOIN profiles p ON p.rowid = f.rowid
		JOIN follows fl ON fl.profile_id = p.id
		WHERE profiles_fts MATCH {:fts} AND fl.direction = {:dir}
		ORDER BY bm25(profiles_fts, 0.0, 12.0, 4.0, 6.0, 3.0, 2.0, 5.0, 2.0, 1.0) ASC, fl.last_seen_at DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"fts": ftsQuery, "dir": dir, "limit": limit}).All(&rows)
	if err != nil {
		return nil, err
	}
	return map[string]any{"items": rows}, nil
}

type enrichedNotificationRow struct {
	ID              string `db:"id" json:"id"`
	Kind            string `db:"kind" json:"kind"`
	ActorProfileID  string `db:"actor_profile_id" json:"actor_profile_id"`
	ActorName       string `db:"actor_name" json:"actor_name"`
	ActorPublicID   string `db:"actor_public_id" json:"actor_public_id"`
	ActorProfileURL string `db:"actor_profile_url" json:"actor_profile_url"`
	ActorHeadline   string `db:"actor_headline" json:"actor_headline"`
	ActorAvatarURL  string `db:"actor_avatar_url" json:"actor_avatar_url"`
	ActorAvatarData string `db:"actor_avatar_data" json:"actor_avatar_data"`
	Text            string `db:"text" json:"text"`
	TargetURL       string `db:"target_url" json:"target_url"`
	TargetPostID    string `db:"-" json:"target_post_id,omitempty"`
	TargetTrackedID string `db:"-" json:"target_tracked_id,omitempty"`
	OccurredAt      string `db:"occurred_at" json:"occurred_at"`
	LastSeenAt      string `db:"last_seen_at" json:"last_seen_at"`
	IsRead          bool   `db:"is_read" json:"is_read"`
}

var (
	notifActorFollowedRe   = regexp.MustCompile(`(?i)^you recently followed\s+([^.!?\n:]{2,70})`)
	notifActorPossessiveRe = regexp.MustCompile(`^([A-ZÀ-ÖØ-Þ][^.!?\n:'’]{1,65}?)(?:'s|’s)\s+(?:connection|post|comment|article|newsletter|event|live|poll|video|company|page)\b`)
	notifActorVerbRe       = regexp.MustCompile(`^([A-ZÀ-ÖØ-Þ][^.!?\n:]{1,65}?)\s+(?:reposted|posted|commented|replied|reacted|liked|celebrated|loved|supported|mentioned|shared|published|started|is live|endorsed|congratulated|accepted|invited|sent|viewed|followed|tagged|and \d+ others?)\b`)
)

// extractNotificationActorName infers a person's display name from LinkedIn
// notification text when actor_name was not explicitly stored.
func extractNotificationActorName(text string) string {
	firstLine := strings.TrimSpace(strings.SplitN(strings.TrimSpace(text), "\n", 2)[0])
	firstLine = strings.TrimPrefix(firstLine, "> ")
	if firstLine == "" {
		return ""
	}
	low := strings.ToLower(firstLine)
	if strings.HasPrefix(low, "your post ") ||
		strings.HasPrefix(low, "your comment ") ||
		strings.HasPrefix(low, "your profile ") ||
		strings.HasPrefix(low, "your article ") ||
		strings.HasPrefix(low, "you appeared in ") ||
		strings.HasPrefix(low, "people viewed ") ||
		strings.HasPrefix(low, "congratulate ") {
		return ""
	}
	for _, re := range []*regexp.Regexp{notifActorFollowedRe, notifActorPossessiveRe, notifActorVerbRe} {
		if m := re.FindStringSubmatch(firstLine); len(m) > 1 {
			cand := strings.TrimSpace(strings.Trim(m[1], ".,:;!?\"'()"))
			words := strings.Fields(cand)
			if len(words) >= 1 && len(words) <= 6 && !strings.EqualFold(cand, "you") && !strings.EqualFold(cand, "your") && !strings.EqualFold(cand, "someone") {
				return cand
			}
		}
	}
	return ""
}

// listNotificationsEnriched returns notifications joined with actor profile
// metadata (including stored avatar_data). When an older notification lacks
// actor_profile_id, it resolves the actor against profiles by inferred name
// so existing notifications immediately display circular LinkedIn avatars.
func listNotificationsEnriched(app core.App, input map[string]any, limit, offset int) (map[string]any, error) {
	q := strings.TrimSpace(stringArg(input, "query"))
	clauses := []string{}
	params := dbx.Params{"limit": limit, "offset": offset}
	if q != "" {
		clauses = append(clauses, `(lower(COALESCE(n.text,'')) LIKE {:q} OR lower(COALESCE(n.actor_name,'')) LIKE {:q} OR lower(COALESCE(p.full_name,'')) LIKE {:q} OR lower(COALESCE(n.kind,'')) LIKE {:q})`)
		params["q"] = "%" + strings.ToLower(q) + "%"
	}
	whereSQL := ""
	if len(clauses) > 0 {
		whereSQL = " WHERE " + strings.Join(clauses, " AND ")
	}

	sql := `SELECT
		n.id,
		COALESCE(n.kind, '') AS kind,
		COALESCE(n.actor_profile_id, '') AS actor_profile_id,
		COALESCE(NULLIF(n.actor_name, ''), COALESCE(p.full_name, '')) AS actor_name,
		COALESCE(p.public_id, '') AS actor_public_id,
		COALESCE(p.profile_url, '') AS actor_profile_url,
		COALESCE(p.headline, '') AS actor_headline,
		COALESCE(p.avatar_url, '') AS actor_avatar_url,
		COALESCE(p.avatar_data, '') AS actor_avatar_data,
		COALESCE(n.text, '') AS text,
		COALESCE(n.target_url, '') AS target_url,
		COALESCE(n.occurred_at, '') AS occurred_at,
		COALESCE(n.last_seen_at, '') AS last_seen_at,
		COALESCE(n.is_read, 0) AS is_read
		FROM notifications n
		LEFT JOIN profiles p ON p.id = n.actor_profile_id` +
		whereSQL +
		` ORDER BY COALESCE(NULLIF(n.occurred_at, ''), n.last_seen_at) DESC, n.last_seen_at DESC LIMIT {:limit} OFFSET {:offset}`

	rows := make([]enrichedNotificationRow, 0, limit)
	if err := app.DB().NewQuery(sql).Bind(params).All(&rows); err != nil {
		return nil, err
	}

	// Collect candidate actor names for rows missing an avatar or profile link.
	needLookup := map[string]bool{}
	inferredNames := make([]string, len(rows))
	for i := range rows {
		if rows[i].ActorName == "" {
			if inferred := extractNotificationActorName(rows[i].Text); inferred != "" {
				rows[i].ActorName = inferred
			}
		}
		if rows[i].ActorAvatarData == "" || rows[i].ActorProfileID == "" {
			name := strings.TrimSpace(rows[i].ActorName)
			if name == "" {
				name = extractNotificationActorName(rows[i].Text)
			}
			if name != "" {
				inferredNames[i] = strings.ToLower(name)
				needLookup[inferredNames[i]] = true
			}
		}
	}

	if len(needLookup) > 0 {
		type actorMatch struct {
			ID         string `db:"id"`
			FullName   string `db:"full_name"`
			PublicID   string `db:"public_id"`
			ProfileURL string `db:"profile_url"`
			Headline   string `db:"headline"`
			AvatarURL  string `db:"avatar_url"`
			AvatarData string `db:"avatar_data"`
		}
		namesList := make([]any, 0, len(needLookup))
		placeholders := make([]string, 0, len(needLookup))
		bind := dbx.Params{}
		idx := 0
		for k := range needLookup {
			pname := "n" + string(rune('a'+(idx%26))) + string(rune('0'+(idx/26)%10)) + string(rune('0'+(idx/260)%10))
			placeholders = append(placeholders, "{:"+pname+"}")
			bind[pname] = k
			namesList = append(namesList, k)
			idx++
		}
		_ = namesList
		var matches []actorMatch
		lookupSQL := `SELECT
			id,
			COALESCE(full_name, '') AS full_name,
			COALESCE(public_id, '') AS public_id,
			COALESCE(profile_url, '') AS profile_url,
			COALESCE(headline, '') AS headline,
			COALESCE(avatar_url, '') AS avatar_url,
			COALESCE(avatar_data, '') AS avatar_data
			FROM profiles
			WHERE lower(TRIM(COALESCE(full_name, ''))) IN (` + strings.Join(placeholders, ",") + `)
			ORDER BY CASE WHEN TRIM(COALESCE(avatar_data, '')) != '' THEN 1 ELSE 0 END DESC,
			         COALESCE(detail_rank, 1) DESC,
			         last_seen_at DESC`
		if err := app.DB().NewQuery(lookupSQL).Bind(bind).All(&matches); err == nil {
			byName := map[string]actorMatch{}
			for _, m := range matches {
				key := strings.ToLower(strings.TrimSpace(m.FullName))
				if key == "" {
					continue
				}
				if _, exists := byName[key]; !exists {
					byName[key] = m
				}
			}
			for i := range rows {
				key := inferredNames[i]
				if key == "" {
					continue
				}
				if m, ok := byName[key]; ok {
					if rows[i].ActorProfileID == "" {
						rows[i].ActorProfileID = m.ID
					}
					if rows[i].ActorName == "" {
						rows[i].ActorName = m.FullName
					}
					if rows[i].ActorPublicID == "" {
						rows[i].ActorPublicID = m.PublicID
					}
					if rows[i].ActorProfileURL == "" {
						rows[i].ActorProfileURL = m.ProfileURL
					}
					if rows[i].ActorHeadline == "" {
						rows[i].ActorHeadline = m.Headline
					}
					if rows[i].ActorAvatarURL == "" {
						rows[i].ActorAvatarURL = m.AvatarURL
					}
					if rows[i].ActorAvatarData == "" {
						rows[i].ActorAvatarData = m.AvatarData
					}
				}
			}
		}
	}

	// Resolve internal Pulse post / tracked_post links for notifications pointing to a captured LinkedIn post.
	for i := range rows {
		if rows[i].TargetURL == "" {
			continue
		}
		postURN, canonicalURL, _ := ExtractPostRefFromURL(rows[i].TargetURL)
		if postURN == "" && canonicalURL == "" {
			continue
		}
		if pRec := findExistingPost(app, postURN, canonicalURL); pRec != nil {
			rows[i].TargetPostID = pRec.Id
			if tpRec, err := app.FindFirstRecordByFilter("tracked_posts", "post_id = {:pid}", dbx.Params{"pid": pRec.Id}); err == nil && tpRec != nil {
				rows[i].TargetTrackedID = tpRec.Id
			}
		}
	}

	return map[string]any{
		"items":  rows,
		"limit":  limit,
		"offset": offset,
	}, nil
}
