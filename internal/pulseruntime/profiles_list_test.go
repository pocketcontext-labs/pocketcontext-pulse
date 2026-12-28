package pulseruntime

import (
	"strings"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

func TestProfileListEnrichedSortingAndFiltering(t *testing.T) {
	app, _ := newTestApp(t)

	_, err := IngestBatch(app, IngestBatchRequest{
		Source:     "extension",
		ObservedAt: "2026-12-20T10:00:00Z",
		Profiles: []ProfileInput{
			{
				PublicID:      "ada-lovelace",
				FullName:      "Ada Lovelace",
				Headline:      "Principal Systems Architect",
				FollowerCount: 5000,
				AvatarURL:     "https://media.licdn.com/dms/image/ada.jpg",
				DetailLevel:   "full",
			},
			{
				PublicID:      "grace-hopper",
				FullName:      "Grace Hopper",
				Headline:      "Rear Admiral & Compiler Pioneer",
				FollowerCount: 12000,
				DetailLevel:   "card",
			},
			{
				MemberURN:   "urn:li:fsd_profile:ACoAAUNNAMED111",
				DetailLevel: "ref",
			},
		},
		Messages: []MessageInput{
			{
				EventURN:        "urn:li:msg_message:m1",
				ConversationURN: "urn:li:messagingThread:2-conv1",
				SenderPublicID:  "ada-lovelace",
				SenderName:      "Ada Lovelace",
				Body:            "Let's meet next week!",
				SentAt:          "2026-12-26T15:00:00Z",
			},
		},
		Comments: []CommentInput{
			{
				PostURN:        "urn:li:activity:7490100000000000001",
				AuthorPublicID: "grace-hopper",
				AuthorName:     "Grace Hopper",
				Text:           "Great post!",
				PublishedAt:    "2026-12-27T11:00:00Z",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch failed: %v", err)
	}

	// 1. Sort by last_message -> Ada first (sent message 2026-12-26).
	resMsg, err := listProfilesEnriched(app, map[string]any{"sort": "last_message", "only_named": true}, 50, 0)
	if err != nil {
		t.Fatalf("listProfilesEnriched(last_message) failed: %v", err)
	}
	itemsMsg := resMsg["items"].([]enrichedProfileRow)
	if len(itemsMsg) != 2 {
		t.Fatalf("expected 2 named profiles, got %d", len(itemsMsg))
	}
	if itemsMsg[0].PublicID != "ada-lovelace" || itemsMsg[0].MessagesCount != 1 {
		t.Fatalf("expected ada-lovelace first by last_message, got %+v", itemsMsg[0])
	}

	// 2. Sort by last_engagement -> Grace first (commented 2026-12-27 > Ada's 2026-12-26 message).
	resEng, err := listProfilesEnriched(app, map[string]any{"sort": "last_engagement", "only_named": true}, 50, 0)
	if err != nil {
		t.Fatalf("listProfilesEnriched(last_engagement) failed: %v", err)
	}
	itemsEng := resEng["items"].([]enrichedProfileRow)
	if itemsEng[0].PublicID != "grace-hopper" {
		t.Fatalf("expected grace-hopper first by last_engagement, got %+v", itemsEng[0])
	}

	// 3. Filter has_messages=true -> only Ada.
	resOnlyMsg, err := listProfilesEnriched(app, map[string]any{"has_messages": true}, 50, 0)
	if err != nil {
		t.Fatalf("listProfilesEnriched(has_messages) failed: %v", err)
	}
	itemsOnlyMsg := resOnlyMsg["items"].([]enrichedProfileRow)
	if len(itemsOnlyMsg) != 1 || itemsOnlyMsg[0].PublicID != "ada-lovelace" {
		t.Fatalf("expected only ada-lovelace with has_messages=true, got %+v", itemsOnlyMsg)
	}
}

func TestProfileAvatarDataValidationAndIngest(t *testing.T) {
	app, _ := newTestApp(t)

	// Minimal valid base64 payload (>= 24 decoded bytes) with image/webp prefix.
	validWebP := "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="
	if SanitizeAvatarDataURI(validWebP) == "" {
		t.Fatalf("expected valid webp data URI to pass")
	}
	// SVG MUST be rejected (XSS prevention).
	if SanitizeAvatarDataURI("data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+") != "" {
		t.Fatalf("expected SVG data URI to be rejected")
	}
	// Malformed base64 MUST be rejected.
	if SanitizeAvatarDataURI("data:image/png;base64,not-valid-base64!!!") != "" {
		t.Fatalf("expected malformed base64 to be rejected")
	}

	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Profiles: []ProfileInput{{
			PublicID:    "avatar-person",
			FullName:    "Avatar Person",
			AvatarData:  validWebP,
			DetailLevel: "full",
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch with avatar_data failed: %v", err)
	}

	res, err := listProfilesEnriched(app, map[string]any{"query": "avatar-person"}, 10, 0)
	if err != nil {
		t.Fatalf("listProfilesEnriched failed: %v", err)
	}
	items := res["items"].([]enrichedProfileRow)
	if len(items) != 1 || items[0].AvatarData != validWebP {
		t.Fatalf("expected stored avatar_data returned by profile.list, got %+v", items)
	}

	// PocketBase's default TextField Max is 5000 chars; verify >10k avatar_data
	// and >8k post/message/about text persist cleanly without HTTP 500.
	bigAvatar := "data:image/webp;base64," + strings.Repeat("A", 12000)
	longText := strings.Repeat("Long LinkedIn content line. ", 300) // ~8400 chars
	if _, err := IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Profiles: []ProfileInput{{
			PublicID:    "large-avatar-person",
			FullName:    "Large Avatar Person",
			About:       longText,
			AvatarData:  bigAvatar,
			DetailLevel: "full",
		}},
		Posts: []PostInput{{
			PostURN:        "urn:li:activity:9999999999999999991",
			AuthorPublicID: "large-avatar-person",
			AuthorName:     "Large Avatar Person",
			Text:           longText,
		}},
		Messages: []MessageInput{{
			ConversationURN: "2-large-body-thread",
			EventURN:        "urn:li:msg_message:large-body-1",
			SenderPublicID:  "large-avatar-person",
			SenderName:      "Large Avatar Person",
			Body:            longText,
			SentAt:          "2026-12-27T20:00:00Z",
		}},
	}, "extension"); err != nil {
		t.Fatalf("IngestBatch with >5000 char avatar_data/about/post/message failed: %v", err)
	}
	resBig, err := listProfilesEnriched(app, map[string]any{"query": "large-avatar-person"}, 10, 0)
	if err != nil {
		t.Fatalf("listProfilesEnriched for large avatar failed: %v", err)
	}
	bigItems := resBig["items"].([]enrichedProfileRow)
	if len(bigItems) != 1 || bigItems[0].AvatarData != bigAvatar {
		t.Fatalf("expected large avatar_data persisted, got len=%d avatarLen=%d", len(bigItems), func() int {
			if len(bigItems) == 0 {
				return 0
			}
			return len(bigItems[0].AvatarData)
		}())
	}
}

func TestProfilesFTSTypeaheadAndPaginationScale(t *testing.T) {
	app, _ := newTestApp(t)

	_, err := IngestBatch(app, IngestBatchRequest{
		Source:     "extension",
		ObservedAt: "2026-12-27T10:00:00Z",
		Profiles: []ProfileInput{
			{
				PublicID:       "rodrigue-schaefer",
				FullName:       "Rodrigue Schäfer",
				Headline:       "SVPE | CTO | Building Scalable Engineering Orgs",
				CurrentCompany: "Delivery Hero",
				Location:       "Berlin Metropolitan Area",
				DetailLevel:    "full",
			},
			{
				PublicID:       "christoph-gerber",
				FullName:       "Christoph Gerber",
				Headline:       "CEO @ Talon.One, Founder @ Lieferando.de",
				CurrentCompany: "Talon.One",
				Location:       "Berlin Metropolitan Area",
				DetailLevel:    "full",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch seed failed: %v", err)
	}

	// Diacritic-insensitive prefix typeahead: "schaf" must find "Rodrigue Schäfer".
	sugg, err := suggestProfiles(app, "schaf", 8)
	if err != nil {
		t.Fatalf("suggestProfiles failed: %v", err)
	}
	suggItems := sugg["items"].([]profileSuggestRow)
	if len(suggItems) != 1 || suggItems[0].PublicID != "rodrigue-schaefer" {
		t.Fatalf("expected rodrigue-schaefer for prefix 'schaf', got %+v", suggItems)
	}

	// Multi-token + punctuation safety (must never throw FTS5 syntax error).
	if _, err := listProfilesEnriched(app, map[string]any{"query": `C++ OR "talon" -foo`}, 20, 0); err != nil {
		t.Fatalf("punctuation query should not fail FTS5: %v", err)
	}

	// Multi-word across name + company.
	resMulti, err := listProfilesEnriched(app, map[string]any{"query": "christoph talon"}, 20, 0)
	if err != nil {
		t.Fatalf("multi-word FTS query failed: %v", err)
	}
	multiItems := resMulti["items"].([]enrichedProfileRow)
	if len(multiItems) != 1 || multiItems[0].PublicID != "christoph-gerber" {
		t.Fatalf("expected christoph-gerber for 'christoph talon', got %+v", multiItems)
	}

	// Verify pagination bounds with 120 synthetic profiles.
	bulk := make([]ProfileInput, 0, 120)
	for i := 0; i < 120; i++ {
		slug := "bench-user-" + ShortHash("bench", string(rune(i+33)), string(rune((i/50)+65)))
		bulk = append(bulk, ProfileInput{
			PublicID:       slug,
			FullName:       "Bench Person " + slug,
			Headline:       "Distributed Systems Engineer",
			CurrentCompany: "Acme Cloud",
			DetailLevel:    "card",
		})
	}
	if _, err := IngestBatch(app, IngestBatchRequest{Source: "extension", Profiles: bulk}, "extension"); err != nil {
		t.Fatalf("bulk IngestBatch failed: %v", err)
	}
	page1, err := listProfilesEnriched(app, map[string]any{"sort": "name"}, 48, 0)
	if err != nil {
		t.Fatalf("page1 failed: %v", err)
	}
	if page1["has_more"] != true || page1["total"] != 122 || len(page1["items"].([]enrichedProfileRow)) != 48 {
		t.Fatalf("unexpected page1 metadata: total=%v has_more=%v len=%d", page1["total"], page1["has_more"], len(page1["items"].([]enrichedProfileRow)))
	}
	page3, err := listProfilesEnriched(app, map[string]any{"sort": "name"}, 48, 96)
	if err != nil {
		t.Fatalf("page3 failed: %v", err)
	}
	if page3["has_more"] != false || len(page3["items"].([]enrichedProfileRow)) != 26 {
		t.Fatalf("unexpected page3 metadata: total=%v has_more=%v len=%d", page3["total"], page3["has_more"], len(page3["items"].([]enrichedProfileRow)))
	}
}

func TestConnectionsEnrichedListAndTypeahead(t *testing.T) {
	app, _ := newTestApp(t)

	_, err := IngestBatch(app, IngestBatchRequest{
		Source:     "extension",
		ObservedAt: "2026-12-27T10:00:00Z",
		Connections: []ConnectionInput{
			{
				ProfilePublicID: "umar-javed",
				ProfileName:     "Umar Javed",
				Headline:        "AI Engineer • AI Agents & RAG • Full-Stack Engineering",
				CurrentCompany:  "Yara International",
				ConnectedAt:     "2026-12-27T00:00:00Z",
				Source:          "extension",
			},
			{
				ProfilePublicID: "suren-kotian",
				ProfileName:     "Suren Kotian",
				Headline:        "AI Engineer | Shipping LLM systems in production",
				Email:           "suren@example.com",
				ConnectedAt:     "2026-12-25T00:00:00Z",
				Source:          "csv_import",
			},
		},
		Messages: []MessageInput{
			{
				EventURN:        "urn:li:msg_message:conn_m1",
				ConversationURN: "urn:li:messagingThread:2-conn1",
				SenderPublicID:  "suren-kotian",
				SenderName:      "Suren Kotian",
				Body:            "Want a quick look?",
				SentAt:          "2026-12-27T14:38:00Z",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch connections failed: %v", err)
	}

	// Default sort (connected_at DESC): Umar first, then Suren.
	res, err := listConnectionsEnriched(app, map[string]any{}, 48, 0)
	if err != nil {
		t.Fatalf("listConnectionsEnriched failed: %v", err)
	}
	items := res["items"].([]enrichedConnectionRow)
	if len(items) != 2 || items[0].PublicID != "umar-javed" || items[1].PublicID != "suren-kotian" {
		t.Fatalf("unexpected default order: %+v", items)
	}
	if items[1].MessagesCount != 1 || items[1].Email != "suren@example.com" {
		t.Fatalf("expected enriched message count & email on connection row, got %+v", items[1])
	}
	if items[1].LatestConversationID == "" {
		t.Fatalf("expected direct latest_conversation_id on messaged connection row, got empty: %+v", items[1])
	}
	if profRes, err := listProfilesEnriched(app, map[string]any{"query": "suren"}, 10, 0); err != nil {
		t.Fatalf("listProfilesEnriched(suren) failed: %v", err)
	} else {
		pItems := profRes["items"].([]enrichedProfileRow)
		if len(pItems) != 1 || pItems[0].LatestConversationID != items[1].LatestConversationID {
			t.Fatalf("expected matching latest_conversation_id on profile row, got %+v", pItems)
		}
	}

	// Filter has_email=true -> only Suren.
	resEmail, err := listConnectionsEnriched(app, map[string]any{"has_email": true}, 48, 0)
	if err != nil {
		t.Fatalf("listConnectionsEnriched(has_email) failed: %v", err)
	}
	emailItems := resEmail["items"].([]enrichedConnectionRow)
	if len(emailItems) != 1 || emailItems[0].PublicID != "suren-kotian" {
		t.Fatalf("expected only suren-kotian with has_email, got %+v", emailItems)
	}

	// Typeahead over connected profiles only.
	sugg, err := suggestConnections(app, "yara", 8)
	if err != nil {
		t.Fatalf("suggestConnections failed: %v", err)
	}
	suggItems := sugg["items"].([]profileSuggestRow)
	if len(suggItems) != 1 || suggItems[0].PublicID != "umar-javed" {
		t.Fatalf("expected umar-javed for connection typeahead 'yara', got %+v", suggItems)
	}

	// Orphaned connection (profile_id not present in profiles) must still appear via LEFT JOIN.
	connCol, err := app.FindCollectionByNameOrId("connections")
	if err != nil {
		t.Fatalf("find connections collection: %v", err)
	}
	orphan := core.NewRecord(connCol)
	orphan.Set("natural_key", "conn:orphan_profile_id")
	orphan.Set("profile_id", "orphan_profile_id")
	orphan.Set("source", "extension")
	orphan.Set("status", "connected")
	orphan.Set("connected_at", "2026-12-20T00:00:00Z")
	if err := app.Save(orphan); err != nil {
		t.Fatalf("save orphan connection: %v", err)
	}
	resWithOrphan, err := listConnectionsEnriched(app, map[string]any{}, 48, 0)
	if err != nil {
		t.Fatalf("listConnectionsEnriched with orphan failed: %v", err)
	}
	if resWithOrphan["total"] != 3 {
		t.Fatalf("expected 3 connections including orphan via LEFT JOIN, got total=%v", resWithOrphan["total"])
	}
}

func TestFollowsIngestListTypeaheadAndEnrichmentQueue(t *testing.T) {
	app, _ := newTestApp(t)

	// Fresh DB should queue both Followers and Following pages in enrichment queue.
	qBefore, err := BuildEnrichmentQueue(app, ParseEnrichmentKinds("follows"), 10)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueue(follows) failed: %v", err)
	}
	if len(qBefore.Items) != 2 || qBefore.Counts["follows"] != 2 {
		t.Fatalf("expected 2 follow pages queued before sync, got %+v", qBefore)
	}

	_, err = IngestBatch(app, IngestBatchRequest{
		Source:     "extension",
		ObservedAt: "2026-12-27T18:00:00Z",
		Connections: []ConnectionInput{
			{
				ProfilePublicID: "umar-javed",
				ProfileName:     "Umar Javed",
				Headline:        "AI Engineer • AI Agents & RAG",
				ConnectedAt:     "2026-12-27T00:00:00Z",
				Source:          "extension",
			},
		},
		Follows: []FollowInput{
			{
				Direction:       "follower",
				ProfilePublicID: "umar-javed",
				ProfileName:     "Umar Javed",
				Headline:        "AI Engineer • AI Agents & RAG",
				IsMutual:        true,
			},
			{
				Direction:       "follower",
				ProfilePublicID: "david-prado",
				ProfileName:     "David Prado",
				Headline:        "Founder, Emotion Media | Co-built a $5.3M e-com brand",
				CurrentCompany:  "Emotion Media",
				IsMutual:        false,
			},
			{
				Direction:       "following",
				ProfilePublicID: "kristine-turner",
				ProfileName:     "Kristine Turner",
				Headline:        "Founder | Visibility OS | Creative Director at DMME Voice",
				CurrentCompany:  "DMME Voice",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch follows failed: %v", err)
	}

	// Followers list: 2 total, 1 connected, 1 not connected, 1 mutual.
	flRes, err := listFollowsEnriched(app, map[string]any{"direction": "follower"}, 48, 0)
	if err != nil {
		t.Fatalf("listFollowsEnriched(follower) failed: %v", err)
	}
	flItems := flRes["items"].([]enrichedFollowRow)
	if len(flItems) != 2 {
		t.Fatalf("expected 2 followers, got %d", len(flItems))
	}

	// Filter followers who are NOT connected -> only David Prado.
	notConn, err := listFollowsEnriched(app, map[string]any{"direction": "follower", "connected_filter": "not_connected"}, 48, 0)
	if err != nil {
		t.Fatalf("listFollowsEnriched(not_connected) failed: %v", err)
	}
	ncItems := notConn["items"].([]enrichedFollowRow)
	if len(ncItems) != 1 || ncItems[0].PublicID != "david-prado" {
		t.Fatalf("expected only david-prado in not_connected followers, got %+v", ncItems)
	}

	// Following list + FTS5 typeahead -> Kristine Turner.
	sugg, err := suggestFollows(app, "following", "krist", 8)
	if err != nil {
		t.Fatalf("suggestFollows failed: %v", err)
	}
	suggItems := sugg["items"].([]profileSuggestRow)
	if len(suggItems) != 1 || suggItems[0].PublicID != "kristine-turner" {
		t.Fatalf("expected kristine-turner for following typeahead 'krist', got %+v", suggItems)
	}

	// Verify URL allowlist accepts both canonical follow URLs.
	if sanitizeLinkedInEnrichmentURL(LinkedInFollowersURL) != LinkedInFollowersURL {
		t.Fatalf("followers URL must be allowed")
	}
	if sanitizeLinkedInEnrichmentURL(LinkedInFollowingURL) != LinkedInFollowingURL {
		t.Fatalf("following URL must be allowed")
	}
}

func TestRepairCorruptedLowercaseProfileURLs(t *testing.T) {
	app, _ := newTestApp(t)

	// Simulate an older DB record saved with a lowercased opaque member ID (404 on LinkedIn)
	// alongside its exact-case member_urn.
	col, err := app.FindCollectionByNameOrId("profiles")
	if err != nil {
		t.Fatalf("find profiles collection: %v", err)
	}
	rec := core.NewRecord(col)
	natKey := "urn:li:fsd_profile:ACoAABhvntObALbgOu2GcSVkGyfqNo41o9ynBok"
	rec.Id = RecordID("profiles", natKey)
	rec.Set("natural_key", natKey)
	rec.Set("member_urn", "urn:li:fsd_profile:ACoAABhvntObALbgOu2GcSVkGyfqNo41o9ynBok")
	rec.Set("public_id", "acoaabhvntobalbgou2gcsvkgyfqno41o9ynbok")
	rec.Set("profile_url", "https://www.linkedin.com/in/acoaabhvntobalbgou2gcsvkgyfqno41o9ynbok/")
	rec.Set("full_name", "Rodrigue Schäfer")
	rec.Set("detail_level", "card")
	if err := app.Save(rec); err != nil {
		t.Fatalf("save corrupted record: %v", err)
	}

	// Run repair migration: should recover exact-case ACoAAB... from member_urn!
	if err := migrate1810900500RepairProfileURLs(app); err != nil {
		t.Fatalf("migrate1810900500RepairProfileURLs: %v", err)
	}
	reloaded, err := app.FindRecordById("profiles", rec.Id)
	if err != nil {
		t.Fatalf("reload profile: %v", err)
	}
	wantExact := "https://www.linkedin.com/in/ACoAABhvntObALbgOu2GcSVkGyfqNo41o9ynBok/"
	if reloaded.GetString("profile_url") != wantExact {
		t.Fatalf("expected repaired exact-case URL %q, got %q", wantExact, reloaded.GetString("profile_url"))
	}

	// Subsequent ingest with vanity slug must upgrade opaque ID -> human vanity slug.
	_, err = IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Profiles: []ProfileInput{{
			MemberURN:  "urn:li:fsd_profile:ACoAABhvntObALbgOu2GcSVkGyfqNo41o9ynBok",
			PublicID:   "rodrigue-schaefer",
			ProfileURL: "https://www.linkedin.com/in/rodrigue-schaefer/",
			FullName:   "Rodrigue Schäfer",
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch vanity upgrade: %v", err)
	}
	upgraded, err := app.FindRecordById("profiles", rec.Id)
	if err != nil {
		t.Fatalf("reload upgraded profile: %v", err)
	}
	if upgraded.GetString("profile_url") != "https://www.linkedin.com/in/rodrigue-schaefer/" {
		t.Fatalf("expected vanity URL upgrade, got %q", upgraded.GetString("profile_url"))
	}
}

func TestNotificationsEnrichedAvatarAndActorInference(t *testing.T) {
	app, _ := newTestApp(t)

	validWebP := "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="
	_, err := IngestBatch(app, IngestBatchRequest{
		Source:     "extension",
		ObservedAt: "2026-12-27T21:00:00Z",
		Profiles: []ProfileInput{
			{
				PublicID:    "nate-herk",
				FullName:    "Nate Herk",
				Headline:    "Scale Without Increasing Headcount",
				AvatarData:  validWebP,
				DetailLevel: "full",
			},
			{
				PublicID:    "christoph-klink",
				FullName:    "Christoph Klink",
				Headline:    "GP at Antler",
				AvatarData:  validWebP,
				DetailLevel: "full",
			},
		},
		Notifications: []NotificationInput{
			{
				Kind:       "card",
				Text:       "You recently followed Nate Herk. See their trending post: I Had Opus 5.6 Work for 3 Days Straight",
				TargetURL:  "https://www.linkedin.com/feed/update/urn:li:activity:7490100000000000101/",
				OccurredAt: "2026-12-27T20:00:00Z",
			},
			{
				Kind:       "card",
				Text:       "Christoph Klink's connection is hiring for a Founder's Associate at Campus To Capital. Explore jobs in your network.",
				TargetURL:  "https://www.linkedin.com/jobs/search-results/?keywords=Founder",
				OccurredAt: "2026-12-27T19:00:00Z",
			},
			{
				Kind:       "card",
				Text:       "Your post got 208 impressions and drove 1 profile viewer. View your analytics.",
				TargetURL:  "https://www.linkedin.com/analytics/post-summary/urn:li:activity:7490100000000000102/",
				OccurredAt: "2026-12-27T18:00:00Z",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch notifications failed: %v", err)
	}

	res, err := listNotificationsEnriched(app, map[string]any{}, 50, 0)
	if err != nil {
		t.Fatalf("listNotificationsEnriched failed: %v", err)
	}
	items := res["items"].([]enrichedNotificationRow)
	if len(items) != 3 {
		t.Fatalf("expected 3 notifications, got %d", len(items))
	}
	if items[0].ActorName != "Nate Herk" || items[0].ActorAvatarData != validWebP || items[0].ActorProfileID == "" {
		t.Fatalf("expected Nate Herk avatar & profile link on followed notif, got %+v", items[0])
	}
	if items[1].ActorName != "Christoph Klink" || items[1].ActorAvatarData != validWebP || items[1].ActorProfileID == "" {
		t.Fatalf("expected Christoph Klink avatar & profile link on jobs notif, got %+v", items[1])
	}
	if items[2].ActorName != "" || items[2].ActorAvatarData != "" {
		t.Fatalf("expected analytics notification to have no fake person actor, got %+v", items[2])
	}
}

func TestRepairPostAuthorMismatchHeadlineAndLeakedComments(t *testing.T) {
	app, _ := newTestApp(t)

	albertoAvatar := "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="
	surenAvatar := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	_, err := IngestBatch(app, IngestBatchRequest{
		Source:     "extension",
		ObservedAt: "2026-12-27T21:00:00Z",
		Profiles: []ProfileInput{
			{
				PublicID:    "albertomiorin",
				FullName:    "Alberto Miorin",
				Headline:    "Founder at PocketContext | Stop wiring n8n — plain-English AI automations",
				AvatarData:  albertoAvatar,
				DetailLevel: "full",
			},
			{
				PublicID:    "suren-kotian",
				FullName:    "Suren Kotian",
				Headline:    "AI Engineer | Shipping LLM systems in production | withprune.com",
				AvatarData:  surenAvatar,
				DetailLevel: "full",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("seed profiles: %v", err)
	}

	surenRec, err := app.FindFirstRecordByFilter("profiles", "public_id = 'suren-kotian'")
	if err != nil || surenRec == nil {
		t.Fatalf("find suren profile: %v", err)
	}
	albertoRec, err := app.FindFirstRecordByFilter("profiles", "public_id = 'albertomiorin'")
	if err != nil || albertoRec == nil {
		t.Fatalf("find alberto profile: %v", err)
	}

	// Simulate the corrupted post: Alberto's name + URL, but Suren's author_profile_id,
	// Alberto's headline leaked into line 0, and Suren's comment leaked after "Most recent".
	postCol, err := app.FindCollectionByNameOrId("posts")
	if err != nil {
		t.Fatalf("find posts col: %v", err)
	}
	pRec := core.NewRecord(postCol)
	pRec.Set("natural_key", "urn:li:activity:7542203988881096704")
	pRec.Set("post_urn", "urn:li:activity:7542203988881096704")
	pRec.Set("author_profile_id", surenRec.Id)
	pRec.Set("author_name", "Alberto Miorin")
	pRec.Set("url", "https://www.linkedin.com/feed/update/urn:li:activity:7542203988881096704/")
	pRec.Set("text", "Founder at PocketContext | Stop wiring n8n — plain-English AI automations & MIT open-source business apps | Building solo with an AI crew | Ex-Director @ OneFootball\nIf you spent the last year learning n8n, Make, or Zapier, your skills didn't just become obsolete.\nLink + live walkthrough in the first comment\nMost recent\nSuren Kotian Verified Profile 1st\nThe trusting it at 2 a.m. point is spot on")
	if err := app.Save(pRec); err != nil {
		t.Fatalf("save corrupted post: %v", err)
	}

	tpCol, err := app.FindCollectionByNameOrId("tracked_posts")
	if err != nil {
		t.Fatalf("find tracked_posts col: %v", err)
	}
	tpRec := core.NewRecord(tpCol)
	tpRec.Set("natural_key", "tp:"+pRec.Id)
	tpRec.Set("post_id", pRec.Id)
	tpRec.Set("post_urn", "urn:li:activity:7542203988881096704")
	tpRec.Set("url", "https://www.linkedin.com/feed/update/urn:li:activity:7542203988881096704/")
	tpRec.Set("title", "Founder at PocketContext | Stop wiring n8n | Building solo")
	tpRec.Set("status", "active")
	if err := app.Save(tpRec); err != nil {
		t.Fatalf("save tracked post: %v", err)
	}

	// Run repair migration and verify healing!
	if err := migrate1810900900RepairPostAuthorsAndText(app); err != nil {
		t.Fatalf("migrate1810900900RepairPostAuthorsAndText: %v", err)
	}

	healed, err := app.FindRecordById("posts", pRec.Id)
	if err != nil {
		t.Fatalf("reload healed post: %v", err)
	}
	if healed.GetString("author_profile_id") != albertoRec.Id {
		t.Fatalf("expected author_profile_id healed to Alberto (%s), got %s", albertoRec.Id, healed.GetString("author_profile_id"))
	}
	enriched := enrichPostMapWithAuthor(app, healed)
	if enriched["author_avatar_data"] != albertoAvatar {
		t.Fatalf("expected Alberto avatar, got %v", enriched["author_avatar_data"])
	}
	if !strings.Contains(enriched["author_headline"].(string), "Founder at PocketContext") {
		t.Fatalf("expected Alberto headline, got %v", enriched["author_headline"])
	}
	body := enriched["text"].(string)
	if strings.Contains(body, "Founder at PocketContext") || strings.Contains(body, "Most recent") || strings.Contains(body, "Suren Kotian") {
		t.Fatalf("expected clean body without headline or leaked comments, got: %q", body)
	}
	if !strings.HasPrefix(body, "If you spent the last year learning n8n") {
		t.Fatalf("expected post body to start cleanly, got: %q", body)
	}

	// Verify listTrackedPosts returns Alberto's avatar and cleaned title!
	listed, err := listTrackedPosts(app, "", 20, 0)
	if err != nil || len(listed) != 1 {
		t.Fatalf("listTrackedPosts failed: len=%d err=%v", len(listed), err)
	}
	if listed[0]["author_avatar_data"] != albertoAvatar {
		t.Fatalf("expected tracked post list to include author_avatar_data")
	}
	if !strings.HasPrefix(listed[0]["title"].(string), "If you spent the last year learning n8n") {
		t.Fatalf("expected healed tracked post title, got: %q", listed[0]["title"])
	}

	// Verify 1st-degree visited profile automatically creates a connections row (e.g. Rodrigue Schäfer).
	_, err = IngestBatch(app, IngestBatchRequest{
		Source:     "extension",
		ObservedAt: "2026-12-27T21:42:00Z",
		Profiles: []ProfileInput{{
			PublicID:         "rodrigue-schäfer-98a92584",
			FullName:         "Rodrigue Schäfer",
			Headline:         "SVPE | CTO | Building Scalable Engineering Orgs",
			ConnectionDegree: "1st",
			DetailLevel:      "full",
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch 1st-degree profile failed: %v", err)
	}
	connRes, err := listConnectionsEnriched(app, map[string]any{"query": "rodrigue"}, 20, 0)
	if err != nil {
		t.Fatalf("listConnectionsEnriched(rodrigue) failed: %v", err)
	}
	connItems := connRes["items"].([]enrichedConnectionRow)
	if len(connItems) != 1 || connItems[0].FullName != "Rodrigue Schäfer" {
		t.Fatalf("expected Rodrigue Schäfer auto-added to connections, got %+v", connItems)
	}

	// Verify polluted "Premium" third-party post is cleaned & excluded from My Posts.
	premPost := core.NewRecord(postCol)
	premPost.Set("natural_key", "urn:li:activity:7542203999999999999")
	premPost.Set("post_urn", "urn:li:activity:7542203999999999999")
	premPost.Set("author_name", "Premium")
	premPost.Set("is_mine", true)
	premPost.Set("impressions_count", 8999)
	premPost.Set("text", "Oz Nimrode\nCo-Founder at Stealth AI Startup\nTeams looking to reduce their AI coding costs")
	if err := app.Save(premPost); err != nil {
		t.Fatalf("save premium polluted post: %v", err)
	}
	if err := migrate1810900900RepairPostAuthorsAndText(app); err != nil {
		t.Fatalf("re-run repair migration: %v", err)
	}
	myPostsRes, err := listMyPosts(app, "", "impressions", 50, 0)
	if err != nil {
		t.Fatalf("listMyPosts failed: %v", err)
	}
	myItems := myPostsRes["items"].([]map[string]any)
	for _, it := range myItems {
		if it["id"] == premPost.Id {
			t.Fatalf("expected polluted Premium post excluded from My Posts, got %+v", it)
		}
	}
}

func TestDedupeDuplicateProfilesAndConnections(t *testing.T) {
	app, _ := newTestApp(t)

	// 1. Simulate legacy duplicate: Profile A from Voyager messaging (opaque URN, 2 messages, 3556 followers)
	// and Profile B from visiting /in/rodrigue-schäfer-98a92584/ (vanity slug, same name & headline, 0 messages).
	profCol, err := app.FindCollectionByNameOrId("profiles")
	if err != nil {
		t.Fatalf("find profiles col: %v", err)
	}
	pA := core.NewRecord(profCol)
	pA.Set("natural_key", "urn:li:fsd_profile:ACoAABhvntObALbgOu2GcSVkGyfqNo41o9ynBok")
	pA.Set("member_urn", "urn:li:fsd_profile:ACoAABhvntObALbgOu2GcSVkGyfqNo41o9ynBok")
	pA.Set("public_id", "ACoAABhvntObALbgOu2GcSVkGyfqNo41o9ynBok")
	pA.Set("full_name", "Rodrigue Schäfer")
	pA.Set("headline", "SVPE | CTO | Building Scalable Engineering Orgs for High-Growth Startups & Scale-ups")
	pA.Set("location", "Berlin Metropolitan Area")
	pA.Set("follower_count", 3556)
	pA.Set("connection_degree", "1st")
	pA.Set("detail_level", "full")
	pA.Set("detail_rank", 3)
	pA.Set("messages_count", 37)
	if err := app.Save(pA); err != nil {
		t.Fatalf("save pA: %v", err)
	}

	pB := core.NewRecord(profCol)
	pB.Set("natural_key", "in:rodrigue-schäfer-98a92584")
	pB.Set("public_id", "rodrigue-schäfer-98a92584")
	pB.Set("profile_url", "https://www.linkedin.com/in/rodrigue-sch%C3%A4fer-98a92584/")
	pB.Set("full_name", "Rodrigue Schäfer")
	pB.Set("headline", "SVPE | CTO | Building Scalable Engineering Orgs for High-Growth Startups & Scale-ups")
	pB.Set("location", "Berlin Metropolitan Area")
	pB.Set("connection_degree", "1st")
	pB.Set("detail_level", "full")
	pB.Set("detail_rank", 3)
	if err := app.Save(pB); err != nil {
		t.Fatalf("save pB: %v", err)
	}

	// Both have connection rows!
	if _, err := ensureConnectionForProfile(app, pA.Id, "extension", "2026-12-27T15:00:00Z"); err != nil {
		t.Fatalf("conn A: %v", err)
	}
	if _, err := ensureConnectionForProfile(app, pB.Id, "extension", "2026-12-27T21:00:00Z"); err != nil {
		t.Fatalf("conn B: %v", err)
	}

	// Also add two genuinely DIFFERENT people with the same name ("John Smith") — must NOT be merged!
	pDiff1 := core.NewRecord(profCol)
	pDiff1.Set("natural_key", "in:john-smith-berlin")
	pDiff1.Set("public_id", "john-smith-berlin")
	pDiff1.Set("full_name", "John Smith")
	pDiff1.Set("headline", "Cardiologist at Charite Berlin")
	if err := app.Save(pDiff1); err != nil {
		t.Fatalf("save pDiff1: %v", err)
	}
	pDiff2 := core.NewRecord(profCol)
	pDiff2.Set("natural_key", "in:john-smith-london")
	pDiff2.Set("public_id", "john-smith-london")
	pDiff2.Set("full_name", "John Smith")
	pDiff2.Set("headline", "Principal Rust Engineer at Monzo")
	if err := app.Save(pDiff2); err != nil {
		t.Fatalf("save pDiff2: %v", err)
	}

	// Run deduplication migration!
	if err := migrate1810901000DedupeProfiles(app); err != nil {
		t.Fatalf("migrate1810901000DedupeProfiles: %v", err)
	}

	// Exactly ONE Rodrigue Schäfer connection with vanity slug + 3556 followers!
	connRes, err := listConnectionsEnriched(app, map[string]any{"query": "rodrigue"}, 20, 0)
	if err != nil {
		t.Fatalf("listConnectionsEnriched: %v", err)
	}
	connItems := connRes["items"].([]enrichedConnectionRow)
	if len(connItems) != 1 {
		t.Fatalf("expected 1 deduplicated Rodrigue connection, got %d: %+v", len(connItems), connItems)
	}
	if connItems[0].PublicID != "rodrigue-schäfer-98a92584" || connItems[0].FollowerCount != 3556 {
		t.Fatalf("expected merged vanity public_id and 3556 followers, got %+v", connItems[0])
	}

	// Two different John Smiths must remain separate!
	johnRes, err := listProfilesEnriched(app, map[string]any{"query": "john smith"}, 20, 0)
	if err != nil {
		t.Fatalf("listProfilesEnriched(john smith): %v", err)
	}
	if johnRes["total"] != 2 {
		t.Fatalf("expected 2 distinct John Smith profiles preserved, got %v", johnRes["total"])
	}

	// Future ingest with another vanity update or URN update must merge into the single Rodrigue record!
	if _, err := IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Profiles: []ProfileInput{{
			PublicID:         "rodrigue-schäfer-98a92584",
			FullName:         "Rodrigue Schäfer",
			Headline:         "SVPE | CTO | Building Scalable Engineering Orgs for High-Growth Startups & Scale-ups",
			ConnectionDegree: "1st",
			DetailLevel:      "full",
		}},
	}, "extension"); err != nil {
		t.Fatalf("re-ingest Rodrigue failed: %v", err)
	}
	connResAfter, _ := listConnectionsEnriched(app, map[string]any{"query": "rodrigue"}, 20, 0)
	if connResAfter["total"] != 1 {
		t.Fatalf("expected still 1 Rodrigue connection after re-ingest, got %v", connResAfter["total"])
	}
}

func TestExperiencesCompanyReconciliationAndPostStatsHeal(t *testing.T) {
	app, _ := newTestApp(t)

	_, err := IngestBatch(app, IngestBatchRequest{
		Source:     "extension",
		ObservedAt: "2026-12-27T22:00:00Z",
		Profiles: []ProfileInput{
			{
				PublicID:         "eugene-dmytriiev",
				FullName:         "Eugene Dmytriiev",
				Headline:         "Product Engineer",
				Location:         "Valencia, Spain",
				About:            "I build web products.\n\nMy Technical Core:\nReact & Node.js ... more",
				ConnectionDegree: "1st",
				DetailLevel:      "full",
				Experiences: []ExperienceInput{
					{
						Title:          "AI Product Engineer",
						CompanyName:    "Sirio",
						CompanySlug:    "sirio-ai",
						CompanyURL:     "https://www.linkedin.com/company/sirio-ai/",
						DateRange:      "May 2026 - Present",
						Duration:       "8 mos",
						Location:       "Remote",
						IsCurrent:      true,
					},
					{
						Title:          "Creative Technologist",
						CompanyName:    "EverWonder",
						CompanySlug:    "everwonder",
						EmploymentType: "Full-time",
						DateRange:      "Nov 2022 - Jun 2025",
						Duration:       "2 yrs 8 mos",
						Description:    "Design and development.",
						Skills:         []string{"Express.js", "React.js"},
						IsCurrent:      false,
					},
				},
			},
		},
		Posts: []PostInput{
			{
				PostURN:        "urn:li:activity:7542300000000000001",
				URL:            "https://www.linkedin.com/feed/update/urn:li:activity:7542300000000000001/",
				AuthorName:     "Alberto Miorin",
				Text:           "Yesterday we deleted Developer.\n\nWe renamed it to Builder.\n\nGeorg Hildebrand and 16 others reacted\nGeorg Hildebrand and 16 others",
				ReactionsCount: 1,
				CommentsCount:  32,
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch failed: %v", err)
	}

	// 1. Companies reconciled cleanly with people & connection counts!
	orgRes, err := listOrganizationsEnriched(app, map[string]any{}, 48, 0)
	if err != nil {
		t.Fatalf("listOrganizationsEnriched failed: %v", err)
	}
	orgs := orgRes["items"].([]enrichedOrganizationRow)
	if len(orgs) < 2 {
		t.Fatalf("expected at least 2 reconciled companies, got %d: %+v", len(orgs), orgs)
	}
	var sirioOrg *enrichedOrganizationRow
	for i := range orgs {
		if orgs[i].Name == "Sirio" {
			sirioOrg = &orgs[i]
			break
		}
	}
	if sirioOrg == nil || sirioOrg.PeopleCount != 1 || sirioOrg.CurrentPeopleCount != 1 || sirioOrg.ConnectionsCount != 1 {
		t.Fatalf("expected Sirio reconciled with 1 current connected person, got %+v", sirioOrg)
	}

	// 2. Organization detail returns Eugene under Sirio!
	detail, err := getOrganizationDetail(app, sirioOrg.ID)
	if err != nil {
		t.Fatalf("getOrganizationDetail failed: %v", err)
	}
	people := detail["people"].([]organizationPersonRow)
	if len(people) != 1 || people[0].FullName != "Eugene Dmytriiev" || !people[0].IsCurrent {
		t.Fatalf("unexpected organization people: %+v", people)
	}

	// 3. Profile experiences returned with organization_id!
	exps := listProfileExperiences(app, people[0].ProfileID)
	if len(exps) != 2 || exps[0].OrganizationID != sirioOrg.ID {
		t.Fatalf("expected 2 profile experiences linked to organizations, got %+v", exps)
	}

	// 4. Post reactions healed to 17 and social-proof lines stripped while preserving paragraph breaks!
	postRec, err := app.FindFirstRecordByFilter("posts", "post_urn = 'urn:li:activity:7542300000000000001'", nil)
	if err != nil {
		t.Fatalf("find post failed: %v", err)
	}
	if postRec.GetInt("reactions_count") != 17 {
		t.Fatalf("expected reactions_count=17 from 'Georg Hildebrand and 16 others', got %d", postRec.GetInt("reactions_count"))
	}
	if strings.Contains(postRec.GetString("text"), "Georg Hildebrand") {
		t.Fatalf("expected leaked social-proof lines stripped from post text, got %q", postRec.GetString("text"))
	}
	if !strings.Contains(postRec.GetString("text"), "Developer.\n\nWe renamed it to Builder.") {
		t.Fatalf("expected paragraph break preserved in post text, got %q", postRec.GetString("text"))
	}
}

func TestCommentThreadNestingAndDedupeHeal(t *testing.T) {
	app, _ := newTestApp(t)

	postURL := "https://www.linkedin.com/feed/update/urn:li:activity:7542999000000000001/"
	_, err := IngestBatch(app, IngestBatchRequest{
		Source:     "extension",
		ObservedAt: "2026-12-27T23:00:00Z",
		Posts: []PostInput{{
			PostURN:        "urn:li:activity:7542999000000000001",
			URL:            postURL,
			AuthorPublicID: "albertomiorin",
			AuthorName:     "Alberto Miorin",
			AuthorHeadline: "Founder at PocketContext | Stop wiring n8n — plain-English AI automations & MIT open-source business apps",
			Text:           "Yesterday we renamed Developer to Builder.",
		}},
		Comments: []CommentInput{
			// Root comment by Keith Gardner
			{
				PostURN:        "urn:li:activity:7542999000000000001",
				PostURL:        postURL,
				AuthorPublicID: "keith-gardner",
				AuthorName:     "Keith Gardner Premium Profile 2nd",
				AuthorHeadline: "AI Workflow Automation Architect",
				Text:           "Keith Gardner\nAI Workflow Automation Architect\nPlease share your case studies on real production workflows.",
				PublishedAt:    "2026-12-27T18:00:00Z",
			},
			// Duplicate of Keith's comment without headline (must merge cleanly!)
			{
				PostURN:        "urn:li:activity:7542999000000000001",
				PostURL:        postURL,
				AuthorPublicID: "keith-gardner",
				AuthorName:     "Keith Gardner",
				Text:           "Please share your case studies on real production workflows.",
				PublishedAt:    "2026-12-27T18:00:00Z",
			},
			// Alberto's reply to Keith (with leaked 185-char headline + "126 impressions"!)
			{
				PostURN:              "urn:li:activity:7542999000000000001",
				PostURL:              postURL,
				ParentAuthorPublicID: "keith-gardner",
				ParentAuthorName:     "Keith Gardner",
				ParentTextPrefix:     "Please share your case studies",
				AuthorPublicID:       "albertomiorin",
				AuthorName:           "Alberto Miorin Author",
				Text:                 "Founder at PocketContext | Stop wiring n8n — plain-English AI automations & MIT open-source business apps\nKeith Gardner Love the pushback, here is the live walkthrough.\n126 impressions",
				PublishedAt:          "2026-12-27T19:00:00Z",
			},
			// Keith's follow-up reply to Alberto inside the SAME thread!
			{
				PostURN:        "urn:li:activity:7542999000000000001",
				PostURL:        postURL,
				AuthorPublicID: "keith-gardner",
				AuthorName:     "Keith Gardner",
				Text:           "Alberto Miorin You're right — it's a fair challenge and a great walkthrough.",
				PublishedAt:    "2026-12-27T20:00:00Z",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch comments failed: %v", err)
	}

	postRec, err := app.FindFirstRecordByFilter("posts", "post_urn = 'urn:li:activity:7542999000000000001'", nil)
	if err != nil {
		t.Fatalf("find post failed: %v", err)
	}
	detail, err := getTrackedPostAudience(app, "", postRec.Id)
	if err != nil {
		t.Fatalf("getTrackedPostAudience failed: %v", err)
	}
	threads := detail["threads"].([]map[string]any)
	if len(threads) != 1 {
		t.Fatalf("expected 1 root thread (Keith -> Alberto -> Keith), got %d: %+v", len(threads), threads)
	}
	root := threads[0]
	if root["author_name"] != "Keith Gardner" {
		t.Fatalf("expected cleaned author_name 'Keith Gardner', got %v", root["author_name"])
	}
	if strings.Contains(root["text"].(string), "AI Workflow Automation") {
		t.Fatalf("expected headline stripped from root comment text, got %q", root["text"])
	}
	replies := root["replies"].([]map[string]any)
	if len(replies) != 2 {
		t.Fatalf("expected 2 chronological replies under Keith's comment, got %d: %+v", len(replies), replies)
	}
	if replies[0]["author_name"] != "Alberto Miorin" || replies[0]["is_post_author"] != true {
		t.Fatalf("expected first reply by Alberto (is_post_author=true), got %+v", replies[0])
	}
	if strings.Contains(replies[0]["text"].(string), "126 impressions") || strings.Contains(replies[0]["text"].(string), "Founder at PocketContext") {
		t.Fatalf("expected headline and impressions stripped from Alberto's reply, got %q", replies[0]["text"])
	}
	if replies[1]["author_name"] != "Keith Gardner" || !strings.Contains(replies[1]["text"].(string), "fair challenge") {
		t.Fatalf("expected second reply by Keith in same thread, got %+v", replies[1])
	}
}
