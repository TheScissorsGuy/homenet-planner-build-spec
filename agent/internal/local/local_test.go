package local

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func write(t *testing.T, dir, name, body string, mode os.FileMode) {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(p, mode); err != nil {
		t.Fatal(err)
	}
}

func TestNoActionsMeansNoControl(t *testing.T) {
	dir := t.TempDir()
	if _, err := LoadActions(dir); err != ErrNoActions {
		t.Fatalf("want ErrNoActions, got %v", err)
	}
	if Controls(dir) != nil {
		t.Fatal("controls without actions.json")
	}
}

func TestControlsReportNamesOnly(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, ActionsFile, `{
	  "reboot": true, "wol": true, "services": ["nginx"], "discovery": true,
	  "scripts": {"flush-dns": {"label": "Flush DNS", "path": "/usr/local/bin/flush-dns.sh"}},
	  "files": ["/etc/pihole/pihole.toml"]
	}`, 0o644)
	write(t, dir, CredentialsFile, `{"sw-core": {"host": "10.0.10.2", "username": "backup", "password": "topsecret"}}`, 0o600)
	c := Controls(dir)
	if c == nil || !c.Reboot || c.Shutdown || !c.WOL || !c.Discovery {
		t.Fatalf("bad controls %+v", c)
	}
	if len(c.Scripts) != 1 || c.Scripts[0].ID != "flush-dns" || c.Scripts[0].Label != "Flush DNS" {
		t.Fatalf("scripts %+v", c.Scripts)
	}
	if len(c.Credentials) != 1 || c.Credentials[0] != "sw-core" {
		t.Fatalf("credentials %+v", c.Credentials)
	}
	if c.Containers == nil {
		t.Fatal("containers must be an empty list, not null")
	}
}

func TestRejectsBadFiles(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, ActionsFile, `{"scripts": {"x": {"path": "relative.sh"}}}`, 0o644)
	if _, err := LoadActions(dir); err == nil || !strings.Contains(err.Error(), "absolute") {
		t.Fatalf("relative script path accepted: %v", err)
	}
	write(t, dir, CredentialsFile, `{"sw": {"username": "a", "password": "b"}}`, 0o600)
	if _, err := LoadCredentials(dir); err == nil || !strings.Contains(err.Error(), "host") {
		t.Fatalf("credential without host accepted: %v", err)
	}
	write(t, dir, CredentialsFile, `{"sw": {"host": "x", "password": "hunter2"`, 0o600)
	_, err := LoadCredentials(dir)
	if err == nil || strings.Contains(err.Error(), "hunter2") {
		t.Fatalf("broken JSON must fail without quoting it: %v", err)
	}
}

func TestPermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("ACL-based on Windows")
	}
	dir := t.TempDir()
	write(t, dir, CredentialsFile, `{"sw": {"host": "x"}}`, 0o644)
	if _, err := LoadCredentials(dir); err == nil || !strings.Contains(err.Error(), "chmod 600") {
		t.Fatalf("world-readable credentials accepted: %v", err)
	}
	write(t, dir, ActionsFile, `{"reboot": true}`, 0o666)
	if _, err := LoadActions(dir); err == nil || !strings.Contains(err.Error(), "writable by others") {
		t.Fatalf("world-writable actions accepted: %v", err)
	}
}

func TestListed(t *testing.T) {
	if !Listed([]string{"a", "b"}, "b") || Listed([]string{"a"}, "b") || !Listed([]string{"*"}, "z") {
		t.Fatal("Listed")
	}
}

func TestFilesMustBeExactPaths(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, ActionsFile, `{"files": ["*"]}`, 0o644)
	if _, err := LoadActions(dir); err == nil {
		t.Fatal(`"*" accepted as a file`)
	}
}
