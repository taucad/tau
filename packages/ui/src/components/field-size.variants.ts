/*
 * The field scale (Mobile UI Policy, Rule 2; the operator's ruling of 2026-12-14). One table fixes the drawn height of
 * every single-line field and field-shaped picker (`Input`, `InputGroup`, `SearchInput`, `SelectTrigger`,
 * `FieldTrigger`, the tags field's least height), the sibling of the Button size table. Each class is written out in
 * full so Tailwind sees it.
 *
 * The height is one custom property, `--field-height`, set per breakpoint and pointer and read by `h-(--field-height)`
 * (or `min-h-` for a field that wraps). A site that still writes its own `h-*` replaces the whole scale, as the
 * Parameters fields do until the Parameters redesign decides them.
 */
import type { ControlSize } from '#components/control-surface.js';

/**
 * A field's height from `md` up: `default` (32px, a form or page field) or `dense` (28px under a fine pointer, a pane
 * field or pane search; 32px under a coarse one, Rule 10's compact touch). At phone width `controlSize` decides.
 *
 * @public
 */
type FieldSize = 'default' | 'dense';

/**
 * What the field is: a plain field, or a search, whose `chrome` phone height is its own token.
 *
 * @public
 */
type FieldKind = 'field' | 'search';

/* From `md` up. A touch tablet keeps the desktop's 32px field (operator, 2026-12-14). */
const desktopHeightClass: Readonly<Record<FieldSize, string>> = {
  default: '[--field-height:--spacing(8)]',
  dense: '[--field-height:--spacing(7)] md:pointer-coarse:[--field-height:--spacing(8)]',
};

/* At phone width every field is 36 (operator, 2026-12-14: one field height on a phone), whether its slot names
   `control` or `chrome`. The one exception is a page or sheet search: it reads `--field-search-size`, the 44 px chrome
   size, to match the Close, Cancel or Filter beside it (operator, 2026-12-14). A pane search (`control`) stays 36. */
const phoneHeightClass: Readonly<Record<FieldKind, Readonly<Record<ControlSize, string>>>> = {
  field: {
    control: 'max-md:[--field-height:var(--control-size)]',
    chrome: 'max-md:[--field-height:var(--control-size)]',
  },
  search: {
    control: 'max-md:[--field-height:var(--control-size)]',
    chrome: 'max-md:[--field-height:var(--field-search-size)]',
  },
};

/**
 * The classes that set a field's `--field-height` for its size, phone size and kind. The field reads it with
 * `h-(--field-height)`; a part that sits beside the field (a search's glyph and clear) can read the same property.
 *
 * @public
 * @param options - The field's size from `md` up, its phone size (default `control`) and its kind.
 * @returns The height classes.
 */
function fieldHeightClass({
  fieldSize = 'default',
  controlSize = 'control',
  kind = 'field',
}: {
  readonly fieldSize?: FieldSize | undefined;
  readonly controlSize?: ControlSize | undefined;
  readonly kind?: FieldKind;
} = {}): string {
  return `${desktopHeightClass[fieldSize]} ${phoneHeightClass[kind][controlSize]}`;
}

/**
 * The look every field shares (Rules 3–4): one corner, the field fill, the input border and a faint shadow, with the
 * dark theme's translucent input fill. A search swaps the corner for the capsule.
 *
 * @public
 */
const fieldLookClass =
  'rounded-field border border-input bg-(--field-fill) shadow-xs dark:bg-input/30 aria-invalid:border-feature';

export { fieldHeightClass, fieldLookClass };
export type { FieldKind, FieldSize };
