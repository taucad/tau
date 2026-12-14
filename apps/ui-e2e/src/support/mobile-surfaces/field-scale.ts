import type { IntendedDesktopChange, MobileSurface } from '#support/mobile-probe.js';

/**
 * D28, the field scale (Mobile UI Policy, Rules 2–4; the operator's field ruling of 2026-12-14). From `md` up:
 *
 * - a default `SelectTrigger`, an `InputGroup` (`PasswordInput`) and the tags field draw 32px, where they drew 36px
 *   and 40px, so the content under them moves up;
 * - every search field (`SearchInput`, `CommandInput`) is a capsule with a round, concentric clear, where it drew the
 *   ladder's corner;
 * - a field-shaped picker (`FieldTrigger`) and a form's select take the field look: the field fill, border and shadow;
 * - an `InputGroup` and a form's select fill from `--field-fill`, where they were transparent;
 * - New project's Description is a `Textarea`, where it was a single-line field, so the form under it moves down.
 *
 * Each region names the field; the content that moves under it is compared by the surface's own shift where it
 * declares one, and is otherwise inside the field's form, which the pull request's screenshots show.
 */
export const fieldScaleChanges: readonly IntendedDesktopChange[] = [
  { id: 'D28', selector: '[data-slot="select-trigger"]' },
  { id: 'D28', selector: '[data-slot="input-group"]' },
  { id: 'D28', selector: '[data-slot="tags-trigger"]' },
  { id: 'D28', selector: '[data-slot="field-trigger"]' },
  { id: 'D28', selector: '[data-slot="textarea"]' },
  { id: 'D28', selector: 'input[type="search"], [data-slot="command-input"]', outset: 1 },
];

/**
 * A surface with the field scale change added to its own. The pixel diff applies it to every surface it shoots, because
 * a field can be drawn on any of them.
 *
 * @param surface - A surface the pixel diff shoots.
 * @returns The surface, with the field scale change after its own.
 */
export const withFieldScaleChanges = (surface: MobileSurface): MobileSurface => ({
  ...surface,
  intendedDesktopChanges: [...surface.intendedDesktopChanges, ...fieldScaleChanges],
});
