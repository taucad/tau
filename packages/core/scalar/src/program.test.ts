import { describe, expect, it } from 'vitest';
import { decodeScalarProgram, encodeScalarProgram, scalarProgramByteLength } from '#binary.js';
import { evaluateScalarProgram } from '#evaluate.js';
import { scalarOps } from '#instruction.js';
import {
  createScalarProgramBuilder,
  optimizeScalarProgram,
  scalarProgramOps,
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

  it('should refuse a register that is not yet written and a wrong arity', () => {
    const builder = createScalarProgramBuilder();
    const x = builder.slot(0);
    expect(() => builder.emit('add', [x, 7])).toThrow(RangeError);
    expect(() => builder.emit('add', [x])).toThrow(RangeError);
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
    expect(validateScalarProgram(forward, 0)).toEqual([
      'Instruction 0 reads register 0, which is not written before it.',
      'Instruction 0 reads register 0, which is not written before it.',
    ]);
    const slot: ScalarProgram = {
      ops: Uint8Array.from([1]),
      args: Uint32Array.from([3]),
      constants: new Float64Array(),
    };
    expect(validateScalarProgram(slot, 2)).toEqual(['Instruction 0 reads slot 3 of 2.']);
    const unknown: ScalarProgram = {
      ops: Uint8Array.from([scalarOps.length]),
      args: new Uint32Array(),
      constants: new Float64Array(),
    };
    expect(validateScalarProgram(unknown, 0)).toEqual([
      `Instruction 0 has opcode ${String(scalarOps.length)}, which is not in instruction set version 0.`,
    ]);
    const extra: ScalarProgram = {
      ops: Uint8Array.from([0]),
      args: Uint32Array.from([0, 9]),
      constants: Float64Array.of(1),
    };
    expect(validateScalarProgram(extra, 0)).toEqual(['args holds 2 entries; the opcodes read 1.']);
  });
});

describe('binary form (provisional)', () => {
  const sample = (): ScalarProgram => {
    const builder = createScalarProgramBuilder();
    const x = builder.slot(0);
    builder.emit('sel', [x, builder.emit('atan2', [x, builder.constant(-0)]), builder.constant(Number.NaN)]);
    return builder.build();
  };

  it('should round-trip a program bit for bit', () => {
    const program = sample();
    const bytes = encodeScalarProgram(program);
    expect(bytes.length).toBe(scalarProgramByteLength(program));
    expect(bytes.length).toBe(24 + 2 * 8 + 8 * 4 + 5);
    const decoded = decodeScalarProgram(bytes);
    expect(decoded.ops).toEqual(program.ops);
    expect(decoded.args).toEqual(program.args);
    expect([...decoded.constants].map((value) => (Object.is(value, -0) ? '-0' : String(value)))).toEqual(['-0', 'NaN']);
  });

  it('should decode from an unaligned view', () => {
    const bytes = encodeScalarProgram(sample());
    const shifted = new Uint8Array(bytes.length + 3);
    shifted.set(bytes, 3);
    expect(decodeScalarProgram(shifted.subarray(3)).ops).toEqual(sample().ops);
  });

  it('should refuse a wrong header, version, length or a malformed program', () => {
    const bytes = encodeScalarProgram(sample());
    expect(() => decodeScalarProgram(bytes.subarray(0, 10))).toThrow(/header/);
    const version = new Uint8Array(bytes);
    version[4] = 1;
    expect(() => decodeScalarProgram(version)).toThrow(/version 1/);
    expect(() => decodeScalarProgram(bytes.subarray(0, -1))).toThrow(/describes/);
    const malformed = bytes.with(-1, 200);
    expect(() => decodeScalarProgram(malformed)).toThrow(/malformed/);
  });
});
