//go:build linux && !amd64

package main

import "syscall"

// linux/arm64 has no dup2 system call.
func redirect(from, to int) error { return syscall.Dup3(from, to, 0) }
