//go:build darwin || linux

package main

import (
	"os"
	"syscall"
)

// reserveStdout duplicates fd 1 for the protocol and then makes fd 1 an alias of fd 2, so a write to "stdout" by Go
// code, by cgo code or by a C++ static initialiser lands on stderr.
func reserveStdout() *os.File {
	reserved, err := syscall.Dup(1)
	if err != nil {
		os.Stderr.WriteString("tau-omega-worker: cannot reserve the protocol handle: " + err.Error() + "\n")
		os.Exit(2)
	}
	syscall.CloseOnExec(reserved)
	if err := redirect(2, 1); err != nil {
		os.Stderr.WriteString("tau-omega-worker: cannot redirect stdout: " + err.Error() + "\n")
		os.Exit(2)
	}
	os.Stdout = os.Stderr
	return os.NewFile(uintptr(reserved), "protocol")
}
