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
}
