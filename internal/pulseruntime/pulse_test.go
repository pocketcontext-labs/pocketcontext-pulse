package pulseruntime

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tests"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/router"
)

func newTestApp(t *testing.T) (*tests.TestApp, http.Handler) {
	t.Helper()
	app, err := tests.NewTestApp()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Cleanup)

	r := router.NewRouter(func(w http.ResponseWriter, req *http.Request) (*core.RequestEvent, router.EventCleanupFunc) {
		ev := &core.RequestEvent{App: app}
		ev.Response = w
		ev.Request = req
		return ev, nil
	})
	se := &core.ServeEvent{App: app, Router: r}
	fakeFS := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte(`<!doctype html><html><body>Pulse</body></html>`)},
	}
	registerAuthenticatedRoutes(se)
	registerIngestRoutes(se)
	registerReaderRoutes(se, fakeFS)

	mux, err := r.BuildMux()
	if err != nil {
		t.Fatal(err)
	}
	return app, mux
}

func TestVoyagerExtractionAndNeverRegressMerge(t *testing.T) {
	app, _ := newTestApp(t)

	voyagerJSON := `{
		"included": [
			{
				"$type": "com.linkedin.voyager.dash.identity.profile.Profile",
				"entityUrn": "urn:li:fsd_profile:ACoAAABBB111",
				"publicIdentifier": "Ada-Lovelace",
				"firstName": "Ada",
				"lastName": "Lovelace",
				"headline": "Principal Systems Architect",
				"locationName": "London, UK",
				"summary": "Building analytical engines and resilient distributed systems.",
				"industryName": "Software Development"
			},
			{
				"$type": "com.linkedin.voyager.dash.organization.Company",
				"entityUrn": "urn:li:fsd_company:4242",
				"universalName": "analytical-inc",
				"name": "Analytical Inc",
				"industryName": "Computer Software",
				"tagline": "Compute without limits"
			},
			{
				"$type": "com.linkedin.voyager.dash.relationships.Connection",
				"entityUrn": "urn:li:fsd_connection:ACoAAABBB111",
				"*connectedMemberResolutionResult": "urn:li:fsd_profile:ACoAAABBB111",
				"createdAt": 1735000000000
			},
			{
				"$type": "com.linkedin.voyager.dash.feed.Update",
				"entityUrn": "urn:li:fsd_update:(urn:li:activity:7278000000000000000,FEED_DETAIL,EMPTY,DEFAULT,false)",
				"actor": {
					"urn": "urn:li:fsd_profile:ACoAAABBB111",
					"name": {"text": "Ada Lovelace"},
					"description": {"text": "Principal Systems Architect"},
					"navigationUrl": "https://www.linkedin.com/in/ada-lovelace/?miniProfileUrn=foo"
				},
				"commentary": {"text": {"text": "SQLite plus Firecracker microVMs is a superpower for personal tools."}}
			},
			{
				"$type": "com.linkedin.voyager.dash.social.Comment",
				"entityUrn": "urn:li:fsd_comment:(7278000000100000000,urn:li:activity:7278000000000000000)",
				"threadUrn": "urn:li:activity:7278000000000000000",
				"commenter": {
					"title": {"text": "Grace Hopper"},
					"navigationUrl": "https://www.linkedin.com/in/grace-hopper/"
				},
				"commentary": {"text": "Couldn't agree more!"},
				"createdAt": 1735100000000
			},
			{
				"$type": "com.linkedin.voyager.dash.messaging.Conversation",
				"entityUrn": "urn:li:msg_conversation:2-abc123",
				"title": "Architecture Chat",
				"lastActivityAt": 1735200000000
			},
			{
				"$type": "com.linkedin.voyager.dash.messaging.Message",
				"entityUrn": "urn:li:msg_message:2-msg999",
				"conversationUrn": "urn:li:msg_conversation:2-abc123",
				"sender": {
					"hostIdentityUrn": "urn:li:fsd_profile:ACoAAABBB111",
					"participantType": {
						"member": {
							"firstName": {"text": "Ada"},
							"lastName": {"text": "Lovelace"},
							"profileUrl": "https://www.linkedin.com/in/ada-lovelace/"
						}
					}
				},
				"body": {"text": "Let's review the PocketContext Pulse MCP tools tomorrow."},
				"deliveredAt": 1735200000000
			},
			{
				"$type": "com.linkedin.voyager.dash.identity.notifications.Card",
				"entityUrn": "urn:li:fsd_notificationCard:notif1",
				"headline": {"text": "Grace Hopper commented on your post"},
				"cardActionUrl": "https://www.linkedin.com/feed/update/urn:li:activity:7278000000000000000/",
				"publishedAt": 1735210000000,
				"read": false
			}
		]
	}`

	res, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "feed",
		PageURL: "https://www.linkedin.com/feed/",
		VoyagerPayloads: []VoyagerPayload{{
			URL:  "https://www.linkedin.com/voyager/api/graphql?queryId=feed",
			Body: json.RawMessage(voyagerJSON),
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch failed: %v", err)
	}
	if res.Counts["profiles"] < 1 || res.Counts["organizations"] != 1 || res.Counts["connections"] != 1 || res.Counts["posts"] != 1 || res.Counts["comments"] != 1 || res.Counts["messages"] != 1 || res.Counts["notifications"] != 1 {
		t.Fatalf("unexpected counts: %+v", res.Counts)
	}

	// Re-ingest a weak feed reference for Ada (by URL only) and verify alias resolution
	// finds the SAME profile and NEVER regresses rich fields.
	_, err = IngestBatch(app, IngestBatchRequest{
		Source: "extension",
		Profiles: []ProfileInput{{
			ProfileURL:  "https://www.linkedin.com/in/ada-lovelace/",
			FullName:    "Ada Lovelace",
			Headline:    "Short card headline",
			DetailLevel: "ref",
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("second IngestBatch failed: %v", err)
	}

	adaID := RecordID("profiles", "urn:li:fsd_profile:ACoAAABBB111")
	adaRec, err := app.FindRecordById("profiles", adaID)
	if err != nil {
		t.Fatalf("find ada profile: %v", err)
	}
	if got := adaRec.GetString("about"); !strings.Contains(got, "analytical engines") {
		t.Fatalf("expected full about preserved, got %q", got)
	}
	if got := adaRec.GetString("headline"); got != "Principal Systems Architect" {
		t.Fatalf("weak ref overwrote full headline: got %q", got)
	}
	allAdas, err := app.FindRecordsByFilter("profiles", "public_id = 'ada-lovelace'", "", 10, 0)
	if err != nil || len(allAdas) != 1 {
		t.Fatalf("expected exactly 1 profile for ada-lovelace, got %d (%v)", len(allAdas), err)
	}
}

func TestCSVImportConnectionsAndMessages(t *testing.T) {
	app, _ := newTestApp(t)

	connCSV := `Notes:
"When exporting your connection data, you may notice that some of the email addresses are missing."

First Name,Last Name,URL,Email Address,Company,Position,Connected On
Marco,Rossi,https://www.linkedin.com/in/marco-rossi,marco@example.com,Acme AI,CTO,15 Nov 2025
Elena,Bianchi,https://www.linkedin.com/in/elena-bianchi,,Beta Corp,VP Product,02 Dec 2025
`
	res, err := ImportLinkedInCSV(app, "auto", "Connections.csv", []byte(connCSV))
	if err != nil {
		t.Fatalf("connections csv import failed: %v", err)
	}
	if res.Counts["connections"] != 2 {
		t.Fatalf("expected 2 connections, got %+v", res.Counts)
	}
	if _, err := ImportLinkedInCSV(app, "auto", "Connections.csv", []byte(connCSV)); err != nil {
		t.Fatalf("second csv import failed: %v", err)
	}
	n, err := app.CountRecords("connections")
	if err != nil || n != 2 {
		t.Fatalf("expected 2 connection rows after idempotent re-import, got %d (%v)", n, err)
	}

	msgCSV := `CONVERSATION ID,CONVERSATION TITLE,FROM,SENDER PROFILE URL,TO,RECIPIENT PROFILE URLS,DATE,SUBJECT,CONTENT,FOLDER
2-conv-xyz,Intro,Marco Rossi,https://www.linkedin.com/in/marco-rossi,Owner,https://www.linkedin.com/in/owner,2025-12-10 09:30:00 UTC,Hello,Ciao! Sentiamoci la prossima settimana.,INBOX
`
	mRes, err := ImportLinkedInCSV(app, "auto", "messages.csv", []byte(msgCSV))
	if err != nil {
		t.Fatalf("messages csv import failed: %v", err)
	}
	if mRes.Counts["messages"] != 1 {
		t.Fatalf("expected 1 message, got %+v", mRes.Counts)
	}
}

func TestIngestTokenWriteOnlyAndRevocation(t *testing.T) {
	app, mux := newTestApp(t)

	plain, meta, err := CreateIngestToken(app, "Work Laptop Chrome")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}
	if !strings.HasPrefix(plain, "pulse_ing_") {
		t.Fatalf("unexpected token prefix: %q", plain)
	}

	// 1. Ping with X-Pulse-Ingest-Token succeeds.
	req := httptest.NewRequest(http.MethodGet, "/api/ingest/ping", nil)
	req.Header.Set("X-Pulse-Ingest-Token", plain)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/ingest/ping, got %d: %s", rec.Code, rec.Body.String())
	}

	// 2. Batch ingest with X-Pulse-Ingest-Token succeeds.
	body := `{"source":"extension","surface":"profile","profiles":[{"public_id":"test-person","full_name":"Test Person","headline":"Founder","detail_level":"card"}]}`
	req = httptest.NewRequest(http.MethodPost, "/api/ingest/batch", bytes.NewBufferString(body))
	req.Header.Set("X-Pulse-Ingest-Token", plain)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/ingest/batch, got %d: %s", rec.Code, rec.Body.String())
	}

	// 3. Ingest token MUST NOT grant read access to /api/pulse/read.
	req = httptest.NewRequest(http.MethodPost, "/api/pulse/read", bytes.NewBufferString(`{"op":"stats.overview"}`))
	req.Header.Set("X-Pulse-Ingest-Token", plain)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized && rec.Code != http.StatusForbidden {
		t.Fatalf("write-only ingest token must be refused on /api/pulse/read, got %d", rec.Code)
	}

	// 4. Revoke token and confirm /api/ingest/batch is immediately rejected.
	if _, err := RevokeIngestToken(app, meta.ID); err != nil {
		t.Fatalf("RevokeIngestToken: %v", err)
	}
	req = httptest.NewRequest(http.MethodPost, "/api/ingest/batch", bytes.NewBufferString(body))
	req.Header.Set("X-Pulse-Ingest-Token", plain)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("revoked token must return 401, got %d", rec.Code)
	}
}

func TestValidateIngestTokenThrottlesLastUsedAtWrites(t *testing.T) {
	app, _ := newTestApp(t)

	plain, meta, err := CreateIngestToken(app, "Throttle Check")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}

	// First validation sets last_used_at.
	got1, ok := ValidateIngestToken(app, plain)
	if !ok || got1 == nil || got1.LastUsedAt == "" {
		t.Fatalf("expected initial validation to populate last_used_at, got ok=%v meta=%+v", ok, got1)
	}

	// Set last_used_at to 30 minutes ago (within 1-hour throttle window) and verify no write occurs.
	recent := time.Now().UTC().Add(-30 * time.Minute).Format(time.RFC3339)
	rec, err := app.FindRecordById("ingest_tokens", meta.ID)
	if err != nil {
		t.Fatalf("FindRecordById: %v", err)
	}
	rec.Set("last_used_at", recent)
	if err := app.Save(rec); err != nil {
		t.Fatalf("Save recent last_used_at: %v", err)
	}

	got2, ok := ValidateIngestToken(app, plain)
	if !ok || got2 == nil {
		t.Fatalf("expected second validation to succeed")
	}
	if got2.LastUsedAt != recent {
		t.Fatalf("expected last_used_at to stay %q within throttle window, got %q", recent, got2.LastUsedAt)
	}

	// Set last_used_at to 65 minutes ago (past 1-hour throttle window).
	stale := time.Now().UTC().Add(-65 * time.Minute).Format(time.RFC3339)
	rec.Set("last_used_at", stale)
	if err := app.Save(rec); err != nil {
		t.Fatalf("Save stale last_used_at: %v", err)
	}

	// Read-only validation must NOT update last_used_at even when stale.
	gotRO, ok := ValidateIngestTokenReadOnly(app, plain)
	if !ok || gotRO == nil {
		t.Fatalf("expected read-only validation to succeed")
	}
	if gotRO.LastUsedAt != stale {
		t.Fatalf("expected read-only validation to leave stale last_used_at %q untouched, got %q", stale, gotRO.LastUsedAt)
	}

	// Write validation past the 1-hour throttle window refreshes last_used_at.
	got3, ok := ValidateIngestToken(app, plain)
	if !ok || got3 == nil {
		t.Fatalf("expected third validation to succeed")
	}
	if got3.LastUsedAt == stale {
		t.Fatalf("expected stale last_used_at %q to be refreshed", stale)
	}
}

func TestIngestHandlesCaseInsensitiveNaturalKeyCollisions(t *testing.T) {
	app, _ := newTestApp(t)

	// Seed a legacy profile whose natural_key differs only by casing from the canonical URN/slug
	// (causing a different RecordID hash while colliding on SQLite's COLLATE NOCASE unique index).
	profCol, err := app.FindCollectionByNameOrId("profiles")
	if err != nil {
		t.Fatalf("FindCollectionByNameOrId profiles: %v", err)
	}
	legacy := core.NewRecord(profCol)
	legacy.Id = RecordID("profiles", "urn:li:fsd_profile:acoaabtestcase1234567890")
	legacy.Set("natural_key", "urn:li:fsd_profile:acoaabtestcase1234567890")
	legacy.Set("full_name", "Legacy Case User")
	legacy.Set("detail_level", "ref")
	legacy.Set("detail_rank", 1)
	if err := app.Save(legacy); err != nil {
		t.Fatalf("save legacy profile: %v", err)
	}

	res, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "profile",
		Profiles: []ProfileInput{
			{
				MemberURN:   "urn:li:fsd_profile:ACoAABTestCase1234567890",
				PublicID:    "legacy-case-user",
				FullName:    "Legacy Case User",
				Headline:    "Founder at TestCo",
				DetailLevel: "full",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("IngestBatch failed on case-insensitive natural_key collision: %v", err)
	}
	if res.Counts["profiles"] != 1 {
		t.Fatalf("expected 1 profile upserted, got %+v", res.Counts)
	}
}
