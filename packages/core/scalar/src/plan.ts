import type { ScalarGuardSource, ScalarPreviewSubject, ScalarReason, ScalarSlot } from '#contract.js';
import { createScalarBounds } from '#bound.js';
import type { ScalarBounds } from '#bound.js';
import { createScalarEvaluator } from '#evaluate.js';
import type { ScalarEvaluator } from '#evaluate.js';
import { effectiveGuardMargin, passesScalarGuard } from '#guard.js';

/**
 * Why a preview step needs the kernel.
 * - `no-slot`: the pointer has no slot and is not listed in `structural`: a parameter outside the artifact's manifest
 *   or a producer defect, never a level the kernel reported.
 * - `structural`: the pointer's slot is `structural`, or the pointer is listed in `structural`; `reason` says why.
 * - `value`: the value cannot be written to the slot (unit-bearing text, a non-finite number, anything but a number).
 * - `guard`: guard `guard` failed after evaluation; `name` is the guard's when it has one.
 * - `non-finite`: output `output` evaluated to `NaN` or an infinity.
 * - `rounding`: what rounding may do to output `output`, or to the value of guard `guard`, is too much, or nothing bounds it
 *   (neither).
 * @public
 */
export type ScalarKernelCause =
  | Readonly<{ cause: 'no-slot'; pointer: string }>
  | Readonly<{ cause: 'structural'; pointer: string; reason: ScalarReason }>
  | Readonly<{ cause: 'value'; pointer: string }>
  | Readonly<{
      cause: 'guard';
      guard: number;
      name?: string;
      source: ScalarGuardSource;
    }>
  | Readonly<{ cause: 'non-finite'; output: number }>
  | Readonly<{ cause: 'rounding'; output?: number; guard?: number; name?: string }>;

/**
 * The most an output may be off by rounding: this share of its size, or of 1 where it is smaller, and never more than
 * `largestRounding`. The check at release allows an angle 1e-6.
 */
const roundingShare = 1e-6;
const largestRounding = 1e-5;

/**
 * What a host does for one preview step.
 * - `program`: write `outputs` (every output's value, in output order; `moved` lists those that differ from the base
 *   table's cone) and draw. `slots` holds every slot value.
 * - `anchors`: as `program` for the words the program has; `approximate` lists the `first-order` pointers whose other
 *   words come from consecutive kernel results.
 * - `kernel`: run the kernel; the result is a new artifact.
 * @public
 */
export type ScalarPreviewPlan =
  | Readonly<{
      lane: 'program';
      slots: Float64Array;
      outputs: Float64Array;
      moved: readonly number[];
    }>
  | Readonly<{
      lane: 'anchors';
      slots: Float64Array;
      outputs: Float64Array;
      moved: readonly number[];
      approximate: readonly string[];
    }>
  | Readonly<{ lane: 'kernel'; causes: readonly ScalarKernelCause[] }>;

/** A subject's evaluator, and for each output the slots its cone holds (output-major, one byte a slot). */
type Prepared = Readonly<{
  evaluator: ScalarEvaluator;
  /** Undefined where no name was written: nothing bounds the rounding of such a program. */
  rounding: ScalarBounds | undefined;
  outputSlots: Uint8Array<ArrayBuffer>;
}>;

const prepared = new WeakMap<ScalarPreviewSubject, Prepared>();

/**
 * The slot value for a parameter value (the value times the slot's `scale`), or `undefined` when the value is not a
 * finite number or the product is not finite.
 * @param slot - The slot.
 * @param value - The parameter value at the slot's pointer, in its declared unit.
 * @returns The slot value.
 * @public
 */
export function scalarSlotValue(slot: ScalarSlot, value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  const scaled = value * slot.scale;
  return Number.isFinite(scaled) ? scaled : undefined;
}

/**
 * Plan one preview step (generalises the field program's `planFieldPreview`). `changed` holds every parameter whose
 * value differs from the subject's base, not only the ones this step moved: the plan starts from the base, so a
 * parameter left out returns to its base value. It is keyed by JSON pointer, in each parameter's declared unit; a changed component of a
 * vector parameter is keyed by its own pointer (`/size/0`), as its slot is. The answer is the program lane when every
 * changed pointer has a `pose` or `exact` slot that can hold its value and, after the program is evaluated in 64-bit
 * floats, every guard is finite and above its margin (never less than its source's default), every output is
 * finite, and rounding can change neither by more than a step may be off (`specs/lean/Bound.lean`); the anchors lane when some
 * changed slot is `first-order` under the same conditions; the kernel lane otherwise. Unit-bearing text always takes
 * the kernel lane, so units are converted in one place.
 *
 * Pure in its result. The evaluator behind it is cached per subject and runs only the instructions that depend on a
 * slot that moved since its previous call, so call it with one subject object for the life of a structure.
 * @param subject - The artifact's slots, program, outputs and guards.
 * @param changed - Every parameter that differs from the base, by JSON pointer.
 * @returns The lane and what the host writes.
 * @throws {TypeError} When the subject has outputs but no program: a validated artifact never has, and zeroed outputs
 *   must not reach a host that would draw them.
 * @public
 */
export function planPreview(
  subject: ScalarPreviewSubject,
  changed: Readonly<Record<string, unknown>>,
): ScalarPreviewPlan {
  if (!subject.program && (subject.outputs?.length ?? 0) > 0) {
    throw new TypeError('A preview subject with outputs needs the program that computes them.');
  }
  const slots = Float64Array.from(subject.slots, (slot) => slot.base);
  const causes: ScalarKernelCause[] = [];
  const approximate: string[] = [];
  for (const [pointer, value] of Object.entries(changed)) {
    const bound = subject.slots.flatMap((slot, index) => (slot.pointer === pointer ? [{ slot, index }] : []));
    if (bound.length === 0) {
      const known = subject.structural?.find((entry) => entry.pointer === pointer);
      causes.push(known ? { cause: 'structural', pointer, reason: known.reason } : { cause: 'no-slot', pointer });
      continue;
    }
    const structural = bound.find(({ slot }) => slot.level === 'structural');
    if (structural) {
      causes.push({
        cause: 'structural',
        pointer,
        reason: structural.slot.reason,
      });
      continue;
    }
    const written = bound.map(({ slot, index }) => ({
      index,
      value: scalarSlotValue(slot, value),
    }));
    if (written.some((entry) => entry.value === undefined)) {
      causes.push({ cause: 'value', pointer });
      continue;
    }
    for (const entry of written) {
      slots[entry.index] = entry.value!;
    }
    if (bound.some(({ slot }) => slot.level === 'first-order')) {
      approximate.push(pointer);
    }
  }
  if (causes.length > 0) {
    return { lane: 'kernel', causes };
  }
  const outputs = new Float64Array(subject.outputs?.length ?? 0);
  const moved: number[] = [];
  if (subject.program) {
    const { evaluator, outputSlots } = prepare(subject);
    evaluator.evaluate(slots);
    const { registers } = evaluator;
    for (const [index, guard] of (subject.guards ?? []).entries()) {
      if (!passesScalarGuard(registers[guard.reg] ?? Number.NaN, effectiveGuardMargin(guard))) {
        causes.push({
          cause: 'guard',
          guard: index,
          ...(guard.name === undefined ? {} : { name: guard.name }),
          source: guard.source,
        });
      }
    }
    const slotCount = subject.slots.length;
    const movedSlots = subject.slots.flatMap((slot, index) => (Object.is(slot.base, slots[index]) ? [] : [index]));
    for (const [index, output] of (subject.outputs ?? []).entries()) {
      const value = registers[output.reg] ?? Number.NaN;
      outputs[index] = value;
      if (!Number.isFinite(value)) {
        causes.push({ cause: 'non-finite', output: index });
      }
      if (movedSlots.some((slot) => outputSlots[index * slotCount + slot] === 1)) {
        moved.push(index);
      }
    }
    if (causes.length === 0) {
      causes.push(...roundingCauses(subject, prepare(subject)));
    }
  }
  if (causes.length > 0) {
    return { lane: 'kernel', causes };
  }
  return approximate.length > 0
    ? { lane: 'anchors', slots, outputs, moved, approximate }
    : { lane: 'program', slots, outputs, moved };
}

/** Where rounding may move an output too far, or a guard of a rule or of the topology to zero: the first of each. */
function roundingCauses(subject: ScalarPreviewSubject, { evaluator, rounding }: Prepared): ScalarKernelCause[] {
  if (!rounding) {
    return [{ cause: 'rounding' }];
  }
  const { registers } = evaluator;
  const { bounds } = rounding;
  rounding.follow(registers);
  const causes: ScalarKernelCause[] = [];
  const guard = (subject.guards ?? []).findIndex(
    ({ reg, source }) => (source === 'rule' || source === 'topology') && !(registers[reg]! - bounds[reg]! > 0),
  );
  if (guard !== -1) {
    const { name } = subject.guards![guard]!;
    causes.push({ cause: 'rounding', guard, ...(name === undefined ? {} : { name }) });
  }
  const output = (subject.outputs ?? []).findIndex(
    ({ reg }) => !(bounds[reg]! <= Math.min(largestRounding, roundingShare * Math.max(1, Math.abs(registers[reg]!)))),
  );
  if (output !== -1) {
    causes.push({ cause: 'rounding', output });
  }
  return causes;
}

function prepare(subject: ScalarPreviewSubject): Prepared {
  let entry = prepared.get(subject);
  if (!entry) {
    const evaluator = createScalarEvaluator({
      program: subject.program!,
      slots: Float64Array.from(subject.slots, (slot) => slot.base),
    });
    const slotCount = subject.slots.length;
    const outputs = subject.outputs ?? [];
    const outputSlots = new Uint8Array(outputs.length * slotCount);
    for (const [index, output] of outputs.entries()) {
      for (let slot = 0; slot < slotCount; slot += 1) {
        outputSlots[index * slotCount + slot] = evaluator.dependsOn(output.reg, slot) ? 1 : 0;
      }
    }
    entry = {
      evaluator,
      rounding: subject.names && createScalarBounds(subject.program!, subject.names),
      outputSlots,
    };
    prepared.set(subject, entry);
  }
  return entry;
}
