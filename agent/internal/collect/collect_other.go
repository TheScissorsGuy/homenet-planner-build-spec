//go:build !linux && !windows

package collect

// Fallbacks so the agent builds (and can be tried) on other systems. Only Linux and Windows are
// supported targets; here the report carries the hostname, interfaces and containers only.

import (
	"net"
	"time"

	"github.com/homenet/agent/internal/protocol"
)

type platformState struct{}

func (c *Collector) system() protocol.System               { return protocol.System{OS: "unsupported"} }
func (c *Collector) metrics(time.Time) protocol.Metrics    { return protocol.Metrics{} }
func (c *Collector) linkSpeed(net.Interface) int           { return 0 }
func (c *Collector) listening() []protocol.Listening       { return nil }
func (c *Collector) servicesList() []protocol.ServiceState { return []protocol.ServiceState{} }
func (c *Collector) arp() []protocol.ARPEntry              { return nil }
