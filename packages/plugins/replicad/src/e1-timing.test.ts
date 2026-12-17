// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * E1 arm 3, timing control (lane e1-fits-above-kernel): the kernel's fitting routines called alone, as a drag step
 * under option 3b would call them. Single-thread Replicad WASM in Node 22, warm (one discarded run), medians.
 *
 *   E1=timing timeout 3600 npx vitest run src/e1-timing.test.ts --typecheck.enabled=false
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import * as replicad from 'replicad';
import initOpenCascade from 'replicad-opencascadejs/single/init';
import { E1, patchLoftWith, kernelFit } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/wrap.ts';

vi.mock('replicad', async (importOriginal) => {
  const orig = await importOriginal<any>();
  const { wrapReplicad } = await import('../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/wrap.ts');
  return wrapReplicad(orig);
});

const root = join(import.meta.dirname, '../../../..');
const e1Dir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/e1');
const exampleRoot = join(root, 'libs/tau-examples/src/kernels/replicad');
const reps = Number(process.env['E1_REPS'] ?? 15);
const med = (xs: number[]) => {
  const a = xs.slice().sort((x, y) => x - y);
  return a[a.length >> 1]!;
};

describe.runIf(process.env['E1'] === 'timing')('E1 timing control', () => {
  it('times fit, loft and pipe-shell calls alone', async () => {
    const oc = await initOpenCascade();
    (replicad as any).setOC(oc);
    E1.oc = oc;
    patchLoftWith(replicad);
    const R: any = E1.R;
    const out: any = { fits: [], lofts: [], sweeps: [] };
    // twisted extrusions: Sketch.extrude with twistAngle (genericSweep / MakePipeShell inside)
    const twist: number[] = [];
    const S = R.Sketch.prototype;
    const origExtrude = S.extrude;
    S.extrude = function (this: any, h: any, cfg: any = {}) {
      if (cfg?.twistAngle === undefined) return origExtrude.call(this, h, cfg);
      const t0 = performance.now();
      try {
        return origExtrude.call(this, h, cfg);
      } finally {
        twist.push(performance.now() - t0);
      }
    };
    const models = (process.env['E1_MODELS'] ?? 'spur-gearbox,planetary-gear-system,cycloidal-gear,worm-gear-system,helical-gear,wheelbarrow,bottle,stress-test,card-holder').split(',');
    for (const m of models) {
      const mod = await import(join(exampleRoot, m, 'main.ts'));
      E1.mode = 'stock';
      E1.reset();
      E1.keepLoftShapes = true;
      twist.length = 0;
      const t0 = performance.now();
      mod.default(mod.defaultParams);
      const modelMs = performance.now() - t0;
      E1.keepLoftShapes = false;
      const fits = E1.fits.slice();
      const lofts = E1.lofts.slice();
      // fits alone: all fits of one model evaluation = one drag step
      if (fits.length) {
        const step: number[] = [];
        const per: number[] = [];
        for (let r = 0; r <= reps; r += 1) {
          const t1 = performance.now();
          for (const f of fits) {
            const t2 = performance.now();
            const c = kernelFit(oc, f.points, f.cfg, f.kind === '2d' ? 2 : 3);
            if (r > 0) per.push(performance.now() - t2);
            c.delete?.();
          }
          if (r > 0) step.push(performance.now() - t1);
        }
        out.fits.push({ model: m, n: fits.length, nPoints: [...new Set(fits.map((f) => f.points.length))], stepMedianMs: med(step), perFitMedianMs: med(per), perFitMaxMs: Math.max(...per), modelMs });
      }
      for (const [i, l] of lofts.entries()) {
        const times: number[] = [];
        for (let r = 0; r <= Math.min(reps, 9); r += 1) {
          const ws = l.sections.map((w: any) => w.clone());
          const t1 = performance.now();
          const s = R.loft(ws, { ruled: l.ruled, ...(l.cfg?.endPoint ? { endPoint: l.cfg.endPoint } : {}), ...(l.cfg?.startPoint ? { startPoint: l.cfg.startPoint } : {}) });
          if (r > 0) times.push(performance.now() - t1);
          s.delete?.();
        }
        out.lofts.push({ model: m, i, api: l.api, ruled: l.ruled, n: l.nSections, medianMs: med(times), firstCallMs: l.ms, modelMs });
      }
      if (twist.length) {
        // re-run the model to collect more twisted-extrusion samples
        for (let r = 0; r < Math.min(reps, 5); r += 1) mod.default(mod.defaultParams);
        out.sweeps.push({ model: m, calls: twist.length, medianMs: med(twist.slice(1)), firstMs: twist[0], modelMs });
      }
      process.stderr.write(`[e1] ${m} fits=${fits.length} lofts=${lofts.length} twist=${twist.length}\n`);
    }
    // the kernel's kestrel propeller loft
    const prop = await import(join(exampleRoot, 'kestrel-240-quadcopter/parts/propulsion/propeller.ts'));
    E1.reset();
    E1.keepLoftShapes = true;
    prop.buildPropeller();
    E1.keepLoftShapes = false;
    for (const l of E1.lofts) {
      const times: number[] = [];
      for (let r = 0; r <= 9; r += 1) {
        const ws = l.sections.map((w: any) => w.clone());
        const t1 = performance.now();
        const s = R.loft(ws, { ruled: l.ruled, ...(l.cfg?.endPoint ? { endPoint: l.cfg.endPoint } : {}) });
        if (r > 0) times.push(performance.now() - t1);
        s.delete?.();
      }
      out.lofts.push({ model: 'kestrel propeller', api: l.api, ruled: l.ruled, n: l.nSections, medianMs: med(times), firstCallMs: l.ms });
    }
    writeFileSync(join(e1Dir, 'results', 'timing.json'), JSON.stringify(out, null, 1));
    process.stderr.write(JSON.stringify(out) + '\n');
  }, 7_200_000);
});
