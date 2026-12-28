package pulseruntime

import (
	"sort"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// addTrackedPost creates or updates a tracked LinkedIn post watchlist entry
// (e.g. a sponsored ad or competitor post) and ensures its corresponding `posts`
// record exists so incoming captured comments automatically link to it.
func addTrackedPost(app core.App, input map[string]any) (map[string]any, error) {
	rawURL := strings.TrimSpace(stringArg(input, "url"))
	if rawURL == "" {
		return nil, badRequest("url is required")
	}
	postURN, canonicalURL, defaultTitle := ExtractPostRefFromURL(rawURL)
	if canonicalURL == "" {
		return nil, badRequest("url must be a valid LinkedIn post URL (/posts/..., /feed/update/..., or /pulse/...)")
	}

	title := strings.TrimSpace(stringArg(input, "title"))
	if title == "" {
		title = defaultTitle
	}
	notes := strings.TrimSpace(stringArg(input, "notes"))
	isSponsored := boolArg(input, "is_sponsored")
	priorityEnrich := true
	if v, ok := input["priority_enrich"].(bool); ok {
		priorityEnrich = v
	}

	now := NowUTC()
	var postRec *core.Record
	var trackedRec *core.Record

	err := app.RunInTransaction(func(tx core.App) error {
		// Ensure underlying `posts` record exists and links cleanly by URN, URL, or snowflake ID.
		existing := findExistingPost(tx, postURN, canonicalURL)
		if existing != nil {
			postRec = existing
			if postURN != "" && postRec.GetString("post_urn") == "" {
				postRec.Set("post_urn", postURN)
			}
			if postRec.GetString("url") == "" {
				postRec.Set("url", canonicalURL)
			}
			if isSponsored {
				postRec.Set("is_sponsored", true)
			}
			postRec.Set("last_seen_at", MaxTimestamp(postRec.GetString("last_seen_at"), now))
			if err := tx.Save(postRec); err != nil {
				return err
			}
		} else {
			natKey := postURN
			if natKey == "" {
				natKey = "url:" + strings.ToLower(canonicalURL)
			}
			col, err := tx.FindCollectionByNameOrId("posts")
			if err != nil {
				return err
			}
			postRec = core.NewRecord(col)
			postRec.Id = RecordID("posts", natKey)
			postRec.Set("natural_key", natKey)
			postRec.Set("post_urn", postURN)
			postRec.Set("url", canonicalURL)
			postRec.Set("is_sponsored", isSponsored)
			postRec.Set("source", "tracked")
			postRec.Set("first_seen_at", now)
			postRec.Set("last_seen_at", now)
			if postURN != "" {
				if ts, ok := DecodeSnowflakeTime(postURN); ok {
					postRec.Set("published_at", ts)
					postRec.Set("published_precision", "exact")
				}
			}
			if err := tx.Save(postRec); err != nil {
				return err
			}
		}

		// Upsert `tracked_posts` keyed deterministically by post_id.
		tpNatKey := "tp:" + postRec.Id
		tpID := RecordID("tracked_posts", tpNatKey)
		found, err := tx.FindRecordById("tracked_posts", tpID)
		if err == nil && found != nil {
			trackedRec = found
		} else {
			col, err := tx.FindCollectionByNameOrId("tracked_posts")
			if err != nil {
				return err
			}
			trackedRec = core.NewRecord(col)
			trackedRec.Id = tpID
			trackedRec.Set("natural_key", tpNatKey)
			trackedRec.Set("post_id", postRec.Id)
		}
		if postURN != "" {
			trackedRec.Set("post_urn", postURN)
		} else if existingURN := postRec.GetString("post_urn"); existingURN != "" {
			trackedRec.Set("post_urn", existingURN)
		}
		trackedRec.Set("url", canonicalURL)
		if title != "" {
			trackedRec.Set("title", CleanPostText(title))
		} else if trackedRec.GetString("title") == "" {
			if txt := CleanPostText(postRec.GetString("text")); txt != "" {
				trackedRec.Set("title", truncateStr(txt, 80))
			}
		}
		if notes != "" {
			trackedRec.Set("notes", notes)
		}
		if isSponsored || postRec.GetBool("is_sponsored") {
			trackedRec.Set("is_sponsored", true)
		}
		trackedRec.Set("priority_enrich", priorityEnrich)
		trackedRec.Set("status", "active")
		return tx.Save(trackedRec)
	})
	if err != nil {
		return nil, err
	}

	return getTrackedPostAudience(app, trackedRec.Id, "")
}

func updateTrackedPost(app core.App, input map[string]any) (map[string]any, error) {
	id := strings.TrimSpace(stringArg(input, "id"))
	if id == "" {
		return nil, badRequest("id is required")
	}
	rec, err := app.FindRecordById("tracked_posts", id)
	if err != nil || rec == nil {
		return nil, notFound("tracked post not found")
	}
	if v, ok := input["title"].(string); ok {
		rec.Set("title", strings.TrimSpace(v))
	}
	if v, ok := input["notes"].(string); ok {
		rec.Set("notes", strings.TrimSpace(v))
	}
	if v, ok := input["is_sponsored"].(bool); ok {
		rec.Set("is_sponsored", v)
	}
	if v, ok := input["priority_enrich"].(bool); ok {
		rec.Set("priority_enrich", v)
	}
	if v, ok := input["status"].(string); ok {
		st := strings.ToLower(strings.TrimSpace(v))
		if st != "active" && st != "archived" {
			return nil, badRequest("status must be 'active' or 'archived'")
		}
		rec.Set("status", st)
	}
	if err := app.Save(rec); err != nil {
		return nil, err
	}
	return getTrackedPostAudience(app, rec.Id, "")
}

func deleteTrackedPost(app core.App, input map[string]any) (map[string]any, error) {
	id := strings.TrimSpace(stringArg(input, "id"))
	if id == "" {
		return nil, badRequest("id is required")
	}
	rec, err := app.FindRecordById("tracked_posts", id)
	if err != nil || rec == nil {
		return nil, notFound("tracked post not found")
	}
	if err := app.Delete(rec); err != nil {
		return nil, err
	}
	return map[string]any{"deleted": true, "id": id}, nil
}

func listTrackedPosts(app core.App, q string, limit, offset int) ([]map[string]any, error) {
	filter := ""
	params := dbx.Params{}
	if q != "" {
		filter = "title ~ {:q} || url ~ {:q} || notes ~ {:q}"
		params["q"] = q
	}
	recs, err := app.FindRecordsByFilter("tracked_posts", filter, "-updated,-created", limit, offset, params)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(recs))
	for _, tp := range recs {
		postID := tp.GetString("post_id")
		item := recordToMap(tp)

		if postRec, err := app.FindRecordById("posts", postID); err == nil && postRec != nil {
			enriched := enrichPostMapWithAuthor(app, postRec)
			item["author_name"] = enriched["author_name"]
			if pid, _ := enriched["author_profile_id"].(string); pid != "" {
				item["author_profile_id"] = pid
			}
			if ad, _ := enriched["author_avatar_data"].(string); ad != "" {
				item["author_avatar_data"] = ad
			}
			if hl, _ := enriched["author_headline"].(string); hl != "" {
				item["author_headline"] = hl
			}
			if pu, _ := enriched["author_profile_url"].(string); pu != "" {
				item["author_profile_url"] = pu
			}
			cleanText, _ := enriched["text"].(string)
			item["post_text"] = cleanText
			item["reactions_count"] = postRec.GetInt("reactions_count")
			item["comments_count"] = postRec.GetInt("comments_count")
			item["reposts_count"] = postRec.GetInt("reposts_count")
			item["impressions_count"] = postRec.GetInt("impressions_count")
			item["published_at"] = postRec.GetString("published_at")
			if postRec.GetBool("is_sponsored") {
				item["is_sponsored"] = true
			}
			// If tracked title was accidentally captured from the author's bio/headline, replace with clean post opening line.
			if t, _ := item["title"].(string); t != "" {
				hl, _ := enriched["author_headline"].(string)
				tLow := strings.ToLower(strings.TrimSpace(t))
				hlLow := strings.ToLower(strings.TrimSpace(hl))
				if (hlLow != "" && (strings.HasPrefix(hlLow, tLow) || strings.HasPrefix(tLow, hlLow))) ||
					(strings.Count(t, " | ") >= 2 && cleanText != "") {
					firstLine := strings.TrimSpace(strings.SplitN(cleanText, "\n", 2)[0])
					if firstLine != "" {
						item["title"] = truncateStr(firstLine, 84)
					}
				} else {
					item["title"] = CleanPostText(t)
				}
			}
		} else if t, _ := item["title"].(string); t != "" {
			item["title"] = CleanPostText(t)
		}

		stats := computePostAudienceStats(app, postID)
		item["captured_comments"] = stats.capturedComments
		item["unique_commenters"] = stats.uniqueCommenters
		item["enriched_commenters"] = stats.enrichedCommenters
		out = append(out, item)
	}
	return out, nil
}

type postAudienceStats struct {
	capturedComments   int
	uniqueCommenters   int
	enrichedCommenters int
}

func computePostAudienceStats(app core.App, postID string) postAudienceStats {
	stats := postAudienceStats{}
	if postID == "" {
		return stats
	}
	var comments []struct {
		AuthorProfileID string `db:"author_profile_id"`
		AuthorName      string `db:"author_name"`
	}
	_ = app.DB().NewQuery(
		`SELECT COALESCE(author_profile_id, '') AS author_profile_id, COALESCE(author_name, '') AS author_name
		 FROM comments WHERE post_id = {:pid}`,
	).Bind(dbx.Params{"pid": postID}).All(&comments)
	stats.capturedComments = len(comments)

	seenPeople := map[string]bool{}
	profileIDs := make([]string, 0)
	for _, c := range comments {
		key := c.AuthorProfileID
		if key == "" {
			key = "name:" + strings.ToLower(strings.TrimSpace(c.AuthorName))
		}
		if key == "name:" || seenPeople[key] {
			continue
		}
		seenPeople[key] = true
		if c.AuthorProfileID != "" {
			profileIDs = append(profileIDs, c.AuthorProfileID)
		}
	}
	stats.uniqueCommenters = len(seenPeople)

	for _, pid := range profileIDs {
		if pRec, err := app.FindRecordById("profiles", pid); err == nil && pRec != nil {
			if strings.EqualFold(pRec.GetString("detail_level"), "full") {
				stats.enrichedCommenters++
			}
		}
	}
	return stats
}

// getTrackedPostAudience returns the tracked post metadata, underlying post
// record, and deduplicated audience list of commenters with their profile fields
// and comments on this post.
func getTrackedPostAudience(app core.App, trackedID, postID string) (map[string]any, error) {
	var tpRec *core.Record
	if trackedID != "" {
		rec, err := app.FindRecordById("tracked_posts", trackedID)
		if err != nil || rec == nil {
			return nil, notFound("tracked post not found")
		}
		tpRec = rec
		postID = tpRec.GetString("post_id")
	} else if postID != "" {
		if rec, err := app.FindFirstRecordByFilter("tracked_posts", "post_id = {:pid}", dbx.Params{"pid": postID}); err == nil && rec != nil {
			tpRec = rec
		}
	} else {
		return nil, badRequest("id or post_id is required")
	}

	postRec, err := app.FindRecordById("posts", postID)
	if err != nil || postRec == nil {
		return nil, notFound("post not found")
	}

	commentRecs, err := app.FindRecordsByFilter("comments", "post_id = {:pid}", "-published_at,-created", 500, 0, dbx.Params{"pid": postID})
	if err != nil {
		return nil, err
	}

	type commenterGroup struct {
		key            string
		profileID      string
		profile        map[string]any
		comments       []map[string]any
		latestAt       string
		totalReactions int
	}

	groups := map[string]*commenterGroup{}
	order := make([]string, 0)

	for _, c := range commentRecs {
		pid := strings.TrimSpace(c.GetString("author_profile_id"))
		authorName := strings.TrimSpace(c.GetString("author_name"))
		gKey := pid
		if gKey == "" {
			gKey = "anon:" + strings.ToLower(authorName)
		}
		grp, exists := groups[gKey]
		if !exists {
			grp = &commenterGroup{
				key:       gKey,
				profileID: pid,
			}
			if pid != "" {
				if pRec, err := app.FindRecordById("profiles", pid); err == nil && pRec != nil {
					grp.profile = recordToMap(pRec)
				}
			}
			if grp.profile == nil {
				grp.profile = map[string]any{
					"id":           pid,
					"full_name":    authorName,
					"detail_level": "ref",
				}
			}
			groups[gKey] = grp
			order = append(order, gKey)
		}
		cm := recordToMap(c)
		grp.comments = append(grp.comments, cm)
		grp.totalReactions += c.GetInt("reactions_count")
		ts := c.GetString("published_at")
		if ts == "" {
			ts = c.GetString("created")
		}
		if ts > grp.latestAt {
			grp.latestAt = ts
		}
	}

	sort.Slice(order, func(i, j int) bool {
		a, b := groups[order[i]], groups[order[j]]
		if a.latestAt != b.latestAt {
			return a.latestAt > b.latestAt
		}
		return a.key < b.key
	})

	audience := make([]map[string]any, 0, len(order))
	enrichedCount := 0
	for _, k := range order {
		g := groups[k]
		if dl, _ := g.profile["detail_level"].(string); strings.EqualFold(dl, "full") {
			enrichedCount++
		}
		audience = append(audience, map[string]any{
			"profile_id":      g.profileID,
			"profile":         g.profile,
			"comments":        g.comments,
			"comment_count":   len(g.comments),
			"total_reactions": g.totalReactions,
			"latest_at":       g.latestAt,
		})
	}

	var tpMap any
	if tpRec != nil {
		m := recordToMap(tpRec)
		if t, _ := m["title"].(string); t != "" {
			m["title"] = CleanPostText(t)
		}
		tpMap = m
	}

	enrichedPost := enrichPostMapWithAuthor(app, postRec)
	threads := buildCommentThreads(app, postRec, enrichedPost, commentRecs)

	return map[string]any{
		"tracked_post": tpMap,
		"post":         enrichedPost,
		"audience":     audience,
		"threads":      threads,
		"stats": map[string]any{
			"captured_comments":   len(commentRecs),
			"unique_commenters":   len(audience),
			"enriched_commenters": enrichedCount,
			"to_enrich":           len(audience) - enrichedCount,
		},
	}, nil
}

// buildCommentThreads constructs a LinkedIn-faithful 2-level comment tree:
// top-level comments ordered Most recent first, each carrying its chronological
// child replies[] with full author profile, avatar, headline, and is_post_author.
func buildCommentThreads(
	app core.App,
	postRec *core.Record,
	enrichedPost map[string]any,
	commentRecs []*core.Record,
) []map[string]any {
	if len(commentRecs) == 0 {
		return []map[string]any{}
	}

	postAuthorID, _ := enrichedPost["author_profile_id"].(string)
	postAuthorName := strings.ToLower(CleanDisplayName(postRec.GetString("author_name")))

	profileCache := map[string]*core.Record{}
	getProfile := func(pid string) *core.Record {
		if pid == "" {
			return nil
		}
		if p, ok := profileCache[pid]; ok {
			return p
		}
		p, _ := app.FindRecordById("profiles", pid)
		profileCache[pid] = p
		return p
	}

	byID := map[string]*core.Record{}
	for _, c := range commentRecs {
		byID[c.Id] = c
	}

	// Build enriched comment map helper.
	enrichComment := func(c *core.Record) map[string]any {
		cm := recordToMap(c)
		pid := strings.TrimSpace(c.GetString("author_profile_id"))
		pRec := getProfile(pid)
		authorName := CleanDisplayName(c.GetString("author_name"))
		authorHeadline := ""
		if pRec != nil {
			if pn := CleanDisplayName(pRec.GetString("full_name")); pn != "" {
				authorName = pn
			}
			authorHeadline = strings.TrimSpace(pRec.GetString("headline"))
			cm["author_avatar_data"] = strings.TrimSpace(pRec.GetString("avatar_data"))
			cm["author_headline"] = authorHeadline
			cm["author_profile_url"] = strings.TrimSpace(pRec.GetString("profile_url"))
			cm["author_public_id"] = strings.TrimSpace(pRec.GetString("public_id"))
			cm["author_connection_degree"] = strings.TrimSpace(pRec.GetString("connection_degree"))
			cm["author_detail_level"] = strings.TrimSpace(pRec.GetString("detail_level"))
			cm["author_company"] = strings.TrimSpace(pRec.GetString("current_company"))
			cm["author_title"] = strings.TrimSpace(pRec.GetString("current_title"))
			cm["author_location"] = strings.TrimSpace(pRec.GetString("location"))
		}
		cm["author_name"] = authorName
		cm["text"] = CleanCommentText(c.GetString("text"), authorName, authorHeadline)
		isPostAuthor := (postAuthorID != "" && pid == postAuthorID) ||
			(postAuthorName != "" && strings.EqualFold(authorName, postAuthorName))
		cm["is_post_author"] = isPostAuthor
		return cm
	}

	// Resolve each comment's effective root parent ID (flatten >2 levels to LinkedIn's 2-level thread).
	rootFor := func(c *core.Record) string {
		pid := strings.TrimSpace(c.GetString("parent_comment_id"))
		if pid == "" || pid == c.Id {
			return ""
		}
		if _, ok := byID[pid]; !ok {
			return ""
		}
		cur := pid
		for step := 0; step < 5; step++ {
			pRec := byID[cur]
			if pRec == nil {
				break
			}
			next := strings.TrimSpace(pRec.GetString("parent_comment_id"))
			if next == "" || next == cur || next == c.Id {
				break
			}
			if _, ok := byID[next]; !ok {
				break
			}
			cur = next
		}
		return cur
	}

	type threadNode struct {
		root    *core.Record
		replies []*core.Record
	}
	roots := make([]*threadNode, 0)
	nodeByRootID := map[string]*threadNode{}

	// First pass: create thread nodes for all root comments.
	for _, c := range commentRecs {
		if rootFor(c) == "" {
			tn := &threadNode{root: c}
			roots = append(roots, tn)
			nodeByRootID[c.Id] = tn
		}
	}
	// Second pass: attach every reply under its root thread.
	for _, c := range commentRecs {
		rid := rootFor(c)
		if rid == "" {
			continue
		}
		if tn, ok := nodeByRootID[rid]; ok {
			tn.replies = append(tn.replies, c)
		} else {
			// Fallback if parent not in slice: display as root rather than dropping.
			tn := &threadNode{root: c}
			roots = append(roots, tn)
			nodeByRootID[c.Id] = tn
		}
	}

	tsOf := func(c *core.Record) string {
		if t := strings.TrimSpace(c.GetString("published_at")); t != "" {
			return t
		}
		return strings.TrimSpace(c.GetString("created"))
	}

	// Sort roots newest-first (LinkedIn "Most recent").
	sort.Slice(roots, func(i, j int) bool {
		ti, tj := tsOf(roots[i].root), tsOf(roots[j].root)
		if ti != tj {
			return ti > tj
		}
		return roots[i].root.Id < roots[j].root.Id
	})

	out := make([]map[string]any, 0, len(roots))
	for _, tn := range roots {
		// Sort replies oldest-first chronologically under each parent comment (matching LinkedIn).
		sort.Slice(tn.replies, func(i, j int) bool {
			ti, tj := tsOf(tn.replies[i]), tsOf(tn.replies[j])
			if ti != tj {
				return ti < tj
			}
			return tn.replies[i].Id < tn.replies[j].Id
		})
		rootMap := enrichComment(tn.root)
		replyMaps := make([]map[string]any, 0, len(tn.replies))
		for _, r := range tn.replies {
			replyMaps = append(replyMaps, enrichComment(r))
		}
		rootMap["replies"] = replyMaps
		out = append(out, rootMap)
	}
	return out
}
