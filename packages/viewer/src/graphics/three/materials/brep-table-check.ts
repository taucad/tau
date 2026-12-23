/**
 * The host's check of a previewed program against the table that arrived, off the main thread (PA-5 § 1.2: a check over
 * 4 ms moves to a worker). It runs in the worker that loads large tables.
 */
import type { DemotionMask, TableCheck } from '@taucad/brep-lift-core/check';
import { brepTableWorkerClient } from '#graphics/three/materials/brep-table-worker-client.js';

/**
 * What the check compares.
 *
 * @public
 */
export type BrepTableCheckInput = Readonly<{
  /** The artifact whose program was previewed: a traced one's content. */
  previous: Uint8Array<ArrayBuffer>;
  /** The content that arrived, a plain table or an artifact. */
  arrived: Uint8Array<ArrayBuffer>;
  /** The mask the program was planned with; `{}` for none. */
  demotions: DemotionMask;
  /** Every parameter whose value differs from the previous artifact's base, by JSON pointer. */
  changed: Readonly<Record<string, unknown>>;
}>;

/**
 * `checkArrivedTable` of `@taucad/brep-lift-core/check`, from the two artifacts' contents and in the table worker. Where
 * no worker can start it runs on the page, whose code it loads then.
 *
 * @param input - The two contents, the mask and the changed parameters.
 * @returns What the check found: give it to `addDemotions`. Rejects when a content does not read.
 * @public
 *
 * @example <caption>When a table arrives after a drag</caption>
 * ```typescript
 * import { addDemotions } from '@taucad/brep-lift-core/check';
 * import type { DemotionMask } from '@taucad/brep-lift-core/check';
 * import { checkArrivedBrepTable } from '@taucad/viewer/graphics/three/materials/brep-table-check';
 *
 * declare const previous: Uint8Array<ArrayBuffer>;
 * declare const arrived: Uint8Array<ArrayBuffer>;
 * declare const demotions: DemotionMask;
 *
 * const check = await checkArrivedBrepTable({ previous, arrived, demotions, changed: { '/width': 45 } });
 * const next = addDemotions(demotions, check);
 * ```
 */
export const checkArrivedBrepTable = async (input: BrepTableCheckInput): Promise<TableCheck> => {
  const check = await brepTableWorkerClient.check(input);
  if (check !== undefined) {
    return check;
  }
  const { checkBrepTableBytes } = await import('#graphics/three/materials/brep-table-check-bytes.js');
  return checkBrepTableBytes(input);
};
