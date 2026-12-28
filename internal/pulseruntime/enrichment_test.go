package pulseruntime

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEnrichmentQueueEndpointAndPrioritization(t *testing.T) {
	app, mux := newTestApp(t)

	// 1. Seed mixed records across all four categories:
	// - Full profile (should NOT be queued)
	// - Connected ref profile (should be queued with priority 100)
	// - Unconnected ref profile (should be queued with priority 70)
	// - Empty conversation (should be queued with priority 90)
	// - Populated conversation (should NOT be queued)
	// - Post with comments_count > 0 and 0 stored comments (should be queued with priority 80)
	// - Notification pointing to an uncaptured post (should be queued with priority 65)
	// - Notification pointing to an external / blocked URL (should NOT be queued)
	// - Organization missing industry/tagline/website (should be queued with priority 60)
	// - Complete organization (should NOT be queued)
	_, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "mixed",
		Profiles: []ProfileInput{
			{
				PublicID:          "full-person",
				FullName:          "Full Person",
				Headline:          "Staff Engineer",
				About:             "Complete profile",
				DetailLevel:       "full",
				ExperiencesSynced: true,
			},
			{
				PublicID:    "connected-ref",
				FullName:    "Connected Ref",
				DetailLevel: "ref",
			},
			{
				PublicID:    "feed-card",
				FullName:    "Feed Card",
				DetailLevel: "card",
			},
		},
		Connections: []ConnectionInput{
			{
				ProfilePublicID: "connected-ref",
				ProfileName:     "Connected Ref",
				ConnectedAt:     "2026-12-01T10:00:00Z",
			},
		},
		Conversations: []ConversationInput{
			{
				ConversationURN:  "urn:li:msg_conversation:(urn:li:fsd_profile:ACoAA,2-emptyThread01)",
				ParticipantNames: "Connected Ref",
				LastMessageAt:    "2026-12-20T12:00:00Z",
			},
			{
				ConversationURN:  "urn:li:messagingThread:2-populatedThread02",
				ParticipantNames: "Full Person",
				LastMessageAt:    "2026-12-21T12:00:00Z",
			},
		},
		Messages: []MessageInput{
			{
				EventURN:        "urn:li:msg_message:2-msg01",
				ConversationURN: "urn:li:messagingThread:2-populatedThread02",
				SenderName:      "Full Person",
				Body:            "Hello from populated thread",
				SentAt:          "2026-12-21T12:00:00Z",
			},
		},
		Posts: []PostInput{
			{
				PostURN:       "urn:li:activity:7278000000000000001",
				Text:          "A substantive post that already has enough text but needs its comments fetched.",
				CommentsCount: 5,
				PublishedAt:   "2026-12-22T09:00:00Z",
			},
			{
				PostURN:       "urn:li:activity:7278000000000000002",
				URL:           "https://www.linkedin.com/feed/update/urn:li:activity:7278000000000000002/",
				Text:          "A complete post with zero comments that does not need revisiting at all.",
				CommentsCount: 0,
				PublishedAt:   "2026-12-22T08:00:00Z",
			},
		},
		Notifications: []NotificationInput{
			{
				NotificationURN: "urn:li:fsd_notificationCard:n1",
				Text:            "Someone commented on an unseen post",
				TargetURL:       "https://www.linkedin.com/feed/update/urn:li:activity:7278000000000000099/?lipi=secret",
				OccurredAt:      "2026-12-23T10:00:00Z",
			},
			{
				NotificationURN: "urn:li:fsd_notificationCard:n2",
				Text:            "Already rich post notification",
				TargetURL:       "https://www.linkedin.com/feed/update/urn:li:activity:7278000000000000002/?trk=abc",
				OccurredAt:      "2026-12-23T11:00:00Z",
			},
			{
				NotificationURN: "urn:li:fsd_notificationCard:n3",
				Text:            "Untrusted external link",
				TargetURL:       "https://evil.example.com/feed/update/urn:li:activity:123/",
				OccurredAt:      "2026-12-23T12:00:00Z",
			},
		},
		Organizations: []OrganizationInput{
			{
				Slug: "incomplete-org",
				Name: "Incomplete Org",
			},
			{
				Slug:     "complete-org",
				Name:     "Complete Org",
				Industry: "Software",
				Tagline:  "All fields present",
				Website:  "https://complete.example",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch seed failed: %v", err)
	}

	// 2. Unauthenticated call must be rejected.
	unauthReq := httptest.NewRequest(http.MethodGet, "/api/ingest/enrichment-queue", nil)
	unauthRec := httptest.NewRecorder()
	mux.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", unauthRec.Code)
	}

	// 3. Create valid ingest token and fetch full queue.
	plainToken, _, err := CreateIngestToken(app, "Autopilot Test")
	if err != nil {
		t.Fatalf("CreateIngestToken failed: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/ingest/enrichment-queue?limit=20", nil)
	req.Header.Set("X-Pulse-Ingest-Token", plainToken)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp EnrichmentQueueResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}

	// Expected 9 items ordered by priority:
	// 100: connected-ref profile
	//  99: creator manage-content/posts analytics refresh
	//  98: followers list refresh
	//  97: following list refresh
	//  90: 2-emptyThread01 conversation
	//  80: post 7278000000000000001
	//  70: feed-card profile
	//  65: notif post 7278000000000000099 (query stripped!)
	//  60: incomplete-org organization
	if len(resp.Items) != 9 {
		t.Fatalf("expected 9 enrichment items, got %d: %+v", len(resp.Items), resp.Items)
	}
	wantURLs := []string{
		"https://www.linkedin.com/in/connected-ref/",
		CreatorManagePostsURL,
		LinkedInFollowersURL,
		LinkedInFollowingURL,
		"https://www.linkedin.com/messaging/thread/2-emptyThread01/",
		"https://www.linkedin.com/feed/update/urn:li:activity:7278000000000000001/",
		"https://www.linkedin.com/in/feed-card/",
		"https://www.linkedin.com/feed/update/urn:li:activity:7278000000000000099/",
		"https://www.linkedin.com/company/incomplete-org/",
	}
	for i, want := range wantURLs {
		if resp.Items[i].URL != want {
			t.Errorf("item[%d]: got URL %q, want %q (all=%+v)", i, resp.Items[i].URL, want, resp.Items)
		}
	}
	if resp.Counts["profiles"] != 2 || resp.Counts["conversations"] != 1 || resp.Counts["posts"] != 3 || resp.Counts["organizations"] != 1 || resp.Counts["follows"] != 2 {
		t.Fatalf("unexpected counts: %+v", resp.Counts)
	}

	// 4. Filter by kinds=organizations,profiles&limit=2
	reqFiltered := httptest.NewRequest(http.MethodGet, "/api/ingest/enrichment-queue?kinds=organizations,profiles&limit=2", nil)
	reqFiltered.Header.Set("X-Pulse-Ingest-Token", plainToken)
	recFiltered := httptest.NewRecorder()
	mux.ServeHTTP(recFiltered, reqFiltered)
	if recFiltered.Code != http.StatusOK {
		t.Fatalf("filtered request failed: %d", recFiltered.Code)
	}
	var filteredResp EnrichmentQueueResponse
	if err := json.Unmarshal(recFiltered.Body.Bytes(), &filteredResp); err != nil {
		t.Fatalf("unmarshal filtered response failed: %v", err)
	}
	if len(filteredResp.Items) != 2 {
		t.Fatalf("expected 2 filtered items, got %d: %+v", len(filteredResp.Items), filteredResp.Items)
	}
	if filteredResp.Items[0].Kind != EnrichmentKindProfiles || filteredResp.Items[1].Kind != EnrichmentKindProfiles {
		t.Fatalf("unexpected kinds in top-2 filtered result: %+v", filteredResp.Items)
	}

	// 5. Verify response payload contains zero private PII (no names, emails, message bodies, or notes).
	rawBody := rec.Body.String()
	for _, forbidden := range []string{"Connected Ref", "Full Person", "Hello from populated thread", "Someone commented"} {
		if strings.Contains(rawBody, forbidden) {
			t.Fatalf("enrichment-queue leaked private text %q in body: %s", forbidden, rawBody)
		}
	}

	// 6. Revoked token MUST immediately return 401.
	tokens, err := ListIngestTokens(app)
	if err != nil || len(tokens) == 0 {
		t.Fatalf("ListIngestTokens failed: %v", err)
	}
	if _, err := RevokeIngestToken(app, tokens[0].ID); err != nil {
		t.Fatalf("RevokeIngestToken failed: %v", err)
	}
	revokedReq := httptest.NewRequest(http.MethodGet, "/api/ingest/enrichment-queue", nil)
	revokedReq.Header.Set("X-Pulse-Ingest-Token", plainToken)
	revokedRec := httptest.NewRecorder()
	mux.ServeHTTP(revokedRec, revokedReq)
	if revokedRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for revoked token, got %d", revokedRec.Code)
	}
}

func TestSanitizeLinkedInEnrichmentURLSecurityAndEncoding(t *testing.T) {
	// Valid canonical URLs (including percent-encoded Unicode slugs and base64 thread IDs).
	valid := []struct {
		in   string
		want string
	}{
		{
			in:   "https://www.linkedin.com/in/jos%C3%A9-p%C3%A9rez/?miniProfileUrn=123#top",
			want: "https://www.linkedin.com/in/jos%C3%A9-p%C3%A9rez/",
		},
		{
			in:   "https://www.linkedin.com/in/rodrigue-sch%C3%A4fer-98a92584/details/experience/?trk=abc",
			want: "https://www.linkedin.com/in/rodrigue-sch%C3%A4fer-98a92584/details/experience/",
		},
		{
			in:   "https://linkedin.com/messaging/thread/2-MTczNT==?trk=abc",
			want: "https://www.linkedin.com/messaging/thread/2-MTczNT==/",
		},
		{
			in:   "/feed/update/urn:li:activity:7278000000000000001/?lipi=secret",
			want: "https://www.linkedin.com/feed/update/urn:li:activity:7278000000000000001/",
		},
		{
			in:   "https://www.linkedin.com/company/pocketcontext-labs",
			want: "https://www.linkedin.com/company/pocketcontext-labs/",
		},
	}
	for _, tc := range valid {
		if got := sanitizeLinkedInEnrichmentURL(tc.in); got != tc.want {
			t.Errorf("sanitize(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	// Blocked / traversal / non-allowlisted / credentialed / empty-target URLs MUST return "".
	blocked := []string{
		"https://www.linkedin.com/in/",
		"https://www.linkedin.com/company/",
		"https://www.linkedin.com/feed/update/../../settings/",
		"https://www.linkedin.com/feed/update/..%2F..%2Fcheckpoint/",
		"https://www.linkedin.com/in/foo/../../checkpoint/challenge/",
		"https://www.linkedin.com/checkpoint/challenge/AgE",
		"https://www.linkedin.com/authwall",
		"https://www.linkedin.com/settings/privacy",
		"https://www.linkedin.com/voyager/api/me",
		"https://www.linkedin.com/flagship-web/rsc-action/foo",
		"https://www.linkedin.com/mynetwork/",
		"https://user:pass@www.linkedin.com/in/ada/",
		"https://www.linkedin.com:8443/in/ada/",
		"https://evil.example.com/in/ada/",
		"javascript:alert(1)",
	}
	for _, raw := range blocked {
		if got := sanitizeLinkedInEnrichmentURL(raw); got != "" {
			t.Errorf("sanitize(%q) = %q, want empty string", raw, got)
		}
	}
}

func TestEnrichmentQueueOpaqueACoAAIDCasePreservationAndRecovery(t *testing.T) {
	app, _ := newTestApp(t)

	// 1. Profile with mixed-case ACoAA... URL must preserve exact case (never lowercase to 404).
	// 2. Profile with already-corrupted lowercased acoaa... public_id + valid mixed-case member_urn must recover exact ACoAA... URL.
	// 3. Profile with corrupted lowercased acoaa... public_id and NO member_urn must be skipped (never 404).
	// 4. Profile with reserved slug "me" must be skipped.
	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Profiles: []ProfileInput{
			{
				ProfileURL:  "https://www.linkedin.com/in/ACoAAAEX-QUBfycQhL92htT8otkBTlnWtyNVXh4/",
				FullName:    "Mixed Case Member",
				DetailLevel: "ref",
			},
			{
				MemberURN:   "urn:li:fsd_profile:ACoAABBB111222333444555666",
				PublicID:    "acoaabbb111222333444555666",
				FullName:    "Recoverable Member",
				DetailLevel: "ref",
			},
			{
				PublicID:    "acoaaunrecoverable999888777666",
				FullName:    "Corrupted No URN",
				DetailLevel: "ref",
			},
			{
				PublicID:    "me",
				FullName:    "Reserved Slug",
				DetailLevel: "ref",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch failed: %v", err)
	}

	q, err := BuildEnrichmentQueue(app, ParseEnrichmentKinds("profiles"), 20)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueue failed: %v", err)
	}
	if len(q.Items) != 2 {
		t.Fatalf("expected 2 valid profile URLs (mixed-case + recovered), got %d: %+v", len(q.Items), q.Items)
	}
	gotURLs := map[string]bool{}
	for _, it := range q.Items {
		gotURLs[it.URL] = true
	}
	if !gotURLs["https://www.linkedin.com/in/ACoAAAEX-QUBfycQhL92htT8otkBTlnWtyNVXh4/"] {
		t.Errorf("missing preserved mixed-case ACoAA URL: %+v", q.Items)
	}
	if !gotURLs["https://www.linkedin.com/in/ACoAABBB111222333444555666/"] {
		t.Errorf("missing recovered ACoAA URL from member_urn: %+v", q.Items)
	}
}
