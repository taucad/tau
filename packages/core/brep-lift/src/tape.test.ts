/**
 * The tape folds `0 * x` but keeps a live `x` it drops among the result's hidden operands, so the lift can guard its
 * finiteness (I10): a degenerate value never vanishes behind a fold.
 */
import { evaluateScalarProgram } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { liftInputOf, loadModel, loadTrace } from '#fixtures.test-support.js';
import { lift } from '#lift.js';
import { arithmetic, createTape } from '#tape.js';

describe('folded products', () => {
  it('carry the live operand a fold dropped through later arithmetic', () => {
    const tape = createTape();
    const { mul, add, sqrt, term } = arithmetic(tape);
    const x = tape.slot(0, 4);
    const root = sqrt(x);
    const folded = mul(0, root);
    expect(tape.live(folded)).toBe(false);
    expect([...(folded.h ?? [])]).toEqual([root.r]);
    const y = add(folded, mul(x, 2));
    expect([...(y.h ?? [])]).toEqual([root.r]);
    expect(mul(term(0), term(3)).h).toBeUndefined();
  });

  it.each(['hollow-box', 'ibeam', 'drinking-glass'])('%s: a guard holds every folded operand finite', (model) => {
    const { artifact } = lift(liftInputOf(loadModel(model), loadTrace(model)));
    const guard = artifact.guards.find((item) => item.name === 'folded products stay finite');
    expect(guard).toBeDefined();
    const base = evaluateScalarProgram(
      artifact.program,
      artifact.slots.map((slot) => slot.base),
    );
    expect(base[guard!.reg]).toBe(1);
    expect(guard!.slots.length).toBeGreaterThan(0);
  });
});
