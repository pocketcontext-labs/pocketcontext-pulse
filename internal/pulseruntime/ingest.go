package pulseruntime

import (
	"encoding/json"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// IngestBatch extracts any raw Voyager payloads and atomically upserts all
// entities into SQLite with deterministic IDs, alias resolution, and
// never-regress observation semantics.
func IngestBatch(app core.App, req IngestBatchRequest, defaultSource string) (*IngestResult, error) {
	source := strings.TrimSpace(req.Source)
	if source == "" {
		source = defaultSource
	}
	if source == "" {
		source = "api"
	}
	surface := strings.TrimSpace(req.Surface)
	if surface == "" {
		surface = "mixed"
	}
	observedAt := strings.TrimSpace(req.ObservedAt)
	if observedAt == "" {
		observedAt = NowUTC()
	}

	// Expand raw Voyager payloads into structured arrays.
	merged := IngestBatchRequest{
		Source:        source,
		Surface:       surface,
		PageURL:       strings.TrimSpace(req.PageURL),
		ObservedAt:    observedAt,
		Organizations: append([]OrganizationInput{}, req.Organizations...),
		Profiles:      append([]ProfileInput{}, req.Profiles...),
		Connections:   append([]ConnectionInput{}, req.Connections...),
		Posts:         append([]PostInput{}, req.Posts...),
		Comments:      append([]CommentInput{}, req.Comments...),
		Conversations: append([]ConversationInput{}, req.Conversations...),
		Messages:      append([]MessageInput{}, req.Messages...),
		Notifications: append([]NotificationInput{}, req.Notifications...),
	}
	for _, vp := range req.VoyagerPayloads {
		extracted := ExtractVoyagerBatch(vp)
		merged.Organizations = append(merged.Organizations, extracted.Organizations...)
		merged.Profiles = append(merged.Profiles, extracted.Profiles...)
		merged.Connections = append(merged.Connections, extracted.Connections...)
		merged.Posts = append(merged.Posts, extracted.Posts...)
		merged.Comments = append(merged.Comments, extracted.Comments...)
		merged.Conversations = append(merged.Conversations, extracted.Conversations...)
		merged.Messages = append(merged.Messages, extracted.Messages...)
		merged.Notifications = append(merged.Notifications, extracted.Notifications...)
	}

	counts := map[string]int{
		"organizations": 0,
		"profiles":      0,
		"connections":   0,
		"posts":         0,
		"comments":      0,
		"conversations": 0,
		"messages":      0,
		"notifications": 0,
	}
	received := len(merged.Organizations) + len(merged.Profiles) + len(merged.Connections) +
		len(merged.Posts) + len(merged.Comments) + len(merged.Conversations) +
		len(merged.Messages) + len(merged.Notifications)
	upserted := 0
	skipped := 0
	var runID string

	err := app.RunInTransaction(func(tx core.App) error {
		// 1. Organizations
		for _, in := range merged.Organizations {
			id, ok, err := upsertOrganization(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok && id != "" {
				counts["organizations"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 2. Profiles
		for _, in := range merged.Profiles {
			id, ok, err := upsertProfile(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok && id != "" {
				counts["profiles"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 3. Connections
		for _, in := range merged.Connections {
			ok, err := upsertConnection(tx, in, source, observedAt)
			if err != nil {
				return err
			}
			if ok {
				counts["connections"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 4. Posts
		for _, in := range merged.Posts {
			ok, err := upsertPost(tx, in, source, observedAt)
			if err != nil {
				return err
			}
			if ok {
				counts["posts"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 5. Comments
		for _, in := range merged.Comments {
			ok, err := upsertComment(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok {
				counts["comments"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 6. Conversations
		for _, in := range merged.Conversations {
			_, ok, err := upsertConversation(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok {
				counts["conversations"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 7. Messages
		for _, in := range merged.Messages {
			ok, err := upsertMessage(tx, in, source, observedAt)
			if err != nil {
				return err
			}
			if ok {
				counts["messages"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 8. Notifications
		for _, in := range merged.Notifications {
			ok, err := upsertNotification(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok {
				counts["notifications"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 9. Record ingest_run
		runsCol, err := tx.FindCollectionByNameOrId("ingest_runs")
		if err != nil {
			return err
		}
		runRec := core.NewRecord(runsCol)
		runRec.Set("source", source)
		runRec.Set("surface", surface)
		runRec.Set("items_received", received)
		runRec.Set("items_upserted", upserted)
		runRec.Set("items_skipped", skipped)
		runRec.Set("page_url", truncateStr(merged.PageURL, 512))
		if err := tx.Save(runRec); err != nil {
			return err
		}
		runID = runRec.Id
		return nil
	})
	if err != nil {
		return nil, err
	}

	return &IngestResult{
		RunID:         runID,
		Source:        source,
		Surface:       surface,
		ItemsReceived: received,
		ItemsUpserted: upserted,
		ItemsSkipped:  skipped,
		Counts:        counts,
	}, nil
}

func upsertOrganization(tx core.App, in OrganizationInput, observedAt string) (string, bool, error) {
	urn := CanonicalURN(in.OrgURN)
	slug, orgURL := ExtractOrgSlug(in.OrgURL, in.Slug)
	name := strings.TrimSpace(in.Name)

	natKey := urn
	if natKey == "" && slug != "" {
		natKey = "slug:" + slug
	}
	if natKey == "" && name != "" {
		natKey = "name:" + strings.ToLower(name)
	}
	if natKey == "" {
		return "", false, nil
	}

	id := RecordID("organizations", natKey)
	rec, err := tx.FindRecordById("organizations", id)
	if err != nil || rec == nil {
		// Fallback lookup by slug if URN arrived later.
		if slug != "" {
			rec, _ = tx.FindFirstRecordByFilter("organizations", "slug = {:s}", dbx.Params{"s": slug})
		}
	}
	if rec == nil {
		col, err := tx.FindCollectionByNameOrId("organizations")
		if err != nil {
			return "", false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("first_seen_at", observedAt)
	}
	setIfNonEmpty(rec, "org_urn", urn)
	setIfNonEmpty(rec, "slug", slug)
	setIfNonEmpty(rec, "name", name)
	setIfNonEmpty(rec, "industry", strings.TrimSpace(in.Industry))
	setIfNonEmpty(rec, "tagline", strings.TrimSpace(in.Tagline))
	setIfNonEmpty(rec, "website", strings.TrimSpace(in.Website))
	setIfNonEmpty(rec, "org_url", orgURL)
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return rec.Id, true, nil
}

func upsertProfile(tx core.App, in ProfileInput, observedAt string) (string, bool, error) {
	urn := CanonicalURN(in.MemberURN)
	pubID, profURL := ExtractProfilePublicID(in.ProfileURL, in.PublicID)
	fullName := strings.TrimSpace(in.FullName)
	firstName := strings.TrimSpace(in.FirstName)
	lastName := strings.TrimSpace(in.LastName)
	if fullName == "" && (firstName != "" || lastName != "") {
		fullName = strings.TrimSpace(firstName + " " + lastName)
	}

	// Build candidate aliases for identity resolution.
	type alias struct{ kind, val string }
	var aliases []alias
	if urn != "" {
		aliases = append(aliases, alias{"urn", urn})
	}
	if pubID != "" {
		aliases = append(aliases, alias{"public_id", pubID})
	}
	if profURL != "" {
		aliases = append(aliases, alias{"url", strings.ToLower(profURL)})
	}

	natKey := urn
	if natKey == "" && pubID != "" {
		natKey = "in:" + pubID
	}
	if natKey == "" && profURL != "" {
		natKey = "url:" + strings.ToLower(profURL)
	}
	if natKey == "" && fullName != "" {
		natKey = "name:" + ShortHash(strings.ToLower(fullName), strings.ToLower(strings.TrimSpace(in.Headline)))
	}
	if natKey == "" {
		return "", false, nil
	}

	// 1. Resolve existing profile through profile_aliases first.
	var rec *core.Record
	for _, a := range aliases {
		aRec, err := tx.FindFirstRecordByFilter("profile_aliases", "alias_kind = {:k} && alias_value = {:v}", dbx.Params{"k": a.kind, "v": a.val})
		if err == nil && aRec != nil {
			if pRec, err := tx.FindRecordById("profiles", aRec.GetString("profile_id")); err == nil && pRec != nil {
				rec = pRec
				break
			}
		}
	}
	// 2. Fallback to deterministic ID lookup.
	id := RecordID("profiles", natKey)
	if rec == nil {
		if pRec, err := tx.FindRecordById("profiles", id); err == nil && pRec != nil {
			rec = pRec
		}
	}
	// 3. Create new profile when missing.
	isNew := rec == nil
	if isNew {
		col, err := tx.FindCollectionByNameOrId("profiles")
		if err != nil {
			return "", false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("first_seen_at", observedAt)
		rec.Set("detail_level", "ref")
	}

	inDetail := strings.ToLower(strings.TrimSpace(in.DetailLevel))
	if inDetail == "" {
		inDetail = "ref"
	}
	existingRank := DetailRank(rec.GetString("detail_level"))
	incomingRank := DetailRank(inDetail)
	allowReplace := isNew || incomingRank >= existingRank

	// Identity fields are only ever added (never erased).
	setIfEmpty(rec, "member_urn", urn)
	setIfEmpty(rec, "public_id", pubID)
	setIfEmpty(rec, "profile_url", profURL)

	// Content fields: never erase with empty string; replace only when incoming detail >= existing.
	mergeText(rec, "full_name", fullName, allowReplace)
	mergeText(rec, "first_name", firstName, allowReplace)
	mergeText(rec, "last_name", lastName, allowReplace)
	mergeText(rec, "headline", strings.TrimSpace(in.Headline), allowReplace)
	mergeText(rec, "location", strings.TrimSpace(in.Location), allowReplace)
	mergeText(rec, "current_company", strings.TrimSpace(in.CurrentCompany), allowReplace)
	mergeText(rec, "current_title", strings.TrimSpace(in.CurrentTitle), allowReplace)
	mergeText(rec, "about", strings.TrimSpace(in.About), allowReplace)
	mergeText(rec, "industry", strings.TrimSpace(in.Industry), allowReplace)
	mergeText(rec, "email", strings.TrimSpace(in.Email), allowReplace)
	mergeText(rec, "connection_degree", strings.TrimSpace(in.ConnectionDegree), allowReplace)
	mergeText(rec, "avatar_url", strings.TrimSpace(in.AvatarURL), allowReplace)
	if in.FollowerCount > 0 {
		rec.Set("follower_count", in.FollowerCount)
	}
	if incomingRank > existingRank {
		rec.Set("detail_level", inDetail)
	}
	if notes := strings.TrimSpace(in.Notes); notes != "" && rec.GetString("notes") == "" {
		rec.Set("notes", notes)
	}

	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}

	// Register every alias for this profile.
	aliasCol, err := tx.FindCollectionByNameOrId("profile_aliases")
	if err != nil {
		return "", false, err
	}
	for _, a := range aliases {
		aRec, err := tx.FindFirstRecordByFilter("profile_aliases", "alias_kind = {:k} && alias_value = {:v}", dbx.Params{"k": a.kind, "v": a.val})
		if err != nil || aRec == nil {
			aRec = core.NewRecord(aliasCol)
			aRec.Id = RecordID("profile_aliases", a.kind+":"+a.val)
			aRec.Set("profile_id", rec.Id)
			aRec.Set("alias_kind", a.kind)
			aRec.Set("alias_value", a.val)
			aRec.Set("first_seen_at", observedAt)
		}
		aRec.Set("last_seen_at", MaxTimestamp(aRec.GetString("last_seen_at"), observedAt))
		if err := tx.Save(aRec); err != nil {
			return "", false, err
		}
	}

	return rec.Id, true, nil
}

func upsertConnection(tx core.App, in ConnectionInput, defaultSource, observedAt string) (bool, error) {
	profID, ok, err := upsertProfile(tx, ProfileInput{
		MemberURN:      in.ProfileURN,
		PublicID:       in.ProfilePublicID,
		ProfileURL:     in.ProfileURL,
		FullName:       in.ProfileName,
		Headline:       in.Headline,
		CurrentCompany: in.CurrentCompany,
		CurrentTitle:   in.CurrentTitle,
		Email:          in.Email,
		DetailLevel:    "card",
	}, observedAt)
	if err != nil || !ok || profID == "" {
		return false, err
	}

	natKey := "conn:" + profID
	id := RecordID("connections", natKey)
	rec, err := tx.FindRecordById("connections", id)
	if err != nil || rec == nil {
		col, err := tx.FindCollectionByNameOrId("connections")
		if err != nil {
			return false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("profile_id", profID)
		rec.Set("first_seen_at", observedAt)
	}
	status := strings.TrimSpace(in.Status)
	if status == "" {
		status = "connected"
	}
	rec.Set("status", status)
	src := strings.TrimSpace(in.Source)
	if src == "" {
		src = defaultSource
	}
	setIfEmpty(rec, "source", src)
	if ca := strings.TrimSpace(in.ConnectedAt); ca != "" {
		// Prefer exact over day/approximate or empty.
		if rec.GetString("connected_at") == "" || in.ConnectedPrecision == "exact" {
			rec.Set("connected_at", ca)
			setIfNonEmpty(rec, "connected_precision", in.ConnectedPrecision)
		}
	}
	if n := strings.TrimSpace(in.Notes); n != "" && rec.GetString("notes") == "" {
		rec.Set("notes", n)
	}
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	return true, tx.Save(rec)
}

func upsertPost(tx core.App, in PostInput, defaultSource, observedAt string) (bool, error) {
	postURN := CanonicalURN(in.PostURN)
	text := strings.TrimSpace(in.Text)
	postURL := strings.TrimSpace(in.URL)

	natKey := postURN
	if natKey == "" && postURL != "" {
		natKey = "url:" + strings.ToLower(postURL)
	}
	if natKey == "" && text != "" {
		natKey = "hash:" + ShortHash(in.AuthorName, text)
	}
	if natKey == "" {
		return false, nil
	}

	var authorProfID, authorOrgID string
	if in.AuthorProfileURN != "" || in.AuthorPublicID != "" || in.AuthorProfileURL != "" || (in.AuthorOrgURN == "" && in.AuthorName != "") {
		pid, _, err := upsertProfile(tx, ProfileInput{
			MemberURN:   in.AuthorProfileURN,
			PublicID:    in.AuthorPublicID,
			ProfileURL:  in.AuthorProfileURL,
			FullName:    in.AuthorName,
			Headline:    in.AuthorHeadline,
			DetailLevel: "ref",
		}, observedAt)
		if err != nil {
			return false, err
		}
		authorProfID = pid
	}
	if in.AuthorOrgURN != "" {
		oid, _, err := upsertOrganization(tx, OrganizationInput{
			OrgURN: in.AuthorOrgURN,
			Name:   in.AuthorName,
		}, observedAt)
		if err != nil {
			return false, err
		}
		authorOrgID = oid
	}

	id := RecordID("posts", natKey)
	rec, err := tx.FindRecordById("posts", id)
	if err != nil || rec == nil {
		col, err := tx.FindCollectionByNameOrId("posts")
		if err != nil {
			return false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("first_seen_at", observedAt)
	}

	setIfEmpty(rec, "post_urn", postURN)
	setIfEmpty(rec, "author_profile_id", authorProfID)
	setIfEmpty(rec, "author_org_id", authorOrgID)
	setIfNonEmpty(rec, "author_name", strings.TrimSpace(in.AuthorName))
	setIfEmpty(rec, "repost_of_urn", CanonicalURN(in.RepostOfURN))
	// Prefer longer text if feed snippet was truncated earlier.
	if len(text) > len(rec.GetString("text")) {
		rec.Set("text", text)
	}
	setIfEmpty(rec, "url", postURL)

	pubAt := strings.TrimSpace(in.PublishedAt)
	pubPrec := strings.TrimSpace(in.PublishedPrecision)
	if pubAt == "" && postURN != "" {
		if ts, ok := DecodeSnowflakeTime(postURN); ok {
			pubAt = ts
			pubPrec = "exact"
		}
	}
	if pubAt != "" && (rec.GetString("published_at") == "" || pubPrec == "exact") {
		rec.Set("published_at", pubAt)
		setIfNonEmpty(rec, "published_precision", pubPrec)
	}
	if in.ReactionsCount > rec.GetInt("reactions_count") {
		rec.Set("reactions_count", in.ReactionsCount)
	}
	if in.CommentsCount > rec.GetInt("comments_count") {
		rec.Set("comments_count", in.CommentsCount)
	}
	if in.RepostsCount > rec.GetInt("reposts_count") {
		rec.Set("reposts_count", in.RepostsCount)
	}
	if in.IsSponsored {
		rec.Set("is_sponsored", true)
	}
	src := strings.TrimSpace(in.Source)
	if src == "" {
		src = defaultSource
	}
	setIfEmpty(rec, "source", src)
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	return true, tx.Save(rec)
}

func upsertComment(tx core.App, in CommentInput, observedAt string) (bool, error) {
	urn := CanonicalURN(in.CommentURN)
	text := strings.TrimSpace(in.Text)
	if urn == "" && text == "" {
		return false, nil
	}
	var authorProfID string
	if in.AuthorProfileURN != "" || in.AuthorPublicID != "" || in.AuthorProfileURL != "" || in.AuthorName != "" {
		pid, _, err := upsertProfile(tx, ProfileInput{
			MemberURN:   in.AuthorProfileURN,
			PublicID:    in.AuthorPublicID,
			ProfileURL:  in.AuthorProfileURL,
			FullName:    in.AuthorName,
			Headline:    in.AuthorHeadline,
			DetailLevel: "ref",
		}, observedAt)
		if err != nil {
			return false, err
		}
		authorProfID = pid
	}

	postID := ""
	if pu := CanonicalURN(in.PostURN); pu != "" {
		postID = RecordID("posts", pu)
	}
	parentID := ""
	if pcu := CanonicalURN(in.ParentCommentURN); pcu != "" {
		parentID = RecordID("comments", pcu)
	}

	natKey := urn
	if natKey == "" {
		natKey = "hash:" + ShortHash(postID, authorProfID, text)
	}
	id := RecordID("comments", natKey)
	rec, err := tx.FindRecordById("comments", id)
	if err != nil || rec == nil {
		col, err := tx.FindCollectionByNameOrId("comments")
		if err != nil {
			return false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("first_seen_at", observedAt)
	}
	setIfEmpty(rec, "comment_urn", urn)
	setIfEmpty(rec, "post_id", postID)
	setIfEmpty(rec, "author_profile_id", authorProfID)
	setIfNonEmpty(rec, "author_name", strings.TrimSpace(in.AuthorName))
	setIfEmpty(rec, "parent_comment_id", parentID)
	if len(text) > len(rec.GetString("text")) {
		rec.Set("text", text)
	}
	pubAt := strings.TrimSpace(in.PublishedAt)
	pubPrec := strings.TrimSpace(in.PublishedPrecision)
	if pubAt == "" && urn != "" {
		if ts, ok := DecodeSnowflakeTime(urn); ok {
			pubAt = ts
			pubPrec = "exact"
		}
	}
	if pubAt != "" && (rec.GetString("published_at") == "" || pubPrec == "exact") {
		rec.Set("published_at", pubAt)
		setIfNonEmpty(rec, "published_precision", pubPrec)
	}
	if in.ReactionsCount > rec.GetInt("reactions_count") {
		rec.Set("reactions_count", in.ReactionsCount)
	}
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	return true, tx.Save(rec)
}

func upsertConversation(tx core.App, in ConversationInput, observedAt string) (string, bool, error) {
	convKey := CanonicalConversationKey(in.ConversationURN)
	if convKey == "" {
		return "", false, nil
	}
	id := RecordID("conversations", convKey)

	var pIDs []string
	var pNames []string
	for _, p := range in.Participants {
		pid, ok, err := upsertProfile(tx, p, observedAt)
		if err != nil {
			return "", false, err
		}
		if ok && pid != "" {
			pIDs = append(pIDs, pid)
		}
		if name := strings.TrimSpace(p.FullName); name != "" {
			pNames = append(pNames, name)
		}
	}

	rec, err := tx.FindRecordById("conversations", id)
	if err != nil || rec == nil {
		col, err := tx.FindCollectionByNameOrId("conversations")
		if err != nil {
			return "", false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", convKey)
		rec.Set("conversation_urn", convKey)
		rec.Set("participant_profile_ids_json", "[]")
		rec.Set("first_seen_at", observedAt)
	}
	setIfNonEmpty(rec, "title", strings.TrimSpace(in.Title))
	names := strings.TrimSpace(in.ParticipantNames)
	if names == "" && len(pNames) > 0 {
		names = strings.Join(pNames, ", ")
	}
	if mergedNames := MergeParticipantNames(rec.GetString("participant_names"), names); mergedNames != "" {
		rec.Set("participant_names", mergedNames)
	}
	if len(pIDs) > 0 {
		var existing []string
		_ = json.Unmarshal([]byte(rec.GetString("participant_profile_ids_json")), &existing)
		seen := map[string]bool{}
		for _, x := range existing {
			seen[x] = true
		}
		for _, x := range pIDs {
			if !seen[x] {
				seen[x] = true
				existing = append(existing, x)
			}
		}
		if b, err := json.Marshal(existing); err == nil {
			rec.Set("participant_profile_ids_json", string(b))
		}
	}
	prevLastAt := rec.GetString("last_message_at")
	if in.LastMessageAt != "" {
		rec.Set("last_message_at", MaxTimestamp(prevLastAt, in.LastMessageAt))
	}
	if prev := strings.TrimSpace(in.LastMessageText); prev != "" {
		if rec.GetString("last_message_preview") == "" || (in.LastMessageAt != "" && in.LastMessageAt >= prevLastAt) {
			rec.Set("last_message_preview", truncateStr(prev, 240))
		}
	}
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return rec.Id, true, nil
}

func findMatchingMessageInConversation(tx core.App, convID, body, senderName, sentAt, evURN string) *core.Record {
	existing, err := tx.FindRecordsByFilter(
		"messages",
		"conversation_id = {:cid} && body = {:body}",
		"-sent_at,-created",
		10,
		0,
		dbx.Params{"cid": convID, "body": body},
	)
	if err != nil || len(existing) == 0 {
		return nil
	}
	inMinute := sentAt
	if len(inMinute) > 16 {
		inMinute = inMinute[:16]
	}
	for _, cand := range existing {
		candEvURN := strings.TrimSpace(cand.GetString("event_urn"))
		// Never merge two distinct Voyager messages that both carry different event URNs.
		if evURN != "" && candEvURN != "" && evURN != candEvURN {
			continue
		}
		candSender := strings.TrimSpace(cand.GetString("sender_name"))
		if senderName != "" && candSender != "" && !strings.EqualFold(senderName, candSender) {
			continue
		}
		candSent := strings.TrimSpace(cand.GetString("sent_at"))
		candMinute := candSent
		if len(candMinute) > 16 {
			candMinute = candMinute[:16]
		}
		// Match when either side lacks a timestamp (e.g. DOM fallback) or both fall in the same minute.
		if inMinute == "" || candMinute == "" || inMinute == candMinute {
			return cand
		}
	}
	return nil
}

func upsertMessage(tx core.App, in MessageInput, defaultSource, observedAt string) (bool, error) {
	body := strings.TrimSpace(in.Body)
	convKey := CanonicalConversationKey(in.ConversationURN)
	if body == "" || convKey == "" {
		return false, nil
	}

	convID, _, err := upsertConversation(tx, ConversationInput{
		ConversationURN:  convKey,
		Title:            in.ConversationName,
		ParticipantNames: in.SenderName,
		LastMessageAt:    in.SentAt,
		LastMessageText:  body,
	}, observedAt)
	if err != nil {
		return false, err
	}

	var senderProfID string
	if in.SenderProfileURN != "" || in.SenderPublicID != "" || in.SenderProfileURL != "" || in.SenderName != "" {
		pid, _, err := upsertProfile(tx, ProfileInput{
			MemberURN:   in.SenderProfileURN,
			PublicID:    in.SenderPublicID,
			ProfileURL:  in.SenderProfileURL,
			FullName:    in.SenderName,
			DetailLevel: "ref",
		}, observedAt)
		if err != nil {
			return false, err
		}
		senderProfID = pid
	}

	evURN := CanonicalURN(in.EventURN)
	natKey := evURN
	if natKey == "" {
		minute := in.SentAt
		if len(minute) > 16 {
			minute = minute[:16]
		}
		natKey = "msg:" + convID + ":" + ShortHash(senderProfID, in.SenderName, minute, body)
	}

	id := RecordID("messages", natKey)
	rec, err := tx.FindRecordById("messages", id)
	if err != nil {
		rec = nil
	}
	if rec == nil && evURN != "" {
		if byEv, err := tx.FindFirstRecordByFilter("messages", "event_urn = {:u}", dbx.Params{"u": evURN}); err == nil && byEv != nil {
			rec = byEv
		}
	}
	if rec == nil {
		rec = findMatchingMessageInConversation(tx, convID, body, strings.TrimSpace(in.SenderName), strings.TrimSpace(in.SentAt), evURN)
	}
	isNew := rec == nil
	if isNew {
		col, err := tx.FindCollectionByNameOrId("messages")
		if err != nil {
			return false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("conversation_id", convID)
		rec.Set("first_seen_at", observedAt)
	}
	setIfEmpty(rec, "event_urn", evURN)
	setIfEmpty(rec, "sender_profile_id", senderProfID)
	setIfNonEmpty(rec, "sender_name", strings.TrimSpace(in.SenderName))
	if len(body) > len(rec.GetString("body")) {
		rec.Set("body", body)
	}
	if sa := strings.TrimSpace(in.SentAt); sa != "" {
		if rec.GetString("sent_at") == "" || in.SentPrecision == "exact" {
			rec.Set("sent_at", sa)
			setIfNonEmpty(rec, "sent_precision", in.SentPrecision)
		}
	}
	if in.IsFromMe {
		rec.Set("is_from_me", true)
	}
	src := strings.TrimSpace(in.Source)
	if src == "" {
		src = defaultSource
	}
	setIfEmpty(rec, "source", src)
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return false, err
	}

	if isNew {
		if convRec, err := tx.FindRecordById("conversations", convID); err == nil && convRec != nil {
			convRec.Set("message_count", convRec.GetInt("message_count")+1)
			if sa := rec.GetString("sent_at"); sa != "" && sa >= convRec.GetString("last_message_at") {
				convRec.Set("last_message_at", sa)
				convRec.Set("last_message_preview", truncateStr(body, 240))
			}
			_ = tx.Save(convRec)
		}
	}
	return true, nil
}

func upsertNotification(tx core.App, in NotificationInput, observedAt string) (bool, error) {
	urn := CanonicalURN(in.NotificationURN)
	text := strings.TrimSpace(in.Text)
	if urn == "" && text == "" {
		return false, nil
	}

	var actorProfID string
	if in.ActorProfileURN != "" || in.ActorPublicID != "" || in.ActorProfileURL != "" || in.ActorName != "" {
		pid, _, err := upsertProfile(tx, ProfileInput{
			MemberURN:   in.ActorProfileURN,
			PublicID:    in.ActorPublicID,
			ProfileURL:  in.ActorProfileURL,
			FullName:    in.ActorName,
			DetailLevel: "ref",
		}, observedAt)
		if err != nil {
			return false, err
		}
		actorProfID = pid
	}

	natKey := urn
	if natKey == "" {
		day := in.OccurredAt
		if len(day) >= 10 {
			day = day[:10]
		}
		natKey = "notif:" + ShortHash(in.Kind, text, in.TargetURL, day)
	}

	id := RecordID("notifications", natKey)
	rec, err := tx.FindRecordById("notifications", id)
	if err != nil || rec == nil {
		col, err := tx.FindCollectionByNameOrId("notifications")
		if err != nil {
			return false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("first_seen_at", observedAt)
	}
	setIfEmpty(rec, "notification_urn", urn)
	setIfNonEmpty(rec, "kind", strings.TrimSpace(in.Kind))
	setIfEmpty(rec, "actor_profile_id", actorProfID)
	setIfNonEmpty(rec, "actor_name", strings.TrimSpace(in.ActorName))
	if len(text) > len(rec.GetString("text")) {
		rec.Set("text", text)
	}
	setIfEmpty(rec, "target_url", strings.TrimSpace(in.TargetURL))
	if oa := strings.TrimSpace(in.OccurredAt); oa != "" && (rec.GetString("occurred_at") == "" || in.OccurredPrecision == "exact") {
		rec.Set("occurred_at", oa)
		setIfNonEmpty(rec, "occurred_precision", in.OccurredPrecision)
	}
	if in.IsRead {
		rec.Set("is_read", true)
	}
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	return true, tx.Save(rec)
}

func setIfEmpty(rec *core.Record, field, val string) {
	if val != "" && rec.GetString(field) == "" {
		rec.Set(field, val)
	}
}

func setIfNonEmpty(rec *core.Record, field, val string) {
	if val != "" {
		rec.Set(field, val)
	}
}

func mergeText(rec *core.Record, field, val string, allowReplace bool) {
	if val == "" {
		return
	}
	if rec.GetString(field) == "" || allowReplace {
		rec.Set(field, val)
	}
}

func truncateStr(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max])
}
