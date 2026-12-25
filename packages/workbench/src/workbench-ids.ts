/*
 * The ids a workbench record is kept under (TypeScript policy § 14; branded ids GI2). A view and a named layout are
 * each one file in `.tau/workbench/`, named by its id, and a layout's tabs name views by theirs. They share one format
 * and are never the same thing: a layout is not a view.
 *
 * The format is the one every record has been written with: a lowercase slug of up to 64 characters, so it is a safe,
 * case-unique file name (L3 C13). It is built on `alphabet: 'any'`, so it reaches the control tool's JSON schema as the
 * one pattern a provider accepts.
 */
import { idSchema, opaqueIdFormat, randomUuid } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

const slugFormat = opaqueIdFormat({ noun: 'workbench id', maxLength: 64, alphabet: 'any' }).regex(
  /^[a-z0-9]+(?:-[a-z0-9]+)*$/u,
  'Use a lowercase slug such as "front" or "review-iso".',
);

/**
 * One view of a project's model: a camera, a section and display settings, kept in `.tau/workbench/views/<id>.json`. An
 * agent chooses its own ids (`front`, `joint`); a page or a host mints one ({@link generateWorkbenchViewId}) for a view a
 * person opens. A page keeps the id in the Dockview panel params, so Dockview panel ids stay device facts (V2 gap 8).
 *
 * @public
 */
export type WorkbenchViewId = Id<'WorkbenchViewId'>;

/**
 * A workbench view id: a lowercase slug, at most 64 characters.
 *
 * @public
 */
export const workbenchViewIdSchema: IdSchema<WorkbenchViewId> = idSchema(slugFormat);

/**
 * Mint the id of a view a person opens.
 *
 * @returns `v-` and eight lowercase hex digits.
 * @public
 */
export const generateWorkbenchViewId = (): WorkbenchViewId =>
  workbenchViewIdSchema.parse(`v-${randomUuid().replaceAll('-', '').slice(0, 8)}`);

/**
 * One saved arrangement of a project's panes, kept in `.tau/workbench/layouts/<id>.json`.
 *
 * @public
 */
export type WorkbenchLayoutId = Id<'WorkbenchLayoutId'>;

/**
 * A workbench layout id: a lowercase slug, at most 64 characters.
 *
 * @public
 */
export const workbenchLayoutIdSchema: IdSchema<WorkbenchLayoutId> = idSchema(slugFormat);
