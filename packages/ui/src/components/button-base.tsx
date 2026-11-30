import * as React from 'react';
import { Slot as SlotPrimitive } from 'radix-ui';
import { cn } from '#utils/cn.js';

/**
 * The behaviour every Tau button shares and nothing it looks like: the shared focus outline and the disabled state.
 * The action cursor comes from the base layer's rule for every enabled `button`, so it is not restated here.
 *
 * @public
 *
 * @example <caption>Compose a surface button's own look</caption>
 * ```typescript
 * import { cn } from '@taucad/ui/utils/cn';
 * import { buttonBaseClass } from '@taucad/ui/components/button-base';
 *
 * export const className = cn(buttonBaseClass, 'flex items-center gap-2');
 * ```
 */
export const buttonBaseClass =
  'outline-none focus-visible:focus-outline disabled:pointer-events-none disabled:opacity-50';

/**
 * Properties of {@link ButtonBase}: a native button's, and `asChild` to render the one child element instead.
 *
 * @public
 *
 * @example <caption>Type a wrapper's properties</caption>
 * ```typescript
 * import type { ButtonBaseProperties } from '@taucad/ui/components/button-base';
 *
 * export type RowButtonProperties = ButtonBaseProperties & { readonly isSelected: boolean };
 * ```
 */
export type ButtonBaseProperties = React.ComponentProps<'button'> & {
  /** Render the one child element (a link, a Radix trigger's child) with the button's behaviour merged onto it. */
  readonly asChild?: boolean;
};

/**
 * An unstyled native button that owns behaviour only: `type='button'` by default, the shared focus outline, the
 * disabled state and `asChild`. It draws nothing: no padding, radius, background, font, alignment or layout.
 *
 * Use it only when the button is a surface with its own content: a tree or timeline row, a tile, a thumbnail, a tab, a
 * title bar, a pane header, a pin or a card overlay. A button that holds only a text label or a single icon is a
 * `Button` with a `variant` and `size`; a button that looks like a menu row is a `MenuItemButton`.
 *
 * @public
 * @param properties - Native button properties and `asChild`.
 * @returns The button, or the slotted child.
 *
 * @example <caption>Make a whole tree row one button</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ButtonBase } from '@taucad/ui/components/button-base';
 *
 * export const example = createElement(
 *   ButtonBase,
 *   { className: 'flex h-full min-w-0 flex-1 items-center gap-2 rounded-sm text-left', 'aria-pressed': true },
 *   'Bracket',
 * );
 * ```
 */
export function ButtonBase({ className, asChild = false, ...properties }: ButtonBaseProperties): React.JSX.Element {
  if (asChild) {
    return <SlotPrimitive.Slot data-slot='button-base' className={cn(buttonBaseClass, className)} {...properties} />;
  }

  // An explicit `type` in the properties replaces the default.
  return <button data-slot='button-base' type='button' className={cn(buttonBaseClass, className)} {...properties} />;
}
