/**
 * The lift on X4's three models from their stored traces and native-extractor tables (no kernel runs here):
 * base-point match and check, A7 (every output word against the kernel inside the guards), A10 (the guard fails before
 * the kernel changes topology, no false alarm on stable samples) and X2's two controls.
 */
import {
  createScalarEvaluator,
  evaluateScalarProgram,
  failedScalarGuards,
  scalarGuardMargins,
} from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { checkAllParametersMoved, compareLiftedWords, demoteSlots, liftWordTolerance } from '#check.js';
import { liftInputOf, loadModel, loadTrace, slotValuesOf } from '#fixtures.test-support.js';
import type { ModelFixture, TraceInput } from '#fixtures.test-support.js';
import { lift, liftBaseTolerance } from '#lift.js';
import { liftInterpreter } from '#rules/index.js';
import { arithmetic } from '#tape.js';
import type { LiftedArtifact, LiftInterpreter } from '#types.js';

const models = ['hollow-box', 'ibeam', 'drinking-glass'] as const;

const lifted = new Map(
  models.map((model) => {
    const fixture = loadModel(model);
    const trace = loadTrace(model);
    return [model, { fixture, trace, result: lift(liftInputOf(fixture, trace)) }] as const;
  }),
);

const get = (model: (typeof models)[number]) => lifted.get(model)!;

/** Every same-structure sample: its comparison. */
function compareSamples(artifact: LiftedArtifact, fixture: ModelFixture) {
  return fixture.samples.map((sample) => {
    const slots = slotValuesOf(artifact.slots, sample.values);
    return {
      sample,
      comparison: compareLiftedWords(artifact, slots, sample.shadows ?? fixture.shadows),
    };
  });
}

describe('lift on stored traces and native tables', () => {
  it.each(models)('%s: every face matches one rule surface and every slot is exact', (model) => {
    const { result } = get(model);
    expect(result.statistics.facesMatched).toBe(result.statistics.faces);
    expect(result.statistics.ambiguous).toBe(0);
    expect(result.statistics.unsolved).toBe(0);
    expect(result.statistics.curvesKept).toBe(0);
    expect(result.artifact.notLifted).toEqual({});
    expect(result.demoted).toEqual([]);
    expect(result.artifact.slots.map((slot) => [slot.level, slot.reason])).toEqual(
      result.artifact.slots.map(() => ['exact', 'lifted']),
    );
  });

  it.each(models)('%s: the base-point check passes on every output', (model) => {
    const { result, fixture } = get(model);
    const { artifact } = result;
    expect(artifact.checked.base.words).toBe(artifact.outputs.length);
    expect(artifact.checked.base.maxWordError).toBeLessThan(liftBaseTolerance);
    const base = compareLiftedWords(artifact, slotValuesOf(artifact.slots, {}), fixture.shadows);
    expect(base.failedGuards).toEqual([]);
    expect(base.maxWordError).toBeLessThan(liftBaseTolerance);
  });

  it('solves the vertices by the methods X2 found', () => {
    expect(get('hollow-box').result.statistics).toMatchObject({
      vertices: 32,
      linear: 32,
      newton: 0,
    });
    expect(get('ibeam').result.statistics).toMatchObject({
      vertices: 40,
      linear: 40,
      newton: 0,
    });
    expect(get('drinking-glass').result.statistics).toMatchObject({
      vertices: 8,
      linear: 0,
      // Where a blend meets the wall, a cone.
      newton: 4,
    });
    expect(get('drinking-glass').result.artifact.solves).toEqual([
      { kind: 'gauss-newton', iterations: 8, vertices: 4, seed: 'base-vertex' },
    ]);
  });

  it('declares margins by guard source, never below the frozen least, and angle margins for angle guards', () => {
    let angles = 0;
    for (const model of models) {
      for (const guard of get(model).result.artifact.guards) {
        const least = scalarGuardMargins[guard.source];
        expect(guard.margin, guard.name).toBeGreaterThanOrEqual(least);
        const angle = /branch held|arc sweep|extremes held|too short for the table/.test(guard.name ?? '');
        if (angle) {
          angles += 1;
        } else {
          expect(guard.margin, guard.name).toBe(least);
        }
      }
    }
    expect(angles).toBeGreaterThan(0);
    // The rim fillet's torus (minor radius 0.4 mm): its angle guards hold 1e-4 mm of arc, 2.5e-4 rad.
    const rim = get('drinking-glass').result.artifact.guards.filter(
      (guard) => guard.name?.includes('branch held') && guard.margin > 1e-4,
    );
    expect(rim.length).toBeGreaterThan(0);
    expect(Math.max(...rim.map((guard) => guard.margin))).toBeCloseTo(1e-4 / 0.4, 12);
  });
});

describe('A7: every output word against the kernel inside the guards', () => {
  it('matches at 100 points or more, within 1e-4 mm', () => {
    let points = 0;
    let worst = 0;
    for (const model of models) {
      const { result, fixture } = get(model);
      for (const { sample, comparison } of compareSamples(result.artifact, fixture)) {
        if (!sample.same || comparison.failedGuards.length > 0) {
          continue;
        }
        points += 1;
        worst = Math.max(worst, comparison.maxWordError);
        expect(comparison.failures, `${model} ${JSON.stringify(sample.values)}`).toEqual([]);
      }
    }
    expect(points).toBeGreaterThanOrEqual(100);
    expect(worst).toBeLessThan(liftWordTolerance);
    expect(worst).toBeLessThan(1e-9);
  });
});

describe('A10: the guard fails before the kernel changes topology', () => {
  const { result, fixture } = get('drinking-glass');
  const { artifact } = result;

  it('raises no alarm on a stable sample and fails on every changed one', () => {
    for (const model of models) {
      const { result: modelResult, fixture: modelFixture } = get(model);
      for (const { sample, comparison } of compareSamples(modelResult.artifact, modelFixture)) {
        if (sample.same) {
          expect(comparison.failedGuards, `${model} ${JSON.stringify(sample.values)}`).toEqual([]);
        } else {
          expect(comparison.failedGuards.length, `${model} ${JSON.stringify(sample.values)}`).toBeGreaterThan(0);
        }
      }
    }
    expect(fixture.samples.filter((sample) => !sample.same).length).toBeGreaterThan(0);
  });

  it.each([
    ['rimFilletRadius', 0.4],
    ['wallThickness', 1],
  ] as const)('%s: the guards fail on the stable side of the recorded break', (name, base) => {
    const recorded = fixture.breaks.find((item) => item.name === name)!;
    const fails = (value: number): boolean => {
      const registers = evaluateScalarProgram(artifact.program, slotValuesOf(artifact.slots, { [name]: value }));
      return failedScalarGuards(artifact.guards, registers).length > 0;
    };
    // Kernel break (stored): the last value with the base structure, and the first without.
    expect(fails(base)).toBe(false);
    expect(fails(recorded.broken)).toBe(true);
    // The guards' own break, bisected on the program.
    let inside: number = base;
    let outside = recorded.broken;
    while (Math.abs(outside - inside) > 1e-12) {
      const mid = (inside + outside) / 2;
      if (fails(mid)) {
        outside = mid;
      } else {
        inside = mid;
      }
    }
    // The guard fires first: between the base and the kernel's last stable value.
    expect(Math.abs(outside - base)).toBeLessThan(Math.abs(recorded.stable - base));
    expect(Math.abs(recorded.stable - outside)).toBeLessThan(1e-3);
  });
});

/**
 * X2's wrong torus: a fillet beside a cone whose line is offset level by the radius instead of along its normal, which is
 * wrong for any line that is not upright.
 */
const horizontalFillets: LiftInterpreter = {
  ...liftInterpreter,
  *interpret(tape, ...others) {
    const { add, mul, sqrt, sub } = arithmetic(tape);
    const right = yield* liftInterpreter.interpret(tape, ...others);
    return {
      ...right,
      solids: right.solids.map((solid) => ({
        ...solid,
        surfaces: solid.surfaces.map((surface) => {
          const { shape, label } = surface;
          const [, first, second, a, b] = /^fillet (.+) \/ (.+) \((-?1), (-?1)\)$/u.exec(label) ?? [];
          const beside = solid.surfaces.find(
            (wall) => wall.shape.kind === 'cone' && [first, second].includes(wall.label),
          );
          if (shape.kind !== 'torus' || beside?.shape.kind !== 'cone') {
            return surface;
          }
          const { slope } = beside.shape;
          const by = mul(sub(1, sqrt(add(mul(slope, slope), 1))), Number(beside.label === first ? a : b));
          return { ...surface, shape: { ...shape, major: add(shape.major, mul(shape.minor, by)) } };
        }),
      })),
    };
  },
};

describe("X2's controls", () => {
  it('rejects the wrong torus at the base point and keeps the other words exact', () => {
    const { fixture } = get('drinking-glass');
    const { trace } = get('drinking-glass');
    const wrong = lift({ ...liftInputOf(fixture, trace), interpreter: horizontalFillets });
    expect(wrong.statistics.facesMatched).toBeLessThan(wrong.statistics.faces);
    expect(wrong.artifact.notLifted['no-rule']).toBeGreaterThan(0);
    expect(wrong.artifact.checked.base.maxWordError).toBeLessThan(liftBaseTolerance);
    // The fillet has no face the rules know: what decides it is no longer exact.
    expect(wrong.artifact.slots.some((slot) => slot.level === 'first-order')).toBe(true);
    for (const { sample, comparison } of compareSamples(wrong.artifact, fixture)) {
      if (sample.same && comparison.failedGuards.length === 0) {
        expect(comparison.failures).toEqual([]);
      }
    }
  });

  it('passes the coincidence trap at the base and catches it with every parameter moved', () => {
    const { fixture } = get('hollow-box');
    // The shell thickness written as the literal 2, which equals `thickness` only at the default.
    const trap: TraceInput = loadTrace('hollow-box', {
      seq: 4,
      path: '[0]',
      literal: 2,
    });
    const { artifact } = lift(liftInputOf(fixture, trap));
    expect(artifact.checked.base.maxWordError).toBeLessThan(liftBaseTolerance);
    expect(artifact.notLifted).toEqual({});
    // A generic point that moves every parameter, inside the guards.
    const generic = fixture.samples.find(
      (sample) => sample.same && Object.keys(sample.values).length === artifact.slots.length,
    )!;
    const check = checkAllParametersMoved(artifact, slotValuesOf(artifact.slots, generic.values), generic.shadows!);
    expect(check.passed).toBe(false);
    expect(check.failures.length).toBeGreaterThan(0);
    expect(check.demote.length).toBeGreaterThan(0);
    const demoted = demoteSlots(artifact.slots, check.demote);
    expect(
      demoted
        .filter((slot) => slot.reason === 'check-failed')
        .map((slot) => slot.pointer)
        .toSorted(),
    ).toEqual(check.demote.toSorted());
    // The honest trace passes the same check.
    const honest = get('hollow-box').result.artifact;
    expect(checkAllParametersMoved(honest, slotValuesOf(honest.slots, generic.values), generic.shadows!).passed).toBe(
      true,
    );
  });

  it('refuses a generic point outside the guards', () => {
    const { result, fixture } = get('drinking-glass');
    const changed = fixture.samples.find((sample) => !sample.same)!;
    expect(() =>
      checkAllParametersMoved(result.artifact, slotValuesOf(result.artifact.slots, changed.values), fixture.shadows),
    ).toThrow(RangeError);
  });
});

describe('levels and the parameter map', () => {
  it('leaves the words of a face with a parameter map unlifted (PA-1 § 3)', () => {
    const { fixture, trace } = get('hollow-box');
    const { faces } = fixture.table.header.parts[0]!.counts;
    const maps = new Uint8Array(faces);
    maps[0] = 1;
    const result = lift({
      ...liftInputOf(fixture, trace),
      parameterMaps: [maps],
    });
    expect(result.statistics.facesMatched).toBe(faces - 1);
    expect(result.artifact.notLifted['no-rule']).toBeGreaterThan(0);
    const offset = fixture.table.words(0, 'faces')[1]!;
    const face0 = (output: { section: string; word: number }): boolean =>
      output.section === 'surfaces' && output.word >= offset && output.word < offset + 12;
    expect(get('hollow-box').result.artifact.outputs.some(face0)).toBe(true);
    expect(result.artifact.outputs.some(face0)).toBe(false);
    expect(result.artifact.slots.some((slot) => slot.level === 'first-order' && slot.reason === 'no-rule')).toBe(true);
  });

  it('keeps structural parameters and evaluates its program with every slot', () => {
    const { result } = get('drinking-glass');
    expect(result.artifact.structural.map((item) => item.pointer)).toEqual(['/filletRim', '/filletBase']);
    const evaluator = createScalarEvaluator({
      program: result.artifact.program,
      slots: slotValuesOf(result.artifact.slots, {}),
    });
    for (const [index] of result.artifact.slots.entries()) {
      expect(result.artifact.outputs.some((output) => evaluator.dependsOn(output.reg, index))).toBe(true);
    }
  });
});
