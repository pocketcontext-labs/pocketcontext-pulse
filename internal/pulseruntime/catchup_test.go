package pulseruntime

import (
	"testing"
)

func TestCatchupEventsIngestAndList(t *testing.T) {
	app, _ := newTestApp(t)

	res, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "catchup",
		CatchupEvents: []CatchupEventInput{
			{
				PersonPublicID:   "valentine-gogichashvili",
				PersonName:       "Valentine Gogichashvili",
				PersonProfileURL: "https://www.linkedin.com/in/valentine-gogichashvili/",
				Category:         "birthday",
				Headline:         "Celebrate Valentine's recent birthday on Dec 26",
				SuggestedMessage: "Happy belated birthday!",
				EventDate:        "2026-12-26",
			},
			{
				PersonPublicID:   "christoph-gerber",
				PersonName:       "Christoph Gerber",
				PersonProfileURL: "https://www.linkedin.com/in/christoph-gerber/",
				Category:         "work_anniversary",
				Headline:         "Completed 11 years at Talon.One",
				CompanyName:      "Talon.One",
				SuggestedMessage: "Congrats on your 11 year anniversary...",
				ReactionsCount:   12,
				CommentsCount:    3,
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch catchup_events failed: %v", err)
	}
	if res.Counts["catchup_events"] != 2 {
		t.Fatalf("expected 2 catchup_events upserted, got %+v", res.Counts)
	}

	// Re-ingesting the same events must be idempotent.
	res2, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "catchup",
		CatchupEvents: []CatchupEventInput{
			{
				PersonPublicID:   "christoph-gerber",
				PersonName:       "Christoph Gerber",
				Category:         "work_anniversary",
				Headline:         "Completed 11 years at Talon.One",
				CompanyName:      "Talon.One",
				SuggestedMessage: "Congrats on your 11 year anniversary...",
				ReactionsCount:   15,
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("second IngestBatch failed: %v", err)
	}
	if res2.Counts["catchup_events"] != 1 {
		t.Fatalf("expected 1 catchup_event updated, got %+v", res2.Counts)
	}

	all, err := listCatchupEventsEnriched(app, map[string]any{}, 50, 0)
	if err != nil {
		t.Fatalf("listCatchupEventsEnriched failed: %v", err)
	}
	items := all["items"].([]CatchupEventRow)
	if len(items) != 2 {
		t.Fatalf("expected 2 deduplicated catchup events, got %d", len(items))
	}

	anniv, err := listCatchupEventsEnriched(app, map[string]any{"category": "work_anniversary"}, 50, 0)
	if err != nil {
		t.Fatalf("listCatchupEventsEnriched work_anniversary failed: %v", err)
	}
	annivItems := anniv["items"].([]CatchupEventRow)
	if len(annivItems) != 1 || annivItems[0].CompanyName != "Talon.One" || annivItems[0].OrganizationID == "" || annivItems[0].ReactionsCount != 15 {
		t.Fatalf("unexpected work_anniversary row: %+v", annivItems)
	}
}
