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

func handleRead(app core.App, r *http.Request, op string, input map[string]any) (any, error) {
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
		limit, offset := pageBounds(input, 50, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		filter := ""
		params := dbx.Params{}
		if q != "" {
			filter = "full_name ~ {:q} || headline ~ {:q} || current_company ~ {:q} || location ~ {:q} || public_id ~ {:q}"
			params["q"] = q
		}
		items, err := listRecordsFiltered(app, "profiles", filter, params, "-last_seen_at,-updated", limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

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
		return map[string]any{
			"profile":     recordToMap(rec),
			"aliases":     aliases,
			"connections": conns,
			"posts":       posts,
			"messages":    msgs,
		}, nil

	case "connection.list":
		limit, offset := pageBounds(input, 50, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		items, err := listConnectionsWithProfiles(app, q, limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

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
		items, err := listRecordsFiltered(app, "posts", strings.Join(clauses, " && "), params, "-published_at,-last_seen_at", limit, offset)
		if err != nil {
			return nil, err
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
		comments, _ := listRecordsFiltered(app, "comments", "post_id = {:id}", dbx.Params{"id": id}, "published_at,created", 100, 0)
		return map[string]any{
			"post":     recordToMap(rec),
			"comments": comments,
		}, nil

	case "conversation.list":
		limit, offset := pageBounds(input, 50, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		filter := ""
		params := dbx.Params{}
		if q != "" {
			filter = "title ~ {:q} || participant_names ~ {:q} || last_message_preview ~ {:q}"
			params["q"] = q
		}
		items, err := listRecordsFiltered(app, "conversations", filter, params, "-last_message_at,-last_seen_at", limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

	case "conversation.get":
		id := strings.TrimSpace(stringArg(input, "id"))
		if id == "" {
			return nil, badRequest("id is required")
		}
		rec, err := app.FindRecordById("conversations", id)
		if err != nil {
			return nil, notFound("conversation not found")
		}
		msgs, _ := listRecordsFiltered(app, "messages", "conversation_id = {:id}", dbx.Params{"id": id}, "sent_at,created", 200, 0)
		return map[string]any{
			"conversation": recordToMap(rec),
			"messages":     msgs,
		}, nil

	case "notification.list":
		limit, offset := pageBounds(input, 50, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		filter := ""
		params := dbx.Params{}
		if q != "" {
			filter = "text ~ {:q} || actor_name ~ {:q} || kind ~ {:q}"
			params["q"] = q
		}
		items, err := listRecordsFiltered(app, "notifications", filter, params, "-occurred_at,-last_seen_at", limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

	case "organization.list":
		limit, offset := pageBounds(input, 50, 200)
		q := strings.TrimSpace(stringArg(input, "query"))
		filter := ""
		params := dbx.Params{}
		if q != "" {
			filter = "name ~ {:q} || industry ~ {:q} || tagline ~ {:q}"
			params["q"] = q
		}
		items, err := listRecordsFiltered(app, "organizations", filter, params, "-last_seen_at", limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

	case "ingest.runs":
		limit, offset := pageBounds(input, 30, 100)
		items, err := listRecords(app, "ingest_runs", "", "-created", limit, offset)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": items, "limit": limit, "offset": offset}, nil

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
		return map[string]any{
			"mcp_redirect_exceptions": redirects,
			"host":                    r.Host,
		}, nil

	default:
		return nil, badRequest("unknown read op: " + op)
	}
}

func handleWrite(app core.App, _ *http.Request, op string, input map[string]any, actor, _ string, _ string) (any, error) {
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
	tables := []string{"profiles", "organizations", "connections", "posts", "comments", "conversations", "messages", "notifications", "ingest_runs"}
	out := make(map[string]int64, len(tables))
	for _, tbl := range tables {
		n, err := app.CountRecords(tbl)
		if err != nil {
			out[tbl] = 0
			continue
		}
		out[tbl] = n
	}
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

func listConnectionsWithProfiles(app core.App, q string, limit, offset int) ([]map[string]any, error) {
	sql := `SELECT c.id, c.profile_id, c.connected_at, c.connected_precision, c.source, c.status, c.notes, c.first_seen_at, c.last_seen_at,
		COALESCE(p.public_id, '') AS public_id,
		COALESCE(p.full_name, '') AS full_name,
		COALESCE(p.headline, '') AS headline,
		COALESCE(p.current_company, '') AS current_company,
		COALESCE(p.current_title, '') AS current_title,
		COALESCE(p.location, '') AS location,
		COALESCE(p.profile_url, '') AS profile_url,
		COALESCE(p.email, '') AS email
		FROM connections c
		LEFT JOIN profiles p ON p.id = c.profile_id`
	params := dbx.Params{"limit": limit, "offset": offset}
	if q != "" {
		sql += ` WHERE lower(COALESCE(p.full_name,'')) LIKE {:q} OR lower(COALESCE(p.public_id,'')) LIKE {:q} OR lower(COALESCE(p.headline,'')) LIKE {:q} OR lower(COALESCE(p.current_company,'')) LIKE {:q} OR lower(COALESCE(p.location,'')) LIKE {:q}`
		params["q"] = "%" + strings.ToLower(q) + "%"
	}
	sql += ` ORDER BY c.connected_at DESC, c.last_seen_at DESC LIMIT {:limit} OFFSET {:offset}`

	var rows []struct {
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
		FullName           string `db:"full_name" json:"full_name"`
		Headline           string `db:"headline" json:"headline"`
		CurrentCompany     string `db:"current_company" json:"current_company"`
		CurrentTitle       string `db:"current_title" json:"current_title"`
		Location           string `db:"location" json:"location"`
		ProfileURL         string `db:"profile_url" json:"profile_url"`
		Email              string `db:"email" json:"email"`
	}
	if err := app.DB().NewQuery(sql).Bind(params).All(&rows); err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		b, _ := json.Marshal(r)
		var m map[string]any
		_ = json.Unmarshal(b, &m)
		out = append(out, m)
	}
	return out, nil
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

func pageBounds(m map[string]any, defLimit, maxLimit int) (int, int) {
	limit := defLimit
	offset := 0
	if m != nil {
		if v, ok := m["limit"].(float64); ok && int(v) > 0 {
			limit = int(v)
		}
		if v, ok := m["offset"].(float64); ok && int(v) >= 0 {
			offset = int(v)
		}
	}
	if limit > maxLimit {
		limit = maxLimit
	}
	return limit, offset
}
