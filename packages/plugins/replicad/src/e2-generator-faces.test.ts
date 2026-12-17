// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * E2 (brep-kernel-free-coverage-options): generator face kinds on revolved models. Disposable spike code, never
 * merged. Code under out/research/brep-wgsl-field-rendering-blueprint/e2/ (copies of lift-coverage-3, gallery and
 * rt-booleans code, plus the E2 lifter, records, CPU intersector and WGSL).
 *
 *   E2=1 E2_EX=<example> E2_STAGE=pictures|verify [E2_PARAMS=a,b] npx vitest run src/e2-generator-faces.test.ts
 *
 * The lift uses no kernel run: the trace (lift-coverage-3's traced run at the defaults) is evaluated at new values,
 * and the E2 table is built with the base face order. Every kernel run here is a verification run.
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join, relative } from 'node:path';
import { build as esbuild } from 'esbuild';
import { chromium } from 'playwright';
import { describe, it } from 'vitest';
import { esbuildBundler } from '@taucad/esbuild';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import { occtExplicitTessellationDefaults } from '@taucad/occt-core';
import * as replicad from 'replicad';
import { replicadKernel } from '#replicad.kernel.js';
import { normalizeRenderShapes, renderTessellated } from '#utils/render-output.js';
import * as X from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e2/lib/x1/scalar.ts';
import { transformSource } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e2/lib/x1/transform.ts';
import { extractPart, classifyProbes } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e2/lib/s6/occt-extractor.ts';
import { kernelQuery } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e2/lib/kquery.ts';
import { interpret } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e2/gen.ts';
import { e2Part } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e2/records.ts';
import {
  planParts,
  encodeParts,
  kernelBezierParts,
  reverseProbes,
  forwardDistances,
  classPoints,
  genInside,
  cameraRays,
  cpuRay,
  type PartPlan,
  type Gen,
} from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e2/pipeline.ts';

const root = join(import.meta.dirname, '../../../..');
const e2Dir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/e2');
const exampleRoot = join(root, 'libs/tau-examples/src/kernels/replicad');
const EX = process.env['E2_EX'] ?? '';
const STAGE = process.env['E2_STAGE'] ?? 'pictures';
const W = 800;
const H = 600;
const AZ = 35;
const EL = 28;
const FRAME_TIMEOUT = Number(process.env['E2_FRAME_TIMEOUT'] ?? 300) * 1000;
for (const d of ['results', 'png', 'tables', 'logs']) mkdirSync(join(e2Dir, d), { recursive: true });

// ------------------------------------------------------------------ files (gallery layout: untraced timing rewrite)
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
    if (!rel.startsWith(`${EX}/`)) continue;
    const dot = name.lastIndexOf('.');
    const ext = dot === -1 ? '' : name.slice(dot);
    if (!textExtensions.has(ext)) {
      files[`u/${rel}`] = new Uint8Array(readFileSync(path));
      continue;
    }
    let text = readFileSync(path, 'utf8');
    if (name === 'main.ts' && rel.split('/').length === 2 && !/export\s+default/.test(text) && /\b(const|function)\s+main\b/.test(text)) text += '\nexport default main;\n';
    if (!codeExtensions.has(ext) || name.endsWith('.test.ts') || name.endsWith('.geospec.ts')) {
      files[`u/${rel}`] = text;
      continue;
    }
    const isEntry = name === 'main.ts' && rel.split('/').length === 2;
    files[`u/${rel}`] = transformSource(text, rel, 'timing', isEntry, []).code;
  }
};
if (EX) walk(exampleRoot);

// ------------------------------------------------------------------ the live analysis in main's wrapper
const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const colourOf = (hex: unknown): [number, number, number] => {
  if (typeof hex !== 'string' || !hex.startsWith('#')) return [0.55, 0.6, 0.65];
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1, 7);
  return [0, 2, 4].map((i) => linear(Number.parseInt(h.slice(i, i + 2), 16) / 255)) as [number, number, number];
};
const displayMesh = (geometries: any[]) => {
  const verts: number[] = [];
  const idx: number[] = [];
  let faceBase = 0;
  geometries.forEach((g, part) => {
    const tri = g.faces.triangles;
    const total = g.faces.faceGroups.reduce((a: number, x: any) => a + x.count, 0);
    const unit = total === tri.length ? 1 : total * 3 === tri.length ? 3 : 1;
    const v = g.faces.vertices as ArrayLike<number>;
    const n = g.faces.normals as ArrayLike<number>;
    const base = verts.length / 8;
    const vid = new Int32Array(v.length / 3).fill(-1);
    g.faces.faceGroups.forEach((grp: any, k: number) => {
      for (let i = grp.start * unit; i < (grp.start + grp.count) * unit; i++) vid[tri[i]!] = faceBase + k + 1;
    });
    const f32 = new Float32Array(1);
    const u32 = new Uint32Array(f32.buffer);
    for (let i = 0; i < v.length / 3; i++) {
      verts.push(v[i * 3]!, v[i * 3 + 1]!, v[i * 3 + 2]!, n[i * 3] ?? 0, n[i * 3 + 1] ?? 0, n[i * 3 + 2] ?? 1);
      u32[0] = Math.max(vid[i]!, 0);
      verts.push(f32[0]!);
      u32[0] = part;
      verts.push(f32[0]!);
    }
    for (let i = 0; i < tri.length; i++) idx.push(base + tri[i]!);
    faceBase += g.faces.faceGroups.length;
  });
  const buf = new Uint8Array(8 + verts.length * 4 + idx.length * 4);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, verts.length / 8, true);
  dv.setUint32(4, idx.length, true);
  new Float32Array(buf.buffer, 8, verts.length).set(verts);
  new Uint32Array(buf.buffer, 8 + verts.length * 4, idx.length).set(idx);
  return { buf, faces: faceBase };
};

type Live = {
  parts: any[];
  mesh?: Uint8Array;
  linTol?: number;
  meshFaces?: number;
  faceTol: number[][];
  liveSamples: number[][][];
  liveEdge: number[][][];
  reverse?: Array<{ part: number; face: number; dFace: number[] }>;
  kq?: any;
  ms: Record<string, number>;
  error?: string;
};
/** Set before a kernel run: what to ask the live shapes (given the extracted parts). */
const hook: {
  wantMesh: boolean;
  plans?: (parts: any[]) => PartPlan[];
  classReq?: (parts: any[], plans: PartPlan[]) => { points: number[]; rays: number[]; len: number; near: number } | undefined;
} = { wantMesh: true };
let pending: Live | undefined;

X.setFingerprint((result: unknown) => {
  const ms: Record<string, number> = {};
  try {
    const oc = (replicad as any).getOC();
    const r: any = result;
    const input = r && !Array.isArray(r) && !r.wrapped && Array.isArray(r.shapes) ? r.shapes : r;
    const shapes = normalizeRenderShapes(input as any).filter((s) => s.shape && typeof (s.shape as { mesh?: unknown }).mesh === 'function');
    let t0 = performance.now();
    let lin = 0.05;
    let angRad = 0.2;
    let mesh: Uint8Array | undefined;
    let meshFaces: number | undefined;
    if (hook.wantMesh) {
      const rendered = renderTessellated(shapes as any, { request: { tessellation: 'high', explicitDefaults: occtExplicitTessellationDefaults.preview }, collectBrepEdges: true, openCascade: oc } as any);
      const geometries = rendered.geometries.filter((g: any) => g.format === 'replicad');
      lin = rendered.tessellation.linearTolerance;
      angRad = (rendered.tessellation.angularTolerance * Math.PI) / 180;
      const dm = displayMesh(geometries);
      mesh = dm.buf;
      meshFaces = dm.faces;
      ms.tessellate = performance.now() - t0;
    }
    t0 = performance.now();
    const parts: any[] = [];
    const faceShapes: any[][] = [];
    for (const s of shapes) {
      const { part } = extractPart(oc, (s.shape as any).wrapped, { name: s.name, colour: colourOf(s.color), linearTolerance: lin, angularToleranceRad: angRad, keepFaces: (fs: any[]) => faceShapes.push(fs) });
      parts.push(part);
    }
    ms.extract = performance.now() - t0;
    t0 = performance.now();
    // live samples of each kernel face on its own stored surface (BRepAdaptor_Surface over the face's UV bounds;
    // planes: only their edges) and each face's tolerance
    const faceTol: number[][] = [];
    const liveSamples: number[][][] = [];
    const liveEdge: number[][][] = [];
    faceShapes.forEach((fs, pi) => {
      faceTol.push([]);
      liveSamples.push([]);
      liveEdge.push([]);
      fs.forEach((f: any, fi: number) => {
        // the face's kernel tolerance band: the largest tolerance of the face, its edges and its vertices
        let tol = Number.NaN;
        try {
          tol = oc.BRep_Tool.Tolerance(f);
          const TA = oc.TopAbs_ShapeEnum;
          for (const [kind, cast] of [[TA.TopAbs_EDGE, 'Edge'], [TA.TopAbs_VERTEX, 'Vertex']] as const) {
            const ex = new oc.TopExp_Explorer(f, kind, TA.TopAbs_SHAPE);
            for (; ex.More(); ex.Next()) tol = Math.max(tol, oc.BRep_Tool.Tolerance(oc.TopoDS[cast](ex.Current())));
            ex.delete();
          }
        } catch {
          /* overload missing */
        }
        faceTol[pi]!.push(tol);
        const pts: number[] = [];
        const ad = new oc.BRepAdaptor_Surface(f, true);
        if (parts[pi].faces[fi].surface.kind !== 'plane') {
          const u0 = ad.FirstUParameter();
          const u1 = ad.LastUParameter();
          const v0 = ad.FirstVParameter();
          const v1 = ad.LastVParameter();
          for (let i = 0; i <= 8; i++)
            for (let j = 0; j <= 8; j++) {
              const p = ad.Value(u0 + ((u1 - u0) * i) / 8, v0 + ((v1 - v0) * j) / 8);
              pts.push(p.X(), p.Y(), p.Z());
              p.delete();
            }
        }
        ad.delete();
        const ep: number[] = [];
        for (const e of parts[pi].edges ?? []) {
          if (e.faceA !== fi && e.faceB !== fi) continue;
          const src: number[] = e.samples?.length ? e.samples : e.points;
          for (let k = 0; k < src.length; k += 3) ep.push(src[k]!, src[k + 1]!, src[k + 2]!);
        }
        liveSamples[pi]!.push(pts);
        liveEdge[pi]!.push(ep);
      });
    });
    ms.samples = performance.now() - t0;
    let reverse: Live['reverse'];
    let kq: any;
    if (hook.plans) {
      t0 = performance.now();
      const plans = hook.plans(parts);
      const req = reverseProbes(plans);
      reverse = req.map((q) => ({ part: q.part, face: q.face, dFace: classifyProbes(oc, faceShapes[q.part] ?? [], [{ face: q.face, pts: q.pts }])[0]!.dFace }));
      ms.reverse = performance.now() - t0;
      const cq = hook.classReq?.(parts, plans);
      if (cq) {
        t0 = performance.now();
        kq = kernelQuery(oc, shapes.map((s) => (s.shape as any).wrapped), cq);
        ms.kquery = performance.now() - t0;
      }
    }
    for (const fs of faceShapes) for (const f of fs) f.delete();
    pending = { parts, mesh, linTol: lin, meshFaces, faceTol, liveSamples, liveEdge, reverse, kq, ms };
  } catch (error) {
    pending = { parts: [], faceTol: [], liveSamples: [], liveEdge: [], ms, error: String((error as Error)?.stack ?? error).slice(0, 1500) };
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
let kernelRuns = 0;
const KERNEL_TIMEOUT = Number(process.env['E2_KERNEL_TIMEOUT'] ?? 600) * 1000;
const withTimeout = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`timeout: ${what} took longer than ${ms / 1000} s`)), ms))]);
const runKernel = async (parameters?: Record<string, unknown>) => {
  pending = undefined;
  X.resetState();
  X.resetObjects();
  X.state.enabled = false;
  X.state.resolve = false;
  kernelRuns += 1;
  const t0 = performance.now();
  let ok = false;
  let issues: string | undefined;
  const document = client.open({ source: { path: `u/${EX}/main.ts` }, ...(parameters ? { parameters } : {}), watch: false });
  try {
    const outcome = (await withTimeout(document.evaluation(), KERNEL_TIMEOUT, 'kernel run')) as any;
    ok = Boolean(outcome?.evaluation?.success);
    if (!ok) issues = JSON.stringify(outcome?.evaluation?.issues ?? outcome)?.slice(0, 1500);
  } catch (error) {
    issues = String(error).slice(0, 1500);
  } finally {
    document.close();
  }
  const ms = performance.now() - t0;
  const live = pending as Live | undefined;
  X.resetObjects();
  return { ok: ok && !!live && !live.error, issues: issues ?? live?.error ?? (live ? undefined : 'main wrapper never ran'), ms, live };
};

// ------------------------------------------------------------------ browser
const blobs = new Map<string, Uint8Array>();
const startPage = async (patch: Array<[string, string]> = []) => {
  const bundle = await esbuild({ entryPoints: [join(e2Dir, 'page.ts')], bundle: true, format: 'iife', platform: 'browser', target: 'es2022', write: false });
  const js = bundle.outputFiles[0]!.text;
  const server = http
    .createServer((q, r) => {
      const url = q.url ?? '/';
      if (url === '/') {
        r.setHeader('content-type', 'text/html');
        r.end('<!doctype html><html><body><script src="/page.js"></script></body></html>');
      } else if (url === '/page.js') {
        r.setHeader('content-type', 'text/javascript');
        r.end(js);
      } else if (url.startsWith('/blob/') && blobs.has(url.slice(6))) {
        const b = blobs.get(url.slice(6))!;
        r.setHeader('content-type', 'application/octet-stream');
        r.end(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
      } else {
        r.statusCode = 404;
        r.end();
      }
    })
    .listen(0);
  const port = (server.address() as any).port;
  const browser = await chromium.launch({
    executablePath: '/opt/pw-browsers/chromium',
    args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader'],
  });
  const page = await browser.newPage({ deviceScaleFactor: 1, viewport: { width: W, height: H } });
  const pageErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(m.text().slice(0, 300));
  });
  page.setDefaultTimeout(0);
  await page.goto(`http://localhost:${port}/`);
  const call = async <T,>(fn: string, ...args: unknown[]): Promise<T> => page.evaluate(([f, a]) => ((window as any).s6[f as string] ?? (window as any).x4[f as string])(...(a as unknown[])), [fn, args] as const) as Promise<T>;
  if (patch.length) await call('setWgslPatch', patch);
  const init = await call<any>('init');
  return { browser, server, call, init, pageErrors, version: browser.version() };
};
const put = (name: string, bytes: Uint8Array) => (blobs.set(name, bytes), `/blob/${name}`);
const savePng = (name: string, b64: string) => writeFileSync(join(e2Dir, 'png', name), Buffer.from(b64, 'base64'));
const write = (name: string, o: unknown) => writeFileSync(join(e2Dir, 'results', name), JSON.stringify(o, null, 1));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)]! : Number.NaN;
};
const unionBounds = (parts: any[]): number[] => {
  const bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const p of parts)
    for (const f of p.faces) {
      const b = f.bounds;
      if (!b) continue;
      for (let i = 0; i < 3; i++) ((bb[i] = Math.min(bb[i]!, b[i]!)), (bb[i + 3] = Math.max(bb[i + 3]!, b[i + 3]!)));
    }
  return bb;
};

// ------------------------------------------------------------------ generator side
const trace = EX ? JSON.parse(readFileSync(join(e2Dir, 'traces', `${EX}.json`), 'utf8')) : undefined;
const defaults: Record<string, number> = {};
const defaultsAll: Record<string, unknown> = {};
if (trace) for (const [k, v] of Object.entries<any>(trace.params)) ((defaultsAll[k] = v.value), typeof v.value === 'number' && (defaults[k] = v.value));

type Assign = Array<{ solidId: number | null; tags: Array<string | null>; th?: Array<[number, number] | undefined> }>;
const assignmentOf = (plans: PartPlan[]): Assign => plans.map((p) => ({ solidId: p.solidId, tags: p.matches.map((m) => m.elem), th: p.matches.map((m) => m.th) }));
/** The lift at new values (no kernel run): base face order and element assignment, records from the generator. */
const liftAt = (gen: Gen, baseParts: any[], assign: Assign): { plans: PartPlan[]; parts: any[] } => {
  const plans: PartPlan[] = baseParts.map((bp, pi) => {
    const a = assign[pi]!;
    const s = a.solidId === null ? undefined : gen.solids.get(a.solidId);
    if (!s) return { part: pi, solidId: null, matches: [], missing: ['no solid'], e2: { ...bp, faces: bp.faces.map((f: any) => ({ ...f, e2: 'kept' })) } };
    const matches = a.tags.map((t, fi) => ({ face: fi, elem: t, dist: 0, second: Infinity, th: a.th?.[fi] ?? undefined }));
    const r = e2Part(bp, s, matches);
    return { part: pi, solidId: a.solidId, solid: s, matches, missing: r.missing, e2: r.part };
  });
  return { plans, parts: plans.map((p) => p.e2) };
};

/** Compare one kernel run (live answers) with the lift at the same values. */
const compareLive = (live: Live, lifted: { plans: PartPlan[]; parts: any[] }, assign: Assign, gen: Gen, cls: { pts: number[]; kind: string[] }, rays: { rays: number[]; len: number }) => {
  const out: any = {};
  // identity: the kernel's own faces matched to the generator's elements must give the base assignment
  const kPlans = planParts(gen, live.parts);
  const kAssign = assignmentOf(kPlans);
  const layout =
    live.parts.length === assign.length &&
    kAssign.every((a, i) => a.solidId === assign[i]!.solidId && a.tags.length === assign[i]!.tags.length && a.tags.every((t, j) => t === assign[i]!.tags[j]));
  out.layout = layout;
  if (!layout) out.layoutWhy = JSON.stringify(kAssign.map((a, i) => ({ part: i, kernel: a, base: assign[i] }))).slice(0, 1200);
  out.missing = lifted.plans.flatMap((p) => p.missing).slice(0, 10);
  // distances per face: forward (kernel's stored face -> generator element), reverse (generator -> kernel face)
  const faces: any[] = [];
  let maxF = 0;
  let maxR = 0;
  let overTolF = 0;
  let overTolR = 0;
  let over1e6 = 0;
  let maxE = 0;
  live.parts.forEach((p, pi) => {
    const pl = lifted.plans[pi];
    if (!pl) return;
    p.faces.forEach((f: any, fi: number) => {
      // the kernel's stored surface (grid on its UV bounds; planes have none) and, apart, its edge curves
      const grid = forwardDistances(pl, fi, live.liveSamples[pi]?.[fi] ?? []);
      const edge = forwardDistances(pl, fi, live.liveEdge[pi]?.[fi] ?? []);
      const fwd = grid.n ? grid : { max: 0, mean: 0, n: 0 };
      const rv = live.reverse?.find((q) => q.part === pi && q.face === fi)?.dFace ?? [];
      const rmax = rv.reduce((m, x) => Math.max(m, x), 0);
      const rmean = rv.length ? rv.reduce((a, x) => a + x, 0) / rv.length : Number.NaN;
      const tol = live.faceTol[pi]?.[fi] ?? Number.NaN;
      const kind = f.surface.kind;
      const rec = lifted.parts[pi].faces[fi]?.e2;
      faces.push({ part: pi, face: fi, kernelKind: kind, e2: rec, elem: pl.matches[fi]?.elem, fwdMax: fwd.max, fwdMean: fwd.mean, fwdN: fwd.n, edgeMax: edge.max, edgeMean: edge.mean, edgeN: edge.n, revMax: rmax, revMean: rmean, revN: rv.length, tol });
      if (Number.isFinite(fwd.max)) maxF = Math.max(maxF, fwd.max);
      else maxF = Infinity;
      maxR = Math.max(maxR, rmax);
      if (!(fwd.max <= tol)) overTolF++;
      if (!(rmax <= tol)) overTolR++;
      if (!(fwd.max <= 1e-6 && rmax <= 1e-6)) over1e6++;
      if (Number.isFinite(edge.max)) maxE = Math.max(maxE, edge.max);
    });
  });
  Object.assign(out, { faces, maxEdge: maxE, maxFwd: maxF, maxRev: maxR, facesOverTolFwd: overTolF, facesOverTolRev: overTolR, facesOver1e6: over1e6 });
  // classification: generator (meridian even-odd) vs kernel (BRepExtrema; parity of sections near the boundary)
  if (live.kq) {
    const kq = live.kq;
    let mism = 0;
    let mismOutsideBand = 0;
    let maxMismD = 0;
    let undecided = 0;
    const byKind: Record<string, number> = {};
    for (let i = 0; i < cls.pts.length / 3; i++) {
      const P = [cls.pts[i * 3]!, cls.pts[i * 3 + 1]!, cls.pts[i * 3 + 2]!] as [number, number, number];
      const g = genInside(lifted.plans, P);
      let k: boolean | null = kq.inner[i];
      if (kq.parity[i] !== null && kq.parity[i] !== undefined) k = kq.parity[i];
      if (k === null) {
        undecided++;
        continue;
      }
      if (g !== k) {
        mism++;
        byKind[cls.kind[i]!] = (byKind[cls.kind[i]!] ?? 0) + 1;
        const d = kq.dBound[i];
        maxMismD = Math.max(maxMismD, d);
        if (!(d <= kq.tol)) mismOutsideBand++;
      }
    }
    out.classification = { points: cls.pts.length / 3, mismatches: mism, mismatchesOutsideKernelTolBand: mismOutsideBand, maxMismatchDistToBoundary: maxMismD, kernelTol: kq.tol, undecided, byKind, kqMs: kq.ms };
    // rays: CPU at the GPU bounds (N 24, K 20) and dense (N 2048, K 60) against the kernel's section
    const ray = { rays: rays.rays.length / 6, hitMissDisagreeGpuBounds: 0, hitMissDisagreeDense: 0, maxDtGpuBounds: 0, maxDtDense: 0, overTolGpuBounds: 0, overTolDense: 0, bracketsMaxPerRay: 0, evalsMeanPerRay: 0, cpuMsGpuBounds: 0, cpuMsDense: 0 };
    let evals = 0;
    for (let i = 0; i < rays.rays.length / 6; i++) {
      const o = rays.rays.slice(i * 6, i * 6 + 3) as [number, number, number];
      const d = rays.rays.slice(i * 6 + 3, i * 6 + 6) as [number, number, number];
      const kt = kq.rayT[i];
      let t0 = performance.now();
      const a = cpuRay(lifted.parts, o, d, 24, 20);
      ray.cpuMsGpuBounds += performance.now() - t0;
      t0 = performance.now();
      const b = cpuRay(lifted.parts, o, d, 2048, 60);
      ray.cpuMsDense += performance.now() - t0;
      evals += a.evals;
      ray.bracketsMaxPerRay = Math.max(ray.bracketsMaxPerRay, a.brackets);
      const kHit = Number.isFinite(kt);
      for (const [r, key] of [[a, 'GpuBounds'], [b, 'Dense']] as const) {
        const hit = Number.isFinite(r.t);
        if (hit !== kHit) (ray as any)[`hitMissDisagree${key}`]++;
        else if (hit) {
          const dt = Math.abs(r.t - kt);
          (ray as any)[`maxDt${key}`] = Math.max((ray as any)[`maxDt${key}`], dt);
          if (dt > kq.tol) (ray as any)[`overTol${key}`]++;
        }
      }
    }
    ray.evalsMeanPerRay = evals / Math.max(1, rays.rays.length / 6);
    out.rays = ray;
  }
  return out;
};

// ------------------------------------------------------------------ stages
const GPU_DRAW_TOL = (lin?: number) => Math.max(0.05, lin ?? 0.05);

const pictures = async () => {
  const row: any = { example: EX, stage: 'pictures', startedAt: new Date().toISOString(), camera: { az: AZ, el: EL, w: W, h: H, deviceScaleFactor: 1, fovY: 30 } };
  const t0 = performance.now();
  let gen: Gen;
  try {
    gen = interpret(trace, defaults);
  } catch (e) {
    // the lifter refuses the model (a guard outside its closed forms): every face stays the kernel's record
    row.liftRefused = String((e as Error).message).slice(0, 300);
    gen = { solids: new Map(), returned: [], unsupported: [row.liftRefused], guards: [], ev: new Map() } as any;
  }
  row.liftMs = performance.now() - t0;
  row.unsupported = gen.unsupported.slice(0, 20);
  row.guards = gen.guards;
  let basePlans: PartPlan[] | undefined;
  hook.wantMesh = true;
  hook.plans = (parts) => (basePlans = planParts(gen, parts));
  let cls: any;
  let rays: any;
  hook.classReq = (parts, plans) => {
    if (process.env['E2_NOKQ'] === '1') return undefined;
    const b = unionBounds(plans.map((p) => p.e2));
    const scale = Math.max(b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!);
    cls = classPoints(plans, b, 400, [1e-4 * scale, 1e-2]);
    rays = cameraRays(b, AZ, EL, W, H, 40, 30);
    return { points: cls.pts, rays: rays.rays, len: rays.len, near: 1e-3 * scale };
  };
  const run = await runKernel(defaultsAll);
  row.kernelMs = run.ms;
  if (!run.ok || !run.live) {
    row.error = `kernel failed: ${run.issues}`;
    write(`${EX}.pictures.json`, row);
    return;
  }
  const live = run.live;
  row.liveMs = live.ms;
  const plans = basePlans!;
  const assign = assignmentOf(plans);
  writeFileSync(join(e2Dir, 'results', `${EX}.assign.json`), JSON.stringify({ assign, kernelParts: live.parts.map((p) => ({ name: p.name, faces: p.faces.length })) }, null, 1));
  // the base kernel parts are the face-order source of every later lift (saved without geometry)
  writeFileSync(join(e2Dir, 'tables', `${EX}.base-parts.json`), JSON.stringify(live.parts));
  row.match = plans.map((p) => ({ part: p.part, solid: p.solidId, ops: p.solid?.ops, faces: p.matches.map((m) => ({ face: m.face, elem: m.elem, dist: m.dist, second: m.second, kernelKind: live.parts[p.part].faces[m.face].surface.kind, e2: p.e2.faces[m.face]?.e2 })), missing: p.missing }));
  const lifted = { plans, parts: plans.map((p) => p.e2) };
  row.compare = compareLive(live, lifted, assign, gen, cls, rays);
  write(`${EX}.pictures.json`, row);
  const e2Bytes = encodeParts(lifted.parts);
  writeFileSync(join(e2Dir, 'tables', `${EX}.e2.tft`), e2Bytes);
  const kb = kernelBezierParts(live.parts);
  row.kernelRevolutionFacesAsBezier = kb.converted;
  const kbBytes = encodeParts(kb.parts);
  row.tableBytes = { e2: e2Bytes.byteLength, kernelBezier: kbBytes.byteLength };
  const pg = await startPage();
  row.adapter = pg.init.adapter;
  row.compileMessages = pg.init.messages;
  row.browser = pg.version;
  try {
    const lt = await pg.call<any>('loadTable', put('e2', e2Bytes));
    row.packE2 = { faces: lt.info.faces, byKind: lt.info.byKind, notDrawn: lt.info.notDrawn, words: lt.words };
    row.meshLoad = await pg.call('loadMesh', put('m', live.mesh!));
    const bounds = lt.info.bounds as number[];
    const view = { az: AZ, el: EL, w: W, h: H, bounds };
    row.bounds = bounds;
    const fm = await pg.call<any>('frame', 'mesh', view, true);
    row.meshFrameMs = fm.ms;
    await pg.call('keep', 'mesh', 'meshK');
    const ft = await withTimeout(pg.call<any>('frame', 'table', view, true), FRAME_TIMEOUT, 'E2 table frame');
    row.tableFrameMs = ft.ms;
    const tol = GPU_DRAW_TOL(live.linTol);
    const cmp = await pg.call<any>('compare', 'table', 'meshK', { pngs: true, depthTol: tol, diffLabel: 'grey: agree; cyan: E2 table only; magenta: kernel mesh only; orange: another surface' });
    savePng(`${EX}-table.png`, cmp.pngA);
    savePng(`${EX}-mesh.png`, cmp.pngB);
    savePng(`${EX}-diff.png`, cmp.pngDiff);
    const { pngA, pngB, pngDiff, pngPair, pixA, pixB, ...rest } = cmp;
    row.render = {
      mesh: 'rendered',
      table: 'rendered',
      coveredPx: rest.union,
      mismatchPx: rest.mismatch,
      mismatchShare: rest.mismatchShare,
      interiorPx: rest.mismatchInterior,
      interiorShareOfCovered: rest.union ? rest.mismatchInterior / rest.union : 0,
      interiorShareOfMismatch: rest.mismatch ? rest.mismatchInterior / rest.mismatch : 0,
      idOnlyPx: (rest.idOnly as number[]).reduce((a, x) => a + x, 0),
      depthMaxInteriorMm: rest.depthMaxInterior,
      depthOverTolInteriorPx: rest.depthOverInterior,
      depthTolMm: tol,
      meshLinearToleranceMm: live.linTol,
      facesVisibleTable: Object.keys(pixA).length,
      facesVisibleMesh: Object.keys(pixB).length,
      tableFrameMs: ft.ms,
      meshFrameMs: fm.ms,
    };
    row.compareRaw = rest;
    write(`${EX}.pictures.json`, row);
    // kernel table with revolution faces as exact rational Bezier patches (B pass): picture and cost baseline
    const lk = await pg.call<any>('loadTable', put('kb', kbBytes));
    row.packKB = { faces: lk.info.faces, proxies: lk.info.proxies, byKind: lk.info.byKind, notDrawn: lk.info.notDrawn, words: lk.words };
    const fk = await withTimeout(pg.call<any>('frame', 'table', view, true), FRAME_TIMEOUT, 'kernel Bezier table frame');
    const ck = await pg.call<any>('compare', 'table', 'meshK', { pngs: true, depthTol: tol, diffLabel: 'kernel table, revolutions as exact Bezier patches: grey agree; cyan table only; magenta mesh only; orange another surface' });
    savePng(`${EX}-kbez-table.png`, ck.pngA);
    savePng(`${EX}-kbez-diff.png`, ck.pngDiff);
    {
      const { pngA, pngB, pngDiff, pngPair, pixA, pixB, ...r2 } = ck;
      row.kernelBezierRender = { frameMs: fk.ms, coveredPx: r2.union, mismatchPx: r2.mismatch, interiorPx: r2.mismatchInterior, depthMaxInteriorMm: r2.depthMaxInterior };
    }
    // cost: alternating frames, medians; whole model and the faces each pass draws
    const reps = Number(process.env['E2_REPS'] ?? 7);
    const tm: Record<string, number[]> = { e2All: [], kbAll: [], e2G: [], kbB: [], e2A: [], kbA: [] };
    for (let i = 0; i < reps; i++) {
      for (const [key, url, passes] of [
        ['e2All', 'e2', { A: true, B: true, G: true }],
        ['kbAll', 'kb', { A: true, B: true, G: true }],
        ['e2G', 'e2', { A: false, B: false, G: true }],
        ['kbB', 'kb', { A: false, B: true, G: false }],
        ['e2A', 'e2', { A: true, B: false, G: false }],
        ['kbA', 'kb', { A: true, B: false, G: false }],
      ] as const) {
        await pg.call('loadTable', `/blob/${url}`);
        await pg.call('setPasses', passes);
        const f = await withTimeout(pg.call<any>('frame', 'table', view, false), FRAME_TIMEOUT, `cost frame ${key}`);
        tm[key]!.push(f.ms);
      }
    }
    await pg.call('setPasses', { A: true, B: true, G: true });
    const med = Object.fromEntries(Object.entries(tm).map(([k, v]) => [k, median(v)]));
    row.cost = { reps, medianMs: med, samples: tm, ratioWholeModel: med.e2All! / med.kbAll!, ratioGeneratorVsBezierPass: med.e2G! / med.kbB!, note: 'Chromium SwiftShader (software WebGPU, no GPU hardware), 4 cores shared with two other agents' };
  } catch (e) {
    row.error = String((e as Error).stack ?? e).slice(0, 1500);
  }
  row.pageErrors = pg.pageErrors;
  row.gpuErrors = ((await pg.call<any>('counters').catch(() => ({}))) as any).errors;
  row.kernelRuns = kernelRuns;
  row.finishedAt = new Date().toISOString();
  write(`${EX}.pictures.json`, row);
  await pg.browser.close();
  pg.server.close();
};

const STEPS = [0.02, -0.02, 0.05, -0.05, 0.1, -0.1, 0.01, -0.01, 0.2, -0.2, 0.005, -0.005, 0.3, -0.3];
const verify = async () => {
  const want = (process.env['E2_PARAMS'] ?? '').split(',').filter(Boolean);
  const pics = process.env['E2_PICS'] ?? 'all';
  const baseParts = JSON.parse(readFileSync(join(e2Dir, 'tables', `${EX}.base-parts.json`), 'utf8'));
  const { assign } = JSON.parse(readFileSync(join(e2Dir, 'results', `${EX}.assign.json`), 'utf8'));
  const outName = `${EX}.verify${process.env['E2_TAG'] ? '-' + process.env['E2_TAG'] : ''}.json`;
  const res: any = { example: EX, stage: 'verify', startedAt: new Date().toISOString(), params: [] as any[] };
  const pg = pics === 'none' ? undefined : await startPage();
  /** One value set: lift (no kernel), then the kernel run, then the comparison (and the GPU picture). */
  const check = async (values: Record<string, number>, label: string) => {
    const ch: any = { values };
    const t0 = performance.now();
    const gen = interpret(trace, { ...defaults, ...values });
    if (gen.guards.length || gen.unsupported.length) {
      ch.admitted = false;
      ch.why = [...gen.guards, ...gen.unsupported].slice(0, 3);
      return ch;
    }
    let lifted: ReturnType<typeof liftAt>;
    try {
      lifted = liftAt(gen, baseParts, assign);
    } catch (e) {
      ch.admitted = false;
      ch.why = [String((e as Error).message)];
      return ch;
    }
    ch.admitted = true;
    ch.liftMs = performance.now() - t0;
    const runsBefore = kernelRuns;
    hook.wantMesh = !!pg;
    hook.plans = () => lifted.plans;
    let cls: any;
    let rays: any;
    hook.classReq = () => {
      const b = unionBounds(lifted.parts);
      const scale = Math.max(b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!);
      cls = classPoints(lifted.plans, b, 300, [1e-4 * scale, 1e-2]);
      rays = cameraRays(b, AZ, EL, W, H, 20, 15);
      return { points: cls.pts, rays: rays.rays, len: rays.len, near: 1e-3 * scale };
    };
    const run = await runKernel({ ...defaultsAll, ...values });
    ch.kernelRunsForVerification = kernelRuns - runsBefore;
    ch.kernelMs = run.ms;
    if (!run.ok || !run.live) {
      ch.kernelOk = false;
      ch.issues = run.issues;
      return ch;
    }
    ch.kernelOk = true;
    Object.assign(ch, compareLive(run.live, lifted, assign, gen, cls, rays));
    if (pg) {
      try {
        const bytes = encodeParts(lifted.parts);
        const lt = await pg.call<any>('loadTable', put('v', bytes));
        await pg.call('loadMesh', put('vm', run.live.mesh!));
        const view = { az: AZ, el: EL, w: W, h: H, bounds: lt.info.bounds };
        await pg.call<any>('frame', 'mesh', view, true);
        await pg.call('keep', 'mesh', 'meshK');
        const ft = await withTimeout(pg.call<any>('frame', 'table', view, true), FRAME_TIMEOUT, 'verify frame');
        const tol = GPU_DRAW_TOL(run.live.linTol);
        const cmp = await pg.call<any>('compare', 'table', 'meshK', { pngs: label !== '', depthTol: tol, diffLabel: `E2 at ${JSON.stringify(values)} vs kernel mesh` });
        if (label) {
          savePng(`${EX}-${label}-table.png`, cmp.pngA);
          savePng(`${EX}-${label}-diff.png`, cmp.pngDiff);
        }
        ch.gpu = { frameMs: ft.ms, coveredPx: cmp.union, mismatchPx: cmp.mismatch, interiorPx: cmp.mismatchInterior, depthMaxInteriorMm: cmp.depthMaxInterior, depthOverTolInteriorPx: cmp.depthOverInterior, depthTolMm: tol };
      } catch (e) {
        ch.gpu = { error: String((e as Error).message).slice(0, 300) };
      }
    }
    return ch;
  };
  const params = want.length ? want : Object.keys(defaults);
  const admittedOf: Record<string, number> = {};
  for (const p of params) {
    const d = defaults[p];
    if (typeof d !== 'number') continue;
    const row: any = { param: p, default: d, checks: [] as any[], rejected: [] as string[] };
    const intLike = Number.isInteger(d) && /count|num|teeth|segments|sides|rows|cols|steps|slots|holes|blades|spokes|fins/i.test(p);
    for (const s of STEPS) {
      if (row.checks.length >= 5) break;
      let v = d + s * Math.max(Math.abs(d), 1);
      if (intLike) v = Math.round(v);
      if (v === d || row.checks.some((c: any) => c.values[p] === v)) continue;
      const ch = await check({ [p]: v }, row.checks.length === 0 ? `${p}` : '');
      if (!ch.admitted) {
        row.rejected.push(`${v}: ${ch.why?.[0]}`);
        continue;
      }
      row.checks.push(ch);
      admittedOf[p] ??= v;
      write(outName, res);
    }
    res.params.push(row);
    write(outName, res);
  }
  if (Object.keys(admittedOf).length >= 2) res.allMoved = await check(admittedOf, 'all-moved');
  res.kernelRuns = kernelRuns;
  res.finishedAt = new Date().toISOString();
  write(outName, res);
  if (pg) {
    await pg.browser.close();
    pg.server.close();
  }
};

/** Debug: GPU ray parameter at listed pixels (logs/<ex>-px.txt) under WGSL constant variants. */
const probeStage = async () => {
  const pts = readFileSync(join(e2Dir, 'logs', `${EX}-px.txt`), 'utf8').trim().split('\n').map((l) => l.split(' ').map(Number));
  const bytes = new Uint8Array(readFileSync(join(e2Dir, 'tables', `${EX}.e2.tft`)));
  const variants: Record<string, Array<[string, string]>> = JSON.parse(process.env['E2_VARIANTS'] ?? '{"base":[]}');
  const out: any = { example: EX, pixels: pts.length, variants: {} };
  for (const [name, patch] of Object.entries(variants)) {
    const pg = await startPage(patch);
    const lt = await pg.call<any>('loadTable', put('e2', bytes));
    const view = { az: AZ, el: EL, w: W, h: H, bounds: lt.info.bounds };
    const f = await withTimeout(pg.call<any>('frame', 'table', view, true), FRAME_TIMEOUT, 'probe frame');
    out.variants[name] = { frameMs: f.ms, messages: pg.init.messages, px: await pg.call('probe', 'table', pts) };
    write(`${EX}.probe.json`, out);
    await pg.browser.close();
    pg.server.close();
  }
  if (process.env['E2_PROBE_REF'] === '1') {
    // the references at the same pixels: the kernel-Bezier table and the kernel mesh (one kernel run)
    const baseParts = JSON.parse(readFileSync(join(e2Dir, 'tables', `${EX}.base-parts.json`), 'utf8'));
    hook.wantMesh = true;
    hook.plans = undefined;
    hook.classReq = undefined;
    const run = await runKernel(defaultsAll);
    const pg = await startPage();
    const lt = await pg.call<any>('loadTable', put('e2', bytes));
    const view = { az: AZ, el: EL, w: W, h: H, bounds: lt.info.bounds };
    await pg.call('loadTable', put('kb', encodeParts(kernelBezierParts(baseParts).parts)));
    await pg.call<any>('frame', 'table', view, true);
    out.kernelBezier = await pg.call('probe', 'table', pts);
    await pg.call('loadMesh', put('m', run.live!.mesh!));
    await pg.call<any>('frame', 'mesh', view, true);
    out.mesh = await pg.call('probe', 'mesh', pts);
    await pg.call('keep', 'mesh', 'meshK');
    await pg.call('keep', 'table', 'kbK');
    await pg.call('loadTable', put('e2', bytes));
    await pg.call<any>('frame', 'table', view, true);
    out.worstE2vsMesh = await pg.call('worst', 'table', 'meshK', 30);
    out.worstKBvsMesh = await pg.call('worst', 'kbK', 'meshK', 10);
    out.worstE2vsKB = await pg.call('worst', 'table', 'kbK', 10);
    write(`${EX}.probe.json`, out);
    await pg.browser.close();
    pg.server.close();
  }
};

describe.runIf(process.env['E2'] === '1')('e2 generator faces', () => {
  it(`${STAGE} ${EX}`, async () => {
    if (STAGE === 'pictures') await pictures();
    else if (STAGE === 'verify') await verify();
    else if (STAGE === 'probe') await probeStage();
  }, 24 * 3600_000);
});
