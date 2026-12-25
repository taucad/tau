/**
 * `@taucad/brep-table-core/validated`: opens a table whose bytes were validated in another thread. It checks nothing, so
 * it is an entry of its own and not part of the package root: a table's bytes are validated once for each content, and
 * only a loader that knows where that happened may skip it. Everything else reads with `readFaceTable`.
 */

import { createFaceTable } from '#table.js';
import type { FaceTable } from '#table.js';

/**
 * What of a validated table crosses a thread boundary: a {@link FaceTable} holds functions, which do not.
 *
 * @public
 */
export type ValidatedFaceTable = Pick<FaceTable, 'bytes' | 'header' | 'bodyOffset'>;

/**
 * Opens a table that `readFaceTable` or `readParametricArtifact` already accepted, without validating it again.
 *
 * @param validated - The accepted table's `header` and `bodyOffset`, and its bytes: the same bytes, or a copy of them.
 * @returns The table over the bytes (copied once when they are not 4-byte aligned).
 * @public
 *
 * @example <caption>A table validated in a worker</caption>
 * ```typescript
 * import { openValidatedFaceTable } from '@taucad/brep-table-core/validated';
 * import type { ValidatedFaceTable } from '@taucad/brep-table-core/validated';
 *
 * declare const content: Uint8Array<ArrayBuffer>;
 * // `header` and `bodyOffset` of what the worker read from a copy of `content`.
 * declare const read: Omit<ValidatedFaceTable, 'bytes'>;
 *
 * const table = openValidatedFaceTable({ ...read, bytes: content });
 * ```
 */
export const openValidatedFaceTable = ({ bytes, header, bodyOffset }: ValidatedFaceTable): FaceTable =>
  createFaceTable(bytes, header, bodyOffset);
