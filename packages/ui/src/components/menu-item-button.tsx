import type * as React from 'react';
import type { VariantProps } from 'class-variance-authority';
import { ButtonBase } from '#components/button-base.js';
import type { ButtonBaseProperties } from '#components/button-base.js';
import { menuItemVariants } from '#components/menu.variants.js';
import { cn } from '#utils/cn.js';

/**
 * Properties of {@link MenuItemButton}: a {@link ButtonBase}'s and the `menuItemVariants` axes.
 *
 * @public
 *
 * @example <caption>Type a picker row's properties</caption>
 * ```typescript
 * import type { MenuItemButtonProperties } from '@taucad/ui/components/menu-item-button';
 *
 * export type FormatRowProperties = MenuItemButtonProperties & { readonly format: string };
 * ```
 */
export type MenuItemButtonProperties = ButtonBaseProperties & VariantProps<typeof menuItemVariants>;

/**
 * A full-width button that reads as a menu row, for a picker, sheet or suggestion list that is not a Radix menu.
 * A row inside a `DropdownMenu`, `ContextMenu` or `Command` is that component's own item instead.
 *
 * It renders `menuItemVariants` on a {@link ButtonBase}: `highlight` defaults to `selected`, so the row lights on
 * hover and while `data-selected` is true (a list whose keyboard focus stays in an editor), and keyboard focus on the
 * row itself draws the shared focus outline. Row content keeps the menu row's icon and gap rules.
 *
 * @public
 * @param properties - Button properties and the menu item `variant`, `inset` and `highlight`.
 * @returns The row button.
 *
 * @example <caption>Offer a choice in a picker</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { MenuItemButton } from '@taucad/ui/components/menu-item-button';
 *
 * export const example = createElement(MenuItemButton, { 'data-selected': true }, 'STEP');
 * ```
 */
export function MenuItemButton({
  className,
  variant,
  inset,
  highlight = 'selected',
  ...properties
}: MenuItemButtonProperties): React.JSX.Element {
  return (
    <ButtonBase
      data-slot='menu-item-button'
      className={cn(menuItemVariants({ variant, inset, highlight }), 'h-auto w-full text-left', className)}
      {...properties}
    />
  );
}
