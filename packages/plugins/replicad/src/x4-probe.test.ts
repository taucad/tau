// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * X4 spike probe (disposable): run X1's tracer once per model and dump the trace. Run with X4=1.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import * as replicad from 'replicad';
import initOpenCascade from 'replicad-opencascadejs/single/init';
import { traceRun, exprText } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/x4/trace.ts';

const root = join(import.meta.dirname, '../../../..');
const examples = join(root, 'libs/tau-examples/src/kernels/replicad');
const outDir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/x4/results');

describe.runIf(process.env['X4'] === '1')('x4 probe', () => {
  it('traces', async () => {
    mkdirSync(outDir, { recursive: true });
    const oc = await initOpenCascade();
    replicad.setOC(oc);
    for (const ex of ['hollow-box', 'ibeam', 'drinking-glass']) {
      const mod = await import('../../../../out/research/brep-wgsl-field-rendering-blueprint/x4/trace.ts');
      const m = mod.loadTraced(examples, ex, replicad);
      const { trace } = await traceRun(examples, ex, replicad, m.defaultParams);
      writeFileSync(join(outDir, `probe-trace-${ex}.json`), JSON.stringify(trace, null, 1));
      console.log('==', ex);
      for (const c of trace.calls) console.log(c.seq, c.name, c.kind, c.leaves.map((l) => `${l.path}=${l.value}${l.expr !== undefined ? ` :: ${exprText(trace, l.expr)}` : ''}`).join(' | '));
      for (const g of trace.guards) console.log('guard', g.line, g.kind, g.outcome, exprText(trace, g.a), exprText(trace, g.b), g.text);
      console.log('escapes', JSON.stringify(trace.escapes));
    }
  }, 600_000);
});
