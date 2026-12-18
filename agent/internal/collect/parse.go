package collect

// Parsers for the text that the OS and tools print. Pure functions, unit-tested on any platform.

import (
	"bufio"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/homenet/agent/internal/protocol"
)

func lines(s string) []string {
	var out []string
	sc := bufio.NewScanner(strings.NewReader(s))
	sc.Buffer(make([]byte, 1024*1024), 1024*1024)
	for sc.Scan() {
		out = append(out, sc.Text())
	}
	return out
}

// hexAddr decodes /proc/net/tcp's "0100007F:0016" (little-endian v4) or the 32-hex-digit v6 form.
func hexAddr(s string) (string, int, bool) {
	host, portHex, ok := strings.Cut(s, ":")
	if !ok {
		return "", 0, false
	}
	port, err := strconv.ParseUint(portHex, 16, 16)
	if err != nil {
		return "", 0, false
	}
	b, err := hex.DecodeString(host)
	if err != nil || (len(b) != 4 && len(b) != 16) {
		return "", 0, false
	}
	// Each 32-bit word is little-endian.
	for i := 0; i+4 <= len(b); i += 4 {
		b[i], b[i+1], b[i+2], b[i+3] = b[i+3], b[i+2], b[i+1], b[i]
	}
	return net.IP(b).String(), int(port), true
}

// ParseProcNet reads /proc/net/{tcp,tcp6,udp,udp6}. TCP sockets in LISTEN (0A) and unconnected UDP
// sockets (07 with no remote) are "listening". Returns the entries and each one's socket inode.
func ParseProcNet(content, proto string) ([]protocol.Listening, []string) {
	var out []protocol.Listening
	var inodes []string
	for i, l := range lines(content) {
		if i == 0 {
			continue
		}
		f := strings.Fields(l)
		if len(f) < 10 {
			continue
		}
		state := f[3]
		if strings.HasPrefix(proto, "tcp") && state != "0A" {
			continue
		}
		if strings.HasPrefix(proto, "udp") {
			if state != "07" {
				continue
			}
			if _, rport, ok := hexAddr(f[2]); !ok || rport != 0 {
				continue
			}
		}
		ip, port, ok := hexAddr(f[1])
		if !ok || port == 0 {
			continue
		}
		p := "tcp"
		if strings.HasPrefix(proto, "udp") {
			p = "udp"
		}
		out = append(out, protocol.Listening{Proto: p, Port: port, Address: ip})
		inodes = append(inodes, f[9])
	}
	return out, inodes
}

// DedupeListening drops repeats (the same port on v4 and v6 wildcard, say) and sorts by port.
func DedupeListening(in []protocol.Listening) []protocol.Listening {
	seen := map[string]bool{}
	var out []protocol.Listening
	for _, l := range in {
		k := fmt.Sprintf("%s/%d/%s", l.Proto, l.Port, l.Address)
		if seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, l)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Port != out[j].Port {
			return out[i].Port < out[j].Port
		}
		return out[i].Proto < out[j].Proto
	})
	if len(out) > 512 {
		out = out[:512]
	}
	return out
}

var macRe = regexp.MustCompile(`(?i)^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$`)

func normMAC(s string) string {
	return strings.ToLower(strings.ReplaceAll(s, "-", ":"))
}

// ParseProcARP reads /proc/net/arp (complete entries only).
func ParseProcARP(content string) []protocol.ARPEntry {
	var out []protocol.ARPEntry
	for i, l := range lines(content) {
		f := strings.Fields(l)
		if i == 0 || len(f) < 4 || f[2] == "0x0" || !macRe.MatchString(f[3]) || f[3] == "00:00:00:00:00:00" {
			continue
		}
		out = append(out, protocol.ARPEntry{IP: f[0], MAC: normMAC(f[3])})
	}
	return out
}

// ParseArpA reads Windows `arp -a` (dynamic and static entries, no broadcast/multicast).
func ParseArpA(content string) []protocol.ARPEntry {
	var out []protocol.ARPEntry
	for _, l := range lines(content) {
		f := strings.Fields(l)
		if len(f) < 3 || net.ParseIP(f[0]) == nil || !macRe.MatchString(f[1]) {
			continue
		}
		mac := normMAC(f[1])
		if mac == "ff:ff:ff:ff:ff:ff" || strings.HasPrefix(mac, "01:00:5e") || strings.HasPrefix(mac, "33:33") {
			continue
		}
		out = append(out, protocol.ARPEntry{IP: f[0], MAC: mac})
	}
	return out
}

// ParseNetstatWindows reads `netstat -ano`: TCP LISTENING rows and UDP rows bound to "*:*".
// Returns the entries and their PIDs.
func ParseNetstatWindows(content string) ([]protocol.Listening, []int) {
	var out []protocol.Listening
	var pids []int
	for _, l := range lines(content) {
		f := strings.Fields(l)
		if len(f) < 4 {
			continue
		}
		proto := strings.ToLower(f[0])
		var pidField string
		switch {
		case proto == "tcp" && len(f) >= 5 && f[3] == "LISTENING":
			pidField = f[4]
		case proto == "udp" && f[2] == "*:*":
			pidField = f[3]
		default:
			continue
		}
		i := strings.LastIndex(f[1], ":")
		if i < 0 {
			continue
		}
		port, err := strconv.Atoi(f[1][i+1:])
		if err != nil || port == 0 {
			continue
		}
		addr := strings.Trim(f[1][:i], "[]")
		pid, _ := strconv.Atoi(pidField)
		out = append(out, protocol.Listening{Proto: proto, Port: port, Address: addr})
		pids = append(pids, pid)
	}
	return out, pids
}

// ParseOSRelease reads /etc/os-release into NAME, VERSION_ID, PRETTY_NAME …
func ParseOSRelease(content string) map[string]string {
	out := map[string]string{}
	for _, l := range lines(content) {
		k, v, ok := strings.Cut(l, "=")
		if !ok || strings.HasPrefix(strings.TrimSpace(k), "#") {
			continue
		}
		out[strings.TrimSpace(k)] = strings.Trim(strings.TrimSpace(v), `"'`)
	}
	return out
}

// ParseMeminfo returns total and available memory in bytes.
func ParseMeminfo(content string) (total, avail float64) {
	var free, buffers, cached float64
	for _, l := range lines(content) {
		f := strings.Fields(l)
		if len(f) < 2 {
			continue
		}
		v, _ := strconv.ParseFloat(f[1], 64)
		v *= 1024
		switch f[0] {
		case "MemTotal:":
			total = v
		case "MemAvailable:":
			avail = v
		case "MemFree:":
			free = v
		case "Buffers:":
			buffers = v
		case "Cached:":
			cached = v
		}
	}
	if avail == 0 {
		avail = free + buffers + cached
	}
	return
}

// ParseProcStatCPU returns the aggregate busy and total jiffies from /proc/stat.
func ParseProcStatCPU(content string) (busy, total uint64, ok bool) {
	for _, l := range lines(content) {
		f := strings.Fields(l)
		if len(f) < 5 || f[0] != "cpu" {
			continue
		}
		var vals []uint64
		for _, x := range f[1:] {
			v, err := strconv.ParseUint(x, 10, 64)
			if err != nil {
				return 0, 0, false
			}
			vals = append(vals, v)
		}
		// user nice system idle iowait irq softirq steal (guest is already in user)
		for i, v := range vals {
			if i >= 8 {
				break
			}
			total += v
			if i != 3 && i != 4 {
				busy += v
			}
		}
		return busy, total, true
	}
	return 0, 0, false
}

// ParseProcNetDev reads /proc/net/dev into per-interface rx/tx byte counters.
func ParseProcNetDev(content string) map[string][2]uint64 {
	out := map[string][2]uint64{}
	for _, l := range lines(content) {
		name, rest, ok := strings.Cut(l, ":")
		if !ok {
			continue
		}
		f := strings.Fields(rest)
		if len(f) < 9 {
			continue
		}
		rx, err1 := strconv.ParseUint(f[0], 10, 64)
		tx, err2 := strconv.ParseUint(f[8], 10, 64)
		if err1 == nil && err2 == nil {
			out[strings.TrimSpace(name)] = [2]uint64{rx, tx}
		}
	}
	return out
}

var (
	traceLine   = regexp.MustCompile(`^\s*(\d+)\s+(.*)$`)
	rttRe       = regexp.MustCompile(`([<]?\d+(?:\.\d+)?)\s*ms`)
	ipInLine    = regexp.MustCompile(`(\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]*:[0-9a-fA-F:]+)`)
	bracketedIP = regexp.MustCompile(`\[([^\]]+)\]`)
)

func parseRtt(s string) *float64 {
	m := rttRe.FindStringSubmatch(s)
	if m == nil {
		return nil
	}
	v, err := strconv.ParseFloat(strings.TrimPrefix(m[1], "<"), 64)
	if err != nil {
		return nil
	}
	return &v
}

// ParseTraceroute reads `traceroute -n` (Linux) or `tracert -d` (Windows) output.
func ParseTraceroute(content string) []protocol.Hop {
	var hops []protocol.Hop
	for _, l := range lines(content) {
		m := traceLine.FindStringSubmatch(l)
		if m == nil {
			continue
		}
		n, _ := strconv.Atoi(m[1])
		if n < 1 || n > 64 {
			continue
		}
		rest := m[2]
		ip := ""
		if b := bracketedIP.FindStringSubmatch(rest); b != nil && net.ParseIP(b[1]) != nil {
			ip = b[1]
		} else {
			for _, cand := range ipInLine.FindAllString(rest, -1) {
				if net.ParseIP(cand) != nil {
					ip = cand
					break
				}
			}
		}
		h := protocol.Hop{Hop: n, IP: ip}
		if ip != "" {
			h.RttMs = parseRtt(rest)
		}
		hops = append(hops, h)
	}
	return hops
}

// ParseIperf3 reads `iperf3 -J` client output.
func ParseIperf3(b []byte) (protocol.JobResult, error) {
	var j struct {
		Error string `json:"error"`
		End   struct {
			SumSent struct {
				BitsPerSecond float64 `json:"bits_per_second"`
				Retransmits   int     `json:"retransmits"`
			} `json:"sum_sent"`
			SumReceived struct {
				BitsPerSecond float64 `json:"bits_per_second"`
			} `json:"sum_received"`
		} `json:"end"`
	}
	if err := json.Unmarshal(b, &j); err != nil {
		return protocol.JobResult{}, fmt.Errorf("iperf3 output: %w", err)
	}
	if j.Error != "" {
		return protocol.JobResult{OK: false, Error: j.Error}, nil
	}
	return protocol.JobResult{
		OK:          true,
		SentBps:     protocol.F(j.End.SumSent.BitsPerSecond),
		ReceivedBps: protocol.F(j.End.SumReceived.BitsPerSecond),
		Retransmits: protocol.I(j.End.SumSent.Retransmits),
	}, nil
}

// ParseUpsc reads `upsc <ups>` ("battery.charge: 100").
func ParseUpsc(name, content string) *protocol.UPS {
	kv := map[string]string{}
	for _, l := range lines(content) {
		k, v, ok := strings.Cut(l, ":")
		if ok {
			kv[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	status, ok := kv["ups.status"]
	if !ok {
		return nil
	}
	num := func(k string) *float64 {
		if v, err := strconv.ParseFloat(kv[k], 64); err == nil {
			return &v
		}
		return nil
	}
	return &protocol.UPS{Name: name, Status: status, ChargePct: num("battery.charge"), RuntimeSec: num("battery.runtime"), LoadPct: num("ups.load")}
}
