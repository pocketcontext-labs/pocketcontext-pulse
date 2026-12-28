package pulseruntime

import (
	"encoding/json"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

type enrichedOrganizationRow struct {
	ID                 string `db:"id" json:"id"`
	NaturalKey         string `db:"natural_key" json:"natural_key"`
	OrgURN             string `db:"org_urn" json:"org_urn"`
	Slug               string `db:"slug" json:"slug"`
	Name               string `db:"name" json:"name"`
	Industry           string `db:"industry" json:"industry"`
	Tagline            string `db:"tagline" json:"tagline"`
	Website            string `db:"website" json:"website"`
	OrgURL             string `db:"org_url" json:"org_url"`
	LogoURL            string `db:"logo_url" json:"logo_url"`
	LogoData           string `db:"logo_data" json:"logo_data"`
	FirstSeenAt        string `db:"first_seen_at" json:"first_seen_at"`
	LastSeenAt         string `db:"last_seen_at" json:"last_seen_at"`
	PeopleCount        int    `db:"people_count" json:"people_count"`
	CurrentPeopleCount int    `db:"current_people_count" json:"current_people_count"`
	ConnectionsCount   int    `db:"connections_count" json:"connections_count"`
}

type organizationPersonRow struct {
	ExperienceID         string   `db:"experience_id" json:"experience_id"`
	ProfileID            string   `db:"profile_id" json:"profile_id"`
	Title                string   `db:"title" json:"title"`
	EmploymentType       string   `db:"employment_type" json:"employment_type"`
	DateRange            string   `db:"date_range" json:"date_range"`
	Duration             string   `db:"duration" json:"duration"`
	Location             string   `db:"location" json:"location"`
	Description          string   `db:"description" json:"description"`
	SkillsJSON           string   `db:"skills_json" json:"-"`
	Skills               []string `db:"-" json:"skills,omitempty"`
	IsCurrent            bool     `db:"is_current" json:"is_current"`
	FullName             string   `db:"full_name" json:"full_name"`
	PublicID             string   `db:"public_id" json:"public_id"`
	ProfileURL           string   `db:"profile_url" json:"profile_url"`
	Headline             string   `db:"headline" json:"headline"`
	ProfileLocation      string   `db:"profile_location" json:"profile_location"`
	ConnectionDegree     string   `db:"connection_degree" json:"connection_degree"`
	IsConnected          bool     `db:"is_connected" json:"is_connected"`
	DetailLevel          string   `db:"detail_level" json:"detail_level"`
	AvatarData           string   `db:"avatar_data" json:"avatar_data"`
	MessagesCount        int      `db:"messages_count" json:"messages_count"`
	LastEngagementAt     string   `db:"last_engagement_at" json:"last_engagement_at"`
	LatestConversationID string   `db:"latest_conversation_id" json:"latest_conversation_id"`
}

type profileExperienceRow struct {
	ID              string   `db:"id" json:"id"`
	ProfileID       string   `db:"profile_id" json:"profile_id"`
	OrganizationID  string   `db:"organization_id" json:"organization_id"`
	Title           string   `db:"title" json:"title"`
	CompanyName     string   `db:"company_name" json:"company_name"`
	CompanySlug     string   `db:"company_slug" json:"company_slug"`
	CompanyURL      string   `db:"company_url" json:"company_url"`
	CompanyLogoData string   `db:"company_logo_data" json:"company_logo_data"`
	EmploymentType  string   `db:"employment_type" json:"employment_type"`
	DateRange       string   `db:"date_range" json:"date_range"`
	Duration        string   `db:"duration" json:"duration"`
	Location        string   `db:"location" json:"location"`
	Description     string   `db:"description" json:"description"`
	SkillsJSON      string   `db:"skills_json" json:"-"`
	Skills          []string `db:"-" json:"skills,omitempty"`
	IsCurrent       bool     `db:"is_current" json:"is_current"`
	SortOrder       int      `db:"sort_order" json:"sort_order"`
}

func decodeSkillsJSON(raw string) []string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	var out []string
	if err := json.Unmarshal([]byte(s), &out); err != nil || len(out) == 0 {
		return nil
	}
	return out
}

// listProfileExperiences returns all experiences for a profile joined with
// their reconciled organization logo.
func listProfileExperiences(app core.App, profileID string) []profileExperienceRow {
	if profileID == "" {
		return []profileExperienceRow{}
	}
	rows := make([]profileExperienceRow, 0)
	err := app.DB().NewQuery(`
		SELECT
			pe.id,
			pe.profile_id,
			COALESCE(pe.organization_id, '') AS organization_id,
			COALESCE(pe.title, '') AS title,
			COALESCE(NULLIF(pe.company_name, ''), COALESCE(o.name, '')) AS company_name,
			COALESCE(NULLIF(pe.company_slug, ''), COALESCE(o.slug, '')) AS company_slug,
			COALESCE(NULLIF(pe.company_url, ''), COALESCE(o.org_url, '')) AS company_url,
			COALESCE(o.logo_data, '') AS company_logo_data,
			COALESCE(pe.employment_type, '') AS employment_type,
			COALESCE(pe.date_range, '') AS date_range,
			COALESCE(pe.duration, '') AS duration,
			COALESCE(pe.location, '') AS location,
			COALESCE(pe.description, '') AS description,
			COALESCE(pe.skills_json, '') AS skills_json,
			COALESCE(pe.is_current, 0) AS is_current,
			CAST(COALESCE(NULLIF(pe.sort_order, ''), 0) AS INTEGER) AS sort_order
		FROM profile_experiences pe
		LEFT JOIN organizations o ON o.id = pe.organization_id
		WHERE pe.profile_id = {:pid}
		ORDER BY COALESCE(pe.is_current, 0) DESC, CAST(COALESCE(NULLIF(pe.sort_order, ''), 0) AS INTEGER) ASC, pe.last_seen_at DESC
		LIMIT 50
	`).Bind(dbx.Params{"pid": profileID}).All(&rows)
	if err != nil {
		return []profileExperienceRow{}
	}
	for i := range rows {
		rows[i].Skills = decodeSkillsJSON(rows[i].SkillsJSON)
	}
	return rows
}

// listOrganizationsEnriched returns paginated companies reconciled with
// profile_experiences (people count, current team count, 1st-degree connections).
func listOrganizationsEnriched(app core.App, input map[string]any, limit, offset int) (map[string]any, error) {
	q := strings.TrimSpace(stringArg(input, "query"))
	scope := strings.ToLower(strings.TrimSpace(stringArg(input, "scope")))
	sortBy := strings.ToLower(strings.TrimSpace(stringArg(input, "sort")))

	cte := `WITH org_stats AS (
		SELECT
			pe.organization_id AS org_id,
			COUNT(DISTINCT pe.profile_id) AS people_count,
			COUNT(DISTINCT CASE WHEN COALESCE(pe.is_current, 0) = 1 THEN pe.profile_id END) AS current_people_count,
			COUNT(DISTINCT CASE WHEN COALESCE(p.is_connected, 0) = 1 THEN pe.profile_id END) AS connections_count
		FROM profile_experiences pe
		LEFT JOIN profiles p ON p.id = pe.profile_id
		WHERE TRIM(COALESCE(pe.organization_id, '')) != ''
		GROUP BY pe.organization_id
	)`

	baseClauses := []string{"TRIM(COALESCE(o.name, '')) != ''"}
	baseParams := dbx.Params{}
	if q != "" {
		baseClauses = append(baseClauses, `(lower(COALESCE(o.name,'')) LIKE {:q} OR lower(COALESCE(o.industry,'')) LIKE {:q} OR lower(COALESCE(o.tagline,'')) LIKE {:q} OR lower(COALESCE(o.slug,'')) LIKE {:q} OR lower(COALESCE(o.website,'')) LIKE {:q})`)
		baseParams["q"] = "%" + strings.ToLower(q) + "%"
	}
	baseWhere := " WHERE " + strings.Join(baseClauses, " AND ")

	var summary struct {
		Total           int `db:"total"`
		WithPeople      int `db:"with_people"`
		WithCurrent     int `db:"with_current"`
		WithConnections int `db:"with_connections"`
	}
	summarySQL := cte + ` SELECT
		COUNT(*) AS total,
		COALESCE(SUM(CASE WHEN COALESCE(s.people_count, 0) > 0 THEN 1 ELSE 0 END), 0) AS with_people,
		COALESCE(SUM(CASE WHEN COALESCE(s.current_people_count, 0) > 0 THEN 1 ELSE 0 END), 0) AS with_current,
		COALESCE(SUM(CASE WHEN COALESCE(s.connections_count, 0) > 0 THEN 1 ELSE 0 END), 0) AS with_connections
		FROM organizations o
		LEFT JOIN org_stats s ON s.org_id = o.id` + baseWhere
	if err := app.DB().NewQuery(summarySQL).Bind(baseParams).One(&summary); err != nil {
		return nil, err
	}

	filterClauses := append([]string{}, baseClauses...)
	filterParams := dbx.Params{}
	for k, v := range baseParams {
		filterParams[k] = v
	}
	switch scope {
	case "current":
		filterClauses = append(filterClauses, "COALESCE(s.current_people_count, 0) > 0")
	case "connected":
		filterClauses = append(filterClauses, "COALESCE(s.connections_count, 0) > 0")
	case "people":
		filterClauses = append(filterClauses, "COALESCE(s.people_count, 0) > 0")
	}
	filterWhere := " WHERE " + strings.Join(filterClauses, " AND ")

	filteredTotal := summary.Total
	if scope != "" {
		var cntRow struct {
			Cnt int `db:"cnt"`
		}
		cntSQL := cte + ` SELECT COUNT(*) AS cnt FROM organizations o LEFT JOIN org_stats s ON s.org_id = o.id` + filterWhere
		if err := app.DB().NewQuery(cntSQL).Bind(filterParams).One(&cntRow); err != nil {
			return nil, err
		}
		filteredTotal = cntRow.Cnt
	}

	var orderBy string
	switch sortBy {
	case "connections":
		orderBy = `COALESCE(s.connections_count, 0) DESC, COALESCE(s.people_count, 0) DESC, o.name COLLATE NOCASE ASC`
	case "current":
		orderBy = `COALESCE(s.current_people_count, 0) DESC, COALESCE(s.people_count, 0) DESC, o.name COLLATE NOCASE ASC`
	case "recent":
		orderBy = `COALESCE(o.last_seen_at, '') DESC, COALESCE(s.people_count, 0) DESC`
	case "name":
		orderBy = `o.name COLLATE NOCASE ASC, o.id ASC`
	default: // "people"
		orderBy = `COALESCE(s.people_count, 0) DESC, COALESCE(s.current_people_count, 0) DESC, COALESCE(o.last_seen_at, '') DESC, o.name COLLATE NOCASE ASC`
	}

	pageParams := dbx.Params{"limit": limit, "offset": offset}
	for k, v := range filterParams {
		pageParams[k] = v
	}

	selectSQL := cte + ` SELECT
		o.id,
		COALESCE(o.natural_key, '') AS natural_key,
		COALESCE(o.org_urn, '') AS org_urn,
		COALESCE(o.slug, '') AS slug,
		COALESCE(o.name, '') AS name,
		COALESCE(o.industry, '') AS industry,
		COALESCE(o.tagline, '') AS tagline,
		COALESCE(o.website, '') AS website,
		COALESCE(o.org_url, '') AS org_url,
		COALESCE(o.logo_url, '') AS logo_url,
		COALESCE(o.logo_data, '') AS logo_data,
		COALESCE(o.first_seen_at, '') AS first_seen_at,
		COALESCE(o.last_seen_at, '') AS last_seen_at,
		CAST(COALESCE(s.people_count, 0) AS INTEGER) AS people_count,
		CAST(COALESCE(s.current_people_count, 0) AS INTEGER) AS current_people_count,
		CAST(COALESCE(s.connections_count, 0) AS INTEGER) AS connections_count
		FROM organizations o
		LEFT JOIN org_stats s ON s.org_id = o.id` + filterWhere +
		` ORDER BY ` + orderBy + ` LIMIT {:limit} OFFSET {:offset}`

	rows := make([]enrichedOrganizationRow, 0, limit)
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
			"total":            summary.Total,
			"with_people":      summary.WithPeople,
			"with_current":     summary.WithCurrent,
			"with_connections": summary.WithConnections,
		},
	}, nil
}

// getOrganizationDetail returns a single company record together with all
// reconciled people (current & past experiences) and company posts.
func getOrganizationDetail(app core.App, id string) (map[string]any, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, badRequest("id is required")
	}
	orgRec, err := app.FindRecordById("organizations", id)
	if err != nil || orgRec == nil {
		return nil, notFound("organization not found")
	}

	people := make([]organizationPersonRow, 0)
	_ = app.DB().NewQuery(`
		SELECT
			pe.id AS experience_id,
			pe.profile_id,
			COALESCE(pe.title, '') AS title,
			COALESCE(pe.employment_type, '') AS employment_type,
			COALESCE(pe.date_range, '') AS date_range,
			COALESCE(pe.duration, '') AS duration,
			COALESCE(pe.location, '') AS location,
			COALESCE(pe.description, '') AS description,
			COALESCE(pe.skills_json, '') AS skills_json,
			COALESCE(pe.is_current, 0) AS is_current,
			COALESCE(p.full_name, '') AS full_name,
			COALESCE(p.public_id, '') AS public_id,
			COALESCE(p.profile_url, '') AS profile_url,
			COALESCE(p.headline, '') AS headline,
			COALESCE(p.location, '') AS profile_location,
			COALESCE(p.connection_degree, '') AS connection_degree,
			COALESCE(p.is_connected, 0) AS is_connected,
			COALESCE(p.detail_level, 'ref') AS detail_level,
			COALESCE(p.avatar_data, '') AS avatar_data,
			CAST(COALESCE(NULLIF(p.messages_count, ''), 0) AS INTEGER) AS messages_count,
			COALESCE(p.last_engagement_at, '') AS last_engagement_at,
			COALESCE(
				(SELECT m.conversation_id FROM messages m WHERE m.sender_profile_id = pe.profile_id AND TRIM(COALESCE(m.conversation_id, '')) != '' ORDER BY COALESCE(NULLIF(m.sent_at, ''), m.last_seen_at) DESC LIMIT 1),
				(SELECT cv.id FROM conversations cv WHERE cv.participant_profile_ids_json LIKE '%' || pe.profile_id || '%' ORDER BY COALESCE(NULLIF(cv.last_message_at, ''), cv.last_seen_at) DESC LIMIT 1),
				''
			) AS latest_conversation_id
		FROM profile_experiences pe
		JOIN profiles p ON p.id = pe.profile_id
		WHERE pe.organization_id = {:oid}
		ORDER BY COALESCE(pe.is_current, 0) DESC, COALESCE(p.is_connected, 0) DESC, p.full_name COLLATE NOCASE ASC
		LIMIT 300
	`).Bind(dbx.Params{"oid": id}).All(&people)

	currentCnt := 0
	pastCnt := 0
	connCnt := 0
	seenProfs := map[string]bool{}
	seenConns := map[string]bool{}
	for i := range people {
		people[i].Skills = decodeSkillsJSON(people[i].SkillsJSON)
		seenProfs[people[i].ProfileID] = true
		if people[i].IsCurrent {
			currentCnt++
		} else {
			pastCnt++
		}
		if people[i].IsConnected {
			seenConns[people[i].ProfileID] = true
		}
	}
	connCnt = len(seenConns)

	postRecs, _ := app.FindRecordsByFilter("posts", "author_org_id = {:oid}", "-published_at,-last_seen_at", 20, 0, dbx.Params{"oid": id})
	posts := make([]map[string]any, 0, len(postRecs))
	for _, pr := range postRecs {
		posts = append(posts, enrichPostMapWithAuthor(app, pr))
	}

	return map[string]any{
		"organization": recordToMap(orgRec),
		"people":       people,
		"posts":        posts,
		"stats": map[string]any{
			"unique_people": len(seenProfs),
			"current_roles": currentCnt,
			"past_roles":    pastCnt,
			"connections":   connCnt,
		},
	}, nil
}
