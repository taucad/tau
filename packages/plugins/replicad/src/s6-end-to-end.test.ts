// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * S6 spike harness (brep-wgsl-field-rendering-blueprint, lane s6-end-to-end). Disposable, never merged.
 * Replicad example source -> kernel in Node -> S2 extractor (S6 copy) -> binary face table -> one fixed WGSL program
 * set in real WebGPU (Chromium, SwiftShader adapter, driven by Playwright from this process), beside the kernel's own
 * tessellation drawn from the same camera. Stages (S6_STAGES, comma list): pictures, edits, sweep, pose.
 * Run (from packages/plugins/replicad): S6=1 S6_STAGES=pictures npx vitest run src/s6-end-to-end.test.ts --typecheck.enabled=false
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { build as esbuild, transformSync } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as replicad from 'replicad';
import initOpenCascade from 'replicad-opencascadejs/single/init';
import { occtExplicitTessellationDefaults } from '@taucad/occt-core';
import { normalizeRenderShapes, renderTessellated } from '#utils/render-output.js';
import { convertReplicadGeometriesToGltf } from '#utils/replicad-to-gltf.js';
import type { GeometryReplicad } from '#replicad.types.js';
import { encodeTable } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s6/face-table.ts';
import type { PartInput } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s6/face-table.ts';
import { extractPart } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s6/occt-extractor.ts';

const root = join(import.meta.dirname, '../../../..');
const s6 = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/s6');
const examples = join(root, 'libs/tau-examples/src/kernels/replicad');
const resultsDir = join(s6, 'results');
const pngDir = join(s6, 'png');
const tablesDir = join(s6, 'tables');
const stages = (process.env['S6_STAGES'] ?? 'pictures').split(',');
const tag = process.env['S6_TAG'] ?? 'run';
const only = process.env['S6_ONLY']?.split(',');

type Project = { main: (p?: unknown) => unknown; defaultParams: Record<string, unknown>; exports: Record<string, unknown> };
const load = (example: string): Project => {
  const source = readFileSync(join(examples, example, 'main.ts'), 'utf8');
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' });
  const module = { exports: {} as Record<string, unknown> };
  const requireShim = (id: string): unknown => {
    if (id === 'replicad') return replicad;
    throw new Error(`unexpected import ${id}`);
  };
  new Function('require', 'module', 'exports', code)(requireShim, module, module.exports);
  const exp = module.exports as { default: Project['main']; defaultParams: Record<string, unknown> };
  return { main: exp.default, defaultParams: exp.defaultParams, exports: module.exports };
};

const build = (project: Project, params: Record<string, unknown>) =>
  normalizeRenderShapes(project.main(structuredClone(params))).filter(
    (s) => s.shape && typeof (s.shape as { mesh?: unknown }).mesh === 'function',
  );
type Shapes = ReturnType<typeof build>;

const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const colourOf = (hex: unknown): [number, number, number] => {
  if (typeof hex !== 'string' || !hex.startsWith('#')) return [0.5, 0.5, 0.5];
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1, 7);
  return [0, 2, 4].map((i) => linear(Number.parseInt(h.slice(i, i + 2), 16) / 255)) as [number, number, number];
};
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? Number.NaN : s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};
const now = () => performance.now();

let oc: any;
let browser: Browser;
let page: Page;
let server: http.Server;
let port = 0;
const blobs = new Map<string, Uint8Array>();
const out: Record<string, unknown> = { stages, startedAt: new Date().toISOString() };

const tolOf = (shapes: Shapes) => {
  const r = renderTessellated(shapes, {
    request: { tessellation: 'high', explicitDefaults: occtExplicitTessellationDefaults.preview },
    collectBrepEdges: true,
    openCascade: oc,
  });
  return { lin: r.tessellation.linearTolerance, angRad: (r.tessellation.angularTolerance * Math.PI) / 180, tess: r.tessellation };
};

/** Table path after the kernel: S2 extractor per part, then the binary writer. */
const extract = (shapes: Shapes, tol: { lin: number; angRad: number }, build: Record<string, unknown>) => {
  const t0 = now();
  const parts: PartInput[] = [];
  const failures: string[] = [];
  for (const s of shapes) {
    const { part, stats } = extractPart(oc, (s.shape as { wrapped: unknown }).wrapped, {
      name: s.name,
      colour: colourOf(s.color),
      linearTolerance: tol.lin,
      angularToleranceRad: tol.angRad,
    });
    parts.push(part);
    failures.push(...stats.failures);
  }
  const t1 = now();
  const enc = encodeTable({ build, tolerance: 0, parts });
  const t2 = now();
  return { bytes: enc.bytes, extractMs: t1 - t0, encodeMs: t2 - t1, failures, faces: parts.reduce((a, p) => a + p.faces.length, 0) };
};

/** Mesh path after the kernel: the production tessellation and GLB packing (as S2 timed it). */
const meshPath = (shapes: Shapes) => {
  const t0 = now();
  const rendered = renderTessellated(shapes, {
    request: { tessellation: 'high', explicitDefaults: occtExplicitTessellationDefaults.preview },
    collectBrepEdges: true,
    openCascade: oc,
  });
  const t1 = now();
  const geometries = rendered.geometries.filter((g): g is GeometryReplicad => g.format === 'replicad');
  const glb = convertReplicadGeometriesToGltf({ geometries, format: 'glb', includeTauTopology: true });
  const t2 = now();
  return { geometries, glb, tessMs: t1 - t0, glbMs: t2 - t1, triangles: rendered.tessellation.triangles, tess: rendered.tessellation };
};

/** The kernel's triangles as a display buffer: per vertex position, normal, global face id + 1, part. */
const displayMesh = (geometries: GeometryReplicad[]) => {
  const verts: number[] = [];
  const idx: number[] = [];
  let faceBase = 0;
  let groupUnit = 'indices';
  geometries.forEach((g, part) => {
    const tri = g.faces.triangles;
    const total = g.faces.faceGroups.reduce((a, x) => a + x.count, 0);
    const unit = total === tri.length ? 1 : total * 3 === tri.length ? 3 : 1;
    if (unit === 3) groupUnit = 'triangles';
    const v = g.faces.vertices as ArrayLike<number>;
    const n = g.faces.normals as ArrayLike<number>;
    const base = verts.length / 8;
    const vid = new Int32Array(v.length / 3).fill(-1);
    g.faces.faceGroups.forEach((grp, k) => {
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
  return { buf, faces: faceBase, groupUnit };
};

const put = (name: string, bytes: Uint8Array): string => {
  blobs.set(name, bytes);
  return `/blob/${name}`;
};
const call = async <T,>(fn: string, ...args: unknown[]): Promise<T> =>
  page.evaluate(([f, a]) => (window as any).s6[f as string](...(a as unknown[])), [fn, args] as const) as Promise<T>;
const savePng = (name: string, b64: string): number => {
  const bytes = Buffer.from(b64, 'base64');
  writeFileSync(join(pngDir, name), bytes);
  return bytes.byteLength;
};
const save = (name: string, data: unknown) => writeFileSync(join(resultsDir, `${name}-${tag}.json`), JSON.stringify(data, null, 1));

type Model = { example: string; views: Array<{ az: number; el: number }>; params?: Record<string, unknown> };
const VIEWS = [
  { az: 35, el: 28 },
  { az: 215, el: -24 },
];
const pictureModels: Model[] = [
  'hollow-box',
  't-slot-rail',
  'ibeam',
  'lego',
  'gridfinity-box',
  'drinking-glass',
  'bottle',
  'wavy-vase',
  'helical-gear',
  'six-axis-arm',
  'spur-gearbox',
]
  .filter((e) => !only || only.includes(e))
  .map((example) => ({ example, views: VIEWS }));

describe.runIf(process.env['S6'] === '1')('S6 end to end', () => {
  beforeAll(async () => {
    mkdirSync(resultsDir, { recursive: true });
    mkdirSync(pngDir, { recursive: true });
    mkdirSync(tablesDir, { recursive: true });
    oc = await initOpenCascade();
    replicad.setOC(oc);
    const bundle = await esbuild({ entryPoints: [join(s6, 'gpu/page.ts')], bundle: true, format: 'iife', platform: 'browser', target: 'es2022', write: false });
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
    if (process.env['S6_KEEP_DANGLING'] === '1') await page.evaluate(() => ((globalThis as any).S6_KEEP_DANGLING = true));
    const init = await call<Record<string, unknown>>('init');
    out['init'] = init;
    out['browserVersion'] = browser.version();
    const src = await call<Record<string, string>>('wgslSources');
    for (const [k, v] of Object.entries(src)) writeFileSync(join(s6, `s6-${k}.wgsl`), v);
    console.log('init', JSON.stringify(init));
  }, 600_000);

  afterAll(async () => {
    out['countersAtEnd'] = page ? await call('counters') : undefined;
    out['finishedAt'] = new Date().toISOString();
    save('session', out);
    await browser?.close();
    server?.close();
  });

  it.runIf(stages.includes('pictures'))('pictures: table against mesh, two views per model', async () => {
    const rows: Record<string, unknown>[] = [];
    for (const m of pictureModels) {
      const row: Record<string, unknown> = { example: m.example };
      rows.push(row);
      try {
        const project = load(m.example);
        const params = { ...project.defaultParams, ...(m.params ?? {}) };
        const tk = now();
        const shapesT = build(project, params);
        row.kernelMs = now() - tk;
        const tol = tolOf(build(project, params));
        row.tessellation = tol.tess;
        const ex = extract(shapesT, tol, { example: m.example, params });
        writeFileSync(join(tablesDir, `${m.example}.bin`), ex.bytes);
        row.parts = shapesT.length;
        row.tableFaces = ex.faces;
        row.tableBytes = ex.bytes.byteLength;
        row.extractMs = ex.extractMs;
        row.encodeMs = ex.encodeMs;
        row.extractFailures = ex.failures;
        const tk2 = now();
        const shapesM = build(project, params);
        row.kernelMs2 = now() - tk2;
        const mp = meshPath(shapesM);
        row.glbBytes = mp.glb.byteLength;
        row.tessMs = mp.tessMs;
        row.glbMs = mp.glbMs;
        row.triangles = mp.triangles;
        const dm = displayMesh(mp.geometries);
        row.meshFaces = dm.faces;
        row.faceGroupUnit = dm.groupUnit;
        const lt = await call<any>('loadTable', put(`${m.example}.table`, ex.bytes));
        row.load = lt;
        const lm = await call<any>('loadMesh', put(`${m.example}.mesh`, dm.buf));
        row.meshLoad = lm;
        const bounds = lt.info.bounds as number[];
        const views: Record<string, unknown>[] = [];
        const seenT = new Set<number>();
        const seenM = new Map<number, number>();
        for (const [vi, v] of m.views.entries()) {
          const view = { ...v, w: 1024, h: 768, bounds };
          const ft = await call<{ ms: number }>('frame', 'table', view, true);
          const fm = await call<{ ms: number }>('frame', 'mesh', view, true);
          const cmp = await call<any>('compare', 'table', 'mesh', {
            pngs: true,
            labelA: `${m.example}: face table (B2 analytic + Newton Bezier), view ${vi + 1}`,
            labelB: `${m.example}: kernel tessellation (high), view ${vi + 1}`,
            depthTol: Math.max(0.05, tol.lin),
          });
          const base = `${process.env['S6_PNG_PREFIX'] ?? ''}${m.example}-v${vi + 1}`;
          const sizes = {
            table: savePng(`${base}-table.png`, cmp.pngA),
            mesh: savePng(`${base}-mesh.png`, cmp.pngB),
            diff: savePng(`${base}-diff.png`, cmp.pngDiff),
            pair: savePng(`${base}-pair-table-vs-mesh.png`, cmp.pngPair),
          };
          for (const id of Object.keys(cmp.pixA)) seenT.add(Number(id));
          for (const [id, c] of Object.entries(cmp.pixB)) seenM.set(Number(id), (seenM.get(Number(id)) ?? 0) + (c as number));
          const { pngA, pngB, pngDiff, pngPair, pixA, pixB, ...rest } = cmp;
          views.push({ view: v, tableFrameMs: ft.ms, meshFrameMs: fm.ms, pngBytes: sizes, facesVisibleTable: Object.keys(pixA).length, facesVisibleMesh: Object.keys(pixB).length, ...rest });
          console.log(m.example, vi, JSON.stringify({ ft: ft.ms, fm: fm.ms, share: rest.mismatchShare, interior: rest.mismatchInterior, dmax: rest.depthMaxInterior }));
        }
        row.views = views;
        const missing = [...seenM.entries()].filter(([id, c]) => !seenT.has(id) && c >= 3).map(([id, c]) => ({ id, meshPixels: c }));
        row.coverage = {
          facesInTable: ex.faces,
          facesDrawnByProgram: (lt.info.faces as number) - (lt.info.notDrawn as unknown[]).length,
          notDrawn: lt.info.notDrawn,
          visibleInTable: seenT.size,
          visibleInMesh: seenM.size,
          visibleInMeshNotTable: missing,
          hiddenInBothViews: ex.faces - new Set([...seenT, ...seenM.keys()]).size,
        };
      } catch (e) {
        row.error = String((e as Error).stack ?? e);
        console.log('ERROR', m.example, row.error);
      }
      save('pictures', rows);
    }
    out['countersAfterPictures'] = await call('counters');
  }, 7_200_000);

  // ------------------------------------------------------------------------------------------------- edits
  const editPlan: Array<{ example: string; param: string; values: unknown[]; w?: number; h?: number }> = [
    { example: 'hollow-box', param: 'height', values: [55, 60, 65, 70, 45, 50] },
    { example: 'ibeam', param: 'length', values: [900, 1100, 950, 1050, 800, 1000] },
    { example: 'lego', param: 'studHeight', values: [2, 2.2, 1.6, 1.9, 2.4, 1.8] },
    { example: 't-slot-rail', param: 'railLength', values: [1000, 800, 1100, 900, 1300, 1200] },
    { example: 'drinking-glass', param: 'height', values: [150, 130, 160, 145, 120, 140] },
    { example: 'gridfinity-box', param: 'xSize', values: [3, 1, 2, 3, 1, 2] },
    { example: 'bottle', param: 'height', values: [80, 60, 75, 90, 65, 70], w: 512, h: 384 },
  ].filter((e) => !only || only.includes(e.example));

  it.runIf(stages.includes('edits'))('edits: kernel, extract, upload, frame against kernel, tessellate, GLB', async () => {
    const rows: Record<string, unknown>[] = [];
    const before = await call<any>('counters');
    let firstFrameDone = false;
    let afterFirst: any;
    for (const plan of editPlan) {
      const project = load(plan.example);
      const tol = tolOf(build(project, project.defaultParams));
      const w = plan.w ?? 1024;
      const h = plan.h ?? 768;
      let bounds: number[] | undefined;
      const edits: Record<string, unknown>[] = [];
      for (const [k, value] of [project.defaultParams[plan.param], ...plan.values].entries()) {
        const params = { ...project.defaultParams, [plan.param]: value };
        const e: Record<string, unknown> = { value };
        const order = k % 2 === 0 ? ['table', 'mesh'] : ['mesh', 'table'];
        let bytes: Uint8Array | undefined;
        let meshBuf: Uint8Array | undefined;
        for (const which of order) {
          const t0 = now();
          const shapes = build(project, params);
          const kernelMs = now() - t0;
          if (which === 'table') {
            const ex = extract(shapes, tol, {});
            bytes = ex.bytes;
            Object.assign(e, { kernelTableMs: kernelMs, extractMs: ex.extractMs + ex.encodeMs, tableBytes: ex.bytes.byteLength, faces: ex.faces });
          } else {
            const mp = meshPath(shapes);
            Object.assign(e, { kernelMeshMs: kernelMs, tessMs: mp.tessMs, glbMs: mp.glbMs, glbBytes: mp.glb.byteLength, triangles: mp.triangles });
            meshBuf = displayMesh(mp.geometries).buf;
          }
          for (const s of shapes) (s.shape as { delete?: () => void }).delete?.();
        }
        const lt = await call<any>('loadTable', put(`edit-${plan.example}-${k}`, bytes!));
        bounds ??= lt.info.bounds;
        const view = { az: 35, el: 28, w, h, bounds: bounds! };
        const f = await call<{ ms: number }>('frame', 'table', view, false);
        // the mesh path's own display cost on the same adapter (vertex upload of the kernel triangles, one frame)
        const lm = await call<any>('loadMesh', put(`edit-${plan.example}-${k}-mesh`, meshBuf!));
        const fm = await call<{ ms: number }>('frame', 'mesh', view, false);
        Object.assign(e, { meshUploadMs: lm.uploadMs, meshFrameMs: fm.ms });
        if (!firstFrameDone) {
          firstFrameDone = true;
          afterFirst = await call('counters');
        }
        Object.assign(e, {
          uploadMs: lt.info.decodeMs + lt.info.packMs + lt.info.proxyMs + lt.uploadMs,
          decodeMs: lt.info.decodeMs,
          packMs: lt.info.packMs,
          proxyMs: lt.info.proxyMs,
          writeMs: lt.uploadMs,
          frameMs: f.ms,
          proxies: lt.info.proxies,
          words: lt.words,
        });
        edits.push(e);
        console.log(plan.example, JSON.stringify(e));
      }
      const ed = edits.slice(1);
      const med = (key: string) => median(ed.map((x) => x[key] as number));
      const kernel = median(ed.map((x) => ((x.kernelTableMs as number) + (x.kernelMeshMs as number)) / 2));
      const tablePath = { kernel, extract: med('extractMs'), upload: med('uploadMs'), frame: med('frameMs') };
      const meshPathMed = { kernel, tessellate: med('tessMs'), glb: med('glbMs'), upload: med('meshUploadMs'), frame: med('meshFrameMs') };
      rows.push({
        example: plan.example,
        param: plan.param,
        resolution: [w, h],
        edits,
        medians: { tablePath, meshPath: meshPathMed },
        ratios: {
          extractOverTessGlb: tablePath.extract / (meshPathMed.tessellate + meshPathMed.glb),
          afterKernelTableOverMesh: (tablePath.extract + tablePath.upload) / (meshPathMed.tessellate + meshPathMed.glb),
          wholeEditTableIncFrameOverMeshExFrame: (kernel + tablePath.extract + tablePath.upload + tablePath.frame) / (kernel + meshPathMed.tessellate + meshPathMed.glb),
          wholeEditBothWithUploadAndFrame: (kernel + tablePath.extract + tablePath.upload + tablePath.frame) / (kernel + meshPathMed.tessellate + meshPathMed.glb + meshPathMed.upload + meshPathMed.frame),
          frameTableOverMesh: tablePath.frame / meshPathMed.frame,
          wholeEditTableExFrameOverMeshExFrame: (kernel + tablePath.extract + tablePath.upload) / (kernel + meshPathMed.tessellate + meshPathMed.glb),
        },
      });
      save('edits', { rows, countersBefore: before, countersAfterFirstFrame: afterFirst });
    }
    // 100 more table swaps across every edited model's tables (one frame each, 256 x 192), for the counters
    const names = [...blobs.keys()].filter((k) => k.startsWith('edit-') && !k.endsWith('-mesh'));
    const swaps: number[] = [];
    for (let i = 0; i < 100; i++) {
      const name = names[(i * 7) % names.length]!;
      const lt = await call<any>('loadTable', `/blob/${name}`);
      const f = await call<{ ms: number }>('frame', 'table', { az: 35, el: 28, w: 256, h: 192, bounds: lt.info.bounds }, false);
      swaps.push(f.ms);
    }
    const after = await call<any>('counters');
    save('edits', { rows, countersBefore: before, countersAfterFirstFrame: afterFirst, countersAfter: after, swaps: { count: swaps.length, tables: names.length, frameMedianMs: median(swaps) } });
    out['countersAfterEdits'] = after;
  }, 7_200_000);

  // ------------------------------------------------------------------------------------------------- sweep
  const sweepPlan: Array<{ example: string; param: string; u0: number; u1: number; lo: number; hi: number; checks: number[]; w?: number; h?: number }> = [
    { example: 'hollow-box', param: 'height', u0: 50, u1: 60, lo: 40, hi: 70, checks: [42, 50, 55.5, 63, 70] },
    { example: 'ibeam', param: 'length', u0: 1000, u1: 1100, lo: 800, hi: 1200, checks: [820, 1000, 1050, 1150, 1200] },
    { example: 'lego', param: 'studHeight', u0: 1.8, u1: 2.0, lo: 1.4, hi: 2.6, checks: [1.4, 1.85, 2.1, 2.3, 2.6] },
    { example: 'drinking-glass', param: 'height', u0: 140, u1: 150, lo: 120, hi: 170, checks: [120, 135, 145, 158, 170] },
    { example: 'bottle', param: 'height', u0: 70, u1: 80, lo: 60, hi: 90, checks: [62, 70, 75, 84, 90], w: 512, h: 384 },
  ].filter((e) => !only || only.includes(e.example));

  it.runIf(stages.includes('sweep'))('sweep: parameter as a uniform over base + delta', async () => {
    const rows: Record<string, unknown>[] = [];
    const before = await call<any>('counters');
    for (const plan of sweepPlan) {
      const project = load(plan.example);
      const tol = tolOf(build(project, project.defaultParams));
      const tableAt = (u: number) => {
        const t0 = now();
        const shapes = build(project, { ...project.defaultParams, [plan.param]: u });
        const k = now() - t0;
        const ex = extract(shapes, tol, {});
        for (const s of shapes) (s.shape as { delete?: () => void }).delete?.();
        return { bytes: ex.bytes, kernelMs: k, extractMs: ex.extractMs + ex.encodeMs };
      };
      const A = tableAt(plan.u0);
      const B = tableAt(plan.u1);
      const urlA = put(`sw-${plan.example}-A`, A.bytes);
      const urlB = put(`sw-${plan.example}-B`, B.bytes);
      const setup = await call<any>('blendSetup', urlA, urlB, plan.u0, plan.u1);
      const row: Record<string, unknown> = { example: plan.example, param: plan.param, u0: plan.u0, u1: plan.u1, setup, backgroundSecondSampleMs: B.kernelMs + B.extractMs };
      rows.push(row);
      console.log(plan.example, 'setup', JSON.stringify(setup));
      if (!setup.ok) {
        save('sweep', { rows, countersBefore: before });
        continue;
      }
      // bounds that hold every value of the sweep (camera fixed during the sweep)
      const lo = await call<any>('loadTable', put(`sw-${plan.example}-lo`, tableAt(plan.lo).bytes));
      const hi = await call<any>('loadTable', put(`sw-${plan.example}-hi`, tableAt(plan.hi).bytes));
      const bounds = [0, 1, 2].map((i) => Math.min(lo.info.bounds[i], hi.info.bounds[i])).concat([3, 4, 5].map((i) => Math.max(lo.info.bounds[i], hi.info.bounds[i])));
      const view = { az: 35, el: 28, w: plan.w ?? 1024, h: plan.h ?? 768, bounds };
      await call('blendSetup', urlA, urlB, plan.u0, plan.u1);
      const steps: Record<string, number>[] = [];
      for (let i = 0; i < 30; i++) {
        const u = plan.lo + ((plan.hi - plan.lo) * i) / 29;
        const s = await call<any>('blendStep', u, view, false);
        steps.push({ u, ...s });
      }
      row.steps = steps;
      row.stepMedian = {
        writeMs: median(steps.map((s) => s.writeMs!)),
        blendMs: median(steps.map((s) => s.blendMs!)),
        frameMs: median(steps.map((s) => s.frameMs!)),
        totalMs: median(steps.map((s) => s.totalMs!)),
      };
      const checks: Record<string, unknown>[] = [];
      for (const u of plan.checks) {
        await call('blendSetup', urlA, urlB, plan.u0, plan.u1);
        await call('blendStep', u, view, true);
        await call('keep', 'table', 'blend');
        const truth = tableAt(u);
        const words = await call<any>('wordDiff', put(`sw-${plan.example}-truth`, truth.bytes), u);
        await call('loadTable', `/blob/sw-${plan.example}-truth`);
        await call('frame', 'table', view, true);
        const cmp = await call<any>('compare', 'blend', 'table', {
          pngs: true,
          labelA: `${plan.example}: ${plan.param}=${u} by uniform (base + delta)`,
          labelB: `${plan.example}: ${plan.param}=${u} by kernel`,
          depthTol: 0.01,
        });
        const base = `sweep-${plan.example}-${plan.param}-${u}`;
        savePng(`${base}-pair-uniform-vs-kernel.png`, cmp.pngPair);
        savePng(`${base}-diff.png`, cmp.pngDiff);
        const { pngA, pngB, pngDiff, pngPair, pixA, pixB, ...rest } = cmp;
        checks.push({ u, interpolated: u >= Math.min(plan.u0, plan.u1) && u <= Math.max(plan.u0, plan.u1), kernelMs: truth.kernelMs, extractMs: truth.extractMs, words, ...rest });
        console.log(plan.example, u, JSON.stringify(words), JSON.stringify({ share: rest.mismatchShare, interior: rest.mismatchInterior, dmax: rest.depthMax, dmaxInt: rest.depthMaxInterior }));
      }
      row.checks = checks;
      save('sweep', { rows, countersBefore: before });
    }
    const after = await call<any>('counters');
    save('sweep', { rows, countersBefore: before, countersAfter: after });
    out['countersAfterSweep'] = after;
  }, 7_200_000);

  it.runIf(stages.includes('diag'))('diag: per-face trim structure at two parameter values', async () => {
    const { validateAndDecode } = await import('../../../../out/research/brep-wgsl-field-rendering-blueprint/s6/face-table.ts');
    const ex = process.env['S6_DIAG'] ?? 'bottle:height:70:80';
    const [example, param, a, b] = ex.split(':');
    const project = load(example!);
    const tol = tolOf(build(project, project.defaultParams));
    const seq = (u: number) => {
      const shapes = build(project, { ...project.defaultParams, [param!]: u });
      const t = validateAndDecode(extract(shapes, tol, {}).bytes).table;
      return t.parts.flatMap((p, pi) => p.faces.map((f, fi) => ({ pi, fi, kind: f.surface.kind, curves: f.loops.map((l) => l.curves.map((c) => (c.type === 'bezier' ? `b${c.degree}` : c.type[0])).join('')).join('|'), box: f.box })));
    };
    const A = seq(Number(a));
    const B = seq(Number(b));
    const diffs = A.map((x, i) => ({ x, y: B[i]! })).filter(({ x, y }) => x.curves !== y.curves || x.kind !== y.kind);
    const boxJumps = A.map((x, i) => ({ x, y: B[i]! })).filter(({ x, y }) => x.box.some((v, k) => Math.abs(v - y.box[k]!) > 3));
    save(`diag-${example}-${param}`, { diffs, boxJumps: boxJumps.map(({ x, y }) => ({ pi: x.pi, fi: x.fi, kind: x.kind, a: x.box, b: y.box })) });
    console.log(JSON.stringify(diffs).slice(0, 3000));
  }, 600_000);

  // ------------------------------------------------------------------------------------------------- pose
  it.runIf(stages.includes('pose'))('pose: one joint of six-axis-arm by transform uniform', async () => {
    const project = load('six-axis-arm');
    const before = await call<any>('counters');
    const tol = tolOf(build(project, project.defaultParams));
    const mech = (project.exports['mechanism'] as (p: unknown) => any)(project.defaultParams);
    const shapes0 = build(project, project.defaultParams);
    const names = shapes0.map((s) => s.name);
    // j1 (base yaw about +Z through the origin) moves every link but the base
    const baseShapes: string[] = mech?.links?.base?.shapes ?? ['Base pedestal'];
    const moving = names.map((n, i) => (baseShapes.includes(n) ? -1 : i)).filter((i) => i >= 0);
    const ex0 = extract(shapes0, tol, {});
    const lt = await call<any>('loadTable', put('pose-base', ex0.bytes));
    const b = lt.info.bounds as number[];
    const R = Math.max(...[b[0], b[1], b[3], b[4]].map((x: number) => Math.abs(x)));
    const bounds = [-R, -R, b[2], R, R, b[5]];
    const view = { az: 35, el: 28, w: 1024, h: 768, bounds };
    const rz = (deg: number, sign: number) => {
      const a = (sign * deg * Math.PI) / 180;
      const c = Math.cos(a);
      const s = Math.sin(a);
      return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    };
    const steps: Record<string, number>[] = [];
    for (let i = 0; i < 30; i++) {
      const deg = (90 * i) / 29;
      const t0 = Date.now();
      const writeMs = await call<number>('setPartTransforms', moving.map((part) => ({ part, m: rz(deg, 1) })));
      const f = await call<{ ms: number }>('frame', 'table', view, false);
      steps.push({ deg, writeMs, frameMs: f.ms, roundTripMs: Date.now() - t0 });
    }
    const checks: Record<string, unknown>[] = [];
    for (const deg of [20, 45, 80]) {
      // truth from the kernel
      const t0 = now();
      const shapes = build(project, { ...project.defaultParams, j1: deg });
      const kernelMs = now() - t0;
      const ex = extract(shapes, tol, {});
      const t1 = now();
      const shapesM = build(project, { ...project.defaultParams, j1: deg });
      const kernelMs2 = now() - t1;
      const mp = meshPath(shapesM);
      await call('loadTable', put('pose-truth', ex.bytes));
      await call('setPartTransforms', names.map((_, part) => ({ part, m: rz(0, 1) })));
      await call('frame', 'table', view, true);
      await call('keep', 'table', 'truth');
      const bySign: Record<string, unknown>[] = [];
      for (const sign of [1, -1]) {
        await call('loadTable', put('pose-base', ex0.bytes));
        await call('setPartTransforms', moving.map((part) => ({ part, m: rz(deg, sign) })));
        await call('frame', 'table', view, true);
        const cmp = await call<any>('compare', 'table', 'truth', {
          pngs: sign === 1,
          labelA: `six-axis-arm: j1=${deg} by transform uniform`,
          labelB: `six-axis-arm: j1=${deg} by kernel`,
          depthTol: 0.01,
        });
        if (sign === 1) {
          savePng(`pose-six-axis-arm-j1-${deg}-pair-uniform-vs-kernel.png`, cmp.pngPair);
          savePng(`pose-six-axis-arm-j1-${deg}-diff.png`, cmp.pngDiff);
        }
        const { pngA, pngB, pngDiff, pngPair, pixA, pixB, ...rest } = cmp;
        bySign.push({ sign, ...rest });
      }
      checks.push({ deg, kernelMs, extractMs: ex.extractMs + ex.encodeMs, kernelMs2, tessMs: mp.tessMs, glbMs: mp.glbMs, bySign });
      console.log('pose', deg, JSON.stringify(bySign.map((x: any) => [x.sign, x.mismatchShare, x.depthMax])));
    }
    for (const s of shapes0) (s.shape as { delete?: () => void }).delete?.();
    const after = await call<any>('counters');
    save('pose', {
      names,
      moving,
      steps,
      median: { writeMs: median(steps.map((s) => s.writeMs!)), frameMs: median(steps.map((s) => s.frameMs!)), roundTripMs: median(steps.map((s) => s.roundTripMs!)) },
      checks,
      countersBefore: before,
      countersAfter: after,
    });
    expect(after.errors).toEqual([]);
  }, 7_200_000);
});
