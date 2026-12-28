package pulseruntime

import (
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// AvatarQueueItem is a minimal, PII-free backfill target for the Chrome extension
// (either a profile avatar or an organization logo).
type AvatarQueueItem struct {
	ProfileID string `json:"profile_id,omitempty"`
	OrgID     string `json:"org_id,omitempty"`
	AvatarURL string `json:"avatar_url"`
}

// AvatarQueueResponse returns pending media.licdn.com avatar/logo URLs that do not
// yet have a local compressed avatar_data / logo_data URI stored in SQLite.
type AvatarQueueResponse struct {
	Items        []AvatarQueueItem `json:"items"`
	TotalPending int               `json:"total_pending"`
}

// AvatarBackfillItem is submitted by the Chrome extension after fetching and
// resizing a profile photo or company logo to 96x96 WebP/JPEG.
type AvatarBackfillItem struct {
	ProfileID  string `json:"profile_id,omitempty"`
	OrgID      string `json:"org_id,omitempty"`
	AvatarData string `json:"avatar_data,omitempty"`
	Expired    bool   `json:"expired,omitempty"`
}

// AvatarBackfillResult summarizes how many avatars/logos were saved or expired.
type AvatarBackfillResult struct {
	Updated int `json:"updated"`
	Cleared int `json:"cleared"`
	Skipped int `json:"skipped"`
}

func isValidLinkedInMediaURL(raw string) bool {
	u := strings.TrimSpace(raw)
	if len(u) < 40 || len(u) > 2000 {
		return false
	}
	return strings.HasPrefix(strings.ToLower(u), "https://media.licdn.com/dms/image/")
}

// BuildAvatarBackfillQueue returns profiles and organizations that already have
// a signed media.licdn.com image URL in SQLite but no stored compressed data URI yet.
func BuildAvatarBackfillQueue(app core.App, limit int) (*AvatarQueueResponse, error) {
	if limit <= 0 {
		limit = 50
	}
	if limit > 100 {
		limit = 100
	}

	var profTotal struct {
		Cnt int `db:"cnt"`
	}
	_ = app.DB().NewQuery(`
		SELECT COUNT(*) AS cnt
		FROM profiles
		WHERE TRIM(COALESCE(avatar_data, '')) = ''
		  AND lower(TRIM(COALESCE(avatar_url, ''))) LIKE 'https://media.licdn.com/dms/image/%'
	`).One(&profTotal)

	var orgTotal struct {
		Cnt int `db:"cnt"`
	}
	_ = app.DB().NewQuery(`
		SELECT COUNT(*) AS cnt
		FROM organizations
		WHERE TRIM(COALESCE(logo_data, '')) = ''
		  AND lower(TRIM(COALESCE(logo_url, ''))) LIKE 'https://media.licdn.com/dms/image/%'
	`).One(&orgTotal)

	var profRows []struct {
		ID        string `db:"id"`
		AvatarURL string `db:"avatar_url"`
	}
	err := app.DB().NewQuery(`
		SELECT id, TRIM(COALESCE(avatar_url, '')) AS avatar_url
		FROM profiles
		WHERE TRIM(COALESCE(avatar_data, '')) = ''
		  AND lower(TRIM(COALESCE(avatar_url, ''))) LIKE 'https://media.licdn.com/dms/image/%'
		ORDER BY CASE lower(COALESCE(detail_level, '')) WHEN 'full' THEN 3 WHEN 'card' THEN 2 ELSE 1 END DESC,
		         COALESCE(last_seen_at, '') DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"limit": limit}).All(&profRows)
	if err != nil {
		return nil, err
	}

	var orgRows []struct {
		ID      string `db:"id"`
		LogoURL string `db:"logo_url"`
	}
	err = app.DB().NewQuery(`
		SELECT o.id, TRIM(COALESCE(o.logo_url, '')) AS logo_url
		FROM organizations o
		WHERE TRIM(COALESCE(o.logo_data, '')) = ''
		  AND lower(TRIM(COALESCE(o.logo_url, ''))) LIKE 'https://media.licdn.com/dms/image/%'
		ORDER BY (SELECT COUNT(DISTINCT pe.profile_id) FROM profile_experiences pe WHERE pe.organization_id = o.id) DESC,
		         COALESCE(o.last_seen_at, '') DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"limit": limit}).All(&orgRows)
	if err != nil {
		return nil, err
	}

	validProfs := make([]AvatarQueueItem, 0, len(profRows))
	for _, r := range profRows {
		if !isValidLinkedInMediaURL(r.AvatarURL) {
			continue
		}
		validProfs = append(validProfs, AvatarQueueItem{
			ProfileID: r.ID,
			AvatarURL: r.AvatarURL,
		})
	}
	validOrgs := make([]AvatarQueueItem, 0, len(orgRows))
	for _, r := range orgRows {
		if !isValidLinkedInMediaURL(r.LogoURL) {
			continue
		}
		validOrgs = append(validOrgs, AvatarQueueItem{
			OrgID:     r.ID,
			AvatarURL: r.LogoURL,
		})
	}

	// Interleave org logos and profile avatars so neither category starves.
	items := make([]AvatarQueueItem, 0, min(limit, len(validProfs)+len(validOrgs)))
	orgQuota := limit / 2
	if orgQuota < 1 {
		orgQuota = 1
	}
	takeOrgs := min(len(validOrgs), orgQuota)
	takeProfs := min(len(validProfs), limit-takeOrgs)
	// Top up remaining slots with whichever list still has items.
	if takeOrgs+takeProfs < limit && takeOrgs < len(validOrgs) {
		takeOrgs = min(len(validOrgs), limit-takeProfs)
	}
	items = append(items, validProfs[:takeProfs]...)
	items = append(items, validOrgs[:takeOrgs]...)

	return &AvatarQueueResponse{
		Items:        items,
		TotalPending: profTotal.Cnt + orgTotal.Cnt,
	}, nil
}

// ApplyAvatarBackfill validates and stores compressed avatar_data / logo_data URIs
// for existing profiles and organizations, or clears dead/expired media.licdn.com URLs.
func ApplyAvatarBackfill(app core.App, items []AvatarBackfillItem) (*AvatarBackfillResult, error) {
	if len(items) > 60 {
		items = items[:60]
	}
	res := &AvatarBackfillResult{}
	if len(items) == 0 {
		return res, nil
	}

	err := app.RunInTransaction(func(tx core.App) error {
		for _, it := range items {
			oid := strings.TrimSpace(it.OrgID)
			pid := strings.TrimSpace(it.ProfileID)
			if oid != "" {
				rec, err := tx.FindRecordById("organizations", oid)
				if err != nil || rec == nil {
					res.Skipped++
					continue
				}
				if it.Expired && strings.TrimSpace(it.AvatarData) == "" {
					if strings.TrimSpace(rec.GetString("logo_url")) != "" {
						rec.Set("logo_url", "")
						if err := tx.Save(rec); err != nil {
							return err
						}
						res.Cleared++
					} else {
						res.Skipped++
					}
					continue
				}
				clean := SanitizeAvatarDataURI(it.AvatarData)
				if clean == "" {
					res.Skipped++
					continue
				}
				rec.Set("logo_data", clean)
				if err := tx.Save(rec); err != nil {
					return err
				}
				res.Updated++
				continue
			}

			if pid == "" {
				res.Skipped++
				continue
			}
			rec, err := tx.FindRecordById("profiles", pid)
			if err != nil || rec == nil {
				res.Skipped++
				continue
			}
			if it.Expired && strings.TrimSpace(it.AvatarData) == "" {
				if strings.TrimSpace(rec.GetString("avatar_url")) != "" {
					rec.Set("avatar_url", "")
					if err := tx.Save(rec); err != nil {
						return err
					}
					res.Cleared++
				} else {
					res.Skipped++
				}
				continue
			}
			clean := SanitizeAvatarDataURI(it.AvatarData)
			if clean == "" {
				res.Skipped++
				continue
			}
			rec.Set("avatar_data", clean)
			if err := tx.Save(rec); err != nil {
				return err
			}
			res.Updated++
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return res, nil
}
