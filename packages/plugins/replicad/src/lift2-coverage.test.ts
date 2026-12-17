// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * Lift coverage lane 2 (brep-wgsl-field-rendering-blueprint, run 2026-12-17, lane lift-coverage-2): exact intersection trims, identity keys, kernel probe classification. Disposable, never merged.
 *
 * Every Replicad example runs through Tau's runtime (in-process transport, esbuild bundler) twice over:
 *  - traced (X1's full rewrite, parameters scalarised, the replicad boundary wrapped with object identity recorded) at
 *    the defaults: the operation trace plus the face table extracted from the returned shapes inside `main`'s wrapper;
 *  - untraced (X1's timing rewrite) at any parameter value: a fresh kernel table for verification.
 * The generic lifter (out/.../lift2/lifter.ts) turns the trace and the base table into a word program; verify.ts checks it.
 *
 * Run (from packages/plugins/replicad):
 *   LIFT2=1 LIFT_STAGES=survey npx vitest run src/lift2-coverage.test.ts --typecheck.enabled=false
 * LIFT_ONLY=<a,b> limits the examples.
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'vitest';
import { esbuildBundler } from '@taucad/esbuild';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import * as replicad from 'replicad';
import { replicadKernel } from '#replicad.kernel.js';
import { normalizeRenderShapes } from '#utils/render-output.js';
import * as X from '../../../../out/research/brep-wgsl-field-rendering-blueprint/lift2/x1/scalar.ts';
import { transformSource } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/lift2/x1/transform.ts';
import { encodeTable } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/lift2/s6/face-table.ts';
import type { PartInput } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/lift2/s6/face-table.ts';
import { extractPart, classifyProbes } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/lift2/s6/occt-extractor.ts';
import { snapshotTrace } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/lift2/trace-snapshot.ts';
import type { LTrace } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/lift2/trace-snapshot.ts';
import { runStages } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/lift2/stages.ts';

const root = join(import.meta.dirname, '../../../..');
const liftDir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/lift2');
const exampleRoot = join(root, 'libs/tau-examples/src/kernels/replicad');
const stages = (process.env['LIFT_STAGES'] ?? 'survey').split(',');
const only = process.env['LIFT_ONLY']?.split(',').filter(Boolean);
for (const d of ['results', 'tables', 'png', 'traces']) mkdirSync(join(liftDir, d), { recursive: true });

// ------------------------------------------------------------------------------------------------ files (X1's layout)
const textExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.json', '.svg', '.txt', '.md', '.css']);
const codeExtensions = new Set(['.ts', '.tsx', '.js', '.mjs']);
const files: Record<string, string | Uint8Array<ArrayBuffer>> = {};
const walk = (dir: string): void => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      walk(path);
      continue;
    }
    if (name.endsWith('.webp') || name.endsWith('.png')) continue;
    const rel = relative(exampleRoot, path);
    const dot = name.lastIndexOf('.');
    const ext = dot === -1 ? '' : name.slice(dot);
    if (!textExtensions.has(ext)) {
      const bytes = new Uint8Array(readFileSync(path));
      files[`u/${rel}`] = bytes;
      files[`t/${rel}`] = bytes;
      continue;
    }
    const text = readFileSync(path, 'utf8');
    if (!codeExtensions.has(ext) || name.endsWith('.test.ts') || name.endsWith('.geospec.ts')) {
      files[`u/${rel}`] = text;
      files[`t/${rel}`] = text;
      continue;
    }
    const isEntry = name === 'main.ts' && rel.split('/').length === 2;
    files[`u/${rel}`] = transformSource(text, rel, 'timing', isEntry, []).code;
    files[`t/${rel}`] = transformSource(text, rel, 'full', isEntry, X.sites).code;
  }
};
walk(exampleRoot);
const allExamples = readdirSync(exampleRoot)
  .filter((name) => statSync(join(exampleRoot, name)).isDirectory() && existsSync(join(exampleRoot, name, 'main.ts')))
  .sort();
const examples = allExamples.filter((e) => !only || only.includes(e));

// ------------------------------------------------------------------------------------------------ extraction in main's wrapper
type Extracted = { parts: PartInput[]; bytes: Uint8Array; extractMs: number; error?: string; names: string[] };
let pending: Extracted | undefined;
/** LIFT2: set by the verify stage before an untraced run: given the extracted parts, the probe points to classify against the kernel's own faces. */
export const probeHook: { fn?: (parts: PartInput[]) => Array<{ part: number; face: number; pts: number[] }>; out?: any } = {};
let wantExtract = true;
X.setFingerprint((result: unknown) => {
  if (!wantExtract) return undefined;
  const t0 = performance.now();
  try {
    const oc = (replicad as any).getOC();
    const r: any = result;
    const input = r && !Array.isArray(r) && !r.wrapped && Array.isArray(r.shapes) ? r.shapes : r;
    const shapes = normalizeRenderShapes(input as any).filter((s) => s.shape && typeof (s.shape as { mesh?: unknown }).mesh === 'function');
    const parts: PartInput[] = [];
    const names: string[] = [];
    const faceShapes: any[][] = [];
    shapes.forEach((s, i) => {
      const name = `${i}:${s.name ?? 'Shape'}`;
      names.push(name);
      const { part } = extractPart(oc, (s.shape as { wrapped: unknown }).wrapped, { name, colour: [0.55, 0.6, 0.65], linearTolerance: 0.05, angularToleranceRad: 0.2, keepFaces: (fs: any[]) => faceShapes.push(fs) });
      parts.push(part);
      // identity of the returned shape (for the lifter: which traced object each part is)
      (part as any).objectId = X.idOf(s.shape as object);
    });
    probeHook.out = undefined;
    try {
      if (probeHook.fn) {
        const req = probeHook.fn(parts);
        const t1 = performance.now();
        const res = req.map((q) => ({ ...q, ...classifyProbes(oc, faceShapes[q.part] ?? [], [{ face: q.face, pts: q.pts }])[0]! }));
        probeHook.out = { res, ms: performance.now() - t1 };
      }
    } finally {
      for (const fs of faceShapes) for (const f of fs) f.delete();
    }
    const enc = encodeTable({ build: {}, tolerance: 0, parts });
    pending = { parts, bytes: enc.bytes, extractMs: performance.now() - t0, names };
  } catch (error) {
    pending = { parts: [], bytes: new Uint8Array(), extractMs: performance.now() - t0, error: String(error).slice(0, 500), names: [] };
  }
  return undefined;
});

X.install();
const client = createRuntimeClient({
  transport: inProcessTransport({
    runtime: defineRuntime({ kernels: [replicadKernel({ wasm: 'single', computeReuse: false })], bundlers: [esbuildBundler()] }),
    fileSystem: fromMemoryFs(files),
    compute: { mode: 'memory' },
  }),
});

export type RunOut = { ok: boolean; issues?: string; ms: number; extracted?: Extracted; trace?: LTrace };
const counters = { kernelRuns: 0 };
/** One evaluation of an example. traced: X1 full rewrite with the boundary wrapped and identity recorded. */
const runExample = async (example: string, traced: boolean, parameters?: Record<string, unknown>): Promise<RunOut> => {
  pending = undefined;
  wantExtract = true;
  X.resetState();
  X.resetObjects();
  X.state.enabled = traced;
  X.state.resolve = traced;
  if (traced) X.wrapClasses(replicad);
  counters.kernelRuns += 1;
  const t0 = performance.now();
  let ok = false;
  let issues: string | undefined;
  try {
    const document = client.open({ source: { path: `${traced ? 't' : 'u'}/${example}/main.ts` }, ...(parameters ? { parameters } : {}), watch: false });
    try {
      const outcome = (await document.evaluation()) as any;
      ok = Boolean(outcome?.evaluation?.success);
      if (!ok) issues = JSON.stringify(outcome?.evaluation?.issues ?? outcome)?.slice(0, 2000);
    } catch (error) {
      issues = String(error).slice(0, 2000);
    } finally {
      document.close();
    }
  } finally {
    if (traced) X.unwrapAll();
    X.state.enabled = false;
    X.state.resolve = false;
  }
  const ms = performance.now() - t0;
  const extracted = pending;
  const trace = traced ? snapshotTrace(X, example) : undefined;
  X.resetObjects();
  return { ok: ok && !!extracted && !extracted.error, issues: issues ?? extracted?.error ?? (extracted ? undefined : 'main wrapper never ran (no extraction)'), ms, extracted, trace };
};

describe.runIf(process.env['LIFT2'] === '1')('lift coverage', () => {
  it('stages', async () => {
    await runStages({ stages, examples, liftDir, runExample, counters, exampleRoot, probeHook });
  }, 24 * 3600_000);
});
