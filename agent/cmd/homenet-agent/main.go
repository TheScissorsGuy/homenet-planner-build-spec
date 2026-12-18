// homenet-agent: the HomeNet Planner device agent.
//
//	homenet-agent pair --server http://homenet.lan:8080 --code ABCD-2345
//	homenet-agent install          # systemd unit / Windows service, started now and at boot
//	homenet-agent run              # foreground (what the service runs)
//	homenet-agent status | report | uninstall | version
//
// Read-only monitoring by default: it reports system info and metrics, and runs iperf3/traceroute/
// speed tests the server asks for. Control actions, discovery sweeps and config pulls run only what
// this host's actions.json and credentials.json allow. It accepts no inbound connections and runs
// no arbitrary commands.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"

	"github.com/homenet/agent/internal/client"
	"github.com/homenet/agent/internal/local"
	"github.com/homenet/agent/internal/protocol"
	"github.com/homenet/agent/internal/runner"
	"github.com/homenet/agent/internal/service"
	"github.com/homenet/agent/internal/state"
)

func usage() {
	fmt.Fprintf(os.Stderr, `homenet-agent %s

Usage:
  homenet-agent pair --server URL --code CODE [--state FILE] [--insecure]
  homenet-agent install [--state FILE]
  homenet-agent run [--state FILE]
  homenet-agent status [--state FILE]
  homenet-agent report             print one report as JSON (nothing is sent)
  homenet-agent controls           check actions.json and credentials.json, print what the server sees
  homenet-agent uninstall
  homenet-agent version

State file: %s (override with --state or HOMENET_AGENT_STATE)
`, protocol.Version, state.DefaultPath())
}

func main() {
	if service.IsService() {
		// Started by the Windows Service Control Manager: args come from the service config.
		os.Exit(runCmd(os.Args[1:]))
	}
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	cmd, args := os.Args[1], os.Args[2:]
	switch cmd {
	case "pair":
		os.Exit(pairCmd(args))
	case "run":
		os.Exit(runCmd(args))
	case "install":
		os.Exit(installCmd(args))
	case "uninstall":
		if err := service.Uninstall(); err != nil {
			fmt.Fprintln(os.Stderr, "uninstall:", err)
			os.Exit(1)
		}
		fmt.Println("Service removed. The state file was kept; delete it to forget this agent's identity.")
	case "status":
		os.Exit(statusCmd(args))
	case "report":
		os.Exit(reportCmd(args))
	case "controls":
		os.Exit(controlsCmd(args))
	case "version", "--version", "-v":
		fmt.Printf("homenet-agent %s (%s/%s)\n", protocol.Version, runtime.GOOS, runtime.GOARCH)
	case "help", "--help", "-h":
		usage()
	default:
		usage()
		os.Exit(2)
	}
}

func flags(name string) (*flag.FlagSet, *string) {
	fs := flag.NewFlagSet(name, flag.ExitOnError)
	path := fs.String("state", state.DefaultPath(), "state file")
	return fs, path
}

func pairCmd(args []string) int {
	fs, path := flags("pair")
	server := fs.String("server", "", "HomeNet URL, e.g. http://homenet.lan:8080")
	code := fs.String("code", "", "pairing code from Connect → Agents")
	insecure := fs.Bool("insecure", false, "accept a self-signed HTTPS certificate")
	force := fs.Bool("force", false, "replace an existing pairing")
	_ = fs.Parse(args)
	if *server == "" || *code == "" {
		fmt.Fprintln(os.Stderr, "pair needs --server and --code")
		return 2
	}
	if st, err := state.Load(*path); err == nil && !*force {
		fmt.Fprintf(os.Stderr, "already paired with %s as %q; use --force to pair again\n", st.Server, st.Name)
		return 1
	}
	base, err := client.ParseServer(*server)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	seed, pub, err := state.NewKey()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	host, _ := os.Hostname()
	res, err := client.Pair(client.NewHTTP(*insecure), base, protocol.PairRequest{
		Code: strings.TrimSpace(*code), PublicKey: pub, Hostname: host, Platform: runtime.GOOS, Arch: runtime.GOARCH, Version: protocol.Version,
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "pairing failed:", err)
		return 1
	}
	st := &state.State{
		Server: base.String(), AgentID: res.AgentID, SiteID: res.SiteID, Name: res.Name,
		PrivateKey: seed, ServerPublicKey: res.ServerPublicKey, Insecure: *insecure, Config: res.Config,
	}
	if err := st.Save(*path); err != nil {
		fmt.Fprintln(os.Stderr, "saving state:", err)
		return 1
	}
	fmt.Printf("Paired as %q. State saved to %s.\nNext: homenet-agent install   (or `homenet-agent run` in the foreground)\n", res.Name, *path)
	return 0
}

func load(path string) (*state.State, *client.Client, error) {
	st, err := state.Load(path)
	if err != nil {
		return nil, nil, err
	}
	key, err := st.Key()
	if err != nil {
		return nil, nil, err
	}
	base, err := client.ParseServer(st.Server)
	if err != nil {
		return nil, nil, err
	}
	return st, &client.Client{Base: base, AgentID: st.AgentID, Key: key, ServerKey: st.ServerPublicKey, HTTP: client.NewHTTP(st.Insecure)}, nil
}

func runCmd(args []string) int {
	fs, path := flags("run")
	_ = fs.Parse(args)
	logger := log.New(os.Stderr, "", log.LstdFlags)
	st, c, err := load(*path)
	if err != nil {
		logger.Println(err)
		return 1
	}
	r := runner.New(st, *path, c, logger)
	run := func(ctx context.Context) error { return r.Run(ctx) }
	if service.IsService() {
		err = service.RunService(run)
	} else {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		err = run(ctx)
	}
	if err != nil {
		logger.Println(err)
		if errors.Is(err, runner.ErrRevoked) {
			return 3
		}
		return 1
	}
	return 0
}

func installCmd(args []string) int {
	fs, path := flags("install")
	_ = fs.Parse(args)
	if _, err := state.Load(*path); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	abs, _ := filepath.Abs(*path)
	svcArgs := []string{"--state", abs}
	if runtime.GOOS == "windows" {
		svcArgs = append([]string{"run"}, svcArgs...)
	}
	if err := service.Install(exe, svcArgs); err != nil {
		fmt.Fprintln(os.Stderr, "install:", err)
		return 1
	}
	fmt.Printf("Installed and started the %s service.\n", service.Name)
	return 0
}

func statusCmd(args []string) int {
	fs, path := flags("status")
	_ = fs.Parse(args)
	fmt.Printf("version:  %s\nservice:  %s\n", protocol.Version, service.Status())
	st, c, err := load(*path)
	if err != nil {
		fmt.Printf("paired:   no (%v)\n", err)
		return 1
	}
	fmt.Printf("paired:   yes, as %q (agent %s)\nserver:   %s\nreports:  every %d s\n", st.Name, st.AgentID, st.Server, st.Config.ReportSec)
	if err := c.Post("/api/v1/agent/poll", nil, true, nil); err != nil {
		fmt.Printf("reach:    FAILED (%v)\n", err)
		return 1
	}
	fmt.Println("reach:    ok (signed poll accepted, reply verified)")
	return 0
}

// controlsCmd validates the two local files and prints the names the server will see (never a
// secret or a script path).
func controlsCmd(args []string) int {
	fs, path := flags("controls")
	_ = fs.Parse(args)
	dir := local.Dir(*path)
	code := 0
	if _, err := local.LoadActions(dir); err != nil {
		fmt.Fprintln(os.Stderr, "actions.json:", err)
		if !errors.Is(err, local.ErrNoActions) {
			code = 1
		}
	}
	if _, err := local.LoadCredentials(dir); err != nil {
		fmt.Fprintln(os.Stderr, "credentials.json:", err)
		code = 1
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(local.Controls(dir))
	return code
}

func reportCmd(args []string) int {
	fs, path := flags("report")
	_ = fs.Parse(args)
	cfg := protocol.DefaultConfig()
	st, err := state.Load(*path)
	if err == nil {
		cfg = st.Config
		st.Config.WANProbe = false // never probe the internet just to print a report
	} else {
		st = &state.State{Config: cfg}
	}
	r := runner.New(st, *path, nil, log.New(os.Stderr, "", 0))
	rep := r.BuildReport()
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(rep)
	return 0
}
