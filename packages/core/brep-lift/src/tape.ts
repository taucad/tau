/**
 * Numbers that build the word program as they are computed. A `Term` holds its 64-bit value and the register of the
 * program builder that computes it, so a rule run once at the base gives both the base values (for matching) and the
 * static single assignment program (for every other point). Constants fold in the builder, so `live` tells a number
 * that depends on a slot from one that does not.
 */
import { applyScalarOp, createScalarProgramBuilder } from '@taucad/scalar-core';
import type { ScalarProgramBuilder, ScalarRegisterOp } from '@taucad/scalar-core';

/**
 * A number and the register that computes it. `h` holds the registers of live operands that a folded `0 * x` dropped
 * from this number's computation: the program does not compute them, so their finiteness is guarded instead (I10).
 */
export type Term = Readonly<{ v: number; r: number; h?: ReadonlySet<number> }>;

/**
 * The union of the hidden operands of some terms.
 * @param terms - The terms.
 * @returns The registers, or `undefined` when there are none.
 */
export function hiddenOf(...terms: readonly Term[]): ReadonlySet<number> | undefined {
  let out: Set<number> | undefined;
  let only: ReadonlySet<number> | undefined;
  for (const item of terms) {
    if (!item.h || item.h.size === 0 || item.h === only) {
      continue;
    }
    if (!only && !out) {
      only = item.h;
      continue;
    }
    out ??= new Set(only);
    for (const register of item.h) {
      out.add(register);
    }
  }
  return out ?? only;
}

const withHidden = (value: Term, hidden: ReadonlySet<number> | undefined): Term =>
  hidden === undefined || hidden === value.h ? value : { v: value.v, r: value.r, h: hidden };

/** A 3-vector of numbers. */
export type Vec = readonly [Term, Term, Term];

/** A 3-vector of plain numbers. */
export type Vec3 = readonly [number, number, number];

/** The program under construction and its arithmetic. */
export type Tape = Readonly<{
  builder: ScalarProgramBuilder;
  k(value: number): Term;
  slot(index: number, value: number): Term;
  op(op: ScalarRegisterOp, ...operands: Term[]): Term;
  /** Whether a number depends on a slot. */
  live(value: Term): boolean;
}>;

/**
 * A new tape over an empty program builder.
 * @returns The tape.
 */
export function createTape(): Tape {
  const builder = createScalarProgramBuilder();
  return {
    builder,
    k: (value) => ({ v: value, r: builder.constant(value) }),
    slot: (index, value) => ({ v: value, r: builder.slot(index) }),
    op: (op, ...operands) =>
      withHidden(
        {
          v: applyScalarOp(
            op,
            operands.map((operand) => operand.v),
          ),
          r: builder.emit(
            op,
            operands.map((operand) => operand.r),
          ),
        },
        hiddenOf(...operands),
      ),
    live: (value) => builder.constantOf(value.r) === undefined,
  };
}

/** Arithmetic helpers bound to one tape. */
export type Arithmetic = ReturnType<typeof arithmetic>;

/**
 * Scalar and vector arithmetic over a tape.
 * @param tape - The tape.
 * @returns The helpers.
 */
// oxlint-disable-next-line max-lines-per-function, typescript/explicit-module-boundary-types -- one closure over the tape for every helper; an internal bag whose type is inferred.
export function arithmetic(tape: Tape) {
  const term = (value: Term | number): Term => (typeof value === 'number' ? tape.k(value) : value);
  const constant = (a: Term): number | undefined => (tape.live(a) ? undefined : a.v);
  // Folds the builder leaves to the program (it keeps only identities exact for every double): `0 + x`, `x + 0`,
  // `1 * x` and `0 * x`. The first three differ from IEEE only in the sign of a zero. `0 * x` is NaN when `x` is not
  // finite, so a live `x` it drops is kept in the result's hidden operands, and the lift guards their finiteness:
  // the fold never hides a degenerate solve from the non-finite fallback (I10).
  const add = (a: Term | number, b: Term | number): Term => {
    const left = term(a);
    const right = term(b);
    if (constant(left) === 0) {
      return withHidden(right, hiddenOf(left, right));
    }
    return constant(right) === 0 ? withHidden(left, hiddenOf(left, right)) : tape.op('add', left, right);
  };
  const sub = (a: Term | number, b: Term | number): Term => tape.op('sub', term(a), term(b));
  const mul = (a: Term | number, b: Term | number): Term => {
    const left = term(a);
    const right = term(b);
    if (constant(left) === 0 || constant(right) === 0) {
      const dropped = constant(left) === 0 ? right : left;
      const hidden = hiddenOf(left, right);
      if (!tape.live(dropped)) {
        return withHidden(tape.k(0), hidden);
      }
      const out = new Set(hidden);
      out.add(dropped.r);
      return { ...tape.k(0), h: out };
    }
    if (constant(left) === 1) {
      return withHidden(right, hiddenOf(left, right));
    }
    return constant(right) === 1 ? withHidden(left, hiddenOf(left, right)) : tape.op('mul', left, right);
  };
  const div = (a: Term | number, b: Term | number): Term => tape.op('div', term(a), term(b));
  const neg = (a: Term): Term => tape.op('neg', a);
  const sqrt = (a: Term): Term => tape.op('sqrt', a);
  const abs = (a: Term): Term => tape.op('abs', a);
  const sin = (a: Term): Term => tape.op('sin', a);
  const cos = (a: Term): Term => tape.op('cos', a);
  const tan = (a: Term): Term => tape.op('tan', a);
  const atan = (a: Term): Term => tape.op('atan', a);
  const atan2 = (y: Term, x: Term | number): Term => tape.op('atan2', y, term(x));
  const min = (a: Term, b: Term): Term => tape.op('min', a, b);
  const max = (a: Term, b: Term): Term => tape.op('max', a, b);
  const floor = (a: Term): Term => tape.op('floor', a);
  const hypot = (a: Term, b: Term): Term => sqrt(add(mul(a, a), mul(b, b)));
  const vec = (x: Term | number, y: Term | number, z: Term | number): Vec => [term(x), term(y), term(z)];
  const kv = (a: Vec3): Vec => [tape.k(a[0]), tape.k(a[1]), tape.k(a[2])];
  const vadd = (a: Vec, b: Vec): Vec => [add(a[0], b[0]), add(a[1], b[1]), add(a[2], b[2])];
  const vsub = (a: Vec, b: Vec): Vec => [sub(a[0], b[0]), sub(a[1], b[1]), sub(a[2], b[2])];
  const vmul = (a: Vec, s: Term | number): Vec => [mul(a[0], s), mul(a[1], s), mul(a[2], s)];
  const vdot = (a: Vec, b: Vec): Term => add(add(mul(a[0], b[0]), mul(a[1], b[1])), mul(a[2], b[2]));
  const vcross = (a: Vec, b: Vec): Vec => [
    sub(mul(a[1], b[2]), mul(a[2], b[1])),
    sub(mul(a[2], b[0]), mul(a[0], b[2])),
    sub(mul(a[0], b[1]), mul(a[1], b[0])),
  ];
  const vlen = (a: Vec): Term => sqrt(vdot(a, a));
  const vunit = (a: Vec): Vec => vmul(a, div(1, vlen(a)));
  return {
    tape,
    term,
    add,
    sub,
    mul,
    div,
    neg,
    sqrt,
    abs,
    sin,
    cos,
    tan,
    atan,
    atan2,
    min,
    max,
    floor,
    hypot,
    vec,
    kv,
    vadd,
    vsub,
    vmul,
    vdot,
    vcross,
    vlen,
    vunit,
  };
}

/**
 * The plain values of a vector.
 * @param a - The vector.
 * @returns Its values.
 */
export function valuesOf(a: Vec): Vec3 {
  return [a[0].v, a[1].v, a[2].v];
}

export const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const length3 = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const unit3 = (a: Vec3): Vec3 => scale3(a, 1 / (length3(a) || 1));
export const distance3 = (a: Vec3, b: Vec3): number => length3(sub3(a, b));
