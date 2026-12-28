package pulseruntime

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

var (
	socialProofTwoRe = regexp.MustCompile(`(?i)^[^,\n]{2,50},\s+[^,\n]{2,50},?\s+(?:and|e)\s+([\d,.]+)\s*(k|m)?\s*(?:others?|altr[ie])(?:\s+(?:reacted|hanno reagito))?$`)
	socialProofOneRe = regexp.MustCompile(`(?i)^[^,\n]{2,60}\s+(?:and\s+([\d,.]+)\s*(k|m)?\s*others?(?:\s+reacted)?|e\s+altr[ie]\s+([\d,.]+)\s*(k|m)?(?:\s+hanno reagito)?)$`)
	verifyBadgeRe    = regexp.MustCompile(`(?i)^(?:verify\s+in\s+\d+|get\s+verified\b|verifica\s+in\s+\d+)`)
	workModeNoiseRe   = regexp.MustCompile(`(?i)^(?:on-?site|remote|hybrid|full-?time|part-?time|contract|self-?employed|freelance|internship|seasonal|da remoto|in sede|ibrido)$`)
	trailingMoreRe    = regexp.MustCompile(`(?i)\s*(?:…|\.\.\.)?\s*(?:more|see\s+more|vedi\s+altro|altro)\s*$`)
	displayBadgeRe    = regexp.MustCompile(`(?i)(?:\s*(?:verified|premium)\s+profile.*|\s*[•·,]?\s*(?:open\s+to\s+work|hiring)\b.*|\s*[•·]\s*(?:1st|2nd|3rd\+?|1°|2°|3°\+?|you|tu|author|autore).*|\s+(?:1st|2nd|3rd\+?|1°|2°|3°\+?)|\s+(?:author|autore))$`)
	commentImprLineRe = regexp.MustCompile(`(?i)^\d[\d,.]*[km]?\s*(?:impressions?|impressioni|views?|visualizzazioni)$`)
	commentBadgeOnlyRe = regexp.MustCompile(`(?i)^(?:[•·]\s*)?(?:verified(?:\s+profile)?|premium(?:\s+profile)?|open\s+to\s+work|hiring|author|autore|you|1st|2nd|3rd\+?)(?:\s*[•·,]?\s*(?:verified(?:\s+profile)?|premium(?:\s+profile)?|open\s+to\s+work|hiring|author|autore|you|1st|2nd|3rd\+?))*$`)
)

// CleanDisplayName strips LinkedIn profile badges ("Premium Profile 2nd",
// "Verified Profile 1st", "Open to work", "Author") that sometimes leak onto names.
func CleanDisplayName(raw string) string {
	s := strings.TrimSpace(raw)
	for i := 0; i < 3; i++ {
		next := strings.TrimSpace(displayBadgeRe.ReplaceAllString(s, ""))
		if next == s || next == "" {
			break
		}
		s = next
	}
	return strings.TrimRight(s, " •·,-")
}

// CleanCommentText strips leaked author names, long author headlines,
// "126 impressions", "... more", and badge noise from a LinkedIn comment body
// while preserving intentional paragraph breaks (`\n\n`).
func CleanCommentText(raw, authorName, authorHeadline string) string {
	s := strings.ReplaceAll(strings.TrimSpace(raw), "\r\n", "\n")
	if s == "" {
		return ""
	}
	cleanAuthor := strings.ToLower(CleanDisplayName(authorName))
	cleanHL := strings.ToLower(strings.TrimSpace(authorHeadline))
	cleanHLPrefix := strings.TrimSuffix(strings.TrimSuffix(cleanHL, "…"), "...")

	lines := strings.Split(s, "\n")
	out := make([]string, 0, len(lines))
	headerPhase := true

	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			if !headerPhase && len(out) > 0 && out[len(out)-1] != "" {
				out = append(out, "")
			}
			continue
		}
		low := strings.ToLower(trimmed)

		// Always strip comment impressions ("126 impressions"), standalone "... more", and badge-only lines.
		if commentImprLineRe.MatchString(trimmed) ||
			commentBadgeOnlyRe.MatchString(trimmed) ||
			low == "like" || low == "reply" || low == "mi piace" || low == "rispondi" ||
			low == "see translation" || low == "vedi traduzione" ||
			low == "more" || low == "... more" || low == "...more" || low == "…more" || low == "… more" {
			continue
		}

		if headerPhase {
			// Skip repeated author name line (e.g. "Keith Gardner" or "Keith Gardner Verified Profile 2nd").
			if cleanAuthor != "" {
				if low == cleanAuthor ||
					(strings.HasPrefix(low, cleanAuthor) &&
						(len(trimmed) <= len(cleanAuthor)+18 ||
							strings.Contains(low[len(cleanAuthor):], "profile") ||
							strings.Contains(low[len(cleanAuthor):], "open to work") ||
							strings.Contains(low[len(cleanAuthor):], "author") ||
							strings.Contains(low[len(cleanAuthor):], "1st") ||
							strings.Contains(low[len(cleanAuthor):], "2nd") ||
							strings.Contains(low[len(cleanAuthor):], "3rd"))) {
					// Make sure we don't accidentally drop an actual sentence replying to someone else!
					rest := strings.TrimSpace(trimmed[len(cleanAuthor):])
					if rest == "" || commentBadgeOnlyRe.MatchString(rest) ||
						strings.HasPrefix(strings.ToLower(rest), "verified") ||
						strings.HasPrefix(strings.ToLower(rest), "premium") ||
						strings.HasPrefix(strings.ToLower(rest), "•") ||
						strings.HasPrefix(strings.ToLower(rest), "·") ||
						strings.HasPrefix(strings.ToLower(rest), "open to work") ||
						strings.HasPrefix(strings.ToLower(rest), "author") {
						continue
					}
				}
			}
			// Skip repeated author headline line (even long >140-char bios like "Founder at PocketContext | ...").
			if cleanHL != "" {
				lowNoDots := strings.TrimSuffix(strings.TrimSuffix(low, "…"), "...")
				if low == cleanHL ||
					(len(cleanHLPrefix) >= 14 && strings.HasPrefix(low, cleanHLPrefix)) ||
					(len(lowNoDots) >= 14 && strings.HasPrefix(cleanHL, lowNoDots)) {
					continue
				}
			}
			// Skip obvious multi-pipe bio line at line 0 ("Founder at X | Stop wiring Y | Ex-Director @ Z").
			if len(trimmed) <= 280 && strings.Count(trimmed, " | ") >= 2 &&
				!strings.HasSuffix(trimmed, "?") && !strings.HasSuffix(trimmed, "!") && !strings.HasSuffix(trimmed, ".") {
				continue
			}
			// Skip short "@Company" / "Founder @..." bio line ONLY if there are more body lines after it.
			headerPhase = false
		}

		cleanedLine := strings.TrimSpace(trailingMoreRe.ReplaceAllString(trimmed, ""))
		if cleanedLine != "" {
			out = append(out, cleanedLine)
		}
	}
	for len(out) > 0 && out[len(out)-1] == "" {
		out = out[:len(out)-1]
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

// commentsLookDuplicate returns true when two cleaned comment bodies by the same
// author on the same post are duplicates (exact match, prefix from truncated "...more",
// or one had an extra leading headline line).
func commentsLookDuplicate(a, b string) bool {
	na := strings.ToLower(strings.TrimSpace(a))
	nb := strings.ToLower(strings.TrimSpace(b))
	if na == "" || nb == "" {
		return false
	}
	if na == nb {
		return true
	}
	// Collapse whitespace for comparison so "\n\n" vs "\n" still merges cleanly.
	ca := strings.Join(strings.Fields(na), " ")
	cb := strings.Join(strings.Fields(nb), " ")
	if ca == cb {
		return true
	}
	shorter, longer := ca, cb
	if len(shorter) > len(longer) {
		shorter, longer = longer, shorter
	}
	if len(shorter) >= 22 && (strings.HasPrefix(longer, shorter) || strings.HasSuffix(longer, shorter)) {
		return true
	}
	// If the first 48 chars match (or the shorter's body after its first line matches the longer's prefix), they are the same comment.
	if len(shorter) >= 48 && strings.Contains(longer, shorter[:48]) {
		return true
	}
	return false
}

func parseSocialProofReactionLine(line string) (int, bool) {
	clean := strings.TrimSpace(line)
	if clean == "" || len(clean) > 140 {
		return 0, false
	}
	parseNum := func(raw, suf string) int {
		f, err := strconv.ParseFloat(strings.ReplaceAll(raw, ",", ""), 64)
		if err != nil || f < 0 {
			return 0
		}
		switch strings.ToLower(suf) {
		case "k":
			f *= 1000
		case "m":
			f *= 1_000_000
		}
		return int(f + 0.5)
	}
	if m := socialProofTwoRe.FindStringSubmatch(clean); len(m) >= 3 {
		return parseNum(m[1], m[2]) + 2, true
	}
	if m := socialProofOneRe.FindStringSubmatch(clean); len(m) >= 5 {
		raw := m[1]
		suf := m[2]
		if raw == "" {
			raw = m[3]
			suf = m[4]
		}
		return parseNum(raw, suf) + 1, true
	}
	return 0, false
}

// ExtractSocialProofReactions scans post text for leaked LinkedIn reaction summary
// lines like "Georg Hildebrand and 16 others" -> 17.
func ExtractSocialProofReactions(raw string) int {
	best := 0
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		if n, ok := parseSocialProofReactionLine(line); ok && n > best {
			best = n
		}
	}
	return best
}

var mutualHighlightNoiseRe = regexp.MustCompile(`(?i)^(?:you\s+both\b|you\s+and\s+.+\b(?:worked|studied|attended|know|follow)\b|both\s+of\s+you\b|entrambi\s+|tu\s+e\s+.+\b(?:avete|lavorato|studiato)\b|\d+\s+mutual\s+connections?\b|mutual\s+connections?\b|highlights?$)`)

func isMutualHighlightNoise(s string) bool {
	trimmed := strings.TrimSpace(s)
	return trimmed != "" && mutualHighlightNoiseRe.MatchString(trimmed)
}

func isValidCompanyName(name string) bool {
	s := strings.TrimSpace(name)
	if len(s) < 2 || len(s) > 120 {
		return false
	}
	if workModeNoiseRe.MatchString(s) || isMutualHighlightNoise(s) {
		return false
	}
	low := strings.ToLower(s)
	if low == "self" || low == "stealth" || low == "freelancer" || low == "none" || low == "n/a" || low == "career break" {
		return false
	}
	return true
}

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
		Follows:       append([]FollowInput{}, req.Follows...),
		Posts:         append([]PostInput{}, req.Posts...),
		Comments:      append([]CommentInput{}, req.Comments...),
		Conversations: append([]ConversationInput{}, req.Conversations...),
		Messages:      append([]MessageInput{}, req.Messages...),
		Notifications: append([]NotificationInput{}, req.Notifications...),
		CatchupEvents: append([]CatchupEventInput{}, req.CatchupEvents...),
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
		"follows":       0,
		"posts":         0,
		"comments":      0,
		"conversations": 0,
		"messages":       0,
		"notifications":  0,
		"catchup_events": 0,
	}
	received := len(merged.Organizations) + len(merged.Profiles) + len(merged.Connections) +
		len(merged.Follows) + len(merged.Posts) + len(merged.Comments) +
		len(merged.Conversations) + len(merged.Messages) + len(merged.Notifications) + len(merged.CatchupEvents)
	upserted := 0
	skipped := 0
	var runID string

	err := app.RunInTransaction(func(tx core.App) error {
		touchedRollups := map[string]bool{}
		markRollup := func(pid string) {
			if pid != "" {
				touchedRollups[pid] = true
			}
		}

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
				// Any 1st-degree LinkedIn profile is a connection; ensure a connections row exists
				// without overwriting any exact connected_at date captured from Connections list/CSV.
				if strings.EqualFold(strings.TrimSpace(in.ConnectionDegree), "1st") {
					if created, cerr := ensureConnectionForProfile(tx, id, source, observedAt); cerr == nil && created {
						markRollup(id)
						counts["connections"]++
					}
				}
			} else {
				skipped++
			}
		}

		// 3. Connections
		for _, in := range merged.Connections {
			pid, ok, err := upsertConnection(tx, in, source, observedAt)
			if err != nil {
				return err
			}
			if ok {
				markRollup(pid)
				counts["connections"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 3b. Follows (Followers & Following)
		for _, in := range merged.Follows {
			pid, ok, err := upsertFollow(tx, in, source, observedAt)
			if err != nil {
				return err
			}
			if ok {
				markRollup(pid)
				counts["follows"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 4. Posts
		for _, in := range merged.Posts {
			pid, ok, err := upsertPost(tx, in, source, observedAt)
			if err != nil {
				return err
			}
			if ok {
				markRollup(pid)
				counts["posts"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 5. Comments
		for _, in := range merged.Comments {
			pid, ok, err := upsertComment(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok {
				markRollup(pid)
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
			pid, ok, err := upsertMessage(tx, in, source, observedAt)
			if err != nil {
				return err
			}
			if ok {
				markRollup(pid)
				counts["messages"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 8. Notifications
		for _, in := range merged.Notifications {
			pid, ok, err := upsertNotification(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok {
				markRollup(pid)
				counts["notifications"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 8a. Catch Up milestones (job changes, birthdays, work anniversaries, education)
		for _, in := range merged.CatchupEvents {
			pid, ok, err := upsertCatchupEvent(tx, in, observedAt)
			if err != nil {
				return err
			}
			if ok {
				markRollup(pid)
				counts["catchup_events"]++
				upserted++
			} else {
				skipped++
			}
		}

		// 8b. Refresh materialized engagement/message/connection rollups on touched profiles.
		if len(touchedRollups) > 0 {
			pids := make([]string, 0, len(touchedRollups))
			for pid := range touchedRollups {
				pids = append(pids, pid)
			}
			if err := refreshProfileRollups(tx, pids); err != nil {
				return err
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

// findRecordByIDOrNaturalKey looks up an existing record by deterministic ID first
// and then case-insensitively by natural_key so PocketBase's COLLATE NOCASE unique
// index on natural_key never fails with "natural_key: Value must be unique."
// (e.g. when an opaque member ID or slug changes casing or a legacy record used another ID).
func findRecordByIDOrNaturalKey(tx core.App, collection, id, natKey string) *core.Record {
	if id != "" {
		if rec, err := tx.FindRecordById(collection, id); err == nil && rec != nil {
			return rec
		}
	}
	if natKey != "" {
		if rec, err := tx.FindFirstRecordByFilter(collection, "natural_key = {:nk}", dbx.Params{"nk": natKey}); err == nil && rec != nil {
			return rec
		}
		var found struct {
			ID string `db:"id"`
		}
		q := "SELECT id FROM " + collection + " WHERE lower(natural_key) = {:lnk} LIMIT 1"
		if err := tx.DB().NewQuery(q).Bind(dbx.Params{"lnk": strings.ToLower(natKey)}).One(&found); err == nil && found.ID != "" {
			if rec, err := tx.FindRecordById(collection, found.ID); err == nil && rec != nil {
				return rec
			}
		}
	}
	return nil
}

func upsertOrganization(tx core.App, in OrganizationInput, observedAt string) (string, bool, error) {
	urn := CanonicalURN(in.OrgURN)
	slug, orgURL := ExtractOrgSlug(in.OrgURL, in.Slug)
	name := strings.TrimSpace(in.Name)
	if name != "" && !isValidCompanyName(name) {
		name = ""
	}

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
	rec := findRecordByIDOrNaturalKey(tx, "organizations", id, natKey)
	if rec == nil {
		// Fallback lookup by slug if URN arrived later.
		if slug != "" {
			rec, _ = tx.FindFirstRecordByFilter("organizations", "slug = {:s}", dbx.Params{"s": slug})
		}
		// Fallback lookup by exact case-insensitive name so profile experience company
		// names reconcile cleanly with /company/<slug>/ pages!
		if rec == nil && name != "" {
			var found struct {
				ID string `db:"id"`
			}
			if qerr := tx.DB().NewQuery(`SELECT id FROM organizations WHERE lower(TRIM(COALESCE(name, ''))) = {:n} ORDER BY CASE WHEN TRIM(COALESCE(slug, '')) != '' THEN 1 ELSE 0 END DESC, last_seen_at DESC LIMIT 1`).
				Bind(dbx.Params{"n": strings.ToLower(name)}).One(&found); qerr == nil && found.ID != "" {
				rec, _ = tx.FindRecordById("organizations", found.ID)
			}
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
	setIfNonEmpty(rec, "logo_url", strings.TrimSpace(in.LogoURL))
	if safeLogo := SanitizeAvatarDataURI(in.LogoData); safeLogo != "" {
		rec.Set("logo_data", safeLogo)
	}
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return rec.Id, true, nil
}

func upsertProfile(tx core.App, in ProfileInput, observedAt string) (string, bool, error) {
	urn := CanonicalURN(in.MemberURN)
	pubID, profURL := RepairProfileSlugAndURL(in.PublicID, in.ProfileURL, urn)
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
	// 2. Fallback to deterministic ID or case-insensitive natural_key lookup.
	id := RecordID("profiles", natKey)
	if rec == nil {
		rec = findRecordByIDOrNaturalKey(tx, "profiles", id, natKey)
	}
	// 2b. Fallback to unambiguous same-person match by full_name when identity
	// is split between a Voyager member_urn / opaque ACoAA... ID and a vanity slug.
	if rec == nil && len(strings.Fields(fullName)) >= 2 {
		rec = findUnambiguousProfileMatchByName(tx, fullName, strings.TrimSpace(in.Headline), urn, pubID)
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
		rec.Set("detail_rank", 1)
	}

	inDetail := strings.ToLower(strings.TrimSpace(in.DetailLevel))
	if inDetail == "" {
		inDetail = "ref"
	}
	existingRank := DetailRank(rec.GetString("detail_level"))
	incomingRank := DetailRank(inDetail)
	allowReplace := isNew || incomingRank >= existingRank

	// Identity fields: never erase, but repair corrupted lowercased opaque IDs
	// and upgrade opaque ACoAA... IDs whenever a human vanity slug arrives.
	setIfEmpty(rec, "member_urn", urn)
	existingPub := strings.TrimSpace(rec.GetString("public_id"))
	existingURL := strings.TrimSpace(rec.GetString("profile_url"))
	if ShouldUpgradeProfileSlug(existingPub, pubID) {
		rec.Set("public_id", pubID)
		rec.Set("profile_url", profURL)
	} else if IsCorruptedLowerOpaqueID(existingPub) || (existingURL != "" && IsCorruptedLowerOpaqueID(func() string { s, _ := ExtractProfilePublicID(existingURL, ""); return s }())) {
		repPub, repURL := RepairProfileSlugAndURL(existingPub, existingURL, rec.GetString("member_urn"))
		rec.Set("public_id", repPub)
		rec.Set("profile_url", repURL)
	} else {
		setIfEmpty(rec, "public_id", pubID)
		setIfEmpty(rec, "profile_url", profURL)
	}

	// Content fields: never erase with empty string; replace only when incoming detail >= existing.
	cleanHL := strings.TrimSpace(in.Headline)
	if verifyBadgeRe.MatchString(cleanHL) {
		cleanHL = ""
	}
	cleanAbout := strings.TrimSpace(trailingMoreRe.ReplaceAllString(strings.TrimSpace(in.About), ""))
	cleanCompany := strings.TrimSpace(in.CurrentCompany)
	if !isValidCompanyName(cleanCompany) {
		cleanCompany = ""
	}

	mergeText(rec, "full_name", fullName, allowReplace)
	mergeText(rec, "first_name", firstName, allowReplace)
	mergeText(rec, "last_name", lastName, allowReplace)
	mergeText(rec, "headline", cleanHL, allowReplace)
	mergeText(rec, "location", strings.TrimSpace(in.Location), allowReplace)
	mergeText(rec, "current_company", cleanCompany, allowReplace)
	mergeText(rec, "current_title", strings.TrimSpace(in.CurrentTitle), allowReplace)
	// Always prefer a fuller untruncated About over a shorter truncated one,
	// and never store LinkedIn global footer links ("Accessibility / Talent Solutions / Ad Choices").
	if IsLinkedInFooterBoilerplate(cleanAbout) {
		cleanAbout = ""
	}
	existingAbout := strings.TrimSpace(trailingMoreRe.ReplaceAllString(strings.TrimSpace(rec.GetString("about")), ""))
	if IsLinkedInFooterBoilerplate(existingAbout) {
		existingAbout = ""
		rec.Set("about", "")
	}
	if cleanAbout != "" && (existingAbout == "" || len(cleanAbout) > len(existingAbout) || (allowReplace && len(cleanAbout) >= len(existingAbout))) {
		rec.Set("about", cleanAbout)
	} else if existingAbout != rec.GetString("about") && existingAbout != "" {
		rec.Set("about", existingAbout)
	}
	mergeText(rec, "industry", strings.TrimSpace(in.Industry), allowReplace)
	mergeText(rec, "email", strings.TrimSpace(in.Email), allowReplace)
	mergeText(rec, "connection_degree", strings.TrimSpace(in.ConnectionDegree), allowReplace)
	mergeText(rec, "avatar_url", strings.TrimSpace(in.AvatarURL), allowReplace)
	if safeAvatar := SanitizeAvatarDataURI(in.AvatarData); safeAvatar != "" {
		rec.Set("avatar_data", safeAvatar)
	}
	if in.FollowerCount > 0 {
		rec.Set("follower_count", in.FollowerCount)
	}
	if incomingRank > existingRank {
		rec.Set("detail_level", inDetail)
		rec.Set("detail_rank", incomingRank)
	} else if rec.GetInt("detail_rank") == 0 {
		rec.Set("detail_rank", DetailRank(rec.GetString("detail_level")))
	}
	if notes := strings.TrimSpace(in.Notes); notes != "" && rec.GetString("notes") == "" {
		rec.Set("notes", notes)
	}
	if in.ExperiencesSynced {
		rec.Set("experiences_synced_at", MaxTimestamp(rec.GetString("experiences_synced_at"), observedAt))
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
			var found struct {
				ID string `db:"id"`
			}
			if qerr := tx.DB().NewQuery(`SELECT id FROM profile_aliases WHERE alias_kind = {:k} AND lower(alias_value) = {:lv} LIMIT 1`).
				Bind(dbx.Params{"k": a.kind, "lv": strings.ToLower(a.val)}).One(&found); qerr == nil && found.ID != "" {
				aRec, _ = tx.FindRecordById("profile_aliases", found.ID)
			}
		}
		if aRec == nil {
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

	// Reconcile profile experiences with `organizations` and persist into `profile_experiences`.
	if len(in.Experiences) > 0 {
		for idx, exp := range in.Experiences {
			if err := upsertProfileExperience(tx, rec.Id, exp, idx, observedAt); err != nil {
				return "", false, err
			}
		}
		// When a full /details/experience/ scrape completes with dated experiences, remove any
		// stale undated stub rows for the same profile that are now superseded by real roles.
		if in.ExperiencesSynced {
			hasDated := false
			for _, exp := range in.Experiences {
				if strings.TrimSpace(exp.DateRange) != "" {
					hasDated = true
					break
				}
			}
			if hasDated {
				_, _ = tx.DB().NewQuery(`
					DELETE FROM profile_experiences
					WHERE profile_id = {:pid}
					  AND TRIM(COALESCE(date_range, '')) = ''
					  AND TRIM(COALESCE(description, '')) = ''
				`).Bind(dbx.Params{"pid": rec.Id}).Execute()
			}
		}
	} else if cleanCompany != "" {
		// Ensure current_company is reconciled into `organizations` + `profile_experiences`
		// when no detailed experiences array has been captured yet.
		var expCnt int
		_ = tx.DB().NewQuery(`SELECT COUNT(*) FROM profile_experiences WHERE profile_id = {:pid}`).Bind(dbx.Params{"pid": rec.Id}).Row(&expCnt)
		if expCnt == 0 {
			_ = upsertProfileExperience(tx, rec.Id, ExperienceInput{
				Title:       strings.TrimSpace(rec.GetString("current_title")),
				CompanyName: cleanCompany,
				IsCurrent:   true,
			}, 0, observedAt)
		}
	}

	return rec.Id, true, nil
}

func upsertProfileExperience(tx core.App, profileID string, in ExperienceInput, sortOrder int, observedAt string) error {
	if profileID == "" {
		return nil
	}
	title := strings.TrimSpace(in.Title)
	if isMutualHighlightNoise(title) {
		return nil
	}
	companyName := strings.TrimSpace(in.CompanyName)
	if !isValidCompanyName(companyName) {
		companyName = ""
	}
	companySlug, companyURL := ExtractOrgSlug(in.CompanyURL, in.CompanySlug)
	if title == "" && companyName == "" && companySlug == "" {
		return nil
	}

	// Reconcile company with `organizations` collection.
	orgID := ""
	if companyName != "" || companySlug != "" {
		oid, ok, err := upsertOrganization(tx, OrganizationInput{
			Slug:    companySlug,
			Name:    companyName,
			OrgURL:  companyURL,
			LogoURL: strings.TrimSpace(in.CompanyLogoURL),
		}, observedAt)
		if err != nil {
			return err
		}
		if ok {
			orgID = oid
		}
	}

	col, err := tx.FindCollectionByNameOrId("profile_experiences")
	if err != nil {
		return nil // gracefully skip if called before migration in unit tests
	}
	dateRange := strings.TrimSpace(in.DateRange)
	keyCompany := strings.ToLower(companySlug)
	if keyCompany == "" {
		keyCompany = strings.ToLower(companyName)
	}
	natKey := "exp:" + profileID + ":" + ShortHash(strings.ToLower(title), keyCompany, strings.ToLower(dateRange))
	id := RecordID("profile_experiences", natKey)

	rec := findRecordByIDOrNaturalKey(tx, "profile_experiences", id, natKey)
	// If we previously created a synthetic current_company stub (no date_range) for the same
	// (profile_id, organization_id), upgrade it in place when real detailed experience arrives!
	if rec == nil && orgID != "" && dateRange != "" {
		if stub, serr := tx.FindFirstRecordByFilter("profile_experiences", "profile_id = {:pid} && organization_id = {:oid} && date_range = ''", dbx.Params{"pid": profileID, "oid": orgID}); serr == nil && stub != nil {
			rec = stub
		}
	}
	// If we previously stored this exact (profile_id, title, date_range) without a company
	// (e.g. from an ungrouped nested multi-role scrape), upgrade that row in place now that
	// we have the reconciled company!
	if rec == nil && title != "" && dateRange != "" && (companyName != "" || orgID != "") {
		if orphan, oerr := tx.FindFirstRecordByFilter("profile_experiences", "profile_id = {:pid} && title = {:t} && date_range = {:dr} && company_name = ''", dbx.Params{"pid": profileID, "t": title, "dr": dateRange}); oerr == nil && orphan != nil {
			rec = orphan
		}
	}
	if rec == nil {
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("profile_id", profileID)
		rec.Set("first_seen_at", observedAt)
	}
	setIfNonEmpty(rec, "organization_id", orgID)
	setIfNonEmpty(rec, "title", title)
	setIfNonEmpty(rec, "company_name", companyName)
	setIfNonEmpty(rec, "company_slug", companySlug)
	setIfNonEmpty(rec, "company_url", companyURL)
	setIfNonEmpty(rec, "employment_type", strings.TrimSpace(in.EmploymentType))
	setIfNonEmpty(rec, "date_range", dateRange)
	setIfNonEmpty(rec, "duration", strings.TrimSpace(in.Duration))
	setIfNonEmpty(rec, "location", strings.TrimSpace(in.Location))
	cleanDesc := strings.TrimSpace(trailingMoreRe.ReplaceAllString(strings.TrimSpace(in.Description), ""))
	if cleanDesc != "" && len(cleanDesc) > len(strings.TrimSpace(rec.GetString("description"))) {
		rec.Set("description", cleanDesc)
	}
	if len(in.Skills) > 0 {
		if b, merr := json.Marshal(in.Skills); merr == nil {
			rec.Set("skills_json", string(b))
		}
	}
	rec.Set("is_current", in.IsCurrent)
	rec.Set("sort_order", sortOrder)
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))
	return tx.Save(rec)
}

func headlinesCompatibleForMerge(a, b string) (same bool, conflict bool) {
	na := strings.ToLower(strings.TrimSpace(a))
	nb := strings.ToLower(strings.TrimSpace(b))
	if na == "" || nb == "" {
		return false, false
	}
	pa := strings.TrimSuffix(strings.TrimSuffix(na, "…"), "...")
	pb := strings.TrimSuffix(strings.TrimSuffix(nb, "…"), "...")
	if na == nb ||
		(len(pa) >= 24 && strings.HasPrefix(nb, pa)) ||
		(len(pb) >= 24 && strings.HasPrefix(na, pb)) {
		return true, false
	}
	return false, true
}

func isVanityProfileSlug(slug string) bool {
	s := strings.TrimSpace(slug)
	return s != "" && !IsOpaqueMemberID(s) && !IsCorruptedLowerOpaqueID(s)
}

// findUnambiguousProfileMatchByName resolves an existing profile when one record
// has an opaque URN/no vanity slug and the other arrives with a vanity slug (or
// both carry the exact same headline), while strictly refusing to merge two
// distinct people who share a name with different vanity slugs or headlines.
func findUnambiguousProfileMatchByName(tx core.App, fullName, inHeadline, inURN, inPubID string) *core.Record {
	cands, err := tx.FindRecordsByFilter(
		"profiles",
		"full_name ~ {:n}",
		"-detail_rank,-last_seen_at",
		10,
		0,
		dbx.Params{"n": fullName},
	)
	if err != nil || len(cands) == 0 {
		return nil
	}
	var matched []*core.Record
	for _, c := range cands {
		if !strings.EqualFold(strings.TrimSpace(c.GetString("full_name")), fullName) {
			continue
		}
		exURN := CanonicalURN(c.GetString("member_urn"))
		exPub := strings.TrimSpace(c.GetString("public_id"))
		// Never merge two records with two different non-empty member URNs.
		if exURN != "" && inURN != "" && exURN != inURN {
			continue
		}
		// Never merge two records with two different vanity slugs unless their headlines match verbatim.
		sameHL, conflictHL := headlinesCompatibleForMerge(c.GetString("headline"), inHeadline)
		if isVanityProfileSlug(exPub) && isVanityProfileSlug(inPubID) && !strings.EqualFold(exPub, inPubID) {
			if !sameHL {
				continue
			}
		}
		if sameHL {
			matched = append(matched, c)
			continue
		}
		if conflictHL {
			continue
		}
		// One side lacks a vanity slug (opaque URN / messaging stub) and the other brings one (or URN).
		exHasVanity := isVanityProfileSlug(exPub)
		inHasVanity := isVanityProfileSlug(inPubID)
		if (exHasVanity != inHasVanity) || (exURN == "" && inURN != "") || (exURN != "" && inURN == "") {
			matched = append(matched, c)
		}
	}
	if len(matched) == 1 {
		return matched[0]
	}
	return nil
}

// ensureConnectionForProfile idempotently creates a `connections` row for a
// known 1st-degree profile (e.g. visited directly on /in/<slug>/) without
// overwriting an existing row's connected_at date or source.
func ensureConnectionForProfile(tx core.App, profID, defaultSource, observedAt string) (bool, error) {
	if profID == "" {
		return false, nil
	}
	natKey := "conn:" + profID
	id := RecordID("connections", natKey)
	if existing := findRecordByIDOrNaturalKey(tx, "connections", id, natKey); existing != nil {
		return false, nil
	}
	if existing, err := tx.FindFirstRecordByFilter("connections", "profile_id = {:pid}", dbx.Params{"pid": profID}); err == nil && existing != nil {
		return false, nil
	}
	col, err := tx.FindCollectionByNameOrId("connections")
	if err != nil {
		return false, err
	}
	rec := core.NewRecord(col)
	rec.Id = id
	rec.Set("natural_key", natKey)
	rec.Set("profile_id", profID)
	rec.Set("status", "connected")
	src := strings.TrimSpace(defaultSource)
	if src == "" {
		src = "extension"
	}
	rec.Set("source", src)
	rec.Set("first_seen_at", observedAt)
	rec.Set("last_seen_at", observedAt)
	if err := tx.Save(rec); err != nil {
		return false, err
	}
	return true, nil
}

func upsertConnection(tx core.App, in ConnectionInput, defaultSource, observedAt string) (string, bool, error) {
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
		return "", false, err
	}

	natKey := "conn:" + profID
	id := RecordID("connections", natKey)
	rec := findRecordByIDOrNaturalKey(tx, "connections", id, natKey)
	if rec == nil {
		col, err := tx.FindCollectionByNameOrId("connections")
		if err != nil {
			return "", false, err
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

	return profID, true, tx.Save(rec)
}

func upsertFollow(tx core.App, in FollowInput, defaultSource, observedAt string) (string, bool, error) {
	dir := strings.ToLower(strings.TrimSpace(in.Direction))
	if dir != "follower" && dir != "following" {
		return "", false, nil
	}
	profID, ok, err := upsertProfile(tx, ProfileInput{
		MemberURN:      in.ProfileURN,
		PublicID:       in.ProfilePublicID,
		ProfileURL:     in.ProfileURL,
		FullName:       in.ProfileName,
		Headline:       in.Headline,
		CurrentCompany: in.CurrentCompany,
		CurrentTitle:   in.CurrentTitle,
		AvatarURL:      in.AvatarURL,
		AvatarData:     in.AvatarData,
		DetailLevel:    "card",
	}, observedAt)
	if err != nil || !ok || profID == "" {
		return "", false, err
	}

	natKey := dir + ":" + profID
	id := RecordID("follows", natKey)
	rec := findRecordByIDOrNaturalKey(tx, "follows", id, natKey)
	if rec == nil {
		col, err := tx.FindCollectionByNameOrId("follows")
		if err != nil {
			return "", false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("profile_id", profID)
		rec.Set("direction", dir)
		rec.Set("first_seen_at", observedAt)
	}
	if in.IsMutual {
		rec.Set("is_mutual", true)
	} else {
		// Check if opposite direction already exists in follows table.
		oppDir := "following"
		if dir == "following" {
			oppDir = "follower"
		}
		if opp, err := tx.FindRecordById("follows", RecordID("follows", oppDir+":"+profID)); err == nil && opp != nil {
			rec.Set("is_mutual", true)
			if !opp.GetBool("is_mutual") {
				opp.Set("is_mutual", true)
				_ = tx.Save(opp)
			}
		}
	}
	src := strings.TrimSpace(in.Source)
	if src == "" {
		src = defaultSource
	}
	setIfEmpty(rec, "source", src)
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return profID, true, nil
}

// findExistingPost resolves an already-stored post by natural_key, canonical URL,
// or shared LinkedIn snowflake ID (so urn:li:share:<id> from a /posts/ URL merges
// cleanly with urn:li:activity:<id> or urn:li:ugcPost:<id> from Voyager/DOM).
func findExistingPost(tx core.App, postURN, postURL string) *core.Record {
	if postURN != "" {
		if rec, err := tx.FindRecordById("posts", RecordID("posts", postURN)); err == nil && rec != nil {
			return rec
		}
	}
	normURL := sanitizeLinkedInEnrichmentURL(postURL)
	if normURL != "" {
		if rec, err := tx.FindRecordById("posts", RecordID("posts", "url:"+strings.ToLower(normURL))); err == nil && rec != nil {
			return rec
		}
		if rec, err := tx.FindFirstRecordByFilter("posts", "url = {:u}", dbx.Params{"u": normURL}); err == nil && rec != nil {
			return rec
		}
	}
	sf := ExtractPostSnowflakeID(postURN)
	if sf == "" {
		sf = ExtractPostSnowflakeID(postURL)
	}
	if sf != "" {
		for _, prefix := range []string{"urn:li:activity:", "urn:li:share:", "urn:li:ugcPost:"} {
			cand := prefix + sf
			if rec, err := tx.FindRecordById("posts", RecordID("posts", cand)); err == nil && rec != nil {
				return rec
			}
		}
		if rec, err := tx.FindFirstRecordByFilter("posts", "post_urn ~ {:sf} || url ~ {:sf}", dbx.Params{"sf": sf}); err == nil && rec != nil {
			return rec
		}
	}
	return nil
}

// CleanPostText strips LinkedIn UI chrome lines ("Feed post", "Boost", "• You",
// "Posted Dec 26") that older captures could inadvertently prepend to post text.
func CleanPostText(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	start := 0
	for start < len(lines) {
		trimmed := strings.TrimSpace(lines[start])
		low := strings.ToLower(trimmed)
		if trimmed == "" ||
			low == "feed post" ||
			low == "boost" ||
			low == "boost post" ||
			strings.HasPrefix(low, "promote this post") ||
			strings.HasPrefix(low, "promuovi questo post") ||
			low == "• you" ||
			low == "· you" ||
			low == "you" ||
			low == "view analytics" ||
			low == "visualizza analisi" ||
			(strings.HasPrefix(low, "posted ") && len(trimmed) <= 28) {
			start++
			continue
		}
		break
	}
	// Strip any leaked comments block or social-proof reaction lines accidentally appended to the post body.
	end := len(lines)
	for i := start; i < len(lines); i++ {
		low := strings.ToLower(strings.TrimSpace(lines[i]))
		if low == "most recent" ||
			low == "most relevant" ||
			low == "più recenti" ||
			low == "più rilevanti" ||
			low == "add a comment…" ||
			low == "add a comment..." ||
			low == "aggiungi un commento…" ||
			low == "aggiungi un commento..." {
			end = i
			break
		}
	}
	kept := make([]string, 0, end-start)
	for _, l := range lines[start:end] {
		trimmed := strings.TrimSpace(l)
		if _, isSocial := parseSocialProofReactionLine(trimmed); isSocial {
			continue
		}
		if verifyBadgeRe.MatchString(trimmed) {
			continue
		}
		kept = append(kept, l)
	}
	cleaned := strings.TrimSpace(strings.Join(kept, "\n"))
	if strings.HasPrefix(strings.ToLower(cleaned), "feed post ") {
		cleaned = strings.TrimSpace(cleaned[len("feed post "):])
	}
	return cleaned
}

// SplitAuthorHeadlineFromPostText separates a leaked LinkedIn author headline/bio
// from line 0 of a post's body text, returning (cleanBody, extractedHeadline).
func SplitAuthorHeadlineFromPostText(rawText, knownHeadline string) (string, string) {
	cleaned := CleanPostText(rawText)
	if cleaned == "" {
		return "", strings.TrimSpace(knownHeadline)
	}
	lines := strings.Split(cleaned, "\n")
	if len(lines) < 2 {
		return cleaned, strings.TrimSpace(knownHeadline)
	}
	first := strings.TrimSpace(lines[0])
	firstLow := strings.ToLower(first)
	known := strings.TrimSpace(knownHeadline)
	knownLow := strings.ToLower(known)

	matchesKnown := false
	if knownLow != "" {
		cleanKnownPrefix := strings.TrimSuffix(strings.TrimSuffix(knownLow, "…"), "...")
		cleanFirstPrefix := strings.TrimSuffix(strings.TrimSuffix(firstLow, "…"), "...")
		if firstLow == knownLow ||
			(len(cleanKnownPrefix) >= 20 && strings.HasPrefix(firstLow, cleanKnownPrefix)) ||
			(len(cleanFirstPrefix) >= 20 && strings.HasPrefix(knownLow, cleanFirstPrefix)) {
			matchesKnown = true
		}
	}
	looksLikeBioLine := len(first) <= 280 &&
		strings.Count(first, " | ") >= 2 &&
		!strings.HasSuffix(first, ".") &&
		!strings.HasSuffix(first, "?") &&
		!strings.HasSuffix(first, "!")

	if matchesKnown || looksLikeBioLine {
		rest := strings.TrimSpace(strings.Join(lines[1:], "\n"))
		if rest != "" {
			bestHeadline := known
			if len(first) > len(bestHeadline) {
				bestHeadline = first
			}
			return rest, bestHeadline
		}
	}
	return cleaned, known
}

func hasPollutedPostText(raw string) bool {
	s := strings.TrimSpace(raw)
	low := strings.ToLower(s)
	return strings.HasPrefix(low, "feed post\n") ||
		strings.HasPrefix(low, "feed post ") ||
		strings.HasPrefix(low, "boost\n") ||
		strings.HasPrefix(low, "promote this post") ||
		strings.HasPrefix(low, "• you\n") ||
		strings.HasPrefix(low, "· you\n") ||
		strings.Contains(low, "\nmost recent\n") ||
		strings.Contains(low, "\nmost relevant\n") ||
		(strings.Contains(low, "profile viewers") && strings.Contains(low, "your premium features")) ||
		(strings.Contains(low, "profile viewers") && strings.Contains(low, "post impressions"))
}

// extractPostAuthorSlugFromURL extracts `<slug>` from `/posts/<slug>_<title>-share-<id>/`.
func extractPostAuthorSlugFromURL(postURL string) string {
	low := strings.ToLower(strings.TrimSpace(postURL))
	idx := strings.Index(low, "/posts/")
	if idx < 0 {
		return ""
	}
	rest := low[idx+len("/posts/"):]
	if slash := strings.Index(rest, "/"); slash >= 0 {
		rest = rest[:slash]
	}
	if under := strings.Index(rest, "_"); under > 0 {
		slug := strings.TrimSpace(rest[:under])
		if slug != "" && !strings.Contains(slug, " ") && !strings.Contains(slug, "?") {
			return slug
		}
	}
	return ""
}

// resolveTruePostAuthorProfile returns the authoritative author profile record
// for a post, automatically guarding against mismatched `author_profile_id`
// links (e.g. when a commenter's profile was accidentally linked to a post).
func resolveTruePostAuthorProfile(app core.App, r *core.Record) *core.Record {
	if r == nil {
		return nil
	}
	postAuthorName := strings.TrimSpace(r.GetString("author_name"))
	urlSlug := extractPostAuthorSlugFromURL(r.GetString("url"))

	var current *core.Record
	if pid := strings.TrimSpace(r.GetString("author_profile_id")); pid != "" {
		if pRec, err := app.FindRecordById("profiles", pid); err == nil && pRec != nil {
			current = pRec
		}
	}

	isMismatch := false
	if current != nil {
		pName := strings.TrimSpace(current.GetString("full_name"))
		pSlug := strings.ToLower(strings.TrimSpace(current.GetString("public_id")))
		if postAuthorName != "" && pName != "" && !strings.EqualFold(pName, postAuthorName) {
			isMismatch = true
		}
		if urlSlug != "" && pSlug != "" && pSlug != urlSlug && !strings.HasPrefix(pSlug, "acoaa") && !strings.HasPrefix(pSlug, "acwaa") {
			isMismatch = true
		}
	}

	if current != nil && !isMismatch {
		return current
	}

	// 1. Try matching by URL author slug (`/posts/<slug>_...`).
	if urlSlug != "" {
		if recs, err := app.FindRecordsByFilter("profiles", "public_id = {:s}", "-detail_rank,-last_seen_at", 5, 0, dbx.Params{"s": urlSlug}); err == nil && len(recs) > 0 {
			for _, rec := range recs {
				if strings.TrimSpace(rec.GetString("avatar_data")) != "" {
					return rec
				}
			}
			return recs[0]
		}
	}

	// 2. Try matching by exact author_name (preferring profiles with avatar_data & highest detail_rank).
	if postAuthorName != "" {
		var match struct {
			ID string `db:"id"`
		}
		if err := app.DB().NewQuery(`
			SELECT id FROM profiles
			WHERE lower(TRIM(COALESCE(full_name, ''))) = {:n}
			ORDER BY CASE WHEN TRIM(COALESCE(avatar_data, '')) != '' THEN 1 ELSE 0 END DESC,
			         COALESCE(detail_rank, 1) DESC,
			         last_seen_at DESC
			LIMIT 1
		`).Bind(dbx.Params{"n": strings.ToLower(postAuthorName)}).One(&match); err == nil && match.ID != "" {
			if pRec, err := app.FindRecordById("profiles", match.ID); err == nil && pRec != nil {
				return pRec
			}
		}
	}

	// Never return a provably mismatched person's avatar/headline!
	if isMismatch {
		return nil
	}
	return current
}

func enrichPostMapWithAuthor(app core.App, r *core.Record) map[string]any {
	m := recordToMap(r)
	var authorHeadline string
	if pRec := resolveTruePostAuthorProfile(app, r); pRec != nil {
		m["author_profile_id"] = pRec.Id
		if ad := strings.TrimSpace(pRec.GetString("avatar_data")); ad != "" {
			m["author_avatar_data"] = ad
		}
		if hl := strings.TrimSpace(pRec.GetString("headline")); hl != "" {
			authorHeadline = hl
			m["author_headline"] = hl
		}
		if pu := strings.TrimSpace(pRec.GetString("profile_url")); pu != "" {
			m["author_profile_url"] = pu
		}
		if pub := strings.TrimSpace(pRec.GetString("public_id")); pub != "" {
			m["author_public_id"] = pub
		}
		if strings.TrimSpace(r.GetString("author_name")) == "" {
			if fn := strings.TrimSpace(pRec.GetString("full_name")); fn != "" {
				m["author_name"] = fn
			}
		}
	}
	cleanBody, extractedHeadline := SplitAuthorHeadlineFromPostText(r.GetString("text"), authorHeadline)
	m["text"] = cleanBody
	if strings.TrimSpace(authorHeadline) == "" && extractedHeadline != "" {
		m["author_headline"] = extractedHeadline
	}
	return m
}

func upsertPost(tx core.App, in PostInput, defaultSource, observedAt string) (string, bool, error) {
	postURN := CanonicalURN(in.PostURN)
	text, extractedHeadline := SplitAuthorHeadlineFromPostText(in.Text, in.AuthorHeadline)
	if in.AuthorHeadline == "" && extractedHeadline != "" {
		in.AuthorHeadline = extractedHeadline
	}
	postURL := strings.TrimSpace(in.URL)
	if normURL := sanitizeLinkedInEnrichmentURL(postURL); normURL != "" {
		postURL = normURL
	}
	if postURN == "" && postURL != "" {
		if derivedURN, _, _ := ExtractPostRefFromURL(postURL); derivedURN != "" {
			postURN = derivedURN
		}
	}

	natKey := postURN
	if natKey == "" && postURL != "" {
		natKey = "url:" + strings.ToLower(postURL)
	}
	if natKey == "" && text != "" {
		natKey = "hash:" + ShortHash(in.AuthorName, text)
	}
	if natKey == "" {
		return "", false, nil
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
			return "", false, err
		}
		authorProfID = pid
	}
	if in.AuthorOrgURN != "" {
		oid, _, err := upsertOrganization(tx, OrganizationInput{
			OrgURN: in.AuthorOrgURN,
			Name:   in.AuthorName,
		}, observedAt)
		if err != nil {
			return "", false, err
		}
		authorOrgID = oid
	}

	rec := findExistingPost(tx, postURN, postURL)
	if rec == nil {
		id := RecordID("posts", natKey)
		found := findRecordByIDOrNaturalKey(tx, "posts", id, natKey)
		if found != nil {
			rec = found
		} else {
			col, err := tx.FindCollectionByNameOrId("posts")
			if err != nil {
				return "", false, err
			}
			rec = core.NewRecord(col)
			rec.Id = id
			rec.Set("natural_key", natKey)
			rec.Set("first_seen_at", observedAt)
		}
	}

	existingText := rec.GetString("text")
	wasSidebarPolluted := hasPollutedPostText(existingText) &&
		(strings.Contains(strings.ToLower(existingText), "profile viewers") ||
			strings.EqualFold(strings.TrimSpace(rec.GetString("author_name")), "premium"))

	existingAuthorMismatch := false
	if existingPID := strings.TrimSpace(rec.GetString("author_profile_id")); existingPID != "" && authorProfID != "" && existingPID != authorProfID {
		if oldProf, err := tx.FindRecordById("profiles", existingPID); err == nil && oldProf != nil {
			oldName := strings.TrimSpace(oldProf.GetString("full_name"))
			inName := strings.TrimSpace(in.AuthorName)
			if oldName != "" && inName != "" && !strings.EqualFold(oldName, inName) {
				existingAuthorMismatch = true
			}
		}
	}

	setIfEmpty(rec, "post_urn", postURN)
	if wasSidebarPolluted {
		// Heal corrupted records where the left profile sidebar polluted a third-party post.
		rec.Set("author_profile_id", authorProfID)
		rec.Set("author_org_id", authorOrgID)
		rec.Set("author_name", strings.TrimSpace(in.AuthorName))
		rec.Set("is_mine", in.IsMine || in.ImpressionsCount > 0)
		rec.Set("impressions_count", in.ImpressionsCount)
	} else {
		if existingAuthorMismatch {
			rec.Set("author_profile_id", authorProfID)
		} else {
			setIfEmpty(rec, "author_profile_id", authorProfID)
		}
		setIfEmpty(rec, "author_org_id", authorOrgID)
		setIfNonEmpty(rec, "author_name", strings.TrimSpace(in.AuthorName))
	}
	setIfEmpty(rec, "repost_of_urn", CanonicalURN(in.RepostOfURN))
	// Prefer longer text OR text that preserves paragraph spacing (`\n\n`), and always replace
	// previously polluted text ("Feed post...", "Boost\n• You...", leaked comments, social-proof lines, sidebar dump).
	inSocialReactions := ExtractSocialProofReactions(in.Text)
	if inSocialReactions > in.ReactionsCount {
		in.ReactionsCount = inSocialReactions
	}
	existingSocialReactions := ExtractSocialProofReactions(existingText)
	if existingSocialReactions > rec.GetInt("reactions_count") {
		rec.Set("reactions_count", existingSocialReactions)
	}
	cleanedExisting, _ := SplitAuthorHeadlineFromPostText(existingText, in.AuthorHeadline)
	incomingHasParagraphs := strings.Contains(text, "\n\n")
	existingHasParagraphs := strings.Contains(cleanedExisting, "\n\n")
	if text != "" && (len(text) > len(cleanedExisting) ||
		(incomingHasParagraphs && !existingHasParagraphs && len(text)+40 >= len(cleanedExisting)) ||
		hasPollutedPostText(existingText) ||
		cleanedExisting != existingText) {
		rec.Set("text", text)
	} else if cleanedExisting != existingText {
		rec.Set("text", cleanedExisting)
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
	if in.ImpressionsCount > rec.GetInt("impressions_count") {
		rec.Set("impressions_count", in.ImpressionsCount)
	}
	if in.IsSponsored {
		rec.Set("is_sponsored", true)
	}
	if in.IsMine || in.ImpressionsCount > 0 {
		rec.Set("is_mine", true)
	}
	if au := strings.TrimSpace(in.AnalyticsUpdatedAt); au != "" {
		rec.Set("analytics_updated_at", MaxTimestamp(rec.GetString("analytics_updated_at"), au))
	} else if in.ImpressionsCount > 0 || in.IsMine {
		rec.Set("analytics_updated_at", MaxTimestamp(rec.GetString("analytics_updated_at"), observedAt))
	}
	src := strings.TrimSpace(in.Source)
	if src == "" {
		src = defaultSource
	}
	setIfEmpty(rec, "source", src)
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return rec.GetString("author_profile_id"), true, nil
}

func upsertComment(tx core.App, in CommentInput, observedAt string) (string, bool, error) {
	urn := CanonicalURN(in.CommentURN)
	cleanAuthorName := CleanDisplayName(in.AuthorName)
	var authorProfID string
	var authorHeadline = strings.TrimSpace(in.AuthorHeadline)
	if in.AuthorProfileURN != "" || in.AuthorPublicID != "" || in.AuthorProfileURL != "" || cleanAuthorName != "" {
		dl := "ref"
		if authorHeadline != "" {
			dl = "card"
		}
		pid, _, err := upsertProfile(tx, ProfileInput{
			MemberURN:   in.AuthorProfileURN,
			PublicID:    in.AuthorPublicID,
			ProfileURL:  in.AuthorProfileURL,
			FullName:    cleanAuthorName,
			Headline:    authorHeadline,
			DetailLevel: dl,
		}, observedAt)
		if err != nil {
			return "", false, err
		}
		authorProfID = pid
		if authorProfID != "" && authorHeadline == "" {
			if pRec, perr := tx.FindRecordById("profiles", authorProfID); perr == nil && pRec != nil {
				authorHeadline = strings.TrimSpace(pRec.GetString("headline"))
				if cleanAuthorName == "" {
					cleanAuthorName = CleanDisplayName(pRec.GetString("full_name"))
				}
			}
		}
	}

	text := CleanCommentText(in.Text, cleanAuthorName, authorHeadline)
	if urn == "" && text == "" {
		return "", false, nil
	}

	postURN := CanonicalURN(in.PostURN)
	postURL := sanitizeLinkedInEnrichmentURL(in.PostURL)
	if postURN == "" && postURL != "" {
		if derivedURN, _, _ := ExtractPostRefFromURL(postURL); derivedURN != "" {
			postURN = derivedURN
		}
	}
	var postRec *core.Record
	postID := ""
	if existing := findExistingPost(tx, postURN, postURL); existing != nil {
		postRec = existing
		postID = existing.Id
	} else if postURN != "" {
		postID = RecordID("posts", postURN)
	} else if postURL != "" {
		postID = RecordID("posts", "url:"+strings.ToLower(postURL))
	}

	parentID := resolveParentCommentID(tx, postID, postRec, in, text, authorProfID)

	natKey := urn
	if natKey == "" {
		natKey = "hash:" + ShortHash(postID, authorProfID, strings.ToLower(strings.Join(strings.Fields(text), " ")))
	}
	id := RecordID("comments", natKey)
	rec, err := tx.FindRecordById("comments", id)
	// Deduplicate against any existing comment on the same (post_id, author_profile_id)
	// where one version had a leaked headline, truncated "...more", or different line breaks.
	if (err != nil || rec == nil) && postID != "" && authorProfID != "" && text != "" {
		existingComments, _ := tx.FindRecordsByFilter(
			"comments",
			"post_id = {:pid} && author_profile_id = {:aid}",
			"-last_seen_at",
			40,
			0,
			dbx.Params{"pid": postID, "aid": authorProfID},
		)
		for _, cand := range existingComments {
			if urn != "" && cand.GetString("comment_urn") != "" && cand.GetString("comment_urn") != urn {
				continue
			}
			candClean := CleanCommentText(cand.GetString("text"), cleanAuthorName, authorHeadline)
			if commentsLookDuplicate(text, candClean) {
				rec = cand
				err = nil
				break
			}
		}
	}
	if rec == nil {
		rec = findRecordByIDOrNaturalKey(tx, "comments", id, natKey)
	}
	if rec == nil {
		col, err := tx.FindCollectionByNameOrId("comments")
		if err != nil {
			return "", false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("first_seen_at", observedAt)
	}
	setIfEmpty(rec, "comment_urn", urn)
	setIfEmpty(rec, "post_id", postID)
	setIfEmpty(rec, "author_profile_id", authorProfID)
	setIfNonEmpty(rec, "author_name", cleanAuthorName)
	if parentID != "" && parentID != rec.Id {
		setIfEmpty(rec, "parent_comment_id", parentID)
	}
	existingClean := CleanCommentText(rec.GetString("text"), cleanAuthorName, authorHeadline)
	if text != "" && (existingClean == "" ||
		len(text) > len(existingClean) ||
		existingClean != rec.GetString("text") ||
		(strings.Contains(text, "\n\n") && !strings.Contains(existingClean, "\n\n"))) {
		rec.Set("text", text)
	} else if existingClean != rec.GetString("text") && existingClean != "" {
		rec.Set("text", existingClean)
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

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return rec.GetString("author_profile_id"), true, nil
}

// resolveParentCommentID resolves a reply's root parent comment ID on the same post
// using (1) explicit parent_comment_urn, (2) explicit parent_author + parent_text_prefix
// from DOM thread nesting/indentation, or (3) leading @Mention name match.
func resolveParentCommentID(tx core.App, postID string, postRec *core.Record, in CommentInput, cleanedText, authorProfID string) string {
	climbToRoot := func(cid string) string {
		cur := cid
		for step := 0; step < 5 && cur != ""; step++ {
			cRec, err := tx.FindRecordById("comments", cur)
			if err != nil || cRec == nil {
				return cur
			}
			p := strings.TrimSpace(cRec.GetString("parent_comment_id"))
			if p == "" || p == cur {
				return cur
			}
			cur = p
		}
		return cur
	}

	// 1. Explicit parent_comment_urn
	if pcu := CanonicalURN(in.ParentCommentURN); pcu != "" {
		return climbToRoot(RecordID("comments", pcu))
	}
	if postID == "" {
		return ""
	}

	existing, err := tx.FindRecordsByFilter("comments", "post_id = {:pid}", "-published_at,-created", 300, 0, dbx.Params{"pid": postID})
	if err != nil || len(existing) == 0 {
		return ""
	}

	// 2. Explicit parent author + text prefix captured from DOM nesting/indentation
	pSlug := strings.ToLower(strings.TrimSpace(in.ParentAuthorPublicID))
	pName := strings.ToLower(CleanDisplayName(in.ParentAuthorName))
	pPrefix := strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(in.ParentTextPrefix)), " "))
	if pSlug != "" || pName != "" || pPrefix != "" {
		var parentProfID string
		if pSlug != "" {
			if pr, perr := tx.FindFirstRecordByFilter("profiles", "public_id = {:s}", dbx.Params{"s": pSlug}); perr == nil && pr != nil {
				parentProfID = pr.Id
			}
		}
		var fallbackMatch string
		for _, cand := range existing {
			candAuthorID := strings.TrimSpace(cand.GetString("author_profile_id"))
			candAuthorName := strings.ToLower(CleanDisplayName(cand.GetString("author_name")))
			authorMatches := (parentProfID != "" && candAuthorID == parentProfID) ||
				(pName != "" && candAuthorName == pName)
			if !authorMatches {
				continue
			}
			candText := strings.ToLower(strings.Join(strings.Fields(cand.GetString("text")), " "))
			if pPrefix != "" && len(pPrefix) >= 12 {
				cmpLen := len(pPrefix)
				if cmpLen > 48 {
					cmpLen = 48
				}
				if strings.Contains(candText, pPrefix[:cmpLen]) || (len(candText) >= 16 && strings.HasPrefix(pPrefix, candText[:min(48, len(candText))])) {
					return climbToRoot(cand.Id)
				}
			}
			if fallbackMatch == "" && strings.TrimSpace(cand.GetString("parent_comment_id")) == "" {
				fallbackMatch = cand.Id
			}
		}
		if fallbackMatch != "" {
			return climbToRoot(fallbackMatch)
		}
	}

	// 3. Leading @Mention match ("Eugene Dmytriiev totally fair point..." or "Alberto Miorin You're right...")
	return inferParentByLeadingMention(existing, postRec, cleanedText, authorProfID)
}

func inferParentByLeadingMention(existing []*core.Record, postRec *core.Record, cleanedText, authorProfID string) string {
	tLow := strings.ToLower(strings.TrimSpace(cleanedText))
	if tLow == "" || len(existing) == 0 {
		return ""
	}
	postAuthorID := ""
	postAuthorName := ""
	if postRec != nil {
		postAuthorID = strings.TrimSpace(postRec.GetString("author_profile_id"))
		postAuthorName = strings.ToLower(CleanDisplayName(postRec.GetString("author_name")))
	}

	// Collect root comments (and remember author -> root comment ID).
	roots := make([]*core.Record, 0, len(existing))
	rootByAuthorID := map[string]*core.Record{}
	for _, c := range existing {
		if strings.TrimSpace(c.GetString("parent_comment_id")) == "" {
			roots = append(roots, c)
			if aid := strings.TrimSpace(c.GetString("author_profile_id")); aid != "" {
				if _, ok := rootByAuthorID[aid]; !ok {
					rootByAuthorID[aid] = c
				}
			}
		}
	}

	// Case A: A commenter replying back to the post author inside their own thread
	// (e.g. Keith Gardner writes "Alberto Miorin You're right..." -> attaches to Keith's own root comment!).
	if postAuthorName != "" && authorProfID != "" && authorProfID != postAuthorID &&
		(strings.HasPrefix(tLow, postAuthorName+" ") || strings.HasPrefix(tLow, postAuthorName+",")) {
		if ownRoot, ok := rootByAuthorID[authorProfID]; ok {
			return ownRoot.Id
		}
	}

	// Case B: Comment starts with another root commenter's full name (longest name first).
	var bestID string
	bestLen := 0
	for _, rc := range roots {
		rAuthorID := strings.TrimSpace(rc.GetString("author_profile_id"))
		if rAuthorID != "" && rAuthorID == authorProfID {
			continue
		}
		rName := strings.ToLower(CleanDisplayName(rc.GetString("author_name")))
		if len(rName) < 4 || len(strings.Fields(rName)) < 2 {
			continue
		}
		if (strings.HasPrefix(tLow, rName+" ") || strings.HasPrefix(tLow, rName+",") || strings.HasPrefix(tLow, rName+":")) && len(rName) > bestLen {
			bestLen = len(rName)
			bestID = rc.Id
		}
	}
	return bestID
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

	rec := findRecordByIDOrNaturalKey(tx, "conversations", id, convKey)
	if rec == nil {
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
	if cleanTitle := MergeParticipantNames("", strings.TrimSpace(in.Title)); cleanTitle != "" {
		setIfNonEmpty(rec, "title", cleanTitle)
	} else if t := strings.TrimSpace(in.Title); t != "" && !LooksLikeHeadlineFragment(t) {
		setIfNonEmpty(rec, "title", t)
	}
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

func upsertMessage(tx core.App, in MessageInput, defaultSource, observedAt string) (string, bool, error) {
	body := strings.TrimSpace(in.Body)
	convKey := CanonicalConversationKey(in.ConversationURN)
	if body == "" || convKey == "" {
		return "", false, nil
	}

	convID, _, err := upsertConversation(tx, ConversationInput{
		ConversationURN:  convKey,
		Title:            in.ConversationName,
		ParticipantNames: in.SenderName,
		LastMessageAt:    in.SentAt,
		LastMessageText:  body,
	}, observedAt)
	if err != nil {
		return "", false, err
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
			return "", false, err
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
		rec = findRecordByIDOrNaturalKey(tx, "messages", id, natKey)
	}
	if rec == nil {
		rec = findMatchingMessageInConversation(tx, convID, body, strings.TrimSpace(in.SenderName), strings.TrimSpace(in.SentAt), evURN)
	}
	isNew := rec == nil
	if isNew {
		col, err := tx.FindCollectionByNameOrId("messages")
		if err != nil {
			return "", false, err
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
		return "", false, err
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
	return rec.GetString("sender_profile_id"), true, nil
}

func upsertNotification(tx core.App, in NotificationInput, observedAt string) (string, bool, error) {
	urn := CanonicalURN(in.NotificationURN)
	text := strings.TrimSpace(in.Text)
	if urn == "" && text == "" {
		return "", false, nil
	}

	var actorProfID string
	actorName := strings.TrimSpace(in.ActorName)
	if actorName == "" && text != "" {
		actorName = extractNotificationActorName(text)
	}
	if in.ActorProfileURN != "" || in.ActorPublicID != "" || in.ActorProfileURL != "" || in.ActorName != "" {
		pid, _, err := upsertProfile(tx, ProfileInput{
			MemberURN:   in.ActorProfileURN,
			PublicID:    in.ActorPublicID,
			ProfileURL:  in.ActorProfileURL,
			FullName:    actorName,
			DetailLevel: "ref",
		}, observedAt)
		if err != nil {
			return "", false, err
		}
		actorProfID = pid
	} else if actorName != "" {
		// Link to an already-known profile by exact name without creating orphan ref stubs.
		var match struct {
			ID string `db:"id"`
		}
		if err := tx.DB().NewQuery(`
			SELECT id FROM profiles
			WHERE lower(TRIM(COALESCE(full_name, ''))) = {:n}
			ORDER BY CASE WHEN TRIM(COALESCE(avatar_data, '')) != '' THEN 1 ELSE 0 END DESC,
			         COALESCE(detail_rank, 1) DESC
			LIMIT 1
		`).Bind(dbx.Params{"n": strings.ToLower(actorName)}).One(&match); err == nil && match.ID != "" {
			actorProfID = match.ID
		}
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
	rec := findRecordByIDOrNaturalKey(tx, "notifications", id, natKey)
	if rec == nil {
		col, err := tx.FindCollectionByNameOrId("notifications")
		if err != nil {
			return "", false, err
		}
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("first_seen_at", observedAt)
	}
	setIfEmpty(rec, "notification_urn", urn)
	setIfNonEmpty(rec, "kind", strings.TrimSpace(in.Kind))
	setIfEmpty(rec, "actor_profile_id", actorProfID)
	setIfNonEmpty(rec, "actor_name", actorName)
	if len(text) > len(rec.GetString("text")) {
		rec.Set("text", text)
	}
	targetURL := strings.TrimSpace(in.TargetURL)
	if strings.HasPrefix(targetURL, "/") && !strings.HasPrefix(targetURL, "//") {
		targetURL = "https://www.linkedin.com" + targetURL
	}
	setIfEmpty(rec, "target_url", targetURL)
	if oa := strings.TrimSpace(in.OccurredAt); oa != "" && (rec.GetString("occurred_at") == "" || in.OccurredPrecision == "exact") {
		rec.Set("occurred_at", oa)
		setIfNonEmpty(rec, "occurred_precision", in.OccurredPrecision)
	}
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return rec.GetString("actor_profile_id"), true, nil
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
