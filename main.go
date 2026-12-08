package main

import (
	"crypto/sha256"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed web
var assets embed.FS

type attempt struct {
	count   int
	expires time.Time
}
type limiter struct {
	mu        sync.Mutex
	entries   map[string]attempt
	nextSweep time.Time
}

func (l *limiter) allow(w http.ResponseWriter, r *http.Request, max int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	if l.entries == nil {
		l.entries = map[string]attempt{}
	}
	if !now.Before(l.nextSweep) {
		for address, entry := range l.entries {
			if !now.Before(entry.expires) {
				delete(l.entries, address)
			}
		}
		l.nextSweep = now.Add(time.Minute)
	}
	address, _, _ := net.SplitHostPort(r.RemoteAddr)
	entry := l.entries[address]
	if !now.Before(entry.expires) {
		entry = attempt{expires: now.Add(time.Minute)}
	}
	entry.count++
	l.entries[address] = entry
	if entry.count > max {
		w.Header().Set("Retry-After", strconv.Itoa(int(time.Until(entry.expires).Seconds())+1))
		fail(429, "rate_limited", "Too many attempts. Please wait and try again.")
	}
}

type app struct {
	hostConfigured        bool
	store                 *store
	hostKey               [32]byte
	secure                bool
	loginLimit, joinLimit limiter
	mu                    sync.Mutex
	subscribers           map[string]map[chan struct{}]struct{}
}

func (a *app) subscribe(id string) (chan struct{}, func()) {
	a.mu.Lock()
	defer a.mu.Unlock()
	channel := make(chan struct{}, 1)
	if a.subscribers == nil {
		a.subscribers = make(map[string]map[chan struct{}]struct{})
	}
	if a.subscribers[id] == nil {
		a.subscribers[id] = make(map[chan struct{}]struct{})
	}
	a.subscribers[id][channel] = struct{}{}
	return channel, func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		delete(a.subscribers[id], channel)
		if len(a.subscribers[id]) == 0 {
			delete(a.subscribers, id)
		}
	}
}
func (a *app) changed(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for channel := range a.subscribers[id] {
		select {
		case channel <- struct{}{}:
		default:
		}
	}
}
func method(w http.ResponseWriter, r *http.Request, allowed ...string) {
	for _, m := range allowed {
		if r.Method == m {
			return
		}
	}
	w.Header().Set("Allow", strings.Join(allowed, ", "))
	fail(405, "method_not_allowed", "This operation does not support that HTTP method.")
}
func writeJSON(w http.ResponseWriter, status int, value any) {
	payload := encode(value)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	io.WriteString(w, payload)
}
func readJSON(w http.ResponseWriter, r *http.Request) object {
	kind, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if kind != "application/json" {
		fail(415, "unsupported_media_type", "Send the request body as JSON.")
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16384))
	if err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			fail(413, "body_too_large", "The request body is too large.")
		}
		fail(400, "invalid_json", "Send a valid JSON object.")
	}
	var body object
	if json.Unmarshal(data, &body) != nil || body == nil {
		fail(400, "invalid_json", "Send a valid JSON object.")
	}
	return body
}
func (a *app) cookie(w http.ResponseWriter, login bool) {
	cookie := http.Cookie{Name: "pulse_host", Path: "/api", HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: a.secure, MaxAge: -1}
	if login {
		cookie.MaxAge = 12 * 60 * 60
		payload := fmt.Sprintf("%d.%s", time.Now().Unix()+int64(cookie.MaxAge), nonce(24))
		cookie.Value = payload + "." + sign(a.hostKey[:], payload)
	}
	http.SetCookie(w, &cookie)
}
func (a *app) host(r *http.Request) bool {
	if !a.hostConfigured {
		return false
	}
	cookie, err := r.Cookie("pulse_host")
	if err != nil {
		return false
	}
	parts := strings.Split(cookie.Value, ".")
	if len(parts) != 3 {
		return false
	}
	expiry, err := strconv.ParseInt(parts[0], 10, 64)
	return err == nil && expiry > time.Now().Unix() && equal(parts[2], sign(a.hostKey[:], parts[0]+"."+parts[1]))
}
func (a *app) requireHost(r *http.Request) {
	if !a.host(r) {
		fail(401, "host_required", "Sign in as the host to continue.")
	}
}

type access struct{ role, token string }

func (a *app) access(r *http.Request, stream bool) access {
	role := r.Header.Get("X-Pulse-Role")
	token := ""
	if bearer, rest, ok := strings.Cut(r.Header.Get("Authorization"), " "); ok && strings.EqualFold(bearer, "Bearer") {
		token = rest
	}
	if stream {
		role, token = r.URL.Query().Get("role"), r.URL.Query().Get("token")
	}
	switch role {
	case "", "host":
		a.requireHost(r)
		return access{role: "host"}
	case "participant", "moderator", "display":
		if !tokenPattern.MatchString(token) {
			fail(401, "credential_required", "A valid event credential is required.")
		}
		return access{role, token}
	default:
		fail(401, "invalid_role", "This event credential is invalid.")
	}
	return access{}
}
func (a *app) authorize(q query, r *http.Request, id string, scope access) (string, bool) {
	switch scope.role {
	case "host":
		return "", a.host(r)
	case "participant":
		identity := q.participant(id, scope.token)
		return identity, identity != ""
	default:
		event := q.one("SELECT * FROM events WHERE id=?", id)
		valid := event != nil && (scope.role != "moderator" || time.Now().UnixMilli() < number(event["moderator_until"]))
		return "", valid && equal(q.roleToken(event, scope.role), scope.token)
	}
}
func invalidCredential() {
	fail(401, "invalid_credential", "This event credential is invalid or has expired.")
}

var eventRoute = regexp.MustCompile(`^/api/events/([A-Za-z0-9_-]{1,128})/(snapshot|stream|commands|votes|questions|report\.csv)$`)
var pageRoute = regexp.MustCompile(`^/(join|present|moderate)(?:/[A-Za-z0-9_-]+)?/?$`)
var assetRoute = regexp.MustCompile(`^/assets/[A-Za-z0-9_.-]+\.[A-Za-z0-9]+$`)

func static(w http.ResponseWriter, r *http.Request) {
	method(w, r, "GET", "HEAD")
	path := r.URL.Path
	name := ""
	if path == "/" {
		name = "index.html"
	}
	if match := pageRoute.FindStringSubmatch(path); match != nil {
		if match[1] == "join" || strings.Count(strings.TrimSuffix(path, "/"), "/") == 2 {
			name = match[1] + ".html"
		}
	}
	if assetRoute.MatchString(path) {
		name = path[1:]
	}
	if name == "" {
		fail(404, "not_found", "This page does not exist.")
	}
	web, err := fs.Sub(assets, "web")
	check(err)
	if assetRoute.MatchString(path) {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-store")
	}
	w.Header().Set("Content-Security-Policy", "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'")
	http.ServeFileFS(w, r, web, name)
}

func (a *app) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	defer func() {
		switch problem := recover().(type) {
		case nil:
		case failure:
			writeJSON(w, problem.status, object{"error": problem.body})
		default:
			if w.Header().Get("Content-Type") == "text/event-stream; charset=utf-8" {
				return
			}
			log.Printf("Pulse request failed: %v", problem)
			writeJSON(w, 500, object{"error": object{"code": "internal_error", "message": "Pulse could not finish this request."}})
		}
	}()
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if r.URL.Path == "/healthz" {
		method(w, r, "GET")
		check(a.store.db.PingContext(r.Context()))
		writeJSON(w, 200, object{"status": "ok"})
		return
	}
	if !strings.HasPrefix(r.URL.Path, "/api/") {
		static(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if origin := r.Header.Get("Origin"); r.Method == "POST" && origin != "" {
		parsed, err := url.Parse(origin)
		if err != nil || parsed.Host != r.Host || (parsed.Scheme != "http" && parsed.Scheme != "https") {
			fail(403, "invalid_origin", "Send this request from the Pulse page.")
		}
	}
	switch r.URL.Path {
	case "/api/host/login":
		method(w, r, "POST")
		if !a.hostConfigured {
			fail(503, "host_unconfigured", "Set the PULSE_HOST_KEY secret in Drop to sign in.")
		}
		a.loginLimit.allow(w, r, 10)
		key := sha256.Sum256([]byte(str(readJSON(w, r)["key"])))
		if !hmacEqual(key, a.hostKey) {
			fail(401, "invalid_host_key", "That host key is incorrect.")
		}
		a.cookie(w, true)
		writeJSON(w, 200, object{"role": "host"})
	case "/api/host/logout":
		method(w, r, "POST")
		a.cookie(w, false)
		writeJSON(w, 200, object{"ok": true})
	case "/api/host/session":
		method(w, r, "GET")
		a.requireHost(r)
		writeJSON(w, 200, object{"role": "host"})
	case "/api/events":
		method(w, r, "GET", "POST")
		a.requireHost(r)
		var result object
		if r.Method == "GET" {
			a.store.transaction(func(q query) { result = object{"events": q.list()} })
			writeJSON(w, 200, result)
		} else {
			body := readJSON(w, r)
			a.store.transaction(func(q query) { result = q.create(body) })
			writeJSON(w, 201, result)
		}
	case "/api/join":
		method(w, r, "POST")
		a.joinLimit.allow(w, r, 120)
		body := readJSON(w, r)
		var result object
		a.store.transaction(func(q query) { result = q.join(body) })
		writeJSON(w, 200, result)
	default:
		match := eventRoute.FindStringSubmatch(r.URL.Path)
		if match == nil {
			fail(404, "not_found", "This API route does not exist.")
		}
		a.eventAPI(w, r, match[1], match[2])
	}
}
func hmacEqual(a, b [32]byte) bool { return equal(string(a[:]), string(b[:])) }

func (a *app) eventAPI(w http.ResponseWriter, r *http.Request, id, operation string) {
	mutation := operation == "commands" || operation == "votes" || operation == "questions"
	if mutation {
		method(w, r, "POST")
	} else {
		method(w, r, "GET")
	}
	scope := a.access(r, operation == "stream")
	if operation == "stream" {
		a.stream(w, r, id, scope)
		return
	}
	var body, result object
	var report string
	authorize := func(q query) string {
		participant, valid := a.authorize(q, r, id, scope)
		if !valid {
			invalidCredential()
		}
		return participant
	}
	if mutation {
		a.store.transaction(func(q query) { authorize(q) })
		if (operation == "commands" && publicRole(scope.role)) || (operation != "commands" && scope.role != "participant") {
			fail(403, "forbidden", "This credential cannot perform that action.")
		}
		body = readJSON(w, r)
	}
	started := time.Now()
	a.store.transaction(func(q query) {
		participant := authorize(q)
		switch operation {
		case "snapshot":
			result = q.snapshot(id, scope.role, participant)
		case "commands":
			result = q.command(id, scope.role, body)
		case "votes":
			result = q.vote(id, participant, body)
		case "questions":
			result = q.ask(id, participant, body)
		case "report.csv":
			if scope.role != "host" {
				fail(403, "host_required", "Only the host can download this report.")
			}
			report = q.report(id)
		}
	})
	if operation == "report.csv" {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="pulse-results.csv"`)
		io.WriteString(w, report)
		return
	}
	if mutation {
		w.Header().Set("Server-Timing", fmt.Sprintf("store;dur=%.2f", float64(time.Since(started))/float64(time.Millisecond)))
		a.changed(id)
	}
	writeJSON(w, 200, result)
}

func (a *app) stream(w http.ResponseWriter, r *http.Request, id string, scope access) {
	updates, unsubscribe := a.subscribe(id)
	defer unsubscribe()
	read := func() (result object) {
		a.store.transaction(func(q query) {
			if participant, valid := a.authorize(q, r, id, scope); valid {
				result = q.snapshot(id, scope.role, participant)
			}
		})
		return result
	}
	snapshot := read()
	if snapshot == nil {
		invalidCredential()
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	controller := http.NewResponseController(w)
	write := func(data string) bool {
		controller.SetWriteDeadline(time.Now().Add(5 * time.Second))
		_, err := io.WriteString(w, data)
		return err == nil && controller.Flush() == nil
	}
	last := ""
	send := func(prefix string) bool {
		payload := encode(snapshot)
		if payload == last {
			return true
		}
		last = payload
		return write(fmt.Sprintf("%sid: %d\nevent: snapshot\ndata: %s\n\n", prefix, snapshot["version"], payload))
	}
	if !send("retry: 1000\n\n") {
		return
	}
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	for {
		ping := false
		select {
		case <-r.Context().Done():
			return
		case <-updates:
			timer := time.NewTimer(250 * time.Millisecond)
			select {
			case <-r.Context().Done():
				timer.Stop()
				return
			case <-timer.C:
			}
			// One fresh projection covers all commits made during the window.
			select {
			case <-updates:
			default:
			}
		case <-heartbeat.C:
			ping = true
		}
		snapshot = read()
		if snapshot == nil {
			write("event: access-revoked\ndata: {}\n\n")
			return
		}
		if !send("") || (ping && !write(": heartbeat\n\n")) {
			return
		}
	}
}
func env(name, fallback string) string {
	if value, ok := os.LookupEnv(name); ok {
		return value
	}
	return fallback
}
func main() {
	if len(os.Args) == 2 && os.Args[1] == "--drop-manifest" {
		check(json.NewEncoder(os.Stdout).Encode(dropManifest()))
		return
	}
	if len(os.Args) != 1 {
		log.Fatal("Usage: pulse [--drop-manifest]")
	}

	dataDir := os.Getenv("NIBRUN_DATA_DIR")
	onDrop := dataDir != ""
	defaultHost, defaultPort, defaultDB := "127.0.0.1", "3000", "data/pulse.sqlite"
	if onDrop {
		defaultHost, defaultPort, defaultDB = "0.0.0.0", strconv.Itoa(dropHTTPPort), filepath.Join(dataDir, "pulse.sqlite")
	}
	key := os.Getenv("PULSE_HOST_KEY")
	hostConfigured := strings.TrimSpace(key) != ""
	if !hostConfigured && !onDrop {
		log.Fatal("Set PULSE_HOST_KEY before starting Pulse.")
	}
	if !hostConfigured {
		log.Print("Set the PULSE_HOST_KEY secret in Drop to enable host sign-in.")
	}
	path := env("PULSE_DB", defaultDB)
	if path != ":memory:" {
		check(os.MkdirAll(filepath.Dir(path), 0700))
		file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
		check(err)
		check(file.Close())
	}
	db := openStore(path)
	defer db.db.Close()
	address := net.JoinHostPort(env("HOST", defaultHost), env("PORT", defaultPort))
	listener, err := net.Listen("tcp", address)
	check(err)
	server := http.Server{Handler: &app{store: db, hostConfigured: hostConfigured, hostKey: sha256.Sum256([]byte(key)), secure: onDrop || os.Getenv("PULSE_SECURE_COOKIE") == "true"}, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second}
	log.Printf("Pulse is listening at http://%s", listener.Addr())
	log.Fatal(server.Serve(listener))
}
