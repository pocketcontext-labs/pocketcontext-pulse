package client

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tests"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/database"
	assets "github.com/pocketcontext-labs/pocketcontext-pulse"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/appconfig"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/buildinfo"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/pocketcontext/server"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/pulseruntime"
)

var opTokenPattern = regexp.MustCompile(`[a-z][a-z0-9_]*\.[a-z0-9_]+(?:\.[a-z0-9_]+)*`)

func extractTagOps(tag string) map[string]bool {
	out := map[string]bool{}
	for _, tok := range opTokenPattern.FindAllString(tag, -1) {
		out[tok] = true
	}
	return out
}

func TestMCPSchemaMatchesCanonicalOps(t *testing.T) {
	readField, ok := reflect.TypeOf(mcpPulseReadInput{}).FieldByName("Op")
	if !ok {
		t.Fatal("mcpPulseReadInput missing Op field")
	}
	readTag := readField.Tag.Get("jsonschema")
	readTagOps := extractTagOps(readTag)

	canonicalRead := map[string]bool{}
	for _, op := range pulseruntime.ReadOps() {
		if canonicalRead[op] {
			t.Errorf("duplicate op %q in pulseruntime.ReadOps()", op)
		}
		canonicalRead[op] = true
		if !readTagOps[op] {
			t.Errorf("read op %q is in pulseruntime.ReadOps() but missing from mcpPulseReadInput jsonschema tag: %q", op, readTag)
		}
	}
	for op := range readTagOps {
		if !canonicalRead[op] {
			t.Errorf("read op %q is in mcpPulseReadInput jsonschema tag but missing from pulseruntime.ReadOps()", op)
		}
	}

	writeField, ok := reflect.TypeOf(mcpPulseWriteInput{}).FieldByName("Op")
	if !ok {
		t.Fatal("mcpPulseWriteInput missing Op field")
	}
	writeTag := writeField.Tag.Get("jsonschema")
	writeTagOps := extractTagOps(writeTag)

	canonicalWrite := map[string]bool{}
	for _, op := range pulseruntime.WriteOps() {
		if canonicalWrite[op] {
			t.Errorf("duplicate op %q in pulseruntime.WriteOps()", op)
		}
		canonicalWrite[op] = true
		if !writeTagOps[op] {
			t.Errorf("write op %q is in pulseruntime.WriteOps() but missing from mcpPulseWriteInput jsonschema tag: %q", op, writeTag)
		}
	}
	for op := range writeTagOps {
		if !canonicalWrite[op] {
			t.Errorf("write op %q is in mcpPulseWriteInput jsonschema tag but missing from pulseruntime.WriteOps()", op)
		}
	}

	for _, want := range []string{"/api/pulse/portable-backup", "/api/pulse/portable-restore"} {
		if !strings.Contains(mcpInstructions, want) {
			t.Errorf("mcpInstructions must document portable endpoint %q", want)
		}
	}
}

func newBootstrappedPulseTestApp(t *testing.T) (*tests.TestApp, http.Handler, string) {
	t.Helper()
	app, err := tests.NewTestAppWithConfig(core.BaseAppConfig{
		DataDir:   t.TempDir(),
		DBConnect: database.Connect,
	})
	if err != nil {
		t.Fatalf("NewTestAppWithConfig: %v", err)
	}
	t.Cleanup(app.Cleanup)

	usersCol, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		usersCol = core.NewAuthCollection("users")
		if err := app.Save(usersCol); err != nil {
			t.Fatalf("create users collection: %v", err)
		}
	}
	owner := core.NewRecord(usersCol)
	owner.SetEmail("owner@example.com")
	owner.SetPassword("synthetic-strong-password-123")
	if err := app.Save(owner); err != nil {
		t.Fatalf("save owner user: %v", err)
	}
	token, err := owner.NewAuthToken()
	if err != nil {
		t.Fatalf("NewAuthToken: %v", err)
	}

	serverJSON, err := assets.Assets.ReadFile("server.json")
	if err != nil {
		t.Fatalf("read embedded server.json: %v", err)
	}
	liveDB := filepath.Join(app.DataDir(), "data.db")
	server.RegisterDatabaseBytes(app, serverJSON, liveDB)
	if err := pulseruntime.Register(app, appserver.RegisterContext{LivePath: liveDB}); err != nil {
		t.Fatalf("pulseruntime.Register: %v", err)
	}

	r, err := apis.NewRouter(app)
	if err != nil {
		t.Fatalf("apis.NewRouter: %v", err)
	}
	se := &core.ServeEvent{App: app, Router: r}
	if err := app.OnServe().Trigger(se); err != nil {
		t.Fatalf("app.OnServe().Trigger: %v", err)
	}
	mux, err := r.BuildMux()
	if err != nil {
		t.Fatalf("r.BuildMux: %v", err)
	}
	return app, mux, token
}

func TestAllCanonicalReadOpsDispatch(t *testing.T) {
	app, _, _ := newBootstrappedPulseTestApp(t)

	req := httptest.NewRequest(http.MethodPost, "https://pulse.example.test/api/pulse/read", nil)
	for _, op := range pulseruntime.ReadOps() {
		_, err := pulseruntime.DispatchRead(app, req, op, map[string]any{})
		if err != nil && strings.Contains(err.Error(), "unknown read op") {
			t.Errorf("ReadOps() contains op %q which DispatchRead does not handle: %v", op, err)
		}
	}

	infoAny, err := pulseruntime.DispatchRead(app, req, "workspace.info", map[string]any{})
	if err != nil {
		t.Fatalf("workspace.info failed: %v", err)
	}
	info, ok := infoAny.(map[string]any)
	if !ok {
		t.Fatalf("workspace.info returned %T, want map[string]any", infoAny)
	}
	readOps, _ := info["read_ops"].([]string)
	if !reflect.DeepEqual(readOps, pulseruntime.ReadOps()) {
		t.Errorf("workspace.info read_ops mismatch: got %v, want %v", readOps, pulseruntime.ReadOps())
	}
	writeOps, _ := info["write_ops"].([]string)
	if !reflect.DeepEqual(writeOps, pulseruntime.WriteOps()) {
		t.Errorf("workspace.info write_ops mismatch: got %v, want %v", writeOps, pulseruntime.WriteOps())
	}
	pb, ok := info["portable_backup"].(map[string]any)
	if !ok {
		t.Fatalf("workspace.info missing portable_backup metadata: %#v", info["portable_backup"])
	}
	if pb["format"] != "drop-backup/v1" || pb["backup_path"] != "/api/pulse/portable-backup" || pb["restore_path"] != "/api/pulse/portable-restore" {
		t.Errorf("unexpected portable_backup metadata: %#v", pb)
	}
	if maxBytes, ok := pb["max_bytes"].(int64); !ok || maxBytes != 256<<20 {
		t.Errorf("unexpected portable_backup max_bytes: %#v (%T)", pb["max_bytes"], pb["max_bytes"])
	}
}

func newTestMCPHandler(t *testing.T, api http.Handler, token string) http.Handler {
	t.Helper()
	cfg, err := appconfig.LoadPublicConfig()
	if err != nil {
		t.Fatalf("LoadPublicConfig: %v", err)
	}
	srv := mcp.NewServer(&mcp.Implementation{Name: appconfig.Identity.DisplayName, Version: buildinfo.Version}, &mcp.ServerOptions{
		Instructions: mcpInstructions,
		Capabilities: &mcp.ServerCapabilities{Tools: &mcp.ToolCapabilities{}},
	})
	srv.AddReceivingMiddleware(observeMCPMethods)
	addMCPTools(srv, api, cfg)
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return srv }, &mcp.StreamableHTTPOptions{
		Stateless:                    true,
		JSONResponse:                 true,
		MaxRequestBodyBytes:          mcpInputLimit,
		PropagateRequestCancellation: true,
		DisableLocalhostProtection:   true,
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		caller := &mcpCaller{ctx: r.Context(), host: r.Host, token: token}
		handler.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), mcpRequestContextKey{}, caller)))
	})
}

func callMCPTool(t *testing.T, h http.Handler, toolName string, arguments map[string]any) map[string]any {
	t.Helper()
	payload := map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      toolName,
			"arguments": arguments,
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal MCP request: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "https://pulse.example.test/mcp", bytes.NewReader(body))
	req.Host = "pulse.example.test"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("MCP %s HTTP %d: %s", toolName, rec.Code, rec.Body.String())
	}

	var rpcResp struct {
		Error *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
		Result *struct {
			IsError bool `json:"isError"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &rpcResp); err != nil {
		t.Fatalf("unmarshal MCP %s response: %v\nbody=%s", toolName, err, rec.Body.String())
	}
	if rpcResp.Error != nil {
		t.Fatalf("MCP %s JSON-RPC error %d: %s", toolName, rpcResp.Error.Code, rpcResp.Error.Message)
	}
	if rpcResp.Result == nil || len(rpcResp.Result.Content) == 0 {
		t.Fatalf("MCP %s empty result: %s", toolName, rec.Body.String())
	}
	if rpcResp.Result.IsError {
		t.Fatalf("MCP %s returned tool error: %s", toolName, rpcResp.Result.Content[0].Text)
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(rpcResp.Result.Content[0].Text), &out); err != nil {
		t.Fatalf("unmarshal MCP %s text JSON: %v\ntext=%s", toolName, err, rpcResp.Result.Content[0].Text)
	}
	return out
}

func TestMCPEndToEndParity(t *testing.T) {
	app, apiMux, token := newBootstrappedPulseTestApp(t)

	// Seed representative LinkedIn records (profile + experience + conversation + message + post + follow + catchup).
	_, err := pulseruntime.IngestBatch(app, pulseruntime.IngestBatchRequest{
		Source:  "extension",
		Surface: "profile",
		PageURL: "https://www.linkedin.com/in/ada-lovelace/",
		Profiles: []pulseruntime.ProfileInput{{
			MemberURN:      "urn:li:fsd_profile:ACoAAPARITY001",
			PublicID:       "ada-lovelace",
			ProfileURL:     "https://www.linkedin.com/in/ada-lovelace/",
			FullName:       "Ada Lovelace",
			FirstName:      "Ada",
			LastName:       "Lovelace",
			Headline:       "Principal Analytical Engine Architect",
			CurrentCompany: "Analytical Inc",
			CurrentTitle:   "Principal Architect",
			DetailLevel:    "card",
			Experiences: []pulseruntime.ExperienceInput{{
				Title:       "Principal Architect",
				CompanyName: "Analytical Inc",
				CompanySlug: "analytical-inc",
				IsCurrent:   true,
			}},
		}},
		Conversations: []pulseruntime.ConversationInput{{
			ConversationURN:  "urn:li:messagingThread:2-parityconv001",
			Title:            "Ada Lovelace",
			ParticipantNames: "Ada Lovelace",
			LastMessageText:  "Let us verify full MCP parity.",
		}},
		Posts: []pulseruntime.PostInput{{
			PostURN:    "urn:li:activity:7280000000000000001",
			AuthorName: "Ada Lovelace",
			Text:       "Shipping complete UI, HTTP API, and MCP parity in PocketContext Pulse.",
			URL:        "https://www.linkedin.com/feed/update/urn:li:activity:7280000000000000001/",
			IsMine:     true,
		}},
	}, "extension")
	if err != nil {
		t.Fatalf("seed IngestBatch: %v", err)
	}

	adaID := pulseruntime.RecordID("profiles", "urn:li:fsd_profile:ACoAAPARITY001")
	convID := pulseruntime.RecordID("conversations", "urn:li:messagingThread:2-parityconv001")

	mcpHandler := newTestMCPHandler(t, apiMux, token)

	// 1. pulse_read across core & newly wired ops.
	readCases := []struct {
		op    string
		input map[string]any
	}{
		{"workspace.info", map[string]any{}},
		{"stats.overview", map[string]any{}},
		{"search.global", map[string]any{"query": "Ada"}},
		{"follow.list", map[string]any{"limit": 10}},
		{"catchup.list", map[string]any{"limit": 10}},
		{"my_posts.list", map[string]any{"limit": 10}},
		{"tracked_post.list", map[string]any{"limit": 10}},
		{"enrichment.queue", map[string]any{"limit": 10, "kinds": "profiles,conversations,posts", "include_missing_avatars": true}},
	}
	for _, tc := range readCases {
		res := callMCPTool(t, mcpHandler, "pulse_read", map[string]any{
			"op":    tc.op,
			"input": tc.input,
		})
		if tc.op == "workspace.info" {
			rawReadOps, ok := res["read_ops"].([]any)
			if !ok || len(rawReadOps) != len(pulseruntime.ReadOps()) {
				t.Fatalf("workspace.info read_ops unexpected: %#v", res["read_ops"])
			}
			rawWriteOps, ok := res["write_ops"].([]any)
			if !ok || len(rawWriteOps) != len(pulseruntime.WriteOps()) {
				t.Fatalf("workspace.info write_ops unexpected: %#v", res["write_ops"])
			}
			pb, ok := res["portable_backup"].(map[string]any)
			if !ok || pb["backup_path"] != "/api/pulse/portable-backup" || pb["restore_path"] != "/api/pulse/portable-restore" {
				t.Fatalf("workspace.info portable_backup unexpected: %#v", res["portable_backup"])
			}
		}
		if tc.op == "enrichment.queue" {
			if _, ok := res["items"].([]any); !ok {
				t.Fatalf("enrichment.queue missing items array: %#v", res)
			}
			if _, ok := res["counts"].(map[string]any); !ok {
				t.Fatalf("enrichment.queue missing counts map: %#v", res)
			}
		}
	}

	// 2. pulse_write: profile.note, conversation.note, tracked_post.add.
	profNoteRes := callMCPTool(t, mcpHandler, "pulse_write", map[string]any{
		"op": "profile.note",
		"input": map[string]any{
			"id":    adaID,
			"notes": "Key analytical collaborator",
		},
	})
	if profMap, _ := profNoteRes["profile"].(map[string]any); profMap["notes"] != "Key analytical collaborator" {
		t.Fatalf("profile.note did not persist: %#v", profNoteRes)
	}

	convNoteRes := callMCPTool(t, mcpHandler, "pulse_write", map[string]any{
		"op": "conversation.note",
		"input": map[string]any{
			"id":    convID,
			"notes": "Follow up after parity release",
		},
	})
	if convMap, _ := convNoteRes["conversation"].(map[string]any); convMap["notes"] != "Follow up after parity release" {
		t.Fatalf("conversation.note did not persist: %#v", convNoteRes)
	}

	trackedRes := callMCPTool(t, mcpHandler, "pulse_write", map[string]any{
		"op": "tracked_post.add",
		"input": map[string]any{
			"url":   "https://www.linkedin.com/feed/update/urn:li:activity:7280000000000000001/",
			"title": "Pulse Parity Launch",
			"notes": "Watch audience replies",
		},
	})
	if tpMap, _ := trackedRes["tracked_post"].(map[string]any); tpMap["title"] != "Pulse Parity Launch" {
		t.Fatalf("tracked_post.add unexpected response: %#v", trackedRes)
	}

	// 3. pulse_search over profiles index.
	searchRes := callMCPTool(t, mcpHandler, "pulse_search", map[string]any{
		"index": "profiles",
		"query": "Analytical",
		"limit": 10,
	})
	hits, _ := searchRes["hits"].([]any)
	if len(hits) == 0 {
		t.Fatalf("pulse_search expected at least 1 hit for 'Analytical', got: %#v", searchRes)
	}

	// 4. pulse_schema: profile_experiences and conversations.notes present; secrets & blobs absent.
	schemaRes := callMCPTool(t, mcpHandler, "pulse_schema", map[string]any{})
	rawTables, ok := schemaRes["tables"].([]any)
	if !ok {
		t.Fatalf("pulse_schema missing tables slice: %#v", schemaRes)
	}
	tables := map[string][]string{}
	for _, entry := range rawTables {
		tbl, _ := entry.(map[string]any)
		name, _ := tbl["name"].(string)
		rawCols, _ := tbl["columns"].([]any)
		cols := make([]string, 0, len(rawCols))
		for _, c := range rawCols {
			cm, _ := c.(map[string]any)
			if cn, _ := cm["name"].(string); cn != "" {
				cols = append(cols, cn)
			}
		}
		if name != "" {
			tables[name] = cols
		}
	}
	if _, ok := tables["profile_experiences"]; !ok {
		t.Fatalf("pulse_schema missing profile_experiences table: %#v", tables)
	}
	for _, secret := range []string{"users", "ingest_tokens", "pulse_settings", "sync_requests"} {
		if _, leaked := tables[secret]; leaked {
			t.Fatalf("pulse_schema must NOT expose secret table %q", secret)
		}
	}
	foundConvNotes := false
	for _, col := range tables["conversations"] {
		if col == "notes" {
			foundConvNotes = true
			break
		}
	}
	if !foundConvNotes {
		t.Fatalf("pulse_schema conversations missing notes column: %#v", tables["conversations"])
	}
	for tblName, cols := range tables {
		for _, col := range cols {
			if col == "avatar_data" || col == "logo_data" {
				t.Fatalf("pulse_schema must NOT expose binary blob column %s.%s", tblName, col)
			}
		}
	}

	// 5. pulse_query over profile_experiences and conversations.notes.
	expQueryRes := callMCPTool(t, mcpHandler, "pulse_query", map[string]any{
		"sql": "SELECT count(*) AS cnt FROM profile_experiences",
	})
	expRows, _ := expQueryRes["rows"].([]any)
	if len(expRows) != 1 {
		t.Fatalf("pulse_query profile_experiences expected 1 row, got %#v", expQueryRes)
	}
	firstRow, _ := expRows[0].([]any)
	if len(firstRow) != 1 || firstRow[0] != float64(1) {
		t.Fatalf("pulse_query profile_experiences expected count=1, got %#v", firstRow)
	}

	convQueryRes := callMCPTool(t, mcpHandler, "pulse_query", map[string]any{
		"sql": "SELECT notes FROM conversations WHERE id = '" + convID + "'",
	})
	convRows, _ := convQueryRes["rows"].([]any)
	if len(convRows) != 1 {
		t.Fatalf("pulse_query conversations expected 1 row, got %#v", convQueryRes)
	}
	if row, _ := convRows[0].([]any); len(row) != 1 || row[0] != "Follow up after parity release" {
		t.Fatalf("pulse_query conversations.notes mismatch: %#v", convRows)
	}
}
