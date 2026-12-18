package collect

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/homenet/agent/internal/protocol"
)

// dockerContainers lists containers through the local Docker socket (read-only API call). Missing
// socket or no permission: no containers, no error.
func dockerContainers() []protocol.Container {
	sock := os.Getenv("HOMENET_DOCKER_SOCK")
	if sock == "" {
		sock = "/var/run/docker.sock"
	}
	if _, err := os.Stat(sock); err != nil {
		return nil
	}
	hc := &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			Proxy: nil,
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", sock)
			},
		},
	}
	res, err := hc.Get("http://docker/containers/json?all=1")
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil
	}
	var list []struct {
		ID    string   `json:"Id"`
		Names []string `json:"Names"`
		Image string   `json:"Image"`
		State string   `json:"State"`
		Ports []struct {
			PublicPort int    `json:"PublicPort"`
			Type       string `json:"Type"`
		} `json:"Ports"`
	}
	if err := json.NewDecoder(res.Body).Decode(&list); err != nil {
		return nil
	}
	var out []protocol.Container
	for _, c := range list {
		name := c.ID
		if len(c.Names) > 0 {
			name = strings.TrimPrefix(c.Names[0], "/")
		}
		id := c.ID
		if len(id) > 12 {
			id = id[:12]
		}
		pc := protocol.Container{ID: id, Name: name, Image: c.Image, State: c.State}
		seen := map[int]bool{}
		for _, p := range c.Ports {
			if p.PublicPort > 0 && !seen[p.PublicPort] && (p.Type == "tcp" || p.Type == "udp") {
				seen[p.PublicPort] = true
				pc.Ports = append(pc.Ports, protocol.ContainerPort{Port: p.PublicPort, Proto: p.Type})
			}
		}
		out = append(out, pc)
		if len(out) >= 500 {
			break
		}
	}
	return out
}
