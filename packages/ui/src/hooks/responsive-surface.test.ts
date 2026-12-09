import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, renderHook } from '@testing-library/react';
import { OverlayRoot } from '#components/overlay-root.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';
import {
  useEmbeddedSurfaceContainer,
  useOverlayContainer,
  useResponsiveSurfaceContainer,
} from '#hooks/responsive-surface.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const mountOverlayRoot = (): HTMLElement => {
  render(createElement(OverlayRoot));
  const root = document.querySelector<HTMLElement>('[data-slot="overlay-root"]');
  if (root === null) {
    throw new Error('The overlay root did not render.');
  }
  return root;
};

describe('useResponsiveSurfaceContainer', () => {
  it('should fall back to the overlay root when no embedded surface is provided', () => {
    const root = mountOverlayRoot();
    const { result } = renderHook(() => useResponsiveSurfaceContainer());
    expect(result.current).toBe(root);
  });

  it('should prefer an embedded surface container to the overlay root', () => {
    mountOverlayRoot();
    const surface = document.createElement('div');
    const { result } = renderHook(() => useResponsiveSurfaceContainer(), {
      wrapper: ({ children }) =>
        createElement(ResponsiveSurfaceProvider, { isMobile: false, container: surface }, children),
    });
    expect(result.current).toBe(surface);
  });

  it('should return undefined, the document body, when the document renders no overlay root', () => {
    const { result } = renderHook(() => useResponsiveSurfaceContainer());
    expect(result.current).toBeUndefined();
  });

  it('should not search the document again on each render of a document that renders no overlay root', () => {
    const search = vi.spyOn(document, 'querySelector');
    const { rerender, result } = renderHook(() => useResponsiveSurfaceContainer());
    const searches = search.mock.calls.length;
    rerender();
    rerender();
    expect(result.current).toBeUndefined();
    expect(search.mock.calls.length).toBe(searches);
  });

  it('should find an overlay root that mounts after a lookup missed', () => {
    const { result } = renderHook(() => useResponsiveSurfaceContainer());
    expect(result.current).toBeUndefined();
    const root = mountOverlayRoot();
    expect(result.current).toBe(root);
  });

  it('should find the overlay root again after the one it found left the document', () => {
    const first = mountOverlayRoot();
    expect(renderHook(() => useResponsiveSurfaceContainer()).result.current).toBe(first);
    cleanup();
    expect(first.isConnected).toBe(false);
    const second = mountOverlayRoot();
    expect(renderHook(() => useResponsiveSurfaceContainer()).result.current).toBe(second);
  });
});

describe('useOverlayContainer', () => {
  it('should mount overlays in the overlay root of a windowed document', () => {
    const root = mountOverlayRoot();
    expect(renderHook(() => useOverlayContainer()).result.current).toBe(root);
  });

  it('should keep the embedded surface alone as the bounds a menu stays inside', () => {
    mountOverlayRoot();
    expect(renderHook(() => useEmbeddedSurfaceContainer()).result.current).toBeUndefined();
  });
});
