import * as React from 'react';
import { publishOverlayRoot } from '#hooks/responsive-surface.js';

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

export { OverlayRoot };
