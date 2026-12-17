// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * rt-booleans lane (brep-wgsl-field-rendering-blueprint, run 2026-12-17-rt-booleans): render-time booleans. A copy of the
 * lift3 harness whose extraction yields the boolean operands (leaves of the boolean tree, captured in the traced run) as
 * the table's parts, so that lifting and verification run on operands. Disposable, never merged.
 * RTBOOL=1 enables it; RTBOOL_FINAL=0 extracts the final (kernel) shape as the parts instead (pass-three behaviour).
 *
 * Every Replicad example runs through Tau's runtime (in-process transport, esbuild bundler) twice over:
 *  - traced (X1's full rewrite, parameters scalarised, the replicad boundary wrapped with object identity recorded) at
 *    the defaults: the operation trace plus the face table extracted from the returned shapes inside `main`'s wrapper;
 *  - untraced (X1's timing rewrite) at any parameter value: a fresh kernel table for verification.
 * The generic lifter (out/.../rtbool/lifter.ts) turns the trace and the base table into a word program; verify.ts checks it.
 *
 * Run (from packages/plugins/replicad):
 *   RTBOOL=1 LIFT_STAGES=survey npx vitest run src/rtbool-coverage.test.ts --typecheck.enabled=false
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
import * as X from '../../../../out/research/brep-wgsl-field-rendering-blueprint/rtbool/x1/scalar.ts';
import { transformSource } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/rtbool/x1/transform.ts';
import { encodeTable } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/rtbool/s6/face-table.ts';
import type { PartInput } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/rtbool/s6/face-table.ts';
import { extractPart, classifyProbes } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/rtbool/s6/occt-extractor.ts';
import { snapshotTrace } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/rtbool/trace-snapshot.ts';
import type { LTrace } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/rtbool/trace-snapshot.ts';
import { runStages } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/rtbool/stages.ts';
import { captureOperands, treeSig } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/rtbool/operands.ts';

const root = join(import.meta.dirname, '../../../..');
const liftDir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/rtbool');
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
const examples = only ? only.filter((e) => allExamples.includes(e.split('@')[0]!)) : allExamples;

// ------------------------------------------------------------------------------------------------ extraction in main's wrapper
type Extracted = { parts: PartInput[]; bytes: Uint8Array; extractMs: number; error?: string; names: string[]; tree?: any; treeSig?: string; final?: { parts: PartInput[]; bytes: Uint8Array; names: string[] }; query?: any };
let pending: Extracted | undefined;
/** LIFT2: set by the verify stage before an untraced run: given the extracted parts, the probe points to classify against the kernel's own faces. */
export const probeHook: { fn?: (parts: PartInput[]) => Array<{ part: number; face: number; pts: number[] }>; out?: any } = {};
/** rtbool: kernel queries against the final shapes (live): fn(oc, finalWrapped[]) -> any. wantFinal: also extract the final table. */
export const queryHook: { fn?: (oc: any, finals: any[]) => any; wantFinal?: boolean } = {};
const operandMode = process.env['RTBOOL_FINAL'] !== '1';
let wantExtract = true;
const extractShapes = (oc: any, list: Array<{ name: string; wrapped: any; id?: number }>, faceShapes: any[][]) => {
  const parts: PartInput[] = [];
  for (const s of list) {
    const { part } = extractPart(oc, s.wrapped, { name: s.name, colour: [0.55, 0.6, 0.65], linearTolerance: 0.05, angularToleranceRad: 0.2, keepFaces: (fs: any[]) => faceShapes.push(fs) });
    if (s.id !== undefined) (part as any).objectId = s.id;
    parts.push(part);
  }
  return parts;
};
X.setFingerprint((result: unknown) => {
  if (!wantExtract) return undefined;
  const t0 = performance.now();
  const faceShapes: any[][] = [];
  try {
    const oc = (replicad as any).getOC();
    const r: any = result;
    const input = r && !Array.isArray(r) && !r.wrapped && Array.isArray(r.shapes) ? r.shapes : r;
    const shapes = normalizeRenderShapes(input as any).filter((s) => s.shape && typeof (s.shape as { mesh?: unknown }).mesh === 'function');
    const finalList = shapes.map((s, i) => ({ name: `${i}:${s.name ?? 'Shape'}`, wrapped: (s.shape as { wrapped: unknown }).wrapped, id: X.idOf(s.shape as object) }));
    let parts: PartInput[];
    let names: string[];
    let tree: any;
    let tsig: string | undefined;
    let final: Extracted['final'];
    if (operandMode) {
      const cap = captureOperands(X, finalList.map((f) => f.id));
      const leafList = cap.leafObjects.map((o: any, i: number) => ({ name: `L${i}`, wrapped: o?.wrapped, id: cap.leaves[i]!.id }));
      parts = extractShapes(oc, leafList, faceShapes);
      names = leafList.map((l) => l.name);
      tree = { trees: cap.trees, leaves: cap.leaves, notes: cap.notes, synthetic: cap.synthetic, finalNames: finalList.map((f) => f.name) };
      tsig = cap.trees.map(treeSig).join('|') + '#' + cap.leaves.map((l) => (l.postBoolean ? 'P' : 'S')).join('');
      if (queryHook.wantFinal) {
        const fparts = extractShapes(oc, finalList.map((f) => ({ name: f.name, wrapped: f.wrapped })), []);
        final = { parts: fparts, bytes: encodeTable({ build: {}, tolerance: 0, parts: fparts }).bytes, names: finalList.map((f) => f.name) };
      }
    } else {
      parts = extractShapes(oc, finalList, faceShapes);
      names = finalList.map((f) => f.name);
    }
    let query: any;
    if (queryHook.fn) {
      try {
        query = queryHook.fn(oc, finalList.map((f) => f.wrapped));
      } catch (e) {
        query = { error: String(e).slice(0, 300) };
      }
    }
    probeHook.out = undefined;
    if (probeHook.fn) {
      const req = probeHook.fn(parts);
      const t1 = performance.now();
      const res = req.map((q) => ({ ...q, ...classifyProbes(oc, faceShapes[q.part] ?? [], [{ face: q.face, pts: q.pts }])[0]! }));
      probeHook.out = { res, ms: performance.now() - t1 };
    }
    const enc = encodeTable({ build: {}, tolerance: 0, parts });
    pending = { parts, bytes: enc.bytes, extractMs: performance.now() - t0, names, tree, treeSig: tsig, final, query };
  } catch (error) {
    pending = { parts: [], bytes: new Uint8Array(), extractMs: performance.now() - t0, error: String((error as Error)?.stack ?? error).slice(0, 800), names: [] };
  } finally {
    for (const fs of faceShapes) for (const f of fs) f.delete();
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

const defaultsCache = new Map<string, Record<string, unknown>>();
/** Defaults of an example: the parameters a plain run records (X1 records main's arguments). */
const defaultsOf = async (example: string): Promise<Record<string, unknown>> => {
  if (defaultsCache.has(example)) return defaultsCache.get(example)!;
  const f = join(liftDir, 'traces', `${example}.json`);
  const out: Record<string, unknown> = {};
  if (existsSync(f)) for (const [k, i] of Object.entries<any>(JSON.parse(readFileSync(f, 'utf8')).params)) out[k] = i.value;
  defaultsCache.set(example, out);
  return out;
};
export type RunOut = { ok: boolean; issues?: string; ms: number; extracted?: Extracted; trace?: LTrace };
const counters = { kernelRuns: 0 };
/** One evaluation of an example. traced: X1 full rewrite with the boundary wrapped and identity recorded. */
/** rtbool: a variant name `example@p=v,q=w` runs `example` with those parameters overriding the defaults. */
const variantOf = (name: string): { example: string; over: Record<string, unknown> } => {
  const [example, rest] = name.split('@');
  const over: Record<string, unknown> = {};
  for (const kv of (rest ?? '').split(',').filter(Boolean)) {
    const [k, v] = kv.split('=');
    over[k!] = v === 'true' ? true : v === 'false' ? false : Number(v);
  }
  return { example: example!, over };
};
const runExample = async (name: string, tracedIn: boolean, parametersIn?: Record<string, unknown>): Promise<RunOut> => {
  const traced = tracedIn || operandMode;
  const { example, over } = variantOf(name);
  const parameters = parametersIn || Object.keys(over).length ? { ...(await defaultsOf(example)), ...over, ...(parametersIn ?? {}) } : undefined;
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
      const tmo = Number(process.env['RTBOOL_RUN_TIMEOUT_MS'] ?? 600000);
      const outcome = (await Promise.race([document.evaluation(), new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout after ${tmo} ms (not verified)`)), tmo))])) as any;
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
  const trace = tracedIn ? snapshotTrace(X, name) : undefined;
  X.resetObjects();
  return { ok: ok && !!extracted && !extracted.error, issues: issues ?? extracted?.error ?? (extracted ? undefined : 'main wrapper never ran (no extraction)'), ms, extracted, trace };
};

describe.runIf(process.env['RTBOOL'] === '1')('lift coverage', () => {
  it('stages', async () => {
    await runStages({ stages, examples, liftDir, runExample, counters, exampleRoot, probeHook, queryHook, operandMode } as any);
  }, 24 * 3600_000);
});
