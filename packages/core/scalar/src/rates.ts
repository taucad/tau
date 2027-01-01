import type { ScalarGuard } from '#contract.js';
import type { ScalarEvaluator } from '#evaluate.js';
import { failedScalarGuards } from '#guard.js';
import { arityByCode, scalarOpCode as code } from '#instruction.js';
import { argumentOffsets } from '#program.js';
import type { ScalarProgram } from '#program.js';

/**
 * Rates of change of a word program. `NaN` says "no rate here" and spreads to everything computed from it, so a missing
 * rate never reads as zero. The rules of arithmetic and of every corner, the two sweeps being one linear map, and the
 * search for the reach are proved in `specs/lean/Rates.lean`. The slopes of `sqrt`, `pow`, `exp`, `log` and the
 * trigonometric functions are not; `rates.differential.test.ts` holds them against differences.
 */

/**
 * How near two operands count as equal, relative to their size and never below this in absolute terms. A model that
 * stands on a corner misses it by rounding, and would else be given the rate of one side for both.
 */
const tieTolerance = 1e-12;
const isTie = (a: number, b: number): boolean =>
  Math.abs(a - b) <= tieTolerance * Math.max(1, Math.abs(a), Math.abs(b));

type Triple = readonly [number, number, number];

/** An instruction's partial derivatives, or undefined at a corner, a jump or the edge of its domain. */
// oxlint-disable-next-line complexity -- one case per instruction, over its operands.
function partials(op: number, a: number, b: number): Triple | undefined {
  switch (op) {
    case code.add: {
      return [1, 1, 0];
    }
    case code.sub: {
      return [1, -1, 0];
    }
    case code.mul: {
      return [b, a, 0];
    }
    case code.div: {
      return [1 / b, -a / b / b, 0];
    }
    case code.neg: {
      return [-1, 0, 0];
    }
    case code.sqrt: {
      return a > 0 ? [0.5 / Math.sqrt(a), 0, 0] : undefined;
    }
    case code.sin: {
      return [Math.cos(a), 0, 0];
    }
    case code.cos: {
      return [-Math.sin(a), 0, 0];
    }
    case code.abs: {
      return isTie(a, 0) ? undefined : [Math.sign(a), 0, 0];
    }
    case code.atan2: {
      const square = a * a + b * b;
      // The angle jumps by a turn across the negative `b` axis.
      return square === 0 || (b < 0 && isTie(a, 0)) ? undefined : [b / square, -a / square, 0];
    }
    case code.min: {
      return isTie(a, b) ? undefined : a < b ? [1, 0, 0] : [0, 1, 0];
    }
    case code.max: {
      return isTie(a, b) ? undefined : a > b ? [1, 0, 0] : [0, 1, 0];
    }
    case code.sel: {
      return isTie(a, 0) ? undefined : a > 0 ? [0, 1, 0] : [0, 0, 1];
    }
    case code.floor: {
      return isTie(a, Math.round(a)) ? undefined : [0, 0, 0];
    }
    case code.pow: {
      return a > 0 ? [b * a ** (b - 1), a ** b * Math.log(a), 0] : undefined;
    }
    case code.tan: {
      return [1 + Math.tan(a) ** 2, 0, 0];
    }
    case code.asin:
    case code.acos: {
      const slope = 1 / Math.sqrt(1 - a * a);
      return Math.abs(a) < 1 ? [op === code.asin ? slope : -slope, 0, 0] : undefined;
    }
    case code.atan: {
      return [1 / (1 + a * a), 0, 0];
    }
    case code.mod: {
      const turns = a / b;
      return isTie(turns, Math.round(turns)) && Math.round(turns) !== 0 ? undefined : [1, -Math.trunc(turns), 0];
    }
    case code.exp: {
      return [Math.exp(a), 0, 0];
    }
    case code.log: {
      return a > 0 ? [1 / a, 0, 0] : undefined;
    }
    default: {
      throw new RangeError(`Opcode ${String(op)} reads no registers or is not in instruction set version 0.`);
    }
  }
}

/** One operand on one side of the point: its value, its rate on that side, and whether the parameter moves it at all. */
type Operand = Readonly<{ value: number; rate: number; moves: boolean }>;

/**
 * The rate on one side of a corner, where `partials` has none: `NaN` where the value jumps on that side, or where the
 * rates given do not decide it. `specs/lean/Rates.lean` has the same rules, with their proofs.
 * @param op - The opcode.
 * @param operands - The operands, moving to the side asked about.
 * @returns The rate.
 */
// oxlint-disable-next-line complexity -- one case per instruction with a corner.
function cornerRate(op: number, [a, b, c]: readonly [Operand, Operand, Operand]): number {
  if (Number.isNaN(a.rate)) {
    return Number.NaN;
  }
  switch (op) {
    case code.abs: {
      return Math.abs(a.rate);
    }
    case code.min: {
      return Math.min(a.rate, b.rate);
    }
    case code.max: {
      return Math.max(a.rate, b.rate);
    }
    case code.sel: {
      if (!a.moves) {
        return a.value > 0 ? b.rate : c.rate;
      }
      const isJoined = isTie(b.value, c.value);
      if (a.rate === 0) {
        // Which way the condition goes is not known.
        return isJoined && b.rate === c.rate ? c.rate : Number.NaN;
      }
      const isFirst = a.rate > 0;
      return isJoined || isFirst === a.value > 0 ? (isFirst ? b.rate : c.rate) : Number.NaN;
    }
    case code.floor: {
      // From a whole number up it stays; down it drops by one at once.
      return a.rate > 0 === Math.floor(a.value) >= Math.round(a.value) && a.rate !== 0 ? 0 : Number.NaN;
    }
    case code.mod: {
      const turns = Math.round(a.value / b.value);
      const whole = Math.trunc(a.value / b.value);
      const past = a.rate - turns * b.rate;
      // Away from zero the remainder starts again at 0; towards zero it jumps to the whole divisor.
      const isAway = Math.sign(past) === Math.sign(a.value);
      return past !== 0 && isAway === (whole === turns) ? a.rate - whole * b.rate : Number.NaN;
    }
    case code.pow: {
      if (b.moves) {
        return Number.NaN;
      }
      const whole = Number.isInteger(b.value);
      if (b.value === 0) {
        return 0;
      }
      return whole || (a.value === 0 && a.rate > 0) ? b.value * a.value ** (b.value - 1) * a.rate : Number.NaN;
    }
    case code.atan2: {
      // Along the negative `b` axis the angle stays at half a turn.
      return a.moves || b.value === 0 ? Number.NaN : 0;
    }
    default: {
      return Number.NaN;
    }
  }
}

/** Whether an instruction does not look at an operand, so that it may have no rate: the branch `sel` does not take. */
const isUnread = (op: number, position: number, condition: number): boolean =>
  op === code.sel && position === (condition > 0 ? 2 : 1);

const none: Operand = { value: Number.NaN, rate: 0, moves: false };

/**
 * The rate of every register while one slot moves to one side: the derivative from the right for `up`, and minus the
 * derivative towards the left for `down`, so where the two agree the program is smooth. At a corner of `min`, `max`,
 * `abs` or `sel` they differ. `NaN` is "none": a jump, the edge of a domain, or rates that do not decide it.
 * @param program - The program.
 * @param registers - Its registers at the point.
 * @param slot - The slot that moves.
 * @param side - The side it moves to.
 * @returns One rate a register, for a slot moving up by one.
 * @public
 */
// oxlint-disable-next-line max-params -- a program at a point, and which slot moves where.
export function scalarRates(
  program: ScalarProgram,
  registers: Float64Array,
  slot: number,
  side: 'up' | 'down',
): Float64Array<ArrayBuffer> {
  const { ops, args } = program;
  const offsets = argumentOffsets(program);
  const way = side === 'up' ? 1 : -1;
  const rates = new Float64Array(ops.length);
  const moves = new Uint8Array(ops.length);
  const operand = (index: number, position: number): Operand => {
    if (position >= arityByCode[ops[index]!]!) {
      return none;
    }
    const register = args[offsets[index]! + position]!;
    return { value: registers[register]!, rate: rates[register]!, moves: moves[register] === 1 };
  };
  for (const [index, op] of ops.entries()) {
    if (op === code.const) {
      continue;
    }
    if (op === code.slot) {
      if (args[offsets[index]!] === slot) {
        rates[index] = way;
        moves[index] = 1;
      }
      continue;
    }
    const operands = [operand(index, 0), operand(index, 1), operand(index, 2)] as const;
    if (!operands.some((item, position) => item.moves && !isUnread(op, position, operands[0].value))) {
      continue;
    }
    moves[index] = 1;
    const [a, b] = operands;
    const slopes = partials(op, a.value, b.value);
    let rate = 0;
    if (slopes) {
      for (const [position, item] of operands.entries()) {
        // A slope of 0 passes on that an operand has no rate: it may jump, and `min` would then take the other one.
        rate += item.moves && !isUnread(op, position, a.value) ? slopes[position]! * item.rate : 0;
      }
    } else {
      rate = cornerRate(op, operands);
    }
    // A value that is not a number has no rate, whatever its slopes say: `5 % 0` moves with its 5.
    rates[index] = Number.isFinite(rate) && Number.isFinite(registers[index]) ? rate : Number.NaN;
  }
  return side === 'up' ? rates : rates.map((rate) => -rate);
}

/**
 * The rate of one weighted sum of registers by every slot, in one sweep backwards: what a result with many parameters
 * asks for. `NaN` for a slot that reaches the sum through a corner or the edge of a domain; `scalarRates` then gives
 * each side.
 * @param program - The program.
 * @param registers - Its registers at the point.
 * @param weights - The sum's weight of each register. Overwritten: the sweep uses it as its working memory.
 * @param slots - How many slots there are.
 * @returns One rate a slot.
 * @public
 */
// oxlint-disable-next-line max-params -- a program at a point, the sum and the number of slots.
export function pullScalarRates(
  program: ScalarProgram,
  registers: Float64Array,
  weights: Float64Array,
  slots: number,
): Float64Array<ArrayBuffer> {
  const { ops, args } = program;
  const offsets = argumentOffsets(program);
  const out = new Float64Array(slots);
  // What the sum reads, also with weight 0: a jump under a slope of 0 still leaves it without a rate.
  const reached = Uint8Array.from(weights, (weight) => (weight === 0 ? 0 : 1));
  for (let index = ops.length - 1; index >= 0; index -= 1) {
    const weight = weights[index]!;
    const op = ops[index]!;
    if (reached[index] === 0 || op === code.const) {
      continue;
    }
    const offset = offsets[index]!;
    if (op === code.slot) {
      out[args[offset]!]! += weight;
      continue;
    }
    const arity = arityByCode[op]!;
    const value = (position: number): number => (position < arity ? registers[args[offset + position]!]! : Number.NaN);
    const slopes = Number.isFinite(registers[index]) ? partials(op, value(0), value(1)) : undefined;
    for (let position = 0; position < arity; position += 1) {
      if (slopes && isUnread(op, position, value(0))) {
        continue;
      }
      const register = args[offset + position]!;
      reached[register] = 1;
      weights[register]! += slopes ? weight * slopes[position]! : Number.NaN;
    }
  }
  return out;
}

/**
 * How far one slot can go alone. `stop` is the index of the guard that fails just past `to`, or -1 when a register the
 * host reads stops being finite; undefined when nothing stopped it before the limit.
 * @public
 */
export type ScalarReach = Readonly<{ to: number; stop?: number }>;

/** Positions tried before a stop is searched for between two of them. */
const reachSteps = 32;
/** Halvings of the gap a stop lies in: past them the gap is a part in 10^12 of the way to the limit. */
const reachHalvings = 40;

/**
 * Find where a condition first fails on the way from 0 to 1, among 32 positions that lie closer together near 0, and
 * then to a part in 10^12. It holds at every position tried up to the answer; between them it was not tried.
 * @param holds - The condition. It holds at 0.
 * @returns The last share of the way where it holds, and the first past that where it was seen to fail.
 */
export function searchReach(holds: (share: number) => boolean): { held: number; failed?: number } {
  let held = 0;
  for (let step = 1; step <= reachSteps; step += 1) {
    const next = (step / reachSteps) ** 2;
    if (holds(next)) {
      held = next;
      continue;
    }
    let failed = next;
    for (let halving = 0; halving < reachHalvings; halving += 1) {
      const middle = (held + failed) / 2;
      if (holds(middle)) {
        held = middle;
      } else {
        failed = middle;
      }
    }
    return { held, failed };
  }
  return { held };
}

/**
 * How far one slot can move towards `limit` before a guard fails, the other slots staying where they are. The answer is
 * measured, not proved: the guards hold at every position tried up to it.
 * @param evaluator - The program, bound and at the point to start from; it is back there when this returns.
 * @param guards - The guards that say where the program holds.
 * @param move - The slot, where to stop looking, and the registers that must stay finite.
 * @returns The last value that holds, and what stops it.
 * @public
 */
export function scalarReach(
  evaluator: ScalarEvaluator,
  guards: readonly ScalarGuard[],
  { slot, limit, outputs = [] }: Readonly<{ slot: number; limit: number; outputs?: readonly number[] }>,
): ScalarReach {
  const start = Float64Array.from(evaluator.slots);
  const from = start[slot]!;
  const position = (share: number): number => (share === 1 ? limit : from + (limit - from) * share);
  const own = guards.flatMap((guard, index) => (guard.slots.includes(slot) ? [{ guard, index }] : []));
  const watched = own.map(({ guard }) => guard);
  const read = outputs.filter((register) => evaluator.dependsOn(register, slot));
  const stopAt = (share: number): number | undefined => {
    const slots = Float64Array.from(start);
    slots[slot] = position(share);
    evaluator.evaluate(slots);
    const [failed] = failedScalarGuards(watched, evaluator.registers);
    if (failed !== undefined) {
      return own[failed]!.index;
    }
    return read.every((register) => Number.isFinite(evaluator.registers[register])) ? undefined : -1;
  };
  try {
    const { held, failed } = searchReach((share) => stopAt(share) === undefined);
    const to = position(held);
    return failed === undefined ? { to } : { to, stop: stopAt(failed)! };
  } finally {
    evaluator.evaluate(start);
  }
}
