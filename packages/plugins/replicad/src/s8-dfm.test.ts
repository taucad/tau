// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * S8 spike harness (brep-wgsl-field-rendering-blueprint, lane s8-dfm-queries). Disposable, never merged.
 * Builds the real parts, extracts one Appendix A face table per part with a copy of the S2 extractor, and records the
 * OpenCascade ground truth for every case in out/.../s8/cases.mjs: boolean common volume and box
 * (`intersect` + `measureVolume`), `BRepExtrema_DistShapeShape` distance, and their times.
 * Run (from packages/plugins/replicad): S8=1 npx vitest run src/s8-dfm.test.ts --typecheck.enabled=false
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { transformSync } from 'esbuild';
import { beforeAll, describe, it } from 'vitest';
import * as replicad from 'replicad';
import initOpenCascade from 'replicad-opencascadejs/single/init';
import { normalizeRenderShapes } from '#utils/render-output.js';
import { encodeTable, validateAndDecode } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s8/s2copy/face-table.ts';
import { extractPart } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s8/s2copy/occt-extractor.ts';
// @ts-expect-error plain JS spike module
import * as cases from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s8/cases.mjs';

const root = join(import.meta.dirname, '../../../..');
const examples = join(root, 'libs/tau-examples/src/kernels/replicad');
const s8 = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/s8');
const reps = Number(process.env['S8_REPS'] ?? 3);
const sweepStride = Number(process.env['S8_SWEEP_STRIDE'] ?? 1);

const load = (example: string) => {
  const source = readFileSync(join(examples, example, 'main.ts'), 'utf8');
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' });
  const module = { exports: {} as Record<string, unknown> };
  const requireShim = (id: string): unknown => {
    if (id === 'replicad') return replicad;
    if (id === '@taucad/kinematics') return {};
    throw new Error(`unexpected import ${id}`);
  };
  new Function('require', 'module', 'exports', code)(requireShim, module, module.exports);
  const exp = module.exports as { default: (p?: unknown) => unknown; defaultParams: Record<string, unknown> };
  return exp;
};

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};

let oc: any;
const shapes = new Map<string, any>();

const partShape = (key: string): any => {
  if (shapes.has(key)) return shapes.get(key);
  const spec = (cases.parts as Record<string, { example: string; shape: string; params: Record<string, unknown> }>)[key]!;
  const project = load(spec.example);
  const built = normalizeRenderShapes(project.default({ ...project.defaultParams, ...spec.params }));
  const found = built.find((s) => s.name === spec.shape);
  if (!found) throw new Error(`${key}: no shape ${spec.shape} in ${built.map((s) => s.name).join(', ')}`);
  shapes.set(key, found.shape);
  return found.shape;
};

const placed = (key: string, ops: unknown[]): any => cases.placeShape(partShape(key).clone(), ops);

/** OCCT common: volume and box, with the time of intersect + measureVolume. */
const common = (a: any, b: any): { volume: number; box: number[] | null; ms: number; error?: string } => {
  const t0 = performance.now();
  try {
    const c = a.intersect(b);
    const volume = replicad.measureVolume(c);
    const ms = performance.now() - t0;
    let box: number[] | null = null;
    if (volume > 0) {
      const bb = c.boundingBox;
      box = [...bb.bounds[0], ...bb.bounds[1]];
    }
    c.delete();
    return { volume, box, ms };
  } catch (error) {
    return { volume: Number.NaN, box: null, ms: performance.now() - t0, error: String(error) };
  }
};

/** OCCT minimum distance between two solids and its two points. */
const distance = (a: any, b: any): { value: number; p1?: number[]; p2?: number[]; ms: number } => {
  const t0 = performance.now();
  const d = new oc.BRepExtrema_DistShapeShape(
    a.wrapped,
    b.wrapped,
    oc.Extrema_ExtFlag?.Extrema_ExtFlag_MIN,
    oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad,
    new oc.Message_ProgressRange(),
  );
  const value = d.IsDone() ? d.Value() : Number.NaN;
  const ms = performance.now() - t0;
  let p1: number[] | undefined;
  let p2: number[] | undefined;
  if (d.IsDone() && d.NbSolution() > 0) {
    const q1 = d.PointOnShape1(1);
    const q2 = d.PointOnShape2(1);
    p1 = [q1.X(), q1.Y(), q1.Z()];
    p2 = [q2.X(), q2.Y(), q2.Z()];
    q1.delete();
    q2.delete();
  }
  d.delete();
  return { value, p1, p2, ms };
};

describe.runIf(process.env['S8'] === '1')('S8 DFM ground truth', () => {
  beforeAll(async () => {
    oc = await initOpenCascade();
    replicad.setOC(oc);
    mkdirSync(join(s8, 'fixtures'), { recursive: true });
    mkdirSync(join(s8, 'results'), { recursive: true });
  }, 120_000);

  it('extracts one table per part', () => {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(cases.parts)) {
      const shape = partShape(key);
      const t0 = performance.now();
      const { part, stats } = extractPart(oc, shape.wrapped, {
        name: key,
        colour: [0.5, 0.5, 0.5],
        linearTolerance: 0.01,
        angularToleranceRad: (2 * Math.PI) / 180,
      });
      const ms = performance.now() - t0;
      const enc = encodeTable({ build: { example: (cases.parts as any)[key].example, part: key }, tolerance: 0, parts: [part] });
      const { problems } = validateAndDecode(enc.bytes);
      writeFileSync(join(s8, 'fixtures', `${key}.table.bin`), enc.bytes);
      const bb = shape.boundingBox.bounds;
      out[key] = {
        faces: stats.faces,
        edges: stats.edges,
        byKind: stats.byKind,
        trimCurves: stats.trimCurves,
        approximatedCurves: stats.approximatedCurves,
        maxApproxError2d: stats.maxApproxError2d,
        failures: stats.failures,
        bytes: enc.bytes.length,
        extractMs: ms,
        problems,
        volume: replicad.measureVolume(shape),
        occtBox: [...bb[0], ...bb[1]],
      };
    }
    writeFileSync(join(s8, 'results', 'parts.json'), JSON.stringify(out, null, 2));
  }, 600_000);

  it('pair ground truth', () => {
    const out: Record<string, unknown> = {};
    for (const c of cases.pairCases as Array<{ id: string; a: string; b: string; place: unknown[] }>) {
      const runs: ReturnType<typeof common>[] = [];
      const dists: ReturnType<typeof distance>[] = [];
      for (let r = 0; r < reps; r += 1) {
        const a = placed(c.a, []);
        const b = placed(c.b, c.place);
        runs.push(common(a, b));
        dists.push(distance(a, b));
        a.delete();
        b.delete();
      }
      out[c.id] = {
        volume: runs[0]!.volume,
        box: runs[0]!.box,
        error: runs[0]!.error,
        commonMsMedian: median(runs.map((x) => x.ms)),
        commonMs: runs.map((x) => x.ms),
        distance: dists[0]!.value,
        p1: dists[0]!.p1,
        p2: dists[0]!.p2,
        distanceMsMedian: median(dists.map((x) => x.ms)),
      };
      console.log(c.id, JSON.stringify(out[c.id]));
    }
    writeFileSync(join(s8, 'results', 'truth-pairs.json'), JSON.stringify(out, null, 2));
  }, 1_800_000);

  it('sweep ground truth', () => {
    const sw = cases.sweep as { a: string; b: string; poses: number[] };
    const rows: Array<Record<string, unknown>> = [];
    const a = placed(sw.a, []);
    [...sw.poses, ...(cases.sweepFine as number[])].forEach((deg, k) => {
      if (k % sweepStride !== 0) return;
      const b = placed(sw.b, cases.sweepPlace(deg));
      const c = common(a, b);
      const d = distance(a, b);
      rows.push({ k, deg, volume: c.volume, box: c.box, error: c.error, commonMs: c.ms, distance: d.value, distanceMs: d.ms });
      b.delete();
    });
    a.delete();
    writeFileSync(join(s8, 'results', 'truth-sweep.json'), JSON.stringify(rows, null, 2));
    console.log(rows.map((r) => `${r['deg']}:${(r['volume'] as number).toFixed(3)}`).join(' '));
  }, 3_600_000);
});
