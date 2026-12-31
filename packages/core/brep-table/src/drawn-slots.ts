/**
 * What the check of a drawn step says of a program before anyone drags: run once on the base table, when a kernel
 * assembles the artifact.
 */

import { createScalarEvaluator } from '@taucad/scalar-core';

import { facesOfOutputs } from '#apply.js';
import type { TracedArtifact } from '#artifact.js';
import { createDrawnCheck } from '#drawn-check.js';
import type { FaceTable } from '#table.js';

/**
 * What {@link unsoundSlots} reads of an artifact.
 *
 * @public
 */
export type DrawnProgram = Readonly<{ table: FaceTable }> & Pick<TracedArtifact, 'program' | 'slots' | 'outputs'>;

/**
 * The parameters that no program may draw.
 *
 * @public
 */
export type UnsoundSlots = Readonly<{
  /** `overlap`: two faces lie over each other at the base. `limit`: the program writes more than a step can check. */
  test: 'overlap' | 'limit';
  /** The pointers of the slots. */
  pointers: readonly string[];
}>;

/**
 * Runs the check of a drawn step on the base table. Where two faces already lie over each other, the kernel's own table
 * is not sound there, and every parameter that reaches either face is refused; a crossed outline or a misplaced hole of
 * the base is only not held against a step. Where one step could write more than can be checked in its time, every
 * parameter that writes a face is refused.
 *
 * @param artifact - The table with its own words, and the program that would be drawn on it.
 * @returns The slots to refuse, or undefined when there is none.
 * @public
 */
export function unsoundSlots({ table, program, slots, outputs }: DrawnProgram): UnsoundSlots | undefined {
  const faces = facesOfOutputs(table, outputs);
  if (faces.every((list) => list.length === 0)) {
    return undefined;
  }
  const { base, findingOf } = createDrawnCheck(table);
  const evaluator = createScalarEvaluator({ program, slots: slots.map((slot) => slot.base) });
  const pointersOf = (isReached: (part: number, face: number) => boolean): string[] => {
    const registers = outputs.flatMap(({ reg }, output) =>
      faces[output]!.some(([part, face]) => isReached(part, face)) ? [reg] : [],
    );
    return slots.flatMap((slot, index) =>
      registers.some((register) => evaluator.dependsOn(register, index)) ? [slot.pointer] : [],
    );
  };

  const written = new Map(faces.flat().map((face) => [face.join(','), face]));
  if (findingOf(table, [...written.values()])?.test === 'limit') {
    return { test: 'limit', pointers: pointersOf(() => true) };
  }
  const overlaid = new Set(
    base.flatMap(({ test, part, face, other }) =>
      test === 'overlap' ? [`${String(part)},${String(face)}`, `${String(part)},${String(other)}`] : [],
    ),
  );
  const pointers = overlaid.size === 0 ? [] : pointersOf((part, face) => overlaid.has(`${part},${face}`));
  return pointers.length === 0 ? undefined : { test: 'overlap', pointers };
}
