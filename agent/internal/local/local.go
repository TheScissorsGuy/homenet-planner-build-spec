// Package local reads the two files on the agent's host that decide what it may do beyond
// read-only monitoring. Both live next to the state file and are edited by hand on the host; the
// server can't write them.
//
//   - actions.json: the control allowlist (restart these services/containers, reboot, shutdown,
//     Wake-on-LAN, scripts by id), whether discovery sweeps are allowed, and which files may be
//     pulled as config backups. Missing means control is off on this host whatever the server says.
//   - credentials.json: logins for config pulls, by name. The server only ever sees the names.
//     Each credential is tied to one host, so a target edited on the server can't send it elsewhere.
//
// Both are read fresh for every job (and actions.json for every report), so edits apply at once.
package local

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/homenet/agent/internal/protocol"
)

const (
	ActionsFile     = "actions.json"
	CredentialsFile = "credentials.json"
)

// IDRe matches script ids and credential names.
var IDRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// NameRe matches service and container names (no spaces, quotes or shell characters).
var NameRe = regexp.MustCompile(`^[A-Za-z0-9@._:-]{1,200}$`)

type Script struct {
	Label string   `json:"label"`
	Path  string   `json:"path"`
	Args  []string `json:"args"`
	// Seconds before the script is stopped (default 300).
	TimeoutSec int `json:"timeoutSec"`
}

type Actions struct {
	Reboot     bool              `json:"reboot"`
	Shutdown   bool              `json:"shutdown"`
	WOL        bool              `json:"wol"`
	Services   []string          `json:"services"`
	Containers []string          `json:"containers"`
	Scripts    map[string]Script `json:"scripts"`
	Discovery  bool              `json:"discovery"`
	// Absolute paths this agent may read for "file" config pulls.
	Files []string `json:"files"`
}

type Credential struct {
	// The only host (name or IP, as the target gives it) this credential is used for.
	Host     string `json:"host"`
	Username string `json:"username"`
	Password string `json:"password"`
	// SSH: a private key file (OpenSSH format), optionally with a passphrase.
	PrivateKeyFile string `json:"privateKeyFile"`
	Passphrase     string `json:"passphrase"`
	// HTTPS: sent as "Authorization: Bearer <token>" (else basic auth from username/password).
	Token string `json:"token"`
	// If set, only these exact commands may run with this credential.
	Commands []string `json:"commands"`
	// SNMP: v2c community, or v3 (Username, Password as the auth password, AuthProtocol MD5/SHA/
	// SHA224/SHA256/SHA384/SHA512, PrivPassword with PrivProtocol DES/AES/AES192/AES256).
	Community    string `json:"community"`
	AuthProtocol string `json:"authProtocol"`
	PrivProtocol string `json:"privProtocol"`
	PrivPassword string `json:"privPassword"`
}

// Dir is the folder holding the state file, actions.json and credentials.json.
func Dir(statePath string) string { return filepath.Dir(statePath) }

// ErrNoActions means actions.json doesn't exist: control is off on this host.
var ErrNoActions = errors.New("no actions.json on this host: control and discovery are off")

// LoadActions reads and checks actions.json.
func LoadActions(dir string) (*Actions, error) {
	path := filepath.Join(dir, ActionsFile)
	b, err := readChecked(path, false)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNoActions
	}
	if err != nil {
		return nil, err
	}
	var a Actions
	if err := json.Unmarshal(b, &a); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	for id, s := range a.Scripts {
		if !IDRe.MatchString(id) {
			return nil, fmt.Errorf("%s: script id %q: use letters, digits, dot, dash, underscore", path, id)
		}
		if !filepath.IsAbs(s.Path) {
			return nil, fmt.Errorf("%s: script %q: path must be absolute", path, id)
		}
	}
	for _, f := range a.Files {
		if !filepath.IsAbs(f) {
			return nil, fmt.Errorf("%s: file %q: path must be absolute", path, f)
		}
	}
	return &a, nil
}

// LoadCredentials reads credentials.json, which must be private to its owner.
func LoadCredentials(dir string) (map[string]Credential, error) {
	path := filepath.Join(dir, CredentialsFile)
	b, err := readChecked(path, true)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]Credential{}, nil
	}
	if err != nil {
		return nil, err
	}
	var c map[string]Credential
	if err := json.Unmarshal(b, &c); err != nil {
		// Don't echo the file: the error could quote a secret.
		return nil, fmt.Errorf("%s isn't valid JSON", path)
	}
	for name, cred := range c {
		if !IDRe.MatchString(name) {
			return nil, fmt.Errorf("%s: credential name %q: use letters, digits, dot, dash, underscore", path, name)
		}
		if strings.TrimSpace(cred.Host) == "" {
			return nil, fmt.Errorf("%s: credential %q needs a \"host\" (it's only used for that host)", path, name)
		}
	}
	return c, nil
}

// Controls is what the agent reports: names and flags, no paths or secrets.
func Controls(dir string) *protocol.Controls {
	a, err := LoadActions(dir)
	if err != nil {
		return nil
	}
	c := &protocol.Controls{
		Reboot:      a.Reboot,
		Shutdown:    a.Shutdown,
		WOL:         a.WOL,
		Services:    nonNil(a.Services),
		Containers:  nonNil(a.Containers),
		Scripts:     []protocol.ScriptInfo{},
		Discovery:   a.Discovery,
		Credentials: []string{},
	}
	ids := make([]string, 0, len(a.Scripts))
	for id := range a.Scripts {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		c.Scripts = append(c.Scripts, protocol.ScriptInfo{ID: id, Label: a.Scripts[id].Label})
	}
	if creds, err := LoadCredentials(dir); err == nil {
		for name := range creds {
			c.Credentials = append(c.Credentials, name)
		}
		sort.Strings(c.Credentials)
	}
	return c
}

// Listed reports whether name is in list, or list allows any with "*".
func Listed(list []string, name string) bool {
	for _, x := range list {
		if x == "*" || x == name {
			return true
		}
	}
	return false
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

// readChecked refuses a file others could have written (or, for secrets, read).
func readChecked(path string, secret bool) ([]byte, error) {
	fi, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if err := checkPerm(path, fi, secret); err != nil {
		return nil, err
	}
	return os.ReadFile(path)
}
