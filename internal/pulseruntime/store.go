package pulseruntime

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// Store runs product SQL on PocketBase's guarded working database.
type Store struct {
	app      core.App
	onChange func()
}

func NewStore(app core.App, onChange func()) *Store {
	return &Store{app: app, onChange: onChange}
}

// Read runs multiple queries against one consistent event snapshot.
func (s *Store) Read(ctx context.Context, work func(*Query) error) error {
	return s.run(ctx, true, work)
}

// Transaction serializes event authorization and mutations with other writers.
// Only a successful commit that changed data schedules Core write-back.
func (s *Store) Transaction(ctx context.Context, work func(*Query) error) error {
	return s.run(ctx, false, work)
}

func (s *Store) run(ctx context.Context, readOnly bool, work func(*Query) error) error {
	builder := s.app.NonconcurrentDB()
	if readOnly {
		builder = s.app.ConcurrentDB()
	}
	db, ok := builder.(*dbx.DB)
	if !ok {
		return errors.New("Pulse requires a bootstrapped PocketBase database outside another transaction")
	}
	tx, err := db.DB().BeginTx(ctx, &sql.TxOptions{ReadOnly: readOnly})
	if err != nil {
		return err
	}
	defer tx.Rollback()

	q := &Query{tx: tx, ctx: ctx, readOnly: readOnly}
	if err := tx.QueryRowContext(ctx, "SELECT credential_secret FROM pulse_installation WHERE id=1").Scan(&q.secret); err != nil {
		return err
	}
	if q.secret == "" {
		return errors.New("missing Pulse installation secret")
	}
	if err := work(q); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if q.changed && s.onChange != nil {
		s.onChange()
	}
	return nil
}

// Query binds domain operations to one database transaction.
type Query struct {
	tx       *sql.Tx
	ctx      context.Context
	secret   string
	readOnly bool
	changed  bool
}

// AuthorizeEvent checks only guest roles. Core's owner authorization belongs
// to the HTTP caller. The participant ID is filled for valid participants.
func (q *Query) AuthorizeEvent(id, role, token string) (string, bool) {
	if !tokenPattern.MatchString(token) {
		return "", false
	}
	switch role {
	case "participant":
		participant := q.participant(id, token)
		return participant, participant != ""
	case "moderator", "display":
		event := q.one("SELECT * FROM pulse_events WHERE id=?", id)
		valid := event != nil && (role != "moderator" || time.Now().UnixMilli() < number(event["moderator_until"]))
		return "", valid && equal(q.roleToken(event, role), token)
	default:
		return "", false
	}
}

type Failure struct {
	Status int
	Body   map[string]any
}

func IsFailure(value any) (Failure, bool) {
	err, ok := value.(failure)
	return Failure{Status: err.status, Body: err.body}, ok
}

const appStoreKey = "pocketcontext.pulse.store"

func RegisterStore(app core.App, store *Store) {
	app.Store().Set(appStoreKey, store)
}

func StoreForApp(app core.App) *Store {
	store, _ := app.Store().Get(appStoreKey).(*Store)
	return store
}
