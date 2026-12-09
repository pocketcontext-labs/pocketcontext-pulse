// Package appconfig assembles the PocketContext Core configuration for Pulse.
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
func Policy() appserver.Policy {
	return appserver.Policy{
		PublicRoute: PublicRoute,
		Accounts:    appserver.AccountsSingle,
		Maintenance: maintenance.Policy{
			ReadPosts: map[string]bool{},
			ReadGets: map[string]bool{
				"/join": true, "/present": true, "/moderate": true,
				"/api/events": true,
			},
		},
		Observe:         mcpobserve.Policy{Tools: []string{}, APIRoutes: []string{}},
		OAuthScope:      "pulse.host",
		PublicBodyLimit: pulseBodyLimit,
		Legacy: appserver.LegacySchema{
			Migrations:  []string{},
			Tables:      []string{"events", "code_reservations"},
			Description: "an earlier SQLite-based Pulse release",
		},
		Hosted: appserver.HostedBudget{Label: "pulse_owner", Burst: 120, PerSecond: 20},
	}
}

// Hooks returns the app-specific Core extension points.
func Hooks() appserver.Hooks {
	return appserver.Hooks{}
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
			SignInHTML:      `Open your Pulse console in another browser tab and sign in, then return here to continue.`,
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

// NewRuntime constructs Core and attaches routes with this runtime's owner check.
// Options can add composition hooks before Core validates its configuration.
func NewRuntime(options ...func(*appserver.Config)) (*appserver.Runtime, error) {
	cfg := Config()
	var runtime *appserver.Runtime
	cfg.Hooks.Routes = func(e *core.ServeEvent) error {
		return registerRoutes(e, runtime)
	}
	for _, option := range options {
		option(&cfg)
	}
	var err error
	runtime, err = appserver.New(cfg)
	return runtime, err
}
