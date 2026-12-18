//go:build linux

package collect

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/homenet/agent/internal/protocol"
)

type platformState struct{}

func (c *Collector) system() protocol.System {
	s := protocol.System{}
	s.Hostname, _ = os.Hostname()
	osr := ParseOSRelease(readFile("/etc/os-release"))
	s.OS = osr["NAME"]
	if s.OS == "" {
		s.OS = "Linux"
	}
	s.OSVersion = osr["VERSION_ID"]
	var u syscall.Utsname
	if syscall.Uname(&u) == nil {
		s.Kernel = cstr(u.Release[:])
	}
	// DMI: vendor/model are world-readable; the serial needs root (the service runs as root).
	s.Vendor = readFile("/sys/class/dmi/id/sys_vendor")
	s.Model = readFile("/sys/class/dmi/id/product_name")
	s.Serial = readFile("/sys/class/dmi/id/product_serial")
	if s.Model == "" {
		// Raspberry Pi and other device-tree boards.
		s.Model = strings.TrimRight(readFile("/proc/device-tree/model"), "\x00")
	}
	if s.Serial == "" {
		s.Serial = strings.TrimRight(readFile("/proc/device-tree/serial-number"), "\x00")
	}
	cores := 0
	for _, l := range lines(readFile("/proc/cpuinfo")) {
		k, v, ok := strings.Cut(l, ":")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		if (k == "model name" || k == "Model" || k == "Hardware") && s.CPUModel == "" {
			s.CPUModel = strings.TrimSpace(v)
		}
		if k == "processor" {
			cores++
		}
	}
	s.CPUCores = cores
	total, _ := ParseMeminfo(readFile("/proc/meminfo"))
	s.MemTotal = total
	for _, l := range lines(readFile("/proc/stat")) {
		if strings.HasPrefix(l, "btime ") {
			if v, err := strconv.ParseInt(strings.TrimSpace(l[6:]), 10, 64); err == nil {
				s.BootTime = time.Unix(v, 0).UTC().Format(time.RFC3339)
			}
		}
	}
	return s
}

func cstr[T int8 | uint8](b []T) string {
	out := make([]byte, 0, len(b))
	for _, c := range b {
		if c == 0 {
			break
		}
		out = append(out, byte(c))
	}
	return string(out)
}

var realFS = map[string]bool{
	"ext2": true, "ext3": true, "ext4": true, "xfs": true, "btrfs": true, "zfs": true, "f2fs": true,
	"vfat": true, "exfat": true, "ntfs": true, "ntfs3": true, "jfs": true, "reiserfs": true, "bcachefs": true,
	"nfs": true, "nfs4": true, "cifs": true, "fuseblk": true,
}

func (c *Collector) metrics(now time.Time) protocol.Metrics {
	m := protocol.Metrics{}
	if busy, total, ok := ParseProcStatCPU(readFile("/proc/stat")); ok {
		m.CPUPct = c.cpuPct(busy, total)
	}
	if total, avail := ParseMeminfo(readFile("/proc/meminfo")); total > 0 {
		used := total - avail
		m.MemUsed = protocol.F(used)
		m.MemUsedPct = protocol.F(used / total * 100)
	}
	if f := strings.Fields(readFile("/proc/loadavg")); len(f) > 0 {
		if v, err := strconv.ParseFloat(f[0], 64); err == nil {
			m.Load1 = &v
		}
	}
	m.TempC = maxTemp()
	seen := map[string]bool{}
	for _, l := range lines(readFile("/proc/mounts")) {
		f := strings.Fields(l)
		if len(f) < 3 || !realFS[f[2]] || seen[f[0]] {
			continue
		}
		seen[f[0]] = true
		mount := strings.ReplaceAll(f[1], `\040`, " ")
		var st syscall.Statfs_t
		if syscall.Statfs(mount, &st) != nil || st.Blocks == 0 {
			continue
		}
		bs := float64(st.Bsize)
		total := float64(st.Blocks) * bs
		m.Disks = append(m.Disks, protocol.Disk{Mount: mount, Total: total, Used: total - float64(st.Bfree)*bs})
		if len(m.Disks) >= 64 {
			break
		}
	}
	counters := ParseProcNetDev(readFile("/proc/net/dev"))
	delete(counters, "lo")
	m.Nets = c.netRates(now, counters)
	return m
}

// maxTemp is the hottest thermal zone or hwmon sensor, in °C.
func maxTemp() *float64 {
	var best *float64
	consider := func(p string) {
		v, err := strconv.ParseFloat(readFile(p), 64)
		if err != nil || v <= 0 {
			return
		}
		v /= 1000
		if v > 150 {
			return
		}
		if best == nil || v > *best {
			best = &v
		}
	}
	zones, _ := filepath.Glob("/sys/class/thermal/thermal_zone*/temp")
	for _, z := range zones {
		consider(z)
	}
	if best == nil {
		mons, _ := filepath.Glob("/sys/class/hwmon/hwmon*/temp*_input")
		for _, z := range mons {
			consider(z)
		}
	}
	return best
}

func (c *Collector) linkSpeed(i net.Interface) int {
	v, err := strconv.Atoi(readFile(fmt.Sprintf("/sys/class/net/%s/speed", i.Name)))
	if err != nil || v <= 0 || v > 1_000_000 {
		return 0
	}
	return v
}

func (c *Collector) listening() []protocol.Listening {
	var all []protocol.Listening
	var inodes []string
	for _, p := range []string{"tcp", "tcp6", "udp", "udp6"} {
		l, ino := ParseProcNet(readFile("/proc/net/"+p), p)
		all = append(all, l...)
		inodes = append(inodes, ino...)
	}
	procs := socketOwners()
	for i := range all {
		if i < len(inodes) {
			all[i].Process = procs[inodes[i]]
		}
	}
	return all
}

// socketOwners maps socket inode → process name by scanning /proc/*/fd (needs root for others').
func socketOwners() map[string]string {
	out := map[string]string{}
	pids, _ := os.ReadDir("/proc")
	for _, p := range pids {
		if _, err := strconv.Atoi(p.Name()); err != nil {
			continue
		}
		fds, err := os.ReadDir(filepath.Join("/proc", p.Name(), "fd"))
		if err != nil {
			continue
		}
		var comm string
		for _, fd := range fds {
			link, err := os.Readlink(filepath.Join("/proc", p.Name(), "fd", fd.Name()))
			if err != nil || !strings.HasPrefix(link, "socket:[") {
				continue
			}
			if comm == "" {
				comm = readFile(filepath.Join("/proc", p.Name(), "comm"))
			}
			out[strings.TrimSuffix(strings.TrimPrefix(link, "socket:["), "]")] = comm
		}
	}
	return out
}

func (c *Collector) servicesList() []protocol.ServiceState {
	out, err := run(10*time.Second, "systemctl", "list-units", "--type=service", "--state=running", "--no-legend", "--plain", "--no-pager")
	if err != nil {
		return []protocol.ServiceState{}
	}
	var svcs []protocol.ServiceState
	for _, l := range lines(out) {
		f := strings.Fields(l)
		if len(f) < 4 {
			continue
		}
		svcs = append(svcs, protocol.ServiceState{Name: strings.TrimSuffix(f[0], ".service"), State: f[3]})
	}
	sort.Slice(svcs, func(i, j int) bool { return svcs[i].Name < svcs[j].Name })
	return svcs
}

func (c *Collector) arp() []protocol.ARPEntry {
	return ParseProcARP(readFile("/proc/net/arp"))
}
