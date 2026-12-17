// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * E1 (brep-kernel-free-coverage-options, run 2026-12-17-options, lane e1-fits-above-kernel). Disposable, never merged.
 *
 * Arm A, fits: every fit call of an example is captured (Replicad mocked through out/.../e1/wrap.ts), the kernel's
 * own fit (`Geom2dAPI_PointsToBSpline` / `GeomAPI_PointsToBSpline`, Replicad's arguments) is compared with
 * the TypeScript reproduction of OCCT's algorithm (`occtFit`) and with textbook interpolation (`globalInterp`).
 *
 * Run (from packages/plugins/replicad):
 *   E1=fits E1_MODELS=spur-gearbox timeout 900 npx vitest run src/e1-fits.test.ts --typecheck.enabled=false
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import * as replicad from 'replicad';
import initOpenCascade from 'replicad-opencascadejs/single/init';
import { E1, patchLoftWith } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/wrap.ts';
import { compareFit } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/compare.ts';

vi.mock('replicad', async (importOriginal) => {
  const orig = await importOriginal<any>();
  const { wrapReplicad } = await import('../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/wrap.ts');
  return wrapReplicad(orig);
});

const root = join(import.meta.dirname, '../../../..');
const e1Dir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/e1');
const exampleRoot = join(root, 'libs/tau-examples/src/kernels/replicad');
const models = (process.env['E1_MODELS'] ?? 'spur-gearbox').split(',');

describe.runIf(process.env['E1'] === 'fits')('E1 fits', () => {
  it('captures and compares fits', async () => {
    const oc = await initOpenCascade();
    (replicad as any).setOC(oc);
    E1.oc = oc;
    patchLoftWith(replicad);
    mkdirSync(join(e1Dir, 'results', 'sweep'), { recursive: true });
    // E1_SWEEP=param:lo:hi:n (n values, ends included); without it, the defaults only
    const sw = process.env['E1_SWEEP']?.split(':');
    for (const m of models) {
      const mod = await import(join(exampleRoot, m, 'main.ts'));
      const values = sw ? Array.from({ length: Number(sw[3]) }, (_, i) => Number(sw[1]) + ((Number(sw[2]) - Number(sw[1])) * i) / (Number(sw[3]) - 1)) : [undefined];
      for (const value of values) {
        E1.mode = 'stock';
        E1.reset();
        const params = value === undefined ? mod.defaultParams : { ...mod.defaultParams, [sw![0]!]: value };
        const t0 = performance.now();
        let error: string | undefined;
        try {
          mod.default(params);
        } catch (e) {
          error = String(e).slice(0, 200);
        }
        const ms = performance.now() - t0;
        const rows = E1.fits.map((f, i) => ({ i, ...compareFit(oc, f), points: process.env['E1_KEEP_POINTS'] ? f.points : undefined }));
        const out = { model: m, param: sw?.[0], value, ms, error, fits: rows, lofts: E1.lofts.map((l) => ({ api: l.api, ruled: l.ruled, n: l.nSections, ms: l.ms, ok: l.ok })) };
        const tag = value === undefined ? m : `${m}-${sw![0]}-${value.toPrecision(6)}`;
        writeFileSync(join(e1Dir, 'results', sw ? `sweep/fits-${tag}.json` : `fits-${tag}.json`), JSON.stringify(out, null, 1));
        process.stderr.write(`[e1] ${tag}: ${ms.toFixed(0)} ms, ${rows.length} fits, ${E1.lofts.length} lofts ${error ?? ''}\n`);
      }
    }
  }, 3_600_000);
});
