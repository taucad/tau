import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  observeViewerWidth,
  publishViewerWidth,
  viewerWidthBreakpoints,
  viewerWidthTier,
} from '#shell/viewer-width.js';

describe('viewerWidthTier', () => {
  it.each([
    { width: 0, tier: 'xs' },
    { width: 319, tier: 'xs' },
    { width: 319.5, tier: 'xs' },
    { width: 320, tier: 'sm' },
    { width: 321, tier: 'sm' },
    { width: 419, tier: 'sm' },
    { width: 420, tier: 'md' },
    { width: 519, tier: 'md' },
    { width: 520, tier: 'lg' },
    { width: 521, tier: 'lg' },
    { width: 575, tier: 'lg' },
    { width: 576, tier: 'xl' },
    { width: 1920, tier: 'xl' },
  ] as const)('should put a $width px viewer in the $tier tier', ({ width, tier }) => {
    expect(viewerWidthTier(width)).toBe(tier);
  });

  it('should start the tiers at the widths the viewer layout changes at: 20rem, 420px, 520px and 36rem', () => {
    expect(viewerWidthBreakpoints).toEqual({ sm: 320, md: 420, lg: 520, xl: 576 });
  });
});

describe('publishViewerWidth', () => {
  /** A stand-in element that counts writes to its `data-viewer-width` attribute. */
  const createElement = (): { dataset: DOMStringMap; writes: string[] } => {
    const writes: string[] = [];
    let value: string | undefined;
    const dataset: DOMStringMap = {};
    Object.defineProperty(dataset, 'viewerWidth', {
      enumerable: true,
      get: () => value,
      set: (next: string) => {
        writes.push(next);
        value = next;
      },
    });
    return { dataset, writes };
  };

  it('should write the tier on the first width', () => {
    const element = createElement();
    publishViewerWidth(element, 640);
    expect(element.dataset['viewerWidth']).toBe('xl');
    expect(element.writes).toEqual(['xl']);
  });

  it('should write only when the tier changes, not at every width', () => {
    const element = createElement();
    for (const width of [640, 630, 600, 577, 576, 575, 560, 521, 520, 519, 500, 321, 319, 300, 319, 321]) {
      publishViewerWidth(element, width);
    }
    expect(element.writes).toEqual(['xl', 'lg', 'md', 'sm', 'xs', 'sm']);
  });

  it('should write into a real element as the attribute the tier variants read', () => {
    const element = document.createElement('div');
    publishViewerWidth(element, 319);
    expect(element.dataset['viewerWidth']).toBe('xs');
    publishViewerWidth(element, 521);
    expect(element.dataset['viewerWidth']).toBe('lg');
    expect(element).toHaveAttribute('data-viewer-width', 'lg');
  });
});

describe('observeViewerWidth', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should publish the tier from the observer entries and stop observing on cleanup', () => {
    let deliver: ((entries: Array<{ contentRect: { width: number } }>) => void) | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        public constructor(callback: typeof deliver) {
          deliver = callback;
        }

        public observe(): void {
          // The test delivers entries itself.
        }

        public disconnect(): void {
          disconnect();
        }
      },
    );
    const element = document.createElement('div');
    const cleanup = observeViewerWidth(element);
    deliver?.([{ contentRect: { width: 419 } }]);
    expect(element.dataset['viewerWidth']).toBe('sm');
    deliver?.([{ contentRect: { width: 420 } }]);
    expect(element.dataset['viewerWidth']).toBe('md');
    expect(cleanup).toBeTypeOf('function');
    cleanup?.();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
