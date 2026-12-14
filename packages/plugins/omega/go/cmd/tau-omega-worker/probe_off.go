//go:build !omega_probe

package main

import (
	"context"
	"encoding/json"
)

func probeMethods() []string { return nil }

func (w *worker) stress(context.Context, json.RawMessage) (any, error) {
	return nil, fail("OMEGA_UNKNOWN_METHOD", "kernel", "unknown method %q; this worker serves %v", "stress", methods())
}
