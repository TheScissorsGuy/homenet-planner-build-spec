// Package client talks to the HomeNet server: outbound HTTP(S) only, every request signed with the
// agent's key, and every reply that carries config or jobs checked against the server key pinned
// at pairing.
package client

import (
	"bytes"
	"crypto/ed25519"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/homenet/agent/internal/protocol"
)

type Client struct {
	Base      *url.URL
	AgentID   string
	Key       ed25519.PrivateKey
	ServerKey string
	HTTP      *http.Client
}

// APIError is a non-2xx answer from the server.
type APIError struct {
	Status  int
	Code    string
	Message string
}

func (e *APIError) Error() string {
	if e.Message != "" {
		return fmt.Sprintf("server answered %d: %s", e.Status, e.Message)
	}
	return fmt.Sprintf("server answered %d", e.Status)
}

// Fatal reports errors the agent can't fix by retrying (revoked, unknown agent).
func (e *APIError) Fatal() bool {
	return e.Status == 401 && (e.Code == "agent_revoked" || strings.Contains(e.Message, "Unknown agent"))
}

func NewHTTP(insecure bool) *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = nil // LAN only: never go through a proxy
	if insecure {
		// For self-signed certs on the LAN. Requests are still signed and replies verified.
		tr.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec
	}
	return &http.Client{
		Timeout:   30 * time.Second,
		Transport: tr,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse // a signed path must not move
		},
	}
}

func ParseServer(s string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(s), "/"))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("server must look like http://homenet.lan:8080 (got %q)", s)
	}
	return u, nil
}

func decodeError(res *http.Response) error {
	var body struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	b, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	_ = json.Unmarshal(b, &body)
	return &APIError{Status: res.StatusCode, Code: body.Error.Code, Message: body.Error.Message}
}

// Pair exchanges a one-time code for an identity.
func Pair(hc *http.Client, base *url.URL, req protocol.PairRequest) (*protocol.PairResponse, error) {
	b, _ := json.Marshal(req)
	res, err := hc.Post(base.String()+"/api/v1/agent/pair", "application/json", bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, decodeError(res)
	}
	var out protocol.PairResponse
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return nil, err
	}
	return &out, nil
}

// Post sends a signed JSON request. With verify set, the reply must carry a valid server signature.
func (c *Client) Post(path string, payload any, verify bool, out any) error {
	body := []byte("{}")
	if payload != nil {
		var err error
		if body, err = json.Marshal(payload); err != nil {
			return err
		}
	}
	full := c.Base.String() + path
	// What we sign is the path as the API sees it. A reverse proxy that serves HomeNet under a
	// prefix strips that prefix before the request reaches the app, so it's not part of it.
	signedPath := path
	ts := strconv.FormatInt(time.Now().UnixMilli(), 10)
	req, err := http.NewRequest(http.MethodPost, full, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "homenet-agent/"+protocol.Version)
	req.Header.Set(protocol.HeaderAgent, c.AgentID)
	req.Header.Set(protocol.HeaderTS, ts)
	req.Header.Set(protocol.HeaderSig, protocol.Sign(c.Key, protocol.AgentSigningString("POST", signedPath, ts, body)))
	res, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return decodeError(res)
	}
	rb, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return err
	}
	if verify {
		rts := res.Header.Get(protocol.HeaderTS)
		if !protocol.Verify(c.ServerKey, protocol.ServerSigningString(c.AgentID, rts, rb), res.Header.Get(protocol.HeaderSig)) {
			return errors.New("the reply isn't signed by the server this agent paired with; ignoring it")
		}
	}
	if out != nil {
		return json.Unmarshal(rb, out)
	}
	return nil
}
