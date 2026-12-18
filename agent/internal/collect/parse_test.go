package collect

import (
	"reflect"
	"testing"

	"github.com/homenet/agent/internal/protocol"
)

func TestParseProcNet(t *testing.T) {
	tcp := `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1001 1 0000000000000000 100 0 0 10 0
   1: 0100007F:0CEA 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1002 1 0000000000000000 100 0 0 10 0
   2: 1400000A:0016 0500000A:D431 01 00000000:00000000 02:000A7B7E 00000000     0        0 1003 4 0000000000000000 20 4 30 10 -1`
	l, ino := ParseProcNet(tcp, "tcp")
	want := []protocol.Listening{{Proto: "tcp", Port: 22, Address: "0.0.0.0"}, {Proto: "tcp", Port: 3306, Address: "127.0.0.1"}}
	if !reflect.DeepEqual(l, want) || !reflect.DeepEqual(ino, []string{"1001", "1002"}) {
		t.Fatalf("got %+v %v", l, ino)
	}
	tcp6 := `  sl  local_address                         remote_address                        st
   0: 00000000000000000000000000000000:01BB 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 2001 1`
	l6, _ := ParseProcNet(tcp6, "tcp6")
	if len(l6) != 1 || l6[0].Address != "::" || l6[0].Port != 443 {
		t.Fatalf("v6: %+v", l6)
	}
	udp := `  sl  local_address rem_address   st
  0: 00000000:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 3001 2
  1: 1400000A:A1B2 0101A8C0:0035 01 00000000:00000000 00:00000000 00000000     0        0 3002 2`
	lu, _ := ParseProcNet(udp, "udp")
	if len(lu) != 1 || lu[0].Port != 53 || lu[0].Proto != "udp" {
		t.Fatalf("udp: %+v", lu)
	}
}

func TestDedupeListening(t *testing.T) {
	got := DedupeListening([]protocol.Listening{{Proto: "tcp", Port: 443}, {Proto: "tcp", Port: 22}, {Proto: "tcp", Port: 443}})
	if len(got) != 2 || got[0].Port != 22 {
		t.Fatalf("%+v", got)
	}
}

func TestParseARP(t *testing.T) {
	proc := `IP address       HW type     Flags       HW address            Mask     Device
192.168.1.1      0x1         0x2         AA:BB:CC:DD:EE:01     *        eth0
192.168.1.9      0x1         0x0         00:00:00:00:00:00     *        eth0`
	if got := ParseProcARP(proc); !reflect.DeepEqual(got, []protocol.ARPEntry{{IP: "192.168.1.1", MAC: "aa:bb:cc:dd:ee:01"}}) {
		t.Fatalf("%+v", got)
	}
	win := `
Interface: 192.168.1.50 --- 0xb
  Internet Address      Physical Address      Type
  192.168.1.1           aa-bb-cc-dd-ee-01     dynamic
  192.168.1.255         ff-ff-ff-ff-ff-ff     static
  224.0.0.22            01-00-5e-00-00-16     static`
	if got := ParseArpA(win); !reflect.DeepEqual(got, []protocol.ARPEntry{{IP: "192.168.1.1", MAC: "aa:bb:cc:dd:ee:01"}}) {
		t.Fatalf("%+v", got)
	}
}

func TestParseNetstatWindows(t *testing.T) {
	out := `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1044
  TCP    192.168.1.50:49712     52.1.2.3:443           ESTABLISHED     5120
  TCP    [::]:445               [::]:0                 LISTENING       4
  UDP    0.0.0.0:5353           *:*                                    2210`
	l, pids := ParseNetstatWindows(out)
	if len(l) != 3 || l[1].Address != "::" || l[2].Proto != "udp" || !reflect.DeepEqual(pids, []int{1044, 4, 2210}) {
		t.Fatalf("%+v %v", l, pids)
	}
}

func TestParseSystemFiles(t *testing.T) {
	osr := ParseOSRelease("NAME=\"Debian GNU/Linux\"\nVERSION_ID=\"12\"\n# comment\n")
	if osr["NAME"] != "Debian GNU/Linux" || osr["VERSION_ID"] != "12" {
		t.Fatal(osr)
	}
	total, avail := ParseMeminfo("MemTotal:  1000 kB\nMemFree: 100 kB\nMemAvailable:  400 kB\n")
	if total != 1024000 || avail != 409600 {
		t.Fatal(total, avail)
	}
	busy, all, ok := ParseProcStatCPU("cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2 3 4\n")
	if !ok || busy != 150 || all != 1000 {
		t.Fatal(busy, all)
	}
	dev := ParseProcNetDev("Inter-|   Receive\n face |bytes\n  eth0: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0\n    lo: 5 1 0 0 0 0 0 0 5 1 0 0 0 0 0 0\n")
	if dev["eth0"] != [2]uint64{1000, 2000} {
		t.Fatal(dev)
	}
}

func TestParseTraceroute(t *testing.T) {
	linux := `traceroute to 1.1.1.1 (1.1.1.1), 20 hops max, 60 byte packets
 1  10.0.30.1  0.412 ms
 2  *
 3  1.1.1.1  9.870 ms`
	h := ParseTraceroute(linux)
	if len(h) != 3 || h[0].IP != "10.0.30.1" || *h[0].RttMs != 0.412 || h[1].IP != "" || h[1].RttMs != nil {
		t.Fatalf("%+v", h)
	}
	win := `
Tracing route to 1.1.1.1 over a maximum of 20 hops

  1    <1 ms    <1 ms    <1 ms  192.168.1.1
  2     *        *        *     Request timed out.
  3    12 ms    11 ms    12 ms  1.1.1.1

Trace complete.`
	h = ParseTraceroute(win)
	if len(h) != 3 || h[0].IP != "192.168.1.1" || *h[0].RttMs != 1 || h[2].IP != "1.1.1.1" || *h[2].RttMs != 12 {
		t.Fatalf("%+v", h)
	}
}

func TestParseIperfAndUpsc(t *testing.T) {
	r, err := ParseIperf3([]byte(`{"end":{"sum_sent":{"bits_per_second":945e6,"retransmits":3},"sum_received":{"bits_per_second":940e6}}}`))
	if err != nil || !r.OK || *r.ReceivedBps != 940e6 || *r.Retransmits != 3 {
		t.Fatalf("%+v %v", r, err)
	}
	r, _ = ParseIperf3([]byte(`{"error":"unable to connect to server: Connection refused"}`))
	if r.OK || r.Error == "" {
		t.Fatalf("%+v", r)
	}
	u := ParseUpsc("ups1", "battery.charge: 87\nbattery.runtime: 1520\nups.load: 23\nups.status: OL CHRG\n")
	if u == nil || u.Status != "OL CHRG" || *u.ChargePct != 87 || *u.RuntimeSec != 1520 {
		t.Fatalf("%+v", u)
	}
	if ParseUpsc("x", "Init SSL without certificate database") != nil {
		t.Fatal("expected nil")
	}
}

func TestDelta(t *testing.T) {
	if delta(10, 30) != 20 || delta(0xFFFFFFF0, 0x10) != 0x20 || delta(1<<40, 5) != 0 {
		t.Fatal("delta")
	}
}
