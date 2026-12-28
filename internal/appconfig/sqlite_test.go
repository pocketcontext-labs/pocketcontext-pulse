package appconfig

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/pocketcontext/server"
	"github.com/pocketcontext-labs/pocketcontext-pulse/internal/pocketcontext/sqlread"
)

var sqliteTagOptions = map[string]string{
	"sqlite_math_functions": "ENABLE_MATH_FUNCTIONS",
	"sqlite_percentile":     "ENABLE_PERCENTILE",
	"sqlite_fts5":           "ENABLE_FTS5",
}

var forbiddenSQLiteTags = []string{"sqlite_icu", "icu", "sqlite_userauth", "sqlite_allow_uri_authority", "sqlite_secure_delete",
	"sqlite_secure_delete_fast", "sqlite_vacuum_full", "sqlite_vacuum_incr", "sqlite_foreign_keys", "sqlite_app_armor", "sqlite_os_trace"}

func buildTags(t *testing.T) map[string]bool {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "build-tags.txt"))
	if err != nil {
		t.Fatal(err)
	}
	tags := map[string]bool{}
	for _, tag := range strings.Split(strings.TrimSpace(string(data)), ",") {
		tags[tag] = true
	}
	return tags
}

func TestSQLiteCompileOptions(t *testing.T) {
	tags := buildTags(t)
	for tag := range sqliteTagOptions {
		if !tags[tag] {
			t.Errorf("build-tags.txt lacks %s", tag)
		}
	}
	for tag := range tags {
		if strings.HasPrefix(tag, "sqlite_") {
			if _, known := sqliteTagOptions[tag]; !known {
				t.Errorf("build-tags.txt enables %s, which this test does not check", tag)
			}
		}
	}
	for _, tag := range forbiddenSQLiteTags {
		if tags[tag] {
			t.Errorf("build-tags.txt must not enable %s", tag)
		}
	}

	db, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	rows, err := db.Query("SELECT compile_options FROM pragma_compile_options")
	if err != nil {
		t.Fatal(err)
	}
	options := map[string]bool{}
	for rows.Next() {
		var option string
		if err := rows.Scan(&option); err != nil {
			t.Fatal(err)
		}
		option, _, _ = strings.Cut(option, "=")
		options[option] = true
	}
	rows.Close()
	for tag, option := range sqliteTagOptions {
		if option != "" && !options[option] {
			t.Errorf("%s: compile option %s missing", tag, option)
		}
	}
	for _, option := range []string{"USER_AUTHENTICATION", "SECURE_DELETE", "ENABLE_ICU", "DEFAULT_FOREIGN_KEYS", "ENABLE_API_ARMOR"} {
		if options[option] {
			t.Errorf("unexpected compile option %s", option)
		}
	}
	for _, statement := range []string{
		"SELECT round(sqrt(16) + pi(), 2)",
		"SELECT median(value) FROM json_each('[1,2,9]')",
		"CREATE VIRTUAL TABLE probe_fts USING fts5(body)",
		"CREATE TABLE probe(id INTEGER PRIMARY KEY, v)",
		"INSERT INTO probe(v) VALUES (1), (2)",
		"SELECT count(*) FROM pragma_function_list",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Errorf("%s: %v", statement, err)
		}
	}
}

func TestSQLReaderDeniesSQLiteInternalsAndSecrets(t *testing.T) {
	cfg, err := server.LoadConfig(filepath.Join("..", "..", "server.json"))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "data.db")
	db, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`PRAGMA journal_mode=WAL;
		CREATE TABLE users(id TEXT PRIMARY KEY, email TEXT, password TEXT, tokenKey TEXT);
		CREATE TABLE ingest_tokens(id TEXT PRIMARY KEY, label TEXT, token_prefix TEXT, token_hash TEXT, last_used_at TEXT, revoked_at TEXT, created TEXT);
		CREATE TABLE profiles(id TEXT PRIMARY KEY, natural_key TEXT, member_urn TEXT, public_id TEXT, profile_url TEXT, full_name TEXT, first_name TEXT, last_name TEXT, headline TEXT, location TEXT, current_company TEXT, current_title TEXT, about TEXT, industry TEXT, email TEXT, follower_count INTEGER, connection_degree TEXT, avatar_url TEXT, detail_level TEXT, detail_rank INTEGER, is_connected INTEGER, connected_at TEXT, is_follower INTEGER, is_following INTEGER, followed_at TEXT, messages_count INTEGER, last_message_at TEXT, posts_count INTEGER, last_post_at TEXT, comments_count INTEGER, last_comment_at TEXT, notifications_count INTEGER, last_notification_at TEXT, engagements_count INTEGER, last_engagement_at TEXT, notes TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE follows(id TEXT PRIMARY KEY, natural_key TEXT, profile_id TEXT, direction TEXT, is_mutual INTEGER, source TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE profile_aliases(id TEXT PRIMARY KEY, profile_id TEXT, alias_kind TEXT, alias_value TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT);
		CREATE TABLE profile_experiences(id TEXT PRIMARY KEY, natural_key TEXT, profile_id TEXT, organization_id TEXT, title TEXT, company_name TEXT, company_slug TEXT, company_url TEXT, employment_type TEXT, date_range TEXT, duration TEXT, location TEXT, description TEXT, skills_json TEXT, is_current INTEGER, sort_order INTEGER, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE organizations(id TEXT PRIMARY KEY, natural_key TEXT, org_urn TEXT, slug TEXT, name TEXT, industry TEXT, tagline TEXT, website TEXT, org_url TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE connections(id TEXT PRIMARY KEY, natural_key TEXT, profile_id TEXT, connected_at TEXT, connected_precision TEXT, source TEXT, status TEXT, notes TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE posts(id TEXT PRIMARY KEY, natural_key TEXT, post_urn TEXT, author_profile_id TEXT, author_org_id TEXT, author_name TEXT, repost_of_urn TEXT, text TEXT, url TEXT, published_at TEXT, published_precision TEXT, reactions_count INTEGER, comments_count INTEGER, reposts_count INTEGER, impressions_count INTEGER, is_sponsored INTEGER, is_mine INTEGER, analytics_updated_at TEXT, source TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE comments(id TEXT PRIMARY KEY, natural_key TEXT, comment_urn TEXT, post_id TEXT, author_profile_id TEXT, author_name TEXT, parent_comment_id TEXT, text TEXT, published_at TEXT, published_precision TEXT, reactions_count INTEGER, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE conversations(id TEXT PRIMARY KEY, natural_key TEXT, conversation_urn TEXT, title TEXT, participant_names TEXT, participant_profile_ids_json TEXT, last_message_at TEXT, last_message_preview TEXT, message_count INTEGER, notes TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE messages(id TEXT PRIMARY KEY, natural_key TEXT, event_urn TEXT, conversation_id TEXT, sender_profile_id TEXT, sender_name TEXT, body TEXT, sent_at TEXT, sent_precision TEXT, is_from_me INTEGER, source TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE notifications(id TEXT PRIMARY KEY, natural_key TEXT, notification_urn TEXT, kind TEXT, actor_profile_id TEXT, actor_name TEXT, text TEXT, target_url TEXT, occurred_at TEXT, occurred_precision TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE catchup_events(id TEXT PRIMARY KEY, natural_key TEXT, profile_id TEXT, person_name TEXT, person_public_id TEXT, person_profile_url TEXT, category TEXT, headline TEXT, company_name TEXT, organization_id TEXT, suggested_message TEXT, event_date TEXT, reactions_count INTEGER, comments_count INTEGER, target_url TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE ingest_runs(id TEXT PRIMARY KEY, source TEXT, surface TEXT, items_received INTEGER, items_upserted INTEGER, items_skipped INTEGER, page_url TEXT, created TEXT);
		CREATE TABLE tracked_posts(id TEXT PRIMARY KEY, natural_key TEXT, post_id TEXT, post_urn TEXT, url TEXT, title TEXT, notes TEXT, is_sponsored INTEGER, priority_enrich INTEGER, status TEXT, created TEXT, updated TEXT);
		CREATE VIRTUAL TABLE profiles_fts USING fts5(full_name, headline);
		INSERT INTO users VALUES ('account00000001','account@example.localhost','hash-a','key-a');
		INSERT INTO ingest_tokens VALUES ('tok000000000001','Mac Chrome','pulse_ing_1234','deadbeef','','','2026-01-01');
		INSERT INTO profiles VALUES ('prf000000000001','urn:li:fsd_profile:1','urn:li:fsd_profile:1','ada','https://www.linkedin.com/in/ada/','Ada Lovelace','Ada','Lovelace','Engineer','London','Analytical','Founder','Bio','Tech','',1200,'1st','','full',3,1,'2026-01-01',0,0,'',0,'',0,'',0,'',0,'',0,'','','2026-01-01','2026-01-01','2026-01-01','2026-01-01');
		INSERT INTO profiles_fts(full_name, headline) SELECT full_name, headline FROM profiles;`); err != nil {
		t.Fatal(err)
	}
	queryCfg := sqlread.Config{Tables: cfg.Tables, Timeout: time.Duration(cfg.TimeoutMS) * time.Millisecond, MaxRows: cfg.MaxRows, MaxBytes: cfg.MaxBytes}
	engine, err := sqlread.New(path, queryCfg)
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	ctx := context.Background()

	r, err := engine.Query(ctx, "SELECT full_name, follower_count FROM profiles ORDER BY created")
	if err != nil || len(r.Rows) != 1 || r.Rows[0][0] != "Ada Lovelace" {
		t.Fatalf("allowlisted read: %#v %v", r.Rows, err)
	}
	if r, err := engine.Query(ctx, "SELECT median(follower_count), sqrt(4) FROM profiles"); err != nil || len(r.Rows) != 1 {
		t.Fatalf("math and percentile functions: %#v %v", r.Rows, err)
	}
	if r, err := engine.Query(ctx, "SELECT count(*) FROM profile_experiences"); err != nil || len(r.Rows) != 1 {
		t.Fatalf("profile_experiences allowlisted read: %#v %v", r.Rows, err)
	}
	if r, err := engine.Query(ctx, "SELECT notes FROM conversations"); err != nil {
		t.Fatalf("conversations.notes allowlisted read: %#v %v", r.Rows, err)
	}

	denied := []string{
		"SELECT * FROM ingest_tokens",
		"SELECT token_hash FROM ingest_tokens",
		"SELECT * FROM dbstat",
		"SELECT * FROM pragma_table_info('profiles')",
		"SELECT * FROM pragma_compile_options",
		"SELECT * FROM sqlite_schema",
		"SELECT * FROM sqlite_master",
		"SELECT * FROM profiles_fts",
		"SELECT * FROM profiles_fts_data",
		"SELECT * FROM users",
		"INSERT INTO profiles(id, natural_key) VALUES ('x', 'y')",
		"UPDATE profiles SET full_name = 'changed'",
		"DELETE FROM profiles",
		"DROP TABLE profiles",
		"ATTACH DATABASE ':memory:' AS other",
		"VACUUM INTO 'copy.db'",
		"SELECT 1; DELETE FROM profiles",
	}
	for _, query := range denied {
		if r, err := engine.Query(ctx, query); err == nil {
			t.Errorf("reader allowed %q: %#v", query, r.Rows)
		}
	}
}
