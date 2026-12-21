/**
 * Presentation materials for component bodies.
 *
 * `circuit-json-to-gltf` gives every part a flat colour with roughness 0.95 and almost no metalness, so leads,
 * terminals and moulded bodies all read as grey clay. This pass gives each part material a physically plausible
 * PBR finish, resolved by where its colour came from:
 *
 * - **KiCad models** (the pack's GLBs, generic bodies, online STEP models) carry KiCad's named material palette.
 *   occt-import-js hands the colours over as linear values, as glTF stores them, so they are decoded to sRGB and
 *   looked up in the palette: a colour is a palette entry (within {@link kicadPaletteTolerance}) or it is not. The
 *   palette entry names the real material (`gold pins` is gold flash, `brown body` is fired MLCC ceramic).
 * - **Authored colours** (footprinter jscad bodies, OBJ and STL models, user GLBs) get a small family classifier.
 *
 * Per-model overrides and the LED lens come from the part's {@link PartAppearance}.
 */

import type { Document, Material, Mesh, Node, Primitive } from '@gltf-transform/core';
import { KHRMaterialsIOR, KHRMaterialsTransmission, KHRMaterialsVolume } from '@gltf-transform/extensions';
import { linearToSrgb, srgbToLinear } from '@taucad/geometry-core';

import type { BandColor } from '#resistor-bands.js';
import { paintColorBands } from '#resistor-bands.js';
import { weldSmoothSeams } from '#smooth-seams.js';

/** An sRGB colour, each channel in `[0, 1]`. @public */
export type Rgb = readonly [number, number, number];

/** A presentation finish. Colours are sRGB; the writer converts them to linear. @public */
export type Finish = {
  readonly color: Rgb;
  readonly metallic: number;
  readonly roughness: number;
  /** Diffused epoxy or glass: transmitted light, tinted by `color` through the part's volume. */
  readonly translucent?: { readonly transmission: number; readonly ior: number };
};

/**
 * KiCad's named 3D material palette: the sRGB diffuse colours of
 * kicad-packages3D-generator `_tools/shaderColors.py`, which KiCad's STEP models are coloured from.
 *
 * `led red` and `led white` are left out: their colours equal `red body` and `white body`, so a STEP colour cannot
 * tell them apart; a part's {@link PartAppearance} lens says which material is the LED lens instead. `led grey`
 * is left out for the same reason (it sits 0.02 from `grey body`).
 *
 * @public
 */
export const kicadPalette = {
  'metal grey pins': [0.824, 0.82, 0.781],
  'gold pins': [0.859, 0.738, 0.496],
  'black body': [0.148, 0.145, 0.145],
  'resistor black body': [0.082, 0.086, 0.094],
  'grey body': [0.273, 0.273, 0.273],
  'dark grey body': [0.25, 0.262, 0.281],
  'brown body': [0.379, 0.27, 0.215],
  'light brown body': [0.883, 0.711, 0.492],
  'blue body': [0.137, 0.402, 0.727],
  'green body': [0.34, 0.68, 0.445],
  'dark green body': [0.136, 0.191, 0.122],
  'orange body': [0.809, 0.426, 0.148],
  'red body': [0.7, 0.1, 0.05],
  'pink body': [0.578, 0.336, 0.352],
  'yellow body': [0.832, 0.68, 0.066],
  'white body': [0.895, 0.891, 0.813],
  'light brown label': [0.691, 0.664, 0.598],
  'led green': [0.401, 0.7, 0.15],
  'led blue': [0.101, 0.25, 0.7],
  'led yellow': [0.98, 0.84, 0.066],
  'led black': [0.1, 0.05, 0.1],
  'glass grey': [0.401, 0.442, 0.459],
  'glass gold': [0.567, 0.581, 0.581],
  'glass blue': [0, 0.631, 0.748],
  'glass green': [0, 0.75, 0.44],
  'glass orange': [0.75, 0.44, 0],
  'metal grey': [0.298, 0.298, 0.298],
  'pcb green': [0.07, 0.3, 0.12],
  'pcb blue': [0.07, 0.12, 0.3],
  'pcb black': [0.16, 0.16, 0.16],
  'metal aluminum': [0.372, 0.372, 0.373],
  'metal bronze': [0.714, 0.428, 0.181],
  'metal silver': [0.508, 0.508, 0.508],
  'metal copper': [0.704, 0.27, 0.083],
} as const satisfies Record<string, Rgb>;

/** A KiCad palette colour name. @public */
export type KicadColorName = keyof typeof kicadPalette;

/**
 * A finish a part's appearance can name: a KiCad palette entry's finish, or `glass`, `lens` and `leadframe`, which
 * take the material's own colour as their tint.
 *
 * @public
 */
export type FinishName = KicadColorName | 'glass' | 'lens' | 'leadframe';

/** The largest sRGB distance at which a decoded colour is a palette entry. @public */
export const kicadPaletteTolerance = 0.06;

/**
 * The largest sRGB distance at which a user glTF's colour is taken for a KiCad palette entry: the 8-bit rounding a
 * KiCad export can add, and no more, so only a colour KiCad wrote, and no authored colour near one, reads as KiCad's.
 *
 * @public
 */
export const kicadExportTolerance = 0.015;

const dielectric = (color: Rgb, roughness: number): Finish => ({ color, metallic: 0, roughness });
const metal = (color: Rgb, roughness: number): Finish => ({ color, metallic: 1, roughness });
// Water-clear epoxy: a polished, fully transmissive lens tinted through its volume. The board shows through the
// dome, refracted, as it does through a real clear LED. A diffused lens would need KHR_materials_diffuse_transmission,
// which three.js does not render.
const lensFinish = (color: Rgb): Finish => ({
  color,
  metallic: 0,
  roughness: 0.05,
  translucent: { transmission: 1, ior: 1.5 },
});
const glassFinish = (color: Rgb): Finish => ({
  color,
  metallic: 0,
  roughness: 0.1,
  translucent: { transmission: 0.6, ior: 1.5 },
});

/**
 * Measured normal-incidence reflectance (F0) of the metals parts are plated with, in linear RGB, the space glTF's
 * base colour is stored in. Gold, copper, aluminium, silver and iron are the measured values of Hoffman, "Physics and
 * Math of Shading" (SIGGRAPH 2015), as tabulated in Real-Time Rendering 4th ed., table 9.2. Tin and stainless steel
 * are not in that table and are estimates: bright tin a little under aluminium, stainless a little over iron.
 *
 * They are written linear here and encoded to sRGB once ({@link measuredMetal}): a linear F0 used as an sRGB colour
 * is decoded a second time, which leaves gold orange and copper dark red, and either reads as paint, not metal.
 *
 * @public
 */
export const metalReflectance = {
  gold: [1, 0.766, 0.336],
  copper: [0.955, 0.638, 0.538],
  aluminium: [0.913, 0.922, 0.924],
  silver: [0.972, 0.96, 0.915],
  iron: [0.562, 0.565, 0.578],
  brass: [0.91, 0.778, 0.423],
  tin: [0.74, 0.74, 0.72],
  stainless: [0.63, 0.62, 0.6],
} as const satisfies Record<string, Rgb>;

/** A metal of measured linear reflectance, as a finish (whose colours are sRGB). */
const measuredMetal = (reflectance: Rgb, roughness: number): Finish =>
  metal([linearToSrgb(reflectance[0]), linearToSrgb(reflectance[1]), linearToSrgb(reflectance[2])], roughness);

/**
 * The real material behind each KiCad palette entry. Metals use the measured reflectance of the plating the part
 * really carries ({@link metalReflectance}): `gold pins` is gold flash, `metal grey pins` matte tin over nickel,
 * `metal silver` the stainless or nickel-plated steel of card-socket shells, switch frames and crystal cans.
 * Dielectrics keep KiCad's colour unless it is a stand-in (`brown body` is KiCad's dark MLCC brown; fired ceramic is
 * a light tan).
 */
const paletteFinishes: Readonly<Record<KicadColorName, Finish>> = {
  'metal grey pins': measuredMetal(metalReflectance.tin, 0.35),
  'gold pins': measuredMetal(metalReflectance.gold, 0.22),
  'black body': dielectric([0.12, 0.12, 0.12], 0.5),
  'resistor black body': dielectric([0.07, 0.07, 0.075], 0.7),
  'grey body': dielectric(kicadPalette['grey body'], 0.6),
  'dark grey body': dielectric(kicadPalette['dark grey body'], 0.5),
  'brown body': dielectric([0.6, 0.47, 0.35], 0.75),
  'light brown body': dielectric([0.85, 0.72, 0.52], 0.55),
  'blue body': dielectric(kicadPalette['blue body'], 0.45),
  'green body': dielectric([0.2, 0.55, 0.32], 0.45),
  'dark green body': dielectric(kicadPalette['dark green body'], 0.5),
  'orange body': dielectric(kicadPalette['orange body'], 0.45),
  'red body': dielectric(kicadPalette['red body'], 0.45),
  'pink body': dielectric(kicadPalette['pink body'], 0.45),
  'yellow body': dielectric(kicadPalette['yellow body'], 0.45),
  'white body': dielectric([0.9, 0.9, 0.86], 0.45),
  'light brown label': dielectric(kicadPalette['light brown label'], 0.8),
  'led green': lensFinish([0.25, 0.85, 0.2]),
  'led blue': lensFinish([0.1, 0.3, 0.95]),
  'led yellow': lensFinish([1, 0.82, 0.05]),
  'led black': dielectric(kicadPalette['led black'], 0.35),
  'glass grey': glassFinish(kicadPalette['glass grey']),
  'glass gold': glassFinish(kicadPalette['glass gold']),
  'glass blue': glassFinish(kicadPalette['glass blue']),
  'glass green': glassFinish(kicadPalette['glass green']),
  'glass orange': glassFinish(kicadPalette['glass orange']),
  'metal grey': measuredMetal(metalReflectance.iron, 0.4),
  'pcb green': dielectric(kicadPalette['pcb green'], 0.4),
  'pcb blue': dielectric(kicadPalette['pcb blue'], 0.4),
  'pcb black': dielectric([0.13, 0.13, 0.13], 0.45),
  'metal aluminum': measuredMetal(metalReflectance.aluminium, 0.35),
  'metal bronze': measuredMetal(metalReflectance.brass, 0.35),
  'metal silver': measuredMetal(metalReflectance.stainless, 0.3),
  'metal copper': measuredMetal(metalReflectance.copper, 0.3),
};

const distance = (a: Rgb, b: Rgb): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * The KiCad palette entry an sRGB colour is, or `undefined` when none lies within `tolerance` (by default
 * {@link kicadPaletteTolerance}).
 *
 * @public
 */
export const matchKicadPalette = (color: Rgb, tolerance = kicadPaletteTolerance): KicadColorName | undefined => {
  let best: KicadColorName | undefined;
  let bestDistance = tolerance;
  for (const [name, entry] of Object.entries(kicadPalette) as Array<[KicadColorName, Rgb]>) {
    const candidate = distance(color, entry);
    if (candidate <= bestDistance) {
      best = name;
      bestDistance = candidate;
    }
  }
  return best;
};

/** The finish a name gives a material of the given (sRGB) colour. @public */
export const namedFinish = (name: FinishName, color: Rgb): Finish => {
  switch (name) {
    case 'glass': {
      return glassFinish(color);
    }
    case 'lens': {
      return lensFinish(color);
    }
    case 'leadframe': {
      // A silver-plated lead frame seen through clear encapsulant.
      return measuredMetal(metalReflectance.silver, 0.15);
    }
    default: {
      return paletteFinishes[name];
    }
  }
};

/**
 * The finish of an authored (non-KiCad) sRGB colour: gold, tin, ink, epoxy, or the colour itself as a dielectric.
 *
 * @public
 */
export const authoredFinish = ([r, g, b]: Rgb): Finish => {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const saturation = max - min;
  const luminance = (r + g + b) / 3;
  // Gold plating and brass contacts.
  if (r > 0.65 && g > 0.45 && b < 0.45 && saturation > 0.25 && r >= g && g >= b) {
    return paletteFinishes['gold pins'];
  }
  // Light, neutral greys are tinned leads, terminations and shields.
  if (saturation < 0.08 && luminance > 0.55 && luminance < 0.95) {
    return paletteFinishes['metal grey pins'];
  }
  // Near-white is paint or ink (diode bands, markings).
  if (saturation < 0.05 && luminance >= 0.95) {
    return dielectric([0.92, 0.92, 0.9], 0.55);
  }
  // Near-black is moulded epoxy or black plastic.
  if (luminance < 0.25 && saturation < 0.1) {
    return dielectric([r, g, b], 0.5);
  }
  return dielectric([r, g, b], saturation < 0.08 ? 0.55 : 0.45);
};

/** How a material's colour reaches this pass. @public */
export type ColorSource =
  /** A KiCad model (pack GLB, generic body, online STEP): linear, from KiCad's palette. */
  | 'kicad'
  /** A user glTF/GLB model: linear, authored, or KiCad's palette when it is a KiCad export. */
  | 'linear'
  /** Footprinter jscad bodies, OBJ and STL models and converter defaults: sRGB, authored. */
  | 'srgb';

/** A material a KiCad model names wrongly, by its KiCad (sRGB) colour, and the finish it really has. @public */
export type MaterialOverride = { readonly color: Rgb; readonly finish: FinishName };

/**
 * Which of a part's materials is its LED lens: `body` recolours the material of that KiCad colour as the lens (a
 * THT LED's dome); `cap` keeps the lower half of that material as the package and turns its upper half into a lens
 * (an SMD LED, which KiCad models as a plain white block); `window` reads that material as the floor of a PLCC cup,
 * where the dies sit on the lead frame, and fills the cup above it with clear epoxy (a 5050 RGB LED's window).
 *
 * @public
 */
export type LensAppearance = { readonly color: Rgb; readonly form: 'body' | 'cap' | 'window' };

/** What the presentation pass knows about one part's node. @public */
export type PartAppearance = {
  readonly source: ColorSource;
  /** Per-model fixes, compared to the decoded KiCad colour within {@link kicadPaletteTolerance}. */
  readonly materials?: readonly MaterialOverride[];
  /** The LED lens, for parts whose source component is an LED. */
  readonly lens?: LensAppearance;
  /** The LED's lens colour (sRGB), from its source component. */
  readonly ledColor?: Rgb;
  /**
   * An IC or transistor package with an authored body: the material at its top, when a mid grey, is moulded black
   * epoxy, and its near-white materials (uncoloured terminals) are tin.
   */
  readonly moulded?: boolean;
  /** A through-hole resistor's colour code, painted onto the material that decodes to `body`. */
  readonly colorBands?: { readonly body: KicadColorName; readonly bands: readonly BandColor[] };
};

/** Band paints (sRGB): lacquer colours, with gold and silver as metallic paints. */
const bandFinishes: Readonly<Record<BandColor, Finish>> = {
  black: dielectric([0.04, 0.04, 0.04], 0.4),
  brown: dielectric([0.36, 0.18, 0.07], 0.4),
  red: dielectric([0.78, 0.08, 0.06], 0.4),
  orange: dielectric([0.95, 0.42, 0.06], 0.4),
  yellow: dielectric([0.96, 0.82, 0.08], 0.4),
  green: dielectric([0.08, 0.55, 0.2], 0.4),
  blue: dielectric([0.08, 0.25, 0.8], 0.4),
  violet: dielectric([0.46, 0.18, 0.66], 0.4),
  grey: dielectric([0.5, 0.5, 0.5], 0.4),
  white: dielectric([0.93, 0.93, 0.9], 0.4),
  gold: metal([0.86, 0.68, 0.32], 0.4),
  silver: metal([0.8, 0.8, 0.8], 0.4),
};

/** The sRGB colour a material's base colour factor stands for, given its source. */
const sourceColor = ([r, g, b]: readonly number[], source: ColorSource): Rgb =>
  source === 'srgb'
    ? [r ?? 0.7, g ?? 0.7, b ?? 0.7]
    : [linearToSrgb(r ?? 0.7), linearToSrgb(g ?? 0.7), linearToSrgb(b ?? 0.7)];

/**
 * An authored package's finish where it differs from {@link authoredFinish}: footprinter's QFN body is drawn in plain
 * grey with uncoloured terminals, which read as grey plastic and white paint. Only neutral colours are recast: a mid
 * grey at the body's top is moulded epoxy, near-white is tinned terminals.
 */
const mouldedFinish = ([r, g, b]: Rgb, top: boolean): ResolvedFinish | undefined => {
  const luminance = (r + g + b) / 3;
  if (Math.max(r, g, b) - Math.min(r, g, b) >= 0.08) {
    return undefined;
  }
  if (top && luminance >= 0.25 && luminance < 0.55) {
    return { finish: paletteFinishes['black body'], rule: 'moulded' };
  }
  return luminance >= 0.95 ? { finish: paletteFinishes['metal grey pins'], rule: 'tin' } : undefined;
};

/** The finish a material resolves to, and the rule that chose it (for audits and tests). @public */
export type ResolvedFinish = { readonly finish: Finish; readonly rule: string };

/**
 * Resolve one material of a part: per-model override, then the LED lens, then the KiCad palette, else the colour
 * as an unmatched dielectric. Authored colours use {@link authoredFinish}.
 *
 * @public
 */
export const resolveFinish = (
  factor: readonly number[],
  appearance: PartAppearance,
  { top = false }: { readonly top?: boolean } = {},
): ResolvedFinish => {
  const color = sourceColor(factor, appearance.source);
  const moulded = appearance.moulded && appearance.source !== 'kicad' ? mouldedFinish(color, top) : undefined;
  if (moulded) {
    return moulded;
  }
  if (appearance.source === 'linear') {
    // A user glTF is often a KiCad model exported as is (a pin header, a socket): its colours are KiCad's palette
    // to the bit, and the palette says what each one is made of, where the colour alone does not (KiCad's gold is too
    // pale for the authored gold family, so its pins would read as tan plastic).
    const exported = matchKicadPalette(color, kicadExportTolerance);
    if (exported) {
      return { finish: paletteFinishes[exported], rule: exported };
    }
  }
  if (appearance.source !== 'kicad') {
    return { finish: authoredFinish(color), rule: 'authored' };
  }
  const override = appearance.materials?.find((entry) => distance(entry.color, color) <= kicadPaletteTolerance);
  if (override) {
    return { finish: namedFinish(override.finish, color), rule: `override:${override.finish}` };
  }
  const { lens } = appearance;
  if (lens?.form === 'body' && distance(lens.color, color) <= kicadPaletteTolerance) {
    return { finish: lensFinish(appearance.ledColor ?? color), rule: 'lens' };
  }
  if (lens?.form === 'window' && distance(lens.color, color) <= kicadPaletteTolerance) {
    // The cup floor is the lead frame the dies sit on; the clear epoxy above it is added as its own primitive.
    return { finish: namedFinish('leadframe', color), rule: 'window' };
  }
  const name = matchKicadPalette(color);
  if (name) {
    return { finish: paletteFinishes[name], rule: name };
  }
  return { finish: dielectric(color, 0.5), rule: 'unmatched' };
};

// =============================================================================
// LED colours
// =============================================================================

/** Lens tints (sRGB) of unlit LEDs, by the colour names tscircuit's `color` prop takes. */
const ledTints: Readonly<Record<string, Rgb>> = {
  red: [0.9, 0.08, 0.05],
  orange: [1, 0.42, 0.04],
  amber: [1, 0.6, 0.04],
  yellow: [1, 0.82, 0.05],
  lime: [0.65, 0.95, 0.1],
  green: [0.2, 0.82, 0.2],
  emerald: [0.1, 0.8, 0.45],
  cyan: [0.1, 0.85, 0.9],
  blue: [0.1, 0.3, 0.95],
  purple: [0.55, 0.15, 0.95],
  violet: [0.55, 0.15, 0.95],
  uv: [0.55, 0.15, 0.95],
  pink: [1, 0.4, 0.65],
  white: [0.96, 0.96, 0.94],
  'warm white': [1, 0.93, 0.8],
  'cool white': [0.93, 0.96, 1],
  ir: [0.25, 0.12, 0.15],
  infrared: [0.25, 0.12, 0.15],
};

/** The lens tint of a visible wavelength, in nanometres (an infrared or UV LED reads as dark or violet). */
const wavelengthTint = (nanometres: number): Rgb => {
  const bands: Array<[number, string]> = [
    [400, 'uv'],
    [450, 'violet'],
    [495, 'blue'],
    [510, 'cyan'],
    [565, 'green'],
    [580, 'lime'],
    [592, 'yellow'],
    [605, 'amber'],
    [625, 'orange'],
    [760, 'red'],
  ];
  const band = bands.find(([limit]) => nanometres < limit)?.[1] ?? 'ir';
  return ledTints[band] ?? ledTints['red']!;
};

/**
 * An LED's lens tint from its source component's `color` (a name such as `red` or `warm_white`, or a CSS hex
 * colour) or, failing that, its `wavelength` (`"620nm"`); `undefined` when neither says.
 *
 * @public
 */
export const ledTint = (color: unknown, wavelength: unknown): Rgb | undefined => {
  if (typeof color === 'string' && color.trim() !== '') {
    const name = color.trim().toLowerCase().replaceAll(/[_-]+/gu, ' ');
    const named = ledTints[name];
    if (named) {
      return named;
    }
    const hex = /^#?([\da-f]{6})$/u.exec(name)?.[1];
    if (hex) {
      return [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255) as unknown as Rgb;
    }
  }
  const nanometres =
    typeof wavelength === 'number'
      ? wavelength
      : typeof wavelength === 'string'
        ? Number.parseFloat(wavelength)
        : Number.NaN;
  return Number.isFinite(nanometres) ? wavelengthTint(nanometres) : undefined;
};

// =============================================================================
// glTF materials
// =============================================================================

type Bounds = { min: [number, number, number]; max: [number, number, number] };

const boundsOf = (primitives: readonly Primitive[]): Bounds | undefined => {
  let bounds: Bounds | undefined;
  for (const primitive of primitives) {
    const position = primitive.getAttribute('POSITION');
    if (!position || position.getCount() === 0) {
      continue;
    }
    const min = position.getMin([]);
    const max = position.getMax([]);
    bounds ??= { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (let axis = 0; axis < 3; axis++) {
      bounds.min[axis] = Math.min(bounds.min[axis]!, min[axis] ?? Infinity);
      bounds.max[axis] = Math.max(bounds.max[axis]!, max[axis] ?? -Infinity);
    }
  }
  return bounds;
};

/** Writes finishes as glTF materials, sharing one material per finish and source material state. */
class FinishWriter {
  readonly #materials = new Map<string, Material>();
  readonly #document: Document;

  public constructor(document: Document) {
    this.#document = document;
  }

  public write(source: Material, finish: Finish, thickness: number): Material {
    const key = JSON.stringify([
      finish,
      finish.translucent ? Math.round(thickness * 100) : 0,
      source.getAlphaMode(),
      source.getAlpha(),
      source.getDoubleSided(),
    ]);
    const existing = this.#materials.get(key);
    if (existing) {
      return existing;
    }
    const material = source
      .clone()
      .setBaseColorFactor([
        srgbToLinear(finish.color[0]),
        srgbToLinear(finish.color[1]),
        srgbToLinear(finish.color[2]),
        source.getAlpha(),
      ])
      .setMetallicFactor(finish.metallic)
      .setRoughnessFactor(finish.roughness);
    if (finish.translucent) {
      const owner = this.#document;
      const tint: [number, number, number] = [
        srgbToLinear(finish.color[0]),
        srgbToLinear(finish.color[1]),
        srgbToLinear(finish.color[2]),
      ];
      material
        .setExtension(
          'KHR_materials_transmission',
          owner
            .createExtension(KHRMaterialsTransmission)
            .createTransmission()
            .setTransmissionFactor(finish.translucent.transmission),
        )
        .setExtension(
          'KHR_materials_ior',
          owner.createExtension(KHRMaterialsIOR).createIOR().setIOR(finish.translucent.ior),
        )
        .setExtension(
          'KHR_materials_volume',
          owner
            .createExtension(KHRMaterialsVolume)
            .createVolume()
            .setThicknessFactor(thickness)
            .setAttenuationColor(tint)
            .setAttenuationDistance(Math.max(thickness * 0.5, 0.05)),
        )
        .setAlphaMode('OPAQUE');
    }
    this.#materials.set(key, material);
    return material;
  }
}

/** Split a lens cap off the top of an SMD LED's package material. */
const addLensCap = (
  primitive: Primitive,
  cap: { readonly up: 1 | -1; readonly lens: Material },
  document: Document,
): Primitive | undefined => {
  const { up, lens } = cap;
  const position = primitive.getAttribute('POSITION');
  const bounds = boundsOf([primitive]);
  if (!position || !bounds) {
    return undefined;
  }
  // The package keeps its lower half (its terminations reach about half its height); the lens is the upper half.
  const top = up > 0 ? bounds.max[1] : bounds.min[1];
  const base = up > 0 ? bounds.min[1] : bounds.max[1];
  const split = base + (top - base) * 0.5;
  const array = position.getArray();
  if (!array) {
    return undefined;
  }
  const clamped = new Float32Array(array);
  for (let index = 1; index < clamped.length; index += 3) {
    const y = clamped[index]!;
    if ((y - split) * up > 0) {
      clamped[index] = split;
    }
  }
  const clampedAccessor = document.createAccessor().setType('VEC3').setArray(clamped);
  const packageBuffer = position.getBuffer();
  primitive.setAttribute('POSITION', packageBuffer ? clampedAccessor.setBuffer(packageBuffer) : clampedAccessor);
  // The cap: a box over the package's footprint, a hair above the split so the faces do not fight.
  const inset = 0.02 * Math.min(bounds.max[0] - bounds.min[0], bounds.max[2] - bounds.min[2]);
  const [x0, x1] = [bounds.min[0] + inset, bounds.max[0] - inset];
  const [z0, z1] = [bounds.min[2] + inset, bounds.max[2] - inset];
  const [y0, y1] = up > 0 ? [split + 1e-3, top] : [top, split - 1e-3];
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const quad = (corners: number[][], normal: number[]): void => {
    const start = positions.length / 3;
    for (const corner of corners) {
      positions.push(...corner);
      normals.push(...normal);
    }
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  };
  quad(
    [
      [x0, y1, z0],
      [x0, y1, z1],
      [x1, y1, z1],
      [x1, y1, z0],
    ],
    [0, 1, 0],
  );
  quad(
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y0, z1],
      [x0, y0, z1],
    ],
    [0, -1, 0],
  );
  quad(
    [
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    [0, 0, 1],
  );
  quad(
    [
      [x1, y0, z0],
      [x0, y0, z0],
      [x0, y1, z0],
      [x1, y1, z0],
    ],
    [0, 0, -1],
  );
  quad(
    [
      [x1, y0, z1],
      [x1, y0, z0],
      [x1, y1, z0],
      [x1, y1, z1],
    ],
    [1, 0, 0],
  );
  quad(
    [
      [x0, y0, z0],
      [x0, y0, z1],
      [x0, y1, z1],
      [x0, y1, z0],
    ],
    [-1, 0, 0],
  );
  const buffer = document.getRoot().listBuffers()[0];
  const accessor = (type: 'VEC3' | 'SCALAR', array: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>) => {
    const created = document.createAccessor().setType(type).setArray(array);
    return buffer ? created.setBuffer(buffer) : created;
  };
  return document
    .createPrimitive()
    .setAttribute('POSITION', accessor('VEC3', new Float32Array(positions)))
    .setAttribute('NORMAL', accessor('VEC3', new Float32Array(normals)))
    .setIndices(accessor('SCALAR', new Uint16Array(indices)))
    .setMaterial(lens);
};

/**
 * Fill a PLCC LED's cup with clear epoxy: a copy of its flat floor, raised to just under the package top. The fill's
 * volume thickness is the cup's depth, so the floor shows through it refracted, as through a real part's window.
 */
const addWindowFill = (
  floor: Primitive,
  fill: { readonly up: 1 | -1; readonly top: number; readonly lens: (depth: number) => Material },
  document: Document,
): Primitive | undefined => {
  const { up, top, lens } = fill;
  const position = floor.getAttribute('POSITION');
  const array = position?.getArray();
  const bounds = boundsOf([floor]);
  if (!position || !array || !bounds) {
    return undefined;
  }
  const level = up > 0 ? bounds.max[1] : bounds.min[1];
  const depth = (top - level) * up;
  // Only a flat floor below the package top is a window.
  if (depth <= 0 || bounds.max[1] - bounds.min[1] > 0.01 * depth) {
    return undefined;
  }
  // A hair under the rim, so the fill does not fight the package's top face.
  const surface = top - up * 0.02 * depth;
  const raised = new Float32Array(array);
  for (let index = 1; index < raised.length; index += 3) {
    raised[index] = surface;
  }
  const accessor = document.createAccessor().setType('VEC3').setArray(raised);
  const buffer = position.getBuffer();
  return floor
    .clone()
    .setAttribute('POSITION', buffer ? accessor.setBuffer(buffer) : accessor)
    .setMaterial(lens(depth));
};

/**
 * Give every part material its presentation finish. `appearanceOf` describes a part node by its name (the
 * converter names part nodes after their source component); nodes it does not know are treated as authored sRGB.
 * A mesh shared by several part nodes is copied before one of them is recoloured, so each LED keeps its own lens.
 *
 * @public
 */
export const applyPartAppearances = (
  document: Document,
  nodes: readonly Node[],
  appearanceOf: (name: string) => PartAppearance | undefined,
): void => {
  const writer = new FinishWriter(document);
  const fallback: PartAppearance = { source: 'srgb' };
  // Group the nodes by mesh and appearance first: a mesh shared by parts that look different is copied before
  // anything is recoloured, and each (mesh, appearance) pair is resolved once.
  const groups = new Map<Mesh, Map<string, { appearance: PartAppearance; nodes: Node[] }>>();
  for (const node of nodes) {
    const mesh = node.getMesh();
    if (!mesh) {
      continue;
    }
    const appearance = appearanceOf(node.getName()) ?? fallback;
    const signature = JSON.stringify(appearance);
    const byAppearance = groups.get(mesh) ?? new Map<string, { appearance: PartAppearance; nodes: Node[] }>();
    groups.set(mesh, byAppearance);
    const group = byAppearance.get(signature) ?? { appearance, nodes: [] };
    byAppearance.set(signature, group);
    group.nodes.push(node);
  }
  const work: Array<{ mesh: Mesh; appearance: PartAppearance; nodes: Node[] }> = [];
  for (const [mesh, byAppearance] of groups) {
    for (const [index, { appearance, nodes: members }] of [...byAppearance.values()].entries()) {
      let own = mesh;
      if (index > 0) {
        own = document.createMesh(mesh.getName());
        for (const primitive of mesh.listPrimitives()) {
          own.addPrimitive(primitive.clone());
        }
        for (const member of members) {
          member.setMesh(own);
        }
      }
      work.push({ mesh: own, appearance, nodes: members });
    }
  }
  const replaced = new Set<Material>();
  for (const { mesh, appearance, nodes: members } of work) {
    // A part on the bottom layer hangs below the board (the converter's board sits about y = 0).
    const up: 1 | -1 = (members[0]?.getTranslation()[1] ?? 0) < 0 ? -1 : 1;
    const meshBounds = boundsOf(mesh.listPrimitives());
    // The primitive reaching highest out of the board: a package's body.
    let topPrimitive: Primitive | undefined;
    let topReach = -Infinity;
    for (const primitive of appearance.moulded ? mesh.listPrimitives() : []) {
      const bounds = boundsOf([primitive]);
      const reach = bounds ? (up > 0 ? bounds.max[1] : -bounds.min[1]) : -Infinity;
      if (reach > topReach) {
        [topPrimitive, topReach] = [primitive, reach];
      }
    }
    for (const primitive of mesh.listPrimitives()) {
      weldSmoothSeams(primitive);
    }
    for (const primitive of mesh.listPrimitives()) {
      const material = primitive.getMaterial();
      if (!material) {
        continue;
      }
      if (material.getBaseColorTexture()) {
        material.setRoughnessFactor(0.6).setMetallicFactor(0);
        continue;
      }
      const factor = material.getBaseColorFactor();
      const { finish, rule } = resolveFinish(factor, appearance, { top: primitive === topPrimitive });
      const bounds = boundsOf([primitive]);
      const thickness = bounds ? 0.5 * Math.min(...[0, 1, 2].map((axis) => bounds.max[axis]! - bounds.min[axis]!)) : 1;
      primitive.setMaterial(writer.write(material, finish, thickness));
      replaced.add(material);
      const { colorBands, lens } = appearance;
      if (colorBands && rule === colorBands.body) {
        for (const band of paintColorBands(primitive, colorBands.bands, {
          document,
          materialOf: (color) => writer.write(material, bandFinishes[color], thickness),
        })) {
          mesh.addPrimitive(band);
        }
      }
      if (
        appearance.source === 'kicad' &&
        lens?.form === 'cap' &&
        distance(lens.color, sourceColor(factor, appearance.source)) <= kicadPaletteTolerance
      ) {
        const capThickness = bounds ? (bounds.max[1] - bounds.min[1]) * 0.5 : 0.3;
        const cap = addLensCap(
          primitive,
          { up, lens: writer.write(material, lensFinish(appearance.ledColor ?? ledTints['red']!), capThickness) },
          document,
        );
        if (cap) {
          mesh.addPrimitive(cap);
        }
      }
      if (rule === 'window' && meshBounds) {
        // Clear whatever the dies' colours: they show only when lit.
        const epoxy = addWindowFill(
          primitive,
          {
            up,
            top: up > 0 ? meshBounds.max[1] : meshBounds.min[1],
            lens: (depth) => writer.write(material, lensFinish(ledTints['white']!), depth),
          },
          document,
        );
        if (epoxy) {
          mesh.addPrimitive(epoxy);
        }
      }
    }
  }
  for (const material of replaced) {
    if (material.listParents().every((parent) => parent === document.getRoot())) {
      material.dispose();
    }
  }
};
