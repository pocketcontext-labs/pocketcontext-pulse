package pulseruntime

import (
	"testing"
)

func TestMyPostsAnalyticsRankingAndAutopilotQueue(t *testing.T) {
	app, _ := newTestApp(t)

	// 1. Before any my-posts analytics exist, enrichment-queue(posts) should include Creator Manage Content URL at priority 99.
	qInit, err := BuildEnrichmentQueue(app, ParseEnrichmentKinds("posts"), 10)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueue failed: %v", err)
	}
	if len(qInit.Items) == 0 || qInit.Items[0].URL != CreatorManagePostsURL || qInit.Items[0].Priority != 99 {
		t.Fatalf("expected creator manage-content URL at priority 99, got %+v", qInit.Items)
	}

	// 2. Ingest two owner posts with impressions/reactions/comments/reposts + 1 captured comment on post A (out of 5).
	_, err = IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "feed",
		PageURL: CreatorManagePostsURL,
		Posts: []PostInput{
			{
				PostURN:          "urn:li:activity:7490100000000000001",
				URL:              "https://www.linkedin.com/feed/update/urn:li:activity:7490100000000000001/",
				AuthorName:       "Alberto Miorin",
				Text:             "Why we built PocketContext on single-binary SQLite microVMs.",
				PublishedAt:      "2026-12-20T09:00:00Z",
				ImpressionsCount: 4200,
				ReactionsCount:   85,
				CommentsCount:    5,
				RepostsCount:     10,
				IsMine:           true,
			},
			{
				PostURN:          "urn:li:activity:7490200000000000002",
				URL:              "https://www.linkedin.com/feed/update/urn:li:activity:7490200000000000002/",
				AuthorName:       "Alberto Miorin",
				Text:             "Quick tip on self-hosting personal AI memory with Drop.",
				PublishedAt:      "2026-12-25T10:00:00Z",
				ImpressionsCount: 1000,
				ReactionsCount:   40,
				CommentsCount:    2,
				RepostsCount:     8,
				IsMine:           true,
			},
		},
		Comments: []CommentInput{
			{
				PostURN:        "urn:li:activity:7490100000000000001",
				AuthorPublicID: "commenter-1",
				AuthorName:     "Ada Lovelace",
				Text:           "Love this architecture!",
			},
			{
				PostURN:        "urn:li:activity:7490200000000000002",
				AuthorPublicID: "commenter-1",
				AuthorName:     "Ada Lovelace",
				Text:           "Comment 1 of 2",
			},
			{
				PostURN:        "urn:li:activity:7490200000000000002",
				AuthorPublicID: "commenter-2",
				AuthorName:     "Grace Hopper",
				Text:           "Comment 2 of 2",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch failed: %v", err)
	}

	// 3. Re-ingesting lower impressions must NEVER regress existing impressions_count.
	_, err = IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Posts: []PostInput{{
			PostURN:          "urn:li:activity:7490100000000000001",
			ImpressionsCount: 1200,
			IsMine:           true,
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("second IngestBatch failed: %v", err)
	}

	// 4. List my posts sorted by impressions -> 4200 first, engagement rate computed, missing_comments = 4.
	res, err := listMyPosts(app, "", "impressions", 50, 0)
	if err != nil {
		t.Fatalf("listMyPosts failed: %v", err)
	}
	items := res["items"].([]map[string]any)
	if len(items) != 2 {
		t.Fatalf("expected 2 owner posts, got %d", len(items))
	}
	if items[0]["impressions_count"] != float64(4200) {
		t.Fatalf("expected impressions 4200 (never-regress), got %v", items[0]["impressions_count"])
	}
	if items[0]["captured_comments"] != 1 || items[0]["missing_comments"] != 4 {
		t.Fatalf("expected captured=1 missing=4 on post 1, got captured=%v missing=%v", items[0]["captured_comments"], items[0]["missing_comments"])
	}
	if items[1]["missing_comments"] != 0 {
		t.Fatalf("expected missing=0 on post 2, got %v", items[1]["missing_comments"])
	}

	// 5. Sort by engagement rate -> post 2 (50/1000 = 5%) outranks post 1 (100/4200 = 2.38%).
	resEng, err := listMyPosts(app, "", "engagement", 50, 0)
	if err != nil {
		t.Fatalf("listMyPosts(engagement) failed: %v", err)
	}
	engItems := resEng["items"].([]map[string]any)
	if engItems[0]["post_urn"] != "urn:li:activity:7490200000000000002" {
		t.Fatalf("expected higher engagement post first, got %v", engItems[0]["post_urn"])
	}

	// 6. Now that analytics are fresh (<12h), creator URL is NOT queued, while own post #1 (missing 4 comments) IS queued at priority 98!
	qAfter, err := BuildEnrichmentQueue(app, ParseEnrichmentKinds("posts"), 10)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueue after ingest failed: %v", err)
	}
	if len(qAfter.Items) != 1 {
		t.Fatalf("expected 1 post needing comments, got %+v", qAfter.Items)
	}
	if qAfter.Items[0].URL != "https://www.linkedin.com/feed/update/urn:li:activity:7490100000000000001/" || qAfter.Items[0].Priority != 98 {
		t.Fatalf("expected own post #1 at priority 98, got %+v", qAfter.Items[0])
	}

	// 7. CleanPostText strips LinkedIn chrome prefixes ("Feed post", "Boost", "• You").
	if got := CleanPostText("Feed post\nEveryone asks about Drop."); got != "Everyone asks about Drop." {
		t.Fatalf("CleanPostText did not strip Feed post: %q", got)
	}
	if got := CleanPostText("Boost\n• You\nActual post body"); got != "Actual post body" {
		t.Fatalf("CleanPostText did not strip Boost/You: %q", got)
	}
}
