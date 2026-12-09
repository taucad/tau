import { createContext, useContext, useSyncExternalStore } from 'react';
import { useFullscreenElement } from '#hooks/use-fullscreen-element.js';

/** Responsive viewport supplied by embedded hosts. */
export const responsiveSurfaceContext = createContext<
  { readonly isMobile: boolean; readonly container: HTMLElement | undefined } | undefined
>(undefined);

/** Marks the application's one overlay root (`OverlayRoot`). */
export const overlayRootSelector = '[data-slot="overlay-root"]';

let overlayRoot: HTMLElement | undefined;
/** Whether the last lookup found no overlay root; cleared when one is published, so a miss is searched for once. */
let isOverlayRootMissing = false;
const overlayRootListeners = new Set<() => void>();

/**
 * Find the application's overlay root: the persistent element every portal mounts in, so opening an overlay adds
 * nothing to `<body>` (I4). Looked up once and again only when the one found has left the document; a miss is kept
 * until an `OverlayRoot` mounts and publishes itself, so a document without one is not searched on every render.
 *
 * @internal
 * @returns The overlay root, or undefined on the server or in a document that renders none.
 */
export function getOverlayRoot(): HTMLElement | undefined {
  if (typeof document === 'undefined') {
    return undefined;
  }
  if (overlayRoot?.isConnected !== true && !isOverlayRootMissing) {
    overlayRoot = document.querySelector<HTMLElement>(overlayRootSelector) ?? undefined;
    isOverlayRootMissing = overlayRoot === undefined;
  }
  return overlayRoot;
}

/**
 * Tell every overlay that the overlay root mounted or left, so one rendered before it (a document rendered on the
 * client in one commit) moves into it.
 *
 * @internal
 * @param element - The overlay root, or undefined when it unmounts.
 */
export function publishOverlayRoot(element: HTMLElement | undefined): void {
  overlayRoot = element;
  isOverlayRootMissing = false;
  for (const listener of overlayRootListeners) {
    listener();
  }
}

const subscribeToOverlayRoot = (onChange: () => void): (() => void) => {
  overlayRootListeners.add(onChange);
  return () => {
    overlayRootListeners.delete(onChange);
  };
};

/* The server renders no portal, so its answer is never compared; a hydrating client reads the root the server wrote. */
const useOverlayRoot = (): HTMLElement | undefined =>
  useSyncExternalStore(subscribeToOverlayRoot, getOverlayRoot, getOverlayRoot);

/**
 * Read the portal container of an embedded responsive surface, or else the application's overlay root.
 * @returns The surface container, then the overlay root; undefined (the document body) when there is neither.
 * @public
 */
export function useResponsiveSurfaceContainer(): HTMLElement | undefined {
  const surface = useContext(responsiveSurfaceContext)?.container;
  const root = useOverlayRoot();
  return surface ?? root;
}

/**
 * Read the container of an embedded responsive surface alone, as the bounds a menu keeps inside.
 * @internal
 * @returns The surface container, or undefined for the application document.
 */
export function useEmbeddedSurfaceContainer(): HTMLElement | undefined {
  return useContext(responsiveSurfaceContext)?.container;
}

/**
 * Where a portalled overlay mounts: an embedded surface's container, else the native fullscreen element (so the
 * overlay stays visible in fullscreen), else the overlay root.
 * @internal
 * @returns The container, or undefined (the document body) when there is none of them.
 */
export function useOverlayContainer(): Element | undefined {
  const surface = useEmbeddedSurfaceContainer();
  const fullscreenElement = useFullscreenElement();
  const root = useOverlayRoot();
  return surface ?? fullscreenElement ?? root;
}
