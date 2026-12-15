/**
 * The pack build's check (part-alignment audit A4): each entry's model, in its own KiCad frame, must sit on its own
 * footprint's copper, its leads through the footprint's drills and its contacts on its pads. `build-kicad-pack.ts`
 * fails on an entry that does not, and a unit test runs it over every shipped entry. A `kicad:` part is placed in this
 * frame and a fitted part from it, so an entry that passes here can only be misplaced by its placement.
 *
 * Not part of the published bundles: only the pack build and the tests import it.
 */

import type { Document } from '@gltf-transform/core';

import { measureAlignment, partCopper } from '#engine/alignment.js';
import type { BoardMesh, Mount, PartAlignment } from '#engine/alignment.js';

/** A 1.6 mm board's top surface, which a model in KiCad's frame stands on. */
const top: Mount = { surface: 0.8, inward: -1, thickness: 1.6 };

/**
 * A pack GLB's triangles on a board's top surface: KiCad's frame is Z-up millimetres with the footprint origin at the
 * origin, so the board frame is the model frame lifted to the surface.
 *
 * @param document - The entry's GLB.
 * @returns The mesh in the board frame.
 */
export const packModelMesh = (document: Document): BoardMesh => {
  const positions: number[] = [];
  const triangles: number[] = [];
  for (const node of document.getRoot().listNodes()) {
    const m = node.getWorldMatrix();
    for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
      const position = primitive.getAttribute('POSITION');
      const array = position?.getArray();
      if (!position || !array) {
        continue;
      }
      const base = positions.length / 3;
      for (let index = 0; index < position.getCount(); index++) {
        const [x, y, z] = [array[index * 3]!, array[index * 3 + 1]!, array[index * 3 + 2]!];
        positions.push(
          m[0] * x + m[4] * y + m[8] * z + m[12],
          m[1] * x + m[5] * y + m[9] * z + m[13],
          m[2] * x + m[6] * y + m[10] * z + m[14] + top.surface,
        );
      }
      const indices = primitive.getIndices()?.getArray();
      const total = indices ? indices.length : position.getCount();
      for (let index = 0; index < total; index++) {
        triangles.push(base + (indices ? indices[index]! : index));
      }
    }
  }
  return { positions, triangles };
};

/**
 * How a pack entry's model sits on its own footprint, in the model's frame.
 *
 * @param footprint - The entry's footprint circuit JSON.
 * @param document - The entry's GLB.
 * @returns The alignment; an entry passes when it is judged and aligned ({@link packEntryFailure}).
 */
export const packEntryAlignment = (footprint: readonly unknown[], document: Document): PartAlignment => {
  const copper = partCopper(
    footprint.filter(
      (element): element is { type: string } & Record<string, unknown> =>
        typeof element === 'object' && element !== null && typeof (element as { type?: unknown }).type === 'string',
    ),
  );
  return copper
    ? measureAlignment(packModelMesh(document), copper, top)
    : { rule: 'unjudged', reason: 'unread-copper' };
};

/**
 * Why a pack entry fails the build's check, or `undefined` when its model sits on its footprint.
 *
 * @param name - The entry's KiCad name.
 * @param footprint - The entry's footprint circuit JSON.
 * @param document - The entry's GLB.
 * @returns A line naming the entry and its measurement, or `undefined`.
 */
export const packEntryFailure = (
  name: string,
  footprint: readonly unknown[],
  document: Document,
): string | undefined => {
  const alignment = packEntryAlignment(footprint, document);
  if (alignment.rule === 'unjudged') {
    return `${name}: not judged (${alignment.reason})`;
  }
  return alignment.aligned ? undefined : `${name}: ${alignment.rule} residual ${alignment.residual} mm`;
};
