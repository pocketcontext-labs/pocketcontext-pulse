// Package pulseruntime owns Pulse's product data and event transactions.
package pulseruntime

import (
	_ "embed"
	"errors"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

//go:embed schema.sql
var schema string

//go:embed poll_schema.sql
var pollSchema string

//go:embed legacy_poll_schema.sql
var legacyPollSchema string

const schemaMigration = "1810100100_pulse_schema.go"

func init() {
	core.AppMigrations.Register(installSchema, func(core.App) error {
		return errors.New("restore a pre-migration backup to remove the Pulse schema")
	}, schemaMigration)
}

func installSchema(app core.App) error {
	for _, statement := range []string{schema, pollSchema} {
		if _, err := app.DB().NewQuery(statement).Execute(); err != nil {
			return err
		}
	}
	_, err := app.DB().NewQuery("INSERT INTO pulse_installation VALUES (1, {:secret})").
		Bind(dbx.Params{"secret": nonce(32)}).Execute()
	return err
}
