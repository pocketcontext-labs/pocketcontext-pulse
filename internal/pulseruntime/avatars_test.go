package pulseruntime

import (
	"encoding/json"
	"testing"
)

func TestAvatarBackfillQueueApplyAndMissingAvatarsAutopilot(t *testing.T) {
	app, _ := newTestApp(t)

	// Ingest 3 profiles:
	// 1) full with live media.licdn.com avatar_url and no avatar_data -> should appear in avatar-queue
	// 2) full with expired avatar_url -> cleared when marked expired
	// 3) full with NO avatar_url and NO avatar_data -> appears in enrichment-queue ONLY when includeMissingAvatars=true
	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Profiles: []ProfileInput{
			{
				PublicID:          "ada-lovelace",
				FullName:          "Ada Lovelace",
				About:             "Mathematician",
				AvatarURL:         "https://media.licdn.com/dms/image/v2/D4D03AQH123/profile-displayphoto-shrink_200_200/0/123?e=1900000000",
				DetailLevel:       "full",
				ExperiencesSynced: true,
			},
			{
				PublicID:          "grace-hopper",
				FullName:          "Grace Hopper",
				About:             "Compiler pioneer",
				AvatarURL:         "https://media.licdn.com/dms/image/v2/D4D03AQH999/profile-displayphoto-shrink_200_200/0/999?e=1600000000",
				DetailLevel:       "full",
				ExperiencesSynced: true,
			},
			{
				PublicID:          "alan-turing",
				FullName:          "Alan Turing",
				About:             "Computer scientist",
				DetailLevel:       "full",
				ExperiencesSynced: true,
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch failed: %v", err)
	}

	// 1. Avatar queue should return the 2 profiles with media.licdn.com avatar_url and no avatar_data.
	aq, err := BuildAvatarBackfillQueue(app, 50)
	if err != nil {
		t.Fatalf("BuildAvatarBackfillQueue failed: %v", err)
	}
	if aq.TotalPending != 2 || len(aq.Items) != 2 {
		t.Fatalf("expected 2 pending avatars, got total=%d len=%d", aq.TotalPending, len(aq.Items))
	}

	// 2. Apply valid avatar_data to #1 and mark #2 expired (clears dead URL).
	validWebP := "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="
	var adaID, graceID string
	for _, it := range aq.Items {
		if it.AvatarURL == "https://media.licdn.com/dms/image/v2/D4D03AQH123/profile-displayphoto-shrink_200_200/0/123?e=1900000000" {
			adaID = it.ProfileID
		} else {
			graceID = it.ProfileID
		}
	}
	applyRes, err := ApplyAvatarBackfill(app, []AvatarBackfillItem{
		{ProfileID: adaID, AvatarData: validWebP},
		{ProfileID: graceID, Expired: true},
		{ProfileID: "nonexistent", AvatarData: validWebP},
		{ProfileID: adaID, AvatarData: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="}, // rejected SVG
	})
	if err != nil {
		t.Fatalf("ApplyAvatarBackfill failed: %v", err)
	}
	if applyRes.Updated != 1 || applyRes.Cleared != 1 || applyRes.Skipped != 2 {
		t.Fatalf("unexpected ApplyAvatarBackfill result: %+v", applyRes)
	}

	// Queue should now be empty (Ada has avatar_data, Grace had dead URL cleared).
	aqAfter, err := BuildAvatarBackfillQueue(app, 50)
	if err != nil {
		t.Fatalf("BuildAvatarBackfillQueue after apply failed: %v", err)
	}
	if aqAfter.TotalPending != 0 || len(aqAfter.Items) != 0 {
		t.Fatalf("expected 0 pending avatars after backfill, got %+v", aqAfter)
	}

	// 3. Default enrichment queue excludes FULL profiles; with includeMissingAvatars=true it includes Grace + Alan (not Ada) at priority 40.
	qDefault, err := BuildEnrichmentQueueWithOptions(app, ParseEnrichmentKinds("profiles"), 20, false)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueueWithOptions(false) failed: %v", err)
	}
	if len(qDefault.Items) != 0 {
		t.Fatalf("expected 0 default enrichment items for full profiles, got %+v", qDefault.Items)
	}

	qAv, err := BuildEnrichmentQueueWithOptions(app, ParseEnrichmentKinds("profiles"), 20, true)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueueWithOptions(true) failed: %v", err)
	}
	if len(qAv.Items) != 2 {
		t.Fatalf("expected 2 full profiles missing avatar_data, got %+v", qAv.Items)
	}
	for _, it := range qAv.Items {
		if it.Priority != 40 {
			t.Fatalf("expected missing-avatar priority 40, got %+v", it)
		}
	}

	// 4. Voyager profile picture extraction builds rootUrl + ~200px artifact segment.
	voyagerJSON := `{
		"included": [{
			"$type": "com.linkedin.voyager.identity.shared.MiniProfile",
			"entityUrn": "urn:li:fs_miniProfile:ACoAAAVOY123",
			"publicIdentifier": "voyager-person",
			"firstName": "Voyager",
			"lastName": "User",
			"picture": {
				"rootUrl": "https://media.licdn.com/dms/image/v2/D4D03AQV/profile-displayphoto-shrink_",
				"artifacts": [
					{"width": 100, "fileIdentifyingUrlPathSegment": "100_100/0/1"},
					{"width": 200, "fileIdentifyingUrlPathSegment": "200_200/0/2"},
					{"width": 800, "fileIdentifyingUrlPathSegment": "800_800/0/8"}
				]
			}
		}]
	}`
	batch := ExtractVoyagerBatch(VoyagerPayload{Body: json.RawMessage(voyagerJSON)})
	if len(batch.Profiles) != 1 {
		t.Fatalf("expected 1 voyager profile, got %d", len(batch.Profiles))
	}
	wantURL := "https://media.licdn.com/dms/image/v2/D4D03AQV/profile-displayphoto-shrink_200_200/0/2"
	if batch.Profiles[0].AvatarURL != wantURL {
		t.Fatalf("expected voyager AvatarURL %q, got %q", wantURL, batch.Profiles[0].AvatarURL)
	}
}

func TestCompanyLogoBackfillVoyagerAndEnrichmentQueue(t *testing.T) {
	app, _ := newTestApp(t)
	validWebP := "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="

	// Seed:
	// 1) Organization with live media.licdn.com logo_url and no logo_data -> appears in avatar-queue
	// 2) Organization with expired logo_url -> cleared when marked expired
	// 3) Complete organization (industry/tagline/website set) with NO logo_data -> queued ONLY when includeMissingAvatars=true
	// 4) Full profile WITH avatar_data and current_company="Cortea" (no detailed experience, company has no logo_data) -> queued ONLY when includeMissingAvatars=true
	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Organizations: []OrganizationInput{
			{
				Slug:     "pocketcontext",
				Name:     "PocketContext",
				Industry: "Software",
				Tagline:  "Governed workspaces",
				Website:  "https://pocketcontext.com",
				LogoURL:  "https://media.licdn.com/dms/image/v2/D4D0BAQ1/company-logo_200_200/0/1?e=1900000000",
			},
			{
				Slug:    "expired-co",
				Name:    "Expired Co",
				LogoURL: "https://media.licdn.com/dms/image/v2/D4D0BAQ2/company-logo_200_200/0/2?e=1600000000",
			},
			{
				Slug:     "no-logo-co",
				Name:     "No Logo Co",
				Industry: "AI",
				Tagline:  "Complete metadata but missing logo",
				Website:  "https://nologo.example",
			},
		},
		Profiles: []ProfileInput{
			{
				PublicID:       "cortea-cto",
				FullName:       "Cortea CTO",
				CurrentCompany: "Cortea",
				About:          "Full profile from before experience scraping",
				AvatarData:     validWebP,
				DetailLevel:    "full",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch failed: %v", err)
	}

	// 1. Avatar queue should include both organizations with media.licdn.com logo_url.
	aq, err := BuildAvatarBackfillQueue(app, 50)
	if err != nil {
		t.Fatalf("BuildAvatarBackfillQueue failed: %v", err)
	}
	if aq.TotalPending != 2 || len(aq.Items) != 2 {
		t.Fatalf("expected 2 pending org logos, got total=%d len=%d items=%+v", aq.TotalPending, len(aq.Items), aq.Items)
	}
	var pcOrgID, expOrgID string
	for _, it := range aq.Items {
		if it.OrgID == "" || it.ProfileID != "" {
			t.Fatalf("expected org_id item without profile_id, got %+v", it)
		}
		if it.AvatarURL == "https://media.licdn.com/dms/image/v2/D4D0BAQ1/company-logo_200_200/0/1?e=1900000000" {
			pcOrgID = it.OrgID
		} else {
			expOrgID = it.OrgID
		}
	}

	// 2. Apply logo_data to pocketcontext and expire expired-co.
	res, err := ApplyAvatarBackfill(app, []AvatarBackfillItem{
		{OrgID: pcOrgID, AvatarData: validWebP},
		{OrgID: expOrgID, Expired: true},
	})
	if err != nil {
		t.Fatalf("ApplyAvatarBackfill failed: %v", err)
	}
	if res.Updated != 1 || res.Cleared != 1 || res.Skipped != 0 {
		t.Fatalf("unexpected org ApplyAvatarBackfill result: %+v", res)
	}

	aqAfter, err := BuildAvatarBackfillQueue(app, 50)
	if err != nil {
		t.Fatalf("BuildAvatarBackfillQueue after apply failed: %v", err)
	}
	if aqAfter.TotalPending != 0 || len(aqAfter.Items) != 0 {
		t.Fatalf("expected 0 pending after org backfill, got %+v", aqAfter)
	}

	// 3. Default enrichment queue includes incomplete expired-co AND full cortea-cto's
	// /details/experience/ URL (since full work history hasn't been pulled yet), while excluding complete no-logo-co;
	// includeMissingAvatars=true ALSO adds complete no-logo-co at priority 45.
	qDef, err := BuildEnrichmentQueueWithOptions(app, ParseEnrichmentKinds("organizations,profiles"), 20, false)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueueWithOptions(false) failed: %v", err)
	}
	defByKey := map[string]EnrichmentItem{}
	for _, it := range qDef.Items {
		defByKey[it.Key] = it
	}
	if _, ok := defByKey["org:expired-co"]; !ok {
		t.Fatalf("expected incomplete expired-co in default queue, got %+v", qDef.Items)
	}
	if _, ok := defByKey["org:no-logo-co"]; ok {
		t.Fatalf("complete no-logo-co should not be in default queue, got %+v", qDef.Items)
	}
	if it, ok := defByKey["profile-exp:cortea-cto"]; !ok || it.URL != "https://www.linkedin.com/in/cortea-cto/details/experience/" {
		t.Fatalf("expected cortea-cto /details/experience/ in default queue, got %+v", qDef.Items)
	}

	qMiss, err := BuildEnrichmentQueueWithOptions(app, ParseEnrichmentKinds("organizations,profiles"), 20, true)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueueWithOptions(true) failed: %v", err)
	}
	byKey := map[string]EnrichmentItem{}
	for _, it := range qMiss.Items {
		byKey[it.Key] = it
	}
	if _, ok := byKey["org:pocketcontext"]; ok {
		t.Fatalf("pocketcontext already has logo_data and metadata, should not be queued: %+v", qMiss.Items)
	}
	if it, ok := byKey["org:no-logo-co"]; !ok || it.Priority != 45 {
		t.Fatalf("expected org:no-logo-co at priority 45, got %+v", qMiss.Items)
	}
	if it, ok := byKey["profile-exp:cortea-cto"]; !ok || it.URL != "https://www.linkedin.com/in/cortea-cto/details/experience/" {
		t.Fatalf("expected profile-exp:cortea-cto with /details/experience/ URL, got %+v", qMiss.Items)
	}

	// Once /details/experience/ is ingested with ExperiencesSynced=true, it is no longer queued.
	_, err = IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Profiles: []ProfileInput{
			{
				PublicID:          "cortea-cto",
				ExperiencesSynced: true,
				Experiences: []ExperienceInput{
					{
						Title:       "CTO",
						CompanyName: "Cortea",
						CompanySlug: "cortea",
						DateRange:   "Jan 2024 - Present",
						IsCurrent:   true,
					},
				},
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch experiences_synced failed: %v", err)
	}
	qAfterExp, err := BuildEnrichmentQueueWithOptions(app, ParseEnrichmentKinds("profiles"), 20, true)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueueWithOptions after exp sync failed: %v", err)
	}
	if len(qAfterExp.Items) != 0 {
		t.Fatalf("expected 0 profile items after ExperiencesSynced=true, got %+v", qAfterExp.Items)
	}

	// 4. Voyager MiniCompany logo extraction populates OrganizationInput.LogoURL.
	voyagerCompanyJSON := `{
		"included": [{
			"$type": "com.linkedin.voyager.entities.shared.MiniCompany",
			"entityUrn": "urn:li:fs_miniCompany:998877",
			"universalName": "about-you",
			"name": "ABOUT YOU",
			"logo": {
				"com.linkedin.common.VectorImage": {
					"rootUrl": "https://media.licdn.com/dms/image/v2/D4D0BAQAY/company-logo_",
					"artifacts": [
						{"width": 100, "fileIdentifyingUrlPathSegment": "100_100/0/1"},
						{"width": 200, "fileIdentifyingUrlPathSegment": "200_200/0/2"}
					]
				}
			}
		}]
	}`
	batch := ExtractVoyagerBatch(VoyagerPayload{Body: json.RawMessage(voyagerCompanyJSON)})
	if len(batch.Organizations) != 1 {
		t.Fatalf("expected 1 voyager organization, got %d", len(batch.Organizations))
	}
	wantLogo := "https://media.licdn.com/dms/image/v2/D4D0BAQAY/company-logo_200_200/0/2"
	if batch.Organizations[0].LogoURL != wantLogo {
		t.Fatalf("expected voyager org LogoURL %q, got %q", wantLogo, batch.Organizations[0].LogoURL)
	}
}
