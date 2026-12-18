//go:build windows

package local

import "os"

// checkPerm on Windows relies on the folder's ACL: the installer restricts
// %ProgramData%\HomeNet to SYSTEM and Administrators, and files inside inherit it.
func checkPerm(string, os.FileInfo, bool) error { return nil }
