//go:build !windows

package ops

import "syscall"

// broadcastControl sets SO_BROADCAST: without it Linux refuses to send to 255.255.255.255.
func broadcastControl(_, _ string, c syscall.RawConn) error {
	var serr error
	err := c.Control(func(fd uintptr) {
		serr = syscall.SetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_BROADCAST, 1)
	})
	if err != nil {
		return err
	}
	return serr
}
