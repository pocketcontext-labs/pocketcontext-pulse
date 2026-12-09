package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"

	"pc-pulse/internal/appconfig"
	"pc-pulse/internal/pulseruntime"
)

func legacyImport(command string, args []string) error {
	flags := flag.NewFlagSet(command, flag.ContinueOnError)
	source := flags.String("source", "", "consistent snapshot of the stopped legacy Pulse database")
	target := flags.String("db", "", "destination Core project database")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *source == "" || *target == "" || flags.NArg() != 0 {
		return fmt.Errorf("usage: pocketcontext-pulse %s --source pulse.sqlite --db project/pulse.db", command)
	}
	sourcePath, err := filepath.Abs(*source)
	if err != nil {
		return err
	}
	sourceInfo, err := os.Stat(sourcePath)
	if err != nil {
		return fmt.Errorf("legacy snapshot: %w", err)
	}
	if !sourceInfo.Mode().IsRegular() {
		return errors.New("legacy snapshot must be a regular SQLite file")
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	finished := errors.New("offline import finished")
	rt, err := appconfig.NewRuntime(func(cfg *appserver.Config) {
		cfg.Hooks.OnServeStart = func(e *core.ServeEvent, _ *appserver.Project) error {
			store := pulseruntime.StoreForApp(e.App)
			if store == nil {
				return errors.New("Pulse working database was not registered")
			}
			if err := pulseruntime.ImportLegacy(ctx, sourcePath, store); err != nil {
				return err
			}
			return finished
		}
	})
	if err != nil {
		return err
	}
	project, err := rt.Resolve(*target)
	if err != nil {
		return err
	}
	if info, err := os.Stat(project.DB); err == nil && os.SameFile(sourceInfo, info) {
		return errors.New("source and destination must be different files")
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if command == "verify-import" {
		if err := pulseruntime.VerifyLegacyImport(ctx, sourcePath, project.DB); err != nil {
			return err
		}
		fmt.Println("Verified imported Pulse database.")
		return nil
	}
	// Core owns the lease and working copy. Returning from OnServeStart stops
	// startup before listeners open and still runs Core's final write-back.
	err = appserver.ServeContext(ctx, project, appserver.ServeOptions{Headless: true})
	if !onlyError(err, finished) {
		if err == nil {
			return errors.New("Core exited without running the legacy importer")
		}
		return err
	}
	fmt.Printf("Legacy Pulse snapshot imported to %s\n", project.DB)
	return nil
}

func onlyError(err, expected error) bool {
	if err == expected {
		return true
	}
	switch wrapped := err.(type) {
	case interface{ Unwrap() []error }:
		for _, cause := range wrapped.Unwrap() {
			if !onlyError(cause, expected) {
				return false
			}
		}
		return len(wrapped.Unwrap()) > 0
	case interface{ Unwrap() error }:
		return onlyError(wrapped.Unwrap(), expected)
	default:
		return false
	}
}
