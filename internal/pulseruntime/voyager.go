package pulseruntime

import (
	"encoding/json"
	"strings"
)

// ExtractVoyagerBatch parses a raw LinkedIn Voyager API or SSR JSON payload
// (RestLi or GraphQL normalized response with included[] + data) into structured
// Pulse inputs. It is defensive against evolving LinkedIn schemas and never
// panics on unexpected shapes.
func ExtractVoyagerBatch(payload VoyagerPayload) IngestBatchRequest {
	var out IngestBatchRequest
	out.Source = "extension"
	out.PageURL = payload.PageURL
	out.ObservedAt = payload.CapturedAt

	if len(payload.Body) == 0 {
		return out
	}
	var root any
	if err := json.Unmarshal(payload.Body, &root); err != nil {
		return out
	}
	rootMap, ok := root.(map[string]any)
	if !ok {
		return out
	}

	// Collect all entity objects from `included`, `data` (recursively for nested
	// GraphQL responses such as messengerConversationsBySyncToken /
	// messengerMessagesBySyncToken), and top-level `elements`.
	entities := make([]map[string]any, 0, 64)
	byURN := make(map[string]map[string]any, 64)
	msgParentConv := make(map[string]string)

	addEntity := func(m map[string]any) {
		if m == nil {
			return
		}
		entities = append(entities, m)
		for _, k := range []string{"entityUrn", "urn", "objectUrn", "dashEntityUrn", "backendUrn"} {
			if u := CanonicalURN(strField(m, k)); u != "" {
				if _, exists := byURN[u]; !exists {
					byURN[u] = m
				}
			}
		}
	}

	var walkNested func(v any, enclosingConvURN string, depth int)
	walkNested = func(v any, enclosingConvURN string, depth int) {
		if depth > 9 || v == nil {
			return
		}
		switch x := v.(type) {
		case []any:
			for _, item := range x {
				walkNested(item, enclosingConvURN, depth+1)
			}
		case map[string]any:
			typ := strings.ToLower(strField(x, "$type"))
			urn := firstURN(x, "entityUrn", "urn", "dashEntityUrn", "objectUrn", "backendUrn")
			looksEntity := urn != "" || typ != "" || x["conversationParticipants"] != nil || x["*conversationParticipants"] != nil || (x["deliveredAt"] != nil && (x["body"] != nil || x["renderContentFallbackText"] != nil))
			if looksEntity {
				addEntity(x)
			}
			nextConv := enclosingConvURN
			if isConversationEntity(typ, urn, x) && urn != "" {
				nextConv = urn
			}
			if enclosingConvURN != "" && isMessageEntity(typ, urn, x) && urn != "" {
				if _, ok := msgParentConv[urn]; !ok {
					msgParentConv[urn] = enclosingConvURN
				}
			}
			for _, child := range x {
				switch child.(type) {
				case map[string]any, []any:
					walkNested(child, nextConv, depth+1)
				}
			}
		}
	}

	if inc, ok := rootMap["included"].([]any); ok {
		for _, item := range inc {
			if m, ok := item.(map[string]any); ok {
				addEntity(m)
			}
		}
	}
	if dataVal, ok := rootMap["data"]; ok {
		walkNested(dataVal, "", 0)
	}
	if elems, ok := rootMap["elements"].([]any); ok {
		walkNested(elems, "", 0)
	}

	// Pass 1: Extract organizations & profiles so references resolve cleanly.
	profileURNSeen := map[string]bool{}
	orgURNSeen := map[string]bool{}
	postURNSeen := map[string]bool{}
	commentURNSeen := map[string]bool{}
	convURNSeen := map[string]bool{}
	msgURNSeen := map[string]bool{}
	notifURNSeen := map[string]bool{}

	for _, e := range entities {
		typ := strings.ToLower(strField(e, "$type"))
		urn := firstURN(e, "entityUrn", "urn", "dashEntityUrn", "objectUrn")

		// Organizations / Companies / Schools
		if isOrgEntity(typ, urn) {
			org := extractVoyagerOrg(e, urn)
			if org.OrgURN != "" || org.Slug != "" || org.Name != "" {
				key := org.OrgURN
				if key == "" {
					key = org.Slug
				}
				if key != "" && !orgURNSeen[key] {
					orgURNSeen[key] = true
					out.Organizations = append(out.Organizations, org)
				}
			}
			continue
		}

		// Profiles / MiniProfiles
		if isProfileEntity(typ, urn, e) {
			prof := extractVoyagerProfile(e, urn)
			if prof.MemberURN != "" || prof.PublicID != "" || prof.ProfileURL != "" {
				key := prof.MemberURN
				if key == "" {
					key = prof.PublicID
				}
				if key != "" && !profileURNSeen[key] {
					profileURNSeen[key] = true
					out.Profiles = append(out.Profiles, prof)
				}
			}
		}
	}

	// Pass 2: Extract connections, posts, comments, conversations, messages, notifications.
	for _, e := range entities {
		typ := strings.ToLower(strField(e, "$type"))
		urn := firstURN(e, "entityUrn", "urn", "dashEntityUrn", "objectUrn")

		// Connections
		if isConnectionEntity(typ, urn) {
			if conn, ok := extractVoyagerConnection(e, byURN); ok {
				out.Connections = append(out.Connections, conn)
			}
			continue
		}

		// Feed updates / Posts
		if isPostEntity(typ, urn, e) {
			if post, ok := extractVoyagerPost(e, urn, byURN); ok {
				if post.PostURN != "" && !postURNSeen[post.PostURN] {
					postURNSeen[post.PostURN] = true
					out.Posts = append(out.Posts, post)
				}
			}
			continue
		}

		// Comments
		if isCommentEntity(typ, urn) {
			if c, ok := extractVoyagerComment(e, urn, byURN); ok {
				if c.CommentURN != "" && !commentURNSeen[c.CommentURN] {
					commentURNSeen[c.CommentURN] = true
					out.Comments = append(out.Comments, c)
				}
			}
			continue
		}

		// Conversations
		if isConversationEntity(typ, urn, e) {
			if conv, ok := extractVoyagerConversation(e, urn, byURN); ok {
				if conv.ConversationURN != "" && !convURNSeen[conv.ConversationURN] {
					convURNSeen[conv.ConversationURN] = true
					out.Conversations = append(out.Conversations, conv)
				}
			}
			continue
		}

		// Messages
		if isMessageEntity(typ, urn, e) {
			if msg, ok := extractVoyagerMessage(e, urn, byURN, msgParentConv[urn]); ok {
				key := msg.EventURN
				if key == "" {
					key = msg.ConversationURN + ":" + ShortHash(msg.SenderName, msg.SentAt, msg.Body)
				}
				if !msgURNSeen[key] {
					msgURNSeen[key] = true
					out.Messages = append(out.Messages, msg)
				}
			}
			continue
		}

		// Notifications
		if isNotificationEntity(typ, urn) {
			if notif, ok := extractVoyagerNotification(e, urn, byURN); ok {
				key := notif.NotificationURN
				if key == "" {
					key = ShortHash(notif.Kind, notif.Text, notif.TargetURL)
				}
				if !notifURNSeen[key] {
					notifURNSeen[key] = true
					out.Notifications = append(out.Notifications, notif)
				}
			}
		}
	}

	return out
}

func strField(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	switch x := v.(type) {
	case string:
		return strings.TrimSpace(x)
	case map[string]any:
		if t, ok := x["text"].(string); ok {
			return strings.TrimSpace(t)
		}
	}
	return ""
}

func intField(m map[string]any, keys ...string) int {
	for _, k := range keys {
		if m == nil {
			continue
		}
		switch v := m[k].(type) {
		case float64:
			return int(v)
		case int:
			return v
		case int64:
			return int(v)
		}
	}
	return 0
}

func int64Field(m map[string]any, keys ...string) int64 {
	for _, k := range keys {
		if m == nil {
			continue
		}
		switch v := m[k].(type) {
		case float64:
			return int64(v)
		case int64:
			return v
		case int:
			return int64(v)
		}
	}
	return 0
}

func firstURN(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if u := CanonicalURN(strField(m, k)); u != "" {
			return u
		}
	}
	return ""
}

func nestedText(m map[string]any, path ...string) string {
	cur := any(m)
	for _, key := range path {
		cm, ok := cur.(map[string]any)
		if !ok || cm == nil {
			return ""
		}
		cur = cm[key]
	}
	switch v := cur.(type) {
	case string:
		return strings.TrimSpace(v)
	case map[string]any:
		if t, ok := v["text"].(string); ok {
			return strings.TrimSpace(t)
		}
	}
	return ""
}

func resolveRef(m map[string]any, byURN map[string]map[string]any, keys ...string) (string, map[string]any) {
	for _, k := range keys {
		v, ok := m[k]
		if !ok || v == nil {
			continue
		}
		switch x := v.(type) {
		case string:
			if u := CanonicalURN(x); u != "" {
				return u, byURN[u]
			}
		case map[string]any:
			u := firstURN(x, "entityUrn", "urn", "objectUrn")
			if u != "" && byURN[u] != nil {
				return u, byURN[u]
			}
			return u, x
		}
	}
	return "", nil
}

func isOrgEntity(typ, urn string) bool {
	if strings.Contains(typ, "organization.company") ||
		strings.Contains(typ, "minicompany") ||
		strings.Contains(typ, "organization.school") ||
		strings.Contains(typ, "minischool") {
		return true
	}
	return strings.HasPrefix(urn, "urn:li:fsd_company:") ||
		strings.HasPrefix(urn, "urn:li:fs_miniCompany:") ||
		strings.HasPrefix(urn, "urn:li:organization:") ||
		strings.HasPrefix(urn, "urn:li:company:")
}

func extractVoyagerOrg(e map[string]any, urn string) OrganizationInput {
	slug, canonical := ExtractOrgSlug(strField(e, "url"), strField(e, "universalName"))
	name := strField(e, "name")
	if name == "" {
		name = nestedText(e, "title")
	}
	return OrganizationInput{
		OrgURN:   urn,
		Slug:     slug,
		Name:     name,
		Industry: strField(e, "industryName"),
		Tagline:  strField(e, "tagline"),
		Website:  strField(e, "companyPageUrl"),
		OrgURL:   canonical,
		LogoURL:  extractVoyagerAvatarURL(e),
	}
}

func isProfileEntity(typ, urn string, e map[string]any) bool {
	if strings.Contains(typ, "identity.profile.profile") ||
		strings.Contains(typ, "identity.shared.miniprofile") ||
		strings.Contains(typ, "miniprofile") {
		return true
	}
	if strings.HasPrefix(urn, "urn:li:fsd_profile:") ||
		strings.HasPrefix(urn, "urn:li:fs_miniProfile:") ||
		strings.HasPrefix(urn, "urn:li:member:") {
		// Ensure it actually looks like a profile (has name or publicIdentifier).
		if strField(e, "firstName") != "" || strField(e, "lastName") != "" || strField(e, "publicIdentifier") != "" || strField(e, "headline") != "" {
			return true
		}
	}
	return false
}

// extractVoyagerAvatarURL extracts a signed https://media.licdn.com/dms/image/...
// profile photo URL from Voyager's VectorImage structure (picture / profilePicture /
// displayImageReference.vectorImage), picking a ~200px artifact when available.
func extractVoyagerAvatarURL(e map[string]any) string {
	var findVectorImage func(v any, depth int) (string, []any)
	findVectorImage = func(v any, depth int) (string, []any) {
		if depth > 6 || v == nil {
			return "", nil
		}
		m, ok := v.(map[string]any)
		if !ok {
			return "", nil
		}
		if root, ok := m["rootUrl"].(string); ok && strings.HasPrefix(strings.ToLower(strings.TrimSpace(root)), "https://media.licdn.com/dms/image/") {
			if arts, ok := m["artifacts"].([]any); ok && len(arts) > 0 {
				return strings.TrimSpace(root), arts
			}
		}
		for _, k := range []string{
			"vectorImage",
			"displayImageReference",
			"displayImageWithFrameReferenceUnion",
			"displayImageReferenceResolutionResult",
			"originalImageReference",
			"logoResolutionResult",
			"logoV2",
			"logo",
			"profilePicture",
			"picture",
			"image",
			"com.linkedin.common.VectorImage",
		} {
			if child, exists := m[k]; exists && child != nil {
				if root, arts := findVectorImage(child, depth+1); root != "" {
					return root, arts
				}
			}
		}
		return "", nil
	}

	root, arts := findVectorImage(e, 0)
	if root == "" || len(arts) == 0 {
		return ""
	}
	bestSeg := ""
	bestDiff := 1_000_000
	for _, a := range arts {
		am, ok := a.(map[string]any)
		if !ok {
			continue
		}
		seg := strings.TrimSpace(strField(am, "fileIdentifyingUrlPathSegment"))
		if seg == "" {
			continue
		}
		w := intField(am, "width")
		diff := w - 200
		if diff < 0 {
			diff = -diff
		}
		if bestSeg == "" || (w > 0 && diff < bestDiff) {
			bestSeg = seg
			bestDiff = diff
		}
	}
	if bestSeg == "" {
		return ""
	}
	return root + bestSeg
}

func extractVoyagerProfile(e map[string]any, urn string) ProfileInput {
	first := strField(e, "firstName")
	last := strField(e, "lastName")
	full := strings.TrimSpace(first + " " + last)
	if full == "" {
		full = strField(e, "fullName")
	}
	pubID, canonicalURL := ExtractProfilePublicID(strField(e, "navigationUrl"), strField(e, "publicIdentifier"))
	headline := strField(e, "headline")
	if headline == "" {
		headline = strField(e, "occupation")
	}
	about := strField(e, "summary")
	if about == "" {
		about = strField(e, "about")
	}
	location := strField(e, "locationName")
	if location == "" {
		location = nestedText(e, "geoLocation", "geo", "defaultLocalizedName")
	}
	if location == "" {
		location = nestedText(e, "geoLocationName")
	}
	avatarURL := extractVoyagerAvatarURL(e)

	detail := "card"
	if about != "" || strField(e, "industryName") != "" || e["profileTopPosition"] != nil || e["experience"] != nil {
		detail = "full"
	} else if headline == "" && location == "" {
		detail = "ref"
	}

	return ProfileInput{
		MemberURN:        urn,
		PublicID:         pubID,
		ProfileURL:       canonicalURL,
		FullName:         full,
		FirstName:        first,
		LastName:         last,
		Headline:         headline,
		Location:         location,
		About:            about,
		Industry:         strField(e, "industryName"),
		ConnectionDegree: strField(e, "distance"),
		AvatarURL:        avatarURL,
		DetailLevel:      detail,
	}
}

func isConnectionEntity(typ, urn string) bool {
	return strings.Contains(typ, "relationships.connection") ||
		strings.Contains(typ, "relationships.shared.connection") ||
		strings.HasPrefix(urn, "urn:li:fsd_connection:")
}

func extractVoyagerConnection(e map[string]any, byURN map[string]map[string]any) (ConnectionInput, bool) {
	profURN, profMap := resolveRef(e, byURN, "*connectedMemberResolutionResult", "connectedMemberResolutionResult", "*connectedMember", "connectedMember", "*miniProfile", "miniProfile")
	if profURN == "" && profMap == nil {
		return ConnectionInput{}, false
	}
	var pubID, profURL, fullName, headline string
	if profMap != nil {
		p := extractVoyagerProfile(profMap, profURN)
		if p.MemberURN != "" {
			profURN = p.MemberURN
		}
		pubID = p.PublicID
		profURL = p.ProfileURL
		fullName = p.FullName
		headline = p.Headline
	}
	connectedAt := FormatUnixMillis(int64Field(e, "createdAt", "connectedAt"))
	precision := ""
	if connectedAt != "" {
		precision = "exact"
	}
	return ConnectionInput{
		ProfileURN:         profURN,
		ProfilePublicID:    pubID,
		ProfileURL:         profURL,
		ProfileName:        fullName,
		Headline:           headline,
		ConnectedAt:        connectedAt,
		ConnectedPrecision: precision,
		Status:             "connected",
		Source:             "extension",
	}, true
}

func isPostEntity(typ, urn string, e map[string]any) bool {
	if strings.Contains(typ, "feed.update") || strings.Contains(typ, "feed.render.updatev2") {
		return true
	}
	if strings.HasPrefix(urn, "urn:li:fsd_update:") ||
		strings.HasPrefix(urn, "urn:li:activity:") ||
		strings.HasPrefix(urn, "urn:li:ugcPost:") {
		return e["commentary"] != nil || e["actor"] != nil
	}
	return false
}

func extractVoyagerPost(e map[string]any, urn string, byURN map[string]map[string]any) (PostInput, bool) {
	// Extract the canonical activity/ugcPost/share URN when wrapped inside fsd_update:(urn:li:activity:...,...)
	postURN := extractInnerPostURN(urn)
	if postURN == "" {
		if md, ok := e["metadata"].(map[string]any); ok {
			if u := CanonicalURN(strField(md, "backendUrn")); u != "" {
				postURN = u
			}
		}
	}
	if postURN == "" {
		postURN = urn
	}

	text := nestedText(e, "commentary", "text")
	if text == "" {
		text = nestedText(e, "commentary")
	}
	if text == "" {
		text = nestedText(e, "content", "articleComponent", "title")
	}

	// Actor info
	var authorName, authorHeadline, authorURN, authorPubID, authorURL, authorOrgURN string
	if actor, ok := e["actor"].(map[string]any); ok {
		authorName = nestedText(actor, "name")
		authorHeadline = nestedText(actor, "description")
		navURL := strField(actor, "navigationUrl")
		if navURL == "" {
			navURL = nestedText(actor, "navigationContext", "actionTarget")
		}
		if strings.Contains(navURL, "/in/") {
			authorPubID, authorURL = ExtractProfilePublicID(navURL, "")
		} else if strings.Contains(navURL, "/company/") || strings.Contains(navURL, "/school/") {
			_, _ = ExtractOrgSlug(navURL, "")
		}
		if u := CanonicalURN(strField(actor, "urn")); u != "" {
			if strings.Contains(u, "company") || strings.Contains(u, "organization") {
				authorOrgURN = u
			} else {
				authorURN = u
			}
		}
		if subDesc := nestedText(actor, "subDescription"); strings.Contains(strings.ToLower(subDesc), "promoted") || strings.Contains(strings.ToLower(subDesc), "sponsorizz") {
			// Handled below via isSponsored
		}
	}

	isSponsored := false
	if actor, ok := e["actor"].(map[string]any); ok {
		sub := strings.ToLower(nestedText(actor, "subDescription"))
		if strings.Contains(sub, "promoted") || strings.Contains(sub, "sponsorizz") {
			isSponsored = true
		}
	}
	if e["adTracking"] != nil || e["sponsoredContent"] != nil {
		isSponsored = true
	}

	// If no text and no author, skip empty shell objects.
	if text == "" && authorName == "" {
		return PostInput{}, false
	}

	// Social counts (may be inline or referenced via *socialDetail)
	reactions, comments, reposts, impressions := 0, 0, 0, 0
	if _, sd := resolveRef(e, byURN, "*socialDetail", "socialDetail"); sd != nil {
		if _, counts := resolveRef(sd, byURN, "*totalSocialActivityCounts", "totalSocialActivityCounts"); counts != nil {
			reactions = intField(counts, "numLikes", "reactionTypeCounts")
			comments = intField(counts, "numComments")
			reposts = intField(counts, "numShares")
			impressions = intField(counts, "numImpressions", "impressionCount", "impressions")
		}
	}
	if impressions == 0 {
		impressions = intField(e, "numImpressions", "impressionCount", "impressions")
	}

	repostOf := ""
	if rURN, _ := resolveRef(e, byURN, "*resharedUpdate", "resharedUpdate"); rURN != "" {
		repostOf = extractInnerPostURN(rURN)
	}

	publishedAt, precision := "", ""
	if ts, ok := DecodeSnowflakeTime(postURN); ok {
		publishedAt = ts
		precision = "exact"
	} else if ms := int64Field(e, "createdAt", "publishedAt"); ms > 0 {
		publishedAt = FormatUnixMillis(ms)
		precision = "exact"
	}

	postURL := ""
	if strings.HasPrefix(postURN, "urn:li:activity:") || strings.HasPrefix(postURN, "urn:li:ugcPost:") {
		postURL = "https://www.linkedin.com/feed/update/" + postURN + "/"
	}

	return PostInput{
		PostURN:            postURN,
		URL:                postURL,
		AuthorProfileURN:   authorURN,
		AuthorPublicID:     authorPubID,
		AuthorProfileURL:   authorURL,
		AuthorOrgURN:       authorOrgURN,
		AuthorName:         authorName,
		AuthorHeadline:     authorHeadline,
		RepostOfURN:        repostOf,
		Text:               text,
		PublishedAt:        publishedAt,
		PublishedPrecision: precision,
		ReactionsCount:     reactions,
		CommentsCount:      comments,
		RepostsCount:       reposts,
		ImpressionsCount:   impressions,
		IsSponsored:        isSponsored,
		Source:             "extension",
	}, true
}

func extractInnerPostURN(urn string) string {
	for _, prefix := range []string{"urn:li:activity:", "urn:li:ugcPost:", "urn:li:share:"} {
		idx := strings.Index(urn, prefix)
		if idx >= 0 {
			rest := urn[idx:]
			if cut := strings.IndexAny(rest, ",)"); cut >= 0 {
				rest = rest[:cut]
			}
			return strings.TrimSpace(rest)
		}
	}
	return CanonicalURN(urn)
}

func isCommentEntity(typ, urn string) bool {
	return strings.Contains(typ, "social.comment") ||
		strings.Contains(typ, "feed.comment") ||
		strings.HasPrefix(urn, "urn:li:fsd_comment:") ||
		strings.HasPrefix(urn, "urn:li:comment:")
}

func extractVoyagerComment(e map[string]any, urn string, byURN map[string]map[string]any) (CommentInput, bool) {
	text := nestedText(e, "commentary", "text")
	if text == "" {
		text = nestedText(e, "comment", "values")
	}
	if text == "" {
		text = nestedText(e, "commentary")
	}
	if text == "" {
		return CommentInput{}, false
	}

	var authorURN, authorPubID, authorURL, authorName, authorHeadline string
	if commenter, ok := e["commenter"].(map[string]any); ok {
		authorName = nestedText(commenter, "title")
		authorHeadline = nestedText(commenter, "subtitle")
		navURL := strField(commenter, "navigationUrl")
		if navURL != "" {
			authorPubID, authorURL = ExtractProfilePublicID(navURL, "")
		}
		if u, pm := resolveRef(commenter, byURN, "*author", "author", "commenterProfileId"); u != "" || pm != nil {
			authorURN = u
			if pm != nil {
				p := extractVoyagerProfile(pm, u)
				if authorName == "" {
					authorName = p.FullName
				}
				if authorPubID == "" {
					authorPubID, authorURL = p.PublicID, p.ProfileURL
				}
			}
		}
	}

	postURN := extractInnerPostURN(urn)
	if pu := CanonicalURN(strField(e, "threadUrn")); pu != "" {
		postURN = extractInnerPostURN(pu)
	}
	publishedAt, precision := "", ""
	if ms := int64Field(e, "createdAt"); ms > 0 {
		publishedAt = FormatUnixMillis(ms)
		precision = "exact"
	} else if ts, ok := DecodeSnowflakeTime(urn); ok {
		publishedAt = ts
		precision = "exact"
	}

	return CommentInput{
		CommentURN:         urn,
		PostURN:            postURN,
		AuthorProfileURN:   authorURN,
		AuthorPublicID:     authorPubID,
		AuthorProfileURL:   authorURL,
		AuthorName:         authorName,
		AuthorHeadline:     authorHeadline,
		Text:               text,
		PublishedAt:        publishedAt,
		PublishedPrecision: precision,
	}, true
}

func isConversationEntity(typ, urn string, e map[string]any) bool {
	if strings.Contains(typ, "messaging.conversation") ||
		strings.Contains(typ, "messenger.conversation") ||
		strings.HasPrefix(urn, "urn:li:msg_conversation:") ||
		strings.HasPrefix(urn, "urn:li:fs_conversation:") {
		return true
	}
	return urn != "" && (e["conversationParticipants"] != nil || e["*conversationParticipants"] != nil)
}

func extractVoyagerConversation(e map[string]any, urn string, byURN map[string]map[string]any) (ConversationInput, bool) {
	convURN := CanonicalConversationKey(urn)
	if convURN == "" {
		convURN = CanonicalConversationKey(strField(e, "backendUrn"))
	}
	if convURN == "" {
		return ConversationInput{}, false
	}
	title := strField(e, "title")
	var participants []ProfileInput
	var names []string
	seenNames := map[string]bool{}

	addParticipant := func(pMap map[string]any) {
		p := extractParticipantFromMessaging(pMap, byURN)
		if p.FullName != "" || p.MemberURN != "" || p.PublicID != "" {
			participants = append(participants, p)
			if p.FullName != "" && !seenNames[p.FullName] {
				seenNames[p.FullName] = true
				names = append(names, p.FullName)
			}
		}
	}

	if rawList, ok := e["*conversationParticipants"].([]any); ok {
		for _, item := range rawList {
			if ref, ok := item.(string); ok {
				if pMap := byURN[CanonicalURN(ref)]; pMap != nil {
					addParticipant(pMap)
				}
			}
		}
	}
	if rawList, ok := e["conversationParticipants"].([]any); ok {
		for _, item := range rawList {
			switch x := item.(type) {
			case map[string]any:
				addParticipant(x)
			case string:
				if pMap := byURN[CanonicalURN(x)]; pMap != nil {
					addParticipant(pMap)
				}
			}
		}
	}

	lastAt := FormatUnixMillis(int64Field(e, "lastActivityAt", "lastMessageAt"))
	lastPreview := ""
	if msgsObj, ok := e["messages"].(map[string]any); ok {
		if elems, ok := msgsObj["elements"].([]any); ok && len(elems) > 0 {
			var bestTS int64 = -1
			for _, rawElem := range elems {
				m, ok := rawElem.(map[string]any)
				if !ok {
					continue
				}
				txt := nestedText(m, "body", "text")
				if txt == "" {
					txt = nestedText(m, "body")
				}
				if txt == "" {
					txt = strField(m, "renderContentFallbackText")
				}
				ts := int64Field(m, "deliveredAt", "createdAt")
				if txt != "" && (lastPreview == "" || ts > bestTS) {
					bestTS = ts
					lastPreview = txt
					if tsStr := FormatUnixMillis(ts); tsStr != "" {
						lastAt = MaxTimestamp(lastAt, tsStr)
					}
				}
			}
		}
	}

	return ConversationInput{
		ConversationURN:  convURN,
		Title:            title,
		ParticipantNames: strings.Join(names, ", "),
		Participants:     participants,
		LastMessageAt:    lastAt,
		LastMessageText:  lastPreview,
	}, true
}

func extractParticipantFromMessaging(m map[string]any, byURN map[string]map[string]any) ProfileInput {
	if pt, ok := m["participantType"].(map[string]any); ok {
		if mem, ok := pt["member"].(map[string]any); ok {
			first := nestedText(mem, "firstName")
			last := nestedText(mem, "lastName")
			full := strings.TrimSpace(first + " " + last)
			pubID, profURL := ExtractProfilePublicID(strField(mem, "profileUrl"), "")
			headline := nestedText(mem, "headline")
			return ProfileInput{
				MemberURN:   firstURN(m, "hostIdentityUrn", "entityUrn"),
				PublicID:    pubID,
				ProfileURL:  profURL,
				FullName:    full,
				FirstName:   first,
				LastName:    last,
				Headline:    headline,
				DetailLevel: "card",
			}
		}
		if org, ok := pt["organization"].(map[string]any); ok {
			name := nestedText(org, "name")
			return ProfileInput{
				MemberURN:   firstURN(m, "hostIdentityUrn", "entityUrn"),
				FullName:    name,
				DetailLevel: "ref",
			}
		}
	}
	u := firstURN(m, "entityUrn", "hostIdentityUrn")
	if ref := byURN[u]; ref != nil {
		if _, hasPT := ref["participantType"]; hasPT {
			return extractParticipantFromMessaging(ref, byURN)
		}
		return extractVoyagerProfile(ref, u)
	}
	return extractVoyagerProfile(m, u)
}

func isMessageEntity(typ, urn string, e map[string]any) bool {
	if strings.Contains(typ, "messaging.message") ||
		strings.Contains(typ, "messaging.event") ||
		strings.Contains(typ, "messenger.message") ||
		strings.HasPrefix(urn, "urn:li:msg_message:") ||
		strings.HasPrefix(urn, "urn:li:msg_event:") {
		return true
	}
	return e["deliveredAt"] != nil && (e["body"] != nil || e["renderContentFallbackText"] != nil)
}

func extractVoyagerMessage(e map[string]any, urn string, byURN map[string]map[string]any, fallbackConvURN string) (MessageInput, bool) {
	body := nestedText(e, "body", "text")
	if body == "" {
		body = nestedText(e, "body")
	}
	if body == "" {
		body = nestedText(e, "eventContent", "attributedBody", "text")
	}
	if body == "" {
		body = strField(e, "renderContentFallbackText")
	}
	if body == "" {
		body = strField(e, "subject")
	}
	if body == "" {
		return MessageInput{}, false
	}

	convURN := CanonicalConversationKey(strField(e, "conversationUrn"))
	if convURN == "" {
		convURN = CanonicalConversationKey(strField(e, "*conversation"))
	}
	if convURN == "" {
		convURN = CanonicalConversationKey(strField(e, "backendConversationUrn"))
	}
	if convURN == "" {
		if convObj, ok := e["conversation"].(map[string]any); ok {
			convURN = CanonicalConversationKey(firstURN(convObj, "entityUrn", "backendUrn", "urn"))
		}
	}
	if convURN == "" {
		convURN = CanonicalConversationKey(fallbackConvURN)
	}
	if convURN == "" {
		return MessageInput{}, false
	}

	var senderURN, senderPubID, senderURL, senderName string
	if su, sm := resolveRef(e, byURN, "*sender", "sender", "*actor", "actor", "*from", "from"); su != "" || sm != nil {
		senderURN = su
		if sm != nil {
			p := extractParticipantFromMessaging(sm, byURN)
			if p.MemberURN != "" {
				senderURN = p.MemberURN
			}
			senderPubID = p.PublicID
			senderURL = p.ProfileURL
			senderName = p.FullName
		}
	}

	sentAt := FormatUnixMillis(int64Field(e, "deliveredAt", "createdAt"))
	precision := ""
	if sentAt != "" {
		precision = "exact"
	}

	return MessageInput{
		EventURN:         urn,
		ConversationURN:  convURN,
		SenderProfileURN: senderURN,
		SenderPublicID:   senderPubID,
		SenderProfileURL: senderURL,
		SenderName:       senderName,
		Body:             body,
		SentAt:           sentAt,
		SentPrecision:    precision,
		Source:           "extension",
	}, true
}

func isNotificationEntity(typ, urn string) bool {
	return strings.Contains(typ, "notifications.card") ||
		strings.Contains(typ, "notificationcard") ||
		strings.HasPrefix(urn, "urn:li:fsd_notificationCard:")
}

func extractVoyagerNotification(e map[string]any, urn string, _ map[string]map[string]any) (NotificationInput, bool) {
	text := nestedText(e, "headline")
	if text == "" {
		text = nestedText(e, "text")
	}
	if text == "" {
		return NotificationInput{}, false
	}
	targetURL := strField(e, "cardActionUrl")
	if targetURL == "" {
		targetURL = nestedText(e, "cardAction", "actionTarget")
	}
	occurredAt := FormatUnixMillis(int64Field(e, "publishedAt", "createdAt"))
	precision := ""
	if occurredAt != "" {
		precision = "exact"
	}
	isRead, _ := e["read"].(bool)
	kind := strField(e, "notificationType")
	if kind == "" {
		kind = "card"
	}
	return NotificationInput{
		NotificationURN:   urn,
		Kind:              kind,
		Text:              text,
		TargetURL:         targetURL,
		OccurredAt:        occurredAt,
		OccurredPrecision: precision,
		IsRead:            isRead,
	}, true
}
