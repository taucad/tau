import * as fc from 'fast-check';
import { scalarOpArity, scalarOps } from '#instruction.js';
import type { ScalarRegisterOp } from '#instruction.js';
import type { ScalarProgramBuilder } from '#program.js';

/** A random expression over slots, for property tests. */
export type Expression =
  | Readonly<{ kind: 'slot'; index: number }>
  | Readonly<{ kind: 'constant'; value: number }>
  | Readonly<{
      kind: 'op';
      op: ScalarRegisterOp;
      operands: readonly Expression[];
    }>;

export const registerOps = scalarOps.filter((op): op is ScalarRegisterOp => op !== 'const' && op !== 'slot');

/** Doubles that exercise signs, zeros, small and large magnitudes, and the non-finite values. */
export const interestingDouble = (): fc.Arbitrary<number> =>
  fc.oneof(
    { weight: 6, arbitrary: fc.double({ min: -1e3, max: 1e3, noNaN: true }) },
    { weight: 2, arbitrary: fc.integer({ min: -10, max: 10 }) },
    {
      weight: 1,
      arbitrary: fc.constantFrom(
        0,
        -0,
        0.5,
        -0.5,
        1,
        -1,
        Math.PI,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ),
    },
    { weight: 1, arbitrary: fc.double({ noNaN: false }) },
  );

/** Random expressions over `slots` slots using every register instruction. */
export const expressionOf = (slots: number): fc.Arbitrary<Expression> =>
  fc.letrec<{ expression: Expression }>((tie) => ({
    expression: fc.oneof(
      { depthSize: 'small', withCrossShrink: true },
      fc.integer({ min: 0, max: slots - 1 }).map((index): Expression => ({ kind: 'slot', index })),
      interestingDouble().map(
        (value): Expression => ({
          kind: 'constant',
          value,
        }),
      ),
      fc.constantFrom(...registerOps).chain((op) =>
        fc
          .array(tie('expression'), {
            minLength: scalarOpArity[op],
            maxLength: scalarOpArity[op],
          })
          .map((operands): Expression => ({ kind: 'op', op, operands })),
      ),
    ),
  })).expression;

/** Direct JavaScript arithmetic, the oracle. */
export const evaluateDirectly = (expression: Expression, slots: readonly number[]): number => {
  switch (expression.kind) {
    case 'slot': {
      return slots[expression.index]!;
    }
    case 'constant': {
      return expression.value;
    }
    default: {
      return direct(
        expression.op,
        expression.operands.map((operand) => evaluateDirectly(operand, slots)),
      );
    }
  }
};

/** The JavaScript operator or Math function each instruction names, written out. */
export const direct = (op: ScalarRegisterOp, values: readonly number[]): number => {
  const [a = Number.NaN, b = Number.NaN, c = Number.NaN] = values;
  const table: Record<ScalarRegisterOp, () => number> = {
    add: () => a + b,
    sub: () => a - b,
    mul: () => a * b,
    div: () => a / b,
    neg: () => -a,
    sqrt: () => Math.sqrt(a),
    sin: () => Math.sin(a),
    cos: () => Math.cos(a),
    abs: () => Math.abs(a),
    atan2: () => Math.atan2(a, b),
    min: () => Math.min(a, b),
    max: () => Math.max(a, b),
    sel: () => (a > 0 ? b : c),
    floor: () => Math.floor(a),
    pow: () => a ** b,
    tan: () => Math.tan(a),
    asin: () => Math.asin(a),
    acos: () => Math.acos(a),
    atan: () => Math.atan(a),
    mod: () => a % b,
    exp: () => Math.exp(a),
    log: () => Math.log(a),
  };
  return table[op]();
};

/** Build an expression into a program; returns its register. */
export const buildExpression = (builder: ScalarProgramBuilder, expression: Expression): number => {
  switch (expression.kind) {
    case 'slot': {
      return builder.slot(expression.index);
    }
    case 'constant': {
      return builder.constant(expression.value);
    }
    default: {
      return builder.emit(
        expression.op,
        expression.operands.map((operand) => buildExpression(builder, operand)),
      );
    }
  }
};
