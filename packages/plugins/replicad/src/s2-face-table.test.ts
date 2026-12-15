// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * S2 spike harness (brep-wgsl-field-rendering-blueprint, lane s2-extractor). Disposable, never merged.
 * Builds the ladder examples L1 to L9 in Node, extracts an Appendix A face table over the embind surface, validates
 * it (structure, surface samples against BRepAdaptor_Surface, a CPU ray cast against BRepAlgoAPI_Section and
 * BRepExtrema_DistShapeShape), times extraction against the production mesh and GLB path, and diffs face records
 * across one parameter edit. Run: S2=1 pnpm vitest run src/s2-face-table.test.ts (from packages/plugins/replicad).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { transformSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as replicad from 'replicad';
import initOpenCascade from 'replicad-opencascadejs/single/init';
import { occtExplicitTessellationDefaults } from '@taucad/occt-core';
import { normalizeRenderShapes, renderTessellated } from '#utils/render-output.js';
import { convertReplicadGeometriesToGltf } from '#utils/replicad-to-gltf.js';
import type { GeometryReplicad } from '#replicad.types.js';
import { encodeLoops, encodeSurface, encodeTable, hashWords, validateAndDecode, Words } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s2/face-table.ts';
import type { PartInput, Vec3 } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s2/face-table.ts';
import { extractPart, installCallCounter } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s2/occt-extractor.ts';
import type { ExtractStats } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s2/occt-extractor.ts';
import { castTable, evalSurface, insideTrim, intersectFace } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s2/raycast.ts';

const root = join(import.meta.dirname, '../../../..');
const examples = join(root, 'libs/tau-examples/src/kernels/replicad');
const outDir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/s2/results');
const tableDir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/s2/tables');
const samples = Number(process.env['S2_SAMPLES'] ?? 5);
const rayCount = Number(process.env['S2_RAYS'] ?? 64);
const only = process.env['S2_ONLY']?.split(',');

const ladder: Array<{ rung: string; example: string; edit: Record<string, unknown> }> = [
  { rung: 'L1', example: 'hollow-box', edit: { height: 60 } },
  { rung: 'L2', example: 't-slot-rail', edit: { railLength: 1000 } },
  { rung: 'L3', example: 'ibeam', edit: { length: 900 } },
  { rung: 'L4', example: 'lego', edit: { studHeight: 2 } },
  { rung: 'L5', example: 'gridfinity-box', edit: { wallThickness: 1.5 } },
  { rung: 'L6', example: 'drinking-glass', edit: { height: 150 } },
  { rung: 'L7', example: 'bottle', edit: { height: 80 } },
  { rung: 'L8', example: 'wavy-vase', edit: { height: 160 } },
  { rung: 'L9', example: 'helical-gear', edit: { faceWidth: 20 } },
  // Not a ladder rung: surface classes the ladder never produced (extrusion, revolution, offset of a spline)
  { rung: 'X1', example: 'synthetic-swept', edit: { h: 12 } },
].filter((r) => !only || only.includes(r.rung));

const synthetic = `
import { draw, makeOffset } from 'replicad';
export const defaultParams = { h: 10 };
export default function main(p = defaultParams) {
  const profile = draw([0, 0]).hLine(20).cubicBezierCurveTo([20, 20], [30, 5], [25, 15]).hLine(-20).close();
  const prism = profile.sketchOnPlane('XY').extrude(p.h);
  const rev = draw([30, 0]).hLine(5).cubicBezierCurveTo([38, 12], [40, 4], [33, 8]).lineTo([30, 12]).close()
    .sketchOnPlane('XZ').revolve([0, 0, 1]).translate([60, 0, 0]);
  const off = makeOffset(prism.clone(), 1).translate([0, 60, 0]);
  return [
    { shape: prism, name: 'prism' },
    { shape: rev, name: 'revolved' },
    { shape: off, name: 'offset' },
  ];
}`;

type Project = { main: (p?: unknown) => unknown; defaultParams: Record<string, unknown> };
const load = (example: string): Project => {
  const source = example === 'synthetic-swept' ? synthetic : readFileSync(join(examples, example, 'main.ts'), 'utf8');
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' });
  const module = { exports: {} as Record<string, unknown> };
  const requireShim = (id: string): unknown => {
    if (id === 'replicad') return replicad;
    throw new Error(`unexpected import ${id}`);
  };
  new Function('require', 'module', 'exports', code)(requireShim, module, module.exports);
  const exp = module.exports as { default: Project['main']; defaultParams: Record<string, unknown> };
  return { main: exp.default, defaultParams: exp.defaultParams };
};

const build = (project: Project, params: Record<string, unknown>) =>
  normalizeRenderShapes(project.main(structuredClone(params))).filter(
    (s) => s.shape && typeof (s.shape as { mesh?: unknown }).mesh === 'function',
  );

const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const colourOf = (hex: unknown): [number, number, number] => {
  if (typeof hex !== 'string' || !hex.startsWith('#')) return [0.5, 0.5, 0.5];
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1, 7);
  return [0, 2, 4].map((i) => linear(Number.parseInt(h.slice(i, i + 2), 16) / 255)) as [number, number, number];
};

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};

let oc: any;
const results: Array<Record<string, unknown>> = [];

const extractAll = (ocx: any, shapes: ReturnType<typeof build>, tol: { lin: number; angRad: number }) => {
  const parts: PartInput[] = [];
  const stats: ExtractStats[] = [];
  for (const s of shapes) {
    const { part, stats: st } = extractPart(ocx, (s.shape as { wrapped: unknown }).wrapped, {
      name: s.name,
      colour: colourOf(s.color),
      linearTolerance: tol.lin,
      angularToleranceRad: tol.angRad,
    });
    parts.push(part);
    stats.push(st);
  }
  return { parts, stats };
};

const meshAndPack = (shapes: ReturnType<typeof build>) => {
  const t0 = performance.now();
  const rendered = renderTessellated(shapes, {
    request: { tessellation: 'high', explicitDefaults: occtExplicitTessellationDefaults.preview },
    collectBrepEdges: true,
    openCascade: oc,
  });
  const t1 = performance.now();
  const geometries = rendered.geometries.filter((g): g is GeometryReplicad => g.format === 'replicad');
  const glb = convertReplicadGeometriesToGltf({ geometries, format: 'glb', includeTauTopology: true });
  const t2 = performance.now();
  return { rendered, geometries, glb, meshMs: t1 - t0, glbMs: t2 - t1 };
};

const pnt = (p: any): Vec3 => {
  const v: Vec3 = [p.X(), p.Y(), p.Z()];
  p.delete();
  return v;
};

/** The kernel's own first hit along a segment: BRepAlgoAPI_Section of the part with an edge, nearest vertex. */
const kernelFirstHit = (shapes: any[], o: Vec3, d: Vec3, tMax: number): { t: number; point: Vec3 } | undefined => {
  const a = new oc.gp_Pnt(o[0], o[1], o[2]);
  const b = new oc.gp_Pnt(o[0] + d[0] * tMax, o[1] + d[1] * tMax, o[2] + d[2] * tMax);
  const mk = new oc.BRepBuilderAPI_MakeEdge(a, b);
  const edge = mk.Edge();
  let best: { t: number; point: Vec3 } | undefined;
  for (const shape of shapes) {
    const section = new oc.BRepAlgoAPI_Section(shape, edge, true);
    const result = section.Shape();
    const exp = new oc.TopExp_Explorer(result, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    for (; exp.More(); exp.Next()) {
      const c = exp.Current();
      const v = oc.TopoDS.Vertex(c);
      const p = pnt(oc.BRep_Tool.Pnt(v));
      v.delete();
      c.delete();
      const t = (p[0] - o[0]) * d[0] + (p[1] - o[1]) * d[1] + (p[2] - o[2]) * d[2];
      if (t > 1e-6 && (!best || t < best.t)) best = { t, point: p };
    }
    exp.delete();
    result.delete();
    section.delete();
  }
  edge.delete();
  mk.delete();
  a.delete();
  b.delete();
  return best;
};

const distanceToShape = (shape: any, p: Vec3): number => {
  const gp = new oc.gp_Pnt(p[0], p[1], p[2]);
  const mv = new oc.BRepBuilderAPI_MakeVertex(gp);
  const v = mv.Vertex();
  const dist = new oc.BRepExtrema_DistShapeShape(v, shape, oc.Extrema_ExtFlag?.Extrema_ExtFlag_MIN, oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad, new oc.Message_ProgressRange());
  const value = dist.IsDone() ? dist.Value() : Number.NaN;
  dist.delete();
  v.delete();
  mv.delete();
  gp.delete();
  return value;
};

const facesOf = (shape: any): any[] => {
  const out: any[] = [];
  const exp = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  for (; exp.More(); exp.Next()) {
    const c = exp.Current();
    out.push(oc.TopoDS.Face(c));
    c.delete();
  }
  exp.delete();
  return out;
};

/** Seeded generator so the rays are the same on every run. */
const rng = (seed: number) => () => {
  seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) | 0;
  return ((seed >>> 0) % 1_000_000) / 1_000_000;
};

describe.runIf(process.env['S2'] === '1')('S2 face table extractor', () => {
  beforeAll(async () => {
    oc = await initOpenCascade();
    replicad.setOC(oc);
    mkdirSync(outDir, { recursive: true });
    mkdirSync(tableDir, { recursive: true });
  }, 120_000);

  afterAll(() => {
    const stamp = process.env['S2_TAG'] ?? 'run';
    writeFileSync(join(outDir, `s2-results-${stamp}.json`), JSON.stringify(results, null, 2));
  });

  for (const { rung, example, edit } of ladder) {
    it(`${rung} ${example}`, () => {
      const record: Record<string, unknown> = { rung, example, edit };
      results.push(record);
      const project = load(example);
      // Reference render: tolerances, GLB, and ids for I4
      const shapes0 = build(project, project.defaultParams);
      const ref = meshAndPack(shapes0);
      const tol = { lin: ref.rendered.tessellation.linearTolerance, angRad: (ref.rendered.tessellation.angularTolerance * Math.PI) / 180 };
      record.tessellation = ref.rendered.tessellation;
      record.parts = shapes0.length;

      // Call-count pass (not timed): prototype/static wrappers plus a constructor counting proxy
      const shapesC = build(project, project.defaultParams);
      let ctors = 0;
      const counter = installCallCounter(oc);
      const counted = new Proxy(oc, {
        get(t, k) {
          const v = t[k as string];
          if (typeof v === 'function' && typeof k === 'string' && /^[A-Za-z]/.test(k) && v.prototype) {
            return new Proxy(v, {
              construct(target, args) {
                ctors += 1;
                return Reflect.construct(target, args);
              },
            });
          }
          return v;
        },
      });
      counter.reset();
      const extracted = extractAll(counted, shapesC, tol);
      record.wasmCalls = { methods: counter.count(), constructors: ctors, total: counter.count() + ctors };
      counter.uninstall();
      const stats = extracted.stats;
      const merge = (key: 'bySource' | 'byKind' | 'trimCurves') => {
        const m: Record<string, number> = {};
        for (const s of stats) for (const [k, v] of Object.entries(s[key])) m[k] = (m[k] ?? 0) + v;
        return m;
      };
      record.faces = stats.reduce((a, s) => a + s.faces, 0);
      record.edges = stats.reduce((a, s) => a + s.edges, 0);
      record.bySource = merge('bySource');
      record.byKind = merge('byKind');
      record.trimCurves = merge('trimCurves');
      record.bezierPatches = stats.reduce((a, s) => a + s.bezierPatches, 0);
      record.approximatedCurves = stats.reduce((a, s) => a + s.approximatedCurves, 0);
      record.approximatedSurfaces = stats.reduce((a, s) => a + s.approximatedSurfaces, 0);
      record.maxApproxError2d = Math.max(0, ...stats.map((s) => s.maxApproxError2d));
      record.failures = stats.flatMap((s) => s.failures);
      record.fittedSurfaces = stats.reduce((m, s) => { for (const [k, v] of Object.entries(s.fittedSurfaces)) m[k] = (m[k] ?? 0) + v; return m; }, {} as Record<string, number>);
      record.maxSurfaceFitErrorMm = Math.max(0, ...stats.map((s) => s.maxSurfaceFitErrorMm));
      record.fitReasons = stats.flatMap((s) => s.fitReasons);

      // I4: ordinals against the mesh view's faceGroups / edgeGroups ids (Replicad shape hashes) in order
      const sameBuild = meshAndPack(shapesC);
      const i4 = sameBuild.geometries.map((g, i) => {
        const fh = g.faces.faceGroups.map((x) => x.faceId);
        const eh = g.edges.edgeGroups.map((x) => x.edgeId);
        const mine = stats[i]!;
        return {
          faces: { mesh: fh.length, table: mine.hashes.faces.length, equalInOrder: JSON.stringify(fh) === JSON.stringify(mine.hashes.faces) },
          edges: {
            mesh: eh.length,
            table: mine.hashes.edges.length,
            equalInOrder: JSON.stringify(eh) === JSON.stringify(mine.hashes.edges),
            meshSubsequenceOfTable: (() => {
              let k = 0;
              for (const h of mine.hashes.edges) if (h === eh[k]) k += 1;
              return k === eh.length;
            })(),
          },
        };
      });
      record.i4 = i4;

      // Encode, validate, decode
      const encoded = encodeTable({
        build: { kernel: 'replicad', example, params: project.defaultParams, extractor: 's2-embind-spike' },
        // largest conversion error introduced: surface fits in mm; trim approximations are in parameter units (see report)
        tolerance: Math.max(record.maxSurfaceFitErrorMm as number, record.maxApproxError2d as number),
        parts: extracted.parts,
      });
      const { table, problems } = validateAndDecode(encoded.bytes);
      record.validation = problems;
      record.tableBytes = encoded.bytes.byteLength;
      record.sectionBytes = encoded.sectionBytes;
      record.glbBytes = ref.glb.byteLength;
      record.tableGzipBytes = gzipSync(encoded.bytes).byteLength;
      record.glbGzipBytes = gzipSync(ref.glb).byteLength;
      record.triangles = ref.rendered.tessellation.triangles;
      writeFileSync(join(tableDir, `${rung}-${example}.bin`), encoded.bytes);

      // Surface samples: table (decoded f32) against BRepAdaptor_Surface at 5 x 5 points of each face's box
      const sampleDev: Record<string, number> = {};
      shapesC.forEach((s, pi) => {
        const faces = facesOf((s.shape as { wrapped: unknown }).wrapped);
        faces.forEach((face, fi) => {
          const decoded = table.parts[pi]!.faces[fi]!;
          const adaptor = new oc.BRepAdaptor_Surface(face, true);
          const [u0, u1, v0, v1] = decoded.box;
          let worst = 0;
          for (let i = 0; i < 5; i += 1) {
            for (let j = 0; j < 5; j += 1) {
              const u = u0 + ((u1 - u0) * (i + 0.5)) / 5;
              const v = v0 + ((v1 - v0) * (j + 0.5)) / 5;
              const k = pnt(adaptor.EvalD0(u, v));
              const t = evalSurface(decoded, u, v);
              const dev = t ? Math.hypot(k[0] - t[0], k[1] - t[1], k[2] - t[2]) : Number.POSITIVE_INFINITY;
              worst = Math.max(worst, dev);
            }
          }
          adaptor.delete();
          const kind = stats[pi]!.bySource ? extracted.parts[pi]!.faces[fi]!.source : 'unknown';
          sampleDev[kind] = Math.max(sampleDev[kind] ?? 0, worst);
          face.delete();
        });
      });
      record.surfaceSampleMaxDeviationMm = sampleDev;

      // Ray cast: table (CPU, decoded) against the kernel's section and distance queries
      const bounds = table.header['bounds'] as number[];
      const centre: Vec3 = [(bounds[0]! + bounds[3]!) / 2, (bounds[1]! + bounds[4]!) / 2, (bounds[2]! + bounds[5]!) / 2];
      const diag = Math.hypot(bounds[3]! - bounds[0]!, bounds[4]! - bounds[1]!, bounds[5]! - bounds[2]!);
      const random = rng(1234 + rung.length);
      const wrapped = shapesC.map((s) => (s.shape as { wrapped: unknown }).wrapped);
      const faceLists = wrapped.map((w) => facesOf(w));
      const rays = { total: 0, bothMiss: 0, bothHitWithin: 0, disagree: 0, maxPointDelta: 0, maxFaceDistance: 0, details: [] as unknown[] };
      for (let k = 0; k < rayCount; k += 1) {
        const th = random() * Math.PI * 2;
        const ph = Math.acos(2 * random() - 1);
        const o: Vec3 = [centre[0] + diag * Math.sin(ph) * Math.cos(th), centre[1] + diag * Math.sin(ph) * Math.sin(th), centre[2] + diag * Math.cos(ph)];
        const target: Vec3 = [
          bounds[0]! + random() * (bounds[3]! - bounds[0]!),
          bounds[1]! + random() * (bounds[4]! - bounds[1]!),
          bounds[2]! + random() * (bounds[5]! - bounds[2]!),
        ];
        const dl = Math.hypot(target[0] - o[0], target[1] - o[1], target[2] - o[2]);
        const d: Vec3 = [(target[0] - o[0]) / dl, (target[1] - o[1]) / dl, (target[2] - o[2]) / dl];
        const tMax = 3 * diag;
        const mine = castTable(table, o, d, tMax);
        const kernel = kernelFirstHit(wrapped, o, d, tMax);
        rays.total += 1;
        if (!mine && !kernel) {
          rays.bothMiss += 1;
          continue;
        }
        if (mine && kernel) {
          const delta = Math.hypot(mine.point[0] - kernel.point[0], mine.point[1] - kernel.point[1], mine.point[2] - kernel.point[2]);
          const faceDist = distanceToShape(faceLists[mine.part]![mine.face]!, mine.point);
          rays.maxPointDelta = Math.max(rays.maxPointDelta, delta);
          rays.maxFaceDistance = Math.max(rays.maxFaceDistance, faceDist);
          if (delta <= 0.01 && faceDist <= 0.01) {
            rays.bothHitWithin += 1;
            continue;
          }
          rays.disagree += 1;
          rays.details.push({ k, delta, faceDist, tableT: mine.t, kernelT: kernel.t, face: mine.face, part: mine.part, kind: table.parts[mine.part]!.faces[mine.face]!.kind });
          continue;
        }
        rays.disagree += 1;
        rays.details.push({
          k,
          tableHit: mine ? { t: mine.t, face: mine.face, part: mine.part, kind: table.parts[mine.part]!.faces[mine.face]!.kind, faceDist: distanceToShape(faceLists[mine.part]![mine.face]!, mine.point) } : null,
          kernelHit: kernel ? { t: kernel.t } : null,
          diagnosis: kernel
            ? faceLists.flatMap((list, pi) =>
                list
                  .map((f, fi) => ({ pi, fi, dist: distanceToShape(f, kernel.point) }))
                  .filter((x) => x.dist < 0.01)
                  .map((x) => {
                    const face = table.parts[x.pi]!.faces[x.fi]!;
                    const near = intersectFace({ ...face, loops: [] }, x.fi, o, d, tMax).map((h) => ({ t: h.t, u: h.u, v: h.v, inBox: insideTrim({ ...face, loops: [] }, h.u, h.v), inTrim: insideTrim(face, h.u, h.v) }));
                    return { ...x, kind: face.kind, box: face.box, untrimmedHits: near };
                  }),
              )
            : null,
        });
      }
      for (const list of faceLists) for (const f of list) f.delete();
      record.rays = rays;

      // Timing: alternate order on fresh shapes; build not timed
      const ext: number[] = [];
      const enc: number[] = [];
      const mesh: number[] = [];
      const glb: number[] = [];
      const brep: number[] = [];
      const brepChars: number[] = [];
      for (let k = 0; k < samples; k += 1) {
        const a = build(project, project.defaultParams);
        const b = build(project, project.defaultParams);
        const runExtract = () => {
          const t0 = performance.now();
          const { parts } = extractAll(oc, a, tol);
          const t1 = performance.now();
          encodeTable({ build: {}, tolerance: 0, parts });
          const t2 = performance.now();
          ext.push(t1 - t0);
          enc.push(t2 - t1);
        };
        const runMesh = () => {
          const m = meshAndPack(b);
          mesh.push(m.meshMs);
          glb.push(m.glbMs);
        };
        {
          // One-call alternative: OCCT's ASCII BRep of every part through the existing BRepToolsWrapper
          const t0 = performance.now();
          let chars = 0;
          for (const s of a) chars += oc.BRepToolsWrapper.Write((s.shape as { wrapped: unknown }).wrapped).length;
          brep.push(performance.now() - t0);
          brepChars.push(chars);
        }
        if (k % 2 === 0) {
          runExtract();
          runMesh();
        } else {
          runMesh();
          runExtract();
        }
        for (const s of [...a, ...b]) (s.shape as { delete?: () => void }).delete?.();
      }
      record.timingMs = {
        samples,
        extractMedian: median(ext),
        encodeMedian: median(enc),
        meshMedian: median(mesh),
        glbMedian: median(glb),
        extract: ext,
        encode: enc,
        mesh,
        glb,
        brepTextWriteMedian: median(brep),
        brepTextChars: brepChars[0],
        ratioTableToMeshPlusGlb: (median(ext) + median(enc)) / (median(mesh) + median(glb)),
      };

      // Identity across one parameter edit
      const edited = build(project, { ...project.defaultParams, ...edit });
      const ex2 = extractAll(oc, edited, tol);
      const enc2 = encodeTable({ build: {}, tolerance: 0, parts: ex2.parts });
      const encA = encodeTable({ build: {}, tolerance: 0, parts: extracted.parts });
      const identity = encA.faceHashes.map((before, pi) => {
        const after = enc2.faceHashes[pi] ?? [];
        const key = (h: [number, number]) => `${h[0]}:${h[1]}`;
        const beforeSet = new Set(before.map(key));
        let sameOrdinal = 0;
        for (let i = 0; i < Math.min(before.length, after.length); i += 1) if (key(before[i]!) === key(after[i]!)) sameOrdinal += 1;
        const kindsBefore = extracted.parts[pi]!.faces.map((f) => f.surface.kind).join(',');
        const kindsAfter = ex2.parts[pi]?.faces.map((f) => f.surface.kind).join(',');
        return {
          facesBefore: before.length,
          facesAfter: after.length,
          topologyPreserving: before.length === after.length && kindsBefore === kindsAfter,
          unchangedSameOrdinal: sameOrdinal,
          changedRecords: after.length - sameOrdinal,
          afterHashesFoundAnywhereBefore: after.filter((h) => beforeSet.has(key(h))).length,
          ...(() => {
            // Split the change: surface record words versus trim loop words, per ordinal
            const pa = extracted.parts[pi]!.faces;
            const pb = ex2.parts[pi]?.faces ?? [];
            const part = (f: (typeof pa)[number], which: 's' | 'l') => {
              const w = new Words();
              if (which === 's') encodeSurface(w, f.surface);
              else encodeLoops(w, f.loops);
              return hashWords(w.data).join(':');
            };
            let surfaceOnly = 0;
            let loopsOnly = 0;
            let both = 0;
            for (let i = 0; i < Math.min(pa.length, pb.length); i += 1) {
              const s1 = part(pa[i]!, 's') !== part(pb[i]!, 's');
              const l1 = part(pa[i]!, 'l') !== part(pb[i]!, 'l');
              if (s1 && l1) both += 1;
              else if (s1) surfaceOnly += 1;
              else if (l1) loopsOnly += 1;
            }
            return { changedSurfaceOnly: surfaceOnly, changedLoopsOnly: loopsOnly, changedBoth: both };
          })(),
        };
      });
      const layoutSame =
        JSON.stringify(encA.sectionBytes) === JSON.stringify(enc2.sectionBytes);
      record.identity = { perPart: identity, layoutIdentical: layoutSame, sectionBytesBefore: encA.sectionBytes, sectionBytesAfter: enc2.sectionBytes };
      // A second extraction of the same build must hash identically (determinism)
      const again = extractAll(oc, shapesC, tol);
      const encAgain = encodeTable({ build: {}, tolerance: 0, parts: again.parts });
      record.deterministic = JSON.stringify(encAgain.faceHashes) === JSON.stringify(encA.faceHashes);
      for (const s of [...shapesC, ...edited, ...shapes0]) (s.shape as { delete?: () => void }).delete?.();
      console.log(JSON.stringify({ rung, faces: record.faces, tableBytes: record.tableBytes, glbBytes: record.glbBytes, timing: { e: median(ext), m: median(mesh), g: median(glb) }, rays: { ...rays, details: rays.details.length }, problems }));
      expect(problems).toEqual([]);
    }, 1_800_000);
  }
});
