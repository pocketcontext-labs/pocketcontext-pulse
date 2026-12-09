package appconfig

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"pc-pulse/internal/pulseruntime"
)

const pulseBodyLimit = 16 << 10

type object = map[string]any

type pulseError struct {
	status        int
	code, message string
}

type eventAccess struct {
	role  string
	token string
}

type eventHandler func(*pulseruntime.Query, string, string, eventAccess) any
type actionHandler func(*pulseruntime.Query, string, string, eventAccess, object) object

type routes struct {
	rt          *appserver.Runtime
	joinLimit   joinLimiter
	mu          sync.Mutex
	subscribers map[string]map[chan struct{}]struct{}
}

func registerRoutes(e *core.ServeEvent, rt *appserver.Runtime) error {
	assets, err := AssetsDistFS()
	if err != nil {
		return err
	}
	r := &routes{rt: rt, subscribers: make(map[string]map[chan struct{}]struct{})}
	for _, screen := range []string{"join", "present", "moderate"} {
		for _, path := range []string{"/" + screen, "/" + screen + "/{$}", "/" + screen + "/{value}"} {
			page := screenPage(assets, screen+".html")
			e.Router.GET(path, page)
		}
	}
	e.Router.GET("/api/events", r.wrap(r.list))
	e.Router.POST("/api/events", r.wrap(r.create))
	e.Router.POST("/api/join", r.wrap(r.join))
	e.Router.GET("/api/events/{id}/snapshot", r.wrap(r.read(func(q *pulseruntime.Query, id, participant string, access eventAccess) any {
		return q.Snapshot(id, access.role, participant)
	})))
	e.Router.GET("/api/events/{id}/report.csv", r.wrap(r.read(func(q *pulseruntime.Query, id, _ string, access eventAccess) any {
		if access.role != "host" {
			panic(pulseError{403, "host_required", "Only the host can download this report."})
		}
		return q.Report(id)
	})))
	e.Router.GET("/api/events/{id}/stream", r.wrap(r.stream))
	e.Router.POST("/api/events/{id}/commands", r.wrap(r.mutate([]string{"host", "moderator"}, func(q *pulseruntime.Query, id, _ string, access eventAccess, body object) object {
		return q.Command(id, access.role, body)
	})))
	e.Router.POST("/api/events/{id}/votes", r.wrap(r.mutate([]string{"participant"}, func(q *pulseruntime.Query, id, participant string, _ eventAccess, body object) object {
		return q.Vote(id, participant, body)
	})))
	e.Router.POST("/api/events/{id}/questions", r.wrap(r.mutate([]string{"participant"}, func(q *pulseruntime.Query, id, participant string, _ eventAccess, body object) object {
		return q.Ask(id, participant, body)
	})))
	return nil
}

func screenPage(assets fs.FS, name string) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		if value := e.Request.PathValue("value"); value != "" && !eventIDPattern.MatchString(value) {
			return e.NotFoundError("This page does not exist.", nil)
		}
		header := e.Response.Header()
		header.Set("Cache-Control", "no-store")
		header.Set("Referrer-Policy", "no-referrer")
		header.Set("X-Content-Type-Options", "nosniff")
		header.Set("X-Frame-Options", "DENY")
		header.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		return e.FileFS(assets, name)
	}
}

func errorResponse(e *core.RequestEvent, status int, code, message string) error {
	return e.JSON(status, object{"error": object{"code": code, "message": message}})
}

func (r *routes) wrap(fn func(*core.RequestEvent, *pulseruntime.Store) error) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) (err error) {
		defer func() {
			if problem := recover(); problem != nil {
				if e.Response.Header().Get("Content-Type") == "text/event-stream; charset=utf-8" {
					e.App.Logger().Error("Pulse stream stopped unexpectedly")
					err = nil
					return
				}
				if f, ok := pulseruntime.IsFailure(problem); ok {
					err = e.JSON(f.Status, object{"error": f.Body})
					return
				}
				if f, ok := problem.(pulseError); ok {
					err = errorResponse(e, f.status, f.code, f.message)
					return
				}
				e.App.Logger().Error("Pulse request failed", "method", e.Request.Method)
				err = errorResponse(e, 500, "internal_error", "Pulse could not finish this request.")
			}
		}()
		header := e.Response.Header()
		header.Set("Cache-Control", "no-store")
		header.Set("Referrer-Policy", "no-referrer")
		header.Set("X-Content-Type-Options", "nosniff")
		if e.Request.Method == http.MethodHead {
			header.Set("Allow", http.MethodGet)
			return errorResponse(e, 405, "method_not_allowed", "This operation does not support that HTTP method.")
		}
		if e.Request.Method == http.MethodPost && !appserver.IsPublicRequest(e.Request) {
			origin := e.Request.Header.Get("Origin")
			if origin != "" && origin != "http://"+e.Request.Host && origin != "https://"+e.Request.Host {
				return errorResponse(e, 403, "invalid_origin", "Send this request from the Pulse page.")
			}
		}
		store := pulseruntime.StoreForApp(e.App)
		if store == nil {
			return errorResponse(e, 503, "not_ready", "Pulse is starting. Try again shortly.")
		}
		return fn(e, store)
	}
}

func readBody(e *core.RequestEvent) object {
	kind, _, _ := mime.ParseMediaType(e.Request.Header.Get("Content-Type"))
	if kind != "application/json" {
		panic(pulseError{415, "unsupported_media_type", "Send the request body as JSON."})
	}
	data, err := io.ReadAll(http.MaxBytesReader(e.Response, e.Request.Body, pulseBodyLimit))
	var limit *http.MaxBytesError
	if errors.As(err, &limit) {
		panic(pulseError{413, "body_too_large", "The request body is too large."})
	}
	var body object
	if err != nil || json.Unmarshal(data, &body) != nil || body == nil {
		panic(pulseError{400, "invalid_json", "Send a valid JSON object."})
	}
	return body
}

func (r *routes) requireOwner(e *core.RequestEvent) {
	if !r.rt.IsOwner(e.App, e.Auth) {
		panic(pulseError{401, "host_required", "Sign in as the host to continue."})
	}
}

var eventTokenPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

func (r *routes) access(e *core.RequestEvent) eventAccess {
	role := e.Request.Header.Get("X-Pulse-Role")
	switch role {
	case "", "host":
		r.requireOwner(e)
		return eventAccess{role: "host"}
	case "participant", "moderator", "display":
		token := e.Request.Header.Get("X-Pulse-Event-Token")
		if !eventTokenPattern.MatchString(token) {
			panic(pulseError{401, "credential_required", "A valid event credential is required."})
		}
		return eventAccess{role: role, token: token}
	default:
		panic(pulseError{401, "invalid_role", "This event credential is invalid."})
	}
}

func eventID(e *core.RequestEvent) string {
	id := e.Request.PathValue("id")
	if !eventIDPattern.MatchString(id) {
		panic(pulseError{404, "not_found", "This API route does not exist."})
	}
	return id
}

func authorizeEvent(q *pulseruntime.Query, id string, access eventAccess) string {
	if access.role == "host" {
		return "" // authenticated and checked against the Core owner before this transaction
	}
	participant, valid := q.AuthorizeEvent(id, access.role, access.token)
	if !valid {
		panic(pulseError{401, "invalid_credential", "This event credential is invalid or has expired."})
	}
	return participant
}

func (r *routes) list(e *core.RequestEvent, store *pulseruntime.Store) error {
	r.requireOwner(e)
	var result []object
	if err := store.Read(e.Request.Context(), func(q *pulseruntime.Query) error {
		result = q.ListEvents()
		return nil
	}); err != nil {
		return err
	}
	return e.JSON(http.StatusOK, object{"events": result})
}

func (r *routes) create(e *core.RequestEvent, store *pulseruntime.Store) error {
	r.requireOwner(e)
	body := readBody(e)
	if !r.ownerSession(e) {
		return errorResponse(e, 401, "host_required", "Sign in as the host to continue.")
	}
	var result object
	if err := store.Transaction(e.Request.Context(), func(q *pulseruntime.Query) error {
		result = q.CreateEvent(body)
		return nil
	}); err != nil {
		return err
	}
	return e.JSON(http.StatusCreated, result)
}

func (r *routes) join(e *core.RequestEvent, store *pulseruntime.Store) error {
	if wait := r.joinLimit.attempt(e.Request.RemoteAddr); wait > 0 {
		e.Response.Header().Set("Retry-After", strconv.Itoa(wait))
		return errorResponse(e, 429, "rate_limited", "Too many attempts. Please wait and try again.")
	}
	body := readBody(e)
	var result object
	if err := store.Transaction(e.Request.Context(), func(q *pulseruntime.Query) error {
		result = q.Join(body)
		return nil
	}); err != nil {
		return err
	}
	return e.JSON(http.StatusOK, result)
}

func (r *routes) read(work eventHandler) func(*core.RequestEvent, *pulseruntime.Store) error {
	return func(e *core.RequestEvent, s *pulseruntime.Store) error {
		id, access := eventID(e), r.access(e)
		var result any
		if err := s.Read(e.Request.Context(), func(q *pulseruntime.Query) error {
			result = work(q, id, authorizeEvent(q, id, access), access)
			return nil
		}); err != nil {
			return err
		}
		if csv, ok := result.(string); ok {
			e.Response.Header().Set("Content-Type", "text/csv; charset=utf-8")
			e.Response.Header().Set("Content-Disposition", `attachment; filename="pulse-results.csv"`)
			_, err := io.WriteString(e.Response, csv)
			return err
		}
		return e.JSON(http.StatusOK, result)
	}
}

func (r *routes) mutate(roles []string, work actionHandler) func(*core.RequestEvent, *pulseruntime.Store) error {
	return func(e *core.RequestEvent, s *pulseruntime.Store) error {
		id, access := eventID(e), r.access(e)
		// Check the credential before reading the body, then recheck it in the
		// writer transaction so revocation cannot race the operation.
		if access.role != "host" {
			if err := s.Read(e.Request.Context(), func(q *pulseruntime.Query) error {
				authorizeEvent(q, id, access)
				return nil
			}); err != nil {
				return err
			}
		}
		if !slices.Contains(roles, access.role) {
			return errorResponse(e, 403, "forbidden", "This credential cannot perform that action.")
		}
		body := readBody(e)
		if access.role == "host" && !r.ownerSession(e) {
			return errorResponse(e, 401, "host_required", "Sign in as the host to continue.")
		}
		start := time.Now()
		var result object
		if err := s.Transaction(e.Request.Context(), func(q *pulseruntime.Query) error {
			result = work(q, id, authorizeEvent(q, id, access), access, body)
			return nil
		}); err != nil {
			return err
		}
		r.changed(id)
		e.Response.Header().Set("Server-Timing", fmt.Sprintf("store;dur=%.2f", float64(time.Since(start))/float64(time.Millisecond)))
		return e.JSON(http.StatusOK, result)
	}
}

func (r *routes) ownerSession(e *core.RequestEvent) bool {
	token := e.Request.Header.Get("Authorization")
	if len(token) > 7 && strings.EqualFold(token[:7], "Bearer ") {
		token = token[7:]
	}
	current, err := e.App.FindAuthRecordByToken(token, core.TokenTypeAuth)
	return err == nil && r.rt.IsOwner(e.App, current)
}

func (r *routes) subscribe(id string) (<-chan struct{}, func()) {
	r.mu.Lock()
	defer r.mu.Unlock()
	channel := make(chan struct{}, 1)
	if r.subscribers[id] == nil {
		r.subscribers[id] = make(map[chan struct{}]struct{})
	}
	r.subscribers[id][channel] = struct{}{}
	return channel, func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		delete(r.subscribers[id], channel)
		if len(r.subscribers[id]) == 0 {
			delete(r.subscribers, id)
		}
	}
}

func (r *routes) changed(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for channel := range r.subscribers[id] {
		select {
		case channel <- struct{}{}:
		default:
		}
	}
}

func (r *routes) stream(e *core.RequestEvent, s *pulseruntime.Store) error {
	id, access := eventID(e), r.access(e)
	updates, unsubscribe := r.subscribe(id)
	defer unsubscribe()

	// Core v0.4.3's maintenance exemptions match exact paths. Bound
	// event streams so an active stream cannot outlast its 30-second drain.
	ctx, stop := context.WithTimeout(e.Request.Context(), 24*time.Second)
	defer stop()
	read := func() (snapshot object, err error) {
		if access.role == "host" && !r.ownerSession(e) {
			return nil, nil
		}
		err = s.Read(ctx, func(q *pulseruntime.Query) error {
			var participant string
			if access.role != "host" {
				var valid bool
				participant, valid = q.AuthorizeEvent(id, access.role, access.token)
				if !valid {
					return nil
				}
			}
			snapshot = q.Snapshot(id, access.role, participant)
			return nil
		})
		return snapshot, err
	}
	snapshot, err := read()
	if err != nil {
		return err
	}
	if snapshot == nil {
		return errorResponse(e, 401, "invalid_credential", "This event credential is invalid or has expired.")
	}
	header := e.Response.Header()
	header.Set("Content-Type", "text/event-stream; charset=utf-8")
	header.Set("Cache-Control", "no-store, no-transform")
	header.Set("X-Accel-Buffering", "no")
	controller := http.NewResponseController(e.Response)
	write := func(data string) bool {
		_ = controller.SetWriteDeadline(time.Now().Add(5 * time.Second))
		_, err := io.WriteString(e.Response, data)
		return err == nil && controller.Flush() == nil
	}
	last := ""
	send := func(snapshot object, prefix string) bool {
		payload, err := json.Marshal(snapshot)
		if err != nil {
			return false
		}
		if last == string(payload) {
			return true
		}
		last = string(payload)
		return write(fmt.Sprintf("%sid: %v\nevent: snapshot\ndata: %s\n\n", prefix, snapshot["version"], payload))
	}
	if !send(snapshot, "retry: 1000\n\n") {
		return nil
	}
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	for {
		ping := false
		select {
		case <-ctx.Done():
			return nil
		case <-updates:
			timer := time.NewTimer(250 * time.Millisecond)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil
			case <-timer.C:
			}
			select {
			case <-updates:
			default:
			}
		case <-heartbeat.C:
			ping = true
		}
		snapshot, err := read()
		if err != nil {
			return nil
		}
		if snapshot == nil {
			write("event: access-revoked\ndata: {}\n\n")
			return nil
		}
		if !send(snapshot, "") || (ping && !write(": heartbeat\n\n")) {
			return nil
		}
	}
}

type joinAttempt struct {
	count   int
	expires time.Time
}

type joinLimiter struct {
	mu        sync.Mutex
	entries   map[string]joinAttempt
	nextSweep time.Time
}

func (l *joinLimiter) attempt(remoteAddr string) int {
	address, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		address = remoteAddr
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	if l.entries == nil {
		l.entries = make(map[string]joinAttempt)
	}
	if !now.Before(l.nextSweep) {
		for key, entry := range l.entries {
			if !now.Before(entry.expires) {
				delete(l.entries, key)
			}
		}
		l.nextSweep = now.Add(time.Minute)
	}
	entry := l.entries[address]
	if !now.Before(entry.expires) {
		entry = joinAttempt{expires: now.Add(time.Minute)}
	}
	entry.count++
	l.entries[address] = entry
	if entry.count > 120 {
		return int(entry.expires.Sub(now).Seconds()) + 1
	}
	return 0
}
