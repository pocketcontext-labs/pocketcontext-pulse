// Command pocketcontext-pulse runs the Pulse Core server and project commands.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"

	"github.com/pocketcontext-labs/pocketcontext-core/appserver"

	"pc-pulse/internal/appconfig"
)

func main() {
	rt, err := appconfig.NewRuntime()
	if err != nil {
		log.Fatalf("pocketcontext-pulse: configuration error: %v", err)
	}

	args := os.Args[1:]

	// Legacy Drop manifest flag kept for compatibility with existing Drop setup.
	if len(args) == 1 && args[0] == "--drop-manifest" {
		if err := json.NewEncoder(os.Stdout).Encode(dropManifest()); err != nil {
			log.Fatal(err)
		}
		return
	}

	if len(args) == 0 {
		printUsage()
		os.Exit(1)
	}

	switch args[0] {
	case "version":
		fmt.Printf("pocketcontext-pulse %s (%s)\n", appconfig.PulseVersion, appconfig.PulseCommit)

	case "serve":
		runServe(rt, args[1:])

	case "init":
		if err := initProject(rt, args[1:]); err != nil {
			log.Fatalf("pocketcontext-pulse init: %v", err)
		}

	case "login-link":
		if err := loginLink(rt, args[1:]); err != nil {
			log.Fatalf("pocketcontext-pulse login-link: %v", err)
		}

	case "open":
		runOpen(rt, args[1:])

	case "import-legacy", "verify-import":
		if err := legacyImport(args[0], args[1:]); err != nil {
			log.Fatalf("pocketcontext-pulse %s: %v", args[0], err)
		}

	case "stop":
		if err := stopProject(rt, args[1:]); err != nil {
			log.Fatalf("pocketcontext-pulse stop: %v", err)
		}

	case "recover":
		runRecover(rt, args[1:])

	default:
		fmt.Fprintf(os.Stderr, "pocketcontext-pulse: unknown subcommand %q\n", args[0])
		printUsage()
		os.Exit(1)
	}
}

func runServe(rt *appserver.Runtime, args []string) {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	db := fs.String("db", "", "path to the Pulse database file")
	headless := fs.Bool("headless", false, "run without opening a browser")
	takeOver := fs.Bool("take-over", false, "stop any conflicting server and take over")
	tcpOnly := fs.Bool("tcp-only", false, "listen on TCP only, skip the Unix socket")
	port := fs.Int("port", 0, "override the default TCP port")
	domain := fs.String("domain", "", "serve a public HTTPS listener for this hostname")
	acmeEmail := fs.String("acme-email", "", "contact email for HTTPS certificate management")
	if err := fs.Parse(args); err != nil {
		os.Exit(2)
	}

	p, err := rt.Resolve(*db)
	if err != nil {
		log.Fatalf("pocketcontext-pulse serve: %v", err)
	}

	opts := appserver.ServeOptions{
		TakeOver:    *takeOver,
		Headless:    *headless,
		TCPOnly:     *tcpOnly,
		Port:        *port,
		HTTPSDomain: *domain,
		ACMEEmail:   *acmeEmail,
	}
	if err := appserver.Serve(p, opts); err != nil {
		log.Fatalf("pocketcontext-pulse serve: %v", err)
	}
}

func runOpen(rt *appserver.Runtime, args []string) {
	fs := flag.NewFlagSet("open", flag.ExitOnError)
	db := fs.String("db", "", "path to the Pulse database file")
	public := fs.Bool("public", false, "open the public reader URL instead of the local one")
	if err := fs.Parse(args); err != nil {
		os.Exit(2)
	}

	p, err := rt.Resolve(*db)
	if err != nil {
		log.Fatalf("pocketcontext-pulse open: %v", err)
	}

	if !*public {
		if err := appserver.EnsureRunning(p, appserver.StartOptions{TCP: true}); err != nil {
			log.Fatalf("pocketcontext-pulse open: %v", err)
		}
		if err := appserver.EnableTCP(p); err != nil {
			log.Fatalf("pocketcontext-pulse open: %v", err)
		}
	}
	target := p.URL()
	if *public {
		instance, err := appserver.Health(p)
		if err != nil {
			log.Fatalf("pocketcontext-pulse open: %v", err)
		}
		if instance.PublicURL == "" {
			log.Fatal("pocketcontext-pulse open: this project has no public URL")
		}
		target = instance.PublicURL
	}
	if err := appserver.OpenBrowser(target); err != nil {
		log.Printf("pocketcontext-pulse open: could not open browser: %v", err)
		fmt.Println(target)
	}
}

func runRecover(rt *appserver.Runtime, args []string) {
	fs := flag.NewFlagSet("recover", flag.ExitOnError)
	db := fs.String("db", "", "path to the Pulse database file")
	keepLocal := fs.Bool("keep-local", false, "keep the local working copy instead of restoring from the snapshot")
	if err := fs.Parse(args); err != nil {
		os.Exit(2)
	}

	p, err := rt.Resolve(*db)
	if err != nil {
		log.Fatalf("pocketcontext-pulse recover: %v", err)
	}

	if err := appserver.Recover(p, *keepLocal); err != nil {
		log.Fatalf("pocketcontext-pulse recover: %v", err)
	}
	fmt.Println("pocketcontext-pulse: recovery complete")
}

func printUsage() {
	fmt.Fprintln(os.Stderr, `Usage: pocketcontext-pulse <subcommand> [flags]

Subcommands:
  init     [--db path] --password-stdin
  login-link [--db path]
  serve    [--db path] [--headless] [--take-over] [--tcp-only] [--port n] [--domain host] [--acme-email email]
  open     [--db path] [--public]
  import-legacy --source pulse.sqlite --db project/pulse.db
  verify-import --source pulse.sqlite --db project/pulse.db
  stop     [--db path]
  recover  [--db path] [--keep-local]
  version

  --drop-manifest   print Drop manifest JSON (legacy)`)
}

// dropManifest returns the Drop v1 manifest for Pulse.
// Kept for compatibility until the managed Drop lifecycle (F) is wired.
func dropManifest() map[string]any {
	return map[string]any{
		"schema":         "drop.manifest/v1",
		"app":            appconfig.PulseIdentity.AppID,
		"version":        appconfig.PulseVersion,
		"display_name":   appconfig.PulseIdentity.DisplayName,
		"summary":        "Live polling and moderated audience Q&A.",
		"http_port":      appconfig.PulseIdentity.DefaultPort,
		"hook_port":      0,
		"health":         "tcp",
		"readiness_path": "/healthz",
		"hooks":          []string{},
		"requires":       []string{"persistent_volume"},
		"minimum":        map[string]any{"memory_mib": 256, "cpu_quarters": 1, "disk_mib": 2048},
	}
}
