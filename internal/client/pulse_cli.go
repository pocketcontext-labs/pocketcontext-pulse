package client

import (
	"encoding/json"
	"net/http"
	"strings"
)

// PulseRead calls POST /api/pulse/read.
func (c *Client) PulseRead(op string, input map[string]any) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	return c.Must(http.MethodPost, "/api/pulse/read", map[string]any{
		"op":    op,
		"input": input,
	})
}

// PulseWrite calls POST /api/pulse/write (owner actor).
func (c *Client) PulseWrite(op string, input map[string]any, idempotencyKey string) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	return c.Must(http.MethodPost, "/api/pulse/write", map[string]any{
		"op":              op,
		"input":           input,
		"idempotency_key": idempotencyKey,
	})
}

// PulseAgentWrite calls POST /api/pulse/agent-write (agent actor).
func (c *Client) PulseAgentWrite(op string, input map[string]any, idempotencyKey, reportedAgent string) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	return c.Must(http.MethodPost, "/api/pulse/agent-write", map[string]any{
		"op":              op,
		"input":           input,
		"idempotency_key": idempotencyKey,
		"reported_agent":  reportedAgent,
	})
}

// Search queries one configured FTS5 index through POST /api/context/search.
func (c *Client) Search(query string, opts SearchOptions) (any, error) {
	index := strings.TrimSpace(opts.Index)
	if index == "" {
		index = "profiles"
	}
	limit := opts.Limit
	if limit <= 0 {
		limit = 20
	}
	body := map[string]any{
		"index":  index,
		"query":  query,
		"limit":  limit,
		"offset": opts.Offset,
	}
	if opts.Generation != "" {
		body["expectedGeneration"] = opts.Generation
	}
	return c.Must(http.MethodPost, "/api/context/search", body)
}

func parseJSONObjectArg(data []byte) (map[string]any, error) {
	if len(data) == 0 {
		return map[string]any{}, nil
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fail(2, "invalid JSON object: %v", err)
	}
	if out == nil {
		out = map[string]any{}
	}
	return out, nil
}
