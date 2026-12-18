package probe

import (
	"net"
	"testing"
	"time"

	"github.com/homenet/agent/internal/protocol"
)

func TestTCP(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			c.Close()
		}
	}()
	port := ln.Addr().(*net.TCPAddr).Port
	closed, _ := net.Listen("tcp", "127.0.0.1:0")
	cport := closed.Addr().(*net.TCPAddr).Port
	closed.Close()
	got := TCP([]protocol.HostPort{{Host: "127.0.0.1", Port: port}, {Host: "127.0.0.1", Port: cport}}, time.Second)
	if !got[0].OK || got[0].RttMs == nil || got[1].OK {
		t.Fatalf("%+v", got)
	}
}

func TestParseRtt(t *testing.T) {
	for in, want := range map[string]float64{
		"64 bytes from 10.0.0.1: icmp_seq=1 ttl=64 time=0.512 ms": 0.512,
		"Reply from 10.0.0.1: bytes=32 time<1ms TTL=64":           1,
		"Antwort von 10.0.0.1: Bytes=32 Zeit=3ms TTL=64":          3,
	} {
		if got := ParseRtt(in); got == nil || *got != want {
			t.Fatalf("%q: %v", in, got)
		}
	}
}
