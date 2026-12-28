package pulseruntime

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

func sqlInPlaceholders(prefix string, vals []string, params dbx.Params) string {
	ph := make([]string, 0, len(vals))
	for i, v := range vals {
		k := fmt.Sprintf("%s%d", prefix, i)
		params[k] = v
		ph = append(ph, "{:"+k+"}")
	}
	return strings.Join(ph, ", ")
}

type conversationParticipant struct {
	ID         string `json:"id,omitempty"`
	FullName   string `json:"full_name"`
	Headline   string `json:"headline,omitempty"`
	AvatarData string `json:"avatar_data,omitempty"`
	ProfileURL string `json:"profile_url,omitempty"`
	IsMe       bool   `json:"is_me,omitempty"`
}

type convProfileLite struct {
	ID         string `db:"id"`
	FullName   string `db:"full_name"`
	PublicID   string `db:"public_id"`
	ProfileURL string `db:"profile_url"`
	Headline   string `db:"headline"`
	AvatarData string `db:"avatar_data"`
	DetailRank int    `db:"detail_rank"`
}

type ownerIdentity struct {
	ProfileID string
	FullName  string
}

func (o ownerIdentity) matches(profileID, name string) bool {
	if o.ProfileID != "" && profileID != "" && o.ProfileID == profileID {
		return true
	}
	if o.FullName != "" && name != "" && strings.EqualFold(strings.TrimSpace(o.FullName), strings.TrimSpace(name)) {
		return true
	}
	return false
}

// detectOwnerIdentity identifies the LinkedIn account owner's profile ID and name
// from owner posts (`is_mine = 1`), outgoing messages (`is_from_me = 1`), or
// universal conversation participation so 1:1 chats can strip the owner's own
// name and align outgoing vs incoming bubbles accurately.
func detectOwnerIdentity(app core.App) ownerIdentity {
	var out ownerIdentity

	// 1. Most reliable: author of the owner's own posts (is_mine = 1).
	var row struct {
		ProfileID string `db:"profile_id"`
		Name      string `db:"name"`
	}
	if err := app.DB().NewQuery(`
		SELECT COALESCE(author_profile_id, '') AS profile_id,
		       COALESCE(author_name, '') AS name
		FROM posts
		WHERE COALESCE(is_mine, 0) = 1
		  AND TRIM(COALESCE(author_profile_id, '')) != ''
		GROUP BY author_profile_id
		ORDER BY COUNT(*) DESC
		LIMIT 1
	`).One(&row); err == nil && row.ProfileID != "" {
		out.ProfileID = strings.TrimSpace(row.ProfileID)
		out.FullName = CleanDisplayName(row.Name)
	}

	// 2. Fallback: sender of messages explicitly marked is_from_me = 1.
	if out.ProfileID == "" {
		var mrow struct {
			ProfileID string `db:"profile_id"`
			Name      string `db:"name"`
		}
		if err := app.DB().NewQuery(`
			SELECT COALESCE(sender_profile_id, '') AS profile_id,
			       COALESCE(sender_name, '') AS name
			FROM messages
			WHERE COALESCE(is_from_me, 0) = 1
			  AND (TRIM(COALESCE(sender_profile_id, '')) != '' OR TRIM(COALESCE(sender_name, '')) != '')
			GROUP BY sender_profile_id, sender_name
			ORDER BY COUNT(*) DESC
			LIMIT 1
		`).One(&mrow); err == nil && (mrow.ProfileID != "" || mrow.Name != "") {
			out.ProfileID = strings.TrimSpace(mrow.ProfileID)
			out.FullName = CleanDisplayName(mrow.Name)
		}
	}

	// 3. Fallback: single profile that appears as a sender in >= 3 and >50% of conversations.
	if out.ProfileID == "" && out.FullName == "" {
		var totalConvs struct {
			Cnt int `db:"cnt"`
		}
		_ = app.DB().NewQuery(`SELECT COUNT(DISTINCT conversation_id) AS cnt FROM messages WHERE TRIM(COALESCE(sender_profile_id, '')) != ''`).One(&totalConvs)
		if totalConvs.Cnt >= 3 {
			var topSender struct {
				ProfileID string `db:"profile_id"`
				ConvCnt   int    `db:"conv_cnt"`
			}
			if err := app.DB().NewQuery(`
				SELECT sender_profile_id AS profile_id, COUNT(DISTINCT conversation_id) AS conv_cnt
				FROM messages
				WHERE TRIM(COALESCE(sender_profile_id, '')) != ''
				GROUP BY sender_profile_id
				ORDER BY conv_cnt DESC
				LIMIT 1
			`).One(&topSender); err == nil && topSender.ProfileID != "" && topSender.ConvCnt*2 > totalConvs.Cnt {
				out.ProfileID = strings.TrimSpace(topSender.ProfileID)
			}
		}
	}

	// Resolve canonical FullName from profiles table when we have ProfileID.
	if out.ProfileID != "" {
		if rec, err := app.FindRecordById("profiles", out.ProfileID); err == nil && rec != nil {
			if fn := CleanDisplayName(rec.GetString("full_name")); fn != "" {
				out.FullName = fn
			}
		}
	}
	return out
}

func splitParticipantNameTokens(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	seen := map[string]bool{}
	for _, p := range parts {
		clean := CleanDisplayName(p)
		if clean == "" || LooksLikeHeadlineFragment(clean) {
			continue
		}
		key := strings.ToLower(clean)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, clean)
	}
	return out
}

func linkedInThreadURL(convURN string) string {
	canon := CanonicalConversationKey(convURN)
	threadID := extractMessagingThreadID(canon)
	if threadID == "" {
		return ""
	}
	return "https://www.linkedin.com/messaging/thread/" + url.PathEscape(threadID) + "/"
}

func enrichConversations(app core.App, recs []*core.Record, owner ownerIdentity) []map[string]any {
	if len(recs) == 0 {
		return []map[string]any{}
	}

	convIDs := make([]string, 0, len(recs))
	pIDsByConv := make(map[string][]string, len(recs))
	allProfIDs := map[string]bool{}
	allNameTokens := map[string]bool{}

	for _, rec := range recs {
		convIDs = append(convIDs, rec.Id)

		var ids []string
		if raw := strings.TrimSpace(rec.GetString("participant_profile_ids_json")); raw != "" {
			_ = json.Unmarshal([]byte(raw), &ids)
		}
		seen := map[string]bool{}
		for _, pid := range ids {
			pid = strings.TrimSpace(pid)
			if pid == "" || seen[pid] {
				continue
			}
			seen[pid] = true
			pIDsByConv[rec.Id] = append(pIDsByConv[rec.Id], pid)
			allProfIDs[pid] = true
		}

		for _, tok := range splitParticipantNameTokens(rec.GetString("participant_names")) {
			if !owner.matches("", tok) {
				allNameTokens[strings.ToLower(tok)] = true
			}
		}
		for _, tok := range splitParticipantNameTokens(rec.GetString("title")) {
			if !owner.matches("", tok) {
				allNameTokens[strings.ToLower(tok)] = true
			}
		}
	}

	// Batch-load distinct message senders and latest message per conversation.
	type msgSenderRow struct {
		ConvID    string `db:"conversation_id"`
		ProfileID string `db:"sender_profile_id"`
		Name      string `db:"sender_name"`
	}
	cidParams := dbx.Params{}
	cidIn := sqlInPlaceholders("cid", convIDs, cidParams)
	var senderRows []msgSenderRow
	_ = app.DB().NewQuery(`
		SELECT DISTINCT conversation_id,
		       COALESCE(sender_profile_id, '') AS sender_profile_id,
		       COALESCE(sender_name, '') AS sender_name
		FROM messages
		WHERE conversation_id IN (` + cidIn + `)
	`).Bind(cidParams).All(&senderRows)

	senderNamesByConv := map[string][]string{}
	for _, sr := range senderRows {
		if sr.ProfileID != "" {
			allProfIDs[sr.ProfileID] = true
			exists := false
			for _, ex := range pIDsByConv[sr.ConvID] {
				if ex == sr.ProfileID {
					exists = true
					break
				}
			}
			if !exists {
				pIDsByConv[sr.ConvID] = append(pIDsByConv[sr.ConvID], sr.ProfileID)
			}
		}
		if clean := CleanDisplayName(sr.Name); clean != "" {
			senderNamesByConv[sr.ConvID] = append(senderNamesByConv[sr.ConvID], clean)
			if !owner.matches(sr.ProfileID, clean) {
				allNameTokens[strings.ToLower(clean)] = true
			}
		}
	}

	// Batch-load latest message metadata per conversation for "You: ..." / "Name: ..." previews.
	type lastMsgRow struct {
		ConvID    string `db:"conversation_id"`
		ProfileID string `db:"sender_profile_id"`
		Name      string `db:"sender_name"`
		IsFromMe  bool   `db:"is_from_me"`
		SentAt    string `db:"sent_at"`
	}
	var lastMsgRows []lastMsgRow
	_ = app.DB().NewQuery(`
		SELECT m.conversation_id,
		       COALESCE(m.sender_profile_id, '') AS sender_profile_id,
		       COALESCE(m.sender_name, '') AS sender_name,
		       COALESCE(m.is_from_me, 0) AS is_from_me,
		       COALESCE(m.sent_at, '') AS sent_at
		FROM messages m
		WHERE m.conversation_id IN (` + cidIn + `)
		ORDER BY m.conversation_id, m.sent_at DESC, m.created DESC
	`).Bind(cidParams).All(&lastMsgRows)

	lastMsgByConv := map[string]lastMsgRow{}
	for _, lr := range lastMsgRows {
		if _, ok := lastMsgByConv[lr.ConvID]; !ok {
			lastMsgByConv[lr.ConvID] = lr
		}
	}

	// Batch-load profiles by ID.
	profByID := map[string]convProfileLite{}
	if len(allProfIDs) > 0 {
		idList := make([]string, 0, len(allProfIDs))
		for id := range allProfIDs {
			idList = append(idList, id)
		}
		idParams := dbx.Params{}
		idIn := sqlInPlaceholders("pid", idList, idParams)
		var pRows []convProfileLite
		_ = app.DB().NewQuery(`
			SELECT id,
			       COALESCE(full_name, '') AS full_name,
			       COALESCE(public_id, '') AS public_id,
			       COALESCE(profile_url, '') AS profile_url,
			       COALESCE(headline, '') AS headline,
			       COALESCE(avatar_data, '') AS avatar_data,
			       COALESCE(detail_rank, 1) AS detail_rank
			FROM profiles
			WHERE id IN (` + idIn + `)
		`).Bind(idParams).All(&pRows)
		for _, p := range pRows {
			profByID[p.ID] = p
		}
	}

	// Batch-load profiles by lower(full_name) for name-only participants.
	profByLowerName := map[string]convProfileLite{}
	if len(allNameTokens) > 0 {
		nameList := make([]string, 0, len(allNameTokens))
		for n := range allNameTokens {
			nameList = append(nameList, n)
		}
		nameParams := dbx.Params{}
		nameIn := sqlInPlaceholders("nm", nameList, nameParams)
		var nRows []convProfileLite
		_ = app.DB().NewQuery(`
			SELECT id,
			       COALESCE(full_name, '') AS full_name,
			       COALESCE(public_id, '') AS public_id,
			       COALESCE(profile_url, '') AS profile_url,
			       COALESCE(headline, '') AS headline,
			       COALESCE(avatar_data, '') AS avatar_data,
			       COALESCE(detail_rank, 1) AS detail_rank
			FROM profiles
			WHERE lower(TRIM(COALESCE(full_name, ''))) IN (` + nameIn + `)
			ORDER BY CASE WHEN TRIM(COALESCE(avatar_data, '')) != '' THEN 1 ELSE 0 END DESC,
			         COALESCE(detail_rank, 1) DESC,
			         last_seen_at DESC
		`).Bind(nameParams).All(&nRows)
		for _, p := range nRows {
			key := strings.ToLower(strings.TrimSpace(p.FullName))
			if key == "" {
				continue
			}
			if _, exists := profByLowerName[key]; !exists {
				profByLowerName[key] = p
				if _, ok := profByID[p.ID]; !ok {
					profByID[p.ID] = p
				}
			}
		}
	}

	out := make([]map[string]any, 0, len(recs))
	for _, rec := range recs {
		m := recordToMap(rec)

		// Build deduplicated participant list for this conversation.
		participants := make([]conversationParticipant, 0, 4)
		seenPartID := map[string]bool{}
		seenPartName := map[string]bool{}

		addProfile := func(p convProfileLite) {
			if p.ID != "" && seenPartID[p.ID] {
				return
			}
			name := CleanDisplayName(p.FullName)
			if name == "" {
				name = p.PublicID
			}
			if name == "" {
				return
			}
			if p.ID != "" {
				seenPartID[p.ID] = true
			}
			seenPartName[strings.ToLower(name)] = true
			participants = append(participants, conversationParticipant{
				ID:         p.ID,
				FullName:   name,
				Headline:   strings.TrimSpace(p.Headline),
				AvatarData: strings.TrimSpace(p.AvatarData),
				ProfileURL: strings.TrimSpace(p.ProfileURL),
				IsMe:       owner.matches(p.ID, name),
			})
		}

		for _, pid := range pIDsByConv[rec.Id] {
			if p, ok := profByID[pid]; ok {
				addProfile(p)
			}
		}

		// Also resolve any names from participant_names, title, or message senders not yet represented,
		// skipping any token that overlaps a known participant's name or headline.
		candidateNames := make([]string, 0, 6)
		candidateNames = append(candidateNames, splitParticipantNameTokens(rec.GetString("participant_names"))...)
		candidateNames = append(candidateNames, splitParticipantNameTokens(rec.GetString("title"))...)
		candidateNames = append(candidateNames, senderNamesByConv[rec.Id]...)

		overlapsExistingParticipant := func(cand string) bool {
			cLow := strings.ToLower(strings.TrimSpace(cand))
			if cLow == "" {
				return true
			}
			for _, ex := range participants {
				exName := strings.ToLower(strings.TrimSpace(ex.FullName))
				if exName != "" {
					if cLow == exName || strings.HasPrefix(cLow, exName+" ") || strings.HasPrefix(exName, cLow+" ") {
						return true
					}
				}
				exHL := strings.ToLower(strings.TrimSpace(ex.Headline))
				if exHL != "" && len(cLow) >= 4 && strings.Contains(exHL, cLow) {
					return true
				}
			}
			return false
		}

		for _, name := range candidateNames {
			key := strings.ToLower(name)
			if seenPartName[key] || overlapsExistingParticipant(name) {
				continue
			}
			if p, ok := profByLowerName[key]; ok {
				addProfile(p)
				continue
			}
			seenPartName[key] = true
			participants = append(participants, conversationParticipant{
				FullName: name,
				IsMe:     owner.matches("", name),
			})
		}

		others := make([]conversationParticipant, 0, len(participants))
		for _, p := range participants {
			if !p.IsMe {
				others = append(others, p)
			}
		}

		chatType := "dm"
		if len(others) > 1 {
			chatType = "group"
		}

		rawTitle := strings.TrimSpace(rec.GetString("title"))
		displayTitle := ""
		if chatType == "dm" {
			if len(others) == 1 {
				displayTitle = others[0].FullName
			} else if rawTitle != "" {
				displayTitle = rawTitle
			} else if len(participants) > 0 {
				displayTitle = participants[0].FullName
			}
		} else {
			// Group chat: keep explicit custom title if it doesn't merely list owner's name,
			// otherwise join other participant names cleanly.
			titleTokens := splitParticipantNameTokens(rawTitle)
			if rawTitle != "" && len(titleTokens) <= 1 && !owner.matches("", rawTitle) {
				displayTitle = rawTitle
			} else {
				names := make([]string, 0, len(others))
				for _, o := range others {
					names = append(names, o.FullName)
				}
				displayTitle = strings.Join(names, ", ")
			}
		}
		if displayTitle == "" {
			displayTitle = rawTitle
		}
		if displayTitle == "" {
			displayTitle = strings.TrimSpace(rec.GetString("participant_names"))
		}
		if displayTitle == "" {
			displayTitle = strings.TrimSpace(rec.GetString("conversation_urn"))
		}

		m["display_title"] = displayTitle
		m["chat_type"] = chatType
		m["participants"] = participants
		if link := linkedInThreadURL(rec.GetString("conversation_urn")); link != "" {
			m["linkedin_url"] = link
		}

		if chatType == "dm" && len(others) == 1 {
			cp := others[0]
			if cp.AvatarData != "" {
				m["avatar_data"] = cp.AvatarData
			}
			if cp.ID != "" {
				m["counterparty_profile_id"] = cp.ID
			}
			if cp.Headline != "" {
				m["counterparty_headline"] = cp.Headline
			}
			if cp.ProfileURL != "" {
				m["counterparty_profile_url"] = cp.ProfileURL
			}
		} else if len(others) > 0 {
			// For group chats, pick first available participant avatar as subtle fallback.
			for _, cp := range others {
				if cp.AvatarData != "" {
					m["avatar_data"] = cp.AvatarData
					break
				}
			}
		}

		if lr, ok := lastMsgByConv[rec.Id]; ok {
			isFromMe := lr.IsFromMe || owner.matches(lr.ProfileID, lr.Name)
			m["last_message_is_from_me"] = isFromMe
			senderName := CleanDisplayName(lr.Name)
			if senderName == "" && lr.ProfileID != "" {
				if p, ok := profByID[lr.ProfileID]; ok {
					senderName = CleanDisplayName(p.FullName)
				}
			}
			if senderName != "" {
				m["last_sender_name"] = senderName
			}
		}

		out = append(out, m)
	}
	return out
}

func listConversationsEnriched(app core.App, query, chatType string, limit, offset int) (map[string]any, error) {
	q := strings.TrimSpace(query)
	ct := strings.ToLower(strings.TrimSpace(chatType))
	filter := ""
	params := dbx.Params{}
	if q != "" {
		filter = "title ~ {:q} || participant_names ~ {:q} || last_message_preview ~ {:q} || notes ~ {:q}"
		params["q"] = q
	}

	fetchLimit := limit
	fetchOffset := offset
	if ct == "dm" || ct == "group" {
		// Fetch broader window so filtering by computed chat_type returns full pages.
		fetchLimit = 250
		fetchOffset = 0
	}

	recs, err := app.FindRecordsByFilter("conversations", filter, "-last_message_at,-last_seen_at", fetchLimit, fetchOffset, params)
	if err != nil {
		return nil, err
	}

	owner := detectOwnerIdentity(app)
	enriched := enrichConversations(app, recs, owner)

	if ct == "dm" || ct == "group" {
		filtered := make([]map[string]any, 0, len(enriched))
		for _, item := range enriched {
			if item["chat_type"] == ct {
				filtered = append(filtered, item)
			}
		}
		total := len(filtered)
		if offset > total {
			offset = total
		}
		end := offset + limit
		if end > total {
			end = total
		}
		return map[string]any{
			"items":  filtered[offset:end],
			"limit":  limit,
			"offset": offset,
			"total":  total,
		}, nil
	}

	return map[string]any{
		"items":  enriched,
		"limit":  limit,
		"offset": offset,
		"total":  len(enriched),
	}, nil
}

func getConversationDetail(app core.App, id string, limit, offset int) (map[string]any, error) {
	rec, err := app.FindRecordById("conversations", id)
	if err != nil {
		return nil, notFound("conversation not found")
	}

	var totalRow struct {
		Cnt int `db:"cnt"`
	}
	_ = app.DB().NewQuery(`SELECT COUNT(*) AS cnt FROM messages WHERE conversation_id = {:id}`).Bind(dbx.Params{"id": id}).One(&totalRow)

	// Fetch newest-first window (offset=0 is the latest messages, like LinkedIn/WhatsApp/Telegram),
	// then reverse so the returned slice reads top-to-bottom chronologically up to latest at bottom.
	msgRecs, err := app.FindRecordsByFilter("messages", "conversation_id = {:id}", "-sent_at,-created", limit, offset, dbx.Params{"id": id})
	if err != nil {
		return nil, err
	}

	owner := detectOwnerIdentity(app)
	enrichedConvs := enrichConversations(app, []*core.Record{rec}, owner)
	convMap := recordToMap(rec)
	if len(enrichedConvs) == 1 {
		convMap = enrichedConvs[0]
	}

	// Build profile cache from already-enriched participants + any additional message senders.
	profCache := map[string]*core.Record{}
	msgs := make([]map[string]any, 0, len(msgRecs))
	for i := len(msgRecs) - 1; i >= 0; i-- {
		mr := msgRecs[i]
		m := recordToMap(mr)
		spid := strings.TrimSpace(mr.GetString("sender_profile_id"))
		sname := CleanDisplayName(mr.GetString("sender_name"))
		if spid != "" {
			pRec, ok := profCache[spid]
			if !ok {
				if pr, err := app.FindRecordById("profiles", spid); err == nil && pr != nil {
					pRec = pr
				}
				profCache[spid] = pRec
			}
			if pRec != nil {
				if ad := strings.TrimSpace(pRec.GetString("avatar_data")); ad != "" {
					m["sender_avatar_data"] = ad
				}
				if hl := strings.TrimSpace(pRec.GetString("headline")); hl != "" {
					m["sender_headline"] = hl
				}
				if sname == "" {
					sname = CleanDisplayName(pRec.GetString("full_name"))
				}
			}
		}
		if sname != "" {
			m["sender_name"] = sname
		}
		isFromMe := mr.GetBool("is_from_me") || owner.matches(spid, sname)
		m["is_from_me"] = isFromMe
		msgs = append(msgs, m)
	}

	hasMore := offset+len(msgs) < totalRow.Cnt
	return map[string]any{
		"conversation":     convMap,
		"messages":         msgs,
		"total_messages":   totalRow.Cnt,
		"limit":            limit,
		"offset":           offset,
		"has_more":         hasMore,
		"owner_profile_id": owner.ProfileID,
		"owner_name":       owner.FullName,
	}, nil
}
