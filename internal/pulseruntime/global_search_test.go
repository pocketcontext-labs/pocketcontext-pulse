package pulseruntime

import (
	"testing"
)

func TestGlobalSearchRankingFacetsOperatorsAndHighlights(t *testing.T) {
	app, _ := newTestApp(t)

	// Seed rich cross-entity data (profiles, companies, messages, posts, catch-up).
	_, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "mixed",
		Profiles: []ProfileInput{
			{
				PublicID:       "christoph-gerber",
				FullName:       "Christoph Gerber",
				Headline:       "CEO @ Talon.One, Founder @ Lieferando.de",
				CurrentCompany: "Talon.One",
				Location:       "Berlin, Germany",
				About:          "Building scalable promotion engines and AI agent workflows in Berlin.",
				DetailLevel:    "full",
			},
			{
				PublicID:       "alice-recruiter",
				FullName:       "Alice Recruiter",
				Headline:       "Tech Recruiter hiring for Talon.One",
				CurrentCompany: "Talon.One",
				Location:       "London, UK",
				DetailLevel:    "card",
			},
		},
		Connections: []ConnectionInput{
			{ProfilePublicID: "christoph-gerber", ProfileName: "Christoph Gerber", Status: "connected"},
		},
		Organizations: []OrganizationInput{
			{
				Slug:     "talon-one",
				Name:     "Talon.One",
				Industry: "Software Development",
				Tagline:  "The world's most powerful promotion engine",
				OrgURL:   "https://www.linkedin.com/company/talon-one/",
			},
		},
		Conversations: []ConversationInput{
			{
				ConversationURN:  "urn:li:messagingThread:2-talon==",
				Title:            "Christoph Gerber",
				ParticipantNames: "Alberto Miorin, Christoph Gerber",
			},
		},
		Messages: []MessageInput{
			{
				EventURN:        "urn:li:msg_message:2-talon-1",
				ConversationURN: "urn:li:messagingThread:2-talon==",
				SenderPublicID:  "christoph-gerber",
				SenderName:      "Christoph Gerber",
				Body:            "Let's catch up about Talon.One and PocketContext AI agents next week!",
				SentAt:          "2026-12-27T10:00:00Z",
			},
		},
		Posts: []PostInput{
			{
				PostURN:        "urn:li:activity:7542999999999999999",
				AuthorPublicID: "christoph-gerber",
				AuthorName:     "Christoph Gerber",
				Text:           "Excited to share how Talon.One scales real-time promotions.",
				URL:            "https://www.linkedin.com/feed/update/urn:li:activity:7542999999999999999/",
				PublishedAt:    "2026-12-26T12:00:00Z",
				ReactionsCount: 42,
			},
		},
		CatchupEvents: []CatchupEventInput{
			{
				PersonPublicID:   "christoph-gerber",
				PersonName:       "Christoph Gerber",
				Category:         "work_anniversary",
				Headline:         "Completed 11 years at Talon.One",
				CompanyName:      "Talon.One",
				SuggestedMessage: "Congrats on your 11 year anniversary...",
				EventDate:        "2026-12-27",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("seed IngestBatch failed: %v", err)
	}

	// 1. Unified multi-entity search for "Talon.One" returns hits across profiles, company, message, post, catchup with facets.
	res, err := globalSearch(app, map[string]any{"query": "Talon.One"}, 30, 0)
	if err != nil {
		t.Fatalf("globalSearch failed: %v", err)
	}
	items := res["items"].([]GlobalSearchHit)
	if len(items) < 5 {
		t.Fatalf("expected >=5 cross-entity hits for Talon.One, got %d", len(items))
	}
	// Exact company name match "Talon.One" should rank right at the top.
	if items[0].Type != "company" || items[0].Title != "Talon.One" {
		t.Fatalf("expected exact company Talon.One to rank first, got %+v", items[0])
	}
	facets := res["facets"].(GlobalSearchFacets)
	typeMap := map[string]int{}
	for _, b := range facets.Types {
		typeMap[b.Value] = b.Count
	}
	if typeMap["profile"] != 2 || typeMap["company"] != 1 || typeMap["message"] != 1 || typeMap["post"] != 1 || typeMap["catchup"] != 1 {
		t.Fatalf("unexpected type facets: %+v", typeMap)
	}

	// 2. Negative exclusion (-recruiter) and location operator (location:berlin) narrow results accurately.
	res2, err := globalSearch(app, map[string]any{"query": `Talon.One -recruiter location:berlin`}, 30, 0)
	if err != nil {
		t.Fatalf("globalSearch with operators failed: %v", err)
	}
	items2 := res2["items"].([]GlobalSearchHit)
	if len(items2) == 0 {
		t.Fatalf("expected Christoph hits in Berlin")
	}
	for _, it := range items2 {
		if it.Title == "Alice Recruiter" {
			t.Fatalf("expected -recruiter to exclude Alice Recruiter")
		}
	}

	// 3. Quoted phrase + type filter ("AI agents" type:message) returns exact message deep link & highlight terms.
	res3, err := globalSearch(app, map[string]any{"query": `"AI agents" type:message`}, 30, 0)
	if err != nil {
		t.Fatalf("globalSearch phrase+type failed: %v", err)
	}
	items3 := res3["items"].([]GlobalSearchHit)
	if len(items3) != 1 || items3[0].Type != "message" || items3[0].ConversationID == "" {
		t.Fatalf("expected 1 message hit with conversation_id, got %+v", items3)
	}
	hl := res3["highlight_terms"].([]string)
	if len(hl) != 1 || hl[0] != "ai agents" {
		t.Fatalf("expected highlight_terms [ai agents], got %+v", hl)
	}
}
