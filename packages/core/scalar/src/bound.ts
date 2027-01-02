import type { ScalarIssue, ScalarName } from '#contract.js';
import { compile } from '#evaluate.js';
import type { Compiled } from '#evaluate.js';
import type { ScalarProgram } from '#program.js';

/**
 * How far the numbers of a word program may be off by rounding. Beside each register stands a bound of |computed - exact|,
 * worked out with it, one rule an instruction, so no list says where a program may lose digits. "Exact" starts from the
 * numbers the script hands to the kernel. An infinite bound says that nothing is known.
 *
 * `specs/lean/Bound.lean` has the same rules, with the proof that every register of every program is within its bound, and
 * the three names, each with its guard as the premise. It assumes the rounding of one operation, and the error and the
 * slopes of the library's functions, which `bound.test.ts` holds against higher precision.
 */

/** Twice the rounding of one operation, `2^-53`: the second half pays for the rounding of the bound itself. */
const unit = 2 ** -52;
/** The same for a function of the library, which may be off by a whole last digit. */
const libraryUnit = 2 ** -51;
/** More than the operations of one rule round off the bound, where its value is too small to pay for it. */
const grown = 1 + 2 ** -48;
/** Over `π / 2`: the most an angle is, for each unit of its sine. */
const quarterTurn = 1.5708;
/** Over a whole turn. */
const wholeTurn = 6.2832;
/** Past this an angle brought to its branch may be another one: a tenth of half a turn, which its guard leaves. */
const branchRoom = 0.3;

/**
 * How far the angle of `(y, x)` turns where they move by `ey` and `ex`, without the jump at the cut. Nothing is known where
 * they may come to the origin; of the origin itself the angle is zero, but for one of a negative zero.
 */
// oxlint-disable-next-line max-params -- two numbers and their bounds.
const turnBound = (y: number, x: number, ey: number, ex: number): number => {
  const reach = Math.max(Math.abs(y), Math.abs(x));
  const moved = ey + ex;
  // The sine of the turn is the cross product of the two over their lengths.
  return 2 * moved < reach
    ? ((Math.abs(x) * ey + Math.abs(y) * ex) / reach / (reach - moved)) * quarterTurn
    : moved === 0 && Object.is(x, 0)
      ? 0
      : Number.POSITIVE_INFINITY;
};

/** How far a power is off: `|y ln x|` by `off`, and `e^t - 1` is at most `2 t` up to 1. */
const grownBy = (value: number, off: number): number =>
  off < 1 ? 2 * off * Math.abs(value) : Number.POSITIVE_INFINITY;

// oxlint-disable-next-line max-params -- a power, its operands and their bounds.
const powerBound = (value: number, x: number, y: number, ex: number, ey: number): number => {
  const size = Math.abs(x);
  const isWhole = ey === 0 && Number.isInteger(y);
  if (ex === 0 && ey === 0) {
    return 0;
  }
  if (size > ex && (x > 0 || isWhole)) {
    const slope = ex / (size - ex);
    return grownBy(value, Math.abs(y) * slope + (Math.abs(Math.log(size)) + slope) * ey);
  }
  return isWhole && y >= 1 ? y * (size + ex) ** (y - 1) * ex : Number.POSITIVE_INFINITY;
};

// oxlint-disable-next-line max-params -- two operands and what each may be off.
const remainderBound = (x: number, y: number, ex: number, ey: number): number => {
  if (ex === 0 && ey === 0) {
    return 0;
  }
  const turns = x / y;
  const room = Math.abs(y) - ey;
  if (!(room > 0)) {
    return Number.POSITIVE_INFINITY;
  }
  const off = (ex + Math.abs(turns) * ey) / room + 4 * unit * Math.abs(turns);
  return Math.trunc(turns - off) === Math.trunc(turns + off)
    ? ex + Math.abs(Math.trunc(turns)) * ey
    : 2 * Math.abs(y) + ey;
};

/**
 * The problems of a list of names, empty when it is well formed: every register is one of the program's and has one name at
 * most, and what a name reads of is where its rule looks for it.
 * @param names - The names.
 * @param registers - How many registers the program writes.
 * @returns One issue for each problem, at most 20.
 * @public
 */
export function validateScalarNames(names: readonly ScalarName[], registers: number): ScalarIssue[] {
  const problems: ScalarIssue[] = [];
  const taken = new Set<number>();
  for (const [index, name] of names.entries()) {
    const isSolved = name.name === 'solved';
    const own = isSolved ? [...new Set(name.point)] : [name.reg];
    const read = isSolved
      ? [name.limit, name.residual, name.isolation]
      : name.name === 'turn'
        ? [name.angle, name.branch]
        : [];
    const last = Math.max(...own);
    const isInOrder = isSolved
      ? Math.min(name.residual, name.isolation) > last && Number.isInteger(name.equations) && name.equations > 0
      : name.name === 'given' || name.angle < name.reg;
    const isWhole = [...own, ...read].every((register) => Number.isInteger(register) && register >= 0);
    if (
      !isWhole ||
      Math.max(...own, ...read) >= registers ||
      !isInOrder ||
      own.some((register) => taken.has(register))
    ) {
      problems.push({
        code: 'PROGRAM_INVALID',
        message: `Name ${String(index)} (${name.name}) is not of registers it can name.`,
      });
    }
    for (const register of own) {
      taken.add(register);
    }
  }
  return problems.slice(0, 20);
}

/**
 * The names of a program that was pruned or joined to another, by the registers it has now. A name whose registers are gone
 * goes with them; of a point, as long as one of its numbers is left, for the bound is the point's and so is each of theirs.
 * @param names - The names.
 * @param registers - The register that each has now, and -1 for one that is gone.
 * @returns The names that are left.
 * @public
 */
export function remapScalarNames(names: readonly ScalarName[], registers: ArrayLike<number>): ScalarName[] {
  const now = (register: number): number => registers[register] ?? -1;
  return names.flatMap((name): ScalarName[] => {
    if (name.name !== 'solved') {
      const moved =
        name.name === 'given'
          ? { ...name, reg: now(name.reg) }
          : { ...name, reg: now(name.reg), angle: now(name.angle), branch: now(name.branch) };
      return Object.values(moved).includes(-1) ? [] : [moved];
    }
    const left = name.point.map((register) => now(register)).filter((register) => register >= 0);
    const [limit, residual, isolation] = [now(name.limit), now(name.residual), now(name.isolation)];
    return left.length === 0 || Math.min(limit, residual, isolation) < 0
      ? []
      : [{ ...name, point: [left[0]!, left[1] ?? left[0]!, left[2] ?? left[0]!], limit, residual, isolation }];
  });
}

/** The bounds of a program's registers. */
export type ScalarBounds = Readonly<{
  /** One bound a register, for the registers last given to `follow`. Read, do not write. */
  bounds: Float64Array;
  /** Work the bounds out for registers as the evaluator leaves them. */
  follow(registers: Float64Array): void;
}>;

/**
 * The bounds of a program.
 * @param program - The program.
 * @param names - What the producer says of single registers. One without a name has the rule of its instruction, so a name
 * that is missing can only make a bound larger.
 * @returns The bounds, infinite until they follow some registers.
 */
export function createScalarBounds(program: ScalarProgram, names: readonly ScalarName[]): ScalarBounds {
  const compiled = compile(program);
  const bounds = new Float64Array(compiled.count).fill(Number.POSITIVE_INFINITY);
  /** The name of each register that has one: of a solved point, at the last of its registers. */
  const named = new Map<number, ScalarName>();
  const marked = new Uint8Array(compiled.count);
  for (const name of names) {
    const at = name.name === 'solved' ? Math.max(...name.point) : name.reg;
    named.set(at, name);
    marked[at] = 1;
  }
  let registers: Float64Array = bounds;

  /** Of an angle of two numbers, or of the sum of two such, its bound modulo a turn. */
  const ofTurn = (register: number, isSum: boolean): number => {
    const code = compiled.codes[register]!;
    const a = compiled.first[register]!;
    const b = compiled.second[register]!;
    const size = Math.abs(registers[register]!);
    if (code === 11) {
      return turnBound(registers[a]!, registers[b]!, bounds[a]!, bounds[b]!) + libraryUnit * size;
    }
    return isSum && (code === 2 || code === 3) ? partOf(a) + partOf(b) + unit * size : bounds[register]!;
  };
  const partOf = (register: number): number => (marked[register] === 1 ? bounds[register]! : ofTurn(register, false));

  const nameBound = (name: ScalarName, plain: number): number => {
    switch (name.name) {
      case 'given': {
        return 0;
      }
      case 'turn': {
        const { reg, angle, branch } = name;
        const off = ofTurn(angle, true) + libraryUnit * (Math.abs(registers[angle]!) + Math.abs(registers[reg]!));
        return registers[branch]! > 0 && off < branchRoom ? Math.min(plain, off * grown) : plain;
      }
      case 'solved': {
        const { point, limit, residual, isolation, equations } = name;
        // What the numbers of the equations are off by, and their own rounding, at the point as it was found.
        for (const register of point) {
          bounds[register] = 0;
        }
        const end = Math.max(residual, isolation);
        for (let index = Math.max(...point) + 1; index <= end; index += 1) {
          bounds[index] = ruleBound(compiled, registers, bounds, index);
        }
        const apart = registers[isolation]! - bounds[isolation]!;
        const left = registers[limit]! + bounds[residual]!;
        const off = (left * Math.sqrt(equations) * grown) / apart;
        const own = registers[residual]! < registers[limit]! && apart > 0 && off >= 0 ? off : Number.POSITIVE_INFINITY;
        for (const register of point) {
          bounds[register] = own;
        }
        return own;
      }
    }
  };

  return {
    bounds,
    follow(values) {
      registers = values;
      for (let index = 0; index < compiled.count; index += 1) {
        const plain = ruleBound(compiled, values, bounds, index);
        bounds[index] = marked[index] === 1 ? nameBound(named.get(index)!, plain) : plain;
      }
    },
  };
}

/** The bound of one register by the rule of its instruction, from those of its operands. */
// oxlint-disable-next-line complexity, max-params -- one rule an instruction, in the evaluator's inner loop.
function ruleBound(compiled: Compiled, registers: Float64Array, bounds: Float64Array, index: number): number {
  const code = compiled.codes[index]!;
  if (code < 2) {
    return 0;
  }
  const value = registers[index]!;
  const first = compiled.first[index]!;
  const second = compiled.second[index]!;
  const x = registers[first]!;
  const y = registers[second]!;
  const ex = bounds[first]!;
  const ey = bounds[second]!;
  let off: number;
  switch (code) {
    case 2:
    case 3: {
      // A number and zero make that number.
      off = ex + ey + (x === 0 || y === 0 ? 0 : unit * Math.abs(value));
      break;
    }
    case 4: {
      off =
        (x === 0 && ex === 0) || (y === 0 && ey === 0)
          ? 0
          : Math.abs(x) * ey + Math.abs(y) * ex + ex * ey + unit * Math.abs(value);
      break;
    }
    case 5: {
      const room = Math.abs(y) - ey;
      off = room > 0 ? (ex + Math.abs(value) * ey) / room + unit * Math.abs(value) : Number.POSITIVE_INFINITY;
      break;
    }
    case 6:
    case 10: {
      return ex;
    }
    case 7: {
      // Past zero, where an exact root is taken for zero, the two are no farther apart than the root of their distance.
      off = (x > ex ? ex / value : Math.sqrt(ex)) + unit * value;
      break;
    }
    case 8:
    case 9: {
      off = Math.min(2, ex) + libraryUnit * Math.abs(value);
      break;
    }
    case 11: {
      // Across the negative axis the angle jumps by a turn. A zero of the other sign is on its other side.
      const isOnCut = y < 0 && Math.abs(x) <= ex && !(ex === 0 && Object.is(x, 0));
      off = (isOnCut ? wholeTurn : Math.min(wholeTurn, turnBound(x, y, ex, ey))) + libraryUnit * Math.abs(value);
      break;
    }
    case 12:
    case 13: {
      return Math.max(ex, ey);
    }
    case 14: {
      const third = compiled.third[index]!;
      const ez = bounds[third]!;
      if (ex === 0 || Math.abs(x) > ex) {
        return x > 0 ? ey : ez;
      }
      off = Number.isFinite(ex) ? Math.abs(y - registers[third]!) + Math.max(ey, ez) : ex;
      break;
    }
    case 15: {
      // The two ends are rounded too.
      const wide = ex + unit * Math.abs(x);
      off = ex === 0 || Math.floor(x - wide) === Math.floor(x + wide) ? 0 : 1 + ex;
      break;
    }
    case 16: {
      off = powerBound(value, x, y, ex, ey) + libraryUnit * Math.abs(value);
      break;
    }
    case 17: {
      const room = Math.abs(Math.cos(x)) - ex - unit;
      off = room > 0 ? ex / (room * room) + libraryUnit * Math.abs(value) : Number.POSITIVE_INFINITY;
      break;
    }
    case 18:
    case 19: {
      const room = 1 - Math.abs(x) - ex - unit;
      off =
        (ex === 0 ? 0 : Math.min(wholeTurn / 2, room > 0 ? ex / Math.sqrt(room) : wholeTurn)) +
        libraryUnit * Math.abs(value);
      break;
    }
    case 20: {
      const least = Math.max(0, Math.abs(x) - ex);
      off = ex / (1 + least * least) + libraryUnit * Math.abs(value);
      break;
    }
    case 21: {
      off = remainderBound(x, y, ex, ey);
      break;
    }
    case 22: {
      off = grownBy(value, ex) + libraryUnit * value;
      break;
    }
    case 23: {
      off = (ex === 0 ? 0 : x > ex ? ex / (x - ex) : Number.POSITIVE_INFINITY) + libraryUnit * Math.abs(value);
      break;
    }
    default: {
      throw new RangeError(`Opcode ${String(code)} is not in instruction set version 0.`);
    }
  }
  // A number that is none has no bound.
  return off <= Number.MAX_VALUE ? off * grown : Number.POSITIVE_INFINITY;
}
