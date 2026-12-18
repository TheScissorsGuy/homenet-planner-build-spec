// Package ops runs the Phase 15 jobs: named control actions, discovery sweeps and config pulls.
// Every one is checked against the host's own actions.json / credentials.json first (see local):
// the server's signed request is necessary but never sufficient. Nothing runs through a shell.
package ops

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/homenet/agent/internal/local"
	"github.com/homenet/agent/internal/protocol"
)

func fail(err error) protocol.JobResult { return protocol.JobResult{OK: false, Error: err.Error()} }

// Check says why the local allowlist refuses an action, or nil. Mirrors checkAction in the
// server's shared/src/ops.ts; this copy is the one that counts.
func Check(a *local.Actions, p protocol.JobParams) error {
	if a == nil {
		return local.ErrNoActions
	}
	t := strings.TrimSpace(p.Target)
	switch p.Action {
	case "reboot":
		if !a.Reboot {
			return errors.New("reboot isn't allowed in actions.json")
		}
	case "shutdown":
		if !a.Shutdown {
			return errors.New("shutdown isn't allowed in actions.json")
		}
	case "wol":
		if !a.WOL {
			return errors.New("Wake-on-LAN isn't allowed in actions.json")
		}
		if _, err := net.ParseMAC(t); err != nil {
			return errors.New("Wake-on-LAN needs a MAC address")
		}
		if p.Broadcast != "" && net.ParseIP(p.Broadcast).To4() == nil {
			return errors.New("broadcast must be an IPv4 address")
		}
	case "restart-service":
		if !local.NameRe.MatchString(t) {
			return errors.New("bad service name")
		}
		if !local.Listed(a.Services, t) {
			return fmt.Errorf("service %q isn't in actions.json", t)
		}
	case "restart-container":
		if !local.NameRe.MatchString(t) {
			return errors.New("bad container name")
		}
		if !local.Listed(a.Containers, t) {
			return fmt.Errorf("container %q isn't in actions.json", t)
		}
	case "script":
		if _, ok := a.Scripts[t]; !ok {
			return fmt.Errorf("script %q isn't in actions.json", t)
		}
	default:
		return fmt.Errorf("unknown action %q", p.Action)
	}
	return nil
}

// Action runs one allowlisted action. Reboot and shutdown are scheduled after DelaySec so the
// result reaches the server first.
func Action(dir string, p protocol.JobParams) protocol.JobResult {
	a, err := local.LoadActions(dir)
	if err != nil {
		return fail(err)
	}
	if err := Check(a, p); err != nil {
		return fail(err)
	}
	t := strings.TrimSpace(p.Target)
	switch p.Action {
	case "wol":
		if err := WakeOnLAN(t, p.Broadcast); err != nil {
			return fail(err)
		}
		return protocol.JobResult{OK: true, Output: "magic packet sent to " + t}
	case "reboot", "shutdown":
		delay := min(max(p.DelaySec, 0), 600)
		name, args := powerCommand(p.Action, delay)
		if runtime.GOOS == "windows" {
			// shutdown.exe takes the delay itself.
			if out, err := exec.Command(name, args...).CombinedOutput(); err != nil {
				return fail(fmt.Errorf("%s: %v %s", p.Action, err, tail(string(out))))
			}
		} else {
			go func() {
				time.Sleep(time.Duration(delay+2) * time.Second)
				_ = exec.Command(name, args...).Run()
			}()
		}
		return protocol.JobResult{OK: true, Output: fmt.Sprintf("%s in %d s", p.Action, delay)}
	case "restart-service":
		name, args := serviceCommand(t)
		return runCmd(2*time.Minute, name, args...)
	case "restart-container":
		return runCmd(2*time.Minute, "docker", "restart", t)
	case "script":
		s := a.Scripts[t]
		timeout := time.Duration(s.TimeoutSec) * time.Second
		if timeout <= 0 || timeout > 30*time.Minute {
			timeout = 5 * time.Minute
		}
		return runCmd(timeout, s.Path, s.Args...)
	}
	return fail(fmt.Errorf("unknown action %q", p.Action))
}

func powerCommand(action string, delay int) (string, []string) {
	if runtime.GOOS == "windows" {
		flag := "/s"
		if action == "reboot" {
			flag = "/r"
		}
		return "shutdown", []string{flag, "/t", strconv.Itoa(delay), "/c", "HomeNet power playbook"}
	}
	if action == "reboot" {
		return "systemctl", []string{"reboot"}
	}
	return "systemctl", []string{"poweroff"}
}

func serviceCommand(name string) (string, []string) {
	if runtime.GOOS == "windows" {
		// The name is checked against NameRe (no spaces, quotes or ;) and passed as one argument.
		return "powershell", []string{"-NoProfile", "-NonInteractive", "-Command", "Restart-Service", "-Force", "-Name", name}
	}
	return "systemctl", []string{"restart", name}
}

func runCmd(timeout time.Duration, name string, args ...string) protocol.JobResult {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
	if err != nil {
		return protocol.JobResult{OK: false, Error: fmt.Sprintf("%s: %v", name, err), Output: tail(string(out))}
	}
	return protocol.JobResult{OK: true, Output: tail(string(out))}
}

// tail keeps the last 2000 bytes of output.
func tail(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 2000 {
		return "…" + s[len(s)-1999:]
	}
	return s
}

// MagicPacket is 6×0xFF then the MAC 16 times.
func MagicPacket(mac string) ([]byte, error) {
	hw, err := net.ParseMAC(mac)
	if err != nil || len(hw) != 6 {
		return nil, errors.New("Wake-on-LAN needs a 6-byte MAC address")
	}
	pkt := make([]byte, 0, 102)
	for range 6 {
		pkt = append(pkt, 0xff)
	}
	for range 16 {
		pkt = append(pkt, hw...)
	}
	return pkt, nil
}

// WakeOnLAN sends a magic packet to the broadcast address (default 255.255.255.255) on UDP 9.
func WakeOnLAN(mac, broadcast string) error {
	pkt, err := MagicPacket(mac)
	if err != nil {
		return err
	}
	if broadcast == "" {
		broadcast = "255.255.255.255"
	}
	dst, err := net.ResolveUDPAddr("udp4", net.JoinHostPort(broadcast, "9"))
	if err != nil {
		return err
	}
	lc := net.ListenConfig{Control: broadcastControl}
	conn, err := lc.ListenPacket(context.Background(), "udp4", ":0")
	if err != nil {
		return err
	}
	defer conn.Close()
	_, err = conn.WriteTo(pkt, dst)
	return err
}
