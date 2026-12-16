// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * X4 spike harness (brep-wgsl-field-rendering-blueprint, lane x4-integration). Disposable, never merged.
 *
 * Unchanged model source -> one X1 tracing run of the kernel at the defaults -> S6 extractor table -> X2 lift on
 * traced rules -> word program -> parametric artifact. Then, in Chromium's WebGPU (software adapter), the program is
 * evaluated by a WGSL interpreter (and, for comparison, by the host in JavaScript), the S6 programs draw the table,
 * and each live parameter is dragged with no kernel run, against kernel-truth tables at check values.
 *
 * Run (from packages/plugins/replicad): X4=1 X4_STAGES=artifact,drag,guard npx vitest run src/x4-integration.test.ts --typecheck.enabled=false
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { build as esbuild, transformSync } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import * as replicad from 'replicad';
import initOpenCascade from 'replicad-opencascadejs/single/init';
import { normalizeRenderShapes } from '#utils/render-output.js';
import { encodeTable } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/x4/s6/face-table.ts';
import type { PartInput } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/x4/s6/face-table.ts';
import { extractPart } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/x4/s6/occt-extractor.ts';
import { traceRun, loadTraced, exprText } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/x4/trace.ts';
import {
  buildArtifact,
  evaluateWords,
  compareWords,
  recordsFromWords,
  compareGeometry,
  guardValues,
  guardInterval,
  layoutSignature,
  wordsF64,
  type Built,
} from '../../../../out/research/brep-wgsl-field-rendering-blueprint/x4/pipeline.ts';
import { packTable } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/x4/s6/gpu/pack.ts';
import { evaluate as x2Evaluate } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/x4/x2/lib/engine.ts';

const root = join(import.meta.dirname, '../../../..');
const x4 = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/x4');
const examples = join(root, 'libs/tau-examples/src/kernels/replicad');
const resultsDir = join(x4, 'results');
const pngDir = join(x4, 'png');
const tablesDir = join(x4, 'tables');
const stages = (process.env['X4_STAGES'] ?? 'artifact').split(',');
const only = process.env['X4_ONLY']?.split(',');
const NEWTON = Number(process.env['X4_NEWTON'] ?? 8);
const MODELS = ['hollow-box', 'ibeam', 'drinking-glass'].filter((m) => !only || only.includes(m));

// ------------------------------------------------------------------------------------------------ kernel (counted)
let oc: any;
const kernelRuns = { n: 0 };
type Project = { main: (p?: unknown) => unknown; defaultParams: Record<string, unknown> };
const plain = new Map<string, Project>();
const loadPlain = (example: string): Project => {
  let p = plain.get(example);
  if (p) return p;
  const source = readFileSync(join(examples, example, 'main.ts'), 'utf8');
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' });
  const module = { exports: {} as Record<string, unknown> };
  new Function('require', 'module', 'exports', code)((id: string) => (id === 'replicad' ? replicad : undefined), module, module.exports);
  const exp = module.exports as { default: Project['main']; defaultParams: Record<string, unknown> };
  p = { main: exp.default, defaultParams: exp.defaultParams };
  plain.set(example, p);
  return p;
};
const shapesOf = (result: unknown) =>
  normalizeRenderShapes(result as any).filter((s) => s.shape && typeof (s.shape as { mesh?: unknown }).mesh === 'function');
const extract = (shapes: ReturnType<typeof shapesOf>, build: Record<string, unknown>) => {
  const parts: PartInput[] = [];
  for (const s of shapes) {
    const { part } = extractPart(oc, (s.shape as { wrapped: unknown }).wrapped, { name: s.name, colour: [0.55, 0.6, 0.65], linearTolerance: 0.05, angularToleranceRad: 0.2 });
    parts.push(part);
  }
  const enc = encodeTable({ build, tolerance: 0, parts });
  return { parts, bytes: enc.bytes };
};
/** A true kernel evaluation (untracked source) at `params`: table bytes, parts and the packed words. */
const kernelTable = (example: string, params: Record<string, unknown>) => {
  const project = loadPlain(example);
  const t0 = performance.now();
  kernelRuns.n += 1;
  const shapes = shapesOf(project.main(structuredClone({ ...project.defaultParams, ...params })));
  const kernelMs = performance.now() - t0;
  const ex = extract(shapes, { example, params });
  const packed = packTable(ex.bytes, undefined);
  return { ...ex, packed, kernelMs, extractMs: performance.now() - t0 - kernelMs };
};

// ------------------------------------------------------------------------------------------------ browser
let browser: Browser;
let page: Page;
let server: http.Server;
let port = 0;
const blobs = new Map<string, Uint8Array>();
const put = (name: string, bytes: Uint8Array): string => {
  blobs.set(name, bytes);
  return `/blob/${name}`;
};
const call = async <T,>(fn: string, ...args: unknown[]): Promise<T> =>
  page.evaluate(([f, a]) => (window as any).x4[f as string](...(a as unknown[])), [fn, args] as const) as Promise<T>;
const savePng = (name: string, b64: string): number => {
  const bytes = Buffer.from(b64, 'base64');
  writeFileSync(join(pngDir, name), bytes);
  return bytes.byteLength;
};
const save = (name: string, data: unknown) => writeFileSync(join(resultsDir, `${name}.json`), JSON.stringify(data, null, 1));
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? Number.NaN : s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};

const builtCache = new Map<string, Built & { traceMs: number; kernelMs: number; tableBytes: Uint8Array; parts: PartInput[] }>();
/** Step 1: one traced kernel run at the defaults, extraction, lift, program, artifact. */
const artifactFor = async (example: string) => {
  const hit = builtCache.get(example);
  if (hit) return hit;
  const mod = loadTraced(examples, example, replicad);
  const t0 = performance.now();
  kernelRuns.n += 1;
  const { result, trace } = await traceRun(examples, example, replicad, mod.defaultParams);
  const traceMs = performance.now() - t0;
  const ex = extract(shapesOf(result), { example, params: mod.defaultParams });
  const t1 = performance.now();
  const b = buildArtifact(trace, ex.parts as any, ex.bytes, { newtonIterations: NEWTON });
  const liftMs = performance.now() - t1;
  const out = { ...b, traceMs, kernelMs: traceMs, tableBytes: ex.bytes, parts: ex.parts, liftMs };
  builtCache.set(example, out);
  return out;
};

describe.runIf(process.env['X4'] === '1')('X4 integration', () => {
  beforeAll(async () => {
    for (const d of [resultsDir, pngDir, tablesDir]) mkdirSync(d, { recursive: true });
    oc = await initOpenCascade();
    replicad.setOC(oc);
  }, 600_000);

  it.runIf(stages.includes('artifact'))('artifact: trace, lift, program, base and kernel checks on the host', async () => {
    const report: Record<string, unknown> = {};
    for (const ex of MODELS) {
      const b = await artifactFor(ex);
      writeFileSync(join(tablesDir, `${ex}.base.bin`), b.tableBytes);
      writeFileSync(join(resultsDir, `artifact-${ex}.json`), JSON.stringify(b.artifact));
      writeFileSync(join(resultsDir, `trace-${ex}.json`), JSON.stringify(b.trace, null, 1));
      const ops: Record<string, number> = {};
      for (const i of b.compiled.program.ins) ops[i.op] = (ops[i.op] ?? 0) + 1;
      const r: Record<string, unknown> = {
        traceMs: b.traceMs,
        liftMs: (b as any).liftMs,
        faces: b.packed.info.faces,
        segs: b.packed.info.segs,
        words: b.packed.words.length,
        floatWords: b.artifact.layout.floatWords,
        outputs: b.compiled.outputs.length,
        instructions: b.compiled.program.ins.length,
        constants: b.compiled.program.consts.length,
        slots: b.compiled.program.slots,
        ops,
        guards: b.compiled.guards.length,
        guardsBySource: b.compiled.guards.reduce((a: Record<string, number>, g) => ((a[`${g.source}${g.generic ? '' : ' (hand)'}`] = (a[`${g.source}${g.generic ? '' : ' (hand)'}`] ?? 0) + 1), a), {}),
        stats: b.compiled.stats,
        unmatchedFaces: b.lift.parts.flatMap((p) => p.faceLift.map((f, i) => (f.matched ? undefined : i)).filter((x) => x !== undefined)),
        vertexMethods: b.lift.parts.flatMap((p) => p.topo.vertices.map((v) => v.method)).reduce((a: Record<string, number>, m) => ((a[m] = (a[m] ?? 0) + 1), a), {}),
        baseCheck: b.baseCheck,
        levels: b.levels,
        mismatch: b.mismatch,
        notLifted: b.artifact.notLifted,
        signature: b.artifact.topology.signature,
        artifactJsonBytes: JSON.stringify(b.artifact).length,
        traceCalls: b.trace.calls.map((c) => `${c.name}(${c.leaves.map((l) => (l.expr !== undefined ? exprText(b.trace, l.expr) : String(l.value))).join(', ')}${c.strings ? `; ${c.strings.join(', ')}` : ''})`),
      };
      // guard intervals per slot (host evaluator)
      const intervals: Record<string, unknown> = {};
      for (const s of b.compiled.program.slots) {
        const v = b.defaults[s]!;
        intervals[s] = guardInterval(b, s, v * 0.2, v * 2.5);
      }
      r['guardIntervals'] = intervals;
      // program against X2's own numeric evaluation (Newton with up to 60 iterations) at +10% of each slot
      const x2check: Record<string, number> = {};
      for (const s of b.compiled.program.slots) {
        const p = { ...b.defaults, [s]: b.defaults[s]! * 1.1 };
        const pred = x2Evaluate(b.lift, p, 1);
        const ev = evaluateWords(b.compiled, b.packed.words, b.compiled.program.slots.map((n) => p[n]!));
        const recs = recordsFromWords(wordsF64(b.compiled, b.packed.words, ev.regs), b.packed, b.parts[0]!.faces as any);
        x2check[s] = compareGeometry(recs as any, pred[0]!.faces as any).max;
      }
      r['programVsX2NumericMm'] = x2check;
      report[ex] = r;
      console.log(ex, JSON.stringify({ ...r, traceCalls: undefined, levels: undefined, mismatch: undefined, guardIntervals: undefined }));
      console.log(ex, 'mismatch', JSON.stringify(b.mismatch));
      console.log(ex, 'intervals', JSON.stringify(intervals));
      console.log(ex, 'x2check', JSON.stringify(x2check));
    }
    save('artifact-stage', report);
  }, 1_800_000);

  // ---------------------------------------------------------------------------------------------- browser stages
  const needBrowser = stages.some((x) => x !== 'artifact');
  beforeAll(async () => {
    if (!needBrowser) return;
    const bundle = await esbuild({ entryPoints: [join(x4, 's6/gpu/page.ts')], bundle: true, format: 'iife', platform: 'browser', target: 'es2022', write: false });
    const js = bundle.outputFiles[0]!.text;
    server = http
      .createServer((q, r) => {
        const url = q.url ?? '/';
        if (url === '/') {
          r.setHeader('content-type', 'text/html');
          r.end('<!doctype html><html><body><script src="/page.js"></script></body></html>');
        } else if (url === '/page.js') {
          r.setHeader('content-type', 'text/javascript');
          r.end(js);
        } else if (url.startsWith('/blob/')) {
          const b = blobs.get(url.slice(6));
          if (!b) {
            r.statusCode = 404;
            r.end();
            return;
          }
          r.setHeader('content-type', 'application/octet-stream');
          r.end(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
        } else {
          r.statusCode = 404;
          r.end();
        }
      })
      .listen(0);
    port = (server.address() as { port: number }).port;
    browser = await chromium.launch({
      executablePath: '/opt/pw-browsers/chromium',
      args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader'],
    });
    page = await browser.newPage({ deviceScaleFactor: 1, viewport: { width: 1024, height: 768 } });
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') console.log('[page]', m.text());
    });
    await page.goto(`http://localhost:${port}/`);
    const init = await call<Record<string, unknown>>('init');
    const src = await call<Record<string, string>>('wgslSources');
    for (const [kk, v] of Object.entries(src)) writeFileSync(join(x4, `x4-${kk}.wgsl`), v);
    save('session-init', { init, browserVersion: browser.version() });
    console.log('init', JSON.stringify(init));
  }, 600_000);

  afterAll(async () => {
    if (!needBrowser) return;
    save('session-end', { counters: page ? await call('counters') : undefined, kernelRuns: kernelRuns.n, finishedAt: new Date().toISOString() });
    await browser?.close();
    server?.close();
  });

  /** Set up a model's program on the GPU. */
  const setup = async (b: Awaited<ReturnType<typeof artifactFor>>, ex: string) =>
    call<Record<string, any>>('programSetup', { ins: b.compiled.program.ins, consts: b.compiled.program.consts, outputs: b.compiled.outputs.map((o) => ({ reg: o.reg, word: o.word })), slots: b.compiled.program.slots }, put(`${ex}.base`, b.tableBytes));

  /** Compare the uniform-driven table at slot values `q` against a kernel-truth table: words, geometry, pixels. */
  const check = async (b: Awaited<ReturnType<typeof artifactFor>>, ex: string, q: Record<string, number>, truth: ReturnType<typeof kernelTable>, view: Record<string, unknown>, png: string | undefined, label: string) => {
    const slots = b.compiled.program.slots.map((n) => q[n]!);
    const row: Record<string, unknown> = { values: Object.fromEntries(Object.entries(q).filter(([n, v]) => v !== b.defaults[n])) };
    const sameLayout = layoutSignature(truth.packed) === b.artifact.topology.signature;
    row['kernelLayoutSame'] = sameLayout;
    // host f64
    const ev = evaluateWords(b.compiled, b.packed.words, slots);
    const g = guardValues(b.compiled, ev.regs);
    row['guardsFailed'] = g.filter((x) => !(x.value > 0)).map((x) => x.name);
    if (sameLayout) {
      const recs64 = recordsFromWords(wordsF64(b.compiled, b.packed.words, ev.regs), b.packed, b.parts[0]!.faces as any);
      row['geomF64Mm'] = compareGeometry(recs64 as any, truth.parts[0]!.faces as any);
      const w64 = compareWords(b.compiled, ev.regs, truth.packed.words, true);
      row['wordsF64VsKernelF32Words'] = { maxErr: w64.maxErr, byWhat: w64.byWhat, boundsContainKernel: w64.boundsContain };
    }
    // GPU f32
    await call('evalCPU', slots);
    await call('evalGPU', slots);
    const rt = await call<{ words: number[]; regs: number[] }>('readTable');
    const gw = Uint32Array.from(rt.words);
    let f32vs64 = 0;
    let f32vs64Angle = 0;
    const f = new Float32Array(1);
    const u = new Uint32Array(f.buffer);
    for (const o of b.compiled.outputs) {
      u[0] = gw[o.word]!;
      const d = Math.abs(f[0]! - ev.regs[o.reg]!);
      if (o.angle) f32vs64Angle = Math.max(f32vs64Angle, d);
      else f32vs64 = Math.max(f32vs64, d);
    }
    if (process.env['X4_DEBUG']) {
      const P = b.compiled.program;
      let shown = 0;
      for (let i = 0; i < P.ins.length && shown < 6; i += 1) {
        const a = rt.regs[i]!;
        const e = ev.regs[i]!;
        if (Math.abs(a - e) > 1e-3 * (1 + Math.abs(e))) {
          const I = P.ins[i]!;
          console.log('DIVERGE', i, I.op, I.a.map((r) => (I.op === 'const' ? P.consts[r] : I.op === 'slot' ? P.slots[r] : `r${r}=${ev.regs[r]}/${rt.regs[r]}`)).join(' '), 'host', e, 'gpu', a);
          shown += 1;
        }
      }
    }
    let guardGpuDisagree = 0;
    for (const gg of b.compiled.guards) if (rt.regs[gg.reg]! > 0 !== ev.regs[gg.reg]! > 0) guardGpuDisagree += 1;
    row['gpuF32VsHostF64'] = { maxWordDiff: f32vs64, maxAngleWordDiff: f32vs64Angle, guardsDisagree: guardGpuDisagree };
    if (sameLayout) {
      const recs32 = recordsFromWords(gw, b.packed, b.parts[0]!.faces as any);
      row['geomGpuF32Mm'] = compareGeometry(recs32 as any, truth.parts[0]!.faces as any);
      const w32 = compareWords(b.compiled, gw, truth.packed.words, false);
      row['wordsGpuVsKernel'] = { maxErr: w32.maxErr, byWhat: w32.byWhat, boundsContainKernel: w32.boundsContain };
    }
    // pictures: uniform-driven (GPU interpreter) against the kernel-truth table, same programs and camera
    const fu = await call<{ ms: number }>('frame', 'table', view, true);
    await call('keep', 'table', 'uni');
    await call('loadTable', put(`${ex}.truth`, truth.bytes));
    const fk = await call<{ ms: number }>('frame', 'table', view, true);
    const cmp = await call<any>('compare', 'uni', 'table', { pngs: Boolean(png), labelA: `uniform-driven (word program on GPU): ${label}`, labelB: `kernel truth (fresh kernel run): ${label}`, depthTol: 0.05 });
    await call('restoreBase');
    const { pngA, pngB, pngDiff, pngPair, pixA, pixB, ...rest } = cmp;
    row['pixels'] = { mismatchShare: rest.mismatchShare, mismatch: rest.mismatch, mismatchInterior: rest.mismatchInterior, union: rest.union, depthMax: rest.depthMax, depthMaxInterior: rest.depthMaxInterior, depthP99Interior: rest.depthP99Interior, frameMsUniform: fu.ms, frameMsKernel: fk.ms };
    if (png) {
      row['png'] = { pair: savePng(`${png}-pair-uniform-vs-kernel.png`, pngPair), diff: savePng(`${png}-diff.png`, pngDiff), name: `${png}-pair-uniform-vs-kernel.png` };
    }
    return row;
  };

  const SWEEP_STEPS = Number(process.env['X4_STEPS'] ?? 30);
  const PAIRS: Record<string, [string, string]> = { 'hollow-box': ['width', 'height'], ibeam: ['beamHeight', 'flangeThickness'], 'drinking-glass': ['height', 'topRadius'] };

  it.runIf(stages.includes('drag'))('drag: every live parameter swept with no kernel run, checked against the kernel', async () => {
    const out: Record<string, unknown> = {};
    for (const ex of MODELS) {
      const b = await artifactFor(ex);
      const st = await setup(b, ex);
      const modelOut: Record<string, unknown> = { setup: st };
      out[ex] = modelOut;
      const live = b.artifact.slots.filter((s) => s.level === 'exact').map((s) => s.name);
      const onlyP = process.env['X4_PARAMS']?.split(',');
      const moves: Array<{ name: string; params: string[] }> = [...live.filter((p) => !onlyP || onlyP.includes(p)).map((p) => ({ name: p, params: [p] }))];
      if (PAIRS[ex] && (!onlyP || onlyP.includes(PAIRS[ex]!.join('+')))) moves.push({ name: PAIRS[ex]!.join('+'), params: PAIRS[ex]! });
      for (const mv of moves) {
        // range: inside every guard (host evaluator), clipped to [0.5, 1.5] x default, 1% inside each guard limit
        const ranges = mv.params.map((p) => {
          const v = b.defaults[p]!;
          const gi = guardInterval(b, p, v * 0.2, v * 2.5).interval;
          const lo = Math.max(v * 0.5, gi[0] + (v - gi[0]) * 0.01);
          const hi = Math.min(v * 1.5, gi[1] - (gi[1] - v) * 0.01);
          return { p, v, lo, hi, guard: gi };
        });
        const at = (t: number): Record<string, number> => {
          const q = { ...b.defaults };
          for (const r of ranges) q[r.p] = r.lo + (r.hi - r.lo) * t;
          return q;
        };
        // kernel truth at five values (before the drag, so the drag itself runs no kernel)
        const checkT = [0, 0.25, 0.5, 0.75, 1];
        const truths = checkT.map((t) => kernelTable(ex, at(t)));
        const bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        for (const tr of [...truths]) {
          const h = tr.packed.info.bounds;
          for (let i = 0; i < 3; i += 1) ((bb[i] = Math.min(bb[i]!, h[i]!)), (bb[i + 3] = Math.max(bb[i + 3]!, h[i + 3]!)));
        }
        const view = { az: 35, el: 28, w: 1024, h: 768, bounds: bb };
        // the drag
        const c0 = await call<any>('counters');
        const steps: Array<Record<string, unknown>> = [];
        for (let i = 0; i < SWEEP_STEPS; i += 1) {
          const q = at(i / (SWEEP_STEPS - 1));
          const slots = b.compiled.program.slots.map((n) => q[n]!);
          const k0 = kernelRuns.n;
          const cBefore = await call<any>('counters');
          const cpu = await call<any>('evalCPU', slots);
          const tg = performance.now();
          const ev = evaluateWords(b.compiled, b.packed.words, slots);
          const gfail = b.compiled.guards.filter((gg) => !(ev.regs[gg.reg]! > 0)).length;
          const hostGuardMs = performance.now() - tg;
          const gpu = await call<any>('evalGPU', slots);
          const fr = await call<{ ms: number }>('frame', 'table', view, false);
          const cAfter = await call<any>('counters');
          const d = (key: string) => (cAfter.counts[key] ?? 0) - (cBefore.counts[key] ?? 0);
          steps.push({
            values: Object.fromEntries(mv.params.map((p) => [p, q[p]])),
            kernelRuns: kernelRuns.n - k0,
            shaderModules: d('createShaderModule'),
            pipelines: d('createRenderPipeline') + d('createRenderPipelineAsync') + d('createComputePipeline') + d('createComputePipelineAsync'),
            bindGroups: d('createBindGroup'),
            buffers: d('createBuffer'),
            gpuUniformWriteMs: gpu.writeMs,
            gpuEvalMs: gpu.evalMs,
            cpuEvalMs: cpu.evalMs,
            cpuUploadMs: cpu.uploadMs,
            cpuUploadBytes: cpu.bytes,
            nodeEvalWithGuardsMs: hostGuardMs,
            guardsFailed: gfail,
            frameMs: fr.ms,
          });
        }
        const c1 = await call<any>('counters');
        // checks
        const checks: Array<Record<string, unknown>> = [];
        for (const [i, t] of checkT.entries()) {
          const q = at(t);
          const label = mv.params.map((p) => `${p} = ${q[p]!.toFixed(3)}`).join(', ');
          const png = `${ex}-${mv.name}-${mv.params.map((p) => q[p]!.toFixed(2)).join('-')}`;
          const row = await check(b, ex, q, truths[i]!, view, png, `${ex} ${label}`);
          row['kernelMs'] = truths[i]!.kernelMs;
          row['kernelExtractMs'] = truths[i]!.extractMs;
          checks.push(row);
          console.log(ex, mv.name, t, JSON.stringify({ ...row, png: undefined }));
        }
        const col = (key: string) => median(steps.map((x) => x[key] as number));
        modelOut[mv.name] = {
          ranges,
          view,
          steps,
          medians: { gpuUniformWriteMs: col('gpuUniformWriteMs'), gpuEvalMs: col('gpuEvalMs'), cpuEvalMs: col('cpuEvalMs'), cpuUploadMs: col('cpuUploadMs'), frameMs: col('frameMs'), nodeEvalWithGuardsMs: col('nodeEvalWithGuardsMs') },
          totals: { kernelRuns: steps.reduce((a, x) => a + (x.kernelRuns as number), 0), shaderModules: steps.reduce((a, x) => a + (x.shaderModules as number), 0), pipelines: steps.reduce((a, x) => a + (x.pipelines as number), 0), stepsWithGuardFailure: steps.filter((x) => (x.guardsFailed as number) > 0).length },
          countersBeforeDrag: c0,
          countersAfterDrag: c1,
          checks,
        };
        console.log(ex, mv.name, JSON.stringify((modelOut[mv.name] as any).medians), JSON.stringify((modelOut[mv.name] as any).totals));
        save(`drag-${ex}`, modelOut);
      }
    }
    save('drag-stage', out);
  }, 7_200_000);

  it.runIf(stages.includes('guard'))('guard: drive a parameter through a recorded topology break', async () => {
    const ex = 'drinking-glass';
    const b = await artifactFor(ex);
    await setup(b, ex);
    const out: Record<string, unknown> = {};
    const cases = [
      { p: 'rimFilletRadius', from: 0.4, to: 0.6, n: 21, pictures: [0.45, 0.49, 0.5, 0.52, 0.56, 0.6] },
      { p: 'wallThickness', from: 1.0, to: 0.6, n: 21, pictures: [0.9, 0.82, 0.78, 0.7, 0.6] },
    ];
    for (const cs of cases) {
      const si = b.compiled.program.slots.indexOf(cs.p);
      const at = (v: number) => ({ ...b.defaults, [cs.p]: v });
      const failing = (v: number) => {
        const ev = evaluateWords(b.compiled, b.packed.words, b.compiled.program.slots.map((n) => at(v)[n]!));
        return b.compiled.guards.filter((g) => !(ev.regs[g.reg]! > 0));
      };
      const layoutSame = (v: number) => {
        const tr = kernelTable(ex, at(v));
        return { same: layoutSignature(tr.packed) === b.artifact.topology.signature, faces: tr.packed.info.faces, tr };
      };
      const scan: Array<Record<string, unknown>> = [];
      for (let i = 0; i < cs.n; i += 1) {
        const v = cs.from + ((cs.to - cs.from) * i) / (cs.n - 1);
        const f = failing(v);
        const k = layoutSame(v);
        scan.push({ value: v, guardsFailed: f.map((g) => `${g.name}${g.generic ? '' : ' (hand)'}`), genericFailed: f.filter((g) => g.generic).length, handFailed: f.filter((g) => !g.generic).length, kernelLayoutSame: k.same, kernelFaces: k.faces });
      }
      // bisection: where the first guard fires (host program) and where the kernel's layout changes
      const bisect = (pred: (v: number) => boolean, a: number, z: number) => {
        // pred(a) false, pred(z) true
        for (let i = 0; i < 30; i += 1) {
          const m = (a + z) / 2;
          if (pred(m)) z = m;
          else a = m;
        }
        return [a, z];
      };
      const firstFail = scan.find((r) => (r['guardsFailed'] as string[]).length > 0);
      const firstChange = scan.find((r) => !r['kernelLayoutSame']);
      const lastOk = (pred: (r: Record<string, unknown>) => boolean) => [...scan].reverse().find((r) => pred(r) && scan.indexOf(r) < scan.indexOf(firstFail ?? scan[scan.length - 1]!))!;
      void lastOk;
      const guardAt = firstFail ? bisect((v) => failing(v).length > 0, b.defaults[cs.p]!, firstFail['value'] as number) : undefined;
      const genericAt = bisect((v) => failing(v).some((g) => g.generic), b.defaults[cs.p]!, cs.to);
      const kernelAt = firstChange ? bisect((v) => !layoutSame(v).same, b.defaults[cs.p]!, firstChange['value'] as number) : undefined;
      // pictures: the uniform-driven table with the guard ignored, against the kernel at the same value
      const bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      const truths = cs.pictures.map((v) => layoutSame(v).tr);
      for (const tr of truths) {
        const h = tr.packed.info.bounds;
        for (let i = 0; i < 3; i += 1) ((bb[i] = Math.min(bb[i]!, h[i]!)), (bb[i + 3] = Math.max(bb[i + 3]!, h[i + 3]!)));
      }
      // the rim is where the break is: a close view of the rim
      const T = b.defaults['topRadius']!;
      const H = b.defaults['height']!;
      const view = { az: 20, el: 35, w: 1024, h: 768, bounds: [T - 5, -3, H - 5, T + 3, 3, H + 1] };
      const pics: Array<Record<string, unknown>> = [];
      for (const [i, v] of cs.pictures.entries()) {
        const row = await check(b, ex, at(v), truths[i]!, view, `guard-${ex}-${cs.p}-${v.toFixed(2)}`, `${cs.p} = ${v.toFixed(3)} (guards ${failing(v).length ? 'FAIL' : 'hold'})`);
        row['guardsFailedCount'] = failing(v).length;
        pics.push(row);
        console.log('guard', cs.p, v, JSON.stringify({ failed: failing(v).map((g) => g.name), same: row['kernelLayoutSame'], px: row['pixels'] }));
      }
      out[cs.p] = { scan, firstGuardFiresBetween: guardAt, firstGenericGuardFiresBetween: genericAt, kernelLayoutChangesBetween: kernelAt, firstGuards: firstFail?.['guardsFailed'], pictures: pics };
      console.log('guard', cs.p, JSON.stringify({ guardAt, genericAt, kernelAt }));
    }
    save('guard-stage', out);
  }, 3_600_000);
});

