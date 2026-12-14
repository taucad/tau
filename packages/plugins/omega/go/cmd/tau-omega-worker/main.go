// tau-omega-worker is Tau's worker over Omega Core (GSL). It speaks the JSON-lines protocol every Tau native worker
// speaks (packages/core/native-process): a `ready` frame, then one response per request, on a stdout handle that is
// reserved before any Omega code runs.
//
// Two shapes build from this one package:
//
//   - compile (default, CGO_ENABLED=0): describe and compile. Pure Go; no Fidget, Manifold, OpenVDB or naga.
//   - full (-tags "omega_full omega_static netgo", cgo): adds bounds and mesh through Omega's evaluator.
//
// The ready frame names the shape and its methods, so the host never guesses.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"runtime"
	"runtime/debug"
	"sync"
)

// protocolVersion is the wire version of this worker. Bump it with src/omega.protocol.ts.
const protocolVersion = 1

// maxRequestBytes bounds one request line. Requests carry paths and numbers, never source text.
const maxRequestBytes = 1 << 20

type request struct {
	ProtocolVersion int             `json:"protocolVersion"`
	RequestID       string          `json:"requestId"`
	Method          string          `json:"method"`
	Params          json.RawMessage `json:"params"`
}

type location struct {
	FileName        string `json:"fileName"`
	StartLineNumber int    `json:"startLineNumber"`
	StartColumn     int    `json:"startColumn"`
	EndLineNumber   int    `json:"endLineNumber,omitempty"`
	EndColumn       int    `json:"endColumn,omitempty"`
}

// issue is one located problem, in the shape the TypeScript adapter maps to a KernelIssue.
type issue struct {
	Message  string    `json:"message"`
	Code     string    `json:"code"`
	Type     string    `json:"type"`     // syntax | compilation | runtime | kernel | validation
	Severity string    `json:"severity"` // error | warning | info
	Location *location `json:"location,omitempty"`
	Package  string    `json:"package,omitempty"`
}

// issuesError carries issues back to the protocol loop.
type issuesError struct{ issues []issue }

func (e *issuesError) Error() string {
	if len(e.issues) == 0 {
		return "no issues"
	}
	return e.issues[0].Message
}

func fail(code, kind, format string, args ...any) error {
	return &issuesError{issues: []issue{{Message: fmt.Sprintf(format, args...), Code: code, Type: kind, Severity: "error"}}}
}

// frames serialises every write to the reserved protocol handle.
type frames struct {
	mu  sync.Mutex
	out *bufio.Writer
}

func (f *frames) write(value any) {
	encoded, err := json.Marshal(value)
	if err != nil {
		encoded, _ = json.Marshal(map[string]any{"protocolVersion": protocolVersion, "type": "fatal", "message": err.Error()})
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.out.Write(encoded)
	f.out.WriteByte('\n')
	f.out.Flush()
}

type worker struct {
	workspace string
	artifacts string
	frames    *frames

	mu      sync.Mutex
	cancels map[string]context.CancelFunc
	// cancelled holds ids cancelled before their request reached the lane.
	cancelled map[string]bool
}

func main() {
	// Reserve the protocol handle first, then point the process's stdout at stderr: nothing Omega, the Go runtime or
	// (in the full shape) a C or Rust library prints can reach the JSON-lines stream. PicoGK's lesson, applied at fd level.
	protocol := reserveStdout()

	workspace := flag.String("workspace", "", "read-only mirror of the project")
	artifacts := flag.String("artifacts", "", "private writable directory")
	_ = flag.Int("parent-pid", 0, "the supervisor's pid (informational: the sandbox ends the worker with its parent)")
	flag.Parse()
	if *workspace == "" || *artifacts == "" {
		fmt.Fprintln(os.Stderr, "tau-omega-worker: --workspace and --artifacts are required")
		os.Exit(2)
	}

	w := &worker{
		workspace: *workspace,
		artifacts: *artifacts,
		frames:    &frames{out: bufio.NewWriterSize(protocol, 1<<16)},
		cancels:   map[string]context.CancelFunc{},
		cancelled: map[string]bool{},
	}
	w.frames.write(map[string]any{
		"protocolVersion": protocolVersion,
		"type":            "ready",
		"worker":          "tau-omega-worker",
		"shape":           shape,
		"methods":         methods(),
		"omega":           omegaModule(),
		"goVersion":       runtime.Version(),
		"platform":        runtime.GOOS + "/" + runtime.GOARCH,
	})

	// One lane, in request order: Omega's assembler is not documented as safe for concurrent use, and one lane is
	// what makes the assembly cache useful. The reader below never blocks on model work, so a cancel frame is seen
	// while a request runs.
	queue := make(chan request, 16)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for req := range queue {
			if req.Method == "shutdown" {
				w.respond(req.RequestID, map[string]any{"ok": true}, nil)
				return
			}
			ctx, cancel := context.WithCancel(context.Background())
			w.mu.Lock()
			pending := w.cancelled[req.RequestID]
			delete(w.cancelled, req.RequestID)
			w.cancels[req.RequestID] = cancel
			w.mu.Unlock()
			if pending {
				cancel()
			}
			result, err := w.dispatchSafely(ctx, req)
			w.mu.Lock()
			delete(w.cancels, req.RequestID)
			w.mu.Unlock()
			cancel()
			w.respond(req.RequestID, result, err)
		}
	}()

	reader := bufio.NewReaderSize(os.Stdin, 1<<16)
	for {
		line, err := readLine(reader)
		if len(bytes.TrimSpace(line)) > 0 {
			req := w.parse(line)
			if req.Method == "cancel" {
				// Out-of-band: names the request to stop; never answered.
				w.mu.Lock()
				if cancel, ok := w.cancels[req.RequestID]; ok {
					cancel()
				} else {
					w.cancelled[req.RequestID] = true
				}
				w.mu.Unlock()
			} else {
				queue <- req
				if req.Method == "shutdown" {
					break
				}
			}
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				fmt.Fprintln(os.Stderr, "tau-omega-worker: reading requests:", err)
			}
			break
		}
	}
	close(queue)
	<-done
}

// readLine reads one line of at most maxRequestBytes; a longer line is an error, not a truncated request.
func readLine(reader *bufio.Reader) ([]byte, error) {
	var line []byte
	for {
		chunk, err := reader.ReadSlice('\n')
		line = append(line, chunk...)
		if len(line) > maxRequestBytes {
			return nil, fmt.Errorf("a request exceeds %d bytes", maxRequestBytes)
		}
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		return line, err
	}
}

// parse reads one request frame. A frame the worker cannot answer (no id, wrong version) ends the generation:
// the supervisor treats an exit as a failed worker and starts a fresh one.
func (w *worker) parse(line []byte) request {
	var req request
	if err := json.Unmarshal(line, &req); err != nil || req.RequestID == "" || req.ProtocolVersion != protocolVersion {
		fmt.Fprintln(os.Stderr, "tau-omega-worker: a malformed or mismatched request frame; exiting")
		os.Exit(3)
	}
	return req
}

// dispatchSafely turns a panic inside Omega into an issue: one bad model must not end the warm worker.
func (w *worker) dispatchSafely(ctx context.Context, req request) (result any, err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			fmt.Fprintf(os.Stderr, "tau-omega-worker: panic in %s: %v\n%s", req.Method, recovered, debug.Stack())
			result, err = nil, fail("OMEGA_PANIC", "kernel", "Omega Core panicked in %s: %v", req.Method, recovered)
		}
	}()
	return w.dispatch(ctx, req)
}

func (w *worker) dispatch(ctx context.Context, req request) (any, error) {
	switch req.Method {
	case "describe":
		return w.describe(ctx, req.Params)
	case "compile":
		return w.compile(ctx, req.Params)
	case "bounds":
		return w.bounds(ctx, req.Params)
	case "mesh":
		return w.mesh(ctx, req.Params)
	case "stress":
		return w.stress(ctx, req.Params)
	default:
		return nil, fail("OMEGA_UNKNOWN_METHOD", "kernel", "unknown method %q; this worker serves %v", req.Method, methods())
	}
}

func (w *worker) respond(requestID string, result any, err error) {
	if err != nil {
		var reported *issuesError
		if !errors.As(err, &reported) {
			reported = &issuesError{issues: []issue{{Message: err.Error(), Code: "OMEGA_FAILED", Type: "kernel", Severity: "error"}}}
		}
		w.frames.write(map[string]any{
			"protocolVersion": protocolVersion,
			"requestId":       requestID,
			"error":           map[string]any{"issues": reported.issues},
		})
		return
	}
	w.frames.write(map[string]any{"protocolVersion": protocolVersion, "requestId": requestID, "result": result})
}

// omegaModule is the Omega Core module version the binary was built from, read from its build info.
func omegaModule() map[string]string {
	out := map[string]string{"path": omegaPath, "version": "unknown", "sum": ""}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return out
	}
	for _, dep := range info.Deps {
		if dep.Path != omegaPath {
			continue
		}
		out["version"], out["sum"] = dep.Version, dep.Sum
		if dep.Replace != nil {
			out["version"], out["sum"] = dep.Replace.Version, dep.Replace.Sum
			out["replacedBy"] = dep.Replace.Path
		}
	}
	// A vendored build records no sum and a replaced one no version: the prepare script links the pin in.
	if out["sum"] == "" {
		out["sum"] = pinnedSum
	}
	if pinnedCommit != "" {
		out["commit"] = pinnedCommit
	}
	return out
}

// Set with -ldflags -X by scripts/prepare-omega-worker.mts from omega-source.pin.json.
var (
	pinnedSum    string
	pinnedCommit string
)

const omegaPath = "github.com/Gradient-Control-Laboratories/omega-core"
