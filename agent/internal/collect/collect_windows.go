//go:build windows

package collect

import (
	"net"
	"sort"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"

	"github.com/homenet/agent/internal/protocol"
)

type platformState struct{}

var (
	kernel32                 = windows.NewLazySystemDLL("kernel32.dll")
	procGetSystemTimes       = kernel32.NewProc("GetSystemTimes")
	procGlobalMemoryStatusEx = kernel32.NewProc("GlobalMemoryStatusEx")
	procGetTickCount64       = kernel32.NewProc("GetTickCount64")
)

type memoryStatusEx struct {
	Length               uint32
	MemoryLoad           uint32
	TotalPhys            uint64
	AvailPhys            uint64
	TotalPageFile        uint64
	AvailPageFile        uint64
	TotalVirtual         uint64
	AvailVirtual         uint64
	AvailExtendedVirtual uint64
}

func memStatus() (memoryStatusEx, bool) {
	m := memoryStatusEx{Length: uint32(unsafe.Sizeof(memoryStatusEx{}))}
	r, _, _ := procGlobalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&m)))
	return m, r != 0
}

func regString(k registry.Key, path, name string) string {
	key, err := registry.OpenKey(k, path, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer key.Close()
	v, _, err := key.GetStringValue(name)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(v)
}

func (c *Collector) system() protocol.System {
	s := protocol.System{}
	const cv = `SOFTWARE\Microsoft\Windows NT\CurrentVersion`
	s.OS = regString(registry.LOCAL_MACHINE, cv, "ProductName")
	if s.OS == "" {
		s.OS = "Windows"
	}
	build := regString(registry.LOCAL_MACHINE, cv, "CurrentBuild")
	// Windows 11 still says "Windows 10" in ProductName; the build number tells them apart.
	if strings.HasPrefix(s.OS, "Windows 10") && build >= "22000" && len(build) == 5 {
		s.OS = "Windows 11" + strings.TrimPrefix(s.OS, "Windows 10")
	}
	s.OSVersion = regString(registry.LOCAL_MACHINE, cv, "DisplayVersion")
	s.Kernel = build
	const bios = `HARDWARE\DESCRIPTION\System\BIOS`
	s.Vendor = regString(registry.LOCAL_MACHINE, bios, "SystemManufacturer")
	s.Model = regString(registry.LOCAL_MACHINE, bios, "SystemProductName")
	s.CPUModel = regString(registry.LOCAL_MACHINE, `HARDWARE\DESCRIPTION\System\CentralProcessor\0`, "ProcessorNameString")
	if m, ok := memStatus(); ok {
		s.MemTotal = float64(m.TotalPhys)
	}
	if r, _, _ := procGetTickCount64.Call(); r != 0 {
		s.BootTime = time.Now().Add(-time.Duration(r) * time.Millisecond).UTC().Truncate(time.Minute).Format(time.RFC3339)
	}
	return s
}

func ft(f windows.Filetime) uint64 { return uint64(f.HighDateTime)<<32 | uint64(f.LowDateTime) }

func (c *Collector) metrics(now time.Time) protocol.Metrics {
	m := protocol.Metrics{}
	var idle, kernel, user windows.Filetime
	if r, _, _ := procGetSystemTimes.Call(uintptr(unsafe.Pointer(&idle)), uintptr(unsafe.Pointer(&kernel)), uintptr(unsafe.Pointer(&user))); r != 0 {
		total := ft(kernel) + ft(user) // kernel time includes idle
		m.CPUPct = c.cpuPct(total-ft(idle), total)
	}
	if ms, ok := memStatus(); ok && ms.TotalPhys > 0 {
		used := float64(ms.TotalPhys - ms.AvailPhys)
		m.MemUsed = protocol.F(used)
		m.MemUsedPct = protocol.F(used / float64(ms.TotalPhys) * 100)
	}
	buf := make([]uint16, 256)
	if n, err := windows.GetLogicalDriveStrings(uint32(len(buf)), &buf[0]); err == nil {
		for _, d := range strings.Split(windows.UTF16ToString(buf[:n]), "\x00") {
			if d == "" {
				continue
			}
			p, _ := windows.UTF16PtrFromString(d)
			if windows.GetDriveType(p) != windows.DRIVE_FIXED {
				continue
			}
			var free, total, totalFree uint64
			if windows.GetDiskFreeSpaceEx(p, &free, &total, &totalFree) == nil && total > 0 {
				m.Disks = append(m.Disks, protocol.Disk{Mount: strings.TrimRight(d, `\`), Total: float64(total), Used: float64(total - totalFree)})
			}
		}
	}
	m.Nets = c.netRates(now, c.ifCounters())
	return m
}

// ifCounters reads 64-bit octet counters per interface, keyed by the Go interface name.
func (c *Collector) ifCounters() map[string][2]uint64 {
	out := map[string][2]uint64{}
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		if i.Flags&net.FlagLoopback != 0 {
			continue
		}
		row := windows.MibIfRow2{InterfaceIndex: uint32(i.Index)}
		if windows.GetIfEntry2Ex(windows.MibIfEntryNormal, &row) == nil {
			out[i.Name] = [2]uint64{row.InOctets, row.OutOctets}
		}
	}
	return out
}

func (c *Collector) linkSpeed(i net.Interface) int {
	row := windows.MibIfRow2{InterfaceIndex: uint32(i.Index)}
	if windows.GetIfEntry2Ex(windows.MibIfEntryNormalWithoutStatistics, &row) != nil || row.TransmitLinkSpeed == 0 {
		return 0
	}
	mbps := row.TransmitLinkSpeed / 1_000_000
	if mbps > 1_000_000 {
		return 0
	}
	return int(mbps)
}

func (c *Collector) listening() []protocol.Listening {
	out, err := run(15*time.Second, "netstat", "-ano")
	if err != nil {
		return nil
	}
	ls, pids := ParseNetstatWindows(out)
	names := processNames()
	for i := range ls {
		ls[i].Process = names[pids[i]]
	}
	return ls
}

func processNames() map[int]string {
	out := map[int]string{}
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return out
	}
	defer windows.CloseHandle(snap)
	var e windows.ProcessEntry32
	e.Size = uint32(unsafe.Sizeof(e))
	for err = windows.Process32First(snap, &e); err == nil; err = windows.Process32Next(snap, &e) {
		out[int(e.ProcessID)] = strings.TrimSuffix(windows.UTF16ToString(e.ExeFile[:]), ".exe")
	}
	return out
}

func (c *Collector) servicesList() []protocol.ServiceState {
	m, err := mgr.Connect()
	if err != nil {
		return []protocol.ServiceState{}
	}
	defer m.Disconnect()
	names, err := m.ListServices()
	if err != nil {
		return []protocol.ServiceState{}
	}
	var out []protocol.ServiceState
	for _, n := range names {
		s, err := m.OpenService(n)
		if err != nil {
			continue
		}
		st, err := s.Query()
		s.Close()
		if err == nil && st.State == svc.Running {
			out = append(out, protocol.ServiceState{Name: n, State: "running"})
		}
		if len(out) >= 1000 {
			break
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (c *Collector) arp() []protocol.ARPEntry {
	out, err := run(10*time.Second, "arp", "-a")
	if err != nil {
		return nil
	}
	return ParseArpA(out)
}
