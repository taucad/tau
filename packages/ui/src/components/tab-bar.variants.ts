/*
 * The phone's bottom tab bar (Mobile UI Policy, Rules 1, 2 and 4; OP14): one row of destinations above the home
 * indicator, each a 36px capsule (`--control-size`) whose hit area grows to the 44px target, the selected one filled
 * `bg-accent` with no border, bordered at 3:1 where a fill cannot carry an edge (`edge-needed`). The bar is 48px
 * above the safe area, the phone canvas's measured height, so each item has 5.5px of room above and below for its
 * 4px block reach. The project workbench's navigation, its pre-paint frame and the shared preview's bar all draw from
 * here; a bar only renders under `md`, so nothing here is width-prefixed.
 */

/**
 * Classes for the bar: a grid of equal columns, 8px apart (`touch-gap-2`, so each item reaches 4px along the bar),
 * that gives each item 4px of block reach and puts the home-indicator inset below the row. Pair it with
 * {@link tabBarHeight} on the bar or an ancestor.
 *
 * @public
 * @example <caption>Lay out a tab bar</caption>
 * ```typescript
 * import { tabBarClass, tabBarHeight } from '@taucad/ui/components/tab-bar.variants';
 *
 * export const className = `${tabBarClass} ${tabBarHeight}`;
 * ```
 */
export const tabBarClass =
  'grid h-(--nav-offset) shrink-0 auto-cols-fr grid-flow-col items-center touch-gap-2 touch-reach-y-1 rounded-none border-x-0 border-t border-b-0 bg-background px-2 pt-0 pb-[env(safe-area-inset-bottom)]';

/**
 * Classes for one destination: an icon over a 12px label in a 36px capsule with the 44px target, muted at rest, with
 * no block padding (it overrides a `TabsTrigger`'s `py-1`, which would squeeze the icon and label). The
 * selected one (`aria-current="page"` on a navigation button, `data-state="active"` on a tab) is filled `bg-accent`
 * with no border, bordered where a fill cannot carry an edge, and its focus outline is the foreground colour so it
 * keeps 3:1 against the fill (review A9).
 *
 * @public
 * @example <caption>Draw a destination</caption>
 * ```typescript
 * import { tabBarItemClass } from '@taucad/ui/components/tab-bar.variants';
 *
 * export const className = tabBarItemClass;
 * ```
 */
export const tabBarItemClass =
  'flex h-(--control-size) min-w-0 touch-target outline-none focus-visible:focus-outline flex-col items-center justify-center gap-0.5 border-0 shape-round px-1 py-0 text-xs text-muted-foreground not-aria-[current=page]:not-data-[state=active]:hover:bg-accent/60 [&_svg]:size-4 [&_svg]:shrink-0 [&:is([aria-current=page],[data-state=active])]:bg-accent [&:is([aria-current=page],[data-state=active])]:font-medium [&:is([aria-current=page],[data-state=active])]:text-foreground [&:is([aria-current=page],[data-state=active])]:[--focus-outline-color:var(--foreground)] [&:is([aria-current=page],[data-state=active])]:edge-needed:border [&:is([aria-current=page],[data-state=active])]:edge-needed:border-(--control-edge)';

/**
 * The bar's height contract, set on the shell that holds the bar and on any portalled surface that sits above it:
 * `--nav-height` is the row above the safe area (its 1px top border and 47px of room for the 36px items), and
 * `--nav-offset` adds the home-indicator inset beneath it.
 *
 * @public
 * @example <caption>Give a shell the bar's height variables</caption>
 * ```typescript
 * import { tabBarHeight } from '@taucad/ui/components/tab-bar.variants';
 *
 * export const className = `relative ${tabBarHeight}`;
 * ```
 */
export const tabBarHeight =
  '[--nav-height:calc(var(--spacing)*12)] [--nav-offset:calc(var(--nav-height)_+_env(safe-area-inset-bottom))]';

/**
 * The same contract while the bar is hidden under a workbench drawer or the All sheet (OP50, OP51): the bar takes no
 * height, so `--nav-offset` is the safe-area inset alone and a drawer docks on it. Use it in place of
 * {@link tabBarHeight}, never beside it.
 *
 * @public
 * @example <caption>Collapse the bar's height while a drawer covers it</caption>
 * ```typescript
 * import { tabBarHeight, tabBarHiddenHeight } from '@taucad/ui/components/tab-bar.variants';
 *
 * export const shellHeight = (isBarHidden: boolean): string => (isBarHidden ? tabBarHiddenHeight : tabBarHeight);
 * ```
 */
export const tabBarHiddenHeight = '[--nav-height:0px] [--nav-offset:env(safe-area-inset-bottom)]';
