import { describe, expect, it } from 'vitest';

import type { Rgb } from '#board-colors.js';
import { solderMaskPresets } from '#board-colors.js';
import { laminateInOpening, maskOverCopper, maskOverHole, maskScattering } from '#engine/mask-optics.js';

const toLinear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);

/** Relative luminance of an sRGB colour, from its linear channels. */
const luminance = ([r, g, b]: Rgb): number => 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);

/** Relative luminance of a linear colour. */
const linearLuminance = ([r, g, b]: Rgb): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** HSV chroma: the spread between the brightest and darkest channel. */
const chromaOf = (rgb: Rgb): number => Math.max(...rgb) - Math.min(...rgb);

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

    // Carbon black absorbs what copper would return.
    for (const channel of [0, 1, 2] as const) {
      expect(Math.abs(overCopper[channel] - black[channel])).toBeLessThan(0.01);
    }
  });

  it('should hide copper under the titanium white mask without tinting it', () => {
    const white = solderMaskPresets['white']!;
    const overCopper = maskOverCopper(white);

    // A rutile-loaded white scatters light back before it reaches the copper: within 5% in luminance and with no
    // more colour than a near-neutral white has, where a thin layer would let copper's red through as pink.
    const contrast = luminance(overCopper) / luminance(white);
    expect(contrast).toBeGreaterThan(0.95);
    expect(contrast).toBeLessThan(1.05);
    expect(chromaOf(overCopper)).toBeLessThan(0.04);
    expect(luminance(maskOverHole(white))).toBeGreaterThan(0.95 * luminance(white));
  });

  it('should show copper under the translucent yellow mask, lighter and warmer', () => {
    const yellow = solderMaskPresets['yellow']!;
    const overCopper = maskOverCopper(yellow);

    // A yellow mask shows its traces about as well as green: lighter, and toward orange as copper adds red.
    expect(luminance(overCopper) / luminance(yellow)).toBeGreaterThan(1.3);
    expect(hueOf(overCopper)).toBeLessThan(hueOf(yellow) - 10);
    expect(overCopper[0] - overCopper[2]).toBeGreaterThan(yellow[0] - yellow[2]);
  });

  it('should scatter as only the filler does in dark and dyed masks, and most in white', () => {
    const scattering = (name: string): number => maskScattering(solderMaskPresets[name]!);

    for (const name of ['green', 'red', 'blue', 'purple', 'black', 'yellow']) {
      expect(scattering(name), name).toBeCloseTo(0.1, 6);
    }
    // A rutile load of about 0.2 by volume scatters 1.2 per µm, 26.4 over 22 µm; white carries most of it.
    expect(scattering('white')).toBeGreaterThan(15);
    expect(scattering('white')).toBeLessThan(26.5);
  });

  it('should infer more scattering from a lighter custom colour, and less from a more saturated one', () => {
    const greys = [0.2, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1].map((value) => maskScattering([value, value, value]));
    for (const [index, scatter] of greys.entries()) {
      expect(scatter).toBeGreaterThanOrEqual(greys[index - 1] ?? 0);
    }
    expect(greys.at(-1)).toBeGreaterThan(20);
    // The same brightest channel, less light in the others.
    expect(maskScattering([0.9, 0.9, 0.2])).toBeLessThan(maskScattering([0.9, 0.9, 0.9]));
  });

  it('should hide copper under a light custom colour and show it under a dark one', () => {
    for (const [mask, low, high] of [
      [[0.88, 0.88, 0.88], 0.95, 1.05],
      [[0.16, 0.29, 0.42], 1.8, 2.8],
    ] as const) {
      const contrast = luminance(maskOverCopper(mask)) / luminance(mask);
      expect(contrast).toBeGreaterThan(low);
      expect(contrast).toBeLessThan(high);
    }
  });

  it.each(['green', 'red', 'blue', 'purple', 'yellow'])('should darken the %s mask over an open drill', (name) => {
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

describe('bare laminate in a mask opening', () => {
  /** Bare laminate far from any mask or copper, linear. */
  const open: Rgb = [0.24, 0.22, 0.1];
  const presets = Object.entries(solderMaskPresets);

  it.each<[string, Rgb, Rgb]>([
    ['green', solderMaskPresets['green']!, [0.0332, 0.0974, 0.0194]],
    ['dark green', [0x1f / 255, 0x32 / 255, 0x27 / 255], [0.0292, 0.0527, 0.0275]],
    ['red', solderMaskPresets['red']!, [0.201, 0.008, 0.004]],
    ['blue', solderMaskPresets['blue']!, [0.008, 0.028, 0.1]],
    ['purple', solderMaskPresets['purple']!, [0.08, 0.012, 0.1]],
    ['black', solderMaskPresets['black']!, [0.008, 0.007, 0.003]],
    ['white', solderMaskPresets['white']!, [0.024, 0.023, 0.009]],
    ['yellow', solderMaskPresets['yellow']!, [0.24, 0.18, 0.003]],
  ])('should show the light one pass of a %s mask lets into a 50 µm clearance', (_, mask, expected) => {
    for (const [index, value] of laminateInOpening(mask, 0.05).entries()) {
      expect(Math.abs(value - expected[index]!)).toBeLessThan(0.0006);
    }
  });

  it.each(presets)('should lighten with the width of an opening in a %s mask, up to open laminate', (_, mask) => {
    const widths = [0, 0.025, 0.05, 0.1, 0.5, 2, 10, 1e3];
    const luminances = widths.map((width) => linearLuminance(laminateInOpening(mask, width)));
    for (const [index, value] of luminances.entries()) {
      expect(value).toBeGreaterThan(luminances[index - 1] ?? 0);
    }
    expect(luminances.at(-1)).toBeGreaterThan(0.99 * linearLuminance(open));
    for (const [index, value] of laminateInOpening(mask, Number.POSITIVE_INFINITY).entries()) {
      expect(value).toBeCloseTo(open[index]!, 12);
    }
  });

  it('should hardly depend on how far a mask is misregistered', () => {
    const green = solderMaskPresets['green']!;
    const [narrow, wide] = [0.025, 0.075].map((width) => linearLuminance(laminateInOpening(green, width)));
    expect(wide! / narrow!).toBeLessThan(1.1);
  });

  it('should be dark under a mask that hides the laminate, whether it absorbs light or scatters it back', () => {
    for (const name of ['black', 'white']) {
      const seen = linearLuminance(laminateInOpening(solderMaskPresets[name]!, 0.05));
      expect(seen, name).toBeLessThan(0.15 * linearLuminance(open));
    }
  });
});
