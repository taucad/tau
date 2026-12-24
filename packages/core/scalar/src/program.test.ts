import { describe, expect, it } from 'vitest';
import { evaluateScalarProgram } from '#evaluate.js';
import { scalarOpArity, scalarOps } from '#instruction.js';
import {
  createScalarProgramBuilder,
  optimizeScalarProgram,
  pruneScalarProgramSteps,
  scalarProgramLimits,
  scalarProgramOps,
  scalarSlotMaskSteps,
  validateScalarProgram,
} from '#program.js';
import type { ScalarProgram } from '#program.js';

describe('createScalarProgramBuilder', () => {
  it('should give identical instructions one register, commutative ones in either order', () => {
    const builder = createScalarProgramBuilder();
    const a = builder.slot(0);
    const b = builder.slot(1);
    const sum = builder.emit('add', [a, b]);
    expect(builder.emit('add', [b, a])).toBe(sum);
    expect(builder.emit('sub', [a, b])).not.toBe(builder.emit('sub', [b, a]));
    expect(builder.slot(0)).toBe(a);
    expect(builder.constant(2)).toBe(builder.constant(2));
    expect(builder.constant(0)).not.toBe(builder.constant(-0));
  });

  it('should fold constants and keep only exact identities', () => {
    const builder = createScalarProgramBuilder();
    const x = builder.slot(0);
    const folded = builder.emit('mul', [builder.constant(3), builder.constant(4)]);
    expect(builder.constantOf(folded)).toBe(12);
    expect(builder.emit('mul', [x, builder.constant(1)])).toBe(x);
    expect(builder.emit('sub', [x, builder.constant(0)])).toBe(x);
    expect(builder.emit('neg', [builder.emit('neg', [x])])).toBe(x);
    expect(builder.emit('sel', [builder.constant(1), x, builder.constant(5)])).toBe(x);
    // X + 0 is not x when x is -0, and x * 0 is not 0 when x is NaN: both stay instructions.
    expect(builder.emit('add', [x, builder.constant(0)])).not.toBe(x);
    expect(builder.constantOf(builder.emit('mul', [x, builder.constant(0)]))).toBeUndefined();
  });

  it('should share constants by value: one NaN, and a zero apart from its negative', () => {
    const builder = createScalarProgramBuilder();
    const [zero, negative, nan] = [0, -0, Number.NaN].map((value) => builder.constant(value));
    expect(new Set([zero, negative, nan]).size).toBe(3);
    expect([0, -0, Number.NaN].map((value) => builder.constant(value))).toEqual([zero, negative, nan]);
    expect(Object.is(builder.constantOf(negative!), -0)).toBe(true);
    expect([...builder.build().constants]).toEqual([0, -0, Number.NaN]);
  });

  it('should keep instructions of one, two and three operands apart, by opcode and by operand', () => {
    const builder = createScalarProgramBuilder();
    const slots = Array.from({ length: 40 }, (_, index) => builder.slot(index));
    const emitAll = (): number[] =>
      slots.flatMap((a) => [
        builder.emit('sin', [a]),
        builder.emit('cos', [a]),
        ...slots.flatMap((b) => [
          builder.emit('sub', [a, b]),
          builder.emit('div', [a, b]),
          builder.emit('sel', [a, b, slots[0]!]),
          builder.emit('sel', [a, slots[1]!, b]),
        ]),
      ]);
    const first = emitAll();
    // `sel(a, 1, 0)` is written by both of its lines.
    expect(new Set(first).size).toBe(first.length - slots.length);
    const { length } = builder;
    expect(emitAll()).toEqual(first);
    expect(builder.length).toBe(length);
  });

  it('should refuse a register that is not yet written and a wrong arity', () => {
    const builder = createScalarProgramBuilder();
    const x = builder.slot(0);
    expect(() => builder.emit('add', [x, 7])).toThrow(RangeError);
    expect(() => builder.emit('add', [x])).toThrow(RangeError);
  });
});

describe('ScalarProgramBuilder.follow', () => {
  it('should give the registers the program evaluates to, however often it is asked as the program grows', () => {
    const builder = createScalarProgramBuilder();
    const slots = [3.7, -0.25];
    const registers = builder.follow(slots);
    expect(registers()).toEqual([]);
    const [x, y] = [builder.slot(0), builder.slot(1)];
    const sum = builder.emit('add', [builder.emit('mul', [x, y]), builder.constant(0.5)]);
    expect(registers()[sum]).toBe(3.7 * -0.25 + 0.5);
    const angle = builder.emit('atan2', [builder.emit('sqrt', [x]), builder.emit('div', [sum, y])]);
    builder.emit('sel', [y, angle, sum]);
    builder.emit('sqrt', [y]);
    expect([...registers()]).toEqual([...evaluateScalarProgram(builder.build(), slots)]);
    expect(registers()).toHaveLength(builder.length);
  });
});

describe('optimizeScalarProgram', () => {
  it('should remove instructions that feed no root and map the roots', () => {
    const builder = createScalarProgramBuilder();
    const x = builder.slot(0);
    const kept = builder.emit('sin', [x]);
    builder.emit('cos', [x]);
    const program = builder.build();
    const { program: optimized, registers } = optimizeScalarProgram({
      program,
      roots: [kept],
    });
    expect(scalarProgramOps(optimized)).toEqual(['slot', 'sin']);
    expect(registers[kept]).toBe(1);
    expect(evaluateScalarProgram(optimized, [0.5])[1]).toBe(Math.sin(0.5));
  });

  it('should merge duplicates a hand-made program carries', () => {
    const program: ScalarProgram = {
      ops: Uint8Array.from([1, 1, 2, 2, 4].map((code) => code)),
      args: Uint32Array.from([0, 1, 0, 1, 1, 0, 2, 3]),
      constants: new Float64Array(),
    };
    expect(validateScalarProgram(program, 2)).toEqual([]);
    const { program: optimized, registers } = optimizeScalarProgram({
      program,
      roots: [4],
    });
    expect(scalarProgramOps(optimized)).toEqual(['slot', 'slot', 'add', 'mul']);
    expect(evaluateScalarProgram(optimized, [3, 4])[registers[4]!]).toBe(49);
  });
});

describe('validateScalarProgram', () => {
  it('should name forward reads, bad indices, unknown opcodes and a wrong argument count', () => {
    const forward: ScalarProgram = {
      ops: Uint8Array.from([2]),
      args: Uint32Array.from([0, 0]),
      constants: new Float64Array(),
    };
    const forwardRead = {
      code: 'PROGRAM_INVALID',
      message: 'Instruction 0 reads register 0, which is not written before it.',
      instruction: 0,
    };
    expect(validateScalarProgram(forward, 0)).toEqual([forwardRead, forwardRead]);
    const slot: ScalarProgram = {
      ops: Uint8Array.from([1]),
      args: Uint32Array.from([3]),
      constants: new Float64Array(),
    };
    expect(validateScalarProgram(slot, 2)).toEqual([
      { code: 'PROGRAM_INVALID', message: 'Instruction 0 reads slot 3 of 2.', instruction: 0 },
    ]);
    const unknown: ScalarProgram = {
      ops: Uint8Array.from([scalarOps.length]),
      args: new Uint32Array(),
      constants: new Float64Array(),
    };
    expect(validateScalarProgram(unknown, 0)).toEqual([
      {
        code: 'PROGRAM_INVALID',
        message: `Instruction 0 has opcode ${String(scalarOps.length)}, which is not in instruction set version 0.`,
        instruction: 0,
      },
    ]);
    const extra: ScalarProgram = {
      ops: Uint8Array.from([0]),
      args: Uint32Array.from([0, 9]),
      constants: Float64Array.of(1),
    };
    expect(validateScalarProgram(extra, 0)).toEqual([
      { code: 'PROGRAM_INVALID', message: 'args holds 2 entries; the opcodes read 1.' },
    ]);
  });

  it('should report a program over its instruction or constant cap as PROGRAM_TOO_LARGE', () => {
    expect(scalarProgramLimits).toEqual({ instructions: 262_144, constants: 1_048_576, guards: 262_144 });
    const atCap: ScalarProgram = {
      ops: new Uint8Array(scalarProgramLimits.instructions),
      args: new Uint32Array(scalarProgramLimits.instructions),
      constants: Float64Array.of(1),
    };
    expect(validateScalarProgram(atCap, 0)).toEqual([]);
    const over: ScalarProgram = {
      ops: new Uint8Array(scalarProgramLimits.instructions + 1),
      args: new Uint32Array(scalarProgramLimits.instructions + 1),
      constants: new Float64Array(scalarProgramLimits.constants + 1),
    };
    expect(validateScalarProgram(over, 0)).toEqual([
      {
        code: 'PROGRAM_TOO_LARGE',
        message: 'The program has 262145 instructions; the limit is 262144.',
      },
      {
        code: 'PROGRAM_TOO_LARGE',
        message: 'The program has 1048577 constants; the limit is 1048576.',
      },
    ]);
  });
});

describe('program sections (parametric § 2 and § 4)', () => {
  const sample = (): ScalarProgram => {
    const builder = createScalarProgramBuilder();
    const x = builder.slot(0);
    builder.emit('sel', [x, builder.emit('atan2', [x, builder.constant(-0)]), builder.constant(Number.NaN)]);
    return builder.build();
  };

  it('should keep the frozen opcode table: position is the opcode, arity as the contract lists it', () => {
    expect(scalarOps.map((op) => [op, scalarOpArity[op]])).toEqual([
      ['const', 1],
      ['slot', 1],
      ['add', 2],
      ['sub', 2],
      ['mul', 2],
      ['div', 2],
      ['neg', 1],
      ['sqrt', 1],
      ['sin', 1],
      ['cos', 1],
      ['abs', 1],
      ['atan2', 2],
      ['min', 2],
      ['max', 2],
      ['sel', 3],
      ['floor', 1],
      ['pow', 2],
      ['tan', 1],
      ['asin', 1],
      ['acos', 1],
      ['atan', 1],
      ['mod', 2],
      ['exp', 1],
      ['log', 1],
    ]);
  });

  it('should hold the programOps, programArgs and programConstants sections as they are', () => {
    const program = sample();
    // The programOps section: u8, one opcode an instruction.
    expect(program.ops).toBeInstanceOf(Uint8Array);
    expect([...program.ops]).toEqual([1, 0, 11, 0, 14]);
    // The programArgs section: u32, every instruction's operands in instruction order, packed by arity.
    expect(program.args).toBeInstanceOf(Uint32Array);
    expect(program.args.length).toBe(scalarProgramOps(program).reduce((sum, op) => sum + scalarOpArity[op], 0));
    expect([...program.args]).toEqual([0, 0, 0, 1, 1, 0, 2, 3]);
    // The programConstants section: f64.
    expect(program.constants).toBeInstanceOf(Float64Array);
    expect([...program.constants].map((value) => (Object.is(value, -0) ? '-0' : String(value)))).toEqual(['-0', 'NaN']);
  });

  it('should read a program from little-endian section bytes as a container body lays them out', () => {
    const program = sample();
    // The f64 section first so it starts 8-byte aligned, as the body rule guarantees; then u32, then u8.
    const constantsAt = 0;
    const argsAt = constantsAt + program.constants.byteLength;
    const opsAt = argsAt + program.args.byteLength;
    const body = new DataView(new ArrayBuffer(opsAt + program.ops.byteLength));
    for (const [index, value] of program.constants.entries()) {
      body.setFloat64(constantsAt + index * 8, value, true);
    }
    for (const [index, value] of program.args.entries()) {
      body.setUint32(argsAt + index * 4, value, true);
    }
    for (const [index, value] of program.ops.entries()) {
      body.setUint8(opsAt + index, value);
    }
    const read: ScalarProgram = {
      ops: new Uint8Array(body.buffer, opsAt, program.ops.length),
      args: Uint32Array.from({ length: program.args.length }, (_, index) => body.getUint32(argsAt + index * 4, true)),
      constants: Float64Array.from({ length: program.constants.length }, (_, index) =>
        body.getFloat64(constantsAt + index * 8, true),
      ),
    };
    expect(validateScalarProgram(read, 1)).toEqual([]);
    expect([...read.ops]).toEqual([...program.ops]);
    expect([...read.args]).toEqual([...program.args]);
    expect(evaluateScalarProgram(read, [2])).toEqual(evaluateScalarProgram(program, [2]));
    expect(validateScalarProgram({ ...read, ops: read.ops.with(-1, 200) }, 1)).toHaveLength(1);
  });
});

describe('pruneScalarProgramSteps', () => {
  it.each([3, 5, 8])('should prune a built program as the optimizer does, in steps (seed %d)', (seed) => {
    let state = seed;
    const below = (limit: number): number => {
      state = (state * 48_271) % 2_147_483_647;
      return state % limit;
    };
    const builder = createScalarProgramBuilder();
    const registers = [builder.slot(0), builder.slot(1), builder.slot(2), builder.constant(2), builder.constant(-0)];
    const pick = (): number => registers[below(registers.length)]!;
    for (let index = 0; index < 9000; index += 1) {
      const op = (['add', 'mul', 'sub', 'min', 'sin', 'sel'] as const)[below(6)]!;
      registers.push(builder.emit(op, Array.from({ length: scalarOpArity[op] }, pick)));
    }
    const program = builder.build();
    const roots = [pick(), pick(), registers.at(-1)!];
    const steps = pruneScalarProgramSteps({ program, roots });
    let yields = 0;
    let step = steps.next();
    while (!step.done) {
      yields += 1;
      step = steps.next();
    }
    expect(yields).toBeGreaterThan(2);
    expect(step.value).toEqual(optimizeScalarProgram({ program, roots }));
    expect(step.value.program.ops.length).toBeLessThan(program.ops.length);
  });
});

describe('scalarSlotMaskSteps', () => {
  it('should give the slots each register reads', () => {
    const builder = createScalarProgramBuilder();
    const [a, b, k] = [builder.slot(0), builder.slot(40), builder.constant(3)];
    const product = builder.emit('mul', [a, k]);
    const both = builder.emit('add', [product, b]);
    const step = scalarSlotMaskSteps(builder.build()).next();
    expect(step.done).toBe(true);
    expect([a, b, k, product, both].map((register) => step.value![register])).toEqual([
      1n,
      2n ** 40n,
      0n,
      1n,
      1n + 2n ** 40n,
    ]);
  });
});
