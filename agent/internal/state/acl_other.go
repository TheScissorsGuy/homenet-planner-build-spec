//go:build !windows

package state

// protectDir is a no-op off Windows: the folder is created 0700 and the file written 0600.
func protectDir(string) error { return nil }
