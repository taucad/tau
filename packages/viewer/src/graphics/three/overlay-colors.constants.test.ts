import { Color } from 'three';
import { describe, expect, it } from 'vitest';
import { readViewportGizmoStyle } from '#graphics/three/controls/viewport-gizmo-cube-style.js';
import { axesHelperColors, viewportAxisColors } from '#graphics/three/overlay-colors.constants.js';

const channels = (value: string): [number, number, number] => {
  const { r, g, b } = new Color(value);
  return [r, g, b];
};

describe('viewportAxisColors', () => {
  it('should keep the stock axis tints in the light scheme', () => {
    expect(viewportAxisColors({ colorScheme: 'light', isHighContrast: false })).toEqual(axesHelperColors);
    expect(viewportAxisColors({ colorScheme: 'light', isHighContrast: true })).toEqual(axesHelperColors);
  });

  it('should lift each axis toward a light neutral in the dark scheme, more so in high contrast', () => {
    const dark = viewportAxisColors({ colorScheme: 'dark', isHighContrast: false });
    const highContrast = viewportAxisColors({ colorScheme: 'dark', isHighContrast: true });
    for (const axis of ['x', 'y', 'z'] as const) {
      const stock = channels(axesHelperColors[axis]);
      const lifted = channels(dark[axis]);
      const lightest = channels(highContrast[axis]);
      for (const [index, value] of stock.entries()) {
        expect(lifted[index]).toBeGreaterThan(value);
        expect(lightest[index]).toBeGreaterThanOrEqual(lifted[index]!);
      }
    }
  });

  it('should give the view cube triad the colours the scene axes draw', () => {
    for (const colorScheme of ['light', 'dark'] as const) {
      for (const isHighContrast of [false, true]) {
        const style = readViewportGizmoStyle({
          container: document.createElement('div'),
          colorScheme,
          isHighContrast,
          accentColor: '#3b82f6',
        });
        expect(style.axes).toEqual(viewportAxisColors({ colorScheme, isHighContrast }));
      }
    }
  });
});
