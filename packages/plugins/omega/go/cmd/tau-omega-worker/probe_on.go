//go:build omega_probe

package main

// Test-only: built with -tags omega_probe for the sandbox and lifecycle suites, never shipped. GSL cannot open a
// socket, read an arbitrary file, hang by design or crash on demand, so the suites need the worker itself to try.

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

func probeMethods() []string { return []string{"stress"} }

type stressParams struct {
	Action string `json:"action"`
	Path   string `json:"path"`
	Bytes  int    `json:"bytes"`
}

func (w *worker) stress(ctx context.Context, raw json.RawMessage) (any, error) {
	var params stressParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, fail("OMEGA_BAD_REQUEST", "validation", "stress: %v", err)
	}
	outcome := func(err error) map[string]any {
		if err != nil {
			return map[string]any{"allowed": false, "error": err.Error()}
		}
		return map[string]any{"allowed": true}
	}
	switch params.Action {
	case "network":
		conn, err := net.DialTimeout("tcp", params.Path, 3*time.Second)
		if err == nil {
			conn.Close()
		}
		return outcome(err), nil
	case "listen":
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err == nil {
			listener.Close()
		}
		return outcome(err), nil
	case "read":
		_, err := os.ReadFile(params.Path)
		return outcome(err), nil
	case "write":
		err := os.WriteFile(params.Path, []byte("tau-omega-probe"), 0o600)
		return outcome(err), nil
	case "write-artifact":
		err := os.WriteFile(filepath.Join(w.artifacts, "probe.txt"), []byte("tau-omega-probe"), 0o600)
		return outcome(err), nil
	case "symlink":
		err := os.Symlink("/etc/passwd", filepath.Join(w.artifacts, "probe-link"))
		return outcome(err), nil
	case "stdout":
		// Pollution attempts: Go's os.Stdout and the raw descriptor 1 both point at stderr after reserveStdout.
		fmt.Fprintln(os.Stdout, "POLLUTION via os.Stdout")
		os.NewFile(1, "fd1").WriteString("POLLUTION via fd 1\n")
		println("POLLUTION via println")
		return map[string]any{"wrote": 3}, nil
	case "hang":
		select {}
	case "hang-cooperative":
		<-ctx.Done()
		return nil, fail("OMEGA_CANCELLED", "runtime", "cancelled")
	case "crash":
		os.Exit(42)
	case "panic":
		panic("probe panic")
	case "allocate":
		block := make([]byte, params.Bytes)
		for i := 0; i < len(block); i += 4096 {
			block[i] = 1
		}
		var stats runtime.MemStats
		runtime.ReadMemStats(&stats)
		return map[string]any{"heapAlloc": stats.HeapAlloc, "held": len(block)}, nil
	}
	return nil, fail("OMEGA_BAD_REQUEST", "validation", "unknown stress action %q", params.Action)
}
