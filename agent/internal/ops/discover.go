package ops

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/dns/dnsmessage"

	"github.com/homenet/agent/internal/local"
	"github.com/homenet/agent/internal/probe"
	"github.com/homenet/agent/internal/protocol"
)

// MinPrefix: the largest subnet a sweep covers is a /22 (1022 hosts).
const MinPrefix = 22

// SweepAddrs lists the host addresses to sweep, refusing anything but private IPv4 subnets up to
// a /22 (the same rule as the server's discoveryCidrErrors).
func SweepAddrs(cidrs []string) ([]string, []*net.IPNet, error) {
	var out []string
	var nets []*net.IPNet
	for _, c := range cidrs {
		_, n, err := net.ParseCIDR(strings.TrimSpace(c))
		if err != nil {
			return nil, nil, fmt.Errorf("%s: not a subnet", c)
		}
		ones, bits := n.Mask.Size()
		if bits != 32 {
			return nil, nil, fmt.Errorf("%s: only IPv4 subnets can be swept", c)
		}
		if ones < MinPrefix {
			return nil, nil, fmt.Errorf("%s: bigger than a /%d", c, MinPrefix)
		}
		if !n.IP.IsPrivate() {
			return nil, nil, fmt.Errorf("%s: not a private subnet", c)
		}
		nets = append(nets, n)
		base := binary.BigEndian.Uint32(n.IP.To4())
		size := uint32(1) << (32 - ones)
		first, last := base, base+size-1
		if size > 2 {
			first, last = base+1, base+size-2 // skip network and broadcast
		}
		for a := first; a <= last; a++ {
			ip := make(net.IP, 4)
			binary.BigEndian.PutUint32(ip, a)
			out = append(out, ip.String())
		}
	}
	return out, nets, nil
}

// Discovery sweeps the subnets: ping, then the ARP cache for MACs, mDNS for names and service
// types, and reverse DNS for the rest. Opt-in: actions.json must say "discovery": true.
func Discovery(dir string, p protocol.JobParams, arp func() []protocol.ARPEntry) protocol.JobResult {
	a, err := local.LoadActions(dir)
	if err != nil {
		return fail(err)
	}
	if !a.Discovery {
		return fail(errors.New("discovery isn't allowed in actions.json"))
	}
	addrs, nets, err := SweepAddrs(p.CIDRs)
	if err != nil {
		return fail(err)
	}
	inSweep := func(ip string) bool {
		x := net.ParseIP(ip)
		for _, n := range nets {
			if x != nil && n.Contains(x) {
				return true
			}
		}
		return false
	}
	hosts := map[string]*protocol.SweepHost{}
	get := func(ip string) *protocol.SweepHost {
		h := hosts[ip]
		if h == nil {
			h = &protocol.SweepHost{IP: ip, Services: []string{}}
			hosts[ip] = h
		}
		return h
	}
	if p.Ping {
		for _, r := range probe.Ping(addrs, 64) {
			if r.OK {
				get(r.Target).RttMs = r.RttMs
			}
		}
	}
	if p.MDNS {
		found, err := MDNSBrowse(3 * time.Second)
		if err == nil {
			for ip, m := range found {
				if !inSweep(ip) {
					continue
				}
				h := get(ip)
				h.Hostname = m.Hostname
				h.Services = m.Services
			}
		}
	}
	// The ARP cache now holds whoever answered (and whoever talked to this host lately).
	if arp != nil {
		for _, e := range arp() {
			if inSweep(e.IP) && e.MAC != "" && e.MAC != "00:00:00:00:00:00" {
				get(e.IP).MAC = strings.ToLower(e.MAC)
			}
		}
	}
	reverseNames(hosts)
	out := make([]protocol.SweepHost, 0, len(hosts))
	for _, h := range hosts {
		out = append(out, *h)
	}
	sort.Slice(out, func(i, j int) bool {
		return binary.BigEndian.Uint32(net.ParseIP(out[i].IP).To4()) < binary.BigEndian.Uint32(net.ParseIP(out[j].IP).To4())
	})
	return protocol.JobResult{OK: true, Hosts: out}
}

// reverseNames asks the LAN's resolver for PTR names of hosts that have none yet.
func reverseNames(hosts map[string]*protocol.SweepHost) {
	var wg sync.WaitGroup
	sem := make(chan struct{}, 16)
	var mu sync.Mutex
	for ip, h := range hosts {
		if h.Hostname != "" {
			continue
		}
		wg.Add(1)
		go func(ip string, h *protocol.SweepHost) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
			defer cancel()
			names, err := net.DefaultResolver.LookupAddr(ctx, ip)
			if err == nil && len(names) > 0 {
				mu.Lock()
				h.Hostname = strings.TrimSuffix(names[0], ".")
				mu.Unlock()
			}
		}(ip, h)
	}
	wg.Wait()
}

// ---------------------------------------------------------------------------------------- mDNS

type MDNSHost struct {
	Hostname string
	Services []string
}

const servicesName = "_services._dns-sd._udp.local."

var mdnsGroup = &net.UDPAddr{IP: net.IPv4(224, 0, 0, 251), Port: 5353}

// MDNSQuery is a one-shot "which services are here?" question (DNS-SD service enumeration).
func MDNSQuery() ([]byte, error) {
	name, err := dnsmessage.NewName(servicesName)
	if err != nil {
		return nil, err
	}
	b := dnsmessage.NewBuilder(nil, dnsmessage.Header{})
	b.EnableCompression()
	if err := b.StartQuestions(); err != nil {
		return nil, err
	}
	if err := b.Question(dnsmessage.Question{Name: name, Type: dnsmessage.TypePTR, Class: dnsmessage.ClassINET}); err != nil {
		return nil, err
	}
	return b.Finish()
}

// MDNSBrowse sends the query from an ephemeral port (so responders answer by unicast, RFC 6762
// §6.7) and collects answers for the given time.
func MDNSBrowse(wait time.Duration) (map[string]*MDNSHost, error) {
	q, err := MDNSQuery()
	if err != nil {
		return nil, err
	}
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{})
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	if _, err := conn.WriteToUDP(q, mdnsGroup); err != nil {
		return nil, err
	}
	out := map[string]*MDNSHost{}
	_ = conn.SetReadDeadline(time.Now().Add(wait))
	buf := make([]byte, 9000)
	for {
		n, src, err := conn.ReadFromUDP(buf)
		if err != nil {
			break
		}
		ParseMDNS(buf[:n], src.IP.String(), out)
	}
	return out, nil
}

// ParseMDNS adds what one response says about its sender: the service types it offers and the
// host name its A record gives for the sender's address.
func ParseMDNS(msg []byte, src string, into map[string]*MDNSHost) {
	var p dnsmessage.Parser
	if _, err := p.Start(msg); err != nil {
		return
	}
	if err := p.SkipAllQuestions(); err != nil {
		return
	}
	h := into[src]
	if h == nil {
		h = &MDNSHost{Services: []string{}}
	}
	seen := map[string]bool{}
	for _, s := range h.Services {
		seen[s] = true
	}
	read := func(next func() (dnsmessage.ResourceHeader, error), body func(dnsmessage.ResourceHeader) error) {
		for {
			hdr, err := next()
			if err != nil {
				return
			}
			if err := body(hdr); err != nil {
				return
			}
		}
	}
	handle := func(sk func() error, ptr func() (dnsmessage.PTRResource, error), a func() (dnsmessage.AResource, error)) func(dnsmessage.ResourceHeader) error {
		return func(hdr dnsmessage.ResourceHeader) error {
			switch hdr.Type {
			case dnsmessage.TypePTR:
				r, err := ptr()
				if err != nil {
					return err
				}
				if strings.EqualFold(hdr.Name.String(), servicesName) {
					svc := strings.TrimSuffix(strings.TrimSuffix(r.PTR.String(), "."), ".local")
					if svc != "" && !seen[svc] && len(h.Services) < 32 {
						seen[svc] = true
						h.Services = append(h.Services, svc)
					}
				}
			case dnsmessage.TypeA:
				r, err := a()
				if err != nil {
					return err
				}
				if net.IP(r.A[:]).String() == src && h.Hostname == "" {
					h.Hostname = strings.TrimSuffix(hdr.Name.String(), ".")
				}
			default:
				return sk()
			}
			return nil
		}
	}
	read(p.AnswerHeader, handle(p.SkipAnswer, p.PTRResource, p.AResource))
	if err := p.SkipAllAuthorities(); err == nil {
		read(p.AdditionalHeader, handle(p.SkipAdditional, p.PTRResource, p.AResource))
	}
	if h.Hostname != "" || len(h.Services) > 0 {
		into[src] = h
	}
}
