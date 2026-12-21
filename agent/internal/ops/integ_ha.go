package ops

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/websocket"

	"github.com/homenet/agent/internal/protocol"
)

// homeAssistant reads the registries, ZHA devices, Z-Wave routes, Matter diagnostics and
// automation configs over the WebSocket API (they aren't in the REST API) and the states over
// REST, with a long-lived access token. Only read commands are sent; the one subscription (Z-Wave
// node statistics) is dropped as soon as its first event is in. With the otbrPort option, the
// Thread border router's REST API on the same host is read too (it takes no token, and isn't
// sent Home Assistant's).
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
	var registry json.RawMessage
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
		if r.id == "devices" {
			registry = res
		}
	}
	budget := maxSubRequests
	if err := f.haMesh(ws, registry, &budget); err != nil {
		return err
	}
	if err := f.otbr(); err != nil {
		return err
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
		if !strings.HasPrefix(s.EntityID, "automation.") || budget <= 0 {
			continue
		}
		budget--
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

// haIntegrationDevices lists the registry's device ids per integration domain (from the
// identifiers, e.g. ["zwave_js", "3967862075-5"]).
func haIntegrationDevices(registry json.RawMessage) map[string][]string {
	var devs []struct {
		ID          string              `json:"id"`
		Identifiers [][]json.RawMessage `json:"identifiers"`
	}
	_ = json.Unmarshal(registry, &devs)
	out := map[string][]string{}
	for _, d := range devs {
		for _, id := range d.Identifiers {
			var domain string
			if len(id) > 0 && json.Unmarshal(id[0], &domain) == nil && d.ID != "" {
				out[domain] = append(out[domain], d.ID)
				break
			}
		}
	}
	return out
}

// haMesh adds the Z-Wave routes ("zwave") and Matter node diagnostics ("matter") where those
// integrations are set up. Each is optional: what fails is noted and left out.
func (f *fetcher) haMesh(ws *haConn, registry json.RawMessage, budget *int) error {
	by := haIntegrationDevices(registry)
	if ids := by["zwave_js"]; len(ids) > 0 {
		type node struct {
			DeviceID string          `json:"device_id"`
			LWR      json.RawMessage `json:"lwr,omitempty"`
			NLWR     json.RawMessage `json:"nlwr,omitempty"`
		}
		out := struct {
			ControllerNodeID *int   `json:"controller_node_id,omitempty"`
			Nodes            []node `json:"nodes"`
		}{Nodes: []node{}}
		if res, err := ws.call("zwave_js/network_status", map[string]any{"device_id": ids[0]}); err == nil {
			var st struct {
				Controller struct {
					OwnNodeID *int `json:"own_node_id"`
				} `json:"controller"`
			}
			if json.Unmarshal(res, &st) == nil {
				out.ControllerNodeID = st.Controller.OwnNodeID
			}
		} else {
			f.notes = append(f.notes, err.Error())
		}
		for _, id := range ids {
			if *budget <= 0 {
				break
			}
			*budget--
			ev, err := ws.subscribeOnce("zwave_js/subscribe_node_statistics", map[string]any{"device_id": id}, haEventWait)
			if err != nil {
				f.notes = append(f.notes, err.Error())
				if errors.Is(err, errHAStream) {
					break // the connection can't be trusted any more
				}
				continue
			}
			var st struct {
				LWR  json.RawMessage `json:"lwr"`
				NLWR json.RawMessage `json:"nlwr"`
			}
			// The controller's statistics have no routes; only nodes with one are kept.
			if json.Unmarshal(ev, &st) == nil && (len(st.LWR) > 0 && string(st.LWR) != "null") {
				out.Nodes = append(out.Nodes, node{DeviceID: id, LWR: st.LWR, NLWR: nullToEmpty(st.NLWR)})
			}
		}
		if len(out.Nodes) > 0 {
			b, err := json.Marshal(out)
			if err != nil {
				return err
			}
			if err := f.keep("zwave", string(b)); err != nil {
				return err
			}
		}
	}
	if ids := by["matter"]; len(ids) > 0 {
		diags := []json.RawMessage{}
		for _, id := range ids {
			if *budget <= 0 {
				break
			}
			*budget--
			res, err := ws.call("matter/node_diagnostics", map[string]any{"device_id": id})
			if err != nil {
				continue // e.g. a bridged device: no diagnostics of its own
			}
			var m map[string]any
			if json.Unmarshal(res, &m) != nil || m == nil {
				continue
			}
			m["device_id"] = id
			b, _ := json.Marshal(m)
			diags = append(diags, b)
		}
		if len(diags) > 0 {
			b, err := json.Marshal(diags)
			if err != nil {
				return err
			}
			if err := f.keep("matter", string(b)); err != nil {
				return err
			}
		}
	}
	return nil
}

func nullToEmpty(b json.RawMessage) json.RawMessage {
	if string(b) == "null" {
		return nil
	}
	return b
}

// otbr reads the OpenThread Border Router's REST API (/diagnostics and /node) on the same,
// already-resolved address, over plain HTTP and without Home Assistant's token.
func (f *fetcher) otbr() error {
	ps := f.option("otbrPort", "")
	if ps == "" {
		return nil
	}
	port, err := strconv.Atoi(ps)
	if err != nil || port < 1 || port > 65535 {
		return fmt.Errorf("otbrPort %q isn't a port", ps)
	}
	addr := net.JoinHostPort(f.addr.String(), strconv.Itoa(port))
	c := &http.Client{
		Timeout: 30 * time.Second,
		Transport: &http.Transport{
			Proxy: nil,
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{Timeout: 15 * time.Second}).DialContext(ctx, "tcp", addr)
			},
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	base := "http://" + net.JoinHostPort(f.p.Host, strconv.Itoa(port))
	for _, r := range []struct{ id, path string }{{"thread", "/diagnostics"}, {"thread_node", "/node"}} {
		req, err := http.NewRequestWithContext(f.ctx, http.MethodGet, base+r.path, nil)
		if err != nil {
			return err
		}
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", "homenet-agent/"+protocol.Version)
		res, err := c.Do(req)
		if err != nil {
			f.notes = append(f.notes, fmt.Sprintf("Thread border router %s: %v", r.path, err))
			continue
		}
		b, err := io.ReadAll(io.LimitReader(res.Body, MaxResponseBytes+1))
		res.Body.Close()
		switch {
		case err != nil:
			f.notes = append(f.notes, fmt.Sprintf("Thread border router %s: %v", r.path, err))
		case len(b) > MaxResponseBytes:
			f.notes = append(f.notes, fmt.Sprintf("Thread border router %s is too big", r.path))
		case res.StatusCode < 200 || res.StatusCode > 299:
			f.notes = append(f.notes, fmt.Sprintf("Thread border router %s: %d", r.path, res.StatusCode))
		default:
			if err := f.keep(r.id, string(b)); err != nil {
				return err
			}
		}
	}
	return nil
}

type haConn struct {
	ws *websocket.Conn
	id int
	dl time.Time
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
	if dl, ok := f.ctx.Deadline(); ok {
		h.dl = dl
	}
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

// haEventWait is how long a subscription's first event may take.
var haEventWait = 5 * time.Second

// errHAStream marks a read that failed mid-stream (after a timeout the connection is dropped).
var errHAStream = errors.New("Home Assistant connection lost")

// subscribeOnce subscribes, takes the first event (sent right away for statistics) and
// unsubscribes again.
func (h *haConn) subscribeOnce(cmd string, extra map[string]any, wait time.Duration) (json.RawMessage, error) {
	h.id++
	sub := h.id
	msg := map[string]any{"id": sub, "type": cmd}
	for k, v := range extra {
		msg[k] = v
	}
	if err := websocket.JSON.Send(h.ws, msg); err != nil {
		return nil, fmt.Errorf("%w: %v", errHAStream, err)
	}
	prev, hasPrev := h.deadline()
	dl := time.Now().Add(wait)
	if hasPrev && prev.Before(dl) {
		dl = prev
	}
	_ = h.ws.SetReadDeadline(dl)
	defer h.ws.SetReadDeadline(prev) // zero (none) when there was none
	var event json.RawMessage
	subscribed := false
	for event == nil || !subscribed {
		var raw string
		if err := websocket.Message.Receive(h.ws, &raw); err != nil {
			return nil, fmt.Errorf("%w: Home Assistant %s: %v", errHAStream, cmd, err)
		}
		var r struct {
			ID      int             `json:"id"`
			Type    string          `json:"type"`
			Success bool            `json:"success"`
			Event   json.RawMessage `json:"event"`
			Error   *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal([]byte(raw), &r) != nil || r.ID != sub {
			continue
		}
		switch r.Type {
		case "result":
			if !r.Success {
				why := "failed"
				if r.Error != nil {
					why = r.Error.Message
				}
				return nil, fmt.Errorf("Home Assistant %s: %s", cmd, why)
			}
			subscribed = true
		case "event":
			if event == nil && len(r.Event) > 0 {
				event = r.Event
			}
		}
	}
	_, _ = h.call("unsubscribe_events", map[string]any{"subscription": sub})
	return event, nil
}

// deadline is the connection's overall deadline (the job's), kept so a wait can be shortened.
func (h *haConn) deadline() (time.Time, bool) { return h.dl, !h.dl.IsZero() }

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
