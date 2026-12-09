package appconfig

import (
	"embed"
	"io/fs"
)

// rawAssets holds the embedded build output. Core expects cfg.Assets to be an
// fs.FS whose "ui/dist" sub-path contains the built HTML entries and assets.
//
// ui/dist is seeded from the existing web/ build artifacts so the binary serves
// a real UI during the migration. After E's browser work and Vite output path
// change, the frontend lockfile build will populate ui/dist directly.
//
//go:embed all:ui
var rawAssets embed.FS

// Assets returns an fs.FS whose "ui/dist" sub-path holds the built HTML and
// JavaScript assets. Core calls fs.Sub(cfg.Assets, "ui/dist") internally.
func Assets() fs.FS {
	return rawAssets
}

// assetsFS is used by tests that need the sub-FS directly.
func AssetsDistFS() (fs.FS, error) {
	return fs.Sub(rawAssets, "ui/dist")
}
