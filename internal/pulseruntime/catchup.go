package pulseruntime

import (
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

type CatchupEventRow struct {
	ID                   string `db:"id" json:"id"`
	ProfileID            string `db:"profile_id" json:"profile_id"`
	PersonName           string `db:"person_name" json:"person_name"`
	PersonPublicID       string `db:"person_public_id" json:"person_public_id"`
	PersonProfileURL     string `db:"person_profile_url" json:"person_profile_url"`
	PersonHeadline       string `db:"person_headline" json:"person_headline"`
	PersonCurrentCompany string `db:"person_current_company" json:"person_current_company"`
	PersonLocation       string `db:"person_location" json:"person_location"`
	PersonAvatarData     string `db:"person_avatar_data" json:"person_avatar_data"`
	PersonAvatarURL      string `db:"person_avatar_url" json:"person_avatar_url"`
	PersonDetailLevel    string `db:"person_detail_level" json:"person_detail_level"`
	MessagesCount        int    `db:"messages_count" json:"messages_count"`
	LastEngagementAt     string `db:"last_engagement_at" json:"last_engagement_at"`
	Category             string `db:"category" json:"category"`
	Headline             string `db:"headline" json:"headline"`
	CompanyName          string `db:"company_name" json:"company_name"`
	OrganizationID       string `db:"organization_id" json:"organization_id"`
	OrgLogoData          string `db:"org_logo_data" json:"org_logo_data"`
	SuggestedMessage     string `db:"suggested_message" json:"suggested_message"`
	EventDate            string `db:"event_date" json:"event_date"`
	ReactionsCount       int    `db:"reactions_count" json:"reactions_count"`
	CommentsCount        int    `db:"comments_count" json:"comments_count"`
	TargetURL            string `db:"target_url" json:"target_url"`
	LatestConversationID string `db:"latest_conversation_id" json:"latest_conversation_id"`
	LastMessageAt        string `db:"last_message_at" json:"last_message_at"`
	LastMessagePreview   string `db:"last_message_preview" json:"last_message_preview"`
	FirstSeenAt          string `db:"first_seen_at" json:"first_seen_at"`
	LastSeenAt           string `db:"last_seen_at" json:"last_seen_at"`
}

func normalizeCatchupCategory(raw, headline string) string {
	c := strings.ToLower(strings.TrimSpace(raw))
	switch c {
	case "job_change", "job_changes":
		return "job_change"
	case "birthday", "birthdays":
		return "birthday"
	case "work_anniversary", "work_anniversaries", "anniversary":
		return "work_anniversary"
	case "education":
		return "education"
	}
	low := strings.ToLower(strings.TrimSpace(headline))
	switch {
	case strings.Contains(low, "birthday") || strings.Contains(low, "compleanno"):
		return "birthday"
	case strings.Contains(low, "anniversary") || strings.Contains(low, "anniversario") ||
		(strings.Contains(low, "completed ") && (strings.Contains(low, "year") || strings.Contains(low, "ann"))):
		return "work_anniversary"
	case strings.Contains(low, "new position") || strings.Contains(low, "new role") ||
		strings.Contains(low, "started a new") || strings.Contains(low, "promoted") ||
		strings.Contains(low, "joined ") || strings.Contains(low, "nuova posizione"):
		return "job_change"
	case strings.Contains(low, "graduated") || strings.Contains(low, "degree") ||
		strings.Contains(low, "university") || strings.Contains(low, "education") ||
		strings.Contains(low, "laureat"):
		return "education"
	default:
		return "other"
	}
}

func upsertCatchupEvent(tx core.App, in CatchupEventInput, observedAt string) (string, bool, error) {
	headline := strings.TrimSpace(in.Headline)
	personName := strings.TrimSpace(in.PersonName)
	if headline == "" || (personName == "" && strings.TrimSpace(in.PersonPublicID) == "" && strings.TrimSpace(in.PersonProfileURL) == "") {
		return "", false, nil
	}

	col, err := tx.FindCollectionByNameOrId("catchup_events")
	if err != nil {
		return "", false, nil // gracefully skip if called before migration
	}

	category := normalizeCatchupCategory(in.Category, headline)
	companyName := strings.TrimSpace(in.CompanyName)
	if !isValidCompanyName(companyName) {
		companyName = ""
	}
	pubID, profURL := RepairProfileSlugAndURL(in.PersonPublicID, in.PersonProfileURL, CanonicalURN(in.PersonProfileURN))

	// Reconcile person profile.
	profID := ""
	if pubID != "" || profURL != "" || personName != "" {
		pid, ok, perr := upsertProfile(tx, ProfileInput{
			MemberURN:        in.PersonProfileURN,
			PublicID:         pubID,
			ProfileURL:       profURL,
			FullName:         personName,
			CurrentCompany:   companyName,
			ConnectionDegree: "1st",
			AvatarURL:        strings.TrimSpace(in.PersonAvatarURL),
			DetailLevel:      "ref",
		}, observedAt)
		if perr != nil {
			return "", false, perr
		}
		if ok {
			profID = pid
		}
	}

	// Reconcile company if mentioned on the milestone (e.g. "Completed 11 years at Talon.One").
	orgID := ""
	if companyName != "" {
		if oid, ok, oerr := upsertOrganization(tx, OrganizationInput{Name: companyName}, observedAt); oerr == nil && ok {
			orgID = oid
		}
	}

	personKey := profID
	if personKey == "" {
		personKey = strings.ToLower(pubID)
	}
	if personKey == "" {
		personKey = strings.ToLower(personName)
	}
	eventDate := strings.TrimSpace(in.EventDate)
	natKey := "catchup:" + ShortHash(personKey, category, strings.ToLower(headline))
	id := RecordID("catchup_events", natKey)

	rec := findRecordByIDOrNaturalKey(tx, "catchup_events", id, natKey)
	if rec == nil {
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", natKey)
		rec.Set("first_seen_at", observedAt)
	}
	setIfNonEmpty(rec, "profile_id", profID)
	setIfNonEmpty(rec, "person_name", personName)
	setIfNonEmpty(rec, "person_public_id", pubID)
	setIfNonEmpty(rec, "person_profile_url", profURL)
	setIfNonEmpty(rec, "category", category)
	setIfNonEmpty(rec, "headline", headline)
	setIfNonEmpty(rec, "company_name", companyName)
	setIfNonEmpty(rec, "organization_id", orgID)
	setIfNonEmpty(rec, "suggested_message", strings.TrimSpace(in.SuggestedMessage))
	setIfNonEmpty(rec, "event_date", eventDate)
	if in.ReactionsCount > rec.GetInt("reactions_count") {
		rec.Set("reactions_count", in.ReactionsCount)
	}
	if in.CommentsCount > rec.GetInt("comments_count") {
		rec.Set("comments_count", in.CommentsCount)
	}
	targetURL := strings.TrimSpace(in.TargetURL)
	if strings.HasPrefix(targetURL, "/") && !strings.HasPrefix(targetURL, "//") {
		targetURL = "https://www.linkedin.com" + targetURL
	}
	setIfNonEmpty(rec, "target_url", targetURL)
	rec.Set("first_seen_at", MinTimestamp(rec.GetString("first_seen_at"), observedAt))
	rec.Set("last_seen_at", MaxTimestamp(rec.GetString("last_seen_at"), observedAt))

	if err := tx.Save(rec); err != nil {
		return "", false, err
	}
	return profID, true, nil
}

func listCatchupEventsEnriched(app core.App, input map[string]any, limit, offset int) (map[string]any, error) {
	q := strings.TrimSpace(stringArg(input, "query"))
	category := strings.ToLower(strings.TrimSpace(stringArg(input, "category")))
	scope := strings.ToLower(strings.TrimSpace(stringArg(input, "scope")))

	// Category summary counts across all catchup_events.
	var summary struct {
		Total           int `db:"total" json:"total"`
		JobChange       int `db:"job_change" json:"job_change"`
		Birthday        int `db:"birthday" json:"birthday"`
		WorkAnniversary int `db:"work_anniversary" json:"work_anniversary"`
		Education       int `db:"education" json:"education"`
		NeverMessaged   int `db:"never_messaged" json:"never_messaged"`
	}
	_ = app.DB().NewQuery(`
		SELECT
			COUNT(*) AS total,
			SUM(CASE WHEN ce.category = 'job_change' THEN 1 ELSE 0 END) AS job_change,
			SUM(CASE WHEN ce.category = 'birthday' THEN 1 ELSE 0 END) AS birthday,
			SUM(CASE WHEN ce.category = 'work_anniversary' THEN 1 ELSE 0 END) AS work_anniversary,
			SUM(CASE WHEN ce.category = 'education' THEN 1 ELSE 0 END) AS education,
			SUM(CASE WHEN CAST(COALESCE(NULLIF(p.messages_count, ''), 0) AS INTEGER) = 0 THEN 1 ELSE 0 END) AS never_messaged
		FROM catchup_events ce
		LEFT JOIN profiles p ON p.id = ce.profile_id
	`).One(&summary)

	clauses := []string{}
	params := dbx.Params{"limit": limit, "offset": offset}
	if category != "" && category != "all" {
		clauses = append(clauses, `ce.category = {:cat}`)
		params["cat"] = category
	}
	if scope == "never_messaged" {
		clauses = append(clauses, `CAST(COALESCE(NULLIF(p.messages_count, ''), 0) AS INTEGER) = 0`)
	} else if scope == "has_chat" {
		clauses = append(clauses, `CAST(COALESCE(NULLIF(p.messages_count, ''), 0) AS INTEGER) > 0`)
	}
	if q != "" {
		clauses = append(clauses, `(
			lower(COALESCE(ce.person_name, '')) LIKE {:q}
			OR lower(COALESCE(ce.headline, '')) LIKE {:q}
			OR lower(COALESCE(ce.company_name, '')) LIKE {:q}
			OR lower(COALESCE(ce.suggested_message, '')) LIKE {:q}
			OR lower(COALESCE(p.full_name, '')) LIKE {:q}
			OR lower(COALESCE(p.headline, '')) LIKE {:q}
			OR lower(COALESCE(p.current_company, '')) LIKE {:q}
		)`)
		params["q"] = "%" + strings.ToLower(q) + "%"
	}

	whereSQL := ""
	if len(clauses) > 0 {
		whereSQL = " WHERE " + strings.Join(clauses, " AND ")
	}

	var total int
	_ = app.DB().NewQuery(`
		SELECT COUNT(*)
		FROM catchup_events ce
		LEFT JOIN profiles p ON p.id = ce.profile_id` + whereSQL).Bind(params).Row(&total)

	rows := make([]CatchupEventRow, 0, limit)
	err := app.DB().NewQuery(`
		SELECT
			ce.id,
			COALESCE(ce.profile_id, '') AS profile_id,
			COALESCE(NULLIF(ce.person_name, ''), COALESCE(p.full_name, '')) AS person_name,
			COALESCE(NULLIF(p.public_id, ''), COALESCE(ce.person_public_id, '')) AS person_public_id,
			COALESCE(NULLIF(p.profile_url, ''), COALESCE(ce.person_profile_url, '')) AS person_profile_url,
			COALESCE(p.headline, '') AS person_headline,
			COALESCE(p.current_company, '') AS person_current_company,
			COALESCE(p.location, '') AS person_location,
			COALESCE(p.avatar_data, '') AS person_avatar_data,
			COALESCE(p.avatar_url, '') AS person_avatar_url,
			COALESCE(p.detail_level, 'ref') AS person_detail_level,
			CAST(COALESCE(NULLIF(p.messages_count, ''), 0) AS INTEGER) AS messages_count,
			COALESCE(p.last_engagement_at, '') AS last_engagement_at,
			COALESCE(ce.category, 'other') AS category,
			COALESCE(ce.headline, '') AS headline,
			COALESCE(ce.company_name, '') AS company_name,
			COALESCE(ce.organization_id, '') AS organization_id,
			COALESCE(o.logo_data, '') AS org_logo_data,
			COALESCE(ce.suggested_message, '') AS suggested_message,
			COALESCE(ce.event_date, '') AS event_date,
			CAST(COALESCE(NULLIF(ce.reactions_count, ''), 0) AS INTEGER) AS reactions_count,
			CAST(COALESCE(NULLIF(ce.comments_count, ''), 0) AS INTEGER) AS comments_count,
			COALESCE(ce.target_url, '') AS target_url,
			COALESCE(
				(SELECT m.conversation_id FROM messages m WHERE m.sender_profile_id = ce.profile_id AND TRIM(COALESCE(m.conversation_id, '')) != '' ORDER BY COALESCE(NULLIF(m.sent_at, ''), m.last_seen_at) DESC LIMIT 1),
				(SELECT cv.id FROM conversations cv WHERE TRIM(COALESCE(ce.profile_id, '')) != '' AND cv.participant_profile_ids_json LIKE '%' || ce.profile_id || '%' ORDER BY COALESCE(NULLIF(cv.last_message_at, ''), cv.last_seen_at) DESC LIMIT 1),
				''
			) AS latest_conversation_id,
			COALESCE(
				(SELECT COALESCE(NULLIF(cv.last_message_at, ''), cv.last_seen_at) FROM conversations cv WHERE TRIM(COALESCE(ce.profile_id, '')) != '' AND cv.participant_profile_ids_json LIKE '%' || ce.profile_id || '%' ORDER BY COALESCE(NULLIF(cv.last_message_at, ''), cv.last_seen_at) DESC LIMIT 1),
				''
			) AS last_message_at,
			COALESCE(
				(SELECT cv.last_message_preview FROM conversations cv WHERE TRIM(COALESCE(ce.profile_id, '')) != '' AND cv.participant_profile_ids_json LIKE '%' || ce.profile_id || '%' ORDER BY COALESCE(NULLIF(cv.last_message_at, ''), cv.last_seen_at) DESC LIMIT 1),
				''
			) AS last_message_preview,
			COALESCE(ce.first_seen_at, '') AS first_seen_at,
			COALESCE(ce.last_seen_at, '') AS last_seen_at
		FROM catchup_events ce
		LEFT JOIN profiles p ON p.id = ce.profile_id
		LEFT JOIN organizations o ON o.id = ce.organization_id` +
		whereSQL + `
		ORDER BY COALESCE(NULLIF(ce.event_date, ''), ce.last_seen_at) DESC, ce.last_seen_at DESC
		LIMIT {:limit} OFFSET {:offset}
	`).Bind(params).All(&rows)
	if err != nil {
		return nil, err
	}

	return map[string]any{
		"items":    rows,
		"total":    total,
		"limit":    limit,
		"offset":   offset,
		"has_more": offset+len(rows) < total,
		"summary":  summary,
	}, nil
}
