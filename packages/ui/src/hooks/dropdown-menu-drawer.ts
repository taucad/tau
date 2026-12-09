import * as React from 'react';

/**
 * What a responsive menu's parts read while its items are in a phone drawer.
 *
 * @public
 */
export type DropdownMenuDrawerState = {
  /** Closes the drawer, as choosing an item closes a menu. */
  readonly close: () => void;
  /** The trigger, where focus returns when the drawer closes and nothing else took it. */
  readonly triggerRef: React.RefObject<HTMLElement | undefined>;
};

/**
 * A responsive menu's drawer on a phone; absent wherever the menu is a dropdown. Internal to the menu's parts: a row
 * kind outside `dropdown-menu` (the slider row) reads it to render its own drawer form. Other content reads
 * {@link useIsDropdownMenuDrawer} instead.
 *
 * @public
 */
export const dropdownMenuDrawerContext = React.createContext<DropdownMenuDrawerState | undefined>(undefined);

/**
 * Whether the caller renders inside a responsive menu's phone drawer, where menu rows take their drawer forms. Content
 * that sits among a menu's items but is not a row (a meter's info button) reads it to stay out of the row form.
 *
 * @public
 * @returns True inside the drawer; false in a dropdown menu, including one nested in the drawer.
 * @example <caption>Wrap a control as a menu item only in the dropdown.</caption>
 * ```typescript
 * import { useIsDropdownMenuDrawer } from '@taucad/ui/hooks/dropdown-menu-drawer';
 *
 * export const useIsMenuItem = (): boolean => !useIsDropdownMenuDrawer();
 * ```
 */
export const useIsDropdownMenuDrawer = (): boolean => React.useContext(dropdownMenuDrawerContext) !== undefined;
