/*
 * The check marker an issue names (`IssueMarkerDetails` in `@taucad/runtime/types`), read on the viewer's side of the
 * trust boundary (electronics viewer charter W6).
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * The id of a marker that a view's own document draws for an issue, such as `marker:3` in a board drawing's
 * electrical document. Scoped to the evaluation that reported the issue.
 *
 * @public
 */
export type IssueMarkerId = Id<'IssueMarkerId'>;

/**
 * Parses an {@link IssueMarkerId}: letters, digits and `. _ : -`, at most 128 characters.
 *
 * @public
 */
export const issueMarkerIdSchema: IdSchema<IssueMarkerId> = idSchema(
  opaqueIdFormat({ noun: 'issue marker id', maxLength: 128 }),
);

/**
 * Read the marker an issue names (`IssueMarkerDetails` from `@taucad/runtime/types`), from details that crossed a trust or version boundary.
 *
 * Details of any other shape, or a marker that is not a well-formed id, read as no marker: the issue then offers
 * nothing to show on the canvas.
 *
 * @param details - A `KernelIssue.details`.
 * @returns The marker id, or `undefined`.
 * @public
 *
 * @example <caption>An issue that names its marker</caption>
 * ```typescript
 * import { readIssueMarker } from '@taucad/viewer/graphics/metadata/issue-marker';
 *
 * readIssueMarker({ marker: 'marker:3', producer: 'my-kernel' }); // 'marker:3'
 * readIssueMarker({ center: { x: 1, y: 2 } }); // undefined
 * ```
 */
export const readIssueMarker = (details: unknown): IssueMarkerId | undefined => {
  if (typeof details !== 'object' || details === null) {
    return undefined;
  }
  const parsed = issueMarkerIdSchema.safeParse(Reflect.get(details, 'marker'));
  return parsed.success ? parsed.data : undefined;
};
