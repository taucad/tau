import { describe, expect, it } from 'vitest';

import type { Rgb } from '#board-colors.js';
import { solderMaskPresets } from '#board-colors.js';
import { maskOverCopper, maskOverHole } from '#engine/mask-optics.js';

const toLinear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);

/** Relative luminance of an sRGB colour, from its linear channels. */
const luminance = ([r, g, b]: Rgb): number => 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);

/** HSV hue in degrees. */
const hueOf = ([r, g, b]: Rgb): number => {
  const max = Math.max(r, g, b);
  const span = max - Math.min(r, g, b);
  if (span === 0) {
    return 0;
  }
  const sector = max === r ? ((g - b) / span) % 6 : max === g ? (b - r) / span + 2 : (r - g) / span + 4;
  return (sector * 60 + 360) % 360;
};

describe('mask optics', () => {
  it('should lift green over copper into the trace-to-mask contrast and yellow shift of photographed boards', () => {
    const green = solderMaskPresets['green']!;
    const overCopper = maskOverCopper(green);

    // Photographs of green boards: a trace is 2.1 to 2.7 times the mask's luminance, its hue 5° to 25° yellower.
    const contrast = luminance(overCopper) / luminance(green);
    expect(contrast).toBeGreaterThan(1.9);
    expect(contrast).toBeLessThan(2.7);
    const shift = hueOf(green) - hueOf(overCopper);
    expect(shift).toBeGreaterThan(5);
    expect(shift).toBeLessThan(30);
  });

  it('should hide copper under a black mask', () => {
    const black = solderMaskPresets['black']!;
    const overCopper = maskOverCopper(black);

    for (const channel of [0, 1, 2] as const) {
      expect(Math.abs(overCopper[channel] - black[channel])).toBeLessThan(0.01);
    }
  });

  it.each(['green', 'red', 'blue', 'purple'])('should darken the %s mask over an open drill', (name) => {
    const mask = solderMaskPresets[name]!;

    expect(luminance(maskOverHole(mask))).toBeLessThan(0.5 * luminance(mask));
    expect(luminance(maskOverHole(mask))).toBeGreaterThan(0);
  });

  it('should stay within the sRGB gamut', () => {
    for (const mask of Object.values(solderMaskPresets)) {
      for (const value of [...maskOverCopper(mask), ...maskOverHole(mask)]) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  });
});
