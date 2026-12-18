// Package probe checks reachability: TCP connects for the (opt-in) WAN probe, and the system
// `ping` for devices on the LAN (no raw-socket privileges needed in the agent itself).
package probe

import (
	"context"
	"net"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/homenet/agent/internal/protocol"
)

// TCP connects to each target once and reports success and the connect time.
func TCP(targets []protocol.HostPort, timeout time.Duration) []protocol.Probe {
	out := make([]protocol.Probe, len(targets))
	var wg sync.WaitGroup
	for i, t := range targets {
		wg.Add(1)
		go func(i int, t protocol.HostPort) {
			defer wg.Done()
			addr := net.JoinHostPort(t.Host, strconv.Itoa(t.Port))
			start := time.Now()
			conn, err := net.DialTimeout("tcp", addr, timeout)
			p := protocol.Probe{Target: addr, OK: err == nil}
			if err == nil {
				conn.Close()
				p.RttMs = protocol.F(float64(time.Since(start).Microseconds()) / 1000)
			}
			out[i] = p
		}(i, t)
	}
	wg.Wait()
	return out
}

var ipv4 = regexp.MustCompile(`^\d{1,3}(\.\d{1,3}){3}$`)

// PingArgs is the one-echo ping command for this OS.
func PingArgs(ip string) []string {
	if runtime.GOOS == "windows" {
		return []string{"ping", "-n", "1", "-w", "1000", ip}
	}
	return []string{"ping", "-n", "-c", "1", "-W", "1", ip}
}

// Ping checks many IPv4 hosts, a few at a time. Unknown or malformed targets are skipped.
func Ping(ips []string, parallel int) []protocol.Probe {
	if parallel < 1 {
		parallel = 16
	}
	var mu sync.Mutex
	var out []protocol.Probe
	sem := make(chan struct{}, parallel)
	var wg sync.WaitGroup
	for _, ip := range ips {
		if !ipv4.MatchString(ip) || net.ParseIP(ip) == nil {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(ip string) {
			defer wg.Done()
			defer func() { <-sem }()
			args := PingArgs(ip)
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			b, err := exec.CommandContext(ctx, args[0], args[1:]...).CombinedOutput()
			p := protocol.Probe{Target: ip, OK: err == nil && !unreachable(string(b))}
			if p.OK {
				p.RttMs = ParseRtt(string(b))
			}
			mu.Lock()
			out = append(out, p)
			mu.Unlock()
		}(ip)
	}
	wg.Wait()
	return out
}

// Windows ping exits 0 for "Destination host unreachable" replies from a router.
func unreachable(s string) bool {
	return strings.Contains(strings.ToLower(s), "unreachable")
}

var rttRe = regexp.MustCompile(`(?i)(?:time|zeit|temps|tiempo|tempo)\s*[=<]\s*(\d+(?:[.,]\d+)?)\s*ms`)

func ParseRtt(s string) *float64 {
	m := rttRe.FindStringSubmatch(s)
	if m == nil {
		return nil
	}
	v, err := strconv.ParseFloat(strings.Replace(m[1], ",", ".", 1), 64)
	if err != nil {
		return nil
	}
	return &v
}
