// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * S7 spike harness (brep-wgsl-field-rendering-blueprint, lane s7-fidelity-parity). Disposable, never merged.
 * Replicad example -> kernel in Node on the Replicad fork's rebuilt OpenCascade (native face-table extractor) ->
 * face table, and the same build -> Tau's mesh path (renderTessellated + convertReplicadGeometriesToGltf with
 * TAU_cad_topology) -> GLB parsed back into the mesh view. Both drawn by the S7 copy of S6's renderer in Chromium's
 * software WebGPU, then compared: picking, edges and silhouettes, section and caps, colour, assembly pose, measurement.
 * Run (from packages/plugins/replicad):
 *   S7=1 S7_STAGES=pick,section,assembly,measure npx vitest run src/s7-fidelity-parity.test.ts --typecheck.enabled=false
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { build as esbuild, transformSync } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import * as THREE from 'three';
import * as replicad from 'replicad';
import { occtExplicitTessellationDefaults } from '@taucad/occt-core';
import { normalizeRenderShapes, renderTessellated } from '#utils/render-output.js';
import { convertReplicadGeometriesToGltf } from '#utils/replicad-to-gltf.js';
import type { GeometryReplicad } from '#replicad.types.js';
import {
  encodeFaceTable,
  extractFaceTablePart,
  hasFaceTableExtractor,
  setFaceTableOC,
} from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s7/native/faceTable.ts';
import { getMeshMeasurementFeatures } from '../../../viewer/src/graphics/three/utils/measurement-features.ts';

const root = join(import.meta.dirname, '../../../..');
const s7 = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/s7');
const examples = join(root, 'libs/tau-examples/src/kernels/replicad');
const resultsDir = join(s7, 'results');
const pngDir = join(s7, 'png');
const stages = (process.env['S7_STAGES'] ?? 'pick').split(',');
const tag = process.env['S7_TAG'] ?? 'run';
const only = process.env['S7_ONLY']?.split(',');
const W = Number(process.env['S7_W'] ?? 1024);
const H = Number(process.env['S7_H'] ?? 768);
const forkInit = '/home/user/replicad/packages/replicad-opencascadejs/dist/replicad_single.js';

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
  normalizeRenderShapes(project.main(structuredClone(params))).filter((s) => s.shape && typeof (s.shape as { mesh?: unknown }).mesh === 'function');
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
const blobs = new Map<string, Uint8Array>();
const out: Record<string, unknown> = { stages, startedAt: new Date().toISOString(), resolution: [W, H] };

const renderOf = (shapes: Shapes) =>
  renderTessellated(shapes, {
    request: { tessellation: 'high', explicitDefaults: occtExplicitTessellationDefaults.preview },
    collectBrepEdges: true,
    openCascade: oc,
  });

/** Table: the fork's native extractor, one call per part, at the mesh path's own tolerances (edge polylines). */
const tableOf = (shapes: Shapes, lin: number, angDeg: number) => {
  const t0 = now();
  const parts = shapes.map((s, partIndex) => ({
    name: s.name,
    colour: colourOf(s.color),
    table: extractFaceTablePart((s.shape as { wrapped: unknown }).wrapped, { tolerance: lin, angularTolerance: (angDeg * Math.PI) / 180, partIndex }),
  }));
  const bytes = encodeFaceTable({ build: { s7: true }, parts });
  return { bytes, ms: now() - t0, parts };
};

// ------------------------------------------------------------------------------------------------ GLB -> mesh view
type Glb = { json: any; bin: Uint8Array };
const parseGlb = (glb: Uint8Array): Glb => {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  let o = 12;
  let json: any;
  let bin = new Uint8Array(0);
  while (o < glb.byteLength) {
    const len = dv.getUint32(o, true);
    const type = dv.getUint32(o + 4, true);
    const data = glb.subarray(o + 8, o + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(data));
    else if (type === 0x004e4942) bin = data;
    o += 8 + len;
  }
  return { json, bin };
};
const accessor = (g: Glb, index: number): { data: Float32Array | Uint32Array | Uint16Array; size: number; count: number } => {
  const a = g.json.accessors[index];
  const bv = g.json.bufferViews[a.bufferView];
  const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type as string] as number;
  const off = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const n = a.count * size;
  const copy = g.bin.slice(off, off + n * (a.componentType === 5123 ? 2 : 4));
  const data = a.componentType === 5126 ? new Float32Array(copy.buffer) : a.componentType === 5125 ? new Uint32Array(copy.buffer) : new Uint16Array(copy.buffer);
  return { data, size, count: a.count };
};
const yUpMToZUpMm = (x: number, y: number, z: number): [number, number, number] => [x * 1000, -z * 1000, y * 1000];
const yUpToZUpDir = (x: number, y: number, z: number): [number, number, number] => [x, -z, y];
const u32bits = (u: number): number => new Float32Array(new Uint32Array([u >>> 0]).buffer)[0]!;

/**
 * The mesh view as Tau's GLB carries it: triangles with each face group's TAU_cad_topology faceId, the primitive's
 * material colour, and the LINES primitive's segments with their edgeGroups ids. Ids = ((part << 16) | id) + 1.
 */
const meshViewOf = (glbBytes: Uint8Array, opts: { dropFace?: { part: number; ordinal: number } } = {}) => {
  const g = parseGlb(glbBytes);
  const ext = g.json.extensions?.['TAU_cad_topology'];
  const topo = ext ? JSON.parse(new TextDecoder().decode(g.bin.slice(g.json.bufferViews[ext.topologyBufferView].byteOffset ?? 0, (g.json.bufferViews[ext.topologyBufferView].byteOffset ?? 0) + g.json.bufferViews[ext.topologyBufferView].byteLength))) : undefined;
  const verts: number[] = [];
  const pal: number[] = [];
  const fpi: number[] = [];
  const fpiFaces: number[][] = [];
  const seg: number[] = [];
  const nodes: any[] = g.json.scenes[g.json.scene ?? 0].nodes.map((i: number) => g.json.nodes[i]);
  const names: string[] = [];
  const transformsPresent = nodes.some((n) => n.matrix || n.translation || n.rotation || n.scale);
  let faceCountByPart: number[] = [];
  const edgeUnitObserved: Record<string, unknown>[] = [];
  let triangles = 0;
  nodes.forEach((node, part) => {
    names.push(node.name);
    const mesh = g.json.meshes[node.mesh];
    let faces = 0;
    let colour = [0.5, 0.5, 0.5];
    for (const prim of mesh.primitives) {
      const mode = prim.mode ?? 4;
      if (mode === 4) {
        const pos = accessor(g, prim.attributes.POSITION).data as Float32Array;
        const nor = accessor(g, prim.attributes.NORMAL).data as Float32Array;
        const idx = accessor(g, prim.indices).data;
        const mat = g.json.materials[prim.material];
        colour = mat?.pbrMetallicRoughness?.baseColorFactor?.slice(0, 3) ?? colour;
        const groups: Array<{ faceId: number; start: number; count: number }> = prim.extras?.faceGroups ?? [];
        faces = groups.length;
        const triFace = new Int32Array(idx.length / 3).fill(-1);
        for (const gr of groups) for (let i = gr.start; i < gr.start + gr.count; i += 3) triFace[i / 3] = gr.faceId;
        for (let tIdx = 0; tIdx < idx.length / 3; tIdx++) {
          const fid = triFace[tIdx]!;
          if (opts.dropFace && opts.dropFace.part === part && opts.dropFace.ordinal === fid) continue;
          triangles++;
          for (let k = 0; k < 3; k++) {
            const v = idx[tIdx * 3 + k]!;
            const p = yUpMToZUpMm(pos[v * 3]!, pos[v * 3 + 1]!, pos[v * 3 + 2]!);
            const n = yUpToZUpDir(nor[v * 3]!, nor[v * 3 + 1]!, nor[v * 3 + 2]!);
            verts.push(...p, ...n, u32bits(fid < 0 ? 0 : ((part << 16) | fid) + 1), u32bits(part));
          }
        }
      } else if (mode === 1) {
        const pos = accessor(g, prim.attributes.POSITION).data as Float32Array;
        const groups: Array<{ edgeId: number; start: number; count: number }> = prim.extras?.edgeGroups ?? [];
        const sum = groups.reduce((a, x) => a + x.count, 0);
        const lineUnit = sum === pos.length ? 3 : 1;
        edgeUnitObserved.push({ part, label: prim.extras?.tauEdgeGroupUnit, sumOfCounts: sum, vertices: pos.length / 3, scalars: pos.length, readAs: lineUnit === 3 ? 'scalars' : 'vertices' });
        for (const gr of groups) {
          // The GLB labels these groups 'xyz-scalars-v1', but their start and count are in vertices (they sum to the
          // accessor's vertex count; see the report). Read as vertices: a segment soup in pairs.
          const unit = lineUnit;
          for (let v = gr.start / unit; v + 1 < (gr.start + gr.count) / unit; v += 2) {
            const a = yUpMToZUpMm(pos[v * 3]!, pos[v * 3 + 1]!, pos[v * 3 + 2]!);
            const b = yUpMToZUpMm(pos[(v + 1) * 3]!, pos[(v + 1) * 3 + 1]!, pos[(v + 1) * 3 + 2]!);
            seg.push(...a, u32bits(part), ...b, u32bits(((part << 16) | gr.edgeId) + 1));
          }
        }
      }
    }
    pal.push(colour[0]!, colour[1]!, colour[2]!, 1);
    fpiFaces.push(new Array(faces).fill(part));
    faceCountByPart.push(faces);
  });
  // FPI: part offsets then per-face palette indices
  fpi.push(...new Array(nodes.length).fill(0));
  fpiFaces.forEach((l, pi) => {
    fpi[pi] = fpi.length;
    fpi.push(...l);
  });
  const nv = verts.length / 8;
  const buf = new Uint8Array(8 + verts.length * 4 + nv * 4);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, nv, true);
  dv.setUint32(4, nv, true);
  new Float32Array(buf.buffer, 8, verts.length).set(verts);
  new Uint32Array(buf.buffer, 8 + verts.length * 4, nv).set(Uint32Array.from({ length: nv }, (_, i) => i));
  const scene = new Uint8Array(16 + (pal.length + fpi.length + seg.length) * 4);
  const sv = new DataView(scene.buffer);
  sv.setUint32(0, pal.length, true);
  sv.setUint32(4, fpi.length, true);
  sv.setUint32(8, seg.length, true);
  sv.setUint32(12, nodes.length, true);
  new Float32Array(scene.buffer, 16, pal.length).set(pal);
  new Uint32Array(scene.buffer, 16 + pal.length * 4, fpi.length).set(fpi);
  new Float32Array(scene.buffer, 16 + (pal.length + fpi.length) * 4, seg.length).set(seg);
  return { buf, scene, names, faceCountByPart, triangles, segments: seg.length / 8, palette: pal, transformsPresent, edgeUnitObserved, topology: topo ? { components: topo.components.length, schemaVersion: topo.schemaVersion } : undefined };
};

const meshPathOf = (shapes: Shapes) => {
  const t0 = now();
  const rendered = renderOf(shapes);
  const geometries = rendered.geometries.filter((g): g is GeometryReplicad => g.format === 'replicad');
  const glb = convertReplicadGeometriesToGltf({ geometries, format: 'glb', includeTauTopology: true });
  return { glb, geometries, ms: now() - t0, tess: rendered.tessellation };
};

const put = (name: string, bytes: Uint8Array): string => {
  blobs.set(name, bytes);
  return `/blob/${name}`;
};
const call = async <T,>(fn: string, ...args: unknown[]): Promise<T> =>
  page.evaluate(([f, a]) => (window as any).s7[f as string](...(a as unknown[])), [fn, args] as const) as Promise<T>;
const savePng = (name: string, b64: string): number => {
  const bytes = Buffer.from(b64, 'base64');
  writeFileSync(join(pngDir, name), bytes);
  return bytes.byteLength;
};
const save = (name: string, data: unknown) => writeFileSync(join(resultsDir, `${name}-${tag}.json`), JSON.stringify(data, null, 1));

type Cut = { normal: [number, number, number]; label: string; quadrant?: boolean };
type Model = { example: string; cut: Cut; dropFace?: boolean };
const VIEWS = [
  { az: 35, el: 28 },
  { az: 215, el: -24 },
];
const models: Model[] = [
  { example: 'gridfinity-box', cut: { normal: [1, 0, 0], label: 'x = centre' } },
  { example: 'drinking-glass', cut: { normal: [1, 0, 0], label: 'x = centre' } },
  { example: 'helical-gear', cut: { normal: [0, 0, 1], label: 'z = centre' } },
  { example: 'six-axis-arm', cut: { normal: [1, 0, 0], label: 'x = centre' } },
]
  .filter((m) => !only || only.includes(m.example))
  .map((m) => (process.env['S7_CUT'] === 'z' ? { ...m, cut: { normal: [0, 0, 1], label: 'z = centre' } } : m)) as Model[];

/** Build, extract, mesh, upload both views. */
const prepare = async (m: Model, params?: Record<string, unknown>) => {
  const project = load(m.example);
  const p = { ...project.defaultParams, ...(params ?? {}) };
  const tk = now();
  const shapes = build(project, p);
  const kernelMs = now() - tk;
  const mp = meshPathOf(shapes);
  const lin = mp.tess.linearTolerance;
  const angDeg = mp.tess.angularTolerance;
  const tb = tableOf(shapes, lin, angDeg);
  // I4: native ordinals against the mesh's face groups, in order (replicad hashes)
  const i4 = tb.parts.map((pt, pi) => {
    const fg = mp.geometries[pi]?.faces.faceGroups ?? [];
    const eg = mp.geometries[pi]?.edges.edgeGroups ?? [];
    const fi = Array.from(pt.table.faceIds);
    const ei = Array.from(pt.table.edgeIds);
    return {
      part: pi,
      name: shapes[pi]!.name,
      tableFaces: fi.length,
      meshFaceGroups: fg.length,
      faceIdsEqual: fi.length === fg.length && fi.every((h, k) => h === (fg[k] as { faceId?: number }).faceId),
      tableEdges: ei.length,
      meshEdgeGroups: eg.length,
      edgeIdsEqual: ei.length === eg.length && ei.every((h, k) => h === (eg[k] as { edgeId?: number }).edgeId),
    };
  });
  const mv = meshViewOf(mp.glb);
  const lt = await call<any>('loadTable', put(`${m.example}.table`, tb.bytes));
  const lm = await call<any>('loadMesh', put(`${m.example}.mesh`, mv.buf), put(`${m.example}.scene`, mv.scene));
  return { project, params: p, shapes, kernelMs, mp, tb, i4, mv, lt, lm, lin, angDeg };
};

describe.runIf(process.env['S7'] === '1')('S7 fidelity parity', () => {
  beforeAll(async () => {
    mkdirSync(resultsDir, { recursive: true });
    mkdirSync(pngDir, { recursive: true });
    if (process.env['S7_TAU_OC'] === '1') {
      oc = await (await import('replicad-opencascadejs/single/init')).default();
    } else {
      const factory = (await import(forkInit)).default as (o?: unknown) => Promise<any>;
      oc = await factory({});
    }
    replicad.setOC(oc);
    setFaceTableOC(oc);
    out['nativeExtractor'] = hasFaceTableExtractor();
    if (!hasFaceTableExtractor() && process.env['S7_TAU_OC'] !== '1') throw new Error('fork build has no native extractor');
    const bundle = await esbuild({ entryPoints: [join(s7, 'gpu/page.ts')], bundle: true, format: 'iife', platform: 'browser', target: 'es2022', write: false });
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
    const port = (server.address() as { port: number }).port;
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
    out['init'] = init;
    out['browserVersion'] = browser.version();
    const src = await call<Record<string, string>>('wgslSources');
    for (const [k, v] of Object.entries(src)) writeFileSync(join(s7, `s7-${k}.wgsl`), v);
    console.log('init', JSON.stringify(init));
  }, 600_000);

  afterAll(async () => {
    out['countersAtEnd'] = page ? await call('counters') : undefined;
    out['finishedAt'] = new Date().toISOString();
    save('session', out);
    await browser?.close();
    server?.close();
  });

  it.runIf(stages.includes('glbdebug'))('glb debug', async () => {
    const project = load(only?.[0] ?? 'drinking-glass');
    const shapes = build(project, project.defaultParams);
    const mp = meshPathOf(shapes);
    const g = parseGlb(mp.glb);
    const node = g.json.nodes[g.json.scenes[0].nodes[0]];
    const prims = g.json.meshes[node.mesh].primitives;
    const lp = prims.find((p: any) => p.mode === 1);
    console.log(JSON.stringify(g.json.accessors[lp.attributes.POSITION]), JSON.stringify(g.json.bufferViews[g.json.accessors[lp.attributes.POSITION].bufferView]));
    console.log(JSON.stringify(lp.extras.edgeGroups.slice(0, 4)), 'sum', lp.extras.edgeGroups.reduce((a: number, x: any) => a + x.count, 0), 'last', JSON.stringify(lp.extras.edgeGroups.at(-1)), 'lines', mp.geometries[0]!.edges.lines.length);
    const pos = accessor(g, lp.attributes.POSITION).data;
    console.log(Array.from(pos.slice(0, 12)));
    console.log(Array.from(mp.geometries[0]!.edges.lines.slice(0, 12)), JSON.stringify(mp.geometries[0]!.edges.edgeGroups.slice(0, 4)));
  });

  // --------------------------------------------------------------------------------------------- pick, edges, colour
  it.runIf(stages.includes('pick'))('pick, edges, colour, frame costs', async () => {
    const rows: Record<string, unknown>[] = [];
    for (const m of models) {
      const row: Record<string, unknown> = { example: m.example };
      rows.push(row);
      try {
        const pr = await prepare(m);
        Object.assign(row, {
          parts: pr.shapes.length,
          kernelMs: pr.kernelMs,
          tableBytes: pr.tb.bytes.byteLength,
          extractMs: pr.tb.ms,
          glbBytes: pr.mp.glb.byteLength,
          i4: pr.i4,
          mesh: { triangles: pr.mv.triangles, segments: pr.mv.segments, edgeUnitObserved: pr.mv.edgeUnitObserved, faceCountByPart: pr.mv.faceCountByPart, transformsPresent: pr.mv.transformsPresent, topology: pr.mv.topology, palette: pr.mv.palette },
          table: { faces: pr.lt.info.faces, edges: pr.lt.edges, segments: pr.lt.segments, palette: pr.lt.palette, notDrawn: pr.lt.info.notDrawn, droppedDanglingCurves: pr.lt.info.droppedDanglingCurves },
          tolerance: { lin: pr.lin, angDeg: pr.angDeg },
        });
        await call('setSection', []);
        const bounds = pr.lt.info.bounds as number[];
        const views: Record<string, unknown>[] = [];
        for (const [vi, v] of VIEWS.entries()) {
          const view = { ...v, w: W, h: H, bounds };
          const base = `${m.example}-v${vi + 1}`;
          // picking and colour: plain frames (palette colour, no lines)
          await call('frame', 'table', view, { colour: true }, true);
          await call('keep', 'table', 'tPlain');
          await call('frame', 'mesh', view, { colour: true }, true);
          await call('keep', 'mesh', 'mPlain');
          const pick = await call<any>('comparePick', 'tPlain', 'mPlain', { step: 8, pngs: true, labelA: `${m.example}: face table, palette colour, view ${vi + 1}`, labelB: `${m.example}: Tau GLB (TAU_cad_topology), view ${vi + 1}` });
          const sizes: Record<string, number> = {};
          sizes['pickOverlay'] = savePng(`${base}-pick-overlay.png`, pick.pngOverlay);
          sizes['colourPair'] = savePng(`${base}-colour-pair.png`, pick.pngPair);
          delete pick.pngOverlay;
          delete pick.pngPair;
          // edges: table polylines + silhouettes, mesh GLB lines (Tau draws no silhouettes)
          await call('frame', 'table', view, { colour: true, edges: true, sil: true, lineIds: true }, true);
          await call('keep', 'table', 'tEdge');
          await call('frame', 'mesh', view, { colour: true, edges: true, lineIds: true }, true);
          await call('keep', 'mesh', 'mEdge');
          const edges = await call<any>('compareEdges', 'tEdge', 'mEdge', { pickRadius: 3, step: 4, pngs: true, labelA: `${m.example}: table edge polylines (1 px, AA) + silhouettes`, labelB: `${m.example}: Tau GLB edge lines (1 px, AA)` });
          sizes['edgePair'] = savePng(`${base}-edges-pair.png`, edges.pngPair);
          sizes['edgeMask'] = savePng(`${base}-edges-mask.png`, edges.pngMask);
          delete edges.pngPair;
          delete edges.pngMask;
          views.push({ view: v, pick, edges, pngBytes: sizes });
          console.log(m.example, vi, JSON.stringify({ grid: pick.grid, all: pick.all, colour: pick.colour }), JSON.stringify({ ov0: edges.overlapShareOfMeshR0, ov1: edges.overlapShareOfMeshR1, ovT1: edges.overlapShareOfTableR1, miss: edges.missingPx, extra: edges.extraPx, ids: edges.edgeIds, pick: edges.pick }));
        }
        row.views = views;
        // frame costs on view 1 (no readback)
        const view = { ...VIEWS[0]!, w: W, h: H, bounds };
        const n = m.example === 'helical-gear' ? 2 : 3;
        const cost: Record<string, unknown> = {};
        cost['tableS6'] = await call('timeFrames', 'table', view, { s6lines: true }, n);
        cost['tableColour'] = await call('timeFrames', 'table', view, { colour: true }, n);
        cost['tableEdges'] = await call('timeFrames', 'table', view, { colour: true, edges: true }, n);
        cost['tableEdgesSil'] = await call('timeFrames', 'table', view, { colour: true, edges: true, sil: true }, n);
        cost['tableEdgesSilLineIds'] = await call('timeFrames', 'table', view, { colour: true, edges: true, sil: true, lineIds: true }, n);
        cost['meshS6'] = await call('timeFrames', 'mesh', view, { s6lines: true }, 3);
        cost['meshEdges'] = await call('timeFrames', 'mesh', view, { colour: true, edges: true }, 3);
        await call('frame', 'table', view, { colour: true }, false);
        const picks: number[] = [];
        for (let k = 0; k < 5; k++) picks.push((await call<any>('pickPixel', view, Math.floor(W / 2) + k, Math.floor(H / 2))).ms);
        cost['pickMs'] = picks;
        row.cost = cost;
        // per-face colour as data: palette by surface kind, one write
        const before = await call<any>('counters');
        const kindPal = [0.8, 0.8, 0.8, 1, 0.9, 0.35, 0.2, 1, 0.2, 0.6, 0.9, 1, 0.3, 0.75, 0.3, 1, 0.85, 0.75, 0.2, 1, 0.6, 0.6, 0.6, 1, 0.6, 0.6, 0.6, 1, 0.65, 0.35, 0.8, 1];
        const faceKinds: number[][] = [];
        for (let pi = 0; pi < pr.shapes.length; pi++) {
          const nFaces = pr.tb.parts[pi]!.table.faceCount;
          const l: number[] = [];
          for (let k = 0; k < nFaces; k++) l.push(((await call<any>('faceRecord', pi, k)).kind as number) & 7);
          faceKinds.push(l);
        }
        const setRes = await call<any>('setTableColours', kindPal, faceKinds);
        await call('frame', 'table', { ...view }, { colour: true, edges: true }, true);
        savePng(`${m.example}-per-face-colour.png`, await call<string>('picture', 'table', `${m.example}: per-face colour by surface kind, one palette write`));
        const after = await call<any>('counters');
        row.perFaceColour = { writeMs: setRes.ms, countsBefore: before.counts, countsAfter: after.counts };
      } catch (e) {
        row.error = String((e as Error).stack ?? e);
        console.log('ERROR', m.example, row.error);
      }
      save('pick', rows);
    }
    out['countersAfterPick'] = await call('counters');
  }, 7_200_000);

  // --------------------------------------------------------------------------------------------- section and caps
  /** OpenCascade reference: each part intersected with a large planar face; area and outline points. */
  const occtSection = (shapes: Shapes, centre: number[], n: [number, number, number], size: number) => {
    const xDir: [number, number, number] = Math.abs(n[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
    const plane = new (replicad as any).Plane(centre, xDir, n);
    const face = (replicad as any).drawRectangle(size, size).sketchOnPlane(plane).face();
    const perPart: Record<string, number> = {};
    const outline: number[][] = [];
    const t0 = now();
    shapes.forEach((s, pi) => {
      try {
        const sec = (s.shape as any).intersect(face);
        const a = (replicad as any).measureArea(sec);
        if (a > 1e-9) perPart[String(pi)] = a;
        for (const e of sec.edges ?? []) for (let k = 0; k <= 96; k++) {
          const v = e.pointAt(k / 96);
          outline.push([v.x, v.y, v.z]);
        }
      } catch (err) {
        perPart[`${pi}:error`] = Number.NaN;
      }
    });
    return { perPart, outline, ms: now() - t0 };
  };

  it.runIf(stages.includes('section'))('section: clip, caps by ray parity, against the mesh caps and OpenCascade', async () => {
    const rows: Record<string, unknown>[] = [];
    for (const m of models) {
      const row: Record<string, unknown> = { example: m.example, cut: m.cut };
      rows.push(row);
      try {
        const pr = await prepare(m);
        const b = pr.lt.info.bounds as number[];
        const centre = [(b[0]! + b[3]!) / 2, (b[1]! + b[4]!) / 2, (b[2]! + b[5]!) / 2];
        const n = m.cut.normal;
        const c = n[0] * centre[0]! + n[1] * centre[1]! + n[2] * centre[2]!;
        const size = 4 * Math.hypot(b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!);
        const ref = occtSection(pr.shapes, centre, n, size);
        row.occt = { area: ref.perPart, outlinePoints: ref.outline.length, ms: ref.ms };
        const view = { ...VIEWS[0]!, w: W, h: H, bounds: b };
        const cut = async (pieces: unknown[], name: string, label: string, outline: number[][]) => {
          await call('setSection', pieces, true);
          await call('frame', 'table', view, { colour: true, caps: true, edges: true }, true);
          await call('keep', 'table', 'tCap');
          await call('frame', 'mesh', view, { colour: true, caps: true, edges: true }, true);
          await call('keep', 'mesh', 'mCap');
          const r = await call<any>('compareCaps', 'tCap', 'mCap', { outline, pngs: true, labelA: `${m.example}: table, cut ${label}, cap by ray parity`, labelB: `${m.example}: Tau GLB, same cut, cap by crossing count` });
          savePng(`${m.example}-${name}${process.env['S7_CUT'] ? `-${process.env['S7_CUT']}` : ''}-pair.png`, r.pngPair);
          savePng(`${m.example}-${name}${process.env['S7_CUT'] ? `-${process.env['S7_CUT']}` : ''}-diff.png`, r.pngDiff);
          delete r.pngPair;
          delete r.pngDiff;
          return r;
        };
        const plane = await cut([{ first: [...n, c] }], 'section', m.cut.label, ref.outline);
        // pixel footprint at the plane, to read outline distances in mm
        const fov = Math.tan((15 * Math.PI) / 180);
        const r0 = 0.5 * Math.hypot(b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!);
        const dist = (r0 / Math.sin(Math.atan(Math.min(fov * (W / H), fov)))) * 1.02;
        plane.footprintMmAtCentre = (dist * 2 * fov) / H;
        const areaErr: Record<string, unknown> = {};
        for (const [k, a] of Object.entries(ref.perPart)) {
          const at = (plane.areaTable as Record<string, number>)[k] ?? 0;
          const am = (plane.areaMesh as Record<string, number>)[k] ?? 0;
          areaErr[k] = { occt: a, table: at, mesh: am, tableRel: (at - a) / a, meshRel: (am - a) / a };
        }
        plane.areaVsOcct = areaErr;
        row.plane = plane;
        console.log(m.example, 'plane', JSON.stringify({ ...plane }).slice(0, 1500));
        if (m.example === 'gridfinity-box') {
          const ny = [0, 1, 0];
          const cy = centre[1]!;
          row.quadrant = await cut([{ first: [...n, c], second: [...ny, cy] }], 'section-quadrant', 'x > centre and y > centre', []);
          console.log(m.example, 'quadrant', JSON.stringify(row.quadrant).slice(0, 600));
        }
        // costs (view 1, no readback)
        const nf = m.example === 'helical-gear' ? 2 : 3;
        const cost: Record<string, unknown> = {};
        await call('setSection', []);
        cost['tableS6'] = await call('timeFrames', 'table', view, { s6lines: true }, nf);
        cost['meshS6'] = await call('timeFrames', 'mesh', view, { s6lines: true }, 3);
        await call('setSection', [{ first: [...n, c] }], false);
        cost['tableClip'] = await call('timeFrames', 'table', view, { s6lines: true }, nf);
        cost['meshClip'] = await call('timeFrames', 'mesh', view, { s6lines: true }, 3);
        await call('setSection', [{ first: [...n, c] }], true);
        cost['tableClipCaps'] = await call('timeFrames', 'table', view, { s6lines: true, caps: true }, nf);
        cost['meshClipCaps'] = await call('timeFrames', 'mesh', view, { s6lines: true, caps: true }, 3);
        row.cost = cost;
        // the cut moves: uniform writes only (small frames), counters before and after
        const before = await call<any>('counters');
        const moves: number[] = [];
        for (let k = 0; k < 10; k++) {
          const off = ((k - 5) / 10) * Math.abs(n[0] * (b[3]! - b[0]!) + n[1] * (b[4]! - b[1]!) + n[2] * (b[5]! - b[2]!));
          moves.push(await call<number>('setSection', [{ first: [...n, c + off] }], true));
          await call('frame', 'table', { ...view, w: 256, h: 192 }, { colour: true, caps: true }, false);
        }
        const after = await call<any>('counters');
        row.moves = { writeMs: moves, countsBefore: before.counts, countsAfter: after.counts, errors: after.errors };
        // open shell: drop the table's and the mesh's largest planar face (drinking-glass only)
        if (m.example === 'drinking-glass') {
          await call('setSection', [{ first: [...n, c] }], true);
          const faces = await (async () => {
            const out: Array<{ k: number; kind: number }> = [];
            for (let k = 0; k < pr.tb.parts[0]!.table.faceCount; k++) out.push({ k, kind: (await call<any>('faceRecord', 0, k)).kind });
            return out;
          })();
          const areaOf = (k: number) => (replicad as any).measureArea((pr.shapes[0]!.shape as any).faces[k]);
          const planes = faces.filter((f) => f.kind === 0).map((f) => ({ ...f, area: areaOf(f.k) })).sort((p, q) => q.area - p.area);
          const drop = planes[0]!.k;
          await call('dropTableFace', 0, drop);
          const mv2 = meshViewOf(pr.mp.glb, { dropFace: { part: 0, ordinal: drop } });
          await call('loadMesh', put(`${m.example}.mesh.open`, mv2.buf), put(`${m.example}.scene.open`, mv2.scene));
          const views: Record<string, unknown>[] = [];
          for (const [vi, v] of VIEWS.entries()) {
            const vv = { ...v, w: W, h: H, bounds: b };
            await call('frame', 'table', vv, { colour: true, caps: true, edges: true }, true);
            await call('keep', 'table', 'tOpen');
            await call('frame', 'mesh', vv, { colour: true, caps: true, edges: true }, true);
            await call('keep', 'mesh', 'mOpen');
            const r = await call<any>('compareCaps', 'tOpen', 'mOpen', { outline: ref.outline, pngs: true, labelA: `${m.example}: open shell (face ${drop} removed), table`, labelB: `${m.example}: open shell, mesh` });
            savePng(`${m.example}-open-shell-v${vi + 1}-pair.png`, r.pngPair);
            savePng(`${m.example}-open-shell-v${vi + 1}-diff.png`, r.pngDiff);
            delete r.pngPair;
            delete r.pngDiff;
            views.push({ view: v, ...r });
          }
          row.openShell = { dropped: drop, droppedArea: planes[0]!.area, views };
          console.log('open shell', JSON.stringify(row.openShell).slice(0, 800));
        }
        await call('setSection', []);
      } catch (e) {
        row.error = String((e as Error).stack ?? e);
        console.log('ERROR', m.example, row.error);
      }
      save('section', rows);
    }
  }, 7_200_000);

  // --------------------------------------------------------------------------------------------- assembly pose
  it.runIf(stages.includes('assembly'))('assembly: six-axis-arm pose by transform uniform against the mesh view', async () => {
    const m = { example: 'six-axis-arm', cut: { normal: [1, 0, 0], label: '' } } as Model;
    const pr = await prepare(m);
    const mech = (pr.project.exports['mechanism'] as (p: unknown) => any)(pr.project.defaultParams);
    const names = pr.shapes.map((s) => s.name);
    const baseShapes: string[] = mech?.links?.base?.shapes ?? ['Base pedestal'];
    const moving = names.map((nm, i) => (baseShapes.includes(nm) ? -1 : i)).filter((i) => i >= 0);
    const b = pr.lt.info.bounds as number[];
    const R = Math.max(...[b[0], b[1], b[3], b[4]].map((x) => Math.abs(x!)));
    const view = { ...VIEWS[0]!, w: W, h: H, bounds: [-R, -R, b[2]!, R, R, b[5]!] };
    const rz = (deg: number) => {
      const a = (deg * Math.PI) / 180;
      return [Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    };
    const res: Record<string, unknown> = { names, moving };
    const deg = 45;
    await call('setSection', []);
    const before = await call<any>('counters');
    const writeMs = await call<number>('setPartTransforms', moving.map((part) => ({ part, m: rz(deg) })));
    await call('frame', 'table', view, { colour: true, edges: true }, true);
    await call('keep', 'table', 'tPose');
    await call('frame', 'mesh', view, { colour: true, edges: true }, true);
    await call('keep', 'mesh', 'mPoseU');
    const a = await call<any>('comparePick', 'tPose', 'mPoseU', { step: 8, pngs: true, labelA: `six-axis-arm j1=${deg}: table, transform uniform`, labelB: `six-axis-arm j1=${deg}: Tau GLB, same transform (kinematics playback)` });
    savePng('six-axis-arm-pose-uniform-pair.png', a.pngPair);
    delete a.pngPair;
    delete a.pngOverlay;
    res['againstMeshSameTransform'] = a;
    // mesh from a kernel run at the pose, identity transforms
    const shapesK = build(pr.project, { ...pr.project.defaultParams, j1: deg });
    const mpK = meshPathOf(shapesK);
    const mvK = meshViewOf(mpK.glb);
    await call('loadMesh', put('arm-kernel-pose.mesh', mvK.buf), put('arm-kernel-pose.scene', mvK.scene));
    await call('setParts', names.length);
    await call('frame', 'mesh', view, { colour: true, edges: true }, true);
    await call('keep', 'mesh', 'mPoseK');
    const bb = await call<any>('comparePick', 'tPose', 'mPoseK', { step: 8, pngs: true, labelA: `six-axis-arm j1=${deg}: table, transform uniform`, labelB: `six-axis-arm j1=${deg}: Tau GLB from a kernel run at j1=${deg}` });
    savePng('six-axis-arm-pose-kernel-pair.png', bb.pngPair);
    savePng('six-axis-arm-pose-kernel-overlay.png', bb.pngOverlay);
    delete bb.pngPair;
    delete bb.pngOverlay;
    res['againstMeshKernelPose'] = bb;
    // 30 pose steps: uniform writes and small frames
    const steps: number[] = [];
    for (let i = 0; i < 30; i++) {
      steps.push(await call<number>('setPartTransforms', moving.map((part) => ({ part, m: rz((90 * i) / 29) }))));
      await call('frame', 'table', { ...view, w: 256, h: 192 }, { colour: true, edges: true }, false);
    }
    const after = await call<any>('counters');
    res['steps'] = { writeMs: steps, firstWriteMs: writeMs, countsBefore: before.counts, countsAfter: after.counts, errors: after.errors };
    console.log('assembly', JSON.stringify({ a: a.grid, aAll: a.all, ac: a.colour, b: bb.grid, bAll: bb.all, bc: bb.colour, counts: [before.counts, after.counts] }));
    save('assembly', res);
  }, 7_200_000);

  // --------------------------------------------------------------------------------------------- measurement
  it.runIf(stages.includes('measure'))('measure: point distance and face radius from the table against OpenCascade', async () => {
    const rows: Record<string, unknown>[] = [];
    const sub = (p: number[], q: number[]) => p.map((x, i) => x - q[i]!);
    const dot = (p: number[], q: number[]) => p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]!;
    const len = (p: number[]) => Math.sqrt(dot(p, p));
    for (const m of models) {
      const row: Record<string, unknown> = { example: m.example };
      rows.push(row);
      try {
        const pr = await prepare(m);
        await call('setSection', []);
        const b = pr.lt.info.bounds as number[];
        const view = { ...VIEWS[0]!, w: W, h: H, bounds: b };
        await call('frame', 'table', view, { colour: true }, true);
        await call('keep', 'table', 'tM');
        const faces = await call<Array<{ part: number; ordinal: number; pixels: number; x: number; y: number }>>('facePixels', 'tM');
        const withKind = [];
        for (const f of faces.slice(0, 40)) withKind.push({ ...f, rec: await call<any>('faceRecord', f.part, f.ordinal) });
        const pA = withKind[0]!;
        const curved = withKind.find((f) => f.rec.kind === 1) ?? withKind.find((f) => f.rec.kind === 4) ?? withKind.find((f) => f.rec.kind === 3) ?? withKind.find((f) => f.rec.kind === 2);
        const pB = withKind.find((f) => (f.part !== pA.part || f.ordinal !== pA.ordinal) && f !== curved) ?? withKind[1]!;
        const pixels: Array<[number, number]> = [[pA.x, pA.y], [pB.x, pB.y], ...(curved ? [[curved.x, curved.y] as [number, number]] : [])];
        await call('frame', 'table', view, { colour: true }, false);
        const tp = [];
        for (const [x, y] of pixels) tp.push(await call<any>('pickPixel', view, x, y));
        await call('frame', 'mesh', view, { colour: true }, false);
        const mpk = [];
        for (const [x, y] of pixels) mpk.push(await call<any>('pickPixel', view, x, y));
        const rays = await call<Array<{ eye: number[]; d: number[] }>>('raysOf', view, pixels);
        // OpenCascade: the ray's hit on the picked face (project, step along the ray, twice)
        const ad3 = (face: any) => new oc.BRepAdaptor_Surface(face.wrapped, false);
        const d0 = (ad: any, u: number, v: number): number[] => {
          const pnt = new oc.gp_Pnt();
          ad.D0(u, v, pnt);
          const r = [pnt.X(), pnt.Y(), pnt.Z()];
          pnt.delete();
          return r;
        };
        const occtHit = (part: number, ordinal: number, p0: number[], ray: { eye: number[]; d: number[] }) => {
          const face = (pr.shapes[part]!.shape as any).faces[ordinal];
          const ad = ad3(face);
          let p = p0;
          let q: number[] = p0;
          let firstDev = Number.NaN;
          for (let it = 0; it < 6; it++) {
            const [u, v] = face.uvCoordinates(p);
            q = d0(ad, u, v);
            if (it === 0) firstDev = len(sub(p0, q));
            const nn = face.normalAt(q);
            const nv = [nn.x, nn.y, nn.z];
            const s = dot(nv, sub(q, ray.eye)) / dot(nv, ray.d);
            p = ray.eye.map((e, i) => e + ray.d[i]! * s);
          }
          ad.delete?.();
          return { hit: p, normalDeviationOfStart: firstDev, residual: len(sub(p, q)), geomType: face.geomType };
        };
        const picks = pixels.map((px, k) => {
          const t = tp[k];
          const mm = mpk[k];
          const ref = occtHit(t.part, t.ordinal, t.point, rays[k]!);
          return { pixel: px, table: { part: t.part, ordinal: t.ordinal, point: t.point }, mesh: { part: mm.part, ordinal: mm.ordinal, point: mm.point }, sameFace: t.part === mm.part && t.ordinal === mm.ordinal, occt: ref.hit, geomType: ref.geomType, occtResidual: ref.residual, tableErr: len(sub(t.point, ref.hit)), meshErr: len(sub(mm.point, ref.hit)) };
        });
        const dT = len(sub(picks[0]!.table.point, picks[1]!.table.point));
        const dM = len(sub(picks[0]!.mesh.point, picks[1]!.mesh.point));
        const dO = len(sub(picks[0]!.occt, picks[1]!.occt));
        row.distance = { table: dT, mesh: dM, occt: dO, tableErr: dT - dO, meshErr: dM - dO };
        row.picks = picks;
        if (curved) {
          const rec = curved.rec;
          const face = (pr.shapes[curved.part]!.shape as any).faces[curved.ordinal];
          const ad = ad3(face);
          let occtR = Number.NaN;
          let what = '';
          const s = rec.surface;
          let tableR = Number.NaN;
          if (rec.kind === 1) {
            occtR = ad.Cylinder().Radius();
          }
          if (rec.kind === 1) {
            tableR = s.radius;
            what = 'cylinder radius';
          } else if (rec.kind === 4) {
            // gp_Torus is not bound in this build: the circle through three OpenCascade surface points along v
            const [u, v] = face.uvCoordinates(tp[2].point);
            const P = [-0.3, 0, 0.3].map((dv) => d0(ad, u, v + dv));
            const A = len(sub(P[0]!, P[1]!));
            const B = len(sub(P[1]!, P[2]!));
            const C = len(sub(P[0]!, P[2]!));
            const x = sub(P[1]!, P[0]!);
            const y = sub(P[2]!, P[0]!);
            const cr = [x[1]! * y[2]! - x[2]! * y[1]!, x[2]! * y[0]! - x[0]! * y[2]!, x[0]! * y[1]! - x[1]! * y[0]!];
            occtR = (A * B * C) / (2 * len(cr));
            tableR = s.minor;
            what = 'torus minor radius (OCCT: circle through three surface points along v)';
          } else if (rec.kind === 3) {
            occtR = ad.Sphere().Radius();
            tableR = s.radius;
            what = 'sphere radius';
          } else {
            try {
              occtR = ad.Cone().RefRadius();
            } catch {
              occtR = Number.NaN;
            }
            tableR = s.radius;
            what = 'cone reference radius';
          }
          // the mesh view: Tau's measurement features on the part's GLB triangles; circle fits near this radius
          const mv = meshViewOf(pr.mp.glb);
          const f32 = new Float32Array(mv.buf.buffer, 8, new DataView(mv.buf.buffer).getUint32(0, true) * 8);
          const u32 = new Uint32Array(f32.buffer, 8, f32.length);
          const pos: number[] = [];
          for (let v = 0; v < f32.length / 8; v++) if (u32[v * 8 + 7] === curved.part) pos.push(f32[v * 8]!, f32[v * 8 + 1]!, f32[v * 8 + 2]!);
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(pos), 3));
          let meshFit: Record<string, unknown> = { note: 'no circle feature near the face' };
          try {
            const graph = getMeshMeasurementFeatures(new THREE.Mesh(geo));
            const circles = graph.features.filter((f: any) => f.kind === 'circle') as any[];
            // circles whose points lie on the picked face's surface: closest to its axis (frame z through origin)
            const o = s.frame.origin as number[];
            const z = s.frame.z as number[];
            const axisDist = (p: { x: number; y: number; z: number }) => {
              const v = [p.x - o[0]!, p.y - o[1]!, p.z - o[2]!];
              const along = dot(v, z);
              return len(v.map((x, i) => x - along * z[i]!));
            };
            const cand = circles
              .map((c) => ({ radius: c.radius, maxResidual: c.maxResidual, centreOffAxis: axisDist(c.center), coverage: c.angularCoverage }))
              .filter((c) => c.centreOffAxis < 0.05 * Math.max(occtR, 1) + 0.05)
              .sort((p, q) => Math.abs(p.radius - occtR) - Math.abs(q.radius - occtR));
            meshFit = { circles: circles.length, onAxis: cand.length, best: cand[0], note: rec.kind === 1 ? 'a boundary circle of a cylinder equals its radius' : 'boundary circles of a non-cylinder are not its radius' };
          } catch (err) {
            meshFit = { error: String(err) };
          }
          row.radius = { face: { part: curved.part, ordinal: curved.ordinal, kind: rec.kind }, what, table: tableR, tableF32: rec.p1f32 !== undefined && rec.kind === 4 ? rec.p1f32 : rec.p0f32, occt: occtR, tableErr: tableR - occtR, meshView: meshFit };
        }
        console.log(m.example, JSON.stringify({ d: row.distance, r: row.radius }));
      } catch (e) {
        row.error = String((e as Error).stack ?? e);
        console.log('ERROR', m.example, row.error);
      }
      save('measure', rows);
    }
  }, 7_200_000);
});
