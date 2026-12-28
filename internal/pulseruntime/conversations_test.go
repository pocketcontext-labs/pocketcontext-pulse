package pulseruntime

import "testing"

func TestEnrichedConversationsOwnerDetectionAndNotes(t *testing.T) {
	app, _ := newTestApp(t)
	validWebP := "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="

	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Profiles: []ProfileInput{
			{
				PublicID:    "alberto-miorin",
				FullName:    "Alberto Miorin",
				Headline:    "Founder at PocketContext",
				AvatarData:  validWebP,
				DetailLevel: "full",
			},
			{
				PublicID:    "rodrigue-schafer",
				FullName:    "Rodrigue Schäfer",
				Headline:    "SVPE | CTO | Building Scalable Engineering Orgs",
				AvatarData:  validWebP,
				DetailLevel: "full",
			},
			{
				PublicID:    "suren-kotian",
				FullName:    "Suren Kotian",
				Headline:    "Founder at Prune",
				DetailLevel: "full",
			},
		},
		Posts: []PostInput{
			{
				PostURN:        "urn:li:activity:7999000000000000001",
				AuthorPublicID: "alberto-miorin",
				AuthorName:     "Alberto Miorin",
				Text:           "My own post so owner detection identifies Alberto Miorin immediately.",
				IsMine:         true,
				PublishedAt:    "2026-12-26T10:00:00Z",
			},
		},
		Conversations: []ConversationInput{
			{
				ConversationURN:  "urn:li:messagingThread:2-dmRod01",
				Title:            "Alberto Miorin, Rodrigue Schäfer",
				ParticipantNames: "Alberto Miorin, Rodrigue Schäfer",
				LastMessageAt:    "2026-12-27T15:06:00Z",
				LastMessageText:  "I didn't see a lot tbh.",
			},
			{
				ConversationURN:  "urn:li:messagingThread:2-grp01",
				Title:            "Alberto Miorin, Rodrigue Schäfer, Suren Kotian",
				ParticipantNames: "Alberto Miorin, Rodrigue Schäfer, Suren Kotian",
				LastMessageAt:    "2026-12-27T14:00:00Z",
				LastMessageText:  "Let's sync tomorrow",
			},
		},
		Messages: []MessageInput{
			{
				EventURN:        "urn:li:msg_message:2-m1",
				ConversationURN: "urn:li:messagingThread:2-dmRod01",
				SenderPublicID:  "alberto-miorin",
				SenderName:      "Alberto Miorin",
				Body:            "Hey Rodrigue, how was the event?",
				SentAt:          "2026-12-27T15:05:00Z",
			},
			{
				EventURN:        "urn:li:msg_message:2-m2",
				ConversationURN: "urn:li:messagingThread:2-dmRod01",
				SenderPublicID:  "rodrigue-schafer",
				SenderName:      "Rodrigue Schäfer",
				Body:            "I didn't see a lot tbh.",
				SentAt:          "2026-12-27T15:06:00Z",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch failed: %v", err)
	}

	// 1. Enriched list should show clean counterparty display_title, avatar_data, headline, chat_type.
	listRes, err := listConversationsEnriched(app, "", "", 50, 0)
	if err != nil {
		t.Fatalf("listConversationsEnriched failed: %v", err)
	}
	items, _ := listRes["items"].([]map[string]any)
	if len(items) != 2 {
		t.Fatalf("expected 2 conversations, got %d", len(items))
	}
	dm := items[0]
	if dm["display_title"] != "Rodrigue Schäfer" {
		t.Fatalf("expected DM display_title 'Rodrigue Schäfer', got %#v", dm["display_title"])
	}
	if dm["chat_type"] != "dm" {
		t.Fatalf("expected chat_type 'dm', got %#v", dm["chat_type"])
	}
	if dm["avatar_data"] != validWebP {
		t.Fatalf("expected counterparty avatar_data on DM row, got %#v", dm["avatar_data"])
	}
	if dm["counterparty_headline"] != "SVPE | CTO | Building Scalable Engineering Orgs" {
		t.Fatalf("unexpected counterparty_headline: %#v", dm["counterparty_headline"])
	}
	if dm["linkedin_url"] != "https://www.linkedin.com/messaging/thread/2-dmRod01/" {
		t.Fatalf("unexpected linkedin_url: %#v", dm["linkedin_url"])
	}
	if dm["last_message_is_from_me"] != false {
		t.Fatalf("expected last_message_is_from_me=false, got %#v", dm["last_message_is_from_me"])
	}

	grp := items[1]
	if grp["chat_type"] != "group" {
		t.Fatalf("expected group chat_type, got %#v", grp["chat_type"])
	}
	if grp["display_title"] != "Rodrigue Schäfer, Suren Kotian" {
		t.Fatalf("expected group display_title without owner name, got %#v", grp["display_title"])
	}

	// 2. Filter by chat_type="group" returns only the group conversation.
	grpOnly, err := listConversationsEnriched(app, "", "group", 50, 0)
	if err != nil {
		t.Fatalf("group filter failed: %v", err)
	}
	grpItems, _ := grpOnly["items"].([]map[string]any)
	if len(grpItems) != 1 || grpItems[0]["chat_type"] != "group" {
		t.Fatalf("expected 1 group item, got %+v", grpItems)
	}

	// 3. Conversation detail infers is_from_me dynamically from owner identity even if not stored on message.
	dmID, _ := dm["id"].(string)
	detail, err := getConversationDetail(app, dmID, 30, 0)
	if err != nil {
		t.Fatalf("getConversationDetail failed: %v", err)
	}
	msgs, _ := detail["messages"].([]map[string]any)
	if len(msgs) != 2 {
		t.Fatalf("expected 2 messages, got %d", len(msgs))
	}
	if msgs[0]["is_from_me"] != true {
		t.Fatalf("expected Alberto's message to have is_from_me=true, got %+v", msgs[0])
	}
	if msgs[1]["is_from_me"] != false {
		t.Fatalf("expected Rodrigue's message to have is_from_me=false, got %+v", msgs[1])
	}
	if msgs[1]["sender_avatar_data"] != validWebP {
		t.Fatalf("expected sender_avatar_data on incoming message, got %+v", msgs[1])
	}

	// 4. Saving private note via conversation.note persists and appears in enriched output.
	rec, err := app.FindRecordById("conversations", dmID)
	if err != nil {
		t.Fatalf("FindRecordById failed: %v", err)
	}
	rec.Set("notes", "Follow up after Berlin meetup")
	if err := app.Save(rec); err != nil {
		t.Fatalf("saving conversation note failed: %v", err)
	}
	afterNote, err := getConversationDetail(app, dmID, 30, 0)
	if err != nil {
		t.Fatalf("getConversationDetail after note failed: %v", err)
	}
	convAfter, _ := afterNote["conversation"].(map[string]any)
	if convAfter["notes"] != "Follow up after Berlin meetup" {
		t.Fatalf("expected saved note, got %#v", convAfter["notes"])
	}
}

func TestHeadlinePollutedDMNotMarkedAsGroup(t *testing.T) {
	app, _ := newTestApp(t)

	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Profiles: []ProfileInput{
			{PublicID: "alberto-miorin", FullName: "Alberto Miorin", DetailLevel: "full"},
			{
				PublicID:    "fabio-saccon",
				FullName:    "Fabio Saccon",
				Headline:    "Head of AI Product | Ex Zalando | Search, Recs & Agents | 0→1→Global Scale",
				DetailLevel: "full",
			},
		},
		Posts: []PostInput{
			{
				PostURN:        "urn:li:activity:7999000000000000009",
				AuthorPublicID: "alberto-miorin",
				AuthorName:     "Alberto Miorin",
				Text:           "Owner detection seed post for headline pollution test.",
				IsMine:         true,
				PublishedAt:    "2026-12-26T10:00:00Z",
			},
		},
		Conversations: []ConversationInput{
			{
				ConversationURN:  "urn:li:messagingThread:2-fabio01",
				Title:            "Fabio Saccon Head of AI Product | Ex Zalando | Search, Recs & Agents | 0→1→Global Scale",
				ParticipantNames: "Alberto Miorin, Fabio Saccon, Fabio Saccon Head of AI Product | Ex Zalando | Search, Recs & Agents | 0→1→Global Scale",
				LastMessageAt:    "2026-12-27T10:29:00Z",
				LastMessageText:  "Ciao Fabio",
			},
		},
		Messages: []MessageInput{
			{
				EventURN:        "urn:li:msg_message:2-fab1",
				ConversationURN: "urn:li:messagingThread:2-fabio01",
				SenderPublicID:  "fabio-saccon",
				SenderName:      "Fabio Saccon",
				Body:            "Ciao Campione!",
				SentAt:          "2026-12-27T10:28:00Z",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch failed: %v", err)
	}

	res, err := listConversationsEnriched(app, "", "", 50, 0)
	if err != nil {
		t.Fatalf("listConversationsEnriched failed: %v", err)
	}
	items, _ := res["items"].([]map[string]any)
	if len(items) != 1 {
		t.Fatalf("expected 1 conversation, got %d", len(items))
	}
	c := items[0]
	if c["chat_type"] != "dm" {
		t.Fatalf("expected chat_type='dm', got %#v (participants=%+v)", c["chat_type"], c["participants"])
	}
	if c["display_title"] != "Fabio Saccon" {
		t.Fatalf("expected clean display_title 'Fabio Saccon', got %#v", c["display_title"])
	}
	if c["counterparty_profile_id"] == "" || c["counterparty_profile_id"] == nil {
		t.Fatalf("expected counterparty_profile_id set on DM, got %+v", c)
	}
}
