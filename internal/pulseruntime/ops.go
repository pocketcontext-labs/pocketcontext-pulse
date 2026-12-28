package pulseruntime

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/buildinfo"
)

// ReadOps returns the canonical list of all read operations handled by DispatchRead.
func ReadOps() []string {
	return []string{
		"workspace.info",
		"stats.overview",
		"search.global",
		"search.suggest",
		"profile.list",
		"profile.suggest",
		"profile.get",
		"connection.list",
		"connection.suggest",
		"follow.list",
		"follow.suggest",
		"post.list",
		"post.get",
		"my_posts.list",
		"tracked_post.list",
		"tracked_post.get",
		"conversation.list",
		"conversation.for_profile",
		"conversation.get",
		"message.get",
		"comment.get",
		"notification.list",
		"catchup.list",
		"organization.list",
		"organization.get",
		"ingest.runs",
		"enrichment.queue",
		"token.list",
		"settings.get",
	}
}

// WriteOps returns the canonical list of all write operations handled by DispatchWrite.
func WriteOps() []string {
	return []string{
		"ingest.batch",
		"import.csv",
		"profile.note",
		"profile.avatar",
		"connection.note",
		"conversation.note",
		"tracked_post.add",
		"tracked_post.update",
		"tracked_post.delete",
		"sync.request",
		"token.create",
		"token.revoke",
		"settings.mcp_redirects.set",
	}
}

// DispatchRead executes a single authenticated Pulse read operation.
func DispatchRead(app core.App, r *http.Request, op string, input map[string]any) (any, error) {
	switch op {
	case "workspace.info":
		counts, err := overviewCounts(app)
		if err != nil {
			return nil, err
		}
		redirects, _ := MCPRedirectExceptions(app)
		return map[string]any{
			"app":                     "pocketcontext-pulse",
			"display_name":            "PocketContext Pulse",
			"version":                 buildinfo.Version,
			"commit":                  buildinfo.Commit,
			"drop_domain":             os.Getenv("DROP_DOMAIN"),
			"drop_app_manage_url":     os.Getenv("DROP_APP_MANAGE_URL"),
			"drop_app_support_url":    os.Getenv("DROP_APP_SUPPORT_URL"),
			"mcp_redirect_exceptions": redirects,
			"counts":                  counts,
			"read_ops":                ReadOps(),
			"write_ops":               WriteOps(),
			"extension":               ExtensionMetadata(app),
			"portable_backup": map[string]any{
				"format":       "drop-backup/v1",
				"backup_path":  "/api/pulse/portable-backup",
				"restore_path": "/api/pulse/portable-restore",
				"max_bytes":    portableRestoreMaxBytes,
			},
		}, nil

	case "stats.overview":
		counts, err := overviewCounts(app)
		if err != nil {
			return nil, err
		}
		runs, _ := listRecords(app, "ingest_runs", "", "-created", 10, 0)
		return map[string]any{
			"counts":      counts,
			"recent_runs": runs,
		}, nil

	case "profile.list":
		limit, offset := pageBounds(input, 48, 250)
		return listProfilesEnriched(app, input, limit, offset)

	case "profile.suggest":
		limit, _ := pageBounds(input, 8, 20)
		q := strings.TrimSpace(stringArg(input, "query"))
		return suggestProfiles(app, q, limit)

	case "profile.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("profiles", id)
		if err != nil {
			return nil, notFound("profile not found")
		}
		aliases, _ := listRecordsFiltered(app, "profile_aliases", "profile_id = {:id}", dbx.Params{"id": id}, "-last_seen_at", 20, 0)
		posts, _ := listRecordsFiltered(app, "posts", "author_profile_id = {:id}", dbx.Params{"id": id}, "-published_at,-last_seen_at", 20, 0)
		conns, _ := listRecordsFiltered(app, "connections", "profile_id = {:id}", dbx.Params{"id": id}, "-last_seen_at", 5, 0)
		msgs, _ := listRecordsFiltered(app, "messages", "sender_profile_id = {:id}", dbx.Params{"id": id}, "-sent_at,-last_seen_at", 20, 0)
		convs, latestConvID := findConversationsForProfile(app, id, 10)
		experiences := listProfileExperiences(app, id)
		return map[string]any{
			"profile":                recordToMap(rec),
			"aliases":                aliases,
			"connections":            conns,
			"posts":                  posts,
			"messages":               msgs,
			"conversations":          convs,
			"latest_conversation_id": latestConvID,
			"experiences":            experiences,
		}, nil

	case "connection.list":
		limit, offset := pageBounds(input, 48, 250)
		return listConnectionsEnriched(app, input, limit, offset)

	case "connection.suggest":
		limit, _ := pageBounds(input, 8, 20)
		q := strings.TrimSpace(stringArg(input, "query"))
		return suggestConnections(app, q, limit)

	case "follow.list":
		limit, offset := pageBounds(input, 48, 250)
		return listFollowsEnriched(app, input, limit, offset)

	case "follow.suggest":
		limit, _ := pageBounds(input, 8, 20)
		dir := strings.TrimSpace(stringArg(input, "direction"))
		q := strings.TrimSpace(stringArg(input, "query"))
		return suggestFollows(app, dir, q, limit)

	case "post.list":
		limit, offset := pageBounds(input, 50, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		includeSponsored := boolArg(input, "include_sponsored")
		clauses := []string{}
		params := dbx.Params{}
		if !includeSponsored {
			clauses = append(clauses, "is_sponsored = false")
		}
		if q != "" {
			clauses = append(clauses, "(text ~ {:q} || author_name ~ {:q})")
			params["q"] = q
		}
		recs, err := app.FindRecordsByFilter("posts", strings.Join(clauses, " && "), "-published_at,-last_seen_at", limit, offset, params)
		if err != nil {
			return nil, err
		}
		items := make([]map[string]any, 0, len(recs))
		for _, rec := range recs {
			items = append(items, enrichPostMapWithAuthor(app, rec))
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

	case "post.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("posts", id)
		if err != nil {
			return nil, notFound("post not found")
		}
		commentRecs, _ := app.FindRecordsByFilter("comments", "post_id = {:id}", "-published_at,-created", 500, 0, dbx.Params{"id": id})
		enrichedPost := enrichPostMapWithAuthor(app, rec)
		threads := buildCommentThreads(app, rec, enrichedPost, commentRecs)
		comments := make([]map[string]any, 0, len(commentRecs))
		for _, c := range commentRecs {
			cm := recordToMap(c)
			if pid := strings.TrimSpace(c.GetString("author_profile_id")); pid != "" {
				if pRec, err := app.FindRecordById("profiles", pid); err == nil && pRec != nil {
					if ad := strings.TrimSpace(pRec.GetString("avatar_data")); ad != "" {
						cm["author_avatar_data"] = ad
					}
					if hl := strings.TrimSpace(pRec.GetString("headline")); hl != "" {
						cm["author_headline"] = hl
					}
					if pu := strings.TrimSpace(pRec.GetString("profile_url")); pu != "" {
						cm["author_profile_url"] = pu
					}
				}
			}
			comments = append(comments, cm)
		}
		return map[string]any{
			"post":     enrichedPost,
			"comments": comments,
			"threads":  threads,
		}, nil

	case "tracked_post.list":
		limit, offset := pageBounds(input, 50, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		items, err := listTrackedPosts(app, q, limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

	case "tracked_post.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		postID := strings.TrimSpace(stringArg(input, "post_id"))
		return getTrackedPostAudience(app, id, postID)

	case "my_posts.list":
		limit, offset := pageBounds(input, 100, 250)
		q := strings.TrimSpace(stringArg(input, "query"))
		sortBy := strings.TrimSpace(stringArg(input, "sort"))
		return listMyPosts(app, q, sortBy, limit, offset)

	case "conversation.list":
		limit, offset := pageBounds(input, 80, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		chatType := strings.TrimSpace(stringArg(input, "chat_type"))
		return listConversationsEnriched(app, q, chatType, limit, offset)

	case "conversation.for_profile":
		profileID := strings.TrimSpace(stringArg(input, "profile_id"))
		if profileID == "" {
			return nil, badRequest("profile_id is required")
		}
		convs, latestID := findConversationsForProfile(app, profileID, 10)
		return map[string]any{
			"conversation_id": latestID,
			"conversations":   convs,
		}, nil

	case "message.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("messages", id)
		if err != nil {
			return nil, notFound("message not found")
		}
		return map[string]any{"message": recordToMap(rec)}, nil

	case "comment.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("comments", id)
		if err != nil {
			return nil, notFound("comment not found")
		}
		return map[string]any{"comment": recordToMap(rec)}, nil

	case "conversation.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		limit, offset := pageBounds(input, 30, 200)
		return getConversationDetail(app, id, limit, offset)

	case "notification.list":
		limit, offset := pageBounds(input, 80, 250)
		return listNotificationsEnriched(app, input, limit, offset)

	case "catchup.list":
		limit, offset := pageBounds(input, 80, 250)
		return listCatchupEventsEnriched(app, input, limit, offset)

	case "search.global":
		limit, offset := pageBounds(input, 30, 120)
		return globalSearch(app, input, limit, offset)

	case "search.suggest":
		limit, _ := pageBounds(input, 8, 15)
		return globalSearch(app, input, limit, 0)

	case "organization.list":
		limit, offset := pageBounds(input, 48, 250)
		return listOrganizationsEnriched(app, input, limit, offset)

	case "organization.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		return getOrganizationDetail(app, id)

	case "ingest.runs":
		limit, offset := pageBounds(input, 30, 100)
		items, err := listRecords(app, "ingest_runs", "", "-created", limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

	case "enrichment.queue":
		limit, _ := pageBounds(input, 25, 100)
		var rawKinds string
		if s := strings.TrimSpace(stringArg(input, "kinds")); s != "" {
			rawKinds = s
		} else if list, ok := input["kinds"].([]any); ok {
			parts := make([]string, 0, len(list))
			for _, elem := range list {
				if s, ok := elem.(string); ok && strings.TrimSpace(s) != "" {
					parts = append(parts, strings.TrimSpace(s))
				}
			}
			rawKinds = strings.Join(parts, ",")
		} else if list, ok := input["kinds"].([]string); ok {
			rawKinds = strings.Join(list, ",")
		}
		kinds := ParseEnrichmentKinds(rawKinds)
		includeMissingAvatars := boolArg(input, "include_missing_avatars")
		return BuildEnrichmentQueueWithOptions(app, kinds, limit, includeMissingAvatars)

	case "token.list":
		tokens, err := ListIngestTokens(app)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": tokens}, nil

	case "settings.get":
		redirects, err := MCPRedirectExceptions(app)
		if err != nil {
			return nil, err
		}
		host := ""
		if r != nil {
			host = r.Host
		}
		return map[string]any{
			"mcp_redirect_exceptions": redirects,
			"host":                    host,
		}, nil

	default:
		return nil, badRequest("unknown read op: " + op)
	}
}

// DispatchWrite executes a single authenticated Pulse write operation.
func DispatchWrite(app core.App, _ *http.Request, op string, input map[string]any, actor, _ string, _ string) (any, error) {
	switch op {
	case "ingest.batch":
		b, err := json.Marshal(input)
		if err != nil {
			return nil, badRequest("invalid batch payload")
		}
		var req IngestBatchRequest
		if err := json.Unmarshal(b, &req); err != nil {
			return nil, badRequest("invalid batch structure: " + err.Error())
		}
		defaultSource := "api"
		if actor == "agent" {
			defaultSource = "mcp"
		}
		return IngestBatch(app, req, defaultSource)

	case "import.csv":
		csvText := stringArg(input, "csv_text")
		if csvText == "" {
			return nil, badRequest("csv_text is required")
		}
		kind := stringArg(input, "kind")
		filename := stringArg(input, "filename")
		return ImportLinkedInCSV(app, kind, filename, []byte(csvText))

	case "profile.note":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("profiles", id)
		if err != nil {
			return nil, notFound("profile not found")
		}
		rec.Set("notes", stringArg(input, "notes"))
		if err := app.Save(rec); err != nil {
			return nil, err
		}
		return map[string]any{"profile": recordToMap(rec)}, nil

	case "profile.avatar":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("profiles", id)
		if err != nil {
			return nil, notFound("profile not found")
		}
		rawData := strings.TrimSpace(stringArg(input, "avatar_data"))
		if rawData == "" {
			rec.Set("avatar_data", "")
		} else {
			safe := SanitizeAvatarDataURI(rawData)
			if safe == "" {
				return nil, badRequest("avatar_data must be a valid WebP, JPEG, or PNG base64 data URI (<= 36 KiB)")
			}
			rec.Set("avatar_data", safe)
		}
		if err := app.Save(rec); err != nil {
			return nil, err
		}
		return map[string]any{"profile": recordToMap(rec)}, nil

	case "connection.note":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("connections", id)
		if err != nil {
			return nil, notFound("connection not found")
		}
		rec.Set("notes", stringArg(input, "notes"))
		if err := app.Save(rec); err != nil {
			return nil, err
		}
		return map[string]any{"connection": recordToMap(rec)}, nil

	case "conversation.note":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("conversations", id)
		if err != nil {
			return nil, notFound("conversation not found")
		}
		rec.Set("notes", stringArg(input, "notes"))
		if err := app.Save(rec); err != nil {
			return nil, err
		}
		owner := detectOwnerIdentity(app)
		enriched := enrichConversations(app, []*core.Record{rec}, owner)
		if len(enriched) == 1 {
			return map[string]any{"conversation": enriched[0]}, nil
		}
		return map[string]any{"conversation": recordToMap(rec)}, nil

	case "tracked_post.add":
		return addTrackedPost(app, input)

	case "tracked_post.update":
		return updateTrackedPost(app, input)

	case "tracked_post.delete":
		return deleteTrackedPost(app, input)

	case "sync.request":
		var rawSteps []SyncStep
		if list, ok := input["steps"].([]any); ok {
			for _, elem := range list {
				if m, ok := elem.(map[string]any); ok {
					rawSteps = append(rawSteps, SyncStep{
						URL:   stringArg(m, "url"),
						Kind:  stringArg(m, "kind"),
						Label: stringArg(m, "label"),
					})
				}
			}
		}
		sr, err := CreateSyncRequestWithPlan(
			stringArg(input, "url"),
			stringArg(input, "kind"),
			stringArg(input, "label"),
			rawSteps,
		)
		if err != nil {
			return nil, err
		}
		return map[string]any{"ok": true, "request": sr}, nil

	case "token.create":
		label := stringArg(input, "label")
		plain, meta, err := CreateIngestToken(app, label)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"token": plain,
			"meta":  meta,
		}, nil

	case "token.revoke":
		id := stringArg(input, "id")
		meta, err := RevokeIngestToken(app, id)
		if err != nil {
			return nil, err
		}
		return map[string]any{"meta": meta}, nil

	case "settings.mcp_redirects.set":
		raw, _ := input["uris"].([]any)
		uris := make([]string, 0, len(raw))
		for _, v := range raw {
			if s, ok := v.(string); ok {
				uris = append(uris, s)
			}
		}
		saved, err := SetMCPRedirectExceptions(app, uris)
		if err != nil {
			return nil, err
		}
		return map[string]any{"mcp_redirect_exceptions": saved}, nil

	default:
		return nil, badRequest("unknown write op: " + op)
	}
}

func overviewCounts(app core.App) (map[string]int64, error) {
	tables := []string{"profiles", "organizations", "connections", "follows", "catchup_events", "posts", "comments", "conversations", "messages", "notifications", "tracked_posts", "ingest_runs"}
	out := make(map[string]int64, len(tables)+2)
	for _, tbl := range tables {
		n, err := app.CountRecords(tbl)
		if err != nil {
			out[tbl] = 0
			continue
		}
		out[tbl] = n
	}
	var followersCnt, followingCnt int64
	_ = app.DB().NewQuery(`SELECT COUNT(*) FROM follows WHERE direction = 'follower'`).Row(&followersCnt)
	_ = app.DB().NewQuery(`SELECT COUNT(*) FROM follows WHERE direction = 'following'`).Row(&followingCnt)
	out["followers"] = followersCnt
	out["following"] = followingCnt
	return out, nil
}

func listRecords(app core.App, collection, filter, sort string, limit, offset int) ([]map[string]any, error) {
	return listRecordsFiltered(app, collection, filter, nil, sort, limit, offset)
}

func listRecordsFiltered(app core.App, collection, filter string, params dbx.Params, sort string, limit, offset int) ([]map[string]any, error) {
	recs, err := app.FindRecordsByFilter(collection, filter, sort, limit, offset, params)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(recs))
	for _, r := range recs {
		out = append(out, recordToMap(r))
	}
	return out, nil
}

func findConversationsForProfile(app core.App, profileID string, limit int) ([]map[string]any, string) {
	if profileID == "" {
		return []map[string]any{}, ""
	}
	if limit <= 0 {
		limit = 10
	}
	var convIDs []struct {
		ID string `db:"id"`
	}
	_ = app.DB().NewQuery(`
		SELECT cv.id
		FROM conversations cv
		WHERE cv.id IN (
			SELECT DISTINCT m.conversation_id
			FROM messages m
			WHERE m.sender_profile_id = {:pid} AND TRIM(COALESCE(m.conversation_id, '')) != ''
		)
		OR cv.participant_profile_ids_json LIKE '%' || {:pid} || '%'
		ORDER BY COALESCE(NULLIF(cv.last_message_at, ''), cv.last_seen_at) DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"pid": profileID, "limit": limit}).All(&convIDs)

	recs := make([]*core.Record, 0, len(convIDs))
	latestID := ""
	for _, row := range convIDs {
		if row.ID == "" {
			continue
		}
		if rec, err := app.FindRecordById("conversations", row.ID); err == nil && rec != nil {
			if latestID == "" {
				latestID = rec.Id
			}
			recs = append(recs, rec)
		}
	}
	if len(recs) == 0 {
		return []map[string]any{}, latestID
	}
	owner := detectOwnerIdentity(app)
	return enrichConversations(app, recs, owner), latestID
}

func recordToMap(r *core.Record) map[string]any {
	return r.PublicExport()
}

func stringArg(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	s, _ := m[key].(string)
	return s
}

func boolArg(m map[string]any, key string) bool {
	if m == nil {
		return false
	}
	b, _ := m[key].(bool)
	return b
}

func intArg(m map[string]any, key string) (int, bool) {
	if m == nil {
		return 0, false
	}
	switch v := m[key].(type) {
	case float64:
		return int(v), true
	case int:
		return v, true
	case int64:
		return int(v), true
	case json.Number:
		if n, err := v.Int64(); err == nil {
			return int(n), true
		}
	}
	return 0, false
}

func pageBounds(m map[string]any, defLimit, maxLimit int) (int, int) {
	limit := defLimit
	offset := 0
	if v, ok := intArg(m, "limit"); ok && v > 0 {
		limit = v
	}
	if v, ok := intArg(m, "offset"); ok && v >= 0 {
		offset = v
	}
	if limit > maxLimit {
		limit = maxLimit
	}
	return limit, offset
}
