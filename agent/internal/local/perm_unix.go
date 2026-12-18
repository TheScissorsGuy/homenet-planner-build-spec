//go:build !windows

package local

import (
	"fmt"
	"os"
	"syscall"
)

// checkPerm: nobody but the owner may write either file, and credentials.json may only be read by
// its owner (chmod 600). When the agent runs as root, the files must belong to root too.
func checkPerm(path string, fi os.FileInfo, secret bool) error {
	mode := fi.Mode().Perm()
	if mode&0o022 != 0 {
		return fmt.Errorf("%s is writable by others (mode %o): chmod go-w it", path, mode)
	}
	if secret && mode&0o077 != 0 {
		return fmt.Errorf("%s must be readable by its owner only (mode %o): chmod 600 it", path, mode)
	}
	if st, ok := fi.Sys().(*syscall.Stat_t); ok && os.Geteuid() == 0 && st.Uid != 0 {
		return fmt.Errorf("%s must be owned by root when the agent runs as root", path)
	}
	return nil
}
