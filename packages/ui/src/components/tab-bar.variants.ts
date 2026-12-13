/*
 * The phone's bottom tab bar (Mobile UI Policy, Rules 1, 2 and 4; OP14; floating chrome, 2026-12-10): a 48px capsule
 * floating over the viewer, inset 20px from the sides and `--nav-gap` above the screen bottom, as iOS 26's floating tab
 * bar. Each destination is a full-height pill whose hit area grows to the 44px target, the selected one filled
 * `bg-accent` with no border, bordered at 3:1 where a fill cannot carry an edge (`edge-needed`). The project
 * workbench's navigation, its pre-paint frame and the shared preview's bar all draw from here; a bar only renders under
 * `md`, so nothing here is width-prefixed.
 */

/**
 * The floating chrome's surface, shared by the tab bar and the phone top bar's controls so both read as one layer
 * over the viewer: a hairline edge, an opaque fill and a soft shadow. The phone project top bar repeats it literally
 * in a descendant variant for its controls (`mobile-project-top-bar.tsx`); the workspace frame draws its places with it.
 *
 * @public
 * @example <caption>Float a circle over the viewer</caption>
 * ```typescript
 * import { floatingChromeClass } from '@taucad/ui/components/tab-bar.variants';
 *
 * export const className = `size-11 rounded-full ${floatingChromeClass}`;
 * ```
 */
export const floatingChromeClass = 'border bg-background shadow-[0_6px_20px_rgb(0_0_0/0.08),0_1px_2px_rgb(0_0_0/0.04)]';

/**
 * Classes for the bar: a capsule of equal columns 2px apart inside a 3px inset, in the floating chrome surface
 * (the floating chrome surface above), with its own margins for the side inset and `--nav-gap`. It takes taps itself, so its
 * fixed wrapper can let taps through to the viewer around it. Pair it with {@link tabBarHeight} on the bar or an
 * ancestor.
 *
 * @public
 * @example <caption>Lay out a tab bar</caption>
 * ```typescript
 * import { tabBarClass, tabBarHeight } from '@taucad/ui/components/tab-bar.variants';
 *
 * export const className = `${tabBarClass} ${tabBarHeight}`;
 * ```
 */
export const tabBarClass = `pointer-events-auto mx-5 mb-(--nav-gap) grid h-(--nav-height) shrink-0 auto-cols-fr grid-flow-col items-stretch gap-0.5 rounded-full p-[3px] ${floatingChromeClass}`;

/**
 * Classes for one destination: an 18px icon over an 11px label in a full-height pill with the 44px target, muted at
 * rest, with no block padding (it overrides a `TabsTrigger`'s `py-1`, which would squeeze the icon and label). The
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
  'flex h-full min-w-0 touch-target outline-none focus-visible:focus-outline flex-col items-center justify-center gap-0.5 border-0 shape-round px-1 py-0 text-[11px] leading-none text-muted-foreground not-aria-[current=page]:not-data-[state=active]:hover:bg-accent/60 [&_svg]:size-4.5 [&_svg]:shrink-0 [&:is([aria-current=page],[data-state=active])]:bg-accent [&:is([aria-current=page],[data-state=active])]:font-semibold [&:is([aria-current=page],[data-state=active])]:text-foreground [&:is([aria-current=page],[data-state=active])]:[--focus-outline-color:var(--foreground)] [&:is([aria-current=page],[data-state=active])]:edge-needed:border [&:is([aria-current=page],[data-state=active])]:edge-needed:border-(--control-edge)';

/**
 * The bar's height contract, set on the shell that holds the bar and on any portalled surface that sits above it:
 * `--nav-height` is the 48px capsule, `--nav-gap` the space beneath it (the home-indicator inset less 14px, never
 * under 12px), and `--nav-offset` the two together: where a surface above the bar stands.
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
  '[--nav-height:calc(var(--spacing)*12)] [--nav-gap:max(calc(env(safe-area-inset-bottom)_-_14px),12px)] [--nav-offset:calc(var(--nav-height)_+_var(--nav-gap))]';

/**
 * The same contract while the bar is hidden under a workbench drawer or the All sheet (OP50, OP51): the bar takes no
 * height, so `--nav-offset` is the safe-area inset alone and a drawer docks on it. `--nav-gap` keeps the bar's value, so
 * a control that rests where the bar would (the chat composer) stands at the bar's height above the screen bottom. Use it in place of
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
export const tabBarHiddenHeight =
  '[--nav-height:0px] [--nav-gap:max(calc(env(safe-area-inset-bottom)_-_14px),12px)] [--nav-offset:env(safe-area-inset-bottom)]';
