//go:build !darwin && !linux && !windows

package main

import "os"

// reserveStdout on targets without descriptor duplication (wasip1, js) reassigns Go's handle only.
func reserveStdout() *os.File {
	reserved := os.Stdout
	os.Stdout = os.Stderr
	return reserved
}
