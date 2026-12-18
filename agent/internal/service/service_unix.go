//go:build !windows

package service

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
)

const (
	Name     = "homenet-agent"
	unitPath = "/etc/systemd/system/homenet-agent.service"
)

// IsService is false: under systemd the agent simply runs in the foreground.
func IsService() bool { return false }

func RunService(run func(context.Context) error) error { return run(context.Background()) }

// Unit is the systemd unit the installer writes. The agent runs as root to read DMI serials,
// socket owners and the Docker socket; it never accepts inbound connections.
func Unit(exe string, args []string) string {
	q := make([]string, 0, len(args))
	for _, a := range args {
		q = append(q, fmt.Sprintf("%q", a))
	}
	return fmt.Sprintf(`[Unit]
Description=HomeNet Agent (read-only monitoring)
Wants=network-online.target
After=network-online.target

[Service]
ExecStart=%s run %s
Restart=always
RestartSec=10
# Hardening: read-only system, private /tmp, no new privileges.
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
ReadWritePaths=/etc/homenet-agent

[Install]
WantedBy=multi-user.target
`, exe, strings.TrimSpace(strings.Join(q, " ")))
}

func Install(exe string, args []string) error {
	if runtime.GOOS != "linux" {
		return errors.New("install is for Linux (systemd) and Windows; run `homenet-agent run` under your own supervisor")
	}
	if _, err := os.Stat("/run/systemd/system"); err != nil {
		return errors.New("systemd isn't running here; run `homenet-agent run` under your own init system")
	}
	if err := os.WriteFile(unitPath, []byte(Unit(exe, args)), 0o644); err != nil {
		return fmt.Errorf("write %s (run with sudo): %w", unitPath, err)
	}
	for _, a := range [][]string{{"daemon-reload"}, {"enable", "--now", Name}} {
		if out, err := exec.Command("systemctl", a...).CombinedOutput(); err != nil {
			return fmt.Errorf("systemctl %s: %v: %s", strings.Join(a, " "), err, out)
		}
	}
	return nil
}

func Uninstall() error {
	_ = exec.Command("systemctl", "disable", "--now", Name).Run()
	if err := os.Remove(unitPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	_ = exec.Command("systemctl", "daemon-reload").Run()
	return nil
}

func Status() string {
	out, err := exec.Command("systemctl", "is-active", Name).Output()
	s := strings.TrimSpace(string(out))
	if s == "" && err != nil {
		return "not installed"
	}
	return s
}
