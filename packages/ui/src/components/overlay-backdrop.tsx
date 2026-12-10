import * as React from 'react';
import { createPortal } from 'react-dom';
import { useHasHydrated } from '#hooks/responsive-surface.js';

/**
 * Cancels a press or context menu on the backdrop, which only closes the surface above it.
 *
 * @param event - The press or context-menu event.
 */
const preventDefault = (event: React.SyntheticEvent): void => {
  event.preventDefault();
};

/**
 * The transparent full-viewport layer under an open non-modal menu or select: an outside press lands here, closes the
 * surface through its dismissable layer and activates nothing beneath (what a modal menu's `pointer-events: none` on
 * `<body>` did, without a document-level write). It mounts beside the surface in the same container, before it, so the
 * surface paints above it at the same `z-50`. Its press is cancelled so focus does not move to the page; the surface
 * returns focus itself.
 *
 * @internal
 * @param props - The backdrop's properties.
 * @param props.container - Where the surface above it mounts.
 * @returns The portalled backdrop, or nothing on the server and until hydration has finished.
 */
function OverlayBackdrop({ container }: { readonly container: Element | undefined }): React.ReactNode {
  const hasHydrated = useHasHydrated();
  if (!hasHydrated) {
    return undefined;
  }
  return createPortal(
    <div
      aria-hidden
      data-slot='overlay-backdrop'
      className='pointer-events-auto fixed inset-0 z-50'
      onPointerDown={preventDefault}
      onContextMenu={preventDefault}
    />,
    container ?? document.body,
  );
}

/**
 * Whether an outside interaction began on an overlay backdrop.
 *
 * @internal
 * @param event - A dismissable layer's outside-interaction event.
 * @returns Whether its original event targets a backdrop.
 */
function isBackdropEvent(event: { readonly detail: { readonly originalEvent: Event } }): boolean {
  const { target } = event.detail.originalEvent;
  return target instanceof Element && target.closest('[data-slot="overlay-backdrop"]') !== null;
}

/**
 * The open state a menu's content shares with its root, for the backdrop under the content.
 *
 * @internal
 */
type MenuBackdropState = { readonly isOpen: boolean; readonly close: () => void };

/** @internal */
const MenuBackdropContext = React.createContext<MenuBackdropState | undefined>(undefined);

/** A dismissable layer's outside pointer or focus event. */
type OutsideInteraction = {
  readonly detail: { readonly originalEvent: Event };
  readonly defaultPrevented: boolean;
  preventDefault(): void;
};

/**
 * Closes a menu whose outside press landed on its backdrop, as a modal menu closes: through the root, with the
 * interaction cancelled so Radix keeps focus-return to the trigger (a non-modal menu otherwise leaves focus where the
 * press went). A caller's own `onInteractOutside` runs first and can keep the menu open by cancelling.
 *
 * @internal
 * @param backdrop - The menu's backdrop state, or undefined when the menu has none.
 * @param onInteractOutside - The caller's own handler.
 * @returns The content's `onInteractOutside` handler.
 */
function closeOnBackdrop<T extends OutsideInteraction>(
  backdrop: MenuBackdropState | undefined,
  onInteractOutside: ((event: T) => void) | undefined,
): (event: T) => void {
  return (event) => {
    onInteractOutside?.(event);
    if (event.defaultPrevented || backdrop === undefined || !isBackdropEvent(event)) {
      return;
    }
    event.preventDefault();
    backdrop.close();
  };
}

export type { MenuBackdropState };
export { MenuBackdropContext, OverlayBackdrop, closeOnBackdrop, isBackdropEvent };
