package ops

import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"

	"golang.org/x/net/websocket"
)

// homeAssistant reads the registries, ZHA devices and automation configs over the WebSocket API
// (they aren't in the REST API) and the states over REST, with a long-lived access token. Only
// read commands are sent.
func (f *fetcher) homeAssistant() error {
	token := strings.TrimSpace(f.cred.Token)
	if token == "" {
		return errors.New(`Home Assistant needs "token": a long-lived access token`)
	}
	f.hdr.Set("Authorization", "Bearer "+token)
	states, err := f.getBody("states", "/api/states", false)
	if err != nil {
		return err
	}

	ws, err := f.haDial(token)
	if err != nil {
		return err
	}
	defer ws.Close()
	for _, r := range []struct {
		id, cmd  string
		required bool
	}{
		{"devices", "config/device_registry/list", true},
		{"entities", "config/entity_registry/list", false},
		{"areas", "config/area_registry/list", false},
		{"zha", "zha/devices", false}, // only where ZHA is set up
	} {
		res, err := ws.call(r.cmd, nil)
		if err != nil {
			if r.required {
				return err
			}
			f.notes = append(f.notes, err.Error())
			continue
		}
		if err := f.keep(r.id, string(res)); err != nil {
			return err
		}
	}

	// Automations: the configs of the automation.* entities the states list.
	var list []struct {
		EntityID string `json:"entity_id"`
	}
	_ = json.Unmarshal(states, &list)
	type auto struct {
		EntityID string          `json:"entity_id"`
		Config   json.RawMessage `json:"config"`
	}
	autos := []auto{}
	for _, s := range list {
		if !strings.HasPrefix(s.EntityID, "automation.") || len(autos) >= maxSubRequests {
			continue
		}
		res, err := ws.call("automation/config", map[string]any{"entity_id": s.EntityID})
		if err != nil {
			continue
		}
		var r struct {
			Config json.RawMessage `json:"config"`
		}
		if json.Unmarshal(res, &r) == nil && len(r.Config) > 0 {
			autos = append(autos, auto{EntityID: s.EntityID, Config: r.Config})
		}
	}
	if len(autos) > 0 {
		b, err := json.Marshal(autos)
		if err != nil {
			return err
		}
		return f.keep("automations", string(b))
	}
	return nil
}

type haConn struct {
	ws *websocket.Conn
	id int
}

func (h *haConn) Close() error { return h.ws.Close() }

// haDial opens the WebSocket over the pinned connection and authenticates.
func (f *fetcher) haDial(token string) (*haConn, error) {
	conn, err := f.dial(f.ctx)
	if err != nil {
		return nil, fmt.Errorf("Home Assistant: %v", err)
	}
	if dl, ok := f.ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	}
	scheme := "ws"
	if f.p.Transport == "https" {
		tc := tls.Client(conn, f.tlsConfig())
		if err := tc.HandshakeContext(f.ctx); err != nil {
			conn.Close()
			return nil, fmt.Errorf("Home Assistant: %v", err)
		}
		conn = tc
		scheme = "wss"
	}
	host := net.JoinHostPort(f.p.Host, strconv.Itoa(f.port))
	cfg, err := websocket.NewConfig(scheme+"://"+host+"/api/websocket", "http://"+host)
	if err != nil {
		conn.Close()
		return nil, err
	}
	cfg.Header = http.Header{"User-Agent": {"homenet-agent"}}
	ws, err := websocket.NewClient(cfg, conn)
	if err != nil {
		conn.Close()
		return nil, fmt.Errorf("Home Assistant WebSocket: %v", err)
	}
	ws.MaxPayloadBytes = MaxResponseBytes
	h := &haConn{ws: ws}
	var hello struct {
		Type string `json:"type"`
	}
	if err := websocket.JSON.Receive(ws, &hello); err != nil || hello.Type != "auth_required" {
		ws.Close()
		return nil, errors.New("Home Assistant didn't ask to authenticate")
	}
	if err := websocket.JSON.Send(ws, map[string]string{"type": "auth", "access_token": token}); err != nil {
		ws.Close()
		return nil, err
	}
	if err := websocket.JSON.Receive(ws, &hello); err != nil || hello.Type != "auth_ok" {
		ws.Close()
		return nil, errors.New("Home Assistant refused the token")
	}
	return h, nil
}

// call sends one command and waits for its result (other messages are skipped).
func (h *haConn) call(cmd string, extra map[string]any) (json.RawMessage, error) {
	h.id++
	msg := map[string]any{"id": h.id, "type": cmd}
	for k, v := range extra {
		msg[k] = v
	}
	if err := websocket.JSON.Send(h.ws, msg); err != nil {
		return nil, err
	}
	for {
		var raw string
		if err := websocket.Message.Receive(h.ws, &raw); err != nil {
			return nil, fmt.Errorf("Home Assistant %s: %v", cmd, err)
		}
		var r struct {
			ID      int             `json:"id"`
			Type    string          `json:"type"`
			Success bool            `json:"success"`
			Result  json.RawMessage `json:"result"`
			Error   *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal([]byte(raw), &r) != nil || r.ID != h.id || r.Type != "result" {
			continue
		}
		if !r.Success {
			why := "failed"
			if r.Error != nil {
				why = r.Error.Message
			}
			return nil, fmt.Errorf("Home Assistant %s: %s", cmd, why)
		}
		return r.Result, nil
	}
}
