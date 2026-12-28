package pulseruntime

import (
	"math"
	"sort"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

const CreatorManagePostsURL = "https://www.linkedin.com/creator/grow/manage-content/posts/"

// listMyPosts returns the owner's own LinkedIn posts (is_mine = true) with
// content, publication date, impressions/reactions/comments/reposts analytics,
// engagement rate, captured vs missing comments count, and tracked status.
func listMyPosts(app core.App, q, sortBy string, limit, offset int) (map[string]any, error) {
	filter := "is_mine = true"
	params := dbx.Params{}
	if q != "" {
		filter += " && (text ~ {:q} || author_name ~ {:q} || url ~ {:q})"
		params["q"] = q
	}
	recs, err := app.FindRecordsByFilter("posts", filter, "-published_at,-last_seen_at", 500, 0, params)
	if err != nil {
		return nil, err
	}

	// Map post_id -> captured comments count
	var cmCounts []struct {
		PostID string `db:"post_id"`
		Cnt    int    `db:"cnt"`
	}
	_ = app.DB().NewQuery(`SELECT COALESCE(post_id, '') AS post_id, COUNT(*) AS cnt FROM comments WHERE TRIM(COALESCE(post_id, '')) != '' GROUP BY post_id`).All(&cmCounts)
	capturedByPost := map[string]int{}
	for _, r := range cmCounts {
		capturedByPost[r.PostID] = r.Cnt
	}

	// Map post_id -> tracked_post id
	var trackedRows []struct {
		ID     string `db:"id"`
		PostID string `db:"post_id"`
	}
	_ = app.DB().NewQuery(`SELECT id, post_id FROM tracked_posts WHERE COALESCE(status, 'active') = 'active'`).All(&trackedRows)
	trackedByPost := map[string]string{}
	for _, tr := range trackedRows {
		trackedByPost[tr.PostID] = tr.ID
	}

	type myPostItem struct {
		data            map[string]any
		publishedAt     string
		impressions     int
		reactions       int
		comments        int
		reposts         int
		engagements     int
		engagementRate  float64
		captured        int
		missingComments int
	}

	items := make([]myPostItem, 0, len(recs))
	var totalImpressions, totalReactions, totalComments, totalReposts, totalCaptured, postsMissingComments int
	var lastAnalyticsAt string

	for _, r := range recs {
		// Guard against legacy sidebar-polluted third-party posts mistakenly tagged as "Premium" / is_mine.
		if strings.EqualFold(strings.TrimSpace(r.GetString("author_name")), "premium") ||
			strings.TrimSpace(r.GetString("author_org_id")) != "" {
			continue
		}
		impr := r.GetInt("impressions_count")
		react := r.GetInt("reactions_count")
		comm := r.GetInt("comments_count")
		rep := r.GetInt("reposts_count")
		capComm := capturedByPost[r.Id]
		if capComm > comm {
			comm = capComm
		}
		missing := comm - capComm
		if missing < 0 {
			missing = 0
		}
		eng := react + comm + rep
		var engRate float64
		if impr > 0 {
			engRate = math.Round((float64(eng)/float64(impr))*10000) / 100 // percentage with 2 decimals
		}
		trackedID := trackedByPost[r.Id]

		totalImpressions += impr
		totalReactions += react
		totalComments += comm
		totalReposts += rep
		totalCaptured += capComm
		if missing > 0 {
			postsMissingComments++
		}
		if au := r.GetString("analytics_updated_at"); au > lastAnalyticsAt {
			lastAnalyticsAt = au
		}

		m := enrichPostMapWithAuthor(app, r)
		m["comments_count"] = comm
		m["captured_comments"] = capComm
		m["missing_comments"] = missing
		m["engagements_count"] = eng
		m["engagement_rate"] = engRate
		m["is_tracked"] = trackedID != ""
		m["tracked_id"] = trackedID

		pub := r.GetString("published_at")
		if pub == "" {
			pub = r.GetString("last_seen_at")
		}
		items = append(items, myPostItem{
			data:            m,
			publishedAt:     pub,
			impressions:     impr,
			reactions:       react,
			comments:        comm,
			reposts:         rep,
			engagements:     eng,
			engagementRate:  engRate,
			captured:        capComm,
			missingComments: missing,
		})
	}

	switch strings.ToLower(strings.TrimSpace(sortBy)) {
	case "impressions":
		sort.Slice(items, func(i, j int) bool {
			if items[i].impressions != items[j].impressions {
				return items[i].impressions > items[j].impressions
			}
			return items[i].publishedAt > items[j].publishedAt
		})
	case "reactions":
		sort.Slice(items, func(i, j int) bool {
			if items[i].reactions != items[j].reactions {
				return items[i].reactions > items[j].reactions
			}
			return items[i].publishedAt > items[j].publishedAt
		})
	case "comments":
		sort.Slice(items, func(i, j int) bool {
			if items[i].comments != items[j].comments {
				return items[i].comments > items[j].comments
			}
			return items[i].publishedAt > items[j].publishedAt
		})
	case "engagement":
		sort.Slice(items, func(i, j int) bool {
			if items[i].engagementRate != items[j].engagementRate {
				return items[i].engagementRate > items[j].engagementRate
			}
			return items[i].engagements > items[j].engagements
		})
	case "missing_comments":
		sort.Slice(items, func(i, j int) bool {
			if items[i].missingComments != items[j].missingComments {
				return items[i].missingComments > items[j].missingComments
			}
			return items[i].publishedAt > items[j].publishedAt
		})
	default: // "published"
		sort.Slice(items, func(i, j int) bool {
			return items[i].publishedAt > items[j].publishedAt
		})
	}

	total := len(items)
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	paged := make([]map[string]any, 0, end-offset)
	for _, it := range items[offset:end] {
		paged = append(paged, it.data)
	}

	return map[string]any{
		"items":             paged,
		"total":             total,
		"limit":             limit,
		"offset":            offset,
		"creator_posts_url": CreatorManagePostsURL,
		"summary": map[string]any{
			"total_posts":             total,
			"total_impressions":       totalImpressions,
			"total_reactions":         totalReactions,
			"total_comments":          totalComments,
			"total_reposts":           totalReposts,
			"total_engagements":       totalReactions + totalComments + totalReposts,
			"total_captured_comments": totalCaptured,
			"posts_missing_comments":  postsMissingComments,
			"last_analytics_at":       lastAnalyticsAt,
		},
	}, nil
}
