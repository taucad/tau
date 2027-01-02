// @vitest-environment node
/* oxlint-disable no-bitwise -- Numbers of 2^-320 are shifted `bigint`s. */
import { describe, expect, it } from 'vitest';
import { createScalarBounds, validateScalarNames } from '#bound.js';
import type { ScalarName } from '#contract.js';
import { evaluateScalarProgram } from '#evaluate.js';
import { scalarOpArity } from '#instruction.js';
import type { ScalarRegisterOp } from '#instruction.js';
import { createScalarProgramBuilder } from '#program.js';

/**
 * The library's functions to some 90 digits, in numbers of `2^-320`. They are what `Bound.lean` assumes of the functions:
 * the error of the engine's, and the slopes of the exact ones.
 */
const places = 320n;
const one = 1n << places;
const times = (a: bigint, b: bigint): bigint => (a * b) >> places;
const over = (a: bigint, b: bigint): bigint => (a << places) / b;
const size = (a: bigint): bigint => (a < 0n ? -a : a);
const wide = (value: number): bigint => {
  let scaled = value;
  let left = places;
  while (!Number.isInteger(scaled)) {
    scaled *= 2;
    left -= 1n;
  }
  return left < 0n ? BigInt(scaled) >> -left : BigInt(scaled) << left;
};
/** `first * ratio^n / n` or `/ n!`, summed, by what each term is of the one before. */
const sum = (first: bigint, next: (term: bigint, index: bigint) => bigint): bigint => {
  let term = first;
  let total = 0n;
  for (let index = 1n; term !== 0n && term !== -1n; index += 1n) {
    total += term;
    term = next(term, index);
  }
  return total;
};
const root = (a: bigint): bigint => {
  if (a <= 0n) {
    return 0n;
  }
  let guess = 1n << BigInt(Math.ceil(((a << places).toString(2).length + 1) / 2));
  for (;;) {
    const better = (guess + (a << places) / guess) >> 1n;
    if (better >= guess) {
      return guess;
    }
    guess = better;
  }
};
const arc = (t: bigint): bigint => {
  const square = times(t, t);
  let power = t;
  return sum(t, (_term, index) => {
    power = -times(power, square);
    return power / (2n * index + 1n);
  });
};
const halfTurn = 16n * arc(one / 5n) - 4n * arc(one / 239n);
const atanOf = (t: bigint): bigint => {
  if (size(t) > one) {
    return (t > 0n ? halfTurn : -halfTurn) / 2n - atanOf(over(one, t));
  }
  const half = (a: bigint): bigint => over(a, one + root(one + times(a, a)));
  return 8n * arc(half(half(half(t))));
};
const atan2Of = (y: bigint, x: bigint): bigint =>
  x === 0n
    ? y === 0n
      ? 0n
      : (y > 0n ? halfTurn : -halfTurn) / 2n
    : atanOf(over(y, x)) + (x > 0n ? 0n : y < 0n ? -halfTurn : halfTurn);
const expOf = (x: bigint): bigint => {
  const small = x >> 20n;
  let value = sum(one, (term, index) => times(term, small) / index);
  for (let index = 0; index < 20; index += 1) {
    value = times(value, value);
  }
  return value;
};
const logOf = (x: bigint): bigint => {
  const area = (t: bigint): bigint => {
    const square = times(t, t);
    let power = t;
    return sum(t, (_term, index) => {
      power = times(power, square);
      return power / (2n * index + 1n);
    });
  };
  const exponent = BigInt(x.toString(2).length - 1) - places;
  const mantissa = exponent < 0n ? x << -exponent : x >> exponent;
  return 2n * area(over(mantissa - one, mantissa + one)) + exponent * 2n * area(one / 3n);
};
const sinOf = (x: bigint): bigint => {
  const turn = 2n * halfTurn;
  const angle = x % turn;
  const square = times(angle, angle);
  return sum(angle, (term, index) => -times(term, square) / (2n * index * (2n * index + 1n)));
};
const cosOf = (x: bigint): bigint => sinOf(x + halfTurn / 2n);

const exactly: Partial<Record<ScalarRegisterOp, (x: bigint, y: bigint) => bigint>> = {
  add: (x, y) => x + y,
  sub: (x, y) => x - y,
  mul: times,
  div: over,
  sqrt: root,
  floor: (x) => (x >> places) << places,
  mod: (x, y) => x % y,
  sin: sinOf,
  cos: cosOf,
  tan: (x) => over(sinOf(x), cosOf(x)),
  asin: (x) => atan2Of(x, root(one - times(x, x))),
  acos: (x) => atan2Of(root(one - times(x, x)), x),
  atan: atanOf,
  atan2: atan2Of,
  exp: expOf,
  log: logOf,
  pow: (x, y) => {
    const value = expOf(times(y, logOf(size(x))));
    return x < 0n && (y >> places) % 2n !== 0n ? -value : value;
  },
};
const ops = Object.keys(exactly) as ScalarRegisterOp[];

const randomOf = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

/** Operands where an instruction has a value, some of them near the places where it is steep or jumps. */
const operandsOf = (op: ScalarRegisterOp, random: () => number): [number, number] => {
  const spread = (most: number): number => (random() * 2 - 1) * most;
  const steep = (): number => 2 ** (-30 * random());
  switch (op) {
    case 'asin':
    case 'acos': {
      return [random() < 0.3 ? 1 - steep() : spread(1), 0];
    }
    case 'sin':
    case 'cos':
    case 'tan': {
      return [random() < 0.3 ? (Math.round(spread(20)) * Math.PI) / 2 + steep() : spread(50), 0];
    }
    case 'atan2': {
      return random() < 0.3 ? [spread(1) * steep(), spread(5)] : [spread(50), spread(50)];
    }
    case 'sqrt':
    case 'log': {
      return [random() < 0.3 ? steep() : random() * 500, 0];
    }
    case 'exp': {
      return [spread(20), 0];
    }
    case 'pow': {
      return random() < 0.5 ? [spread(20), Math.floor(random() * 6)] : [random() * 20 + 1e-3, spread(6)];
    }
    default: {
      return [spread(200), spread(200)];
    }
  }
};

/** `2^-320` units to a number: enough of its digits. */
const narrow = (value: bigint): number => {
  const extra = BigInt(Math.max(0, size(value).toString(2).length - 60));
  return Number(value >> extra) * 2 ** Number(extra - places);
};

describe('the library of the engine', () => {
  it.each(ops)('should be off by no more of a %s than the proof assumes', (op) => {
    const random = randomOf(7);
    const inLibrary = !['add', 'sub', 'mul', 'div', 'sqrt', 'floor', 'mod'].includes(op);
    const most = op === 'floor' || op === 'mod' ? 0 : inLibrary ? 2 ** -52 : 2 ** -53;
    for (let time = 0; time < 400; time += 1) {
      const [x, y] = operandsOf(op, random);
      const builder = createScalarProgramBuilder();
      const of = [builder.slot(0), builder.slot(1)].slice(0, scalarOpArity[op]);
      const reg = builder.emit(op, of);
      const value = evaluateScalarProgram(builder.build(), [x, y])[reg]!;
      const off = narrow(size(wide(value) - exactly[op]!(wide(x), wide(y))));
      expect(off, `${op}(${String(x)}, ${String(y)})`).toBeLessThanOrEqual(most * Math.abs(value));
    }
  });
});

describe('createScalarBounds', () => {
  it.each(ops)('should hold the exact result of a %s of numbers that lost digits', (op) => {
    const random = randomOf(11);
    let isBounded = 0;
    for (let time = 0; time < 400; time += 1) {
      const operands = operandsOf(op, random);
      const builder = createScalarProgramBuilder();
      const lossy = operands.slice(0, scalarOpArity[op]).map((_, index) => {
        // Whole powers stay whole.
        if (op === 'pow' && index === 1 && Number.isInteger(operands[1])) {
          return builder.slot(index);
        }
        const large = builder.constant(2 ** Math.floor(random() * 46));
        return builder.emit('sub', [builder.emit('add', [builder.slot(index), large]), large]);
      });
      const reg = builder.emit(op, lossy);
      const program = builder.build();
      const registers = evaluateScalarProgram(program, operands);
      const isReal = Number.isFinite(registers[reg]!) && (op !== 'log' || operands[0] > 0);
      if (!isReal) {
        continue;
      }
      const pass = createScalarBounds(program, []);
      pass.follow(registers);
      const exact = exactly[op]!(wide(operands[0]), wide(operands[1]));
      const off = narrow(size(wide(registers[reg]!) - exact));
      expect(off, `${op}(${operands.join(', ')})`).toBeLessThanOrEqual(pass.bounds[reg]!);
      isBounded += pass.bounds[reg]! < 1e-3 * Math.max(1, Math.abs(registers[reg]!)) ? 1 : 0;
    }
    expect(isBounded).toBeGreaterThan(200);
  });

  it('should answer a whole turn for an angle whose point may be on either side of the negative axis', () => {
    const builder = createScalarProgramBuilder();
    const one46 = builder.constant(2 ** 46);
    const y = builder.emit('sub', [builder.emit('add', [builder.slot(0), one46]), one46]);
    const angle = builder.emit('atan2', [y, builder.constant(-10)]);
    const program = builder.build();
    const registers = evaluateScalarProgram(program, [-1e-5]);
    const pass = createScalarBounds(program, []);
    pass.follow(registers);

    expect(registers[angle]).toBeCloseTo(Math.PI);
    expect(Math.atan2(-1e-5, -10)).toBeCloseTo(-Math.PI);
    expect(pass.bounds[angle]).toBeGreaterThan(2 * Math.PI);
  });
});

describe('validateScalarNames', () => {
  const solved: ScalarName = {
    name: 'solved',
    point: [1, 2, 3],
    limit: 0,
    residual: 5,
    isolation: 6,
    equations: 4,
  };

  it('should take names of registers that the program writes', () => {
    expect(
      validateScalarNames([{ name: 'given', reg: 0 }, solved, { name: 'turn', reg: 9, angle: 7, branch: 8 }], 10),
    ).toEqual([]);
  });

  it.each<[string, ScalarName[]]>([
    ['a register past the last', [{ name: 'given', reg: 10 }]],
    ['a register that is no whole number', [{ name: 'given', reg: 1.5 }]],
    [
      'two names of one register',
      [
        { name: 'given', reg: 2 },
        { name: 'turn', reg: 2, angle: 1, branch: 3 },
      ],
    ],
    ['an angle after its turn', [{ name: 'turn', reg: 2, angle: 3, branch: 4 }]],
    ['a residual before its point', [{ ...solved, residual: 2 }]],
    ['no equations', [{ ...solved, equations: 0 }]],
  ])('should report %s', (_name, names) => {
    expect(validateScalarNames(names, 10)).toMatchObject([{ code: 'PROGRAM_INVALID' }]);
  });
});
