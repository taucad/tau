import type { IntendedDesktopChange, MobileSurface } from '#support/mobile-probe.js';

/**
 * D27: a `Button`'s radius is the ladder step for its drawn height (`button-size.variants.ts` in `@taucad/ui`), so a
 * 16px toggle draws `rounded-2xs`, a 24px button `rounded-xs`, a 28px one `rounded-sm` and a 40px one `rounded-lg`, where
 * every size drew `rounded-md` (a near circle at 24px). The 32px sizes (`sm`, `default`, `icon`) keep `rounded-md` and
 * stay compared, so the region names every other size by the `data-size` the branch's `Button` carries. The button is
 * still hovered and focused by the sweep, which compares everything around it.
 */
export const buttonRadiusChanges: readonly IntendedDesktopChange[] = [
  {
    id: 'D27',
    selector: '[data-slot="button"][data-size]:not([data-size="sm"], [data-size="default"], [data-size="icon"])',
    keepsSweep: true,
  },
];

/**
 * A surface with the button radius change added to its own. The pixel diff applies it to every surface it shoots,
 * because a button of any size can be drawn on any of them.
 *
 * @param surface - A surface the pixel diff shoots.
 * @returns The surface, with the radius change after its own.
 */
export const withButtonRadiusChanges = (surface: MobileSurface): MobileSurface => ({
  ...surface,
  intendedDesktopChanges: [...surface.intendedDesktopChanges, ...buttonRadiusChanges],
});
