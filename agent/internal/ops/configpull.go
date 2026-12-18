package ops

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/homenet/agent/internal/local"
	"github.com/homenet/agent/internal/protocol"
)

// MaxConfigBytes caps a pulled config.
const MaxConfigBytes = 4 << 20

const pullTimeout = 60 * time.Second

// ConfigPull fetches one device config over SSH, HTTPS or from a local file, masks its secrets and
// returns it with the host key / certificate fingerprint seen (pinned by the server on first use).
func ConfigPull(dir string, p protocol.JobParams) protocol.JobResult {
	var (
		text string
		fp   string
		err  error
	)
	switch p.Method {
	case "file":
		text, err = pullFile(dir, p.Path)
	case "ssh", "https":
		var cred *local.Credential
		cred, err = credentialFor(dir, p)
		if err != nil {
			return fail(err)
		}
		var addr net.IP
		addr, err = lanAddr(p.Host)
		if err != nil {
			return fail(err)
		}
		if p.Method == "ssh" {
			text, fp, err = pullSSH(addr, p, cred)
		} else {
			text, fp, err = pullHTTPS(addr, p, cred)
		}
	default:
		err = fmt.Errorf("unknown method %q", p.Method)
	}
	if err != nil {
		return protocol.JobResult{OK: false, Error: err.Error(), Fingerprint: fp}
	}
	masked := MaskSecrets(text, p.Mask)
	return protocol.JobResult{OK: true, Config: &masked, Fingerprint: fp}
}

// credentialFor finds the named credential and checks it's meant for this host and command.
// HTTPS may go without one (an unauthenticated endpoint); SSH may not.
func credentialFor(dir string, p protocol.JobParams) (*local.Credential, error) {
	if p.CredentialRef == "" {
		if p.Method == "ssh" {
			return nil, errors.New("SSH needs a credential reference")
		}
		return nil, nil
	}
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
	if p.Method == "ssh" && len(c.Commands) > 0 && !local.Listed(c.Commands, p.Command) {
		return nil, fmt.Errorf("credential %q doesn't allow the command %q", p.CredentialRef, p.Command)
	}
	return &c, nil
}

// lanAddr resolves the host once and refuses public addresses: config pulls stay on the LAN. The
// address resolved here is the one dialled (no second lookup to rebind).
func lanAddr(host string) (net.IP, error) {
	host = strings.TrimSpace(host)
	if host == "" {
		return nil, errors.New("no host")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil || len(ips) == 0 {
		return nil, fmt.Errorf("can't resolve %s", host)
	}
	for _, a := range ips {
		if !(a.IP.IsPrivate() || a.IP.IsLoopback() || a.IP.IsLinkLocalUnicast()) {
			return nil, fmt.Errorf("%s resolves to %s, which isn't a LAN address", host, a.IP)
		}
	}
	return ips[0].IP, nil
}

func pullFile(dir, path string) (string, error) {
	a, err := local.LoadActions(dir)
	if err != nil {
		return "", err
	}
	clean := filepath.Clean(path)
	// Exact paths only (no "*"), and never the agent's own folder (its key and credentials).
	listed := false
	for _, f := range a.Files {
		if filepath.Clean(f) == clean {
			listed = true
		}
	}
	if !listed {
		return "", fmt.Errorf("%s isn't in the \"files\" list of actions.json", path)
	}
	if rel, err := filepath.Rel(filepath.Clean(dir), clean); err == nil && !strings.HasPrefix(rel, "..") {
		return "", errors.New("the agent's own folder can't be pulled")
	}
	f, err := os.Open(clean)
	if err != nil {
		return "", err
	}
	defer f.Close()
	return readCapped(f)
}

func readCapped(r io.Reader) (string, error) {
	b, err := io.ReadAll(io.LimitReader(r, MaxConfigBytes+1))
	if err != nil {
		return "", err
	}
	if len(b) > MaxConfigBytes {
		return "", fmt.Errorf("config is bigger than %d MB", MaxConfigBytes>>20)
	}
	return string(b), nil
}

// ------------------------------------------------------------------------------------------- SSH

func pullSSH(addr net.IP, p protocol.JobParams, c *local.Credential) (string, string, error) {
	if strings.TrimSpace(p.Command) == "" {
		return "", "", errors.New("no command")
	}
	var auths []ssh.AuthMethod
	if c.PrivateKeyFile != "" {
		pem, err := os.ReadFile(c.PrivateKeyFile)
		if err != nil {
			return "", "", fmt.Errorf("reading the key for %q: %v", p.CredentialRef, err)
		}
		var signer ssh.Signer
		if c.Passphrase != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase(pem, []byte(c.Passphrase))
		} else {
			signer, err = ssh.ParsePrivateKey(pem)
		}
		if err != nil {
			return "", "", fmt.Errorf("the key for %q can't be read", p.CredentialRef)
		}
		auths = append(auths, ssh.PublicKeys(signer))
	}
	if c.Password != "" {
		pw := c.Password
		auths = append(auths, ssh.Password(pw), ssh.KeyboardInteractive(
			func(_, _ string, questions []string, _ []bool) ([]string, error) {
				answers := make([]string, len(questions))
				for i := range answers {
					answers[i] = pw
				}
				return answers, nil
			}))
	}
	if len(auths) == 0 {
		return "", "", fmt.Errorf("credential %q has no password or key", p.CredentialRef)
	}
	seen := ""
	cfg := &ssh.ClientConfig{
		User: c.Username,
		Auth: auths,
		HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
			seen = ssh.FingerprintSHA256(key)
			if p.Fingerprint != "" && seen != p.Fingerprint {
				return fmt.Errorf("host key changed: expected %s, got %s (if that's expected, unpin it in the app)", p.Fingerprint, seen)
			}
			return nil
		},
		Timeout: 15 * time.Second,
	}
	port := p.Port
	if port <= 0 {
		port = 22
	}
	client, err := ssh.Dial("tcp", net.JoinHostPort(addr.String(), strconv.Itoa(port)), cfg)
	if err != nil {
		return "", seen, fmt.Errorf("ssh: %v", err)
	}
	defer client.Close()
	timer := time.AfterFunc(pullTimeout, func() { client.Close() })
	defer timer.Stop()
	sess, err := client.NewSession()
	if err != nil {
		return "", seen, fmt.Errorf("ssh session: %v", err)
	}
	defer sess.Close()
	var stdout, stderr bytes.Buffer
	sess.Stdout = &limitedWriter{w: &stdout, n: MaxConfigBytes + 1}
	sess.Stderr = &limitedWriter{w: &stderr, n: 4000}
	if err := sess.Run(p.Command); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return "", seen, fmt.Errorf("%s: %s", p.Command, tail(msg))
	}
	if stdout.Len() > MaxConfigBytes {
		return "", seen, fmt.Errorf("config is bigger than %d MB", MaxConfigBytes>>20)
	}
	return stdout.String(), seen, nil
}

type limitedWriter struct {
	w io.Writer
	n int
}

func (l *limitedWriter) Write(b []byte) (int, error) {
	if l.n <= 0 {
		return len(b), nil
	}
	k := min(len(b), l.n)
	l.n -= k
	if _, err := l.w.Write(b[:k]); err != nil {
		return 0, err
	}
	return len(b), nil
}

// ----------------------------------------------------------------------------------------- HTTPS

// CertFingerprint is the SHA-256 of a certificate's DER bytes, in the same style as SSH's.
func CertFingerprint(der []byte) string {
	sum := sha256.Sum256(der)
	return "SHA256:" + base64.RawStdEncoding.EncodeToString(sum[:])
}

func pullHTTPS(addr net.IP, p protocol.JobParams, c *local.Credential) (string, string, error) {
	if !strings.HasPrefix(p.Path, "/") {
		return "", "", errors.New("the URL path must start with /")
	}
	port := p.Port
	if port <= 0 {
		port = 443
	}
	seen := ""
	tlsCfg := &tls.Config{
		ServerName: p.Host,
		// Home devices use self-signed certificates: the leaf is pinned instead (trust on first use).
		InsecureSkipVerify: true, //nolint:gosec // checked in VerifyConnection
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errors.New("no certificate")
			}
			seen = CertFingerprint(cs.PeerCertificates[0].Raw)
			if p.Fingerprint != "" && seen != p.Fingerprint {
				return fmt.Errorf("certificate changed: expected %s, got %s (if that's expected, unpin it in the app)", p.Fingerprint, seen)
			}
			return nil
		},
	}
	dialer := &net.Dialer{Timeout: 15 * time.Second}
	target := net.JoinHostPort(addr.String(), strconv.Itoa(port))
	client := &http.Client{
		Timeout: pullTimeout,
		Transport: &http.Transport{
			Proxy:           nil,
			TLSClientConfig: tlsCfg,
			DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return dialer.DialContext(ctx, network, target)
			},
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	u := "https://" + net.JoinHostPort(p.Host, strconv.Itoa(port)) + p.Path
	req, err := http.NewRequest(http.MethodGet, u, nil)
	if err != nil {
		return "", "", err
	}
	if c != nil {
		if c.Token != "" {
			req.Header.Set("Authorization", "Bearer "+c.Token)
		} else if c.Username != "" || c.Password != "" {
			req.SetBasicAuth(c.Username, c.Password)
		}
	}
	res, err := client.Do(req)
	if err != nil {
		return "", seen, fmt.Errorf("https: %v", err)
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return "", seen, fmt.Errorf("https: %s", res.Status)
	}
	body, err := readCapped(res.Body)
	return body, seen, err
}
