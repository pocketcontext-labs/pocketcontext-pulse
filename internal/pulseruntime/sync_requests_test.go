package pulseruntime

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestSyncRequestsLifecycleAndAuth(t *testing.T) {
	resetSyncRequestsForTest()
	defer resetSyncRequestsForTest()

	app, mux := newTestApp(t)

	// 1. Rejects non-LinkedIn and sensitive URLs.
	if _, err := CreateSyncRequest("https://evil.example/in/alice/", "profile"); err == nil {
		t.Fatalf("expected error for non-LinkedIn URL")
	}
	if _, err := CreateSyncRequest("https://www.linkedin.com/checkpoint/challenge/", "profile"); err == nil {
		t.Fatalf("expected error for blocked LinkedIn path")
	}

	// 2. Creates valid sync requests for experience, post, chat, and mirror pages.
	srExp, err := CreateSyncRequest("https://www.linkedin.com/in/rodrigue-sch%C3%A4fer-98a92584/details/experience/?trk=foo", "experience")
	if err != nil {
		t.Fatalf("CreateSyncRequest experience failed: %v", err)
	}
	if srExp.URL != "https://www.linkedin.com/in/rodrigue-sch%C3%A4fer-98a92584/details/experience/" || srExp.Kind != "experience" {
		t.Fatalf("unexpected experience sync request: %+v", srExp)
	}

	srPost, err := CreateSyncRequest("https://www.linkedin.com/posts/self-host-n8n-share-7490336391864938496-Vq7s/", "post")
	if err != nil {
		t.Fatalf("CreateSyncRequest post failed: %v", err)
	}
	if srPost.Kind != "post" {
		t.Fatalf("unexpected post sync request: %+v", srPost)
	}

	// 3. Unauthenticated GET /api/ingest/sync-requests returns 401.
	unauthReq := httptest.NewRequest(http.MethodGet, "/api/ingest/sync-requests", nil)
	unauthRec := httptest.NewRecorder()
	mux.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", unauthRec.Code)
	}

	// 4. Authenticated extension matches and consumes the experience request.
	plainToken, _, err := CreateIngestToken(app, "Sync Test")
	if err != nil {
		t.Fatalf("CreateIngestToken failed: %v", err)
	}
	checkURL := "/api/ingest/sync-requests?consume=1&url=" + url.QueryEscape("https://www.linkedin.com/in/rodrigue-sch%C3%A4fer-98a92584/details/experience/")
	req := httptest.NewRequest(http.MethodGet, checkURL, nil)
	req.Header.Set("X-Pulse-Ingest-Token", plainToken)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Matched bool         `json:"matched"`
		Request *SyncRequest `json:"request"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal failed: %v", err)
	}
	if !resp.Matched || resp.Request == nil || resp.Request.Kind != "experience" {
		t.Fatalf("expected matched experience request, got %+v", resp)
	}

	// Second call with same URL should NOT match (consumed).
	req2 := httptest.NewRequest(http.MethodGet, checkURL, nil)
	req2.Header.Set("X-Pulse-Ingest-Token", plainToken)
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	var resp2 struct {
		Matched bool `json:"matched"`
	}
	_ = json.Unmarshal(rec2.Body.Bytes(), &resp2)
	if resp2.Matched {
		t.Fatalf("expected consumed request not to match twice")
	}

	// 5. Post request matches even when LinkedIn redirects /posts/...-749033... -> /feed/update/urn:li:activity:749033...!
	matchedPost, ok := MatchSyncRequest("https://www.linkedin.com/feed/update/urn:li:activity:7490336391864938496/?utm=1", true)
	if !ok || matchedPost == nil || matchedPost.Kind != "post" {
		t.Fatalf("expected snowflake post redirect match, got ok=%v req=%+v", ok, matchedPost)
	}

	// 6. Company search & multi-step resource plan sanitization + matching.
	srPlan, err := CreateSyncRequestWithPlan(
		"https://www.linkedin.com/search/results/companies/?keywords=AppsFlyer&origin=GLOBAL",
		"company_search",
		"AppsFlyer",
		[]SyncStep{
			{URL: "https://www.linkedin.com/search/results/companies/?keywords=AppsFlyer", Kind: "company_search", Label: "AppsFlyer"},
			{URL: "https://www.linkedin.com/in/nir-rubinstein/", Kind: "profile", Label: "Nir Rubinstein"},
			{URL: "https://www.linkedin.com/in/nir-rubinstein/details/experience/", Kind: "experience", Label: "Nir Rubinstein (Experience)"},
			{URL: "https://www.linkedin.com/checkpoint/challenge/", Kind: "profile", Label: "blocked"},
			{URL: "https://evil.example/in/bob/", Kind: "profile", Label: "external"},
		},
	)
	if err != nil {
		t.Fatalf("CreateSyncRequestWithPlan failed: %v", err)
	}
	if srPlan.URL != "https://www.linkedin.com/search/results/companies/?keywords=AppsFlyer" {
		t.Fatalf("expected preserved keywords on company search URL, got %q", srPlan.URL)
	}
	if len(srPlan.Steps) != 3 {
		t.Fatalf("expected 3 safe sanitized steps (blocked/external dropped), got %d: %+v", len(srPlan.Steps), srPlan.Steps)
	}
	matchedComp, ok := MatchSyncRequest("https://www.linkedin.com/search/results/companies/?keywords=AppsFlyer&sid=xyz", true)
	if !ok || matchedComp == nil || matchedComp.Kind != "company_search" || len(matchedComp.Steps) != 3 {
		t.Fatalf("expected company search multi-step match, got ok=%v req=%+v", ok, matchedComp)
	}

	// 7. Company /about/ matches /company/<slug>/ redirect but does not collide with /posts/.
	if _, err := CreateSyncRequest("https://www.linkedin.com/company/appsflyer/about/", "company"); err != nil {
		t.Fatalf("CreateSyncRequest company about failed: %v", err)
	}
	if _, ok := MatchSyncRequest("https://www.linkedin.com/company/appsflyer/posts/", false); ok {
		t.Fatalf("company about sync should not match /posts/")
	}
	if matchedAbout, ok := MatchSyncRequest("https://www.linkedin.com/company/appsflyer/", true); !ok || matchedAbout.Kind != "company" {
		t.Fatalf("expected company about to match company base redirect, got ok=%v req=%+v", ok, matchedAbout)
	}

	// 8. GET /api/ingest/sync-requests?known=connections returns already-synced public_id slugs.
	if _, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "connections",
		Connections: []ConnectionInput{
			{ProfilePublicID: "Ada-Lovelace", ProfileName: "Ada Lovelace", Status: "connected"},
		},
	}, "extension"); err != nil {
		t.Fatalf("IngestBatch connection failed: %v", err)
	}
	knownReq := httptest.NewRequest(http.MethodGet, "/api/ingest/sync-requests?known=connections", nil)
	knownReq.Header.Set("X-Pulse-Ingest-Token", plainToken)
	knownRec := httptest.NewRecorder()
	mux.ServeHTTP(knownRec, knownReq)
	if knownRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for known=connections, got %d: %s", knownRec.Code, knownRec.Body.String())
	}
	var knownResp struct {
		Kind  string   `json:"kind"`
		Total int      `json:"total"`
		Slugs []string `json:"slugs"`
	}
	if err := json.Unmarshal(knownRec.Body.Bytes(), &knownResp); err != nil {
		t.Fatalf("unmarshal known response: %v", err)
	}
	if knownResp.Kind != "connections" || knownResp.Total != 1 || len(knownResp.Slugs) != 1 || knownResp.Slugs[0] != "ada-lovelace" {
		t.Fatalf("unexpected known=connections response: %+v", knownResp)
	}
}
