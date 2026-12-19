package ops

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/homenet/agent/internal/local"
	"github.com/homenet/agent/internal/protocol"
)

// Integration fetches run each kind's fixed, read-only requests (the same list the server's
// shared/src/integrations.ts shows for pasting) and return the responses, masked here before they
// leave the host. The server masks again, parses them and keeps only the normalized result.
//
// Nothing here writes to the systems it reads: logins are only to get a session for GETs, and
// sessions are logged out afterwards where the API has a logout.

const (
	// MaxResponseBytes caps one response, MaxBundleBytes all of them (the server's limits).
	MaxResponseBytes = 8_000_000
	MaxBundleBytes   = 16_000_000
	integTimeout     = 90 * time.Second
	// Per-guest and per-automation requests stop here.
	maxSubRequests = 300
)

type integKind struct {
	transports []string
	port       int
	credential string // required | optional | none
}

var integKinds = map[string]integKind{
	"home-assistant": {[]string{"http", "https"}, 8123, "required"},
	"opnsense":       {[]string{"https"}, 443, "required"},
	"pfsense":        {[]string{"ssh"}, 22, "required"},
	"unifi":          {[]string{"https"}, 443, "required"},
	"omada":          {[]string{"https"}, 443, "required"},
	"proxmox":        {[]string{"https"}, 8006, "required"},
	"docker":         {[]string{"socket"}, 0, "none"},
	"snmp":           {[]string{"snmp"}, 161, "required"},
	"pihole":         {[]string{"http", "https"}, 80, "optional"},
	"adguard":        {[]string{"http", "https"}, 80, "optional"},
	"nut":            {[]string{"nut"}, 3493, "optional"},
	"uptime-kuma":    {[]string{"http", "https"}, 3001, "optional"},
}

type fetcher struct {
	dir    string
	p      protocol.JobParams
	kind   integKind
	cred   *local.Credential
	addr   net.IP
	port   int
	seen   string // TLS certificate / SSH host key fingerprint
	client *http.Client
	base   string
	hdr    http.Header
	basic  bool
	bundle map[string]string
	size   int
	notes  []string
	ctx    context.Context
}

// Integration runs an integration-fetch job.
func Integration(dir string, p protocol.JobParams) protocol.JobResult {
	ctx, cancel := context.WithTimeout(context.Background(), integTimeout)
	defer cancel()
	f, err := newFetcher(ctx, dir, p)
	if err != nil {
		return fail(err)
	}
	if err := f.run(); err != nil {
		return protocol.JobResult{OK: false, Error: MaskSecrets(err.Error(), nil), Fingerprint: f.seen}
	}
	out := make(map[string]string, len(f.bundle))
	for k, v := range f.bundle {
		out[k] = MaskResponse(v)
	}
	return protocol.JobResult{OK: true, Bundle: out, Fingerprint: f.seen, Output: MaskSecrets(strings.Join(f.notes, "\n"), nil)}
}

func newFetcher(ctx context.Context, dir string, p protocol.JobParams) (*fetcher, error) {
	k, ok := integKinds[p.Integration]
	if !ok {
		return nil, fmt.Errorf("unknown integration %q", p.Integration)
	}
	if !contains(k.transports, p.Transport) {
		return nil, fmt.Errorf("%s isn't reached over %q", p.Integration, p.Transport)
	}
	f := &fetcher{dir: dir, p: p, kind: k, bundle: map[string]string{}, hdr: http.Header{}, ctx: ctx}
	f.port = p.Port
	if f.port <= 0 {
		f.port = k.port
	}
	if k.credential != "none" && p.CredentialRef != "" {
		c, err := integCredential(dir, p)
		if err != nil {
			return nil, err
		}
		f.cred = c
	}
	if k.credential == "required" && f.cred == nil {
		return nil, fmt.Errorf("%s needs a credential reference (a name in %s on this host)", p.Integration, local.CredentialsFile)
	}
	if p.Transport != "socket" {
		addr, err := lanAddr(p.Host)
		if err != nil {
			return nil, err
		}
		f.addr = addr
	}
	if p.Transport == "http" || p.Transport == "https" {
		f.client = f.httpClient()
		f.base = p.Transport + "://" + net.JoinHostPort(p.Host, strconv.Itoa(f.port))
	}
	return f, nil
}

// integCredential finds the named credential and checks it's for this host.
func integCredential(dir string, p protocol.JobParams) (*local.Credential, error) {
	creds, err := local.LoadCredentials(dir)
	if err != nil {
		return nil, err
	}
	c, ok := creds[p.CredentialRef]
	if !ok {
		return nil, fmt.Errorf("no credential %q in %s on this host", p.CredentialRef, local.CredentialsFile)
	}
	if !strings.EqualFold(strings.TrimSpace(c.Host), strings.TrimSpace(p.Host)) {
		return nil, fmt.Errorf("credential %q is for host %s, not %s", p.CredentialRef, c.Host, p.Host)
	}
	return &c, nil
}

func (f *fetcher) option(key, def string) string {
	if v := strings.TrimSpace(f.p.Options[key]); v != "" {
		return v
	}
	return def
}

func (f *fetcher) run() error {
	switch f.p.Integration {
	case "home-assistant":
		return f.homeAssistant()
	case "opnsense":
		f.basic = true
		if err := f.get("config", "/api/core/backup/download/this", true); err != nil {
			return err
		}
		return f.get("leases", "/api/dhcpv4/leases/searchLease", false)
	case "pfsense":
		return f.pfsense()
	case "unifi":
		return f.unifi()
	case "omada":
		return f.omada()
	case "proxmox":
		return f.proxmox()
	case "docker":
		return f.docker()
	case "snmp":
		return f.snmp()
	case "pihole":
		return f.pihole()
	case "adguard":
		f.basic = f.cred != nil
		if err := f.get("stats", "/control/stats", true); err != nil {
			return err
		}
		return f.get("clients", "/control/clients", false)
	case "nut":
		return f.nut()
	case "uptime-kuma":
		// Kuma takes an API key as the basic-auth password; the username is ignored.
		f.basic = f.cred != nil
		return f.get("metrics", "/metrics", true)
	}
	return fmt.Errorf("unknown integration %q", f.p.Integration)
}

// keep stores one response, enforcing the size caps.
func (f *fetcher) keep(id, body string) error {
	if len(body) > MaxResponseBytes {
		return fmt.Errorf("%q is bigger than %d MB", id, MaxResponseBytes/1_000_000)
	}
	if f.size+len(body) > MaxBundleBytes {
		return fmt.Errorf("the responses are bigger than %d MB together", MaxBundleBytes/1_000_000)
	}
	f.size += len(body)
	f.bundle[id] = body
	return nil
}

// ------------------------------------------------------------------------------------- HTTP(S)

// tlsConfig pins the leaf certificate (trust on first use), as config pulls do: home devices
// use self-signed certificates.
func (f *fetcher) tlsConfig() *tls.Config {
	return &tls.Config{
		ServerName:         f.p.Host,
		InsecureSkipVerify: true, //nolint:gosec // checked in VerifyConnection
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errors.New("no certificate")
			}
			f.seen = CertFingerprint(cs.PeerCertificates[0].Raw)
			if f.p.Fingerprint != "" && f.seen != f.p.Fingerprint {
				return fmt.Errorf("certificate changed: expected %s, got %s (if that's expected, unpin it in the app)", f.p.Fingerprint, f.seen)
			}
			return nil
		},
	}
}

// dial connects to the address resolved once in newFetcher (no second lookup to rebind).
func (f *fetcher) dial(ctx context.Context) (net.Conn, error) {
	d := &net.Dialer{Timeout: 15 * time.Second}
	return d.DialContext(ctx, "tcp", net.JoinHostPort(f.addr.String(), strconv.Itoa(f.port)))
}

func (f *fetcher) httpClient() *http.Client {
	jar, _ := cookiejar.New(nil)
	tr := &http.Transport{
		Proxy:                 nil,
		DialContext:           func(ctx context.Context, _, _ string) (net.Conn, error) { return f.dial(ctx) },
		ResponseHeaderTimeout: 30 * time.Second,
	}
	if f.p.Transport == "https" {
		tr.TLSClientConfig = f.tlsConfig()
	}
	return &http.Client{
		Transport:     tr,
		Jar:           jar,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// do sends one request with the session's headers and returns the status, headers and body.
func (f *fetcher) do(method, path string, body any) (int, http.Header, []byte, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, nil, nil, err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(f.ctx, method, f.base+path, rd)
	if err != nil {
		return 0, nil, nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "homenet-agent/"+protocol.Version)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range f.hdr {
		req.Header[k] = v
	}
	if f.basic && f.cred != nil {
		req.SetBasicAuth(f.cred.Username, f.cred.Password)
	}
	res, err := f.client.Do(req)
	if err != nil {
		return 0, nil, nil, fmt.Errorf("%s %s: %v", method, path, err)
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, MaxResponseBytes+1))
	if err != nil {
		return res.StatusCode, res.Header, nil, err
	}
	if len(b) > MaxResponseBytes {
		return res.StatusCode, res.Header, nil, fmt.Errorf("%s is bigger than %d MB", path, MaxResponseBytes/1_000_000)
	}
	return res.StatusCode, res.Header, b, nil
}

// get fetches one request into the bundle. An optional one that fails is left out (the parser
// notes what's missing); a required one fails the fetch.
func (f *fetcher) get(id, path string, required bool) error {
	_, err := f.getBody(id, path, required)
	return err
}

func (f *fetcher) getBody(id, path string, required bool) ([]byte, error) {
	status, _, b, err := f.do(http.MethodGet, path, nil)
	if err == nil && (status < 200 || status > 299) {
		err = fmt.Errorf("GET %s: %d %s", path, status, http.StatusText(status))
	}
	if err != nil {
		if required {
			return nil, err
		}
		f.notes = append(f.notes, err.Error())
		return nil, nil
	}
	return b, f.keep(id, string(b))
}

// ------------------------------------------------------------------------------------ the kinds

func (f *fetcher) pfsense() error {
	q := f.p
	q.Method = "ssh"
	q.Command = "cat /conf/config.xml"
	q.Port = f.port
	cred, err := credentialFor(f.dir, q)
	if err != nil {
		return err
	}
	text, fp, err := pullSSH(f.addr, q, cred)
	f.seen = fp
	if err != nil {
		return err
	}
	return f.keep("config", text)
}

// unifi logs in to a UniFi OS console (/api/auth/login, Network under /proxy/network) or a
// self-hosted controller (/api/login), reads, and logs out.
func (f *fetcher) unifi() error {
	login := map[string]any{"username": f.cred.Username, "password": f.cred.Password, "remember": false}
	prefix, logout := "/proxy/network", "/api/auth/logout"
	status, h, _, err := f.do(http.MethodPost, "/api/auth/login", login)
	if err != nil {
		return err
	}
	if status == http.StatusOK {
		if t := h.Get("X-Csrf-Token"); t != "" {
			f.hdr.Set("X-Csrf-Token", t)
		}
	} else {
		prefix, logout = "", "/api/logout"
		status, _, _, err = f.do(http.MethodPost, "/api/login", login)
		if err != nil {
			return err
		}
		if status != http.StatusOK {
			return fmt.Errorf("UniFi login refused (%d)", status)
		}
	}
	defer func() { _, _, _, _ = f.do(http.MethodPost, logout, map[string]any{}) }()
	site := "/api/s/" + url.PathEscape(f.option("site", "default"))
	if err := f.get("devices", prefix+site+"/stat/device", true); err != nil {
		return err
	}
	for _, r := range [][2]string{{"networks", "/rest/networkconf"}, {"wlans", "/rest/wlanconf"}, {"clients", "/stat/sta"}} {
		if err := f.get(r[0], prefix+site+r[1], false); err != nil {
			return err
		}
	}
	return nil
}

type omadaReply struct {
	ErrorCode int             `json:"errorCode"`
	Msg       string          `json:"msg"`
	Result    json.RawMessage `json:"result"`
}

func (f *fetcher) omadaCall(method, path string, body any) (json.RawMessage, error) {
	status, _, b, err := f.do(method, path, body)
	if err != nil {
		return nil, err
	}
	var r omadaReply
	if status != http.StatusOK || json.Unmarshal(b, &r) != nil {
		return nil, fmt.Errorf("Omada %s: %d", path, status)
	}
	if r.ErrorCode != 0 {
		return nil, fmt.Errorf("Omada %s: %s", path, r.Msg)
	}
	return r.Result, nil
}

// omada reads the controller id, logs in (the token goes in Csrf-Token), finds the site by name,
// reads, and logs out.
func (f *fetcher) omada() error {
	info, err := f.omadaCall(http.MethodGet, "/api/info", nil)
	if err != nil {
		return err
	}
	var i struct {
		OmadacID string `json:"omadacId"`
	}
	if json.Unmarshal(info, &i) != nil || !regexp.MustCompile(`^[A-Za-z0-9_-]{1,80}$`).MatchString(i.OmadacID) {
		return errors.New("Omada: no controller id in /api/info")
	}
	cid := "/" + i.OmadacID
	res, err := f.omadaCall(http.MethodPost, cid+"/api/v2/login",
		map[string]string{"username": f.cred.Username, "password": f.cred.Password})
	if err != nil {
		return err
	}
	var tok struct {
		Token string `json:"token"`
	}
	if json.Unmarshal(res, &tok) != nil || tok.Token == "" {
		return errors.New("Omada login refused")
	}
	f.hdr.Set("Csrf-Token", tok.Token)
	defer func() { _, _ = f.omadaCall(http.MethodPost, cid+"/api/v2/logout", map[string]any{}) }()
	sites, err := f.omadaCall(http.MethodGet, cid+"/api/v2/sites?currentPage=1&currentPageSize=1000", nil)
	if err != nil {
		return err
	}
	var sl struct {
		Data []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"data"`
	}
	_ = json.Unmarshal(sites, &sl)
	want := f.option("site", "Default")
	sid := ""
	for _, s := range sl.Data {
		if strings.EqualFold(s.Name, want) {
			sid = s.ID
		}
	}
	if sid == "" && len(sl.Data) == 1 {
		sid = sl.Data[0].ID
	}
	if sid == "" {
		return fmt.Errorf("Omada: no site called %q", want)
	}
	base := cid + "/api/v2/sites/" + url.PathEscape(sid)
	if err := f.get("devices", base+"/devices", true); err != nil {
		return err
	}
	if err := f.get("networks", base+"/setting/lan/networks?currentPage=1&currentPageSize=1000", false); err != nil {
		return err
	}
	return f.get("clients", base+"/clients?currentPage=1&currentPageSize=1000", false)
}

var pveTokenRe = regexp.MustCompile(`^[^\s!=]+![^\s!=]+=[A-Za-z0-9-]+$`)

// proxmox reads guests, nodes and each guest's config with an API token.
func (f *fetcher) proxmox() error {
	if !pveTokenRe.MatchString(f.cred.Token) {
		return errors.New(`Proxmox needs "token": "user@realm!tokenid=secret"`)
	}
	f.hdr.Set("Authorization", "PVEAPIToken="+f.cred.Token)
	b, err := f.getBody("resources", "/api2/json/cluster/resources?type=vm", true)
	if err != nil {
		return err
	}
	if err := f.get("nodes", "/api2/json/nodes", false); err != nil {
		return err
	}
	var res struct {
		Data []struct {
			Type string `json:"type"`
			Node string `json:"node"`
			VMID int    `json:"vmid"`
		} `json:"data"`
	}
	_ = json.Unmarshal(b, &res)
	configs := map[string]json.RawMessage{}
	for _, g := range res.Data {
		if len(configs) >= maxSubRequests {
			break
		}
		if (g.Type != "qemu" && g.Type != "lxc") || g.Node == "" || g.VMID <= 0 {
			continue
		}
		path := fmt.Sprintf("/api2/json/nodes/%s/%s/%d/config", url.PathEscape(g.Node), g.Type, g.VMID)
		status, _, cb, err := f.do(http.MethodGet, path, nil)
		if err != nil || status != http.StatusOK {
			continue
		}
		var wrap struct {
			Data json.RawMessage `json:"data"`
		}
		if json.Unmarshal(cb, &wrap) == nil && len(wrap.Data) > 0 {
			configs[fmt.Sprintf("%s/%d", g.Type, g.VMID)] = wrap.Data
		}
	}
	if len(configs) == 0 {
		return nil
	}
	out, err := json.Marshal(configs)
	if err != nil {
		return err
	}
	return f.keep("configs", string(out))
}

// docker reads this host's Docker socket.
func (f *fetcher) docker() error {
	sock := os.Getenv("HOMENET_DOCKER_SOCK")
	if sock == "" {
		sock = "/var/run/docker.sock"
	}
	if _, err := os.Stat(sock); err != nil {
		return fmt.Errorf("no Docker socket at %s", sock)
	}
	f.client = &http.Client{
		Transport: &http.Transport{
			Proxy: nil,
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", sock)
			},
		},
	}
	f.base = "http://docker"
	if err := f.get("containers", "/containers/json?all=1", true); err != nil {
		return err
	}
	return f.get("info", "/info", false)
}

// pihole signs in to the v6 API with the app/web password when there is one, and signs out.
func (f *fetcher) pihole() error {
	if f.cred != nil && f.cred.Password != "" {
		status, _, b, err := f.do(http.MethodPost, "/api/auth", map[string]string{"password": f.cred.Password})
		if err != nil {
			return err
		}
		var r struct {
			Session struct {
				Valid bool   `json:"valid"`
				SID   string `json:"sid"`
			} `json:"session"`
		}
		if status != http.StatusOK || json.Unmarshal(b, &r) != nil || !r.Session.Valid || r.Session.SID == "" {
			return fmt.Errorf("Pi-hole login refused (%d)", status)
		}
		f.hdr.Set("X-FTL-SID", r.Session.SID)
		defer func() { _, _, _, _ = f.do(http.MethodDelete, "/api/auth", nil) }()
	}
	if err := f.get("clients", "/api/stats/top_clients?count=500", true); err != nil {
		return err
	}
	for _, r := range [][2]string{
		{"blocked", "/api/stats/top_clients?blocked=true&count=500"},
		{"summary", "/api/stats/summary"},
		{"network", "/api/network/devices"},
	} {
		if err := f.get(r[0], r[1], false); err != nil {
			return err
		}
	}
	return nil
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// ------------------------------------------------------------------------------------- masking

// The same keys as isSecretKey in shared/src/integrations.ts.
var (
	secretKeyRe    = regexp.MustCompile(`(?i)^(?:.*[_-])?(?:pass(?:word|wd|phrase)?|secret|token|psk|api[_-]?key|apikey|private[_-]?key|privkey|key|community|cookie|session|sid|csrf(?:[_-]?token)?|auth(?:[_-]?key|[_-]?pass)?|security[_-]?key|wpa[_-]?key|credentials?|x[_-]iapp[_-]key|radius[_-]?secret|psk[_-]?setting)$`)
	secretSubstrRe = regexp.MustCompile(`(?i)pass(?:word|phrase)|secret|token|psk|private[_-]?key`)
)

// IsSecretKey reports whether a JSON key's value is always a secret.
func IsSecretKey(k string) bool { return secretKeyRe.MatchString(k) || secretSubstrRe.MatchString(k) }

// MaskJSON masks values under secret keys (objects and arrays whole) and runs the config rules on
// strings, keeping the structure, as maskJson does on the server.
func MaskJSON(v any, depth int) any {
	if depth > 64 {
		return Masked
	}
	switch x := v.(type) {
	case string:
		if len(x) > 3 {
			return MaskSecrets(x, nil)
		}
		return x
	case []any:
		for i := range x {
			x[i] = MaskJSON(x[i], depth+1)
		}
		return x
	case map[string]any:
		for k, val := range x {
			secret := IsSecretKey(k)
			switch tv := val.(type) {
			case nil, bool:
				// kept
			case string:
				if secret && tv != "" {
					x[k] = Masked
					continue
				}
			default:
				if secret {
					x[k] = Masked
					continue
				}
			}
			x[k] = MaskJSON(val, depth+1)
		}
		return x
	}
	return v
}

// MaskResponse masks one response: JSON structurally, anything else (config.xml, NUT text,
// Prometheus metrics) with the config rules.
func MaskResponse(text string) string {
	t := strings.TrimSpace(text)
	if strings.HasPrefix(t, "{") || strings.HasPrefix(t, "[") {
		dec := json.NewDecoder(strings.NewReader(t))
		dec.UseNumber()
		var v any
		if err := dec.Decode(&v); err == nil && !dec.More() {
			var buf bytes.Buffer
			enc := json.NewEncoder(&buf)
			enc.SetEscapeHTML(false)
			if enc.Encode(MaskJSON(v, 0)) == nil {
				return strings.TrimRight(buf.String(), "\n")
			}
		}
	}
	return MaskSecrets(text, nil)
}
