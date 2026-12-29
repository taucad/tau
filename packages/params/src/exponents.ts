/**
 * How the unit of a parameter without one is found. Every number of a model is a product of powers of units, and what a
 * model does with its numbers gives linear equations over those powers: two things that are added have the same power,
 * and what goes into `extrude` has power 1 of a length. Fractions, so nothing is rounded. Proved in
 * `specs/lean/Exponents.lean`; `exponents.differential.test.ts` holds the two together.
 */

/** A fraction in lowest terms. @public */
export type Fraction = Readonly<{ top: bigint; bottom: bigint }>;

/** `Σ factor · unknown + constant`, in the order of the unknowns and without a factor of zero. @public */
export type Form = Readonly<{ parts: ReadonlyArray<readonly [unknown: number, factor: Fraction]>; constant: Fraction }>;

const divisorOf = (a: bigint, b: bigint): bigint => (b === 0n ? (a < 0n ? -a : a) : divisorOf(b, a % b));

/**
 * A fraction of two whole numbers.
 *
 * @param top - What is divided.
 * @param bottom - What it is divided by; not zero.
 * @returns The fraction in lowest terms.
 * @public
 */
export const fraction = (top: bigint | number, bottom: bigint | number = 1n): Fraction => {
  const [a, b] = [BigInt(top), BigInt(bottom)];
  const divisor = divisorOf(a, b) * (b < 0n ? -1n : 1n);
  return { top: a / divisor, bottom: b / divisor };
};

const zero = fraction(0n);
const one = fraction(1n);
const isZero = (a: Fraction): boolean => a.top === 0n;
const added = (a: Fraction, b: Fraction): Fraction =>
  fraction(a.top * b.bottom + b.top * a.bottom, a.bottom * b.bottom);
const multiplied = (a: Fraction, b: Fraction): Fraction => fraction(a.top * b.top, a.bottom * b.bottom);
const negated = (a: Fraction): Fraction => ({ top: -a.top, bottom: a.bottom });

/** A power that is known. @public */
export const settled = (power: Fraction | number): Form => ({
  parts: [],
  constant: typeof power === 'number' ? fraction(power) : power,
});

/** The power of one unknown, such as a parameter. @public */
export const powerOfUnknown = (unknown: number): Form => ({ parts: [[unknown, one]], constant: zero });

/**
 * `form + factor · other`.
 *
 * @param form - The first form.
 * @param factor - How often the other is added; negative to take it away.
 * @param other - The other form.
 * @returns The sum.
 * @public
 */
export const plus = (form: Form, factor: Fraction | number, other: Form): Form => {
  const times = typeof factor === 'number' ? fraction(factor) : factor;
  const parts: Array<readonly [number, Fraction]> = [];
  let [left, right] = [0, 0];
  while (left < form.parts.length || right < other.parts.length) {
    const [mine, theirs] = [form.parts[left], other.parts[right]];
    const unknown = Math.min(mine?.[0] ?? Infinity, theirs?.[0] ?? Infinity);
    const isMine = mine?.[0] === unknown;
    const isTheirs = theirs?.[0] === unknown;
    const sum = added(isMine ? mine[1] : zero, isTheirs ? multiplied(times, theirs[1]) : zero);
    if (!isZero(sum)) {
      parts.push([unknown, sum]);
    }
    left += isMine ? 1 : 0;
    right += isTheirs ? 1 : 0;
  }
  return { parts, constant: added(form.constant, multiplied(times, other.constant)) };
};

/** `form = 0`, solved for `pivot`, whose factor is 1. */
type Row = Readonly<{ pivot: number; form: Form }>;

const factorOf = (form: Form, unknown: number): Fraction =>
  form.parts.find(([candidate]) => candidate === unknown)?.[1] ?? zero;

const without = (form: Form, { pivot, form: row }: Row): Form => {
  const factor = factorOf(form, pivot);
  return isZero(factor) ? form : plus(form, negated(factor), row);
};

/** The equations of one model over the powers of one unit. @public */
export type Exponents = Readonly<{
  /**
   * Takes in `form = 0`.
   *
   * @returns False when no powers fit it beside the equations before it; it is then left out.
   */
  take: (form: Form) => boolean;
  /** The one power a form can have, or undefined while the equations leave it open. */
  powerOf: (form: Form) => Fraction | undefined;
}>;

/**
 * Starts a system of equations.
 *
 * @returns The system, with nothing known.
 * @public
 */
export const createExponents = (): Exponents => {
  let rows: readonly Row[] = [];
  const reduced = (form: Form): Form => {
    let rest = form;
    for (const row of rows) {
      rest = without(rest, row);
    }
    return rest;
  };
  return {
    take(form) {
      const rest = reduced(form);
      const [first] = rest.parts;
      if (!first) {
        return isZero(rest.constant);
      }
      const [pivot, factor] = first;
      const row: Row = { pivot, form: plus(settled(0), fraction(factor.bottom, factor.top), rest) };
      rows = [...rows.map((other) => ({ ...other, form: without(other.form, row) })), row];
      return true;
    },
    powerOf(form) {
      const rest = reduced(form);
      return rest.parts.length === 0 ? rest.constant : undefined;
    },
  };
};
