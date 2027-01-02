/**
 * Numbers that build the word program as they are computed. A `Term` holds its 64-bit value and the register of the
 * program builder that computes it, so a rule run once at the base gives both the base values (for matching) and the
 * static single assignment program (for every other point). Constants fold in the builder, so `live` tells a number
 * that depends on a slot from one that does not.
 */
import { applyScalarOp, createScalarProgramBuilder } from '@taucad/scalar-core';
import type { ScalarName, ScalarProgramBuilder, ScalarRegisterOp } from '@taucad/scalar-core';

/**
 * Registers dropped from a computation: one, or two sets together. Joining two costs one pair, however many they hold.
 */
type Hidden = number | readonly [Hidden, Hidden];

/**
 * A number and the register that computes it. `h` holds the registers of live operands that a folded `0 * x` dropped
 * from this number's computation: the program does not compute them, so their finiteness is guarded instead (I10).
 */
export type Term = Readonly<{ v: number; r: number; h?: Hidden }>;

const union = (a: Hidden | undefined, b: Hidden | undefined): Hidden | undefined =>
  a === undefined ? b : b === undefined || a === b ? a : [a, b];

/**
 * The union of the hidden operands of some terms.
 * @param terms - The terms.
 * @returns The registers.
 */
export function* hiddenOf(terms: readonly Term[]): Generator<undefined, Set<number>> {
  const registers = new Set<number>();
  const seen = new Set<Hidden>();
  const open = terms.map((item) => item.h);
  for (let next = open.pop(); open.length > 0 || next !== undefined; next = open.pop()) {
    if (typeof next === 'number') {
      registers.add(next);
    } else if (next && !seen.has(next)) {
      seen.add(next);
      open.push(...next);
      if (seen.size % 4096 === 0) {
        yield;
      }
    }
  }
  return registers;
}

const withHidden = (value: Term, hidden: Hidden | undefined): Term =>
  hidden === undefined || hidden === value.h ? value : { v: value.v, r: value.r, h: hidden };

/** A 2-vector of numbers. */
export type Vec2 = readonly [Term, Term];

/** A 3-vector of numbers. */
export type Vec = readonly [Term, Term, Term];

/** A 3-vector of plain numbers. */
export type Vec3 = readonly [number, number, number];

/** The program under construction and its arithmetic. */
export type Tape = Readonly<{
  builder: ScalarProgramBuilder;
  k(value: number): Term;
  slot(index: number, value: number): Term;
  op(op: ScalarRegisterOp, a: Term, b?: Term, c?: Term): Term;
  /** `op` as the script does it. What the rules compute themselves is no number of the script, though it may be equal. */
  scriptOp(op: ScalarRegisterOp, a: Term, b?: Term, c?: Term): Term;
  /** Whether a rule computed a number. */
  isOwn(value: Term): boolean;
  /** Say what a register is, so that its bound of rounding is not the one of its instruction. */
  name(name: ScalarName): void;
  /** The names so far, each of registers that no name before it has. */
  names(): ScalarName[];
  /** Whether a number depends on a slot. */
  live(value: Term): boolean;
  /** Whether a number was computed with a function of several pieces: what holds near the base may not hold far away. */
  pieced(value: Term): boolean;
}>;

/** Functions of more than one analytic piece. */
const piecedOps: ReadonlySet<ScalarRegisterOp> = new Set([
  'abs',
  'min',
  'max',
  'floor',
  'sqrt',
  'asin',
  'acos',
  'atan2',
  'pow',
  'mod',
  'sel',
]);

/**
 * A new tape over an empty program builder.
 * @returns The tape.
 */
export function createTape(): Tape {
  const builder = createScalarProgramBuilder();
  /** The number each register holds at the base. */
  const terms: Term[] = [];
  const pieced = new Set<number>();
  const names: ScalarName[] = [];
  /** What the rules computed: rounded here, and not in the kernel, whatever the script does elsewhere. */
  const own = new Set<number>();
  // oxlint-disable-next-line max-params -- an operation and its one to three operands.
  const scriptOp: Tape['op'] = (op, a, b, c) => {
    // Asking again gives the register the builder already has, and its number.
    const r = builder.emit(op, c ? [a.r, b!.r, c.r] : b ? [a.r, b.r] : [a.r]);
    let kept = terms[r];
    if (!kept) {
      kept = { v: applyScalarOp(op, c ? [a.v, b!.v, c.v] : b ? [a.v, b.v] : [a.v]), r };
      terms[r] = kept;
      if (piecedOps.has(op) || [a, b, c].some((item) => item && pieced.has(item.r))) {
        pieced.add(r);
      }
    }
    return withHidden(kept, union(union(a.h, b?.h), c?.h));
  };
  return {
    builder,
    k: (value) => ({ v: value, r: builder.constant(value) }),
    slot(index, value) {
      const r = builder.slot(index);
      terms[r] = { v: value, r };
      return terms[r];
    },
    // oxlint-disable-next-line max-params -- an operation and its one to three operands.
    op(op, a, b, c) {
      const out = scriptOp(op, a, b, c);
      if (out.r !== a.r && out.r !== b?.r && out.r !== c?.r) {
        own.add(out.r);
      }
      return out;
    },
    scriptOp,
    isOwn: (value) => own.has(value.r),
    name(name) {
      names.push(name);
    },
    names() {
      const taken = new Set<number>();
      return names.filter((name) => {
        const registers = name.name === 'solved' ? name.point : [name.reg];
        if (registers.some((r) => taken.has(r)) || (name.name === 'given' && own.has(name.reg))) {
          return false;
        }
        for (const r of registers) {
          taken.add(r);
        }
        return true;
      });
    },
    live: (value) => builder.constantOf(value.r) === undefined,
    pieced: (value) => pieced.has(value.r),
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
      return withHidden(right, union(left.h, right.h));
    }
    return constant(right) === 0 ? withHidden(left, union(left.h, right.h)) : tape.op('add', left, right);
  };
  const sub = (a: Term | number, b: Term | number): Term => tape.op('sub', term(a), term(b));
  const mul = (a: Term | number, b: Term | number): Term => {
    const left = term(a);
    const right = term(b);
    if (constant(left) === 0 || constant(right) === 0) {
      const dropped = constant(left) === 0 ? right : left;
      const hidden = union(left.h, right.h);
      if (!tape.live(dropped)) {
        return withHidden(tape.k(0), hidden);
      }
      return withHidden(tape.k(0), union(hidden, dropped.r));
    }
    if (constant(left) === 1) {
      return withHidden(right, union(left.h, right.h));
    }
    return constant(right) === 1 ? withHidden(left, union(left.h, right.h)) : tape.op('mul', left, right);
  };
  const div = (a: Term | number, b: Term | number): Term => tape.op('div', term(a), term(b));
  const unary =
    (op: ScalarRegisterOp) =>
    (a: Term): Term =>
      tape.op(op, a);
  const sqrt = unary('sqrt');
  const atan2 = (y: Term, x: Term | number): Term => tape.op('atan2', y, term(x));
  const min = (a: Term, b: Term): Term => tape.op('min', a, b);
  const max = (a: Term, b: Term): Term => tape.op('max', a, b);
  /** `b` where `a` is over zero, else `c`. */
  const sel = (a: Term, b: Term, c: Term): Term => tape.op('sel', a, b, c);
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
  const sub2 = (a: Vec2, b: Vec2): Vec2 => [sub(a[0], b[0]), sub(a[1], b[1])];
  const dot2 = (a: Vec2, b: Vec2): Term => add(mul(a[0], b[0]), mul(a[1], b[1]));
  const cross2 = (a: Vec2, b: Vec2): Term => sub(mul(a[0], b[1]), mul(a[1], b[0]));
  /** The point `t` times `d` from `p`. */
  const along2 = (p: Vec2, d: Vec2, t: Term): Vec2 => [add(p[0], mul(d[0], t)), add(p[1], mul(d[1], t))];
  /** A value with the sign it has at the base taken out: above zero while it keeps that sign. */
  const held = (value: Term): Term => mul(value, Math.sign(value.v) || 1);
  return {
    tape,
    held,
    sub2,
    dot2,
    cross2,
    along2,
    term,
    add,
    sub,
    mul,
    div,
    neg: unary('neg'),
    sqrt,
    abs: unary('abs'),
    sin: unary('sin'),
    cos: unary('cos'),
    tan: unary('tan'),
    atan: unary('atan'),
    atan2,
    min,
    max,
    sel,
    floor: unary('floor'),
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
/**
 * Whether two unit vectors run along one line, by the sine between them. One less the cosine is half the square of the
 * angle: under 1e-12 it takes a tilt of 1.4e-6 for none, which is 0.001 mm on 1,000.
 */
export const isAlong = (a: Vec3, b: Vec3): boolean => length3(cross3(a, b)) < 1e-9;
export const unit3 = (a: Vec3): Vec3 => scale3(a, 1 / (length3(a) || 1));
export const distance3 = (a: Vec3, b: Vec3): number => length3(sub3(a, b));
/**
 * A number in the text of a refusal.
 * @param value - The number.
 * @returns It, to three digits.
 */
export const said = (value: number): string => String(Number(value.toPrecision(3)));
/** Whether two points are closer than a distance: one coordinate answers for most that are not. */
export const isNear = (a: Vec3, b: Vec3, within: number): boolean =>
  Math.abs(a[0] - b[0]) < within && distance3(a, b) < within;
