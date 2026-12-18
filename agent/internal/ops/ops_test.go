package ops

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
	"golang.org/x/net/dns/dnsmessage"

	"github.com/homenet/agent/internal/local"
	"github.com/homenet/agent/internal/protocol"
)

func writeFile(t *testing.T, dir, name, body string, mode os.FileMode) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
	_ = os.Chmod(p, mode)
	return p
}

// ------------------------------------------------------------------------------------- actions

func TestCheckAction(t *testing.T) {
	a := &local.Actions{Reboot: true, WOL: true, Services: []string{"nginx"}, Containers: []string{"*"},
		Scripts: map[string]local.Script{"flush-dns": {Path: "/bin/true"}}}
	ok := []protocol.JobParams{
		{Action: "reboot"},
		{Action: "wol", Target: "aa:bb:cc:dd:ee:ff"},
		{Action: "restart-service", Target: "nginx"},
		{Action: "restart-container", Target: "anything"},
		{Action: "script", Target: "flush-dns"},
	}
	for _, p := range ok {
		if err := Check(a, p); err != nil {
			t.Errorf("%+v refused: %v", p, err)
		}
	}
	bad := []protocol.JobParams{
		{Action: "shutdown"},
		{Action: "wol", Target: "nope"},
		{Action: "restart-service", Target: "sshd"},
		{Action: "restart-service", Target: "nginx; rm -rf /"},
		{Action: "restart-container", Target: "a b"},
		{Action: "script", Target: "other"},
		{Action: "exec", Target: "ls"},
	}
	for _, p := range bad {
		if Check(a, p) == nil {
			t.Errorf("%+v allowed", p)
		}
	}
	if Check(nil, protocol.JobParams{Action: "reboot"}) == nil {
		t.Error("allowed without actions.json")
	}
}

func TestActionRunsOnlyAllowedScripts(t *testing.T) {
	dir := t.TempDir()
	script := writeFile(t, dir, "hello.sh", "#!/bin/sh\necho hello from $1\n", 0o755)
	writeFile(t, dir, local.ActionsFile, fmt.Sprintf(`{"scripts": {"hello": {"path": %q, "args": ["homenet"]}}}`, script), 0o644)
	res := Action(dir, protocol.JobParams{Kind: "action", Action: "script", Target: "hello"})
	if !res.OK || res.Output != "hello from homenet" {
		t.Fatalf("script: %+v", res)
	}
	res = Action(dir, protocol.JobParams{Kind: "action", Action: "reboot"})
	if res.OK || !strings.Contains(res.Error, "reboot isn't allowed") {
		t.Fatalf("reboot ran: %+v", res)
	}
}

func TestMagicPacket(t *testing.T) {
	p, err := MagicPacket("01-23-45-67-89-ab")
	if err != nil || len(p) != 102 {
		t.Fatalf("len %d err %v", len(p), err)
	}
	for i := range 6 {
		if p[i] != 0xff {
			t.Fatal("header")
		}
	}
	if p[6] != 0x01 || p[101] != 0xab || p[12] != 0x01 {
		t.Fatal("body")
	}
	if _, err := MagicPacket("zz"); err == nil {
		t.Fatal("bad MAC accepted")
	}
}

// ----------------------------------------------------------------------------------- discovery

func TestSweepAddrs(t *testing.T) {
	addrs, _, err := SweepAddrs([]string{"192.168.1.0/30", "10.0.0.8/31"})
	if err != nil {
		t.Fatal(err)
	}
	want := "192.168.1.1,192.168.1.2,10.0.0.8,10.0.0.9"
	if strings.Join(addrs, ",") != want {
		t.Fatalf("got %v", addrs)
	}
	big, _, _ := SweepAddrs([]string{"10.1.0.0/22"})
	if len(big) != 1022 {
		t.Fatalf("/22 has %d", len(big))
	}
	for _, c := range []string{"10.0.0.0/21", "8.8.8.0/24", "fd00::/64", "nonsense"} {
		if _, _, err := SweepAddrs([]string{c}); err == nil {
			t.Errorf("%s accepted", c)
		}
	}
}

func TestDiscoveryNeedsOptIn(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, local.ActionsFile, `{"reboot": true}`, 0o644)
	res := Discovery(dir, protocol.JobParams{Kind: "discovery", CIDRs: []string{"192.168.1.0/24"}}, nil)
	if res.OK || !strings.Contains(res.Error, "discovery isn't allowed") {
		t.Fatalf("%+v", res)
	}
}

func TestDiscoveryUsesTheARPCache(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, local.ActionsFile, `{"discovery": true}`, 0o644)
	arp := func() []protocol.ARPEntry {
		return []protocol.ARPEntry{
			{IP: "192.168.77.5", MAC: "AA:BB:CC:00:00:05"},
			{IP: "10.9.9.9", MAC: "aa:bb:cc:00:00:99"}, // outside the sweep
		}
	}
	res := Discovery(dir, protocol.JobParams{Kind: "discovery", CIDRs: []string{"192.168.77.0/29"}}, arp)
	if !res.OK || len(res.Hosts) != 1 || res.Hosts[0].MAC != "aa:bb:cc:00:00:05" || res.Hosts[0].Services == nil {
		t.Fatalf("%+v", res)
	}
}

func TestParseMDNS(t *testing.T) {
	q, err := MDNSQuery()
	if err != nil || len(q) < 12 {
		t.Fatal(err)
	}
	b := dnsmessage.NewBuilder(nil, dnsmessage.Header{Response: true, Authoritative: true})
	_ = b.StartAnswers()
	svc := dnsmessage.MustNewName(servicesName)
	for _, s := range []string{"_ipp._tcp.local.", "_http._tcp.local."} {
		_ = b.PTRResource(dnsmessage.ResourceHeader{Name: svc, Class: dnsmessage.ClassINET, TTL: 120},
			dnsmessage.PTRResource{PTR: dnsmessage.MustNewName(s)})
	}
	_ = b.StartAdditionals()
	_ = b.AResource(dnsmessage.ResourceHeader{Name: dnsmessage.MustNewName("brother.local."), Class: dnsmessage.ClassINET, TTL: 120},
		dnsmessage.AResource{A: [4]byte{192, 168, 1, 50}})
	_ = b.AResource(dnsmessage.ResourceHeader{Name: dnsmessage.MustNewName("other.local."), Class: dnsmessage.ClassINET, TTL: 120},
		dnsmessage.AResource{A: [4]byte{192, 168, 1, 51}})
	msg, err := b.Finish()
	if err != nil {
		t.Fatal(err)
	}
	into := map[string]*MDNSHost{}
	ParseMDNS(msg, "192.168.1.50", into)
	h := into["192.168.1.50"]
	if h == nil || h.Hostname != "brother.local" || strings.Join(h.Services, ",") != "_ipp._tcp,_http._tcp" {
		t.Fatalf("%+v", h)
	}
	ParseMDNS([]byte{1, 2, 3}, "192.168.1.9", into)
	if into["192.168.1.9"] != nil {
		t.Fatal("garbage parsed")
	}
}

// ------------------------------------------------------------------------------------- masking

func TestMaskSecretsMatchesTheServer(t *testing.T) {
	cases := map[string]string{
		"enable secret 9 $9$abcdefghijk":                        "enable secret 9 <masked>",
		"snmp-server community s3cr3t RO":                       "snmp-server community <masked> RO",
		"crypto key generate rsa":                               "crypto key generate rsa",
		"set default wpa2-pre-shared-key=hunter22 mode=dynamic": "set default wpa2-pre-shared-key=<masked> mode=dynamic",
		"\toption key 'wifi-pass'":                              "\toption key '<masked>'",
		"\toption ssid 'Home'":                                  "\toption ssid 'Home'",
		"<user><password>$2y$10$abc</password><apikey>K1</apikey></user><prv>LS0t</prv>": "<user><password><masked></password><apikey><masked></apikey></user><prv><masked></prv>",
		"token: abc123\nport: 22": "token: <masked>\nport: 22",
		"a\n-----BEGIN RSA PRIVATE KEY-----\nMIIE\nabc\n-----END RSA PRIVATE KEY-----\nb": "a\n-----BEGIN RSA PRIVATE KEY-----\n<masked>\n-----END RSA PRIVATE KEY-----\nb",
	}
	for in, want := range cases {
		if got := MaskSecrets(in, nil); got != want {
			t.Errorf("\n in: %q\ngot: %q\nwant %q", in, got, want)
		}
		if again := MaskSecrets(want, nil); again != want {
			t.Errorf("not idempotent: %q → %q", want, again)
		}
	}
	if got := MaskSecrets("radius-server host 1 key7 zzz", []string{`key7 (\S+)`, `(?<=x)`}); got != "radius-server host 1 key7 <masked>" {
		t.Errorf("extra: %q", got)
	}
}

// -------------------------------------------------------------------------------- config pulls

func TestFilePullOnlyListedFiles(t *testing.T) {
	dir := t.TempDir()
	cfgDir := t.TempDir()
	conf := writeFile(t, cfgDir, "pihole.toml", "[webserver]\npassword = \"abc\"\n", 0o644)
	writeFile(t, dir, local.ActionsFile, fmt.Sprintf(`{"files": [%q, %q]}`, conf, filepath.Join(dir, local.CredentialsFile)), 0o644)
	writeFile(t, dir, local.CredentialsFile, `{}`, 0o600)
	res := ConfigPull(dir, protocol.JobParams{Kind: "config-pull", Method: "file", Path: conf})
	if !res.OK || *res.Config != "[webserver]\npassword = <masked>\n" {
		t.Fatalf("%+v", res)
	}
	if r := ConfigPull(dir, protocol.JobParams{Method: "file", Path: "/etc/passwd"}); r.OK {
		t.Fatal("unlisted file pulled")
	}
	if r := ConfigPull(dir, protocol.JobParams{Method: "file", Path: filepath.Join(dir, local.CredentialsFile)}); r.OK ||
		!strings.Contains(r.Error, "own folder") {
		t.Fatalf("credentials pulled: %+v", r)
	}
}

func TestCredentialsAreBoundToTheirHost(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, local.CredentialsFile, `{"sw": {"host": "10.0.10.2", "username": "u", "password": "p", "commands": ["show run"]}}`, 0o600)
	for _, p := range []protocol.JobParams{
		{Method: "ssh", Host: "10.0.10.9", CredentialRef: "sw", Command: "show run"},
		{Method: "ssh", Host: "10.0.10.2", CredentialRef: "sw", Command: "reload"},
		{Method: "ssh", Host: "10.0.10.2", CredentialRef: "missing", Command: "show run"},
		{Method: "ssh", Host: "10.0.10.2", Command: "show run"},
	} {
		if r := ConfigPull(dir, p); r.OK || strings.Contains(r.Error, "p\"") {
			t.Errorf("%+v: %+v", p, r)
		}
	}
	if _, err := lanAddr("8.8.8.8"); err == nil {
		t.Error("public address allowed")
	}
}

// sshServer answers one exec request with the given output, after password auth.
func sshServer(t *testing.T, password, output string) (addr string, fp string) {
	t.Helper()
	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	signer, _ := ssh.NewSignerFromKey(priv)
	cfg := &ssh.ServerConfig{PasswordCallback: func(_ ssh.ConnMetadata, p []byte) (*ssh.Permissions, error) {
		if string(p) == password {
			return nil, nil
		}
		return nil, fmt.Errorf("denied")
	}}
	cfg.AddHostKey(signer)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				_, chans, reqs, err := ssh.NewServerConn(c, cfg)
				if err != nil {
					return
				}
				go ssh.DiscardRequests(reqs)
				for nc := range chans {
					ch, creqs, _ := nc.Accept()
					go func() {
						for r := range creqs {
							if r.Type == "exec" {
								_ = r.Reply(true, nil)
								_, _ = ch.Write([]byte(output))
								status := make([]byte, 4)
								binary.BigEndian.PutUint32(status, 0)
								_, _ = ch.SendRequest("exit-status", false, status)
								ch.Close()
							}
						}
					}()
				}
			}(c)
		}
	}()
	return ln.Addr().String(), ssh.FingerprintSHA256(signer.PublicKey())
}

func TestSSHPullPinsTheHostKey(t *testing.T) {
	addr, fp := sshServer(t, "pw1", "/system identity set name=sw\n/user add name=b password=topsecret\n")
	host, port, _ := net.SplitHostPort(addr)
	dir := t.TempDir()
	writeFile(t, dir, local.CredentialsFile, fmt.Sprintf(`{"sw": {"host": %q, "username": "backup", "password": "pw1"}}`, host), 0o600)
	p := protocol.JobParams{Kind: "config-pull", Method: "ssh", Host: host, CredentialRef: "sw", Command: "/export"}
	fmt.Sscan(port, &p.Port)
	res := ConfigPull(dir, p)
	if !res.OK || res.Fingerprint != fp || !strings.Contains(*res.Config, "password=<masked>") || strings.Contains(*res.Config, "topsecret") {
		t.Fatalf("%+v", res)
	}
	p.Fingerprint = fp
	if r := ConfigPull(dir, p); !r.OK {
		t.Fatalf("pinned pull failed: %+v", r)
	}
	p.Fingerprint = "SHA256:somethingelse"
	if r := ConfigPull(dir, p); r.OK || !strings.Contains(r.Error, "host key changed") {
		t.Fatalf("changed key accepted: %+v", r)
	}
}

func TestHTTPSPullPinsTheCertificate(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok123" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte("<opnsense><system><password>x</password></system></opnsense>"))
	}))
	defer srv.Close()
	host, port, _ := net.SplitHostPort(strings.TrimPrefix(srv.URL, "https://"))
	dir := t.TempDir()
	writeFile(t, dir, local.CredentialsFile, fmt.Sprintf(`{"fw": {"host": %q, "token": "tok123"}}`, host), 0o600)
	p := protocol.JobParams{Kind: "config-pull", Method: "https", Host: host, Path: "/api/backup", CredentialRef: "fw"}
	fmt.Sscan(port, &p.Port)
	res := ConfigPull(dir, p)
	want := CertFingerprint(srv.Certificate().Raw)
	if !res.OK || res.Fingerprint != want || *res.Config != "<opnsense><system><password><masked></password></system></opnsense>" {
		t.Fatalf("%+v", res)
	}
	p.Fingerprint = "SHA256:other"
	if r := ConfigPull(dir, p); r.OK || !strings.Contains(r.Error, "certificate changed") {
		t.Fatalf("%+v", r)
	}
	p.Fingerprint = ""
	p.CredentialRef = ""
	if r := ConfigPull(dir, p); r.OK || !strings.Contains(r.Error, "401") {
		t.Fatalf("unauthenticated pull: %+v", r)
	}
}
