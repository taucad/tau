import { arityByCode, scalarOpCode } from '#instruction.js';
import { argumentOffsets } from '#program.js';
import type { ScalarProgram } from '#program.js';

/**
 * Evaluate every instruction of a program in 64-bit floats. The reference evaluator: `createScalarEvaluator` gives the
 * same registers bit for bit and evaluates only what changed.
 * @param program - The program.
 * @param slots - The slot values.
 * @param registers - Where to write the registers; a new array when absent.
 * @returns The registers.
 * @public
 */
export function evaluateScalarProgram(
  program: ScalarProgram,
  slots: ArrayLike<number>,
  registers: Float64Array = new Float64Array(program.ops.length),
): Float64Array {
  const compiled = compile(program);
  run({ compiled, registers, slots }, undefined);
  return registers;
}

/**
 * A program bound to a register file. `evaluate` compares the slot values with the previous call's and runs only the
 * instructions that depend on a slot that moved (cone-limited evaluation), in program order.
 * @public
 */
export type ScalarEvaluator = {
  /** The registers after the last evaluation. Read, do not write. */
  readonly registers: Float64Array;
  /** The slot values of the last evaluation. */
  readonly slots: Float64Array;
  /**
   * Bring the registers to `slots`. Returns the number of instructions run: 0 when no slot moved.
   */
  evaluate(slots: ArrayLike<number>): number;
  /** Whether register `register` depends on slot `slot`. */
  dependsOn(register: number, slot: number): boolean;
};

/**
 * Input of `createScalarEvaluator`.
 * @public
 */
export type ScalarEvaluatorInput = Readonly<{
  program: ScalarProgram;
  /** Initial slot values. The program reads slot indices below this length. */
  slots: ArrayLike<number>;
}>;

/**
 * Bind a program to a register file and evaluate it once at `slots`.
 * @param input - The program and the initial slot values.
 * @returns The evaluator.
 * @public
 */
export function createScalarEvaluator(input: ScalarEvaluatorInput): ScalarEvaluator {
  const compiled = compile(input.program);
  const slotCount = input.slots.length;
  const registers = new Float64Array(compiled.count);
  const current = Float64Array.from(input.slots);
  const machine: Machine = { compiled, registers, slots: current };
  run(machine, undefined);
  const cones = buildCones(compiled, slotCount);
  const stamps = new Uint32Array(compiled.count);
  let epoch = 0;
  const dirty: number[] = [];

  return {
    registers,
    slots: current,
    evaluate(slots) {
      if (slots.length !== slotCount) {
        throw new RangeError(
          `The program was bound to ${String(slotCount)} slots; ${String(slots.length)} were given.`,
        );
      }
      dirty.length = 0;
      for (let slot = 0; slot < slotCount; slot += 1) {
        if (!Object.is(current[slot], slots[slot])) {
          current[slot] = slots[slot]!;
          dirty.push(slot);
        }
      }
      if (dirty.length === 0) {
        return 0;
      }
      if (dirty.length === 1) {
        const cone = cones[dirty[0]!]!;
        runList(machine, cone);
        return cone.length;
      }
      epoch += 1;
      if (epoch === 0xff_ff_ff_ff) {
        stamps.fill(0);
        epoch = 1;
      }
      let first = compiled.count;
      let last = -1;
      for (const slot of dirty) {
        const cone = cones[slot]!;
        for (const index of cone) {
          stamps[index] = epoch;
        }
        if (cone.length > 0) {
          first = Math.min(first, cone[0]!);
          last = Math.max(last, cone.at(-1)!);
        }
      }
      return run(machine, { stamps, epoch, first, last });
    },
    dependsOn(register, slot) {
      const cone = cones[slot];
      if (!cone) {
        return false;
      }
      // Cones are sorted: binary search.
      let low = 0;
      let high = cone.length - 1;
      while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        const value = cone[middle]!;
        if (value === register) {
          return true;
        }
        if (value < register) {
          low = middle + 1;
        } else {
          high = middle - 1;
        }
      }
      return false;
    },
  };
}

/** A program with the arguments of its instructions in one array a position. */
export type Compiled = Readonly<{
  count: number;
  codes: Uint8Array<ArrayBuffer>;
  first: Int32Array;
  second: Int32Array;
  third: Int32Array;
  constants: Float64Array;
}>;

/** Unpack the arguments into one array per position so the inner loop reads them without offsets. */
export function compile(program: ScalarProgram): Compiled {
  const count = program.ops.length;
  const offsets = argumentOffsets(program);
  const first = new Int32Array(count);
  const second = new Int32Array(count);
  const third = new Int32Array(count);
  for (let index = 0; index < count; index += 1) {
    const code = program.ops[index]!;
    const arity = arityByCode[code];
    if (arity === undefined) {
      throw new RangeError(
        `Instruction ${String(index)} has opcode ${String(code)}, not in instruction set version 0.`,
      );
    }
    const offset = offsets[index]!;
    first[index] = program.args[offset]!;
    second[index] = arity > 1 ? program.args[offset + 1]! : 0;
    third[index] = arity > 2 ? program.args[offset + 2]! : 0;
  }
  return {
    count,
    codes: program.ops,
    first,
    second,
    third,
    constants: program.constants,
  };
}

/** For each slot, the sorted list of instructions that depend on it. */
function buildCones(compiled: Compiled, slotCount: number): Uint32Array[] {
  const { count, codes, first, second, third } = compiled;
  const cones: Uint32Array[] = [];
  const marked = new Uint8Array(count);
  const members: number[] = [];
  for (let slot = 0; slot < slotCount; slot += 1) {
    marked.fill(0);
    members.length = 0;
    for (let index = 0; index < count; index += 1) {
      const code = codes[index]!;
      if (code === scalarOpCode.const) {
        continue;
      }
      const reads =
        code === scalarOpCode.slot
          ? first[index] === slot
          : marked[first[index]!] === 1 ||
            (arityByCode[code]! > 1 && marked[second[index]!] === 1) ||
            (arityByCode[code]! > 2 && marked[third[index]!] === 1);
      if (reads) {
        marked[index] = 1;
        members.push(index);
      }
    }
    cones.push(Uint32Array.from(members));
  }
  return cones;
}

type Selection = Readonly<{
  stamps: Uint32Array;
  epoch: number;
  first: number;
  last: number;
}>;
/** A program, its register file and the slot values it reads. */
type Machine = Readonly<{
  compiled: Compiled;
  registers: Float64Array;
  slots: ArrayLike<number>;
}>;

/** Run every instruction, or only the stamped ones between `first` and `last`. Returns the count run. */
function run(machine: Machine, selection: Selection | undefined): number {
  const start = selection ? selection.first : 0;
  const end = selection ? selection.last + 1 : machine.compiled.count;
  let ran = 0;
  for (let index = start; index < end; index += 1) {
    if (selection && selection.stamps[index] !== selection.epoch) {
      continue;
    }
    step(machine, index);
    ran += 1;
  }
  return ran;
}

function runList(machine: Machine, list: Uint32Array): void {
  for (const index of list) {
    step(machine, index);
  }
}

// oxlint-disable-next-line complexity -- the interpreter's one step: a switch over the instruction set.
function step(machine: Machine, index: number): void {
  const { registers, slots } = machine;
  const { codes, first, second, third, constants } = machine.compiled;
  const a = registers[first[index]!]!;
  const b = registers[second[index]!]!;
  switch (codes[index]) {
    case 0: {
      registers[index] = constants[first[index]!]!;
      break;
    }
    case 1: {
      registers[index] = slots[first[index]!]!;
      break;
    }
    case 2: {
      registers[index] = a + b;
      break;
    }
    case 3: {
      registers[index] = a - b;
      break;
    }
    case 4: {
      registers[index] = a * b;
      break;
    }
    case 5: {
      registers[index] = a / b;
      break;
    }
    case 6: {
      registers[index] = -a;
      break;
    }
    case 7: {
      registers[index] = Math.sqrt(a);
      break;
    }
    case 8: {
      registers[index] = Math.sin(a);
      break;
    }
    case 9: {
      registers[index] = Math.cos(a);
      break;
    }
    case 10: {
      registers[index] = Math.abs(a);
      break;
    }
    case 11: {
      registers[index] = Math.atan2(a, b);
      break;
    }
    case 12: {
      registers[index] = Math.min(a, b);
      break;
    }
    case 13: {
      registers[index] = Math.max(a, b);
      break;
    }
    case 14: {
      registers[index] = a > 0 ? b : registers[third[index]!]!;
      break;
    }
    case 15: {
      registers[index] = Math.floor(a);
      break;
    }
    case 16: {
      registers[index] = a ** b;
      break;
    }
    case 17: {
      registers[index] = Math.tan(a);
      break;
    }
    case 18: {
      registers[index] = Math.asin(a);
      break;
    }
    case 19: {
      registers[index] = Math.acos(a);
      break;
    }
    case 20: {
      registers[index] = Math.atan(a);
      break;
    }
    case 21: {
      registers[index] = a % b;
      break;
    }
    case 22: {
      registers[index] = Math.exp(a);
      break;
    }
    case 23: {
      registers[index] = Math.log(a);
      break;
    }
    default: {
      throw new RangeError(`Opcode ${String(codes[index])} is not in instruction set version 0.`);
    }
  }
}
