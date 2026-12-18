package protocol

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
)

func TestSigningStringsMatchTheServer(t *testing.T) {
	// Same inputs as shared/src/agents.test.ts.
	if got := AgentSigningString("post", "/api/v1/agent/report", "123", []byte("")); !strings.HasPrefix(got, "HOMENET-AGENT-1\nPOST\n/api/v1/agent/report\n123\n") {
		t.Fatal(got)
	}
	if SHA256Hex([]byte("")) != "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" {
		t.Fatal("sha")
	}
}

func TestSignVerify(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	sig := Sign(priv, "hello")
	pb := base64.StdEncoding.EncodeToString(pub)
	if !Verify(pb, "hello", sig) || Verify(pb, "hellO", sig) || Verify("bad", "hello", sig) {
		t.Fatal("verify")
	}
}

func TestNormalizeMarshalsEmptyArrays(t *testing.T) {
	r := Report{Interfaces: []Interface{{Name: "eth0"}}}
	r.Normalize()
	b, _ := json.Marshal(r)
	if strings.Contains(string(b), "null") {
		t.Fatal(string(b))
	}
}
