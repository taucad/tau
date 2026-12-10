import type { ControlSize, Surface } from '#components/control-surface.js';

/*
 * The phone shape of a segmented group (`TabsList`, `ToggleGroup`), Mobile UI Policy Rules 1–4: a 36px capsule track
 * on every surface (OP1; the size does not follow a `chrome` container), each segment a capsule 2px inside it whose
 * hit area grows on the block axis only, to the 44px target, the selected one filled `bg-accent` with no border and
 * its focus outline in the foreground colour (review A9). Every class is `max-md:` except the card and content
 * stand-in fill, which a coarse pointer keys at every width, and the segment's `touch-target`, which draws nothing
 * without a reach; from `md` up under a fine pointer nothing changes. Where a fill cannot carry an edge
 * (`edge-needed`) the track and the selected segment keep a `--control-edge` border.
 */

const trackLook: Partial<Record<Surface, string>> = {
  chrome:
    'max-md:border max-md:border-border max-md:bg-background max-md:shadow-xs max-md:dark:border-border max-md:dark:bg-background',
  floating:
    'max-md:border max-md:border-border max-md:bg-background max-md:shadow-xs max-md:dark:border-border max-md:dark:bg-background',
  card: 'pointer-coarse:border-transparent pointer-coarse:bg-muted pointer-coarse:shadow-none pointer-coarse:dark:bg-muted pointer-coarse:edge-needed:border pointer-coarse:edge-needed:border-(--control-edge)',
  content:
    'pointer-coarse:border-transparent pointer-coarse:bg-muted pointer-coarse:shadow-none pointer-coarse:dark:bg-muted pointer-coarse:edge-needed:border pointer-coarse:edge-needed:border-(--control-edge)',
  toolbar: 'max-md:border-transparent max-md:bg-transparent max-md:shadow-none',
};

/**
 * Classes for a segmented group's track at phone width: 36px high whatever the container's control size, and a 7px
 * block reach for its segments, so a 30px segment in a bordered track reaches 44 (a 32px one is capped there). The
 * reach applies to a horizontal track only: in a vertical one the block axis is the stacking direction, where a reach
 * would grow each segment's hit area over its neighbour's (Rule 1). A vertical root laid out as a row at phone width
 * (`ResponsiveTabs`) restores it with `max-md:data-[orientation=vertical]:touch-reach-y-1.75`.
 *
 * @public
 * @param surface - The surface the track sits on, if any.
 * @param controlSize - Kept for callers; a named size makes a group segmented, and the track is 36px at either (OP1).
 * @returns The track's classes.
 *
 * @example <caption>Draw a segmented track on a card</caption>
 * ```typescript
 * import { segmentedTrackClass } from '@taucad/ui/components/segmented.variants';
 *
 * export const className = segmentedTrackClass('card', undefined);
 * ```
 */
export function segmentedTrackClass(surface: Surface | undefined, controlSize: ControlSize | undefined): string {
  void controlSize;
  return [
    'max-md:h-(--control-size) max-md:min-h-0 max-md:items-stretch max-md:gap-0.5 max-md:p-0.5 max-md:shape-round max-md:not-data-[orientation=vertical]:touch-reach-y-1.75',
    surface ? (trackLook[surface] ?? '') : '',
  ].join(' ');
}

/**
 * Classes for one segment of a phone segmented group: a capsule as high as the track's inside, with no border or
 * shadow, a hit area that takes the track's block reach, and, once selected (`data-state` `active` or `on`), a
 * foreground focus outline that keeps 3:1 against the `bg-accent` fill.
 *
 * @public
 * @example <caption>Shape a segment</caption>
 * ```typescript
 * import { segmentedItemClass } from '@taucad/ui/components/segmented.variants';
 *
 * export const className = segmentedItemClass;
 * ```
 */
export const segmentedItemClass =
  'touch-target max-md:h-full max-md:min-h-0 max-md:border-0 max-md:shadow-none max-md:shape-round max-md:data-[spacing=0]:shape-round max-md:data-[spacing=0]:first:shape-round max-md:data-[spacing=0]:last:shape-round max-md:[&:is([data-state=active],[data-state=on])]:[--focus-outline-color:var(--foreground)]';

/**
 * Classes for the selected segment's fill: `bg-accent`, no shadow, and an edge where a fill cannot carry one.
 *
 * @public
 * @example <caption>Fill the selected segment</caption>
 * ```typescript
 * import { segmentedSelectedClass } from '@taucad/ui/components/segmented.variants';
 *
 * export const className = segmentedSelectedClass;
 * ```
 */
export const segmentedSelectedClass =
  'max-md:shape-round max-md:bg-accent max-md:shadow-none max-md:edge-needed:border max-md:edge-needed:border-(--control-edge)';

/**
 * The same fill for a toggle segment, keyed on its pressed state.
 *
 * @public
 * @example <caption>Fill a pressed toggle segment</caption>
 * ```typescript
 * import { segmentedPressedClass } from '@taucad/ui/components/segmented.variants';
 *
 * export const className = segmentedPressedClass;
 * ```
 */
export const segmentedPressedClass =
  'max-md:data-[state=on]:bg-accent max-md:data-[state=on]:edge-needed:border max-md:data-[state=on]:edge-needed:border-(--control-edge)';
