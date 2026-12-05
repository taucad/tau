import type { MobileSurface, SurfaceState } from '#support/mobile-probe.js';

/*
 * WP5's drawers on a phone: a `DropdownMenu` (a drawer by default under md) and a `ComboBoxResponsive` picker, each
 * opened at its 50% snap. Phone widths only: on desktop the same triggers open a menu or a popover, which the
 * `open-triggers` manifests shoot.
 */

const drawer = '[data-slot="drawer-content"]';

/**
 * A state that taps a trigger and waits for the drawer it opens to settle at its first snap. The page renders a menu
 * trigger first and swaps in the drawer's (`aria-haspopup="dialog"`) once it knows the width, so the tap waits for it.
 */
const opened = (name: string, trigger: string): SurfaceState => ({
  name,
  steps: [{ waitFor: `${trigger}[aria-haspopup="dialog"]` }, { click: `${trigger}[aria-haspopup="dialog"]` }],
  ready: `${drawer}[data-snap]`,
});

/** The drawer's header: Close (or Back) as a 44px chrome circle, and the Expand grabber where the drawer has a full snap. */
const headerExpectations = [
  {
    name: 'Drawer header Close (A4)',
    selector: `${drawer} button[aria-label="Close"]`,
    at: 'phone',
    height: 44,
    width: 44,
    minCount: 1,
  },
] as const;

/** The Projects toolbar's menus, drawers on a phone (G18: no `menu` role there). */
export const drawerMenuSurface: MobileSurface = {
  id: 'drawer-menu',
  status: 'migrated',
  path: '/projects',
  scope: drawer,
  widths: { max: 767 },
  states: [opened('view-mode', '[data-slot="sidebar-inset"] [aria-label="View mode"]')],
  expectations: [
    ...headerExpectations,
    {
      name: 'Drawer menu row',
      selector: `${drawer} [data-slot="dropdown-menu-drawer-items"] :is(button, a[href])`,
      at: 'phone',
      height: 44,
      minCount: 2,
    },
  ],
  sweep: { selector: 'button', minSweep: 1 },
  intendedDesktopChanges: [],
};

/** The Home composer's Add picker, a `ComboBoxResponsive` drawer with its rows laid in cards. */
export const drawerPickerSurface: MobileSurface = {
  id: 'drawer-picker',
  status: 'migrated',
  path: '/',
  scope: drawer,
  widths: { max: 767 },
  states: [opened('composer-add', '[data-slot="sidebar-inset"] :is([aria-label="Add"], [aria-label="Add context"])')],
  expectations: [
    ...headerExpectations,
    {
      name: 'Drawer picker row',
      selector: `${drawer} [role="option"]`,
      at: 'phone',
      height: 44,
      minCount: 2,
    },
  ],
  sweep: { selector: 'button, [role="option"]', minSweep: 1 },
  masks: ['canvas'],
  intendedDesktopChanges: [],
};
