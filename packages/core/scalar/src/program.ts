/* oxlint-disable no-bitwise -- Slot dependence is a bit mask over slot indices. */
import { applyCode, arityByCode, commutativeCodes, scalarOpCode, scalarOps } from '#instruction.js';
import type { ScalarOp, ScalarRegisterOp } from '#instruction.js';
import type { ScalarIssue } from '#contract.js';

/**
 * A word program in static single assignment form: instruction `i` writes register `i`. `ops` holds one opcode per
 * instruction (`scalarOps`), `args` the arguments of every instruction back to back (`scalarOpArity` of each), and
 * `constants` the pool `const` reads. A register argument always names an earlier instruction.
 * @public
 */
export type ScalarProgram = Readonly<{
  ops: Uint8Array<ArrayBuffer>;
  args: Uint32Array;
  constants: Float64Array;
}>;

/**
 * Builds a program one instruction at a time. Identical instructions share one register (common-subexpression
 * elimination by hash-consing), an instruction whose operands are all constants is folded into a constant, and the
 * identities that hold for every double (`x * 1`, `x / 1`, `x - 0`, `x + -0`, `--x`) return their operand.
 * @public
 */
export type ScalarProgramBuilder = {
  /** Instructions so far. */
  readonly length: number;
  /** The register holding `value`. */
  constant(value: number): number;
  /** The register holding slot `index`. */
  slot(index: number): number;
  /** The register holding `op` applied to `registers`. */
  emit(op: ScalarRegisterOp, registers: readonly number[]): number;
  /** The constant a register holds, or `undefined` when it is not a constant. */
  constantOf(register: number): number | undefined;
  /**
   * The registers at some slot values, following the program as it grows: each call computes only the instructions
   * added since the last one, so asking often costs no more than asking once at the end. Read, do not write.
   */
  follow(slots: ArrayLike<number>): () => readonly number[];
  /** The program built so far. The builder can keep going. */
  build(): ScalarProgram;
};

/**
 * Create a program builder.
 * @returns An empty builder.
 * @public
 */
export function createScalarProgramBuilder(): ScalarProgramBuilder {
  const ops: number[] = [];
  const args: number[] = [];
  const constants: number[] = [];
  /** The constant of each register; undefined for one that is computed. */
  const constantOfRegister: Array<number | undefined> = [];
  // The registers of each opcode by its operands. Two registers pack into one exact double while both are below 2^26,
  // far past `scalarProgramLimits`; three keep a text key.
  const keys = scalarOps.map(() => new Map<number | string, number>());
  const constantKeys = new Map<number, number>();
  let negativeZero: number | undefined;

  const push = (code: number, operands: readonly number[]): number => {
    const known = keys[code]!;
    const key = operands.length > 2 ? operands.join(',') : operands[0]! * 2 ** 26 + (operands[1] ?? 0);
    const existing = known.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const register = ops.length;
    ops.push(code);
    constantOfRegister.push(undefined);
    for (const operand of operands) {
      args.push(operand);
    }
    known.set(key, register);
    return register;
  };

  const constant = (value: number): number => {
    // A map gives NaN one entry and takes -0 for 0, so -0 is kept apart.
    const isNegativeZero = Object.is(value, -0);
    const existing = isNegativeZero ? negativeZero : constantKeys.get(value);
    if (existing !== undefined) {
      return existing;
    }
    const register = ops.length;
    ops.push(scalarOpCode.const);
    args.push(constants.length);
    constants.push(value);
    if (isNegativeZero) {
      negativeZero = register;
    } else {
      constantKeys.set(value, register);
    }
    constantOfRegister[register] = value;
    return register;
  };

  const identity = (code: number, operands: readonly number[]): number | undefined => {
    const [a = -1, b = -1] = operands;
    const right = constantOfRegister[b];
    if ((code === scalarOpCode.mul || code === scalarOpCode.div) && right === 1) {
      return a;
    }
    if (code === scalarOpCode.mul && constantOfRegister[a] === 1) {
      return b;
    }
    if (code === scalarOpCode.sub && Object.is(right, 0)) {
      return a;
    }
    if (code === scalarOpCode.add && Object.is(right, -0)) {
      return a;
    }
    if (code === scalarOpCode.add && Object.is(constantOfRegister[a], -0)) {
      return b;
    }
    const condition = constantOfRegister[a];
    if (code === scalarOpCode.sel && condition !== undefined) {
      return condition > 0 ? b : operands[2];
    }
    if (code === scalarOpCode.neg && ops[a] === scalarOpCode.neg) {
      return args[argumentOffset(a)];
    }
    return undefined;
  };

  // Offsets of each instruction's arguments, kept in step with `ops` for the `--x` identity.
  const offsets: number[] = [];
  const argumentOffset = (register: number): number => offsets[register] ?? -1;

  const emit = (op: ScalarRegisterOp, registers: readonly number[]): number => {
    const code = scalarOpCode[op];
    const arity = arityByCode[code]!;
    if (registers.length !== arity) {
      throw new RangeError(`"${op}" reads ${String(arity)} registers; ${String(registers.length)} were given.`);
    }
    for (const register of registers) {
      if (!Number.isInteger(register) || register < 0 || register >= ops.length) {
        throw new RangeError(`Register ${String(register)} is not written before instruction ${String(ops.length)}.`);
      }
    }
    if (registers.every((register) => constantOfRegister[register] !== undefined)) {
      const [a = Number.NaN, b = Number.NaN, c = Number.NaN] = registers.map(
        (register) => constantOfRegister[register],
      );
      return constant(applyCode(code, a, b, c));
    }
    const same = identity(code, registers);
    if (same !== undefined) {
      return same;
    }
    const operands =
      commutativeCodes.has(code) && registers[0]! > registers[1]! ? [registers[1]!, registers[0]!] : registers;
    const before = ops.length;
    const register = push(code, operands);
    if (register === before) {
      offsets[register] = args.length - operands.length;
    }
    return register;
  };

  return {
    constant,
    slot(index) {
      if (!Number.isInteger(index) || index < 0) {
        throw new RangeError(`Slot index ${String(index)} is not a non-negative integer.`);
      }
      const before = ops.length;
      const register = push(scalarOpCode.slot, [index]);
      if (register === before) {
        offsets[register] = args.length - 1;
      }
      return register;
    },
    emit,
    constantOf: (register) => constantOfRegister[register],
    get length() {
      return ops.length;
    },
    follow(slots) {
      const registers: number[] = [];
      let offset = 0;
      return () => {
        while (registers.length < ops.length) {
          const code = ops[registers.length]!;
          const [a = Number.NaN, b = Number.NaN, c = Number.NaN] = [args[offset], args[offset + 1], args[offset + 2]];
          offset += arityByCode[code]!;
          registers.push(
            code === scalarOpCode.const
              ? constants[a]!
              : code === scalarOpCode.slot
                ? slots[a]!
                : applyCode(code, registers[a]!, registers[b]!, registers[c]!),
          );
        }
        return registers;
      };
    },
    build: () => ({
      ops: new Uint8Array(ops),
      args: new Uint32Array(args),
      constants: new Float64Array(constants),
    }),
  };
}

/** Offsets into `args` of each instruction's first argument. */
export function argumentOffsets(program: ScalarProgram): Uint32Array {
  const offsets = new Uint32Array(program.ops.length);
  let offset = 0;
  for (const [index, code] of program.ops.entries()) {
    offsets[index] = offset;
    offset += arityByCode[code] ?? 0;
  }
  return offsets;
}

/**
 * The caps on what a scalar program holds (parametric § 9, ruling O12 a): instructions, constants and guards. A
 * program over one is `PROGRAM_TOO_LARGE`, and a producer demotes its parameters with `program-too-large`. The
 * artifact validator owns the caps on outputs and section bytes.
 * @public
 */
export const scalarProgramLimits = Object.freeze({
  instructions: 262_144,
  constants: 1_048_576,
  guards: 262_144,
} as const);

/**
 * The problems of a program, empty when it is well formed: it is within `scalarProgramLimits`
 * (`PROGRAM_TOO_LARGE`), every opcode is in instruction set version 0, `args` holds exactly the arguments the
 * opcodes read, every register argument names an earlier instruction, every constant index is in the pool and every
 * slot index is below `slots` (`PROGRAM_INVALID`).
 * @param program - The program to check.
 * @param slots - How many slots the program may read.
 * @returns One issue for each problem, at most 20.
 * @public
 */
export function validateScalarProgram(program: ScalarProgram, slots: number): ScalarIssue[] {
  const tooLarge: ScalarIssue[] = [];
  if (program.ops.length > scalarProgramLimits.instructions) {
    tooLarge.push({
      code: 'PROGRAM_TOO_LARGE',
      message: `The program has ${String(program.ops.length)} instructions; the limit is ${String(scalarProgramLimits.instructions)}.`,
    });
  }
  if (program.constants.length > scalarProgramLimits.constants) {
    tooLarge.push({
      code: 'PROGRAM_TOO_LARGE',
      message: `The program has ${String(program.constants.length)} constants; the limit is ${String(scalarProgramLimits.constants)}.`,
    });
  }
  if (tooLarge.length > 0) {
    return tooLarge;
  }
  const problems: ScalarIssue[] = [];
  const invalid = (instruction: number, message: string): void => {
    problems.push({ code: 'PROGRAM_INVALID', message, instruction });
  };
  let offset = 0;
  for (const [index, code] of program.ops.entries()) {
    if (problems.length >= 20) {
      break;
    }
    const arity = arityByCode[code];
    if (arity === undefined) {
      invalid(
        index,
        `Instruction ${String(index)} has opcode ${String(code)}, which is not in instruction set version 0.`,
      );
      break;
    }
    const first = program.args[offset];
    if (offset + arity > program.args.length || first === undefined) {
      invalid(index, `Instruction ${String(index)} reads past the end of args.`);
      break;
    }
    if (code === scalarOpCode.const && first >= program.constants.length) {
      invalid(
        index,
        `Instruction ${String(index)} reads constant ${String(first)} of ${String(program.constants.length)}.`,
      );
    } else if (code === scalarOpCode.slot && first >= slots) {
      invalid(index, `Instruction ${String(index)} reads slot ${String(first)} of ${String(slots)}.`);
    } else if (code !== scalarOpCode.const && code !== scalarOpCode.slot) {
      for (let k = 0; k < arity; k += 1) {
        const register = program.args[offset + k]!;
        if (register >= index) {
          invalid(
            index,
            `Instruction ${String(index)} reads register ${String(register)}, which is not written before it.`,
          );
        }
      }
    }
    offset += arity;
  }
  if (problems.length === 0 && offset !== program.args.length) {
    problems.push({
      code: 'PROGRAM_INVALID',
      message: `args holds ${String(program.args.length)} entries; the opcodes read ${String(offset)}.`,
    });
  }
  return problems.slice(0, 20);
}

/**
 * What `optimizeScalarProgram` returns: the smaller program, and the new register of every old one (`-1` when the
 * instruction feeds no root and was removed).
 * @public
 */
export type ScalarProgramOptimization = Readonly<{
  program: ScalarProgram;
  registers: Int32Array;
}>;

/**
 * Input of `optimizeScalarProgram`.
 * @public
 */
export type ScalarProgramOptimizeInput = Readonly<{
  program: ScalarProgram;
  /** The registers the host reads: outputs and guards. Every instruction that feeds none of them is removed. */
  roots: readonly number[];
}>;

/**
 * Rebuild a program through the builder (common-subexpression elimination, constant folding, exact identities) and
 * remove every instruction that feeds no root. Evaluation of every root is unchanged, bit for bit.
 * @param input - The program and its roots.
 * @returns The optimized program and the register map.
 * @public
 */
export function optimizeScalarProgram(input: ScalarProgramOptimizeInput): ScalarProgramOptimization {
  const { program, roots } = input;
  const offsets = argumentOffsets(program);
  const count = program.ops.length;
  const live = new Uint8Array(count);
  for (const root of roots) {
    if (root >= count) {
      throw new RangeError(`Root register ${String(root)} is not in a program of ${String(count)} instructions.`);
    }
    live[root] = 1;
  }
  for (let index = count - 1; index >= 0; index -= 1) {
    const code = program.ops[index]!;
    if (live[index] === 0 || code === scalarOpCode.const || code === scalarOpCode.slot) {
      continue;
    }
    for (let k = 0; k < arityByCode[code]!; k += 1) {
      live[program.args[offsets[index]! + k]!] = 1;
    }
  }
  const builder = createScalarProgramBuilder();
  const rebuilt = new Int32Array(count).fill(-1);
  for (let index = 0; index < count; index += 1) {
    if (live[index] === 0) {
      continue;
    }
    const code = program.ops[index]!;
    const offset = offsets[index]!;
    if (code === scalarOpCode.const) {
      rebuilt[index] = builder.constant(program.constants[program.args[offset]!]!);
    } else if (code === scalarOpCode.slot) {
      rebuilt[index] = builder.slot(program.args[offset]!);
    } else {
      const operands = Array.from({ length: arityByCode[code]! }, (_, k) => rebuilt[program.args[offset + k]!]!);
      rebuilt[index] = builder.emit(scalarOps[code] as ScalarRegisterOp, operands);
    }
  }
  // Folding can leave instructions that only fed a folded one: a second sweep removes them.
  const intermediate = builder.build();
  const rootsAfter = roots.map((root) => rebuilt[root]!);
  const steps = pruneScalarProgramSteps({ program: intermediate, roots: rootsAfter });
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  const swept = step.value;
  return {
    program: swept.program,
    registers: Int32Array.from(rebuilt, (register) => (register < 0 ? -1 : swept.registers[register]!)),
  };
}

/** Instructions between yields. */
const stepChunk = 4096;

/**
 * Remove the instructions that feed no root and keep the rest in order, in steps: it yields every few thousand
 * instructions and the last `next()` returns the result. A program as the builder built it has nothing else to
 * optimize, so for one this is `optimizeScalarProgram` without its rebuild.
 * @param input - The program and its roots.
 * @returns The steps; the last one gives the smaller program and the register map.
 * @public
 */
export function* pruneScalarProgramSteps({
  program,
  roots,
}: ScalarProgramOptimizeInput): Generator<undefined, ScalarProgramOptimization> {
  const count = program.ops.length;
  const live = new Uint8Array(count);
  for (const root of roots) {
    live[root] = 1;
  }
  let offset = program.args.length;
  for (let index = count - 1; index >= 0; index -= 1) {
    const code = program.ops[index]!;
    const arity = arityByCode[code]!;
    offset -= arity;
    if (live[index] === 1 && code !== scalarOpCode.const && code !== scalarOpCode.slot) {
      for (let k = 0; k < arity; k += 1) {
        live[program.args[offset + k]!] = 1;
      }
    }
    if (index % stepChunk === 0) {
      yield;
    }
  }
  const registers = new Int32Array(count).fill(-1);
  const ops: number[] = [];
  const args: number[] = [];
  const constants: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const code = program.ops[index]!;
    const arity = arityByCode[code]!;
    if (live[index] === 1) {
      registers[index] = ops.length;
      ops.push(code);
      if (code === scalarOpCode.const) {
        args.push(constants.length);
        constants.push(program.constants[program.args[offset]!]!);
      } else if (code === scalarOpCode.slot) {
        args.push(program.args[offset]!);
      } else {
        for (let k = 0; k < arity; k += 1) {
          args.push(registers[program.args[offset + k]!]!);
        }
      }
    }
    offset += arity;
    if (index % stepChunk === 0) {
      yield;
    }
  }
  return {
    program: {
      ops: new Uint8Array(ops),
      args: new Uint32Array(args),
      constants: new Float64Array(constants),
    },
    registers,
  };
}

/**
 * The slots each register reads, as a bit mask over slot indices, in steps: it yields every few thousand instructions.
 * @param program - The program.
 * @returns The steps; the last one gives one mask for each register.
 * @public
 */
export function* scalarSlotMaskSteps(program: ScalarProgram): Generator<undefined, bigint[]> {
  const masks: bigint[] = [];
  let offset = 0;
  for (const code of program.ops) {
    const arity = arityByCode[code]!;
    let mask = 0n;
    if (code === scalarOpCode.slot) {
      mask = 1n << BigInt(program.args[offset]!);
    } else if (code !== scalarOpCode.const) {
      for (let k = 0; k < arity; k += 1) {
        const from = masks[program.args[offset + k]!]!;
        // Most operands add nothing: no new number is made for them.
        mask = mask === from ? mask : mask | from;
      }
    }
    masks.push(mask);
    offset += arity;
    if (masks.length % stepChunk === 0) {
      yield;
    }
  }
  return masks;
}

/**
 * The instruction name of each instruction, for people and tests.
 * @param program - The program.
 * @returns One name per instruction.
 * @public
 */
export function scalarProgramOps(program: ScalarProgram): ScalarOp[] {
  return Array.from(program.ops, (code) => scalarOps[code]!);
}
