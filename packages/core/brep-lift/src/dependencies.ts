/** Which slots each register of a program reads. */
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
