//go:build windows

package main

import (
	"os"
	"syscall"
)

// The standard syscall package reads standard handles but does not export SetStdHandle; calling kernel32 directly
// avoids a golang.org/x/sys dependency for one call.
var setStdHandle = syscall.NewLazyDLL("kernel32.dll").NewProc("SetStdHandle")

// reserveStdout keeps the original stdout handle for the protocol and points the process's STD_OUTPUT_HANDLE at
// stderr, so later writes to "stdout" through the Win32 handle or Go's os.Stdout cannot reach the JSON-lines stream.
// A C runtime that cached fd 1 before main would still hold the original handle; the compile-only worker links none.
func reserveStdout() *os.File {
	reserved := os.Stdout
	if stderr, err := syscall.GetStdHandle(syscall.STD_ERROR_HANDLE); err == nil {
		const stdOutputHandle = ^uintptr(10) // (DWORD)-11
		_, _, _ = setStdHandle.Call(stdOutputHandle, uintptr(stderr))
	}
	os.Stdout = os.Stderr
	return reserved
}
