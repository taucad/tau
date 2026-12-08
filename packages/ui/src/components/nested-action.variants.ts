import { cva } from 'class-variance-authority';

/**
 * Shared interaction styling for actions nested inside a hovered or selected surface.
 *
 * No colour transition: the host surface lights in the same frame, and an action that
 * faded on its own would paint a second, lagging layer over it.
 *
 * `dark:hover:` is restated so a `Button variant='ghost'` host cannot win the
 * hover back: ghost's own `dark:hover:bg-accent/80` is emitted after
 * `hover:bg-nested-action-hover` at equal specificity, and only a class in the
 * same variant stack replaces it under `cn`.
 *
 * While the menu or popover it opens is open, the action keeps its hover fill and draws the open ring (Rule 8),
 * keyed on ARIA through `trigger-open:` (a tooltip on the same element owns `data-state`). `dark:trigger-open:` is
 * restated for the same reason as `dark:hover:`.
 *
 * @public
 */
export const nestedActionClass =
  'hover:bg-nested-action-hover hover:text-foreground dark:hover:bg-nested-action-hover trigger-open:bg-nested-action-hover trigger-open:text-foreground dark:trigger-open:bg-nested-action-hover trigger-open:inset-ring-[1.5px] trigger-open:inset-ring-(--trigger-open-ring)';

/**
 * {@link nestedActionClass} as a callable.
 *
 * Deprecated, removed in a later release: use `Button variant='nested'`, or the {@link nestedActionClass} string on a
 * raw element. Its `className` hole carried sizes past the button size rules. (Not yet tagged `@deprecated`, so the
 * call sites that still use it lint clean until they move.)
 *
 * @public
 */
export const nestedActionVariants = cva(nestedActionClass);
