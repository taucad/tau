/**
 * The word program's instruction set, version 0, frozen at gate G2 (parametric § 4). The opcode of an instruction is
 * its position in `scalarOps`, and the list is append-only: X4's sixteen first, then the eight the charter adds for
 * X1's operator mix.
 *
 * Reproducibility: `add`, `sub`, `mul`, `div`, `neg`, `sqrt`, `abs`, `min`, `max`, `floor`, `sel` and `mod` are fixed
 * by IEEE 754 and give the same bits on every engine. `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `pow`,
 * `exp` and `log` follow the host's `Math` functions and are not bit-reproducible across engines; no reader may depend
 * on bit equality across engines, and comparisons with kernel words use a tolerance.
 * @public
 */
export const scalarOps = [
  'const',
  'slot',
  'add',
  'sub',
  'mul',
  'div',
  'neg',
  'sqrt',
  'sin',
  'cos',
  'abs',
  'atan2',
  'min',
  'max',
  'sel',
  'floor',
  'pow',
  'tan',
  'asin',
  'acos',
  'atan',
  'mod',
  'exp',
  'log',
] as const;

/**
 * One instruction name. `const` reads the constant pool and `slot` the slot values, each by the index in its one
 * argument; every other instruction reads registers. `sel` is `a > 0 ? b : c`, so a `NaN` condition selects `c`.
 * `mod` is JavaScript's `%` (the sign of the dividend) and `pow` is `**`.
 * @public
 */
export type ScalarOp = (typeof scalarOps)[number];

/** The register operations: every instruction except `const` and `slot`. @public */
export type ScalarRegisterOp = Exclude<ScalarOp, 'const' | 'slot'>;

/** Opcode of each instruction name. @public */
export const scalarOpCode: Readonly<Record<ScalarOp, number>> = Object.fromEntries(
  scalarOps.map((op, code) => [op, code]),
) as Record<ScalarOp, number>;

/** How many arguments each instruction reads. @public */
export const scalarOpArity: Readonly<Record<ScalarOp, 1 | 2 | 3>> = {
  const: 1,
  slot: 1,
  add: 2,
  sub: 2,
  mul: 2,
  div: 2,
  neg: 1,
  sqrt: 1,
  sin: 1,
  cos: 1,
  abs: 1,
  atan2: 2,
  min: 2,
  max: 2,
  sel: 3,
  floor: 1,
  pow: 2,
  tan: 1,
  asin: 1,
  acos: 1,
  atan: 1,
  mod: 2,
  exp: 1,
  log: 1,
};

/** Arity by opcode, for the evaluator's inner loop. */
export const arityByCode: Uint8Array<ArrayBuffer> = Uint8Array.from(scalarOps, (op) => scalarOpArity[op]);

/** Operations whose operands commute exactly in IEEE 754 doubles, so `a op b` and `b op a` share one register. */
export const commutativeCodes: ReadonlySet<number> = new Set(
  (['add', 'mul', 'min', 'max'] as const).map((op) => scalarOpCode[op]),
);

/**
 * Apply one register operation in 64-bit floats, exactly as the JavaScript operator or `Math` function it names.
 * `b` and `c` are ignored by operations that do not read them.
 * @param op - The operation.
 * @param operands - Its operands, in order.
 * @returns The result.
 * @public
 */
export function applyScalarOp(op: ScalarRegisterOp, operands: readonly number[]): number {
  return applyCode(scalarOpCode[op], operands[0] ?? Number.NaN, operands[1] ?? Number.NaN, operands[2] ?? Number.NaN);
}

/** The arithmetic of one opcode. The evaluator inlines the same switch; tests hold the two equal. */
// oxlint-disable-next-line max-params -- three operands of one instruction, not same-concern options.
export function applyCode(code: number, a: number, b: number, c: number): number {
  switch (code) {
    case 2: {
      return a + b;
    }
    case 3: {
      return a - b;
    }
    case 4: {
      return a * b;
    }
    case 5: {
      return a / b;
    }
    case 6: {
      return -a;
    }
    case 7: {
      return Math.sqrt(a);
    }
    case 8: {
      return Math.sin(a);
    }
    case 9: {
      return Math.cos(a);
    }
    case 10: {
      return Math.abs(a);
    }
    case 11: {
      return Math.atan2(a, b);
    }
    case 12: {
      return Math.min(a, b);
    }
    case 13: {
      return Math.max(a, b);
    }
    case 14: {
      return a > 0 ? b : c;
    }
    case 15: {
      return Math.floor(a);
    }
    case 16: {
      return a ** b;
    }
    case 17: {
      return Math.tan(a);
    }
    case 18: {
      return Math.asin(a);
    }
    case 19: {
      return Math.acos(a);
    }
    case 20: {
      return Math.atan(a);
    }
    case 21: {
      return a % b;
    }
    case 22: {
      return Math.exp(a);
    }
    case 23: {
      return Math.log(a);
    }
    default: {
      throw new RangeError(`Opcode ${String(code)} reads no registers or is not in instruction set version 0.`);
    }
  }
}
