/**
 * Board colours shared by the 3D presentation board and the PCB view's fabrication palette, so
 * both read a board's `solderMaskColor` and `silkscreenColor` the same way.
 */

/** sRGB, 0–1 per channel. */
export type Rgb = readonly [number, number, number];

/** Solder mask presets: the props' `BoardColorPreset` names, as fabricators' typical mask colours. */
export const solderMaskPresets: Readonly<Record<string, Rgb>> = {
  green: [0.03, 0.27, 0.12],
  red: [0.55, 0.05, 0.05],
  blue: [0.03, 0.12, 0.42],
  purple: [0.27, 0.07, 0.42],
  black: [0.035, 0.035, 0.04],
  white: [0.9, 0.9, 0.88],
  yellow: [0.85, 0.7, 0.05],
};

export const silkscreenPresets: Readonly<Record<string, Rgb>> = {
  white: [0.93, 0.93, 0.9],
  black: [0.04, 0.04, 0.04],
  yellow: [0.92, 0.82, 0.2],
};

/** A preset name, `#rrggbb` or `rgb()`/`rgba()` colour; anything else is `undefined`. */
export const parseCssColor = (value: unknown, presets: Readonly<Record<string, Rgb>>): Rgb | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const key = value.trim().toLowerCase();
  const preset = presets[key];
  if (preset) {
    return preset;
  }
  const hex = /^#([\da-f]{6})$/u.exec(key)?.[1];
  if (hex) {
    return [
      Number.parseInt(hex.slice(0, 2), 16) / 255,
      Number.parseInt(hex.slice(2, 4), 16) / 255,
      Number.parseInt(hex.slice(4, 6), 16) / 255,
    ];
  }
  const rgb = /^rgba?\(([^)]+)\)$/u.exec(key)?.[1];
  if (rgb) {
    const [r = 0, g = 0, b = 0] = rgb.split(',').map((part) => Number.parseFloat(part) / 255);
    return [r, g, b];
  }
  return undefined;
};

export const lighten = (rgb: Rgb, amount: number): Rgb => [
  rgb[0] + (1 - rgb[0]) * amount,
  rgb[1] + (1 - rgb[1]) * amount,
  rgb[2] + (1 - rgb[2]) * amount,
];

/**
 * How much of a solder mask's own colour hides the copper under it, per preset: 1 is opaque, so the mask over copper
 * keeps the base colour and a trace shows only as the mask's raised ridge. Green, red, blue, purple and yellow LPI
 * masks are translucent, and copper lights them from beneath; black and white are pigmented to be opaque. These are
 * presentation estimates ordered as fabricators' photographs of each colour show trace contrast, not measured
 * transmittances.
 */
export const solderMaskOpacity: Readonly<Record<string, number>> = {
  green: 0.5,
  red: 0.55,
  blue: 0.6,
  purple: 0.6,
  yellow: 0.55,
  black: 1,
  white: 1,
};

/** An authored mask colour that is not a preset is taken as a translucent LPI mask. */
const customMaskOpacity = 0.55;

/** Bare copper seen through a mask, sRGB. */
const copperUnderMask: Rgb = [0.85, 0.47, 0.32];

/**
 * A mask's colour where it covers copper: the base colour mixed, by the mask's translucency, toward the colour of
 * copper filtered through it (the channel-wise geometric mean of mask and copper), so a translucent mask reads
 * lighter and warmer over copper and an opaque one keeps its base colour.
 * @param mask - The mask's base colour.
 * @param opacity - The mask's opacity, 0 to 1.
 * @returns The colour of the mask over copper.
 */
export const maskOverCopper = (mask: Rgb, opacity: number): Rgb => {
  const through = 1 - Math.min(1, Math.max(0, opacity));
  const mix = (base: number, copper: number): number => base + (Math.sqrt(base * copper) - base) * through;
  return [mix(mask[0], copperUnderMask[0]), mix(mask[1], copperUnderMask[1]), mix(mask[2], copperUnderMask[2])];
};

const maskOpacityOf = (value: unknown): number =>
  (typeof value === 'string' ? solderMaskOpacity[value.trim().toLowerCase()] : undefined) ?? customMaskOpacity;

export type BoardColors = {
  maskColor: Rgb;
  bottomMaskColor: Rgb;
  /** The top mask's colour where it covers copper. */
  maskOverCopperColor: Rgb;
  bottomMaskOverCopperColor: Rgb;
  silkColor: Rgb;
  bottomSilkColor: Rgb;
};

/** A `pcb_board`'s mask and silkscreen colours: green mask by default, with white ink on dark masks. */
export const boardColorsOf = (board: Record<string, unknown> | undefined): BoardColors => {
  const topMask = board?.['top_solder_mask_color'] ?? board?.['solder_mask_color'];
  const bottomMask = board?.['bottom_solder_mask_color'] ?? board?.['solder_mask_color'];
  const parsedTop = parseCssColor(topMask, solderMaskPresets);
  const maskColor = parsedTop ?? solderMaskPresets['green']!;
  const maskOpacity = parsedTop ? maskOpacityOf(topMask) : solderMaskOpacity['green']!;
  const parsedBottom = parseCssColor(bottomMask, solderMaskPresets);
  const bottomMaskColor = parsedBottom ?? maskColor;
  const bottomMaskOpacity = parsedBottom ? maskOpacityOf(bottomMask) : maskOpacity;
  const defaultSilk =
    maskColor[0] + maskColor[1] + maskColor[2] > 2 ? silkscreenPresets['black']! : silkscreenPresets['white']!;
  const silkColor =
    parseCssColor(board?.['top_silkscreen_color'] ?? board?.['silkscreen_color'], silkscreenPresets) ?? defaultSilk;
  const bottomSilkColor =
    parseCssColor(board?.['bottom_silkscreen_color'] ?? board?.['silkscreen_color'], silkscreenPresets) ?? silkColor;
  return {
    maskColor,
    bottomMaskColor,
    maskOverCopperColor: maskOverCopper(maskColor, maskOpacity),
    bottomMaskOverCopperColor: maskOverCopper(bottomMaskColor, bottomMaskOpacity),
    silkColor,
    bottomSilkColor,
  };
};
