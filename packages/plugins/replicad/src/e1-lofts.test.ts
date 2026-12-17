// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * E1 arm 1, lofts (lane e1-fits-above-kernel). Disposable, never merged.
 *
 * Captures every loft of an example (sections and the kernel's result) and compares each result face with the
 * TypeScript construction from the same sections (out/.../e1/loft.ts): ruled surfaces and skinning.
 *
 *   E1=lofts E1_MODELS=wheelbarrow timeout 1800 npx vitest run src/e1-lofts.test.ts --typecheck.enabled=false
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import * as replicad from 'replicad';
import initOpenCascade from 'replicad-opencascadejs/single/init';
import { E1, patchLoftWith } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/wrap.ts';
import { analyseLoft, analyseLoft2 } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/loft.ts';

vi.mock('replicad', async (importOriginal) => {
  const orig = await importOriginal<any>();
  const { wrapReplicad } = await import('../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/wrap.ts');
  return wrapReplicad(orig);
});

const root = join(import.meta.dirname, '../../../..');
const e1Dir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/e1');
const exampleRoot = join(root, 'libs/tau-examples/src/kernels/replicad');
const models = (process.env['E1_MODELS'] ?? 'wheelbarrow').split(',');
const extra = JSON.parse(process.env['E1_PARAMS'] ?? '{}');

describe.runIf(process.env['E1'] === 'lofts')('E1 lofts', () => {
  it('compares lofts', async () => {
    const oc = await initOpenCascade();
    (replicad as any).setOC(oc);
    E1.oc = oc;
    patchLoftWith(replicad);
    mkdirSync(join(e1Dir, 'results'), { recursive: true });
    for (const m of models) {
      const file = m.includes('/') ? join(exampleRoot, m) : join(exampleRoot, m, 'main.ts');
      const mod = await import(file);
      E1.mode = 'stock';
      E1.reset();
      E1.keepLoftShapes = true;
      const fn = process.env['E1_FN'] ? mod[process.env['E1_FN']] : mod.default;
      try {
        fn(process.env['E1_FN'] ? undefined : { ...mod.defaultParams, ...extra });
      } catch (error) {
        process.stderr.write(`[e1] ${m} main threw ${String(error).slice(0, 200)}\n`);
      }
      E1.keepLoftShapes = false;
      const rows = E1.lofts.map((l, i) => {
        try {
          return { i, ...analyseLoft(oc, replicad, l), second: process.env['E1_LOFT2'] === '1' ? analyseLoft2(oc, replicad, l) : undefined };
        } catch (error) {
          return { i, api: l.api, error: String((error as Error)?.stack ?? error).slice(0, 600) };
        }
      });
      const tag = m.replaceAll('/', '_');
      writeFileSync(join(e1Dir, 'results', `lofts-${tag}${process.env['E1_TAG'] ?? ''}.json`), JSON.stringify({ model: m, params: extra, lofts: rows }, null, 1));
      process.stderr.write(`[e1] ${m}: ${rows.length} lofts\n`);
    }
  }, 7_200_000);
});
