package ops

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/gosnmp/gosnmp"
	"golang.org/x/net/websocket"

	"github.com/homenet/agent/internal/local"
	"github.com/homenet/agent/internal/protocol"
)

func hostPort(t *testing.T, raw string) (string, int) {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	p, _ := strconv.Atoi(u.Port())
	return u.Hostname(), p
}

func credDir(t *testing.T, creds map[string]local.Credential) string {
	t.Helper()
	dir := t.TempDir()
	b, _ := json.Marshal(creds)
	writeFile(t, dir, local.CredentialsFile, string(b), 0o600)
	return dir
}

func TestMaskResponse(t *testing.T) {
	in := `{"name":"sw","password":"hunter22","nested":{"api_key":"abc123","x_csrf_token":"t0k","port":7,` +
		`"url":"https://h/?token=secret123"},"list":[{"psk":12345678,"enabled":true}],"empty_password":""}`
	out := MaskResponse(in)
	var v map[string]any
	if err := json.Unmarshal([]byte(out), &v); err != nil {
		t.Fatalf("not JSON any more: %v\n%s", err, out)
	}
	for _, secret := range []string{"hunter22", "abc123", "t0k", "12345678", "secret123"} {
		if strings.Contains(out, secret) {
			t.Errorf("%q survived: %s", secret, out)
		}
	}
	if v["name"] != "sw" || v["nested"].(map[string]any)["port"].(float64) != 7 || v["empty_password"] != "" {
		t.Errorf("structure lost: %s", out)
	}
	if got := MaskResponse("<opnsense><password>x1y2z3</password></opnsense>"); strings.Contains(got, "x1y2z3") {
		t.Errorf("XML not masked: %s", got)
	}
	if !IsSecretKey("wpa_key") || IsSecretKey("hostname") || IsSecretKey("site_id") {
		t.Error("IsSecretKey disagrees with the server's list")
	}
}

func TestIntegrationRefusals(t *testing.T) {
	dir := credDir(t, map[string]local.Credential{"pve": {Host: "10.0.0.5", Token: "a@pam!x=1"}})
	cases := []struct {
		p    protocol.JobParams
		want string
	}{
		{protocol.JobParams{Integration: "nope", Transport: "https", Host: "10.0.0.5"}, "unknown integration"},
		{protocol.JobParams{Integration: "proxmox", Transport: "http", Host: "10.0.0.5"}, "isn't reached over"},
		{protocol.JobParams{Integration: "proxmox", Transport: "https", Host: "10.0.0.5"}, "needs a credential"},
		{protocol.JobParams{Integration: "proxmox", Transport: "https", Host: "10.0.0.6", CredentialRef: "pve"}, "is for host"},
		{protocol.JobParams{Integration: "adguard", Transport: "http", Host: "8.8.8.8"}, "isn't a LAN address"},
	}
	for _, c := range cases {
		r := Integration(dir, c.p)
		if r.OK || !strings.Contains(r.Error, c.want) {
			t.Errorf("%+v: got %+v, want error containing %q", c.p, r, c.want)
		}
	}
}

func TestPiholeLogsInReadsAndLogsOut(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls = append(calls, r.Method+" "+r.URL.RequestURI())
		mu.Unlock()
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/auth":
			var b map[string]string
			_ = json.NewDecoder(r.Body).Decode(&b)
			if b["password"] != "app-pass" {
				w.WriteHeader(401)
				return
			}
			fmt.Fprint(w, `{"session":{"valid":true,"sid":"S1D"}}`)
		case r.Header.Get("X-FTL-SID") != "S1D":
			w.WriteHeader(401)
		case r.URL.Path == "/api/stats/top_clients":
			fmt.Fprint(w, `{"clients":[{"ip":"10.0.0.9","name":"tv","count":42}]}`)
		case r.URL.Path == "/api/stats/summary":
			fmt.Fprint(w, `{"queries":{"total":100,"blocked":7}}`)
		case r.Method == http.MethodDelete:
			w.WriteHeader(204)
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	host, port := hostPort(t, srv.URL)
	dir := credDir(t, map[string]local.Credential{"ph": {Host: host, Password: "app-pass"}})
	r := Integration(dir, protocol.JobParams{Integration: "pihole", Transport: "http", Host: host, Port: port, CredentialRef: "ph"})
	if !r.OK {
		t.Fatalf("fetch failed: %s", r.Error)
	}
	if !strings.Contains(r.Bundle["clients"], `"tv"`) || r.Bundle["summary"] == "" {
		t.Errorf("bundle: %v", r.Bundle)
	}
	if _, ok := r.Bundle["network"]; ok {
		t.Error("a failed optional request was kept")
	}
	if !strings.Contains(r.Output, "/api/network/devices") {
		t.Errorf("skipped request not noted: %q", r.Output)
	}
	if calls[len(calls)-1] != "DELETE /api/auth" {
		t.Errorf("didn't log out: %v", calls)
	}
}

func TestProxmoxReadsGuestConfigs(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "PVEAPIToken=root@pam!hn=1234-abcd" {
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/api2/json/cluster/resources":
			fmt.Fprint(w, `{"data":[{"type":"qemu","node":"pve","vmid":100,"name":"ha"},{"type":"lxc","node":"pve","vmid":101}]}`)
		case "/api2/json/nodes":
			fmt.Fprint(w, `{"data":[{"node":"pve","status":"online"}]}`)
		case "/api2/json/nodes/pve/qemu/100/config":
			fmt.Fprint(w, `{"data":{"net0":"virtio=AA:BB:CC:00:01:00,bridge=vmbr0,tag=30","cipassword":"pw-in-config"}}`)
		case "/api2/json/nodes/pve/lxc/101/config":
			fmt.Fprint(w, `{"data":{"net0":"name=eth0,hwaddr=AA:BB:CC:00:01:01"}}`)
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	host, port := hostPort(t, srv.URL)
	dir := credDir(t, map[string]local.Credential{"pve": {Host: host, Token: "root@pam!hn=1234-abcd"}})
	p := protocol.JobParams{Integration: "proxmox", Transport: "https", Host: host, Port: port, CredentialRef: "pve"}
	r := Integration(dir, p)
	if !r.OK {
		t.Fatalf("fetch failed: %s", r.Error)
	}
	var cfg map[string]map[string]string
	if err := json.Unmarshal([]byte(r.Bundle["configs"]), &cfg); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(cfg["qemu/100"]["net0"], "tag=30") || cfg["lxc/101"]["net0"] == "" {
		t.Errorf("configs: %v", cfg)
	}
	if strings.Contains(r.Bundle["configs"], "pw-in-config") {
		t.Error("guest password left in")
	}
	if !strings.HasPrefix(r.Fingerprint, "SHA256:") {
		t.Errorf("no certificate fingerprint: %q", r.Fingerprint)
	}
	// A pinned fingerprint that doesn't match refuses to talk.
	p.Fingerprint = "SHA256:other"
	if r := Integration(dir, p); r.OK || !strings.Contains(r.Error, "certificate changed") {
		t.Errorf("pin not enforced: %+v", r)
	}
}

func TestUnifiFallsBackToClassicLogin(t *testing.T) {
	loggedOut := false
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/login":
			http.SetCookie(w, &http.Cookie{Name: "unifises", Value: "c00kie", Path: "/"})
			fmt.Fprint(w, `{"meta":{"rc":"ok"}}`)
		case "/api/logout":
			loggedOut = true
		default:
			if c, err := r.Cookie("unifises"); err != nil || c.Value != "c00kie" {
				w.WriteHeader(401)
				return
			}
			if r.URL.Path == "/api/s/home/stat/device" {
				fmt.Fprint(w, `{"data":[{"mac":"aa:bb:cc:00:00:01","name":"Office AP","type":"uap","x_authkey":"zzz"}]}`)
				return
			}
			fmt.Fprint(w, `{"data":[]}`)
		}
	}))
	defer srv.Close()
	host, port := hostPort(t, srv.URL)
	dir := credDir(t, map[string]local.Credential{"uni": {Host: host, Username: "ro", Password: "pw"}})
	r := Integration(dir, protocol.JobParams{Integration: "unifi", Transport: "https", Host: host, Port: port,
		CredentialRef: "uni", Options: map[string]string{"site": "home"}})
	if !r.OK {
		t.Fatalf("fetch failed: %s", r.Error)
	}
	if !strings.Contains(r.Bundle["devices"], "Office AP") || strings.Contains(r.Bundle["devices"], "zzz") {
		t.Errorf("devices: %s", r.Bundle["devices"])
	}
	if !loggedOut {
		t.Error("didn't log out")
	}
}

func TestHomeAssistantOverWebSocket(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/states", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer llat" {
			w.WriteHeader(401)
			return
		}
		fmt.Fprint(w, `[{"entity_id":"automation.night","state":"on"},{"entity_id":"light.desk","state":"off"}]`)
	})
	mux.Handle("/api/websocket", websocket.Handler(func(ws *websocket.Conn) {
		_ = websocket.JSON.Send(ws, map[string]string{"type": "auth_required"})
		var auth map[string]string
		if websocket.JSON.Receive(ws, &auth) != nil || auth["access_token"] != "llat" {
			_ = websocket.JSON.Send(ws, map[string]string{"type": "auth_invalid"})
			return
		}
		_ = websocket.JSON.Send(ws, map[string]string{"type": "auth_ok"})
		for {
			var m map[string]any
			if websocket.JSON.Receive(ws, &m) != nil {
				return
			}
			id := m["id"]
			reply := map[string]any{"id": id, "type": "result", "success": true}
			switch m["type"] {
			case "config/device_registry/list":
				reply["result"] = []map[string]any{{"id": "d1", "name": "Desk lamp"}}
			case "config/entity_registry/list", "config/area_registry/list":
				reply["result"] = []any{}
			case "automation/config":
				reply["result"] = map[string]any{"config": map[string]any{"alias": "Night", "triggers": []any{}}}
			default:
				reply["success"] = false
				reply["error"] = map[string]string{"code": "unknown_command", "message": "Unknown command."}
			}
			// An event in between is skipped.
			_ = websocket.JSON.Send(ws, map[string]any{"id": 999, "type": "event"})
			_ = websocket.JSON.Send(ws, reply)
		}
	}))
	srv := httptest.NewServer(mux)
	defer srv.Close()
	host, port := hostPort(t, srv.URL)
	dir := credDir(t, map[string]local.Credential{"ha": {Host: host, Token: "llat"}})
	r := Integration(dir, protocol.JobParams{Integration: "home-assistant", Transport: "http", Host: host, Port: port, CredentialRef: "ha"})
	if !r.OK {
		t.Fatalf("fetch failed: %s", r.Error)
	}
	if !strings.Contains(r.Bundle["devices"], "Desk lamp") {
		t.Errorf("devices: %q", r.Bundle["devices"])
	}
	if _, ok := r.Bundle["zha"]; ok {
		t.Error("kept a failed optional command")
	}
	if !strings.Contains(r.Bundle["automations"], `"automation.night"`) || !strings.Contains(r.Bundle["automations"], "Night") {
		t.Errorf("automations: %q", r.Bundle["automations"])
	}
}

func TestNut(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		r := bufio.NewReader(c)
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			switch strings.TrimSpace(line) {
			case `USERNAME "mon"`, `PASSWORD "pw"`:
				fmt.Fprint(c, "OK\n")
			case "LIST UPS":
				fmt.Fprint(c, "BEGIN LIST UPS\nUPS rack \"Rack UPS\"\nEND LIST UPS\n")
			case "LIST VAR rack":
				fmt.Fprint(c, "BEGIN LIST VAR rack\nVAR rack ups.status \"OB DISCHRG\"\nVAR rack battery.charge \"87\"\nVAR rack ups.model \"Back-UPS \\\"Pro\\\"\"\nEND LIST VAR rack\n")
			case "LOGOUT":
				fmt.Fprint(c, "OK Goodbye\n")
				return
			default:
				fmt.Fprint(c, "ERR UNKNOWN-COMMAND\n")
			}
		}
	}()
	_, portS, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portS)
	dir := credDir(t, map[string]local.Credential{"nut": {Host: "127.0.0.1", Username: "mon", Password: "pw"}})
	r := Integration(dir, protocol.JobParams{Integration: "nut", Transport: "nut", Host: "127.0.0.1", Port: port, CredentialRef: "nut"})
	if !r.OK {
		t.Fatalf("fetch failed: %s", r.Error)
	}
	var ups map[string]map[string]string
	if err := json.Unmarshal([]byte(r.Bundle["ups"]), &ups); err != nil {
		t.Fatal(err)
	}
	if ups["rack"]["ups.status"] != "OB DISCHRG" || ups["rack"]["ups.model"] != `Back-UPS "Pro"` {
		t.Errorf("ups: %v", ups)
	}
}

func TestSnmpValues(t *testing.T) {
	cases := []struct {
		pdu  gosnmp.SnmpPDU
		want any
	}{
		{gosnmp.SnmpPDU{Type: gosnmp.OctetString, Value: []byte("core-switch")}, "core-switch"},
		{gosnmp.SnmpPDU{Type: gosnmp.OctetString, Value: []byte{0xaa, 0xbb, 0xcc, 0x00, 0x01, 0x02}}, "hex:aabbcc000102"},
		{gosnmp.SnmpPDU{Type: gosnmp.Counter64, Value: uint64(1) << 40}, json.Number("1099511627776")},
		{gosnmp.SnmpPDU{Type: gosnmp.Integer, Value: 6}, json.Number("6")},
	}
	for _, c := range cases {
		got, ok := snmpValue(c.pdu)
		if !ok || got != c.want {
			t.Errorf("%v: got %v, want %v", c.pdu.Value, got, c.want)
		}
	}
	if _, err := snmpAuth("sha-256"); err != nil {
		t.Error(err)
	}
	if _, err := snmpPriv("rot13"); err == nil {
		t.Error("unknown privacy protocol accepted")
	}
}
