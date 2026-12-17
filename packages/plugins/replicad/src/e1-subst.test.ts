// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * E1 arm 2, substitution (lane e1-fits-above-kernel). Disposable, never merged.
 *
 * Each model is built three times: stock (the kernel fits), repro (explicit poles from the TypeScript reproduction
 * of OCCT's fit) and interp (explicit poles from The NURBS Book A9.1). For every returned part: validity
 * (BRepCheck_Analyzer), volume, area, the volume of the symmetric difference with the stock part, and the distance
 * of sampled mesh vertices of the substituted part to the stock part (BRepExtrema_DistShapeShape).
 *
 *   E1=subst E1_MODELS=spur-gearbox E1_PARAMS='{"backlash":0.3}' timeout 1800 npx vitest run src/e1-subst.test.ts --typecheck.enabled=false
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import * as replicad from 'replicad';
import initOpenCascade from 'replicad-opencascadejs/single/init';
import { E1, patchLoftWith } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/wrap.ts';

vi.mock('replicad', async (importOriginal) => {
  const orig = await importOriginal<any>();
  const { wrapReplicad } = await import('../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/wrap.ts');
  return wrapReplicad(orig);
});

const root = join(import.meta.dirname, '../../../..');
const e1Dir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/e1');
const exampleRoot = join(root, 'libs/tau-examples/src/kernels/replicad');
const models = (process.env['E1_MODELS'] ?? 'spur-gearbox').split(',');
const extra = JSON.parse(process.env['E1_PARAMS'] ?? '{}');
const modes = (process.env['E1_MODES'] ?? 'repro,interp').split(',') as Array<'repro' | 'interp'>;
const nSamples = Number(process.env['E1_SAMPLES'] ?? 300);

const parts = (out: any): Array<{ name: string; shape: any }> => {
  const list = Array.isArray(out) ? out : out?.shapes ?? [out];
  return list.map((x: any, i: number) => (x?.shape ? { name: `${i}:${x.name ?? 'part'}`, shape: x.shape } : { name: `${i}:shape`, shape: x })).filter((p: any) => p.shape && typeof p.shape.mesh === 'function');
};

describe.runIf(process.env['E1'] === 'subst')('E1 substitution', () => {
  it('rebuilds with explicit poles', async () => {
    const oc = await initOpenCascade();
    (replicad as any).setOC(oc);
    E1.oc = oc;
    patchLoftWith(replicad);
    mkdirSync(join(e1Dir, 'results'), { recursive: true });
    const valid = (s: any) => new oc.BRepCheck_Analyzer(s.wrapped, true, false, false).IsValid();
    const R: any = replicad;
    for (const m of models) {
      const mod = await import(join(exampleRoot, m, 'main.ts'));
      const params = { ...mod.defaultParams, ...extra };
      const build = (mode: 'stock' | 'repro' | 'interp') => {
        E1.mode = mode;
        E1.reset();
        const t0 = performance.now();
        const out = parts(mod.default(params));
        return { out, ms: performance.now() - t0, fitMs: E1.fits.reduce((s, f) => s + f.ms, 0), nFits: E1.fits.length, loftMs: E1.lofts.reduce((s, l) => s + l.ms, 0) };
      };
      const stock = build('stock');
      for (const mode of modes) {
        const sub = build(mode);
        for (let i = 0; i < stock.out.length; i += 1) {
          const a = stock.out[i]!;
          const b = sub.out[i];
          const row: any = { model: m, params: extra, mode, part: a.name, nFits: sub.nFits, buildMs: sub.ms, stockBuildMs: stock.ms, stockFitMs: stock.fitMs, subFitMs: sub.fitMs };
          try {
            if (!b) throw new Error('part missing');
            row.validStock = valid(a.shape);
            row.validSub = valid(b.shape);
            row.volStock = R.measureVolume(a.shape);
            row.volSub = R.measureVolume(b.shape);
            row.areaStock = R.measureArea(a.shape);
            row.areaSub = R.measureArea(b.shape);
            row.facesStock = a.shape.faces.length;
            row.facesSub = b.shape.faces.length;
            row.dVol = row.volSub - row.volStock;
            row.dArea = row.areaSub - row.areaStock;
            const changed = Math.abs(row.dVol) > 1e-9 * Math.abs(row.volStock) || Math.abs(row.dArea) > 1e-9 * Math.abs(row.areaStock) || process.env['E1_ALLDIST'] === '1';
            row.sampled = changed;
            if (changed) {
              const t1 = performance.now();
              if (process.env['E1_SYM'] === '1') try {
                row.symDiffVol = R.measureVolume(a.shape.clone().cut(b.shape.clone())) + R.measureVolume(b.shape.clone().cut(a.shape.clone()));
              } catch (error) {
                row.symDiffErr = String(error).slice(0, 200);
              }
              // distances: mesh vertices of the substituted part to the stock part
              const mesh = b.shape.mesh({ tolerance: 0.01, angularTolerance: 0.1 });
              const nv = mesh.vertices.length / 3;
              const step = Math.max(1, Math.floor(nv / nSamples));
              const ds: number[] = [];
              for (let v = 0; v < nv; v += step) {
                const vx = new oc.BRepBuilderAPI_MakeVertex(new oc.gp_Pnt(mesh.vertices[3 * v], mesh.vertices[3 * v + 1], mesh.vertices[3 * v + 2])).Vertex();
                const d = new oc.BRepExtrema_DistShapeShape(vx, a.shape.wrapped);
                ds.push(d.Value());
              }
              row.distMax = Math.max(...ds);
              row.distMean = ds.reduce((s, x) => s + x, 0) / ds.length;
              row.distN = ds.length;
              row.measureMs = performance.now() - t1;
            }
          } catch (error) {
            row.error = String(error).slice(0, 300);
          }
          appendFileSync(join(e1Dir, 'results', 'subst.jsonl'), JSON.stringify(row) + '\n');
          process.stderr.write(`[e1] ${m} ${mode} ${row.part} valid=${row.validSub} dVol=${row.dVol} dArea=${row.dArea} sym=${row.symDiffVol} dist=${row.distMax}\n`);
        }
      }
    }
  }, 7_200_000);
});
