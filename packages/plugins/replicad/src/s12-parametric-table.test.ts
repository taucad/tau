// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * S12 spike harness (brep-wgsl-field-rendering-blueprint, lane s12-parametric-table). Disposable, never merged.
 * Sweeps every numeric parameter of the ladder examples, builds each value, extracts the S2 face table (f64 records,
 * before encoding) and writes it as JSON under out/research/brep-wgsl-field-rendering-blueprint/s12/data. The
 * analysis (topology signatures, affine and quadratic models, geometric error) is s12/analyze.mts, run without wasm.
 * Run (from packages/plugins/replicad): S12=1 S12_ONLY=L1 npx vitest run src/s12-parametric-table.test.ts --typecheck.enabled=false
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { transformSync } from 'esbuild';
import { beforeAll, describe, it } from 'vitest';
import * as replicad from 'replicad';
import initOpenCascade from 'replicad-opencascadejs/single/init';
import { normalizeRenderShapes } from '#utils/render-output.js';
import { extractPart } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s2/occt-extractor.ts';
import { ladder, sampleValues, multiCases } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/s12/plan.ts';

const root = join(import.meta.dirname, '../../../..');
const examples = join(root, 'libs/tau-examples/src/kernels/replicad');
const dataDir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/s12/data');
const only = process.env['S12_ONLY']?.split(',');
const onlyParams = process.env['S12_PARAMS']?.split(',');
const mode = process.env['S12_MODE'] ?? 'sweep'; // sweep | multi | probe
const skipExisting = process.env['S12_SKIP_EXISTING'] === '1';

type Project = { main: (p?: unknown) => unknown; defaultParams: Record<string, unknown> };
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
  return { main: exp.default, defaultParams: exp.defaultParams };
};

let oc: any;

const buildAndExtract = (project: Project, params: Record<string, unknown>) => {
  const t0 = performance.now();
  let shapes: any[];
  try {
    shapes = normalizeRenderShapes(project.main(structuredClone(params))).filter(
      (s) => s.shape && typeof (s.shape as { mesh?: unknown }).mesh === 'function',
    );
  } catch (error) {
    return { ok: false, error: String((error as Error)?.message ?? error).slice(0, 400), buildMs: performance.now() - t0 };
  }
  const t1 = performance.now();
  const parts: unknown[] = [];
  const failures: string[] = [];
  const fitted: Record<string, number> = {};
  for (const s of shapes) {
    try {
      const { part, stats } = extractPart(oc, (s.shape as { wrapped: unknown }).wrapped, {
        name: s.name,
        colour: [0.5, 0.5, 0.5],
        linearTolerance: 0.05,
        angularToleranceRad: 0.2,
      });
      failures.push(...stats.failures);
      for (const [k, v] of Object.entries(stats.fittedSurfaces)) fitted[k] = (fitted[k] ?? 0) + v;
      parts.push({
        name: part.name,
        faces: part.faces,
        // edge polylines are tolerance-driven; keep adjacency and point counts only
        edges: part.edges.map((e) => [e.faceA, e.faceB, e.points.length / 3]),
      });
    } catch (error) {
      failures.push(`part ${s.name}: ${String((error as Error)?.message ?? error)}`);
    }
  }
  const t2 = performance.now();
  for (const s of shapes) (s.shape as { delete?: () => void }).delete?.();
  return { ok: failures.length === 0, failures, fitted, parts, buildMs: t1 - t0, extractMs: t2 - t1 };
};

describe.runIf(process.env['S12'] === '1')('S12 parametric table sweep', () => {
  beforeAll(async () => {
    oc = await initOpenCascade();
    replicad.setOC(oc);
    mkdirSync(dataDir, { recursive: true });
  }, 120_000);

  for (const rung of ladder.filter((r) => !only || only.includes(r.rung))) {
    it(`${rung.rung} ${rung.example} ${mode}`, () => {
      const project = load(rung.example);
      const base = { ...project.defaultParams, ...(rung.fixed ?? {}) };
      const dir = join(dataDir, `${rung.rung}-${rung.example}`);
      mkdirSync(dir, { recursive: true });
      if (mode === 'probe') {
        const r = buildAndExtract(project, base);
        console.log(JSON.stringify({ rung: rung.rung, ok: r.ok, buildMs: r.buildMs, extractMs: r.extractMs, faces: (r.parts as any[] | undefined)?.map((p) => p.faces.length) }));
        return;
      }
      if (mode === 'multi') {
        for (const c of multiCases.filter((m) => m.rung === rung.rung)) {
          const file = join(dir, `multi-${c.id}.json`);
          if (skipExisting && existsSync(file)) continue;
          const samples = [];
          for (const offsets of c.offsets) {
            const params: Record<string, unknown> = { ...base };
            offsets.forEach((f, i) => {
              const spec = rung.params.find((p) => p.name === c.params[i])!;
              params[spec.name] = spec.p0 + f * spec.scale;
            });
            const r = buildAndExtract(project, params);
            samples.push({ offsets, values: c.params.map((n) => params[n]), ...r });
          }
          writeFileSync(file, JSON.stringify({ rung: rung.rung, example: rung.example, id: c.id, params: c.params, samples }));
          console.log(`${rung.rung} multi ${c.id}: ${samples.filter((s) => s.ok).length}/${samples.length} ok`);
        }
        return;
      }
      for (const spec of rung.params.filter((p) => p.kind !== 'pose' && (!onlyParams || onlyParams.includes(p.name)))) {
        const file = join(dir, `${spec.name}.json`);
        if (skipExisting && existsSync(file)) continue;
        const samples = [];
        for (const { value, offset } of sampleValues(spec)) {
          const r = buildAndExtract(project, { ...base, [spec.name]: value });
          samples.push({ value, offset, ...r });
        }
        writeFileSync(file, JSON.stringify({ rung: rung.rung, example: rung.example, spec, samples }));
        const ms = samples.reduce((a, s) => a + s.buildMs + (s.extractMs ?? 0), 0);
        console.log(`${rung.rung} ${spec.name}: ${samples.filter((s) => s.ok).length}/${samples.length} ok, ${Math.round(ms)} ms`);
      }
    }, 7_200_000);
  }
});
