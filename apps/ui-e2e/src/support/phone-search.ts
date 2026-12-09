/**
 * The phone search sheet (OP95, OP100) as the mobile specs drive it: below `md` every entry to "Search projects and
 * commands" opens this docked sheet in place of the palette dialog, with the field as the header's chrome capsule and
 * a chrome Close at its end.
 */

import { page as selectors } from 'vitest/browser';
import type { Locator } from 'vitest/browser';
import * as target from '#support/external-target.js';

/** The field's placeholder and accessible name. */
export const phoneSearchPlaceholder = 'Search projects and commands';

/** The sheet, named "Search". */
export const phoneSearchSheet = (): Locator => selectors.getByRole('dialog', { name: 'Search', exact: true });

/** The sheet's field: the list's own combobox, so arrows and Enter drive the rows. */
export const phoneSearchField = (): Locator =>
  phoneSearchSheet().getByRole('combobox', { name: phoneSearchPlaceholder, exact: true });

/** The sheet's result rows, as cmdk lists them. */
export const phoneSearchResults = (): Locator => phoneSearchSheet().getByRole('option');

/**
 * Taps a Search control and waits for the sheet to settle with its field focused.
 *
 * @param trigger - The Search control: the phone sidebar header's circle, or another entry that opens the sheet.
 */
export const openPhoneSearch = async (trigger: Locator): Promise<void> => {
  await target.click(trigger, { touch: true });
  await target.expectVisible(phoneSearchField());
  await target.evaluateLocator(phoneSearchSheet(), async (sheet) => {
    await Promise.all(sheet.getAnimations().map(async (animation) => animation.finished.catch(() => undefined)));
  });
};
