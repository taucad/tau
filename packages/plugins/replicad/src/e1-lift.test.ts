// @vitest-environment node
/* oxlint-disable */
/* eslint-disable */
/**
 * E1 part 3 (lane e1-fits-above-kernel): the fitted faces of spur-gearbox as a word program, checked strictly
 * against fresh kernel runs. Disposable, never merged.
 *
 * The program: lift3's X1 trace of spur-gearbox (fit points as expressions of backlash), OCCT's fit reproduced on
 * traced scalars with its decision frozen and guarded, the model's placement (rotateAt, translate), and the Bezier
 * split the extractor makes. The check: every extrusion face of the pinion and the wheel, as lift3's extractor
 * records it from a fresh kernel run, against the program's words, at 5 admitted values per parameter and over
 * 20-step sweeps. 0 kernel runs inside an evaluation step.
 *
 *   E1=lift timeout 3600 npx vitest run src/e1-lift.test.ts --typecheck.enabled=false
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import * as replicad from 'replicad';
import initOpenCascade from 'replicad-opencascadejs/single/init';
import { E1 } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/wrap.ts';
import { buildFitProgram, evalProgram } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/liftfit.ts';
import { k, sin, cos } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/lift3/x2/lib/scalar.ts';
import type { S } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/lift3/x2/lib/scalar.ts';
import { extractPart } from '../../../../out/research/brep-wgsl-field-rendering-blueprint/lift3/s6/occt-extractor.ts';

vi.mock('replicad', async (importOriginal) => {
  const orig = await importOriginal<any>();
  const { wrapReplicad } = await import('../../../../out/research/brep-wgsl-field-rendering-blueprint/e1/wrap.ts');
  return wrapReplicad(orig);
});

const root = join(import.meta.dirname, '../../../..');
const e1Dir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/e1');
const lift3Dir = join(root, 'out/research/brep-wgsl-field-rendering-blueprint/lift3');
const exampleRoot = join(root, 'libs/tau-examples/src/kernels/replicad');

const D2R = Math.PI / 180;
const rotZ = (x: S, y: S, deg: S): [S, S] => {
  const a = deg.mul(D2R);
  const c = cos(a);
  const s = sin(a);
  return [x.mul(c).sub(y.mul(s)), x.mul(s).add(y.mul(c))];
};

describe.runIf(process.env['E1'] === 'lift')('E1 lift of fitted faces', () => {
  it('spur-gearbox', async () => {
    const oc = await initOpenCascade();
    (replicad as any).setOC(oc);
    E1.oc = oc;
    E1.mode = 'stock';
    mkdirSync(join(e1Dir, 'results'), { recursive: true });
    const t = JSON.parse(readFileSync(join(lift3Dir, 'traces', 'spur-gearbox.json'), 'utf8'));
    const fitCalls = t.calls.filter((c: any) => c.name === 'drawPointsInterpolation');
    const mod = await import(join(exampleRoot, 'spur-gearbox', 'main.ts'));
    const defaults = { backlash: 0.18, faceWidth: 16, inputAngle: 0 };
    const slotNames = ['backlash', 'faceWidth', 'inputAngle'];
    const nPinion = 36;
    const t0 = performance.now();
    const built = buildFitProgram(
      t,
      fitCalls,
      (i, x, y, s) => {
        const z = k(19).sub(s['faceWidth']!.div(2));
        if (i < nPinion) {
          const [rx, ry] = rotZ(x, y, s['inputAngle']!);
          return [rx.add(-72), ry, z];
        }
        const ang = k(180 / 54).sub(s['inputAngle']!.div(3));
        const [rx, ry] = rotZ(x, y, ang);
        return [rx, ry, z];
      },
      slotNames,
      defaults,
    );
    const buildMs = performance.now() - t0;
    const prog = built.prog;
    const outRegs = built.fits.map((f) => ({ segs: f.segs.map((sg) => sg.map((p) => p.map((c) => (c.live ? { r: c.r } : { c: c.v })))), knots: f.knots.map((x: S) => (x.live ? x.r : x.v)), knotsLive: f.knots.map((x: S) => x.live) }));
    const guardRegs = built.guards.map((g) => ({ name: g.name, r: g.v.live ? g.v.r : -1, c: g.v.v }));
    process.stderr.write(`[e1] program: ${prog.ins.length} instructions, ${built.guards.length} guards, built in ${buildMs.toFixed(0)} ms\n`);
    const regs = new Float64Array(prog.ins.length);
    const evalAt = (p: Record<string, number>) => {
      const sv = prog.slots.map((n) => p[n]!);
      const t1 = performance.now();
      evalProgram(prog, sv, regs);
      const ms = performance.now() - t1;
      const rv = (x: { r?: number; c?: number }) => (x.r !== undefined ? regs[x.r]! : x.c!);
      const fits = outRegs.map((f) => ({ segs: f.segs.map((sg) => sg.map((pp) => pp.map(rv))), knots: f.knots.map((x, i) => (f.knotsLive[i] ? regs[x]! : x)) }));
      const failed = guardRegs.filter((g) => (g.r >= 0 ? regs[g.r]! : g.c) <= 0).map((g) => g.name);
      return { fits, failed, ms };
    };
    // the kernel's extrusion faces at a parameter point (pinion and wheel only)
    const kernelAt = (p: Record<string, number>) => {
      const out = mod.default({ ...mod.defaultParams, ...p, part: 'gears' });
      const recs: any[] = [];
      const faceCounts: number[] = [];
      for (const [pi, cfg] of out.entries()) {
        const { part } = extractPart(oc, cfg.shape.wrapped, { name: `${pi}:${cfg.name}`, colour: [0.5, 0.5, 0.5], linearTolerance: 0.05, angularToleranceRad: 0.2 });
        faceCounts.push(part.faces.length);
        for (const f of part.faces) if (f.surface.kind === 'extrusion') recs.push({ part: cfg.name, face: f.ordinal, s: f.surface, box: f.box });
      }
      return { recs, faceCounts };
    };
    const compare = (lift: ReturnType<typeof evalAt>, ker: ReturnType<typeof kernelAt>) => {
      let maxD = 0;
      let matched = 0;
      let knotD = 0;
      const used = new Set<number>();
      for (const r of ker.recs) {
        const segs = r.s.curve.segments;
        const first = segs[0].cps.slice(0, 3);
        const last = segs[segs.length - 1].cps.slice(-4, -1);
        // nearest lifted fit by curve end points (either direction)
        let best = -1;
        let bd = Infinity;
        lift.fits.forEach((f, i) => {
          const a = f.segs[0]![0]!;
          const b = f.segs[f.segs.length - 1]![f.segs[0]!.length - 1]!;
          const d = Math.max(Math.hypot(a[0]! - first[0], a[1]! - first[1], a[2]! - first[2]), Math.hypot(b[0]! - last[0], b[1]! - last[1], b[2]! - last[2]));
          if (d < bd) ((bd = d), (best = i));
        });
        if (best < 0 || bd > 1e-3) continue;
        used.add(best);
        matched += 1;
        const f = lift.fits[best]!;
        if (f.segs.length !== segs.length) {
          maxD = Infinity;
          continue;
        }
        segs.forEach((sg: any, si: number) => {
          const deg = r.s.curve.degree;
          for (let j = 0; j <= deg; j += 1) for (let d = 0; d < 3; d += 1) maxD = Math.max(maxD, Math.abs(sg.cps[j * 4 + d] - f.segs[si]![j]![d]!));
          knotD = Math.max(knotD, Math.abs(sg.t0 - f.knots[si]!), Math.abs(sg.t1 - f.knots[si + 1]!));
        });
      }
      return { maxD, knotD, matched, kernelFaces: ker.recs.length, liftedFits: lift.fits.length, distinctUsed: used.size, faceCounts: ker.faceCounts };
    };
    const ranges: Record<string, [number, number]> = { backlash: [0.08, 0.5], faceWidth: [10, 18], inputAngle: [-180, 180] };
    const rows: any[] = [];
    const file = join(e1Dir, 'results', 'lift-spur.jsonl');
    writeFileSync(file, '');
    // base check
    const base = compare(evalAt(defaults), kernelAt(defaults));
    process.stderr.write(`[e1] base ${JSON.stringify(base)}\n`);
    appendFileSync(file, JSON.stringify({ kind: 'base', buildMs, ins: prog.ins.length, guards: built.guards.length, ...base }) + '\n');
    for (const name of slotNames) {
      const [lo, hi] = ranges[name]!;
      const d0 = defaults[name as keyof typeof defaults];
      const admitted = [lo, d0 + (lo - d0) / 2, d0 + (hi - d0) / 2, hi, d0 + (hi - d0) * 0.9];
      const sweep = Array.from({ length: 20 }, (_, i) => lo + ((hi - lo) * i) / 19);
      for (const [kind, vals] of [['admitted', admitted], ['sweep', sweep]] as const) {
        for (const v of vals) {
          const p = { ...defaults, [name]: v };
          const L = evalAt(p);
          const kr = kernelAt(p);
          const c = compare(L, kr);
          const row = { kind, param: name, value: v, evalMs: L.ms, guardsFailed: L.failed.length, firstFailed: L.failed[0], ...c };
          rows.push(row);
          appendFileSync(file, JSON.stringify(row) + '\n');
        }
      }
      const mine = rows.filter((r) => r.param === name);
      process.stderr.write(`[e1] ${name}: maxD=${Math.max(...mine.map((r) => r.maxD))} knotD=${Math.max(...mine.map((r) => r.knotD))} matched=${Math.min(...mine.map((r) => r.matched))}/${Math.max(...mine.map((r) => r.kernelFaces))} guardsFailed=${Math.max(...mine.map((r) => r.guardsFailed))} evalMs(med)=${mine.map((r) => r.evalMs).sort((a, b) => a - b)[mine.length >> 1]}\n`);
    }
  }, 7_200_000);
});
