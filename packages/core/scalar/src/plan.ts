import type { ScalarGuardSource, ScalarPreviewSubject, ScalarReason, ScalarSlot } from '#contract.js';
import { createScalarEvaluator } from '#evaluate.js';
import type { ScalarEvaluator } from '#evaluate.js';
import { passesScalarGuard } from '#guard.js';

/**
 * Why a preview step needs the kernel.
 * - `structural`: the pointer has no live slot; `reason` says why.
 * - `value`: the value cannot be written to the slot (unit-bearing text, a non-finite number, a fraction for a whole
 *   slot, the wrong type).
 * - `guard`: guard `guard` failed after evaluation.
 * - `non-finite`: output `output` evaluated to `NaN` or an infinity.
 * @public
 */
export type ScalarKernelCause =
  | Readonly<{ cause: 'structural'; pointer: string; reason: ScalarReason }>
  | Readonly<{ cause: 'value'; pointer: string }>
  | Readonly<{
      cause: 'guard';
      guard: number;
      name: string;
      source: ScalarGuardSource;
    }>
  | Readonly<{ cause: 'non-finite'; output: number }>;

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
type Prepared = Readonly<{ evaluator: ScalarEvaluator; outputSlots: Uint8Array<ArrayBuffer> }>;

const prepared = new WeakMap<ScalarPreviewSubject, Prepared>();

/**
 * The slot value for a parameter value, or `undefined` when the slot cannot hold it.
 * @param slot - The slot.
 * @param value - The parameter value at the slot's pointer, in its declared unit.
 * @returns The slot value.
 * @public
 */
export function scalarSlotValue(slot: ScalarSlot, value: unknown): number | undefined {
  let entry: unknown = value;
  if (slot.component) {
    if (!Array.isArray(value) || value.length !== slot.component.count) {
      return undefined;
    }
    entry = value.every((item) => typeof item === 'number' && Number.isFinite(item))
      ? (value[slot.component.index] as unknown)
      : undefined;
  }
  const domain = slot.domain ?? 'real';
  if (domain === 'boolean') {
    if (typeof entry !== 'boolean') {
      return undefined;
    }
    return entry ? 1 : 0;
  }
  if (typeof entry !== 'number' || !Number.isFinite(entry)) {
    return undefined;
  }
  const scaled = entry * slot.scale;
  if (!Number.isFinite(scaled)) {
    return undefined;
  }
  if (domain === 'real') {
    return scaled;
  }
  return Number.isInteger(scaled) && (domain === 'integer' || scaled >= 0) ? scaled : undefined;
}

/**
 * Plan one preview step (generalises the field program's `planFieldPreview`). `changed` holds the parameters that
 * differ from the subject's base, keyed by JSON pointer, in each parameter's declared unit. The answer is the program
 * lane when every changed pointer has a `pose` or `exact` slot that can hold its value and, after the program is
 * evaluated in 64-bit floats, every guard is above its margin and every output is finite; the anchors lane when some
 * changed slot is `first-order` under the same conditions; the kernel lane otherwise. Unit-bearing text always takes
 * the kernel lane, so units are converted in one place.
 *
 * Pure in its result. The evaluator behind it is cached per subject and runs only the instructions that depend on a
 * slot that moved since its previous call, so call it with one subject object for the life of a structure.
 * @param subject - The artifact's slots, program, outputs and guards.
 * @param changed - The changed parameters by JSON pointer.
 * @returns The lane and what the host writes.
 * @public
 */
export function planPreview(
  subject: ScalarPreviewSubject,
  changed: Readonly<Record<string, unknown>>,
): ScalarPreviewPlan {
  const slots = Float64Array.from(subject.slots, (slot) => slot.base);
  const causes: ScalarKernelCause[] = [];
  const approximate: string[] = [];
  for (const [pointer, value] of Object.entries(changed)) {
    const bound = subject.slots.flatMap((slot, index) => (slot.pointer === pointer ? [{ slot, index }] : []));
    if (bound.length === 0) {
      const known = subject.structural?.find((entry) => entry.pointer === pointer);
      causes.push({
        cause: 'structural',
        pointer,
        reason: known?.reason ?? 'no-trace',
      });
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
      if (!passesScalarGuard(registers[guard.reg] ?? Number.NaN, guard.margin)) {
        causes.push({
          cause: 'guard',
          guard: index,
          name: guard.name,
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
  }
  if (causes.length > 0) {
    return { lane: 'kernel', causes };
  }
  return approximate.length > 0
    ? { lane: 'anchors', slots, outputs, moved, approximate }
    : { lane: 'program', slots, outputs, moved };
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
    entry = { evaluator, outputSlots };
    prepared.set(subject, entry);
  }
  return entry;
}
