/**
 * The optics of a solder mask in the presentation board: its thickness, what lies under it, and the colour a mask of
 * a given colour over laminate has where it covers something else. Only the 3D board needs it, so it lives in the
 * lazily loaded engine and the toolkit stays small.
 */

import type { Rgb } from '#board-colors.js';

/**
 * Cured liquid photoimageable (LPI) mask thickness, millimetres. Over bare laminate a cured mask is about 0.8 mil
 * (fabricators publish 15 to 30 µm); over a conductor it is thinner, since the liquid drains off raised copper
 * before it cures: a mask maker's data sheet gives 10 to 20 µm on copper, a fabricator's typical value is 0.5 mil,
 * and a conductor's knee carries as little as 0.3 mil. The value over copper is the low end of the data sheet's range.
 */
export const maskThicknessOverLaminate = 0.022;
export const maskThicknessOverCopper = 0.01;

/**
 * Natural (unpigmented) FR-4: woven E-glass in an epoxy resin, which a routed edge shows as a pale cream to
 * yellow-green (NEMA LI 1 grade FR-4 is sold as "natural" in that tone; the board appearance audit's fabricator
 * photos show the same). Not a spectrophotometer measurement: the value sits in that tone at about 57° hue, kept
 * clearly off the ENIG finish's 39° so a board edge never reads as gold plating. It is also the reflectance the mask
 * is seen against where it covers laminate.
 */
export const laminateColor: Rgb = [0.77, 0.76, 0.58];

/**
 * Copper's reflectance seen from inside the mask, linear RGB: the normal-incidence Fresnel reflectance of copper's
 * measured optical constants (Johnson and Christy, Phys. Rev. B 6, 4370) against a resin of index 1.5, integrated
 * with the CIE 1931 observer under D65. Into air the same constants give (0.929, 0.623, 0.522); the resin takes
 * about 3% off red, 15% off green and 20% off blue, which is why lacquered copper reads deeper than bare copper.
 * This is polished copper, an upper bound: the roughening a fabricator gives copper before masking is not modelled.
 */
const copperUnderMask: Rgb = [0.902, 0.532, 0.419];

/**
 * The scattering optical thickness (Kubelka–Munk `S·X`) of a mask's mineral filler over laminate. LPI masks carry
 * 10 to 30% filler by weight (mostly barium sulfate, with talc and silica) whose index is close to the resin's, so a
 * mask scatters weakly and a dyed one is translucent. One value serves every mask colour; it is an estimate, bounded
 * below by a black mask hiding its copper (about 0.05) and above by a green one showing it (about 0.3).
 */
const fillerScatter = 0.1;

/**
 * The share of the light leaving the mask's body that its surface reflects back into it (the Saunderson
 * correction's `k2`): diffuse light inside a resin of index 1.5 meets the surface mostly beyond the critical angle.
 * `1 - (1 - F) / n²` with `F` 0.092, the resin's hemispherical Fresnel reflectance from outside, is 0.596. The
 * reflection of the light arriving from outside (`k1`) is not part of a base colour: the material's coat draws it.
 */
const internalReflection = 0.596;

/**
 * What a mask body looks like through its own surface (Saunderson, without `k1`).
 * @param body - The body's reflectance.
 * @returns The reflectance seen from outside.
 */
const throughSurface = (body: number): number => ((1 - internalReflection) * body) / (1 - internalReflection * body);
/**
 * The inverse of {@link throughSurface}.
 * @param seen - The reflectance seen from outside.
 * @returns The body reflectance that looks like it.
 */
const underSurface = (seen: number): number => seen / (1 - internalReflection + internalReflection * seen);

const toLinear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const toSrgb = (value: number): number =>
  value <= 0.0031308 ? value * 12.92 : 1.055 * Math.min(1, value) ** (1 / 2.4) - 0.055;

/**
 * Kubelka–Munk reflectance of a pigmented layer on an opaque backing: the two-flux solution for a layer that absorbs
 * and scatters, which reduces to Beer–Lambert's `backing · exp(-2·absorption)` as the scattering goes to zero.
 * @param absorption - The layer's absorption optical thickness, `K·X`.
 * @param scatter - The layer's scattering optical thickness, `S·X`, above zero.
 * @param backing - The reflectance of what the layer covers.
 * @returns The reflectance of the layer on its backing.
 */
const layerReflectance = (absorption: number, scatter: number, backing: number): number => {
  const a = 1 + absorption / scatter;
  const b = Math.sqrt(a * a - 1);
  if (b < 1e-9) {
    return (backing + scatter * (1 - backing)) / (1 + scatter * (1 - backing));
  }
  const coth = 1 / Math.tanh(Math.min(b * scatter, 300));
  return (1 - backing * (a - b * coth)) / (a - backing + b * coth);
};

/**
 * Where a falling function crosses a target, by bisection on a geometric scale.
 * @param falling - The falling function.
 * @param target - The value to cross.
 * @returns The argument at the crossing.
 */
const crossing = (falling: (value: number) => number, target: number): number => {
  let [low, high] = [1e-6, 1e4];
  for (let step = 0; step < 60; step++) {
    const middle = Math.sqrt(low * high);
    if (falling(middle) > target) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return Math.sqrt(low * high);
};

/**
 * A mask's colour on some backing, derived from its colour over laminate. A mask colour is what the mask looks like
 * at {@link maskThicknessOverLaminate} on {@link laminateColor}, through its own surface
 * ({@link internalReflection}); per channel, that fixes the absorption of its dye beside the filler's scattering (or,
 * for a mask brighter than the laminate could show through it, such as white, the scattering of its pigment). The
 * same layer at another thickness on another backing is the colour there. No colour is chosen per mask.
 * @param mask - The mask's colour over laminate.
 * @param thickness - The layer's thickness as a multiple of {@link maskThicknessOverLaminate}.
 * @param backing - The reflectance under the layer, linear RGB.
 * @returns The colour of the mask there.
 */
const maskOn = (mask: Rgb, thickness: number, backing: Rgb): Rgb => {
  const channel = (index: 0 | 1 | 2): number => {
    const target = underSurface(toLinear(mask[index]));
    const laminate = toLinear(laminateColor[index]);
    if (layerReflectance(0, fillerScatter, laminate) < target) {
      // Brighter than a clear mask on laminate: the pigment scatters and does not absorb.
      const scatter = crossing((value) => -layerReflectance(0, value, laminate), -target);
      return toSrgb(throughSurface(layerReflectance(0, scatter * thickness, backing[index])));
    }
    const absorption = crossing((value) => layerReflectance(value, fillerScatter, laminate), target);
    return toSrgb(throughSurface(layerReflectance(absorption * thickness, fillerScatter * thickness, backing[index])));
  };
  return [channel(0), channel(1), channel(2)];
};

/**
 * A mask's colour where it covers copper: the layer thinned to {@link maskThicknessOverCopper} on
 * {@link copperUnderMask}. A dyed mask is lighter over copper because the layer is thinner and copper reflects more
 * than laminate; a heavily pigmented one hides both alike.
 * @param mask - The mask's colour over laminate.
 * @returns The colour of the mask over copper.
 */
export const maskOverCopper = (mask: Rgb): Rgb =>
  maskOn(mask, maskThicknessOverCopper / maskThicknessOverLaminate, copperUnderMask);

/**
 * A mask's colour where it covers a drilled hole and nothing else: the layer at its laminate thickness with no
 * reflectance behind it. Only the filler's scattering returns light, so a dyed mask is darker over a tented via's
 * drill than anywhere else on the board.
 * @param mask - The mask's colour over laminate.
 * @returns The colour of the mask over a hole.
 */
export const maskOverHole = (mask: Rgb): Rgb => maskOn(mask, 1, [0, 0, 0]);
