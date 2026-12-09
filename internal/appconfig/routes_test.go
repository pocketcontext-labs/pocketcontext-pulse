package appconfig

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver/routepolicytest"
	"pc-pulse/internal/pulseruntime"
)

func TestPulsePublicPolicy(t *testing.T) {
	routepolicytest.Check(t, PublicRoute(nil), append(routepolicytest.CommonDenied(),
		routepolicytest.Case{Method: "GET", Path: "/api/realtime"},
		routepolicytest.Case{Method: "POST", Path: "/api/host/login"},
		routepolicytest.Case{Method: "GET", Path: "/api/collections/pulse_events/records"},
		routepolicytest.Case{Method: "GET", Path: "/assets/nested/index.js"},
		routepolicytest.Case{Method: "GET", Path: "/join/secret/debug"},
		routepolicytest.Case{Method: "POST", Path: "/api/events/event/snapshot"},
		routepolicytest.Case{Method: "GET", Path: "/api/events/event/votes"},
		routepolicytest.Case{Method: "GET", Path: "/present/existing-id", Allow: true},
		routepolicytest.Case{Method: "GET", Path: "/moderate/existing-id", Allow: true},
		routepolicytest.Case{Method: "GET", Path: "/join/existing-token", Allow: true},
		routepolicytest.Case{Method: "GET", Path: "/assets/index-ABCD.js", Allow: true},
		routepolicytest.Case{Method: "POST", Path: "/api/join", Allow: true},
		routepolicytest.Case{Method: "POST", Path: "/api/events/event/votes", Allow: true},
		routepolicytest.Case{Method: "POST", Path: "/api/events/event/questions", Allow: true},
		routepolicytest.Case{Method: "POST", Path: "/api/events/event/commands", Allow: true},
		routepolicytest.Case{Method: "GET", Path: "/api/events/event/report.csv", Allow: true},
	))
}

const testHost = "pulse.example.test"

type headers map[string]string

func eventHeaders(role, token string) headers {
	return headers{"X-Pulse-Role": role, "X-Pulse-Event-Token": token}
}

func hostedTestPulse(t *testing.T, proxy *appserver.HostedProxy) (*appserver.TestServer, headers) {
	t.Helper()
	rt, err := NewRuntime()
	if err != nil {
		t.Fatal(err)
	}
	app := core.NewBaseApp(core.BaseAppConfig{DataDir: t.TempDir()})
	if err := app.Bootstrap(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.ResetBootstrapState() })
	if err := app.RunAllMigrations(); err != nil {
		t.Fatal(err)
	}
	pulseruntime.RegisterStore(app, pulseruntime.NewStore(app, nil))
	users, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatal(err)
	}
	owner := core.NewRecord(users)
	owner.SetEmail("pulse-owner@example.test")
	owner.SetVerified(true)
	owner.SetRandomPassword()
	if err := app.Save(owner); err != nil {
		t.Fatal(err)
	}

	s, err := rt.NewTestServer(app, appserver.TestServerOptions{
		Domain:      testHost,
		Hosted:      true,
		HostedProxy: proxy,
		Cache:       t.TempDir(),
		ReaderDir:   filepath.Join("ui", "dist"),
		HostedConfig: &appserver.HostedConfig{
			OwnerEmail:     owner.Email(),
			SendSignInCode: func(string) error { return nil },
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	owner, err = app.FindRecordById("users", owner.Id)
	if err != nil {
		t.Fatal(err)
	}
	token, err := owner.NewAuthToken()
	if err != nil {
		t.Fatal(err)
	}
	return s, headers{"Authorization": "Bearer " + token}
}

func doRequest(t *testing.T, h http.Handler, method, path string, auth headers, input object, expected int) *httptest.ResponseRecorder {
	t.Helper()
	var body io.Reader
	if input != nil {
		payload, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		body = strings.NewReader(string(payload))
	}
	request := httptest.NewRequest(method, "https://"+testHost+path, body)
	if input != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	for key, value := range auth {
		request.Header.Set(key, value)
	}
	out := httptest.NewRecorder()
	h.ServeHTTP(out, request)
	if out.Code != expected {
		t.Fatalf("%s %s: got %d, want %d. %s", method, path, out.Code, expected, out.Body.String())
	}
	return out
}

func decode(t *testing.T, out *httptest.ResponseRecorder) object {
	t.Helper()
	var data object
	if err := json.Unmarshal(out.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	return data
}

func TestHostedPulseRouteBoundaryAndLiveRevocation(t *testing.T) {
	s, owner := hostedTestPulse(t, nil)
	public := s.Public()
	for _, c := range routepolicytest.CommonDenied() {
		doRequest(t, public, c.Method, c.Path, owner, nil, 404)
	}
	doRequest(t, public, "GET", "/api/realtime", owner, nil, 404)
	doRequest(t, public, "POST", "/api/host/login", nil, nil, 404)
	doRequest(t, public, "POST", "/api/collections/users/auth-with-password", nil, nil, 404)
	doRequest(t, public, "GET", "/api/bundle/auth-mode", nil, nil, 200)
	doRequest(t, public, "GET", "/api/events", nil, nil, 401)
	doRequest(t, public, "GET", "/api/events", headers{"Authorization": "Bearer invalid"}, nil, 401)
	doRequest(t, public, "GET", "/api/events", owner, nil, 200)
	doRequest(t, public, "POST", "/api/join", headers{
		"Origin": "https://other.example.test", "X-Forwarded-Host": testHost,
	}, nil, 403)

	create := decode(t, doRequest(t, public, "POST", "/api/events", owner, object{
		"title": "Synthetic event", "question": "Pick one", "options": []string{"Yes", "No"}, "requestId": "create-1",
	}, 201))
	event := create["event"].(object)
	path := "/api/events/" + event["id"].(string)
	for _, link := range []string{
		"/", "/join", "/join/" + event["joinLink"].(string),
		"/present/" + event["id"].(string), "/moderate/" + event["id"].(string),
	} {
		page := doRequest(t, public, "GET", link, nil, nil, 200)
		if page.Header().Get("Referrer-Policy") != "no-referrer" || page.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("unsafe screen headers for %s: %v", link, page.Header())
		}
	}

	displayToken := event["displayToken"].(string)
	display := eventHeaders("display", displayToken)
	moderator := eventHeaders("moderator", event["moderatorToken"].(string))
	joined := decode(t, doRequest(t, public, "POST", "/api/join", nil, object{"link": event["joinLink"]}, 200))
	participant := eventHeaders("participant", joined["token"].(string))
	doRequest(t, public, "GET", path+"/snapshot", display, nil, 200)
	doRequest(t, public, "GET", path+"/snapshot", eventHeaders("moderator", displayToken), nil, 401)
	doRequest(t, public, "GET", "/api/events/wrong/snapshot", display, nil, 401)
	doRequest(t, public, "GET", path+"/stream?role=display&token="+displayToken, nil, nil, 401)
	doRequest(t, public, "GET", path+"/report.csv", display, nil, 403)
	doRequest(t, public, "GET", path+"/report.csv", owner, nil, 409)
	doRequest(t, public, "POST", path+"/votes", display, object{}, 403)
	doRequest(t, public, "POST", path+"/commands", moderator, object{"action": "close_event", "expectedRevision": event["revision"]}, 403)

	question := "Is this waiting for review?"
	doRequest(t, public, "POST", path+"/questions", participant, object{"text": question, "requestId": "question-1"}, 200)
	audience := doRequest(t, public, "GET", path+"/snapshot", display, nil, 200)
	if strings.Contains(audience.Body.String(), question) || strings.Contains(audience.Body.String(), "moderatorToken") {
		t.Fatalf("display projection leaked private data: %s", audience.Body)
	}
	queue := decode(t, doRequest(t, public, "GET", path+"/snapshot", moderator, nil, 200))
	pending := queue["questions"].([]any)[0].(object)
	approval := decode(t, doRequest(t, public, "POST", path+"/commands", moderator, object{
		"action": "approve_question", "questionId": pending["id"], "expectedRevision": queue["event"].(object)["revision"],
	}, 200))

	// Use a real net/http response through the Core and PocketBase wrappers
	// to observe flushing while the request is still open.
	server := httptest.NewServer(public)
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+path+"/stream", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Host = testHost
	for k, v := range display {
		req.Header.Set(k, v)
	}
	response, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != 200 || !strings.HasPrefix(response.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("stream response: %s", response.Status)
	}
	reader := bufio.NewReader(response.Body)
	next := func(want string) {
		t.Helper()
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				t.Fatalf("waiting for %q: %v", want, err)
			}
			if strings.Contains(line, want) {
				return
			}
		}
	}
	next("event: snapshot")
	next(question)
	doRequest(t, public, "POST", path+"/commands", owner, object{
		"action": "revoke_display", "expectedRevision": approval["event"].(object)["revision"],
	}, 200)
	next("event: access-revoked")
	doRequest(t, public, "GET", path+"/snapshot", display, nil, 401)
}

func TestJoinBudgetBeforeBodyRead(t *testing.T) {
	s, _ := hostedTestPulse(t, nil)
	for i := 0; i < 121; i++ {
		req := httptest.NewRequest("POST", "https://"+testHost+"/api/join", strings.NewReader("invalid"))
		req.Header.Set("X-Forwarded-For", fmt.Sprintf("192.0.2.%d", i))
		res := httptest.NewRecorder()
		s.Public().ServeHTTP(res, req)
		if i < 120 && res.Code != 415 {
			t.Fatalf("request %d returned %d, want 415", i, res.Code)
		}
		if i == 120 && (res.Code != 429 || res.Header().Get("Retry-After") == "") {
			t.Fatalf("budget result %d, headers %v", res.Code, res.Header())
		}
	}
}

func TestTrustedJoinAddressUsesNearestProxyEntry(t *testing.T) {
	proxy, err := appserver.ParseHostedProxy(appserver.HostedProxyXForwardedFor, "192.0.2.0/24")
	if err != nil {
		t.Fatal(err)
	}
	s, _ := hostedTestPulse(t, proxy)
	for i := 0; i < 121; i++ {
		req := httptest.NewRequest("POST", "https://"+testHost+"/api/join", nil)
		req.Header.Set("X-Forwarded-For", fmt.Sprintf("10.0.0.%d, 203.0.113.1", i))
		res := httptest.NewRecorder()
		s.Public().ServeHTTP(res, req)
		if i == 120 && res.Code != 429 {
			t.Fatalf("spoofed first address bypassed budget: %d", res.Code)
		}
	}
	req := httptest.NewRequest("POST", "https://"+testHost+"/api/join", nil)
	req.Header.Set("X-Forwarded-For", "203.0.113.2")
	res := httptest.NewRecorder()
	s.Public().ServeHTTP(res, req)
	if res.Code != 415 {
		t.Fatalf("second trusted client inherited the first client's budget: %d", res.Code)
	}
}
