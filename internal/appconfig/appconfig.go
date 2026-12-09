// Package appconfig assembles the PocketContext Core configuration for Pulse.
// It owns the application identity, public-route policy, hooks stubs, and text.
//
// Composition seams:
//   - B (storage) will wire Hooks.AfterDatabaseCheck and Hooks.Register with
//     native migrations and the Store.Changed write-back callback.
//   - D (HTTP boundary) will replace the PublicRoute stub with the real
//     method-and-path allowlist for the four Pulse screens, assets, sign-in
//     and the Pulse API endpoints.
package appconfig

import (
	"ganigeorgiev.com/pocketbase/pocketbase/core"

	"github.com/pocketcontext-labs/pocketcontext-core/appidentity"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/maintenance"
	"github.com/pocketcontext-labs/pocketcontext-core/mcpobserve"
)

// PulseVersion and PulseCommit are injected at build time via -ldflags.
// They default to "dev" so a local build is always runnable.
var (
	PulseVersion = "dev"
	PulseCommit  = "dev"
)

// PulseIdentity is the complete application identity for Pulse.
// Every field is required by appidentity.Identity.Validate().
var PulseIdentity = appidentity.Identity{
	AppID:        "pc-pulse",
	LegacyAppIDs: []string{},

	DisplayName: "Pulse",
	Command:     "pocketcontext-pulse",

	// SkillName is the directory name under the PocketContext skill registry.
	SkillName: "pc-pulse",
	// Marker is written into skill directories to identify this application.
	Marker: ".pc-pulse",
	// RouterMarker marks router skill directories.
	RouterMarker: ".pc-pulse-router",

	// RegistryNamespace is the sub-directory of UserConfigDir for profiles.
	RegistryNamespace: "pc-pulse",
	// CacheRoot is the sub-directory of UserCacheDir for per-database caches.
	CacheRoot: "pc-pulse",

	// SocketHost is accepted only on the private Unix socket listener.
	SocketHost: "pulse.internal",
	// SocketDirPrefix is used when falling back to /tmp/<prefix>-<hash>/
	SocketDirPrefix: "pc-pulse",

	DefaultPort:  8080, // matches the existing Drop manifest and dropHTTPPort
	DatabaseFile: "pulse.db",
	ConfigFile:   "pulse.json",

	EnvPrefix:      "PULSE", // PULSE_DB, PULSE_MCP_REDIRECT_EXCEPTIONS, …
	LocalKeyHeader: "X-Pulse-Local-Key",

	// LocalAccountEmail is the persisted local sign-in address.
	LocalAccountEmail: "me@pulse.localhost",
	// ReaderStorageKey is the localStorage key for the owner session token.
	ReaderStorageKey: "pulse.reader.auth",
}

// Policy returns the Core policy for Pulse.
//
// TODO(D): Replace PublicRoute stub with the real method-and-path allowlist
// covering the four screen routes (/, /join, /present, /moderate), exact asset
// names, sign-in endpoints, and the Pulse API paths. Use Core's
// appserver.ReaderAssetName for asset entries. Keep admin, collection, realtime,
// local-control and generic SQL/search routes out of the allowlist.
func Policy() appserver.Policy {
	return appserver.Policy{
		// PublicRoute is a closed stub until D supplies the real allowlist.
		// It currently denies all non-auth public requests so the binary can
		// build and owner sign-in works through Core's fixed routes.
		PublicRoute: func(_ core.App) func(method, path string) bool {
			return func(_, _ string) bool { return false }
		},

		Accounts: appserver.AccountsSingle,

		// Maintenance.ReadPosts and ReadGets must be non-nil (even if empty).
		// TODO(D): add Pulse read-only paths here once routes are finalized.
		Maintenance: maintenance.Policy{
			ReadPosts: map[string]bool{},
			ReadGets:  map[string]bool{},
		},

		// Observe.Tools and Observe.APIRoutes must be non-nil (even if empty).
		// TODO(future MCP): register Pulse tool names and API route templates.
		Observe: mcpobserve.Policy{
			Tools:     []string{},
			APIRoutes: []string{},
		},

		// OAuthScope is the MCP scope token for Pulse. At most 64 bytes,
		// RFC 6749 scope-token characters only.
		OAuthScope: "pulse.host",

		// PublicBodyLimit caps unauthenticated request bodies outside sign-in.
		// Matches the existing Pulse MaxBytesReader limit of 16 KiB for join/votes.
		PublicBodyLimit: 1 << 14, // 16 KiB

		// Legacy identifies databases written by earlier Pulse releases.
		// Pulse Go v1 (Node) and v2 use modernc/sqlite directly with PRAGMA
		// user_version migrations, not PocketBase collections.
		// B will register the exact migration file names and tables.
		// TODO(B): add legacy migration names and table names here.
		Legacy: appserver.LegacySchema{
			Migrations:  []string{},
			Tables:      []string{},
			Description: "",
		},

		// Hosted is zero: Pulse does not currently have a managed hosted mode.
		// Set HostedBudget fields here if hosted mode is added in a later release.
	}
}

// Hooks returns Core hook stubs for Pulse. All hooks are nil until the
// respective agents wire them in.
//
// Seam for B (storage):
//   - AfterDatabaseCheck: register native Go migrations and obtain the Store
//     reference; call store.Changed() write-back via the callback pattern.
//   - Register: hook.Register(app core.App, ctx appserver.RegisterContext)
//     installs Pulse collections and indexes and runs PocketBase model hooks.
//
// Seam for D (HTTP):
//   - Routes: hook.Routes(e *core.ServeEvent) registers Pulse API routes after
//     Core's local routes. This is where D wires the event API, stream, votes,
//     Q&A, commands, snapshot, and CSV report handlers.
func Hooks() appserver.Hooks {
	return appserver.Hooks{
		// TODO(B): AfterDatabaseCheck — run Pulse native Go migrations and wire
		// the Store.Changed() callback so Core's write-back is notified on every
		// successful SQL-only commit (votes, receipts, event history).
		AfterDatabaseCheck: nil,

		// TODO(B): Register — install Pulse PocketBase collections/indexes and
		// attach model hooks for event and poll records.
		Register: nil,

		// TODO(D): Routes — register Pulse HTTP API routes on the Core router.
		// All routes must be listed in Policy.PublicRoute or guarded by auth.
		Routes: nil,

		// Background, OnHostedRestore, AllowSignIn, MCPRedirectExceptions
		// all remain nil: Pulse has no background worker, no hosted restore
		// policy, single-owner accounts, and no MCP redirect exceptions yet.
	}
}

// Text returns the product copy for Pulse UI and email flows.
func Text() appserver.Text {
	return appserver.Text{
		AccountName:        "Pulse Host",
		LegacyRecreateHint: "Create a new Pulse project or restore from a backup to continue.",
		OAuthResourceName:  "Pulse host console",
		BudgetExhausted:    "Too many requests. Please wait and try again.",
		OTPSubject:         "Sign in to Pulse",
		OTPSenderName:      "Pulse",
		// OTPLoginPath is the same-origin reader path the sign-in email links to.
		// Core appends "?otpId=...&otp=..." so this path must have no query string.
		OTPLoginPath: "/",
		OAuthConsent: appserver.OAuthConsentText{
			ConnectionsHTML: "<p>These connected apps can access your Pulse host console.</p>",
			RequestHTML:     "<p><strong>{{.Name}}</strong> is requesting access to your Pulse host console.</p>",
			SignInHTML:       `Open your Pulse console in another browser tab and sign in, then return here to continue.`,
		},
	}
}

// Config assembles the complete Core configuration for Pulse.
// Version and Commit are set via ldflags at build time.
func Config() appserver.Config {
	return appserver.Config{
		Identity: PulseIdentity,
		Version:  PulseVersion,
		Commit:   PulseCommit,
		Assets:   Assets(),
		Policy:   Policy(),
		Hooks:    Hooks(),
		Text:     Text(),
	}
}
