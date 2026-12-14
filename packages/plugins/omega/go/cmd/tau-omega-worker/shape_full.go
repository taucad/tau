//go:build omega_full

package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Gradient-Control-Laboratories/omega-core/assembler"
	"github.com/Gradient-Control-Laboratories/omega-core/eval"
)

// shape names the binary shape in the ready frame.
const shape = "full"

func methods() []string {
	return append([]string{"describe", "compile", "bounds", "mesh"}, probeMethods()...)
}

type evalParams struct {
	EntryPath string `json:"entryPath"`
	// Values are slider values by authored name; they become GSL defs ("name = value;").
	Values map[string]float64 `json:"values"`
	// Subdivision is the mesher's octree depth (mesh only); 0 takes Omega's default.
	Subdivision int `json:"subdivision"`
	// Algorithm is "mdc-repair", "mdc" or "marching-cubes" (mesh only).
	Algorithm string `json:"algorithm"`
	// Region is the box searched, [x0, y0, z0, x1, y1, z1] in mm (bounds only); zero takes Omega's default.
	Region [6]float64 `json:"region"`
	// BudgetMs bounds the search (bounds only); zero takes 5000.
	BudgetMs int `json:"budget"`
	// DeclaredOnly answers only a declared or derived box, which costs milliseconds (bounds only).
	DeclaredOnly bool `json:"declaredOnly"`
}

var evaluators struct {
	sync.Mutex
	byDir map[string]*eval.Evaluator
}

// evaluator is one Omega evaluator per document directory, as `gsl eval --stdio` keeps one per source-path set.
func (w *worker) evaluator(dir string) *eval.Evaluator {
	evaluators.Lock()
	defer evaluators.Unlock()
	if evaluators.byDir == nil {
		evaluators.byDir = map[string]*eval.Evaluator{}
	}
	if existing, ok := evaluators.byDir[dir]; ok {
		return existing
	}
	created := eval.New(nil, nil, assembler.WithSourcePaths(dir, w.workspace))
	created.LoadMeshesFrom(dir, w.workspace)
	created.CacheQueries(64)
	evaluators.byDir[dir] = created
	return created
}

// defsOf renders slider values as GSL statements in a stable order.
func defsOf(values map[string]float64) (string, error) {
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	sort.Strings(names)
	var defs strings.Builder
	for _, name := range names {
		value := values[name]
		if math.IsNaN(value) || math.IsInf(value, 0) {
			return "", fail("OMEGA_BAD_REQUEST", "validation", "value of %s is not finite", name)
		}
		for _, r := range name {
			if !(r == '_' || ('0' <= r && r <= '9') || ('a' <= r && r <= 'z') || ('A' <= r && r <= 'Z')) {
				return "", fail("OMEGA_BAD_REQUEST", "validation", "%q is not a GSL name", name)
			}
		}
		fmt.Fprintf(&defs, "%s = %s;\n", name, strconv.FormatFloat(value, 'g', -1, 64))
	}
	return defs.String(), nil
}

func (w *worker) prepare(raw json.RawMessage, method string) (*document, *evalParams, string, error) {
	var params evalParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, nil, "", fail("OMEGA_BAD_REQUEST", "validation", "%s: %v", method, err)
	}
	doc, err := w.read(params.EntryPath)
	if err != nil {
		return nil, nil, "", err
	}
	defs, err := defsOf(params.Values)
	if err != nil {
		return nil, nil, "", err
	}
	return doc, &params, defs, nil
}

// bounds answers the tightest box Omega can state for the document, and says how it was found:
//
//	declared  the document wrote name.box = [lo, hi]                      (taken on trust)
//	derived   the analysis carried a box through the operations           (sound)
//	proven    interval arithmetic enclosed the solid inside the region    (sound, within the region searched)
//	fit       a sampled fit on a grid, no proof within the budget         (can miss what is thinner than a cell)
//
// The search is bounded by budgetMs: Omega's own bounds op has no time limit and took 105 s on the largest test
// model, so the context carries a deadline and a model that needs longer is answered with an issue.
func (w *worker) bounds(ctx context.Context, raw json.RawMessage) (any, error) {
	doc, params, defs, err := w.prepare(raw, "bounds")
	if err != nil {
		return nil, err
	}
	evaluator := w.evaluator(doc.dir)
	exprs := eval.TopLevelReturnExprs(doc.text)
	if len(exprs) == 0 {
		return nil, fail("OMEGA_NO_RETURN", "compilation", "the document returns no geometry")
	}
	start := time.Now()
	if box, ok, boxErr := evaluator.ReturnBox(ctx, nil, doc.text, defs, exprs); boxErr != nil {
		return nil, &issuesError{issues: issuesFromError(doc, boxErr)}
	} else if ok {
		how := "derived"
		if _, declared := eval.DeclaredReturnBox(doc.text); declared && defs == "" {
			how = "declared"
		}
		return map[string]any{"min": box[0:3], "max": box[3:6], "source": how, "ms": ms(time.Since(start))}, nil
	}
	if params.DeclaredOnly {
		return nil, fail("OMEGA_NO_BOUNDS", "kernel", "the document declares no box and its analysis derives none")
	}
	expr := exprs[0]
	if len(exprs) > 1 {
		expr = "min(" + strings.Join(exprs, ", ") + ")"
	}
	budget := time.Duration(params.BudgetMs) * time.Millisecond
	if budget <= 0 {
		budget = 5 * time.Second
	}
	bounded, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	type answer struct {
		result *eval.EncloseResult
		err    error
	}
	// Omega checks the context between phases, not inside its grid scan, so the search runs beside a timer and an
	// overrun is answered on time; the stray search ends at its next check.
	finished := make(chan answer, 1)
	go func() {
		result, err := evaluator.Enclose(bounded, nil, doc.text, defs, expr, params.Region, 0)
		finished <- answer{result, err}
	}()
	var got answer
	select {
	case got = <-finished:
	case <-bounded.Done():
		if ctx.Err() != nil {
			return nil, fail("OMEGA_CANCELLED", "runtime", "cancelled")
		}
		return nil, fail("OMEGA_BOUNDS_BUDGET", "kernel", "Omega found no box within %d ms", budget.Milliseconds())
	}
	if got.err != nil {
		return nil, &issuesError{issues: issuesFromError(doc, got.err)}
	}
	fit := got.result
	if !fit.Found {
		return nil, fail("OMEGA_NO_BOUNDS", "kernel", "Omega found no solid inside the search region")
	}
	how := "fit"
	if fit.Proven {
		how = "proven"
	}
	return map[string]any{
		"min": fit.BboxMin[:], "max": fit.BboxMax[:], "source": how, "reason": fit.Reason,
		"cellSize": fit.CellSize[:], "evals": fit.Evals, "ms": ms(time.Since(start)),
	}, nil
}

// mesh writes one binary glTF into the private artifact directory and answers its descriptor.
func (w *worker) mesh(ctx context.Context, raw json.RawMessage) (any, error) {
	doc, params, defs, err := w.prepare(raw, "mesh")
	if err != nil {
		return nil, err
	}
	evaluator := w.evaluator(doc.dir)
	file, err := os.CreateTemp(w.artifacts, "omega-*.glb")
	if err != nil {
		return nil, fail("OMEGA_ARTIFACT", "kernel", "cannot create an artifact: %v", err)
	}
	defer file.Close()
	digest := sha256.New()
	start := time.Now()
	result, err := evaluator.Mesh(ctx, nil, doc.text, defs, io.MultiWriter(file, digest), eval.MeshOptions{
		Subdivision: params.Subdivision,
		Algorithm:   params.Algorithm,
	})
	if err != nil {
		os.Remove(file.Name())
		return nil, &issuesError{issues: issuesFromError(doc, err)}
	}
	info, err := file.Stat()
	if err != nil {
		return nil, fail("OMEGA_ARTIFACT", "kernel", "cannot stat the artifact: %v", err)
	}
	bodies := make([]map[string]any, 0, len(result.Bodies))
	for _, body := range result.Bodies {
		bodies = append(bodies, map[string]any{
			"name": body.Name, "index": body.Index, "vertices": body.Vertices, "triangles": body.Triangles,
			"openEdges": body.OpenEdges, "nonManifoldEdges": body.NonManifoldEdges, "volumeMm3": body.VolumeMm3,
		})
	}
	return map[string]any{
		"artifactPath": filepath.Clean(file.Name()),
		"byteLength":   info.Size(),
		"sha256":       hex.EncodeToString(digest.Sum(nil)),
		"region":       result.Region[:],
		"bodies":       bodies,
		"ms":           ms(time.Since(start)),
	}, nil
}
