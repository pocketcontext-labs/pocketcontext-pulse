package pulseruntime

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTrackedPostsAudienceAndAutopilotPriority(t *testing.T) {
	app, _ := newTestApp(t)

	// 1. Track a sponsored LinkedIn /posts/...-share-<id>-... URL with tracking query params.
	rawURL := "https://www.linkedin.com/posts/self-host-n8n-for-full-data-sovereignty-share-7490336391864938496-Vq7s/?utm_source=share&utm_medium=member_desktop&rcm=ACoAAAEX"
	res, err := addTrackedPost(app, map[string]any{
		"url":             rawURL,
		"is_sponsored":    true,
		"priority_enrich": true,
	})
	if err != nil {
		t.Fatalf("addTrackedPost failed: %v", err)
	}
	tp, _ := res["tracked_post"].(map[string]any)
	post, _ := res["post"].(map[string]any)
	if tp == nil || post == nil {
		t.Fatalf("expected tracked_post and post in response: %+v", res)
	}
	wantURL := "https://www.linkedin.com/posts/self-host-n8n-for-full-data-sovereignty-share-7490336391864938496-Vq7s/"
	if tp["url"] != wantURL {
		t.Fatalf("got url %v, want %s", tp["url"], wantURL)
	}
	if tp["post_urn"] != "urn:li:share:7490336391864938496" {
		t.Fatalf("got post_urn %v, want urn:li:share:7490336391864938496", tp["post_urn"])
	}
	if tp["title"] != "Self host n8n for full data sovereignty" {
		t.Fatalf("got default title %v", tp["title"])
	}

	// 2. Before comments are captured, the tracked sponsored post should appear in enrichment-queue with priority 95
	// (right after the creator analytics URL at priority 99).
	qBefore, err := BuildEnrichmentQueue(app, ParseEnrichmentKinds("posts"), 10)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueue(posts) failed: %v", err)
	}
	foundTracked := false
	for _, it := range qBefore.Items {
		if it.URL == wantURL && it.Priority == 95 {
			foundTracked = true
			break
		}
	}
	if !foundTracked {
		t.Fatalf("expected tracked sponsored post at priority 95 in queue, got %+v", qBefore.Items)
	}

	// 3. Ingest comments captured from the page using urn:li:activity:<same snowflake> (cross-URN merge!)
	_, err = IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "feed",
		PageURL: wantURL,
		Posts: []PostInput{{
			PostURN:       "urn:li:activity:7490336391864938496",
			URL:           wantURL,
			AuthorName:    "n8n",
			Text:          "Self-host n8n for full data sovereignty and unlimited workflows.",
			CommentsCount: 42,
			IsSponsored:   true,
		}},
		Comments: []CommentInput{
			{
				PostURN:        "urn:li:activity:7490336391864938496",
				PostURL:        wantURL,
				AuthorPublicID: "happy-customer",
				AuthorName:     "Marco Rossi",
				AuthorHeadline: "CTO at CloudScale",
				Text:           "We self-host n8n on Hetzner and love it!",
				ReactionsCount: 5,
			},
			{
				PostURN:        "urn:li:activity:7490336391864938496",
				PostURL:        wantURL,
				AuthorPublicID: "rival-founder",
				AuthorName:     "Elena Verdi",
				AuthorHeadline: "Founder at FlowRival",
				Text:           "Interesting, we built a lightweight alternative in Go.",
				ReactionsCount: 2,
			},
		},
		Profiles: []ProfileInput{{
			PublicID:    "regular-conn",
			FullName:    "Regular Connection",
			DetailLevel: "ref",
		}},
		Connections: []ConnectionInput{{
			ProfilePublicID: "regular-conn",
			ProfileName:     "Regular Connection",
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch comments failed: %v", err)
	}

	// 4. Verify tracked post audience lists both commenters linked to the SAME tracked post ID!
	detail, err := getTrackedPostAudience(app, tp["id"].(string), "")
	if err != nil {
		t.Fatalf("getTrackedPostAudience failed: %v", err)
	}
	audience, _ := detail["audience"].([]map[string]any)
	if len(audience) != 2 {
		t.Fatalf("expected 2 commenters in audience, got %d (%+v)", len(audience), detail)
	}
	postDetail, _ := detail["post"].(map[string]any)
	if postDetail["author_name"] != "n8n" || postDetail["comments_count"] != float64(42) {
		t.Fatalf("expected post merged with captured text/author/counts, got %+v", postDetail)
	}

	// 5. Verify tracked_post.list reports captured comments and unique commenters.
	listed, err := listTrackedPosts(app, "", 20, 0)
	if err != nil {
		t.Fatalf("listTrackedPosts failed: %v", err)
	}
	if len(listed) != 1 {
		t.Fatalf("expected 1 tracked post, got %d", len(listed))
	}
	if listed[0]["captured_comments"] != 2 || listed[0]["unique_commenters"] != 2 {
		t.Fatalf("unexpected tracked post list counts: %+v", listed[0])
	}

	// 6. Verify tracked-post commenters outrank regular connections (priority 110 > 100) in Autopilot queue!
	qProfiles, err := BuildEnrichmentQueue(app, ParseEnrichmentKinds("profiles"), 10)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueue(profiles) failed: %v", err)
	}
	if len(qProfiles.Items) < 3 {
		t.Fatalf("expected at least 3 profile enrichment items, got %+v", qProfiles.Items)
	}
	if qProfiles.Items[0].Priority != 110 || qProfiles.Items[1].Priority != 110 {
		t.Fatalf("expected top 2 profile enrichments to be tracked-post commenters (priority 110), got %+v", qProfiles.Items)
	}
	if qProfiles.Items[2].Priority != 100 {
		t.Fatalf("expected 3rd profile enrichment to be regular connection (priority 100), got %+v", qProfiles.Items)
	}

	// 7. Removing tracked_post is non-destructive (captured comments remain in DB).
	if _, err := deleteTrackedPost(app, map[string]any{"id": tp["id"].(string)}); err != nil {
		t.Fatalf("deleteTrackedPost failed: %v", err)
	}
	remComments, err := app.CountRecords("comments")
	if err != nil || remComments != 2 {
		t.Fatalf("expected 2 comments preserved after untracking post, got %d (err=%v)", remComments, err)
	}
}

func TestIngestTrackPostEndpointAuthAndMinimalResponse(t *testing.T) {
	app, mux := newTestApp(t)

	body := []byte(`{"url":"https://www.linkedin.com/posts/self-host-n8n-for-full-data-sovereignty-share-7490336391864938496-Vq7s/?utm_source=share","is_sponsored":true,"priority_enrich":true}`)

	// 1. Unauthenticated request -> 401.
	reqNoAuth := httptest.NewRequest(http.MethodPost, "/api/ingest/track-post", bytes.NewReader(body))
	recNoAuth := httptest.NewRecorder()
	mux.ServeHTTP(recNoAuth, reqNoAuth)
	if recNoAuth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", recNoAuth.Code)
	}

	// 2. Valid ingest token -> 200 with minimal non-PII response.
	plainToken, meta, err := CreateIngestToken(app, "Extension Track Test")
	if err != nil {
		t.Fatalf("CreateIngestToken failed: %v", err)
	}
	reqOK := httptest.NewRequest(http.MethodPost, "/api/ingest/track-post", bytes.NewReader(body))
	reqOK.Header.Set("Content-Type", "application/json")
	reqOK.Header.Set("X-Pulse-Ingest-Token", plainToken)
	recOK := httptest.NewRecorder()
	mux.ServeHTTP(recOK, reqOK)
	if recOK.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", recOK.Code, recOK.Body.String())
	}
	var resp map[string]any
	if err := json.Unmarshal(recOK.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}
	if resp["ok"] != true || resp["id"] == "" || resp["post_id"] == "" {
		t.Fatalf("unexpected response: %+v", resp)
	}
	if strings.Contains(recOK.Body.String(), "audience") || strings.Contains(recOK.Body.String(), "comments") {
		t.Fatalf("track-post endpoint must return minimal metadata only, got: %s", recOK.Body.String())
	}

	// 3. Invalid external URL -> 400.
	reqBad := httptest.NewRequest(http.MethodPost, "/api/ingest/track-post", bytes.NewReader([]byte(`{"url":"https://evil.example/posts/123"}`)))
	reqBad.Header.Set("Content-Type", "application/json")
	reqBad.Header.Set("X-Pulse-Ingest-Token", plainToken)
	recBad := httptest.NewRecorder()
	mux.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for non-LinkedIn URL, got %d", recBad.Code)
	}

	// 4. Revoked token -> 401.
	if _, err := RevokeIngestToken(app, meta.ID); err != nil {
		t.Fatalf("RevokeIngestToken failed: %v", err)
	}
	reqRevoked := httptest.NewRequest(http.MethodPost, "/api/ingest/track-post", bytes.NewReader(body))
	reqRevoked.Header.Set("Content-Type", "application/json")
	reqRevoked.Header.Set("X-Pulse-Ingest-Token", plainToken)
	recRevoked := httptest.NewRecorder()
	mux.ServeHTTP(recRevoked, reqRevoked)
	if recRevoked.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for revoked token, got %d", recRevoked.Code)
	}
}
