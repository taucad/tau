import * as React from 'react';

/**
 * The surface a control sits on (Mobile UI Policy, Rules 2–4); `none` opts one control out of its container's.
 *
 * @public
 */
type Surface = 'none' | 'chrome' | 'floating' | 'card' | 'toolbar' | 'content';

/**
 * The drawn height of a control at phone width (Rule 2): `chrome` (44px, a top-level header or capsule control) or
 * `control` (36px, everything inside a surface). From `md` up `size` alone sets the height.
 *
 * @public
 */
type ControlSize = 'chrome' | 'control';

/**
 * Where a control's `controlSize` and its surface's round shape apply (Rule 3): at phone width only (`phone`, the
 * default), or also under a coarse pointer from `md` up (`touch`), for the few controls a pointer resizes there (the
 * composer, the sidebar).
 *
 * @public
 */
type ControlGrow = 'phone' | 'touch';

type ControlSurfaceValue = {
  readonly surface: Surface | undefined;
  readonly controlSize: ControlSize | undefined;
  readonly grow: ControlGrow | undefined;
};
const ControlSurfaceContext = React.createContext<ControlSurfaceValue>({
  surface: undefined,
  controlSize: undefined,
  grow: undefined,
});

/**
 * Names the surface, and optionally the control size and growth, once for every `Button`, field and segmented group inside a
 * container: a card, a pane body, a form or a header slot. A control's own prop wins, and `surface='none'` opts one
 * out. Overlay contents (`DialogContent`, `SheetContent`, `DrawerContent`, `PopoverContent`) start without one, so an
 * opener's surface never reaches what it opens.
 *
 * @public
 * @param properties - The surface, an optional control size and growth, and the content.
 * @returns The content with the surface provided.
 *
 * @example <caption>Give a card's controls the card surface</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Button } from '@taucad/ui/components/button';
 * import { ControlSurface } from '@taucad/ui/components/control-surface';
 *
 * export const example = createElement(ControlSurface, { surface: 'card' }, createElement(Button, null, 'Open'));
 * ```
 */
function ControlSurface({
  surface,
  controlSize,
  grow,
  children,
}: {
  readonly surface: Surface | undefined;
  readonly controlSize?: ControlSize;
  readonly grow?: ControlGrow;
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  const value = React.useMemo(() => ({ surface, controlSize, grow }), [surface, controlSize, grow]);
  return <ControlSurfaceContext.Provider value={value}>{children}</ControlSurfaceContext.Provider>;
}

/**
 * Reads the surface the nearest {@link ControlSurface} names, for a control system other than `Button`.
 *
 * @public
 * @returns The surface, or `undefined` outside one.
 *
 * @example <caption>Style a pane button from its container's surface</caption>
 * ```typescript
 * import { buttonVariants } from '@taucad/ui/components/button';
 * import { useControlSurface } from '@taucad/ui/components/control-surface';
 *
 * export function usePaneButtonClass(): string {
 *   return buttonVariants({ variant: 'ghost', size: 'icon-dense', surface: useControlSurface() });
 * }
 * ```
 */
function useControlSurface(): Surface | undefined {
  return React.useContext(ControlSurfaceContext).surface;
}

/**
 * Reads the control size the nearest {@link ControlSurface} names, such as a header slot's `chrome`.
 *
 * @public
 * @returns The control size, or `undefined` outside one.
 *
 * @example <caption>Size a field from its container</caption>
 * ```typescript
 * import { useControlSize } from '@taucad/ui/components/control-surface';
 *
 * export function useFieldSize(): 'chrome' | 'control' | undefined {
 *   return useControlSize();
 * }
 * ```
 */
function useControlSize(): ControlSize | undefined {
  return React.useContext(ControlSurfaceContext).controlSize;
}

/**
 * Reads the growth the nearest {@link ControlSurface} names.
 *
 * @public
 * @returns The growth, or `undefined` outside one.
 *
 * @example <caption>Read whether a container's controls grow under a coarse pointer</caption>
 * ```typescript
 * import { useControlGrow } from '@taucad/ui/components/control-surface';
 *
 * export function useGrowsOnTouch(): boolean {
 *   return useControlGrow() === 'touch';
 * }
 * ```
 */
function useControlGrow(): ControlGrow | undefined {
  return React.useContext(ControlSurfaceContext).grow;
}

export { ControlSurface, useControlGrow, useControlSize, useControlSurface };
export type { ControlGrow, ControlSize, Surface };
