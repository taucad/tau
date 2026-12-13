import * as React from 'react';
import { createPortal } from 'react-dom';
import { publishOverlayRoot, useHasHydrated, useOverlayContainer } from '#hooks/responsive-surface.js';

/**
 * The application's one overlay root: a persistent, empty element after the application, rendered once by the
 * document. Every `@taucad/ui` portal (menus, popovers, tooltips, selects, dialogs, sheets, drawers, coach marks) mounts
 * inside it, so opening or closing an overlay adds and removes nothing in `<body>` and no style outside the overlay's
 * own subtree is recalculated (I4). Without one, portals fall back to `<body>`.
 *
 * @public
 * @example <caption>Render the overlay root last in the document body.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { OverlayRoot } from '@taucad/ui/components/overlay-root';
 *
 * createElement('body', null, createElement('main'), createElement(OverlayRoot));
 * ```
 */
function OverlayRoot(): React.JSX.Element {
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React hands a ref null when its node unmounts.
  const publish = React.useCallback((element: HTMLDivElement | null) => {
    publishOverlayRoot(element ?? undefined);
  }, []);
  return <div ref={publish} data-slot='overlay-root' />;
}

/**
 * Mounts its children in the overlay root with every other overlay (an embedded surface's container or the native
 * fullscreen element where there is one, `<body>` only when there is no root). Overlays at one z-index stack by the
 * order they mount, so an overlay opened from another (a sheet from the phone sidebar, a menu from a sheet) shows above
 * it. A portal straight into `<body>` comes after the root and covers what opens from it; `tau-lint/no-body-portal`
 * blocks those.
 *
 * @public
 * @example <caption>Portal a hand-built overlay into the overlay root.</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { OverlayPortal } from '@taucad/ui/components/overlay-root';
 *
 * createElement(OverlayPortal, null, createElement('div', { role: 'dialog' }));
 * ```
 * @param props - The overlay to mount.
 * @param props.children - The overlay's content.
 * @returns The portalled children, or nothing on the server and until hydration has finished.
 */
function OverlayPortal({ children }: { readonly children: React.ReactNode }): React.ReactNode {
  const container = useOverlayContainer();
  const hasHydrated = useHasHydrated();
  if (!hasHydrated) {
    return undefined;
  }
  return createPortal(children, container ?? document.body);
}

export { OverlayPortal, OverlayRoot };
