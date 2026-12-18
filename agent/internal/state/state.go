// Package state keeps the agent's identity on disk: the server URL, its agent id, its Ed25519
// private key and the server's pinned public key, plus the last config the server sent. The file
// is written with owner-only permissions; it's the one secret the agent holds, and it only proves
// who this agent is (it can't be used to read or change anything else).
package state

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"

	"github.com/homenet/agent/internal/protocol"
)

type State struct {
	Server          string `json:"server"`
	AgentID         string `json:"agentId"`
	SiteID          string `json:"siteId"`
	Name            string `json:"name"`
	PrivateKey      string `json:"privateKey"` // base64 of the 32-byte Ed25519 seed
	ServerPublicKey string `json:"serverPublicKey"`
	// Accept a self-signed HTTPS certificate on the server (requests are signed either way).
	Insecure bool            `json:"insecure,omitempty"`
	Config   protocol.Config `json:"config"`
}

// DefaultPath is where the agent keeps its state unless --state says otherwise.
func DefaultPath() string {
	if env := os.Getenv("HOMENET_AGENT_STATE"); env != "" {
		return env
	}
	return systemPath()
}

// systemPath is the state file's standard location, ignoring overrides.
func systemPath() string {
	if runtime.GOOS == "windows" {
		base := os.Getenv("ProgramData")
		if base == "" {
			base = `C:\ProgramData`
		}
		return filepath.Join(base, "HomeNet", "agent.json")
	}
	return "/etc/homenet-agent/agent.json"
}

var ErrNotPaired = errors.New("this agent isn't paired yet: run `homenet-agent pair --server URL --code CODE`")

func Load(path string) (*State, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotPaired
	}
	if err != nil {
		return nil, err
	}
	var s State
	if err := json.Unmarshal(b, &s); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if s.AgentID == "" || s.PrivateKey == "" || s.ServerPublicKey == "" {
		return nil, ErrNotPaired
	}
	if s.Config.ReportSec == 0 {
		s.Config = protocol.DefaultConfig()
	}
	return &s, nil
}

func (s *State) Save(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	// Only the default folder is locked down: a custom --state folder may belong to a normal user.
	if filepath.Dir(path) == filepath.Dir(systemPath()) {
		if err := protectDir(filepath.Dir(path)); err != nil {
			return fmt.Errorf("restricting access to %s: %w", filepath.Dir(path), err)
		}
	}
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (s *State) Key() (ed25519.PrivateKey, error) {
	seed, err := base64.StdEncoding.DecodeString(s.PrivateKey)
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, errors.New("agent key in the state file is damaged; pair again")
	}
	return ed25519.NewKeyFromSeed(seed), nil
}

// NewKey makes a fresh keypair and returns the private seed (base64) and public key (base64).
func NewKey() (seedB64, pubB64 string, err error) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		return "", "", err
	}
	return base64.StdEncoding.EncodeToString(priv.Seed()), base64.StdEncoding.EncodeToString(pub), nil
}
