package client

import (
	"fmt"
	"os"
	"strings"
)

type helpEntry struct {
	usage   string
	summary string
	example string
}

var commandHelp = map[string]helpEntry{
	"init":           {"init [--port N] [--password-stdin]", "Create a Pulse project, database and account.", "pocketcontext-pulse init"},
	"open":           {"open [--no-browser] [--public]", "Open the Pulse reader, signed in.", "pocketcontext-pulse open"},
	"serve":          {"serve [--domain HOST [--mcp]]", "Serve Pulse locally or on a public HTTPS origin.", "pocketcontext-pulse serve --domain pulse.example.com --headless --mcp"},
	"start":          {"start [--take-over]", "Start the local Pulse background server.", "pocketcontext-pulse start"},
	"ensure-running": {"ensure-running [--take-over]", "Ensure the local Pulse background server is running.", "pocketcontext-pulse ensure-running"},
	"stop":           {"stop", "Stop the local Pulse server and flush changes.", "pocketcontext-pulse stop"},
	"status":         {"status", "Show Pulse project and server status.", "pocketcontext-pulse status"},
	"flush":          {"flush", "Flush the working database back to the synced snapshot.", "pocketcontext-pulse flush"},
	"recover":        {"recover --keep local|synced", "Resolve a synced database conflict.", "pocketcontext-pulse recover --keep local"},
	"backup":         {"backup --out FILE", "Create a sanitized portable backup ZIP.", "pocketcontext-pulse backup --out pulse-backup.zip"},
	"restore":        {"restore FILE [--owner-email EMAIL]", "Restore a sanitized portable backup ZIP.", "pocketcontext-pulse restore pulse-backup.zip"},
	"password":       {"password [--password-stdin]", "Change the reader password.", "pocketcontext-pulse password"},
	"skill":          {"skill [--agent NAME] [--dir PATH]", "Install the Pulse agent skill.", "pocketcontext-pulse skill"},
	"whoami":         {"whoami", "Show the signed-in account.", "pocketcontext-pulse whoami"},
	"schema":         {"schema", "List SQL-readable tables, columns, and search indexes.", "pocketcontext-pulse schema"},
	"sql":            {"sql QUERY", "Run a read-only SQL SELECT.", "pocketcontext-pulse sql \"SELECT full_name, headline FROM profiles LIMIT 20\""},
	"query":          {"query QUERY", "Alias for sql.", "pocketcontext-pulse query \"SELECT author_name, text FROM posts ORDER BY published_at DESC LIMIT 10\""},
	"read":           {"read OP [JSON]", "Call a Pulse read operation (workspace.info, stats.overview, profile.list, connection.list, post.list, conversation.list, notification.list, token.list).", "pocketcontext-pulse read stats.overview"},
	"write":          {"write OP [JSON]", "Call a Pulse write operation (ingest.batch, import.csv, profile.note, token.create, token.revoke).", "pocketcontext-pulse write token.create '{\"label\":\"Chrome\"}'"},
	"search":         {"search TERMS [--index profiles|posts|comments|messages|notifications|organizations] [--limit N]", "Full-text FTS5 search over captured LinkedIn data.", "pocketcontext-pulse search \"firecracker\" --index posts --limit 10"},
	"login-code":     {"login-code [--ttl SECONDS]", "Issue a one-time sign-in code.", "pocketcontext-pulse login-code"},
	"login":          {"login --url URL [--code-stdin]", "Sign in to a remote Pulse server.", "pocketcontext-pulse login --url http://127.0.0.1:8108"},
	"logout":         {"logout --url URL", "Log out of a remote Pulse server.", "pocketcontext-pulse logout --url http://127.0.0.1:8108"},
	"tunnel":         {"tunnel serve | forward", "Run a private tailcat tunnel.", "pocketcontext-pulse tunnel serve"},
	"help":           {"help [COMMAND]", "Show usage or help for one command.", "pocketcontext-pulse help search"},
}

func wantsHelp(argv []string) bool {
	for _, a := range argv {
		if a == "--help" || a == "-h" {
			return true
		}
	}
	return false
}

func helpTopic(argv []string) (string, error) {
	if len(argv) == 0 {
		return "", nil
	}
	topic := strings.TrimSpace(argv[0])
	if _, ok := commandHelp[topic]; !ok {
		return "", fail(2, "unknown help topic %q", topic)
	}
	return topic, nil
}

func printHelp(topic string) error {
	if topic == "" {
		fmt.Fprint(os.Stdout, Usage)
		return nil
	}
	e, ok := commandHelp[topic]
	if !ok {
		return fail(2, "unknown help topic %q", topic)
	}
	fmt.Fprintf(os.Stdout, "Usage: pocketcontext-pulse %s\n\n%s\n\nExample:\n  %s\n", e.usage, e.summary, e.example)
	return nil
}
