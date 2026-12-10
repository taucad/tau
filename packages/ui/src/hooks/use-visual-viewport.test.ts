// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installVisualViewportVariables,
  readSoftKeyboardFrame,
  readVisualViewport,
  subscribeVisualViewport,
  useVisualViewport,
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

  it('should publish the visual viewport on the element it is given and nothing on the document element', () => {
    const surface = document.createElement('div');
    const release = installVisualViewportVariables(surface);

    expect(surface.style.getPropertyValue('--visual-viewport-height')).toBe('844px');
    expect(surface.style.getPropertyValue('--visual-viewport-top')).toBe('0px');

    viewport.set({ height: 480 });
    viewport.set({ offsetTop: 260 });

    expect(surface.style.getPropertyValue('--visual-viewport-height')).toBe('480px');
    expect(surface.style.getPropertyValue('--visual-viewport-top')).toBe('260px');
    expect(root().getPropertyValue('--visual-viewport-height')).toBe('');
    expect(root().getPropertyValue('--visual-viewport-top')).toBe('');
    expect(document.documentElement.getAttribute('style')).toBeNull();

    release();
  });

  it('should remove the variables and stop following the viewport on release, once', () => {
    const first = document.createElement('div');
    const second = document.createElement('div');
    const releaseFirst = installVisualViewportVariables(first);
    const releaseSecond = installVisualViewportVariables(second);

    releaseFirst();
    releaseFirst();
    viewport.set({ height: 500 });

    expect(first.style.getPropertyValue('--visual-viewport-height')).toBe('');
    expect(first.style.getPropertyValue('--visual-viewport-top')).toBe('');
    expect(second.style.getPropertyValue('--visual-viewport-height')).toBe('500px');

    releaseSecond();

    expect(second.style.getPropertyValue('--visual-viewport-height')).toBe('');
  });

  it('should drop the variables while pinch-zoomed, so surfaces fall back to the layout viewport', () => {
    const surface = document.createElement('div');
    const release = installVisualViewportVariables(surface);

    viewport.set({ scale: 2, height: 422 });

    expect(surface.style.getPropertyValue('--visual-viewport-height')).toBe('');

    release();
  });

  it('should register both variables once as non-inherited, so a write restyles the surface element alone', async () => {
    const registerProperty = vi.fn();
    vi.stubGlobal('CSS', { registerProperty });
    vi.resetModules();
    const fresh = await import('#hooks/use-visual-viewport.js');
    const releases = [
      fresh.installVisualViewportVariables(document.createElement('div')),
      fresh.installVisualViewportVariables(document.createElement('div')),
    ];

    expect(registerProperty.mock.calls).toEqual([
      [{ name: '--visual-viewport-height', syntax: '*', inherits: false }],
      [{ name: '--visual-viewport-top', syntax: '*', inherits: false }],
    ]);

    for (const release of releases) {
      release();
    }
  });
});
