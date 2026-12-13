import * as React from 'react';
import { installVisualViewportVariables } from '#hooks/use-visual-viewport.js';

/**
 * Where a full-screen search surface starts: at the visible top (`none`), or below the top safe area (`safe-area`),
 * as a sheet under the status bar does.
 *
 * @public
 */
export type SearchSurfaceInset = 'none' | 'safe-area';

/*
 * The literal classes, one per inset, so Tailwind sees them. The surface's top follows the visual viewport's pan and
 * its height the visual viewport's height, so the field at its top stays at the top of what the user sees while the
 * keyboard is open. The `!`s outrank a drawer's own geometry, its keyboard frame included; with `top` and `height` set,
 * a fixed box ignores any `bottom`. Without the variables (no visual viewport, a pinch zoom) the surface fills the
 * dynamic viewport as before.
 */
const searchSurfaceFrameClasses: Record<SearchSurfaceInset, string> = {
  none: 'top-[var(--visual-viewport-top,0px)]! h-[var(--visual-viewport-height,100dvh)]! max-h-[var(--visual-viewport-height,100dvh)]!',
  'safe-area':
    'top-[calc(var(--visual-viewport-top,0px)+env(safe-area-inset-top))]! h-[calc(var(--visual-viewport-height,100dvh)-env(safe-area-inset-top))]! max-h-[calc(var(--visual-viewport-height,100dvh)-env(safe-area-inset-top))]!',
};

/**
 * The geometry of a fixed, full-screen surface whose search field sits at its top (the phone search sheet, the phone
 * Settings page): it fills the visual viewport, not the layout viewport, so iOS Safari's keyboard pan never carries
 * the field off screen. Reads `--visual-viewport-top` and `--visual-viewport-height` from the surface itself: put
 * {@link useSearchSurface}'s ref on the same element.
 *
 * @param inset - Whether the surface starts below the top safe area.
 * @returns The surface's position and size classes.
 *
 * @public
 * @example <caption>Size a full-screen search sheet to the visible screen.</caption>
 * ```typescript
 * import { searchSurfaceFrame } from '@taucad/ui/components/search-surface';
 *
 * const className = searchSurfaceFrame('safe-area');
 * ```
 */
export function searchSurfaceFrame(inset: SearchSurfaceInset = 'none'): string {
  return searchSurfaceFrameClasses[inset];
}

/**
 * The ref for the element that carries {@link searchSurfaceFrame}: while that element is mounted it publishes the
 * visual viewport on it as `--visual-viewport-top` and `--visual-viewport-height`, and removes them when it unmounts.
 * The variables exist before the surface's first paint and only while it is open, and a keyboard or resize event
 * restyles the surface element alone, never the document.
 *
 * It releases on React's `null` call, so it also works where a component forwards it from a ref callback of its own.
 *
 * @returns The ref to put on the surface element.
 *
 * @public
 * @example <caption>Size a full-screen search sheet to the visible screen.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { searchSurfaceFrame, useSearchSurface } from '@taucad/ui/components/search-surface';
 *
 * export function Sheet(): React.JSX.Element {
 *   const surfaceReference = useSearchSurface<HTMLDivElement>();
 *   return createElement('div', { ref: surfaceReference, className: searchSurfaceFrame('safe-area') });
 * }
 * ```
 */
export function useSearchSurface<Element extends HTMLElement>(): React.RefCallback<Element> {
  const release = React.useRef<(() => void) | undefined>(undefined);
  return React.useCallback<React.RefCallback<Element>>((node) => {
    release.current?.();
    release.current = node ? installVisualViewportVariables(node) : undefined;
  }, []);
}

/**
 * Focus a search field without scrolling anything to reveal it (`preventScroll`). The surface already shows the field
 * at its top; a reveal scroll is what pans iOS Safari's viewport, or a drawer's list, away from it.
 *
 * @param element - The field, if it is mounted.
 *
 * @public
 * @example <caption>Return focus to a search field.</caption>
 * ```typescript
 * import { focusSearchField } from '@taucad/ui/components/search-surface';
 *
 * focusSearchField(document.querySelector('input'));
 * ```
 */
export function focusSearchField(element: HTMLElement | undefined): void {
  element?.focus({ preventScroll: true });
}

/**
 * The shared behaviour of every search field: when `isAutoFocus`, it focuses the field once as it mounts, in the same
 * commit (so inside the opening tap's user gesture, which iOS needs to raise the keyboard), with `preventScroll`. React's
 * own `autoFocus` calls `focus()` without options, and the reveal scroll that follows is what moves the field off
 * screen. A field publishes nothing: the surface around it does (see {@link useSearchSurface}).
 *
 * @param isAutoFocus - Whether the field takes focus when it mounts.
 * @param forwardedReference - The caller's ref to the field, if any.
 * @returns The ref to put on the field.
 *
 * @public
 * @example <caption>Focus a search field without a reveal scroll.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { useSearchFieldAutoFocus } from '@taucad/ui/components/search-surface';
 *
 * export function Field(): React.JSX.Element {
 *   const reference = useSearchFieldAutoFocus<HTMLInputElement>(true);
 *   return createElement('input', { ref: reference, type: 'search' });
 * }
 * ```
 */
export function useSearchFieldAutoFocus<Element extends HTMLElement>(
  isAutoFocus: boolean | undefined,
  forwardedReference?: React.Ref<Element>,
): React.RefCallback<Element> {
  const focused = React.useRef<Element | undefined>(undefined);
  return React.useCallback<React.RefCallback<Element>>(
    (node) => {
      if (typeof forwardedReference === 'function') {
        forwardedReference(node);
      } else if (forwardedReference) {
        forwardedReference.current = node;
      }
      /* Once per mounted field: a new ref callback re-attaches the same node without refocusing it. */
      if (node && isAutoFocus === true && focused.current !== node) {
        focused.current = node;
        focusSearchField(node);
      }
    },
    [forwardedReference, isAutoFocus],
  );
}
