package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
)

func initProject(rt *appserver.Runtime, args []string) error {
	flags := flag.NewFlagSet("init", flag.ContinueOnError)
	db := flags.String("db", "", "path to the Pulse project database")
	passwordStdin := flags.Bool("password-stdin", false, "read the host password from standard input")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 || !*passwordStdin {
		return errors.New("usage: pocketcontext-pulse init [--db path] --password-stdin")
	}
	data, err := io.ReadAll(io.LimitReader(os.Stdin, 1026))
	if err != nil {
		return err
	}
	password := strings.TrimSuffix(strings.TrimSuffix(string(data), "\n"), "\r")
	if len(password) < 8 || len(password) > 1024 {
		return errors.New("host password must contain 8–1024 bytes")
	}
	p, err := rt.Resolve(*db)
	if err != nil {
		return err
	}
	if err := appserver.EnsureRunning(p, appserver.StartOptions{}); err != nil {
		return err
	}
	if _, err := appserver.LocalCall(p, "/api/bundle/account", map[string]string{"password": password}); err != nil {
		return err
	}
	if _, err := appserver.LocalCall(p, "/api/bundle/flush", nil); err != nil {
		return err
	}
	fmt.Fprintln(os.Stdout, "Pulse host account saved.")
	return nil
}

func loginLink(rt *appserver.Runtime, args []string) error {
	flags := flag.NewFlagSet("login-link", flag.ContinueOnError)
	db := flags.String("db", "", "path to the Pulse project database")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("usage: pocketcontext-pulse login-link [--db path]")
	}
	p, err := rt.Resolve(*db)
	if err != nil {
		return err
	}
	if err := appserver.EnsureRunning(p, appserver.StartOptions{TCP: true}); err != nil {
		return err
	}
	if err := appserver.EnableTCP(p); err != nil {
		return err
	}
	result, err := appserver.LocalCall(p, "/api/bundle/login-code", nil)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(result)
}

func stopProject(rt *appserver.Runtime, args []string) error {
	flags := flag.NewFlagSet("stop", flag.ContinueOnError)
	db := flags.String("db", "", "path to the Pulse project database")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("usage: pocketcontext-pulse stop [--db path]")
	}
	p, err := rt.Resolve(*db)
	if err != nil {
		return err
	}
	return appserver.Stop(p)
}
