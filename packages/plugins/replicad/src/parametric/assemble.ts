/**
 * The parametric artifact of a Replicad build (`tau.parametric/0`, charter W33): the build's face table with the
 * slots, the word program, the outputs and the guards its trace and the lift found.
 *
 * Parameters never fail a build. A trace that did not run leaves capability `table` with its reason. An answered trace
 * is lifted and joined with the tracer's pose program (`traced`); when the lift or the writer refuses, the pose program
 * alone is kept, and without one the artifact is `anchors`, every live parameter `first-order` with the reason.
 *
 * @internal
 */
import { unsoundSlots, writeParametricArtifact, writeParametricArtifactSteps } from '@taucad/brep-table-core';
import type { ArtifactOutput, FaceTable, ParametricInput, TracedArtifact } from '@taucad/brep-table-core';
import { liftSteps } from '@taucad/brep-lift-core';
import type { Shadows } from '@taucad/brep-lift-core';
import { demoteSlots } from '@taucad/brep-lift-core/check';
import { liftInterpreter } from '@taucad/brep-lift-core/rules';
import {
  createScalarProgramBuilder,
  evaluateScalarProgram,
  remapScalarNames,
  scalarOpArity,
  scalarOps,
  scalarProgramLimits,
} from '@taucad/scalar-core';
import type {
  ScalarGuard,
  ScalarName,
  ScalarProgram,
  ScalarProgramBuilder,
  ScalarReason,
  ScalarRegisterOp,
  ScalarSlot,
} from '@taucad/scalar-core';
import { replicadLiftRules } from '#parametric/lift-operations.js';
import type { Steps } from '#parametric/steps.js';
import type { ReplicadPoseProgram, ReplicadTrace } from '#tracer/trace.js';

/** A table with what the lift reads beside it. @internal */
export type ParametricTable = Readonly<{
  /** The `TFT1` table. */
  content: Uint8Array<ArrayBuffer>;
  /** Its 64-bit words, one entry a part. */
  shadows: Shadows;
  parameterMaps: ReadonlyArray<Uint8Array<ArrayBuffer> | undefined>;
}>;

/** The table as the request read it: once, for everything the assembly does. @internal */
export type ReadTable = ParametricTable & Readonly<{ read: FaceTable }>;

/** What the assembly reads. @internal */
export type AssembleInput = Readonly<{
  table: ReadTable;
  trace: ReplicadTrace;
  /** The table instance of each shape `main` returned, in order; -1 for one the table does not hold. */
  instances: readonly number[];
  kernelVersion: string;
  /** Parameters a comparison at commit demoted for a structure. */
  demoted: (structure: string) => ReadonlySet<string>;
}>;

/** The program half of a traced artifact, as the comparison at commit keeps it. @internal */
export type AssembledProgram = Pick<
  TracedArtifact,
  'slots' | 'structural' | 'program' | 'outputs' | 'guards' | 'names' | 'checked' | 'solves' | 'notLifted'
>;

/** The artifact's bytes, and its program when it has one. @internal */
export type AssembledArtifact = Readonly<{
  content: Uint8Array<ArrayBuffer>;
  table: FaceTable;
  capability: 'table' | 'anchors' | 'traced';
  traced?: AssembledProgram;
  /**
   * Whether the bytes depend on the build's source, parameters and versions only. A demotion is knowledge of the
   * session, and a trace that was refused or a lift that threw may answer the next time, so none of them is kept.
   */
  reusable: boolean;
}>;

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] as const;

/** Instructions appended between yields. */
const appendChunk = 1024;

/**
 * Append a program to a builder.
 * @param builder - The builder.
 * @param program - The program to append.
 * @param slotOf - The joined program's slot for each of its slots.
 * @returns The joined register of each of its registers.
 */
function* append(
  builder: ScalarProgramBuilder,
  program: ScalarProgram,
  slotOf: (slot: number) => number,
): Steps<number[]> {
  const registers: number[] = [];
  let cursor = 0;
  for (const code of program.ops) {
    if (registers.length % appendChunk === appendChunk - 1) {
      yield;
    }
    const op = scalarOps[code]!;
    const args = program.args.subarray(cursor, cursor + scalarOpArity[op]);
    cursor += args.length;
    if (op === 'const') {
      registers.push(builder.constant(program.constants[args[0]!]!));
    } else if (op === 'slot') {
      registers.push(builder.slot(slotOf(args[0]!)));
    } else {
      registers.push(
        builder.emit(
          op as ScalarRegisterOp,
          Array.from(args, (register) => registers[register]!),
        ),
      );
    }
  }
  return registers;
}

/** Slots in the order the artifact writes them, and the pose program over them. */
type PoseInput = Readonly<{ pose: ReplicadPoseProgram; slots: readonly ScalarSlot[]; instances: readonly number[] }>;

/**
 * The script guards of a pose program in the joined one. As in the lift, a test the base holds at zero is one that
 * equality keeps, and a guard fails at zero: the least double keeps it above.
 */
const heldGuards = (
  builder: ScalarProgramBuilder,
  { program, guards }: ReplicadPoseProgram,
  { placed, order, base }: Readonly<{ placed: readonly number[]; order: readonly number[]; base: readonly number[] }>,
): ScalarGuard[] => {
  const registers = evaluateScalarProgram(program, base);
  return guards.map((guard) => {
    const reg = placed[guard.reg]!;
    return {
      ...guard,
      reg: registers[guard.reg] === 0 ? builder.emit('add', [reg, builder.constant(Number.MIN_VALUE)]) : reg,
      slots: guard.slots.map((slot) => order[slot]!).toSorted((a, b) => a - b),
    };
  });
};

type NamedProgram = Readonly<{ registers: readonly number[]; names: readonly ScalarName[] }>;

/**
 * The names of two programs in the joined one. A number that one of them is given and the other computes is rounded there:
 * it has no name.
 */
const joinedNames = (...programs: readonly [NamedProgram, NamedProgram]): ScalarName[] => {
  const moved = programs.map(({ registers, names }) => ({
    all: new Set(registers),
    names: remapScalarNames(names, registers),
  }));
  const given = moved.map(({ names }) => new Set(names.flatMap((name) => (name.name === 'given' ? [name.reg] : []))));
  return moved.flatMap(({ names }, index) =>
    names.filter((name) => {
      const other = 1 - index;
      if (name.name !== 'given' || !moved[other]!.all.has(name.reg)) {
        return true;
      }
      return index === 0 && given[other]!.has(name.reg);
    }),
  );
};

/** Join the pose program to a lifted one (or to nothing). */
function* withPose(
  { pose, slots, instances }: PoseInput,
  lifted?: AssembledProgram,
): Steps<Pick<AssembledProgram, 'program' | 'outputs' | 'guards' | 'names' | 'checked'>> {
  const builder = createScalarProgramBuilder();
  const kept = lifted ? yield* append(builder, lifted.program, (slot) => slot) : [];
  const order = pose.slots.map((pointer) => slots.findIndex((slot) => slot.pointer === pointer));
  const placed = yield* append(builder, pose.program, (slot) => order[slot]!);
  yield;
  // The lift writes the script's guards; without it the pose program's own copies hold them.
  const guards = lifted
    ? lifted.guards.map((guard) => ({ ...guard, reg: kept[guard.reg]! }))
    : heldGuards(builder, pose, { placed, order, base: order.map((slot) => slots[slot]!.base) });
  const program = builder.build();
  const posed: ArtifactOutput[] = pose.outputs.map(({ reg, instance, component }) => ({
    reg: placed[reg]!,
    instance: instances[instance]!,
    component,
  }));
  const registers = evaluateScalarProgram(
    program,
    slots.map(({ base }) => base),
  );
  const poseError = Math.max(
    0,
    ...posed.map(({ reg, component }) => Math.abs(registers[reg]! - identity[component ?? 0]!)),
  );
  const outputs = [...(lifted?.outputs ?? []).map((output) => ({ ...output, reg: kept[output.reg]! })), ...posed];
  return {
    program,
    outputs,
    guards,
    names: joinedNames({ registers: kept, names: lifted?.names ?? [] }, { registers: placed, names: pose.names }),
    checked: {
      base: { maxWordError: Math.max(lifted?.checked.base.maxWordError ?? 0, poseError), words: outputs.length },
    },
  };
}

const lowered = (slot: ScalarSlot, reason: ScalarReason, detail: string): ScalarSlot =>
  slot.level === 'structural' ? slot : { ...slot, level: 'first-order', reason, detail };

/** The levels where the lift does not answer for a test of evaluated geometry that the trace left to it. */
const answered = (slots: readonly ScalarSlot[], held: ReadonlySet<string>): ScalarSlot[] =>
  slots.map((slot) =>
    held.has(slot.pointer) && slot.level !== 'exact' && (slot.level !== 'structural' || slot.reason === 'at-base')
      ? {
          ...slot,
          level: 'structural',
          reason: 'geometry-read',
          detail: 'a value read from evaluated geometry reaches an operation or a test',
        }
      : slot,
  );

type Refusal = Readonly<{ reason: ScalarReason; detail: string }>;

/**
 * Trim curves of a table the lift is asked about at most: the largest count whose assembly was measured under one
 * second. The densest example, `staircase`, built with more steps and assembled in a fresh process (median of five):
 * 6,132 curves 0.65 s, 7,332 curves 0.76 s, 8,132 curves 0.92 s, 8,932 curves 1.12 s. A count, never a clock: the bytes
 * of an artifact depend on the build alone.
 */
const curveLimit = 8192;
const curveWords = 8;

/**
 * The levels after the step check has read the base table: a step that it would refuse there is not a drag to offer.
 * Where two faces lie over each other the base itself is not sound, so `at-base` goes as well; a step that is
 * only too large to check takes nothing back from it, for no drag is drawn from that reason.
 */
const sound = (table: FaceTable, program: Omit<AssembledProgram, 'structural'>): readonly ScalarSlot[] => {
  const unsound = unsoundSlots({ table, ...program });
  return program.slots.map((slot) => {
    const test = unsound.find(({ pointers }) => pointers.includes(slot.pointer))?.test;
    const isClaimed =
      slot.level === 'exact' || slot.level === 'pose' || (test === 'overlap' && slot.reason === 'at-base');
    if (test === undefined || !isClaimed) {
      return slot;
    }
    const [reason, detail] =
      test === 'limit'
        ? (['program-too-large', 'the faces it moves are too many to check at every step'] as const)
        : (['check-failed', 'two faces of the base lie over each other'] as const);
    return { ...slot, level: slot.level === 'structural' ? 'structural' : 'first-order', reason, detail };
  });
};

type TableInput = Readonly<{
  table: ReadTable;
  trace: Pick<ReplicadTrace, 'slots' | 'structural'> | undefined;
  kernelVersion: string;
}>;

/** What every artifact of a build carries, whatever its capability. */
const commonOf = ({ table, trace, kernelVersion }: TableInput) =>
  ({
    format: 'tau.parametric/0',
    producer: { kernel: 'replicad', kernelVersion, tracer: 'replicad-trace/1', lift: 'brep-lift/1' },
    table: table.read,
    slots: trace?.slots ?? [],
    structural: trace?.structural ?? [],
  }) as const;

/**
 * The artifact of a build that has no program: its table, and why no parameter is live.
 * @param input - The table and the parameters' levels, all structural.
 * @returns The bytes, of capability `table`.
 * @throws {Error} When the writer refuses them: never a bare table in an artifact's place.
 * @internal
 */
export const writeTableArtifact = (input: TableInput): Uint8Array<ArrayBuffer> => {
  const written = writeParametricArtifact({ ...commonOf(input), capability: 'table' }, { trusted: true });
  if (!written.ok) {
    throw new Error(`No parametric artifact could be written: ${written.issues[0].message}`);
  }
  return written.value;
};

/** Why lifting this build could give nothing, or undefined when it may. */
const notWorthLifting = (trace: ReplicadTrace, shadows: Shadows): Refusal | undefined => {
  const { stream, slots } = trace;
  if (!slots.some(({ level }) => level === 'first-order')) {
    return { reason: 'no-rule', detail: 'no parameter reaches geometry' };
  }
  const solid = stream?.operations.findIndex(({ op }) => op === 'Sketch.extrude' || op === 'Sketch.revolve') ?? -1;
  const unknown = stream?.operations.find(({ op }) => !replicadLiftRules.has(op));
  // After an operation without a rule the lift models nothing: without a solid before it there is no surface to match.
  if (unknown && (solid === -1 || stream!.operations.indexOf(unknown) < solid)) {
    return { reason: 'no-rule', detail: unknown.op };
  }
  const curves = shadows.reduce((sum, part) => sum + part.curves.length / curveWords, 0);
  return curves > curveLimit
    ? { reason: 'program-too-large', detail: `${String(curves)} trim curves, over the lift's ${String(curveLimit)}` }
    : undefined;
};

type Limit = NonNullable<ReplicadTrace['stream']>['limits'][number];

/** A slot no better than a limit allows. */
const under = (slot: ScalarSlot, { level, reason, detail }: Limit): ScalarSlot => {
  // `unused-at-base` says only that no operation read the parameter; a limit says where its value went. `at-base` says
  // that the program is right at the base, which a limit takes back.
  const isOpen = slot.reason === 'at-base' || (slot.reason === 'unused-at-base' && level === 'structural');
  if (!isOpen && (slot.level === level || slot.level === 'structural')) {
    return slot;
  }
  return { ...slot, level: slot.level === 'structural' ? 'structural' : level, reason, detail };
};

/** The levels the stream's limits and the commit's demotions leave. */
const limited = (slots: readonly ScalarSlot[], limits: readonly Limit[], demoted: ReadonlySet<string>): ScalarSlot[] =>
  demoteSlots(
    slots.map((slot) => {
      const own = limits.filter(({ pointer }) => pointer === slot.pointer);
      const [limit] = own
        .filter(({ isBeside }) => !isBeside)
        .toSorted((a, b) => Number(b.level === 'structural') - Number(a.level === 'structural'));
      const next = limit ? under(slot, limit) : slot;
      const beside = own.find(({ isBeside }) => isBeside);
      if (!beside) {
        return next;
      }
      // The faces follow the parameter, and what is returned beside them does not.
      const isRight = next.level === 'exact' || next.level === 'pose' || next.reason === 'at-base';
      return isRight ? { ...next, level: 'structural', reason: 'at-base', detail: beside.detail } : under(next, beside);
    }),
    [...demoted],
  );

/**
 * Assemble the artifact of one build.
 * @param input - The table, the trace and what earlier commits demoted.
 * @returns The artifact, or undefined when no writer accepts it. It yields wherever it may be interrupted.
 * @internal
 */
export function* assembleParametricArtifact(input: AssembleInput): Steps<AssembledArtifact | undefined> {
  const { trace, instances } = input;
  const table = input.table.read;
  const common = commonOf(input);
  const demoted = input.demoted(table.header.structure);
  let reusable = demoted.size === 0 && trace.outcome === 'answered';
  const write = function* (artifact: ParametricInput, traced?: AssembledProgram): Steps<AssembledArtifact | undefined> {
    const written = yield* writeParametricArtifactSteps(artifact, { trusted: true });
    return written.ok
      ? { content: written.value, table, capability: artifact.capability, reusable, ...(traced ? { traced } : {}) }
      : undefined;
  };
  const { stream } = trace;
  if (stream === undefined) {
    return yield* write({ ...common, capability: 'table' });
  }

  const placeable =
    instances.length === trace.instances &&
    (trace.pose?.outputs.every(({ instance }) => (instances[instance] ?? -1) >= 0) ?? true);
  const pose = placeable ? trace.pose : undefined;
  let refusal: Refusal | undefined = placeable
    ? notWorthLifting(trace, input.table.shadows)
    : { reason: 'no-rule', detail: 'the table does not hold the shapes the trace returned' };

  /** Write a traced artifact, or note why it was refused. */
  const writeTraced = function* (program: Omit<AssembledProgram, 'structural'>): Steps<AssembledArtifact | undefined> {
    const slots = sound(table, program);
    yield;
    const traced = {
      ...program,
      slots: limited(slots, stream.limits, demoted),
      structural: common.structural,
    };
    const written = yield* write({ ...common, ...traced, capability: 'traced' }, traced);
    if (written === undefined) {
      refusal =
        program.program.ops.length > scalarProgramLimits.instructions
          ? { reason: 'program-too-large', detail: `${String(program.program.ops.length)} instructions` }
          : { reason: 'check-failed', detail: 'the program does not pass the artifact checks' };
    }
    return written;
  };

  if (refusal === undefined) {
    try {
      const { artifact } = yield* liftSteps({
        table,
        shadows: input.table.shadows,
        parameterMaps: input.table.parameterMaps,
        slots: trace.slots,
        structural: trace.structural,
        parameters: stream.parameters,
        operations: stream.operations,
        interpreter: liftInterpreter,
        rules: replicadLiftRules,
        guards: stream.guards,
      });
      // The lift reads a posed shape at its base placement, so a pose parameter is unused there by construction.
      const slots = answered(artifact.slots, stream.held).map((slot, index) => {
        const own = trace.slots[index]!;
        return own.level === 'pose' && (slot.level !== 'structural' || slot.reason === 'unused-at-base') ? own : slot;
      });
      const program = { ...artifact, slots };
      yield;
      const written = yield* writeTraced(
        pose ? { ...program, ...(yield* withPose({ pose, slots, instances }, program)) } : program,
      );
      if (written) {
        return written;
      }
    } catch (error) {
      reusable = false;
      refusal = {
        reason: 'no-rule',
        detail: `the lift failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  const { reason, detail } = refusal ?? { reason: 'no-rule', detail: 'the lift gave no program' };
  if (pose) {
    const slots = answered(trace.slots, stream.held).map((slot) =>
      slot.level === 'pose' ? slot : lowered(slot, reason, detail),
    );
    const written = yield* writeTraced({ slots, ...(yield* withPose({ pose, slots, instances })) });
    if (written) {
      return written;
    }
  }
  const slots = limited(
    answered(trace.slots, stream.held).map((slot) => lowered(slot, reason, detail)),
    stream.limits,
    demoted,
  );
  return yield* write({ ...common, slots, capability: 'anchors' });
}
