// Package collect gathers what the agent reports: system info, metrics, interfaces, listening
// ports, services and containers, the ARP cache, local TLS certificates, a NUT UPS and backup
// freshness. All read-only. Platform-specific pieces live in collect_<os>.go.
package collect

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"net"
	"os"
	"os/exec"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/homenet/agent/internal/protocol"
)

// Collector keeps the previous counters so rates (CPU %, bytes/s) come from deltas.
type Collector struct {
	mu       sync.Mutex
	prevCPU  [2]uint64
	prevNet  map[string][2]uint64
	prevAt   time.Time
	certs    []protocol.Cert
	certsAt  time.Time
	services []protocol.ServiceState
	svcAt    time.Time
	plat     platformState
}

func New() *Collector { return &Collector{prevNet: map[string][2]uint64{}} }

// ARP reads the host's ARP cache (for discovery sweeps).
func (c *Collector) ARP() []protocol.ARPEntry { return c.arp() }

// run executes a command with a timeout and returns its stdout.
func run(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, name, args...).Output()
	return string(out), err
}

func readFile(p string) string {
	b, err := os.ReadFile(p)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// Collect builds one report under the given config.
func (c *Collector) Collect(cfg protocol.Config) protocol.Report {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	r := protocol.Report{TS: now.UTC().Format(time.RFC3339Nano)}
	r.System = c.system()
	r.System.Platform = runtime.GOOS
	r.System.Arch = runtime.GOARCH
	r.System.AgentVersion = protocol.Version
	if h, err := os.Hostname(); err == nil && r.System.Hostname == "" {
		r.System.Hostname = h
	}
	if r.System.CPUCores == 0 {
		r.System.CPUCores = runtime.NumCPU()
	}
	r.Metrics = c.metrics(now)
	r.Interfaces = c.interfaces()
	r.Listening = DedupeListening(c.listening())
	if now.Sub(c.svcAt) > 10*time.Minute || c.services == nil {
		c.services = c.servicesList()
		c.svcAt = now
	}
	r.Services = c.services
	r.Containers = dockerContainers()
	if cfg.ARP {
		r.ARP = c.arp()
	}
	if cfg.Certs {
		if now.Sub(c.certsAt) > 6*time.Hour || c.certs == nil {
			c.certs = localCerts(r.Listening)
			c.certsAt = now
		}
		r.Certs = c.certs
	}
	if cfg.NUT {
		r.UPS = nutUPS(cfg.NUTUps)
	}
	r.Backups = backups(cfg.Backups)
	c.prevAt = now
	return r
}

func (c *Collector) netRates(now time.Time, counters map[string][2]uint64) []protocol.NetRate {
	var out []protocol.NetRate
	dt := now.Sub(c.prevAt).Seconds()
	for name, cur := range counters {
		prev, ok := c.prevNet[name]
		if ok && dt > 0 && !c.prevAt.IsZero() {
			rx := delta(prev[0], cur[0])
			tx := delta(prev[1], cur[1])
			out = append(out, protocol.NetRate{Name: name, RxBps: float64(rx) * 8 / dt, TxBps: float64(tx) * 8 / dt})
		}
	}
	c.prevNet = counters
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// delta handles counters that wrapped (32-bit on Windows) or reset.
func delta(prev, cur uint64) uint64 {
	if cur >= prev {
		return cur - prev
	}
	if prev <= 0xFFFFFFFF {
		return cur + (0x100000000 - prev)
	}
	return 0
}

func (c *Collector) cpuPct(busy, total uint64) *float64 {
	prev := c.prevCPU
	c.prevCPU = [2]uint64{busy, total}
	if prev[1] == 0 || total <= prev[1] {
		return nil
	}
	p := float64(busy-prev[0]) / float64(total-prev[1]) * 100
	if p < 0 {
		p = 0
	} else if p > 100 {
		p = 100
	}
	return &p
}

func (c *Collector) interfaces() []protocol.Interface {
	ifs, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var out []protocol.Interface
	for _, i := range ifs {
		if i.Flags&net.FlagLoopback != 0 {
			continue
		}
		pi := protocol.Interface{Name: i.Name, MAC: strings.ToLower(i.HardwareAddr.String()), MTU: i.MTU, Up: i.Flags&net.FlagUp != 0}
		if s := c.linkSpeed(i); s > 0 {
			pi.SpeedMbps = protocol.I(s)
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			pi.Addrs = append(pi.Addrs, a.String())
		}
		out = append(out, pi)
	}
	if len(out) > 128 {
		out = out[:128]
	}
	return out
}

// localCerts reads the certificate served on each local TCP port that speaks TLS. Only the public
// certificate is read; nothing is sent to the port beyond a TLS hello.
func localCerts(listening []protocol.Listening) []protocol.Cert {
	var out []protocol.Cert
	tried := 0
	for _, l := range listening {
		if l.Proto != "tcp" || tried >= 32 {
			continue
		}
		tried++
		host := "127.0.0.1"
		if ip := net.ParseIP(l.Address); ip != nil && !ip.IsUnspecified() && !ip.IsLoopback() {
			host = l.Address
		} else if ip != nil && ip.To4() == nil {
			host = "::1"
		}
		d := &net.Dialer{Timeout: 1500 * time.Millisecond}
		conn, err := tls.DialWithDialer(d, "tcp", net.JoinHostPort(host, fmt.Sprint(l.Port)), &tls.Config{InsecureSkipVerify: true}) //nolint:gosec // reading, not trusting
		if err != nil {
			continue
		}
		certs := conn.ConnectionState().PeerCertificates
		conn.Close()
		if len(certs) == 0 {
			continue
		}
		out = append(out, certInfo(l.Port, certs[0]))
		if len(out) >= 64 {
			break
		}
	}
	return out
}

func certInfo(port int, c *x509.Certificate) protocol.Cert {
	sum := sha256.Sum256(c.Raw)
	fp := make([]string, len(sum))
	for i, b := range sum {
		fp[i] = fmt.Sprintf("%02X", b)
	}
	sans := append([]string{}, c.DNSNames...)
	for _, ip := range c.IPAddresses {
		sans = append(sans, ip.String())
	}
	return protocol.Cert{
		Port:        port,
		CommonName:  c.Subject.CommonName,
		SANs:        sans,
		Issuer:      c.Issuer.String(),
		NotBefore:   c.NotBefore.UTC().Format(time.RFC3339),
		NotAfter:    c.NotAfter.UTC().Format(time.RFC3339),
		Fingerprint: strings.Join(fp, ":"),
	}
}

func nutUPS(name string) *protocol.UPS {
	if name == "" {
		out, err := run(5*time.Second, "upsc", "-l")
		if err != nil {
			return nil
		}
		ls := strings.Fields(out)
		if len(ls) == 0 {
			return nil
		}
		name = ls[0]
	}
	out, err := run(5*time.Second, "upsc", name)
	if err != nil {
		return nil
	}
	return ParseUpsc(name, out)
}

// backups reports each watched path's newest modification time (a folder: its newest entry).
func backups(watch []protocol.BackupWatch) []protocol.Backup {
	var out []protocol.Backup
	for _, w := range watch {
		b := protocol.Backup{Name: w.Name, Path: w.Path}
		if t, ok := newest(w.Path); ok {
			s := t.UTC().Format(time.RFC3339)
			b.LastModified = &s
		}
		out = append(out, b)
	}
	return out
}

func newest(p string) (time.Time, bool) {
	st, err := os.Stat(p)
	if err != nil {
		return time.Time{}, false
	}
	t := st.ModTime()
	if st.IsDir() {
		entries, _ := os.ReadDir(p)
		for i, e := range entries {
			if i > 5000 {
				break
			}
			if info, err := e.Info(); err == nil && info.ModTime().After(t) {
				t = info.ModTime()
			}
		}
	}
	return t, true
}
