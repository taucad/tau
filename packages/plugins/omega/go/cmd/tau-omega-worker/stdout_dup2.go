//go:build darwin || (linux && amd64)

package main

import "syscall"

func redirect(from, to int) error { return syscall.Dup2(from, to) }
