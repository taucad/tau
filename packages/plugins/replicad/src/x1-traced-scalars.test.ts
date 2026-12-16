// @vitest-environment node
/* oxlint-disable */
/**
 * Experiment X1 (`x1-traced-scalars`) of research/brep-parametric-uniforms-architecture-audit.md. Disposable: never merged.
 *
 * Every Replicad example runs through the real kernel (in-process transport, esbuild bundler, compute reuse off) with
 * S5's recording `OperationCache` installed, in four passes:
 *
 * - `u`  untracked: the source unchanged except the entry's default export wrapped for timing and a geometry
 *        fingerprint (`timing` mode of the rewrite); parameters are plain numbers. Run first (warm-up) and again last.
 * - `t`  tracked: every module rewritten (`full` mode), parameters scalarised, the `replicad` namespace and the
 *        prototypes of every class reachable from it wrapped so the kernel receives plain numbers while the recorder
 *        stores each argument's expression.
 * - `r`  rewrite only: the same rewritten source with tracking off (parameters plain, no boundary wrapping), to
 *        separate the cost of the helper calls from the cost of the scalars.
 *
 * Output: out/research/brep-wgsl-field-rendering-blueprint/x1/results/<example>.json
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { describe, it } from 'vitest';
import { esbuildBundler } from '@taucad/esbuild';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import * as replicad from 'replicad';
import { replicadKernel } from '#replicad.kernel.js';
import * as X from '../../../../out/research/brep-wgsl-field-rendering-blueprint/x1/scalar.ts';
import { transformSource } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/x1/transform.ts';
import type { Unhandled } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/x1/transform.ts';

const exampleRoot = join(import.meta.dirname, '../../../../libs/tau-examples/src/kernels/replicad');
const outRoot = join(import.meta.dirname, '../../../../out/research/brep-wgsl-field-rendering-blueprint/x1');
const resultRoot = join(outRoot, 'results');
mkdirSync(resultRoot, { recursive: true });
const only = process.env['X1_ONLY']?.split(',').filter(Boolean);

// ---------------------------------------------------------------------------------------------------------------------
// Files: the corpus twice, under `u/` (timing-only rewrite) and `t/` (full rewrite).
// ---------------------------------------------------------------------------------------------------------------------
const textExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.json', '.svg', '.txt', '.md', '.css']);
const codeExtensions = new Set(['.ts', '.tsx', '.js', '.mjs']);
const files: Record<string, string | Uint8Array<ArrayBuffer>> = {};
const unhandledByFile: Record<string, Unhandled[]> = {};
const transformErrors: Record<string, string> = {};
const rewriteCounts: Record<string, Record<string, number>> = {};
const transformMs: Record<string, number> = {};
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
    const timing = transformSource(text, rel, 'timing', isEntry, []);
    const t0 = performance.now();
    const full = transformSource(text, rel, 'full', isEntry, X.sites);
    transformMs[rel] = performance.now() - t0;
    files[`u/${rel}`] = timing.code;
    files[`t/${rel}`] = full.code;
    if (full.unhandled.length > 0) unhandledByFile[rel] = full.unhandled;
    if (full.error) transformErrors[rel] = full.error;
    rewriteCounts[rel] = full.counts;
  }
};
walk(exampleRoot);
const examples = readdirSync(exampleRoot)
  .filter((name) => statSync(join(exampleRoot, name)).isDirectory())
  .sort();
writeFileSync(join(outRoot, 'rewritten-sample-gridfinity-box.ts'), String(files['t/gridfinity-box/main.ts'] ?? ''));

// ---------------------------------------------------------------------------------------------------------------------
// Recorder (S5's, numbers at full precision, callbacks summarised by their original source).
// ---------------------------------------------------------------------------------------------------------------------
let ids = new WeakMap<object, number>();
let nextId = 1;
const idOf = (value: object): number => {
  let id = ids.get(value);
  if (id === undefined) {
    id = nextId++;
    ids.set(value, id);
  }
  return id;
};
const summarize = (value: unknown, depth = 0): unknown => {
  if (value === null || value === undefined) return value ?? null;
  const t = typeof value;
  if (t === 'number') return Number.isFinite(value) ? value : String(value);
  if (t === 'string') return (value as string).length > 80 ? `${(value as string).slice(0, 80)}…` : value;
  if (t === 'boolean') return value;
  if (t === 'function') {
    const source = Function.prototype.toString.call(X.originalOf(value as Function)).replace(/\s+/g, ' ');
    return { fn: source.length > 160 ? `${source.slice(0, 160)}…` : source };
  }
  if (t !== 'object') return String(value);
  if (value instanceof X.Scalar) return { SCALAR_LEAKED: (value as X.Scalar).v };
  if (Array.isArray(value)) {
    if (depth > 2) return { array: value.length };
    const items = value.slice(0, 24).map((item) => summarize(item, depth + 1));
    return value.length > 24 ? [...items, { more: value.length - 24 }] : items;
  }
  const ctor = (value as object).constructor?.name;
  if (ctor && ctor !== 'Object') return { ref: idOf(value as object), cls: ctor };
  if (depth > 2) return { object: Object.keys(value as object).length };
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as object).slice(0, 16)) out[key] = summarize(item, depth + 1);
  return out;
};

type Entry = Record<string, unknown> & { seq: number; kind: string };
let entries: Entry[] = [];
let seq = 0;
const push = (entry: Omit<Entry, 'seq'>): Entry => {
  const full = { seq: ++seq, ...entry } as Entry;
  entries.push(full);
  return full;
};

const recorder: replicad.OperationCache = {
  operation<T>(request: replicad.OperationRequest<T>): T {
    if (X.state.measuring) return request.compute();
    const entry = push({
      kind: 'op',
      op: request.op,
      effect: request.effect,
      recv: request.receiver === undefined ? undefined : summarize(request.receiver),
      args: summarize(request.args),
      finderArgs: request.finderArgs,
    });
    const frame = X.state.frames[X.state.frames.length - 1];
    if (frame && frame.op === undefined) {
      frame.op = request.op;
      frame.opSeq = entry.seq;
    } else if (X.state.enabled) {
      X.state.unpairedOps += 1;
      entry['unpaired'] = true;
    }
    try {
      const result = request.compute();
      entry['result'] = summarize(result);
      return result;
    } catch (error) {
      entry['error'] = String(error).slice(0, 300);
      throw error;
    }
  },
  step<T>(request: replicad.OperationStep<T>): T {
    if (X.state.measuring) return request.compute();
    let values: unknown;
    try {
      values = summarize(request.values());
    } catch (error) {
      values = { error: String(error).slice(0, 200) };
    }
    push({ kind: 'step', op: request.op, values });
    return request.compute();
  },
  elements(owner, kind, elements, ordinals) {
    if (X.state.measuring) return;
    let ords: readonly number[] | undefined;
    try {
      ords = ordinals();
    } catch {
      ords = undefined;
    }
    push({ kind: 'elements', op: `elements:${kind}`, recv: summarize(owner), count: elements.length, ordinals: ords?.slice(0, 64) });
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// Geometry fingerprint of what main returned.
// ---------------------------------------------------------------------------------------------------------------------
const lib = replicad as unknown as Record<string, any>;
const shapeFingerprint = (shape: any): unknown => {
  const out: Record<string, unknown> = { cls: shape.constructor?.name };
  const tryPut = (key: string, f: () => unknown): void => {
    try {
      out[key] = f();
    } catch (error) {
      out[key] = `error: ${String(error).slice(0, 60)}`;
    }
  };
  if (typeof shape.toSVGPaths === 'function' || shape.blueprint) {
    tryPut('svg', () => createHash('sha1').update(JSON.stringify(shape.toSVGPaths())).digest('hex'));
    tryPut('bbox', () => shape.boundingBox?.bounds);
    return out;
  }
  if (shape.wrapped) {
    tryPut('faces', () => shape.faces.length);
    tryPut('edges', () => shape.edges.length);
    tryPut('volume', () => lib['measureVolume'](shape));
    tryPut('area', () => lib['measureArea'](shape));
    tryPut('bbox', () => shape.boundingBox.bounds);
  }
  return out;
};
X.setFingerprint((result: unknown) => {
  const found: unknown[] = [];
  const seen = new Set<unknown>();
  const visit = (v: any, depth: number): void => {
    if (!v || typeof v !== 'object' || seen.has(v) || depth > 4 || found.length > 400) return;
    seen.add(v);
    if (v.wrapped || typeof v.toSVGPaths === 'function') {
      found.push(shapeFingerprint(v));
      return;
    }
    if (Array.isArray(v)) v.forEach((item) => visit(item, depth + 1));
    else if (Object.getPrototypeOf(v) === Object.prototype) for (const item of Object.values(v)) visit(item, depth + 1);
  };
  visit(result, 0);
  return found;
});

// ---------------------------------------------------------------------------------------------------------------------
// Runtime.
// ---------------------------------------------------------------------------------------------------------------------
X.install();
const client = createRuntimeClient({
  transport: inProcessTransport({
    runtime: defineRuntime({
      kernels: [replicadKernel({ wasm: 'single', computeReuse: false })],
      bundlers: [esbuildBundler()],
    }),
    fileSystem: fromMemoryFs(files),
    compute: { mode: 'memory' },
  }),
});

type Pass = 'u' | 't' | 'r' | 'v';
type Run = {
  pass: Pass;
  success: boolean;
  issues?: unknown;
  ms: number;
  mainMs: number;
  entries: Entry[];
  digest: string;
  geometry: unknown;
  geometryDigest: string;
  state: typeof X.state;
};

/** Callback arguments are compared by their effects (steps, element reads), not by their (rewritten) source text. */
const maskFns = (v: any): any => {
  if (Array.isArray(v)) return v.map(maskFns);
  if (v && typeof v === 'object') {
    if (typeof v.fn === 'string' && Object.keys(v).length === 1) return { fn: '<callback>' };
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = maskFns(x);
    return out;
  }
  return v;
};
const digestOf = (value: unknown): string => createHash('sha1').update(JSON.stringify(value)).digest('hex');

const runOnce = async (example: string, pass: Pass, parameters?: Record<string, unknown>): Promise<Run> => {
  entries = [];
  seq = 0;
  ids = new WeakMap();
  nextId = 1;
  X.resetState();
  process.stderr.write(`[x1] ${new Date().toISOString()} ${example} ${pass}\n`);
  X.state.enabled = pass === 't' || pass === 'v';
  X.state.resolve = pass === 't';
  const started = performance.now();
  const previous = replicad.setOperationCache(recorder);
  if (pass === 't') X.wrapClasses(replicad);
  let success = false;
  let issues: unknown;
  try {
    const document = client.open({ source: { path: `${pass === 'u' ? 'u' : 't'}/${example}/main.ts` }, ...(parameters ? { parameters } : {}), watch: false });
    try {
      const outcome = (await document.evaluation()) as any;
      success = Boolean(outcome?.evaluation?.success);
      if (!success) issues = JSON.stringify(outcome?.evaluation?.issues ?? outcome)?.slice(0, 3000);
    } catch (error) {
      issues = String(error).slice(0, 3000);
    } finally {
      document.close();
    }
  } finally {
    X.unwrapAll();
    replicad.setOperationCache(previous);
  }
  const state = X.state;
  X.state.enabled = false;
  X.state.resolve = false;
  const stream = entries.map((e) => maskFns({ ...e, unpaired: undefined }));
  return {
    pass,
    success,
    issues,
    ms: performance.now() - started,
    mainMs: state.mainMs,
    entries: entries.slice(),
    digest: digestOf(stream),
    geometry: state.geometry,
    geometryDigest: digestOf(state.geometry ?? null),
    state,
  };
};

// ---------------------------------------------------------------------------------------------------------------------
// Analysis of a tracked run.
// ---------------------------------------------------------------------------------------------------------------------
const RIGID = new Set(['Shape.translate', 'Shape.translateX', 'Shape.translateY', 'Shape.translateZ', 'Shape.rotate', 'Shape.mirror', 'Shape.clone', 'makeCompound', 'compoundShapes']);

const refsIn = (v: unknown, out: number[] = []): number[] => {
  if (!v || typeof v !== 'object') return out;
  if (Array.isArray(v)) {
    for (const item of v) refsIn(item, out);
    return out;
  }
  const r = (v as any).ref;
  if (typeof r === 'number') out.push(r);
  else for (const item of Object.values(v as object)) refsIn(item, out);
  return out;
};

const exprText = (s: X.Scalar | number, budget = { n: 60 }): string => {
  if (typeof s === 'number') return String(Math.round(s * 1e9) / 1e9);
  if (budget.n-- <= 0) return '…';
  if (s.op === 'param') return s.name!;
  if (s.op.startsWith('geom:')) return `⟨${s.op}⟩`;
  const args = s.a.map((a) => exprText(a, budget));
  if (args.length === 2 && ['+', '-', '*', '/', '%', '**'].includes(s.op)) return `(${args[0]} ${s.op} ${args[1]})`;
  if (s.op === 'neg') return `-${args[0]}`;
  return `${s.op}(${args.join(', ')})`;
};

const analyze = (run: Run) => {
  const st = run.state;
  const nodes = st.exprNodes;
  // DAG statistics over every expression that reached the boundary
  const reach = (root: X.Scalar, visit: (n: X.Scalar) => void): number => {
    const seen = new Set<number>();
    const stack = [root];
    let depthMax = 0;
    while (stack.length > 0 && seen.size < 200_000) {
      const n = stack.pop()!;
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      visit(n);
      for (const a of n.a) if (a instanceof X.Scalar && !seen.has(a.id)) stack.push(a);
    }
    void depthMax;
    return seen.size;
  };
  const unionSeen = new Set<number>();
  const opMix: Record<string, number> = {};
  const leafSizes: number[] = [];
  const sizeMemo = new Map<number, number>();
  const boundaryByKind: Record<string, { calls: number; leaves: number; scalarLeaves: number }> = {};
  const perParam: Record<string, { uses: number; opsUsing: Record<string, number>; seamUses: number; finderOrOtherUses: number }> = {};
  const samples: Array<{ call: string; op?: string; path: string; value: number; expr: string; size: number }> = [];
  let geometryLeaves = 0;
  const seamDirect = new Map<number, Set<string>>(); // opSeq -> params used directly
  const nonSeamParamUse = new Set<string>();
  for (const rec of st.boundary) {
    const key = rec.op ? 'seam operation' : rec.kind === 'callback-return' ? 'callback return' : rec.kind === 'construct' ? 'constructor (unrouted)' : 'unrouted call (finder clause, builder, query)';
    const b = (boundaryByKind[key] ??= { calls: 0, leaves: 0, scalarLeaves: 0 });
    b.calls += 1;
    for (const leaf of rec.leaves) {
      b.leaves += 1;
      if (leaf.expr === undefined) continue;
      b.scalarLeaves += 1;
      const s = nodes.get(leaf.expr)!;
      let size = sizeMemo.get(s.id);
      if (size === undefined) {
        size = reach(s, (n) => {
          if (!unionSeen.has(n.id)) {
            unionSeen.add(n.id);
            opMix[n.op.startsWith('geom:') ? 'geom-read' : n.op] = (opMix[n.op.startsWith('geom:') ? 'geom-read' : n.op] ?? 0) + 1;
          }
        });
        sizeMemo.set(s.id, size);
      }
      leafSizes.push(size);
      if (s.deps.has('@geometry')) geometryLeaves += 1;
      if (samples.length < 40 && size > 1) samples.push({ call: rec.name, op: rec.op, path: leaf.path, value: leaf.value, expr: exprText(s), size });
      for (const d of s.deps) {
        if (d.startsWith('@') || d.startsWith('g:')) continue;
        const p = (perParam[d] ??= { uses: 0, opsUsing: {}, seamUses: 0, finderOrOtherUses: 0 });
        p.uses += 1;
        const opName = rec.op ?? rec.name;
        p.opsUsing[opName] = (p.opsUsing[opName] ?? 0) + 1;
        if (rec.op && rec.opSeq !== undefined) {
          p.seamUses += 1;
          let set = seamDirect.get(rec.opSeq);
          if (!set) seamDirect.set(rec.opSeq, (set = new Set()));
          set.add(d);
        } else {
          p.finderOrOtherUses += 1;
          nonSeamParamUse.add(d);
        }
      }
    }
  }
  // Taint flow for pose: results of ops that use P, or consume a tainted ref, are tainted.
  const ops = run.entries.filter((e) => e.kind === 'op');
  const poseOk: Record<string, boolean> = {};
  for (const p of Object.keys(perParam)) {
    const tainted = new Set<number>();
    let ok = !nonSeamParamUse.has(p);
    for (const e of ops) {
      const direct = seamDirect.get(e.seq)?.has(p) ?? false;
      const inputs = [...refsIn(e['recv']), ...refsIn(e['args'])];
      const consumes = inputs.some((r) => tainted.has(r));
      if (!direct && !consumes) continue;
      if (!RIGID.has(e.op as string)) {
        ok = false;
        break;
      }
      for (const r of refsIn(e['result'])) tainted.add(r);
    }
    poseOk[p] = ok;
  }
  // Guards and escapes per parameter
  const guards = [...st.guards.values()].map((g) => {
    const site = X.sites[g.site];
    return {
      site: site ? `${site.file}:${site.line}` : g.site === -1 ? '(runtime: Math rounding / Number.isInteger / Boolean())' : '(array predicate callback)',
      text: site?.text,
      kind: g.kind,
      ctx: g.site === -2 ? 'predicate' : g.ctx,
      count: g.count,
      deps: [...g.deps],
    };
  });
  const escapes = [...st.escapes.values()].map((e) => ({ category: e.category, site: e.site, text: undefined as string | undefined, count: e.count, deps: [...e.deps] }));
  for (const e of escapes) {
    const m = /^(.*):(\d+)$/.exec(e.site);
    if (m) e.text = X.sites.find((s) => s.file === m[1] && s.line === Number(m[2]))?.text;
  }
  const guardClass = (g: { kind: string; ctx: string }): { reason: string; inequality: boolean } => {
    // sign(x) is constant while x keeps its sign: an inequality guard x > 0 or x < 0
    if (g.kind.startsWith('Math.sign')) return { reason: `sign test ${g.kind}`, inequality: true };
    if (g.kind.startsWith('Math.')) return { reason: `rounding ${g.kind}`, inequality: false };
    if (g.kind.startsWith('Number.is')) return { reason: `integer test ${g.kind}`, inequality: false };
    if (g.kind === 'switch') return { reason: 'switch on a scalar', inequality: false };
    if (g.kind.includes('equality')) return { reason: `equality (${g.ctx})`, inequality: false };
    if (g.ctx === 'loop-bound') return { reason: 'loop bound (count)', inequality: false };
    if (g.ctx === 'predicate') return { reason: 'array predicate callback', inequality: false };
    return { reason: `inequality guard (${g.ctx}${g.kind === 'truthiness' ? ', truthiness' : ''})`, inequality: true };
  };
  const levels: Record<string, unknown> = {};
  for (const [name, info] of Object.entries(st.params)) {
    if (info.kind !== 'number') {
      levels[name] = { level: 'structural', strictLevel: 'structural', reasons: [`${info.kind} parameter`], uses: 0 };
      continue;
    }
    const reasons = new Set<string>();
    let onlyInequality = true;
    for (const g of guards) {
      const viaGeom = g.deps.includes(`g:${name}`);
      if (!g.deps.includes(name) && !viaGeom) continue;
      if (viaGeom && !g.deps.includes(name)) {
        reasons.add('evaluated-geometry read (guard)');
        onlyInequality = false;
        continue;
      }
      const c = guardClass(g);
      reasons.add(`guard: ${c.reason}`);
      if (!c.inequality) onlyInequality = false;
    }
    for (const e of escapes) {
      if (e.deps.includes(name)) {
        reasons.add(`escape: ${e.category}`);
        onlyInequality = false;
      } else if (e.deps.includes(`g:${name}`)) {
        reasons.add('evaluated-geometry read (escape)');
        onlyInequality = false;
      }
    }
    // a geometry read made after this parameter reached the kernel, whose value reached an operation
    for (const rec of st.boundary) {
      for (const leaf of rec.leaves) {
        if (leaf.expr === undefined) continue;
        const s = nodes.get(leaf.expr)!;
        if (s.deps.has(`g:${name}`)) {
          reasons.add('evaluated-geometry read reaches an operation');
          onlyInequality = false;
        }
      }
    }
    const uses = perParam[name]?.uses ?? 0;
    const flow = uses === 0 ? 'unused' : poseOk[name] ? 'pose' : 'live';
    const strictLevel = reasons.size > 0 ? 'structural' : flow;
    const guardedLevel = reasons.size === 0 ? flow : onlyInequality && uses > 0 ? `${flow} (guarded)` : 'structural';
    levels[name] = { level: guardedLevel, strictLevel, flow, reasons: [...reasons], uses, seamUses: perParam[name]?.seamUses ?? 0, otherUses: perParam[name]?.finderOrOtherUses ?? 0, ops: perParam[name]?.opsUsing ?? {} };
  }
  leafSizes.sort((a, b) => a - b);
  return {
    params: st.params,
    levels,
    boundaryByKind,
    leafSizes: {
      count: leafSizes.length,
      median: leafSizes[Math.floor(leafSizes.length / 2)] ?? 0,
      p90: leafSizes[Math.floor(leafSizes.length * 0.9)] ?? 0,
      max: leafSizes.at(-1) ?? 0,
      mean: leafSizes.length ? leafSizes.reduce((a, b) => a + b, 0) / leafSizes.length : 0,
    },
    dagUniqueNodes: unionSeen.size,
    opMix,
    nodesCreated: st.nodes,
    helperCalls: st.helperCalls,
    guards,
    escapes,
    geomReads: Object.fromEntries(st.geomReads),
    geometryLeaves,
    unpairedOps: st.unpairedOps,
    samples,
  };
};

// ---------------------------------------------------------------------------------------------------------------------
// Soundness check on the ladder: perturb one numeric parameter (S5's step), run untracked, and compare every numeric
// seam argument with the base run's recorded expression evaluated at the perturbed point.
// ---------------------------------------------------------------------------------------------------------------------
const ladder = new Set(['hollow-box', 't-slot-rail', 'ibeam', 'lego', 'gridfinity-box', 'drinking-glass', 'bottle', 'wavy-vase', 'helical-gear', 'bench-vise', 'spur-gearbox', 'six-axis-arm', 'heat-exchanger', 'v8-engine']);
const evaluate = (root: X.Scalar, env: Record<string, number>, memo: Map<number, number>, flags: { opaque: boolean }): number => {
  const cached = memo.get(root.id);
  if (cached !== undefined) return cached;
  const arg = (a: X.Scalar | number): number => (typeof a === 'number' ? a : evaluate(a, env, memo, flags));
  let v: number;
  const op = root.op;
  if (op === 'param') v = env[root.name!] ?? root.v;
  else if (op.startsWith('geom:')) {
    flags.opaque = true;
    v = root.v;
  } else if (op === 'neg') v = -arg(root.a[0]!);
  else if (op === '+') v = arg(root.a[0]!) + arg(root.a[1]!);
  else if (op === '-') v = arg(root.a[0]!) - arg(root.a[1]!);
  else if (op === '*') v = arg(root.a[0]!) * arg(root.a[1]!);
  else if (op === '/') v = arg(root.a[0]!) / arg(root.a[1]!);
  else if (op === '%') v = arg(root.a[0]!) % arg(root.a[1]!);
  else if (op === '**') v = arg(root.a[0]!) ** arg(root.a[1]!);
  else if (op.startsWith('Math.')) v = (Math as any)[op.slice(5)](...root.a.map(arg));
  else throw new Error(`no evaluator for ${op}`);
  memo.set(root.id, v);
  return v;
};
const atPath = (args: unknown, path: string): unknown => {
  let cur: any = args;
  for (const m of path.matchAll(/\[(\d+)\]|\.([^.[\]]+)/g)) {
    if (cur === null || cur === undefined) return undefined;
    cur = m[1] !== undefined ? cur[Number(m[1])] : cur[m[2]!];
  }
  return cur;
};
const perturbCheck = async (example: string, base: Run) => {
  const st = base.state;
  const baseParams: Record<string, unknown> = {};
  for (const [name, info] of Object.entries(st.params)) {
    const path = name.split('.');
    let cur: any = baseParams;
    for (const part of path.slice(0, -1)) cur = cur[part] ??= {};
    cur[path.at(-1)!] = info.value;
  }
  const baseOps = base.entries.filter((e) => e.kind === 'op');
  const seqToIndex = new Map(baseOps.map((e, i) => [e.seq, i]));
  const leaves = st.boundary.filter((r) => r.op && r.opSeq !== undefined).flatMap((r) => r.leaves.map((leaf) => ({ index: seqToIndex.get(r.opSeq!)!, path: leaf.path, base: leaf.value, expr: leaf.expr, op: r.op! })));
  const out: Array<Record<string, unknown>> = [];
  for (const [name, info] of Object.entries(st.params)) {
    if (info.kind !== 'number') continue;
    const value = info.value as number;
    const changed = Number.isInteger(value) && Math.abs(value) < 50 ? value + 1 : value * 1.1 + (value === 0 ? 1 : 0);
    const params = structuredClone(baseParams);
    const path = name.split('.');
    let cur: any = params;
    for (const part of path.slice(0, -1)) cur = cur[part];
    cur[path.at(-1)!] = changed;
    const run = await runOnce(example, 'u', params);
    const ops = run.entries.filter((e) => e.kind === 'op');
    const sameStructure = run.success && ops.length === baseOps.length && ops.every((e, i) => e.op === baseOps[i]!.op);
    const row: Record<string, unknown> = { parameter: name, from: value, to: changed, built: run.success, sameStructure, opsBefore: baseOps.length, opsAfter: ops.length };
    if (sameStructure) {
      let exprOk = 0, exprBad = 0, constOk = 0, constChanged = 0, opaque = 0, missing = 0;
      const badSamples: unknown[] = [];
      const memo = new Map<number, number>();
      for (const leaf of leaves) {
        const actual = atPath(ops[leaf.index]!['args'], leaf.path);
        if (typeof actual !== 'number') {
          missing++;
          continue;
        }
        if (leaf.expr === undefined) {
          if (Object.is(actual, leaf.base) || actual === leaf.base) constOk++;
          else {
            constChanged++;
            if (badSamples.length < 5) badSamples.push({ kind: 'constant changed', op: leaf.op, path: leaf.path, base: leaf.base, actual });
          }
          continue;
        }
        const flags = { opaque: false };
        const predicted = evaluate(st.exprNodes.get(leaf.expr)!, { [name]: changed }, memo, flags);
        if (flags.opaque) {
          opaque++;
          continue;
        }
        if (Math.abs(predicted - actual) <= 1e-9 * Math.max(1, Math.abs(actual))) exprOk++;
        else {
          exprBad++;
          if (badSamples.length < 5) badSamples.push({ kind: 'expression mispredicts', op: leaf.op, path: leaf.path, predicted, actual });
        }
      }
      Object.assign(row, { exprOk, exprBad, constOk, constChanged, opaque, missing, badSamples });
    }
    out.push(row);
  }
  return out;
};

const brief = (run: Run) => ({ pass: run.pass, success: run.success, issues: run.issues, ms: Math.round(run.ms), mainMs: Math.round(run.mainMs * 10) / 10, ops: run.entries.filter((e) => e.kind === 'op').length, entries: run.entries.length, digest: run.digest, geometryDigest: run.geometryDigest, helperCalls: run.state.helperCalls });

const firstDiff = (a: Entry[], b: Entry[]): unknown => {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = JSON.stringify(maskFns({ ...a[i], unpaired: undefined }));
    const y = JSON.stringify(maskFns({ ...b[i], unpaired: undefined }));
    if (x !== y) return { index: i, untracked: x?.slice(0, 600), tracked: y?.slice(0, 600) };
  }
  return undefined;
};

const skipValueOf = new Set((process.env['X1_SKIP_V'] ?? '').split(',').filter(Boolean));

describe('x1 traced scalars', () => {
  it('writes the rewrite inventory', () => {
    writeFileSync(join(outRoot, 'results', '_rewrite.json'), JSON.stringify({ unhandledByFile, transformErrors, rewriteCounts, transformMs, sites: X.sites.length }, null, 1));
  });
  for (const example of examples) {
    if (only && !only.includes(example)) continue;
    it(example, { timeout: 900_000 }, async () => {
      if (!(`u/${example}/main.ts` in files)) {
        writeFileSync(join(resultRoot, `${example}.json`), JSON.stringify({ example, skipped: 'no main.ts entry' }));
        return;
      }
      const u1 = await runOnce(example, 'u');
      const t = await runOnce(example, 't');
      const r = await runOnce(example, 'r');
      const u2 = await runOnce(example, 'u');
      const t2 = await runOnce(example, 't');
      const v = skipValueOf.has(example) ? { ...u1, pass: 'v' as Pass, success: false, issues: 'not run: the valueOf control does not terminate on this example (see report)', digest: 'skipped', geometryDigest: 'skipped', state: { ...X.state, escapes: new Map() } } : await runOnce(example, 'v');
      const valueOfEscapes = [...v.state.escapes.values()].map((e) => ({ category: e.category, site: e.site, count: e.count }));
      const result = {
        example,
        runs: [brief(u1), brief(t), brief(r), brief(u2), brief(t2), brief(v)],
        valueOfControl: {
          success: v.success,
          issues: v.issues,
          streamEqual: u1.digest === v.digest,
          geometryEqual: u1.geometryDigest === v.geometryDigest,
          leakedScalarsInStream: v.entries.filter((e) => JSON.stringify(e).includes('SCALAR_LEAKED')).length,
          escapes: valueOfEscapes,
          firstDiff: u1.digest === v.digest ? undefined : firstDiff(u1.entries, v.entries),
        },
        streamEqual: u1.digest === t.digest,
        streamEqualUntrackedRepeat: u1.digest === u2.digest,
        streamEqualRewriteOnly: u1.digest === r.digest,
        geometryEqual: u1.geometryDigest === t.geometryDigest,
        streamEqualTrackedRepeat: u1.digest === t2.digest,
        geometryEqualTrackedRepeat: u1.geometryDigest === t2.geometryDigest,
        geometryEqualUntrackedRepeat: u1.geometryDigest === u2.geometryDigest,
        firstDiffTrackedRepeat: u1.digest === t2.digest ? undefined : firstDiff(u1.entries, t2.entries),
        geometryTrackedRepeat: u1.geometryDigest === t2.geometryDigest ? undefined : t2.geometry,
        geometry: u1.geometry,
        geometryTracked: u1.geometryDigest === t.geometryDigest ? undefined : t.geometry,
        firstDiff: u1.digest === t.digest ? undefined : firstDiff(u1.entries, t.entries),
        analysis: t.success ? analyze(t) : undefined,
        perturbation: ladder.has(example) && t.success && process.env['X1_PERTURB'] !== '0' ? await perturbCheck(example, t) : undefined,
      };
      writeFileSync(join(resultRoot, `${example}.json`), JSON.stringify(result, null, 1));
    });
  }
});
