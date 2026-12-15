//go:build !omega_full

package main

import (
	"context"
	"encoding/json"
)

// shape names the binary shape in the ready frame.
const shape = "compile"

func methods() []string { return append([]string{"describe", "compile"}, probeMethods()...) }

func (w *worker) bounds(context.Context, json.RawMessage) (any, error) {
	return nil, fail("OMEGA_CAPABILITY_MISSING", "kernel", "bounds needs the full (cgo) worker; this is the compile-only shape")
}

func (w *worker) mesh(context.Context, json.RawMessage) (any, error) {
	return nil, fail("OMEGA_CAPABILITY_MISSING", "kernel", "mesh needs the full (cgo) worker; this is the compile-only shape")
}
