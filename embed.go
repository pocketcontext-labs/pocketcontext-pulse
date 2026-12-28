// Package assets embeds the application files that the single
// pocketcontext-pulse binary unpacks into its private cache before serving.
package assets

import "embed"

// Assets holds the SQL configuration, built reader, and embedded extension bundle.
// Build the reader (ui/dist) and extension bundle (extension/bundle/extension.zip) before compiling.
//
//go:embed server.json ui/dist extension/bundle
var Assets embed.FS

// Skill is the agent skill template that `pocketcontext-pulse skill` installs with this
// computer's absolute paths.
//
//go:embed skills/pocketcontext-pulse
var Skill embed.FS
