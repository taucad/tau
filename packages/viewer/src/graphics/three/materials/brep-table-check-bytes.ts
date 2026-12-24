/** The host's check of a program against an arrived table, from the bytes of both (PA-5 § 1.2). Runs in either thread. */
import { applyDemotions, checkArrivedTable } from '@taucad/brep-lift-core/check';
import type { TableCheck } from '@taucad/brep-lift-core/check';
import { readParametricArtifact } from '@taucad/brep-table-core';
import type { BrepTableCheckInput } from '#graphics/three/materials/brep-table-check.js';
import { readBrepTable } from '#graphics/three/materials/brep-table-pack.js';

/**
 * Reads both contents and runs `checkArrivedTable` on them.
 *
 * @param input - The two contents, the mask and the changed parameters.
 * @returns What the check found. Throws when a content is not what it should be.
 */
export const checkBrepTableBytes = ({ previous, arrived, demotions, changed }: BrepTableCheckInput): TableCheck => {
  const before = readParametricArtifact(previous);
  if (!before.ok || before.value.capability !== 'traced') {
    throw new TypeError(
      `the previous content holds no program: ${before.ok ? before.value.capability : before.issues[0].code}`,
    );
  }
  const after = readBrepTable(arrived);
  if ('refusal' in after) {
    throw new TypeError(`the arrived content is no table: ${after.refusal.detail}`);
  }
  return checkArrivedTable(applyDemotions(before.value, demotions), changed, after.table);
};
