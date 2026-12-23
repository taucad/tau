/**
 * The program an artifact carries: the tape's instructions that feed an output or a guard, in the order the tape wrote
 * them. The builder already folded constants and shared equal instructions, so removing the rest is all that
 * `optimizeScalarProgram` would do to it; here it is done in steps, a few thousand instructions each.
 */
/* oxlint-disable no-bitwise -- Slot dependence is a bit mask over slot indices. */
import { scalarOpArity, scalarOps } from '@taucad/scalar-core';
import type { ScalarProgram } from '@taucad/scalar-core';

const arity = scalarOps.map((op) => scalarOpArity[op]);
/** Instructions between yields. */
const chunk = 4096;

/**
 * Whether an opcode reads registers: `const` and `slot` read a pool index and a slot index.
 * @param code - The opcode.
 * @returns Whether its arguments are registers.
 */
const readsRegisters = (code: number): boolean => code > 1;

/**
 * Remove the instructions no root reads.
 * @param program - A program as the builder built it.
 * @param roots - The registers to keep.
 * @returns The smaller program and the new register of each old one, −1 for a removed one.
 */
export function* prune(
  program: ScalarProgram,
  roots: readonly number[],
): Generator<undefined, Readonly<{ program: ScalarProgram; registers: Int32Array }>> {
  const count = program.ops.length;
  const live = new Uint8Array(count);
  for (const root of roots) {
    live[root] = 1;
  }
  let cursor = program.args.length;
  for (let index = count - 1; index >= 0; index -= 1) {
    const code = program.ops[index]!;
    const n = arity[code]!;
    cursor -= n;
    for (let k = 0; k < n && live[index] === 1 && readsRegisters(code); k += 1) {
      live[program.args[cursor + k]!] = 1;
    }
    if (index % chunk === 0) {
      yield;
    }
  }
  const registers = new Int32Array(count).fill(-1);
  const ops: number[] = [];
  const args: number[] = [];
  const constants: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const code = program.ops[index]!;
    const n = arity[code]!;
    if (live[index] === 1) {
      registers[index] = ops.length;
      ops.push(code);
      for (let k = 0; k < n; k += 1) {
        const argument = program.args[cursor + k]!;
        args.push(readsRegisters(code) ? registers[argument]! : code === 0 ? constants.length : argument);
      }
      if (code === 0) {
        constants.push(program.constants[program.args[cursor]!]!);
      }
    }
    cursor += n;
    if (index % chunk === 0) {
      yield;
    }
  }
  return {
    program: { ops: new Uint8Array(ops), args: new Uint32Array(args), constants: new Float64Array(constants) },
    registers,
  };
}

/**
 * Slot dependence of every register, as a bit mask over slot indices.
 * @param program - The program.
 * @returns One mask a register.
 */
export function* dependencies(program: ScalarProgram): Generator<undefined, bigint[]> {
  const out: bigint[] = [];
  let cursor = 0;
  for (const code of program.ops) {
    const n = arity[code]!;
    let mask = code === 1 ? 1n << BigInt(program.args[cursor]!) : 0n;
    for (let k = 0; k < n && readsRegisters(code); k += 1) {
      const from = out[program.args[cursor + k]!]!;
      // Most operands add nothing: no new number is made for them.
      mask = mask === from ? mask : mask | from;
    }
    out.push(mask);
    cursor += n;
    if (out.length % chunk === 0) {
      yield;
    }
  }
  return out;
}
