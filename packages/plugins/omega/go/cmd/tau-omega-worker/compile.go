package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Gradient-Control-Laboratories/omega-core/assembler"
	"github.com/Gradient-Control-Laboratories/omega-core/assembler/slider"
	"github.com/Gradient-Control-Laboratories/omega-core/assembler/ui"
	"github.com/Gradient-Control-Laboratories/omega-core/backend/wgsl"
	"github.com/Gradient-Control-Laboratories/omega-core/program"
	"runtime"
	"runtime/debug"
)

type entryParams struct {
	EntryPath string `json:"entryPath"`
	// Gradient asks for the analytic gradient (gsl_gradField). It multiplies module size and compile time.
	Gradient bool `json:"gradient"`
}

type argument struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type timings struct {
	ReadMs     float64 `json:"read"`
	AssembleMs float64 `json:"assemble"`
	EmitMs     float64 `json:"emit"`
	CacheHit   bool    `json:"cacheHit"`
}

type gradientNote struct {
	Return int    `json:"return"`
	Reason string `json:"reason"`
}

// description is what `describe` answers: everything the host needs for the parameter panel, with no WGSL.
type description struct {
	Source      string              `json:"source"`
	SourceHash  string              `json:"sourceHash"`
	Sliders     []slider.SliderInfo `json:"sliders"`
	UIControls  []ui.Control        `json:"uiControls"`
	Scene       *sceneInfo          `json:"scene,omitempty"`
	UsesTime    bool                `json:"usesTime"`
	Diagnostics []issue             `json:"diagnostics"`
	Timings     timings             `json:"timings"`
}

// compilation is what `compile` answers: Omega's raw module plus the metadata the adapter wraps it with.
type compilation struct {
	description
	Gradient       bool                 `json:"gradient"`
	WGSL           string               `json:"wgsl"`
	Args           []argument           `json:"args"`
	ShapeCount     int                  `json:"shapeCount"`
	ShapeNames     []string             `json:"shapeNames"`
	Parts          []wgsl.Part          `json:"parts"`
	MeshSdfSlots   []wgsl.MeshSdfSlot   `json:"meshSdfSlots"`
	SpinodoidSlots []wgsl.SpinodoidSlot `json:"spinodoidSlots"`
	GradientNotes  []gradientNote       `json:"gradientNotes"`
}

type sceneInfo struct {
	Size float64 `json:"size"`
	Grid float64 `json:"grid"`
}

var sdShapeSignature = regexp.MustCompile(`\bfn sdShape\(p: vec3<f32>, time: f32([^)]*)\) -> gsl_shape\b`)

func ms(d time.Duration) float64 { return float64(d.Microseconds()) / 1000 }

// document is one entry file read from the workspace mirror.
type document struct {
	name string // workspace-relative POSIX path, as the host named it
	dir  string // absolute directory of the entry
	text string
	hash string
}

// read resolves entryPath inside the workspace and reads it. The sandbox already confines the worker; the check
// here keeps the error a located issue instead of an EACCES.
func (w *worker) read(entryPath string) (*document, error) {
	if entryPath == "" {
		return nil, fail("OMEGA_BAD_REQUEST", "validation", "entryPath is required")
	}
	clean := filepath.Clean(filepath.Join(w.workspace, filepath.FromSlash(strings.TrimPrefix(entryPath, "/"))))
	root := filepath.Clean(w.workspace)
	if clean != root && !strings.HasPrefix(clean, root+string(filepath.Separator)) {
		return nil, fail("OMEGA_BAD_REQUEST", "validation", "entryPath %q is outside the workspace", entryPath)
	}
	data, err := os.ReadFile(clean)
	if err != nil {
		return nil, fail("OMEGA_SOURCE_UNREADABLE", "kernel", "cannot read %s: %v", entryPath, errors.Unwrap(err))
	}
	sum := sha256.Sum256(data)
	return &document{
		name: filepath.ToSlash(strings.TrimPrefix(entryPath, "/")),
		dir:  filepath.Dir(clean),
		text: string(data),
		hash: hex.EncodeToString(sum[:]),
	}, nil
}

// assembled is one cached assembly. Assembling dominates a compile (0.2 to 0.8 s); describe and compile of the same
// bytes share it.
type assembled struct {
	key    string
	result *assembler.Result
	err    error
	took   time.Duration
}

var assemblyCache struct {
	sync.Mutex
	entries []*assembled
}

const assemblyCacheSize = 4

func (w *worker) assemble(doc *document, gradient bool) (*assembled, bool) {
	// The key is the entry's bytes, not its path: imports resolve against the workspace, whose other files the host
	// names through the mirror revision it restarts the cache with (see the `revision` note in omega.kernel.ts).
	key := doc.hash + "|" + doc.dir + "|" + strconv.FormatBool(gradient)
	assemblyCache.Lock()
	for _, entry := range assemblyCache.entries {
		if entry.key == key {
			assemblyCache.Unlock()
			return entry, true
		}
	}
	assemblyCache.Unlock()

	options := []assembler.Option{assembler.WithExtractUI(), assembler.WithSourcePaths(doc.dir, w.workspace)}
	if gradient {
		options = append(options, assembler.WithAnalyticGradient())
	}
	start := time.Now()
	result, err := assembler.Assemble([]string{doc.text}, options...)
	entry := &assembled{key: key, result: result, err: err, took: time.Since(start)}

	assemblyCache.Lock()
	assemblyCache.entries = append(assemblyCache.entries, entry)
	if len(assemblyCache.entries) > assemblyCacheSize {
		assemblyCache.entries = assemblyCache.entries[1:]
	}
	assemblyCache.Unlock()
	return entry, false
}

// resetAssemblyCache drops every cached assembly; the host calls it (params.revision changed) when any workspace file
// other than the entry may have changed.
var lastRevision struct {
	sync.Mutex
	value string
}

func noteRevision(raw json.RawMessage) {
	var probe struct {
		Revision string `json:"revision"`
	}
	_ = json.Unmarshal(raw, &probe)
	lastRevision.Lock()
	defer lastRevision.Unlock()
	if probe.Revision != lastRevision.value {
		lastRevision.value = probe.Revision
		assemblyCache.Lock()
		assemblyCache.entries = nil
		assemblyCache.Unlock()
		releaseMemory()
	}
}

// releaseThreshold is the retained heap above which a cache reset hands freed memory back to the operating system.
const releaseThreshold = 128 << 20

// releaseMemory returns freed heap to the operating system once the worker retains more than releaseThreshold: a
// large model's assembly (the sandworm with analytic gradients peaks above 300 MB resident) otherwise stays resident
// for the life of the session, because the Go runtime returns memory lazily.
func releaseMemory() {
	var stats runtime.MemStats
	runtime.ReadMemStats(&stats)
	if stats.HeapSys-stats.HeapReleased > releaseThreshold {
		go debug.FreeOSMemory()
	}
}

func (w *worker) describe(_ context.Context, raw json.RawMessage) (any, error) {
	var params entryParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, fail("OMEGA_BAD_REQUEST", "validation", "describe: %v", err)
	}
	noteRevision(raw)
	start := time.Now()
	doc, err := w.read(params.EntryPath)
	if err != nil {
		return nil, err
	}
	read := time.Since(start)
	entry, hit := w.assemble(doc, false)
	if entry.err != nil {
		return nil, &issuesError{issues: issuesFromError(doc, entry.err)}
	}
	return describeResult(doc, entry, read, hit), nil
}

func describeResult(doc *document, entry *assembled, read time.Duration, hit bool) description {
	result := entry.result
	out := description{
		Source:      doc.name,
		SourceHash:  doc.hash,
		Sliders:     result.Sliders,
		UIControls:  result.UIControls,
		UsesTime:    result.UsesTime,
		Diagnostics: issuesFromDiagnostics(doc, result.Diagnostics),
		Timings:     timings{ReadMs: ms(read), AssembleMs: ms(entry.took), CacheHit: hit},
	}
	if out.Sliders == nil {
		out.Sliders = []slider.SliderInfo{}
	}
	if out.UIControls == nil {
		out.UIControls = []ui.Control{}
	}
	if result.Scene != nil {
		out.Scene = &sceneInfo{Size: result.Scene.GetSize(), Grid: result.Scene.GetGrid()}
	}
	return out
}

func (w *worker) compile(_ context.Context, raw json.RawMessage) (any, error) {
	var params entryParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, fail("OMEGA_BAD_REQUEST", "validation", "compile: %v", err)
	}
	noteRevision(raw)
	start := time.Now()
	doc, err := w.read(params.EntryPath)
	if err != nil {
		return nil, err
	}
	read := time.Since(start)
	entry, hit := w.assemble(doc, params.Gradient)
	if entry.err != nil {
		return nil, &issuesError{issues: issuesFromError(doc, entry.err)}
	}
	if len(entry.result.Program.Returns()) == 0 {
		return nil, &issuesError{issues: []issue{{
			Message:  "the document returns no geometry: end it with `return <shape>;`",
			Code:     "OMEGA_NO_RETURN",
			Type:     "compilation",
			Severity: "error",
			Location: &location{FileName: doc.name, StartLineNumber: max(1, strings.Count(doc.text, "\n")), StartColumn: 1},
		}}}
	}
	emitStart := time.Now()
	rendered, err := wgsl.Render(doc.text, entry.result.Program)
	if err != nil {
		return nil, &issuesError{issues: issuesFromError(doc, err)}
	}
	out := compilation{
		description:    describeResult(doc, entry, read, hit),
		Gradient:       params.Gradient,
		WGSL:           rendered.WGSL,
		Args:           []argument{},
		ShapeCount:     rendered.ShapeCount,
		ShapeNames:     rendered.ShapeNames,
		Parts:          rendered.Parts,
		MeshSdfSlots:   rendered.MeshSdfSlots,
		SpinodoidSlots: rendered.SpinodoidSlots,
		GradientNotes:  []gradientNote{},
	}
	out.Timings.EmitMs = ms(time.Since(emitStart))
	for _, note := range entry.result.GradientNotes {
		out.GradientNotes = append(out.GradientNotes, gradientNote{Return: note.Return + 1, Reason: note.Reason})
	}
	if out.ShapeNames == nil {
		out.ShapeNames = []string{}
	}
	if out.Parts == nil {
		out.Parts = []wgsl.Part{}
	}
	if out.MeshSdfSlots == nil {
		out.MeshSdfSlots = []wgsl.MeshSdfSlot{}
	}
	if out.SpinodoidSlots == nil {
		out.SpinodoidSlots = []wgsl.SpinodoidSlot{}
	}
	// Omega has no API for sdShape's argument list; the emitted signature is the only place it is written.
	signature := sdShapeSignature.FindStringSubmatch(rendered.WGSL)
	if signature == nil {
		return nil, fail("OMEGA_NO_SDSHAPE", "kernel", "the emitted module has no sdShape(p, time, ...): the pinned Omega Core changed its output shape")
	}
	for _, part := range strings.Split(signature[1], ",") {
		name, kind, found := strings.Cut(strings.TrimSpace(part), ":")
		if !found {
			continue
		}
		out.Args = append(out.Args, argument{Name: strings.TrimSpace(name), Type: strings.TrimSpace(kind)})
	}
	return out, nil
}

// ---- diagnostics -------------------------------------------------------------------------------------------------

var locatedText = regexp.MustCompile(`(?m)(?:^|\s)(\d+):(\d+): `)

// issuesFromError flattens an Omega error tree into located issues.
//
// Omega's own flattening (internal/compile.UnwrapProgramErrors over internal/build.ErrorWithLoc) is internal to its
// module, so a program outside it sees three shapes: *program.Error (exported), an unexported located error whose
// only reachable handle is its `Loc` field through reflection, and plain text carrying "L:C: ". All three are read
// here, in that order.
func issuesFromError(doc *document, err error) []issue {
	var out []issue
	var walk func(error)
	walk = func(e error) {
		if e == nil {
			return
		}
		if joined, ok := e.(interface{ Unwrap() []error }); ok {
			for _, child := range joined.Unwrap() {
				walk(child)
			}
			return
		}
		out = append(out, issueFromLeaf(doc, e))
	}
	walk(err)
	if len(out) == 0 {
		out = append(out, issue{Message: err.Error(), Code: "OMEGA_COMPILE_ERROR", Type: "compilation", Severity: "error"})
	}
	return out
}

func issueFromLeaf(doc *document, err error) issue {
	text := err.Error()
	kind, code := "compilation", "OMEGA_COMPILE_ERROR"
	if strings.Contains(text, "parsing ") || strings.Contains(text, "unexpected token") {
		kind, code = "syntax", "OMEGA_SYNTAX_ERROR"
	}
	result := issue{Message: text, Code: code, Type: kind, Severity: "error"}

	var located *program.Error
	if errors.As(err, &located) && located != nil {
		result.Message = located.Message
		result.Package = located.PackagePath
		result.Location = spanOf(doc, located.FilePath, located.PackagePath, located.LineNum, located.Column, located.Length)
		return result
	}
	for current := err; current != nil; current = errors.Unwrap(current) {
		if line, column, pkg, ok := reflectedLocation(current); ok {
			result.Package = pkg
			result.Location = spanOf(doc, "", pkg, line, column, 0)
			result.Message = stripLocation(text)
			return result
		}
	}
	if match := locatedText.FindStringSubmatch(text); match != nil {
		line, _ := strconv.Atoi(match[1])
		column, _ := strconv.Atoi(match[2])
		result.Location = spanOf(doc, "", "", line, column, 0)
		result.Message = stripLocation(text)
	}
	return result
}

// reflectedLocation reads `Loc.Line` / `Loc.Column` (and `PkgPath`) off an error value whose type Go will not let
// this module name.
func reflectedLocation(err error) (line, column int, pkg string, ok bool) {
	value := reflect.ValueOf(err)
	for value.Kind() == reflect.Pointer || value.Kind() == reflect.Interface {
		if value.IsNil() {
			return 0, 0, "", false
		}
		value = value.Elem()
	}
	if value.Kind() != reflect.Struct {
		return 0, 0, "", false
	}
	loc := value.FieldByName("Loc")
	if !loc.IsValid() || loc.Kind() != reflect.Pointer || loc.IsNil() {
		return 0, 0, "", false
	}
	source, isLocation := loc.Interface().(*program.Location)
	if !isLocation || source.GetLine() <= 0 {
		return 0, 0, "", false
	}
	if path := value.FieldByName("PkgPath"); path.IsValid() && path.Kind() == reflect.String {
		pkg = path.String()
	}
	return int(source.GetLine()), int(source.GetColumn()), pkg, true
}

// stripLocation turns "assembling program: 2:8: undefined identifier: y" into "undefined identifier: y", and drops the
// echoed source line and caret a parse error carries.
func stripLocation(text string) string {
	if index := locatedText.FindStringIndex(text); index != nil {
		text = text[index[1]:]
	}
	return strings.TrimSpace(text)
}

func spanOf(doc *document, file, pkg string, line, column, length int) *location {
	if line <= 0 {
		return nil
	}
	name := doc.name
	if file != "" && pkg != "" {
		name = pkg + "/" + file
	} else if file != "" {
		name = file
	}
	if column <= 0 {
		column = 1
	}
	out := &location{FileName: name, StartLineNumber: line, StartColumn: column}
	if length <= 1 && name == doc.name {
		length = tokenWidth(lineOf(doc.text, line), column)
	}
	if length > 0 {
		out.EndLineNumber, out.EndColumn = line, column+length
	}
	return out
}

func lineOf(text string, line int) string {
	lines := strings.Split(text, "\n")
	if line >= 1 && line <= len(lines) {
		return lines[line-1]
	}
	return ""
}

// tokenWidth underlines the word or number that starts at column, else one character (after Omega's own rule).
func tokenWidth(line string, column int) int {
	isWord := func(b byte) bool {
		return b == '_' || ('0' <= b && b <= '9') || ('a' <= b && b <= 'z') || ('A' <= b && b <= 'Z')
	}
	start := column - 1
	if start < 0 || start >= len(line) || !isWord(line[start]) {
		return 1
	}
	end := start
	for end < len(line) && (isWord(line[end]) || line[end] == '.') {
		end++
	}
	return end - start
}

func issuesFromDiagnostics(doc *document, diagnostics []program.Diagnostic) []issue {
	out := []issue{}
	for _, diagnostic := range diagnostics {
		out = append(out, issue{
			Message:  diagnostic.Message,
			Code:     "OMEGA_DIAGNOSTIC",
			Type:     "compilation",
			Severity: diagnostic.Severity.String(),
			Package:  diagnostic.PackagePath,
			Location: spanOf(doc, diagnostic.FilePath, diagnostic.PackagePath, diagnostic.LineNum, diagnostic.Column, diagnostic.Length),
		})
	}
	return out
}
