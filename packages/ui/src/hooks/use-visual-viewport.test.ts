// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installVisualViewportVariables,
  readSoftKeyboardFrame,
  readVisualViewport,
  subscribeVisualViewport,
  useVisualViewport,
  useVisualViewportVariables,
} from '#hooks/use-visual-viewport.js';

/** A stand-in for `window.visualViewport`: an event target whose geometry a test sets. */
class FakeVisualViewport extends EventTarget {
  public height = 844;
  public offsetTop = 0;
  public scale = 1;

  /** Move the viewport and fire the event iOS fires for it. */
  public set(next: { readonly height?: number; readonly offsetTop?: number; readonly scale?: number }): void {
    Object.assign(this, next);
    this.dispatchEvent(new Event(next.height === undefined ? 'scroll' : 'resize'));
  }
}

const root = (): CSSStyleDeclaration => document.documentElement.style;

describe('use-visual-viewport', () => {
  let viewport: FakeVisualViewport;

  beforeEach(() => {
    viewport = new FakeVisualViewport();
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('innerHeight', 844);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should read the visible frame and keep one snapshot per distinct frame', () => {
    viewport.set({ height: 500, offsetTop: 120.4 });

    const first = readVisualViewport();

    expect(first).toEqual({ top: 120, height: 500 });
    expect(readVisualViewport()).toBe(first);
  });

  it('should read no frame while pinch-zoomed or without a visual viewport', () => {
    viewport.set({ scale: 2, height: 400 });

    expect(readVisualViewport()).toBeUndefined();

    vi.stubGlobal('visualViewport', undefined);

    expect(readVisualViewport()).toBeUndefined();
  });

  it('should report a keyboard frame only when the visual viewport is at least 120px shorter', () => {
    viewport.set({ height: 780 });

    expect(readSoftKeyboardFrame()).toBeUndefined();

    viewport.set({ height: 480, offsetTop: 200 });

    expect(readSoftKeyboardFrame()).toEqual({ top: 200, bottom: 680 });
  });

  it('should notify on both resize and pan', () => {
    const onChange = vi.fn();
    const unsubscribe = subscribeVisualViewport(onChange);

    viewport.set({ height: 500 });
    viewport.set({ offsetTop: 40 });
    unsubscribe();
    viewport.set({ offsetTop: 80 });

    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('should follow the visual viewport from a hook', () => {
    const { result, rerender } = renderHook(() => useVisualViewport());

    expect(result.current).toEqual({ top: 0, height: 844 });

    viewport.set({ height: 480, offsetTop: 300 });
    rerender();

    expect(result.current).toEqual({ top: 300, height: 480 });
  });

  it('should publish the visual viewport as CSS variables while any install holds them', () => {
    const releaseRoot = installVisualViewportVariables();
    const releaseSurface = installVisualViewportVariables();

    expect(root().getPropertyValue('--visual-viewport-height')).toBe('844px');
    expect(root().getPropertyValue('--visual-viewport-top')).toBe('0px');

    viewport.set({ height: 480 });
    viewport.set({ offsetTop: 260 });

    expect(root().getPropertyValue('--visual-viewport-height')).toBe('480px');
    expect(root().getPropertyValue('--visual-viewport-top')).toBe('260px');

    releaseSurface();
    releaseSurface();

    expect(root().getPropertyValue('--visual-viewport-height')).toBe('480px');

    releaseRoot();

    expect(root().getPropertyValue('--visual-viewport-height')).toBe('');
    expect(root().getPropertyValue('--visual-viewport-top')).toBe('');
  });

  it('should drop the variables while pinch-zoomed, so surfaces fall back to the layout viewport', () => {
    const release = installVisualViewportVariables();

    viewport.set({ scale: 2, height: 422 });

    expect(root().getPropertyValue('--visual-viewport-height')).toBe('');

    release();
  });

  it('should install the variables for as long as the hook is mounted', () => {
    const { unmount } = renderHook(() => {
      useVisualViewportVariables();
    });

    expect(root().getPropertyValue('--visual-viewport-height')).toBe('844px');

    unmount();

    expect(root().getPropertyValue('--visual-viewport-height')).toBe('');
  });
});
