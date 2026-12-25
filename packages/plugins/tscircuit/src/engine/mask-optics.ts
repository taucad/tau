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
 * The mask's thinnest cover, over a conductor's knee (its top edge), millimetres: the cover over copper scaled by the
 * 0.3 to 0.5 mil a fabricator gives for screen-printed mask over a knee and over a conductor's top (Tony Lentz, FCT
 * Assembly, circuitnet.com/experts/87940). A fabricator's guide asks for more than 7 µm on a conductor's top and side
 * edges, and a sprayed or curtain-coated mask covers a knee better, so this is a lower bound. It stays above the pad
 * finish's thickness, so the mask beside an exposed pad's trace stands above the finish everywhere over copper.
 */
export const maskThicknessOverKnee = 0.006;

/** How far a mask opening reaches past its pad on every side unless the pad says otherwise, millimetres. */
export const maskExpansion = 0.05;

/**
 * Natural (unpigmented) FR-4: woven E-glass in an epoxy resin, which a routed edge shows as a pale cream to
 * yellow-green (NEMA LI 1 grade FR-4 is sold as "natural" in that tone; the board appearance audit's fabricator
 * photos show the same). Not a spectrophotometer measurement: the value sits in that tone at about 58° hue, kept
 * at least 25 CIELAB units and 15° of hue off measured gold (the ENIG finish) so a board edge never reads as gold
 * plating, and no lighter in red and green than the yellow mask's calibration over copper allows. It is also the
 * reflectance the mask is seen against where it covers laminate.
 */
export const laminateColor: Rgb = [0.77, 0.766, 0.64];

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
 * mask scatters weakly and a dyed one is translucent. It is an estimate, bounded below by a black mask hiding its
 * copper (about 0.05) and above by a green one showing it (about 0.3). Every mask has it; a light one adds a hiding
 * pigment's scattering ({@link hidingPigmentScatter}).
 */
const fillerScatter = 0.1;

/**
 * The scattering optical thickness over laminate of a mask loaded as fully as a photoimageable mask is with a hiding
 * pigment, rutile titanium dioxide. Mie theory gives rutile of pigment size in a binder of index 1.5 an angle-weighted
 * scattering coefficient of about 12 µm⁻¹ per unit volume fraction at 550 nm, and a film's Kubelka–Munk `S` is half
 * that times the volume fraction (Levinson, Berdahl and Akbari, LBNL pigment database). White LPI resists carry rutile
 * at up to 180% of the resin's mass (Goo Chemical, US 9,835,944), about 0.2 by volume once the other solids are
 * counted, and cannot carry more because the film must still cure through under UV (PCB007, "Solder Mask for LED
 * Applications: Formulation 101", 2016). So `S` is 1.2 µm⁻¹, and 26.4 over the 22 µm a mask has over laminate. Paint
 * films measure 0.2 to 0.35 µm⁻¹ (5 to 9 per mil) at 20% pigment volume, where crowding and flocculation cost them
 * scattering; this is the dispersed upper bound.
 */
const hidingPigmentScatter = 12 * 0.2 * 0.5 * (maskThicknessOverLaminate * 1000);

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

const perChannel = (value: (index: 0 | 1 | 2) => number): Rgb => [value(0), value(1), value(2)];

const luminanceWeights: Rgb = [0.2126, 0.7152, 0.0722];
const luminanceOf = (rgb: Rgb): number =>
  luminanceWeights[0] * rgb[0] + luminanceWeights[1] * rgb[1] + luminanceWeights[2] * rgb[2];

/**
 * A mask's scattering optical thickness over laminate, inferred from its colour. A mask can be no lighter than a clear
 * layer of resin and filler lets the laminate show through ({@link fillerScatter}) unless a hiding pigment scatters
 * light back before it reaches the laminate, so the share of the way from that clear layer's luminance to a perfect
 * white that the mask's body reflectance covers is taken as its share of a full hiding-pigment load
 * ({@link hidingPigmentScatter}): scattering grows in proportion to a pigment's volume fraction. A dark or dyed mask
 * (green, red, blue, purple, black) is translucent, with only the filler's scattering; white is loaded with pigment
 * and hides what is under it. The inference rises with lightness and, at a given brightest channel, falls with
 * saturation, since a saturated colour carries its light in fewer channels. Where a channel is lighter than even that
 * scattering could show over laminate, the layer scatters at least enough to reach it. No mask is named here.
 * @param mask - The mask's colour over laminate.
 * @returns The mask's `S·X` at {@link maskThicknessOverLaminate}.
 */
export const maskScattering = (mask: Rgb): number => {
  const body = perChannel((index) => underSurface(toLinear(mask[index])));
  const laminate = perChannel((index) => toLinear(laminateColor[index]));
  const clear = perChannel((index) => layerReflectance(0, fillerScatter, laminate[index]));
  const share = Math.max(0, (luminanceOf(body) - luminanceOf(clear)) / (1 - luminanceOf(clear)));
  let scatter = fillerScatter + share * hidingPigmentScatter;
  for (const index of [0, 1, 2] as const) {
    if (layerReflectance(0, scatter, laminate[index]) < body[index]) {
      scatter = crossing((value) => -layerReflectance(0, value, laminate[index]), -body[index]);
    }
  }
  return Math.min(scatter, fillerScatter + hidingPigmentScatter);
};

/**
 * A mask's optical thicknesses over laminate, solved from its colour. A mask colour is what the mask looks like at
 * {@link maskThicknessOverLaminate} on {@link laminateColor}, through its own surface ({@link internalReflection}).
 * Its scattering, the same in every channel as a filler's and a white pigment's broadly is, comes from its colour
 * ({@link maskScattering}); per channel, that fixes the absorption of its dye or pigment.
 * @param mask - The mask's colour over laminate.
 * @returns The layer's `S·X`, and its `K·X` per channel.
 */
const maskLayer = (mask: Rgb): { scatter: number; absorption: Rgb } => {
  const scatter = maskScattering(mask);
  const absorption = perChannel((index) => {
    const target = underSurface(toLinear(mask[index]));
    const laminate = toLinear(laminateColor[index]);
    // Past the most a full pigment load can show, the layer absorbs nothing.
    return layerReflectance(0, scatter, laminate) <= target
      ? 0
      : crossing((value) => layerReflectance(value, scatter, laminate), target);
  });
  return { scatter, absorption };
};

/**
 * A mask's colour on some backing, derived from its colour over laminate ({@link maskLayer}): the same layer at another thickness on another backing is the colour there. No colour is chosen per mask.
 * @param mask - The mask's colour over laminate.
 * @param thickness - The layer's thickness as a multiple of {@link maskThicknessOverLaminate}.
 * @param backing - The reflectance under the layer, linear RGB.
 * @returns The colour of the mask there.
 */
const maskOn = (mask: Rgb, thickness: number, backing: Rgb): Rgb => {
  const { scatter, absorption } = maskLayer(mask);
  return perChannel((index) =>
    toSrgb(throughSurface(layerReflectance(absorption[index] * thickness, scatter * thickness, backing[index]))),
  );
};

/**
 * A mask's colour where it covers copper: the layer thinned to {@link maskThicknessOverCopper} on
 * {@link copperUnderMask}. A dyed mask is lighter over copper because the layer is thinner and copper reflects more
 * than laminate; a pigmented white hides both nearly alike.
 * @param mask - The mask's colour over laminate.
 * @returns The colour of the mask over copper.
 */
export const maskOverCopper = (mask: Rgb): Rgb =>
  maskOn(mask, maskThicknessOverCopper / maskThicknessOverLaminate, copperUnderMask);

/**
 * A mask's colour where it covers a drilled hole and nothing else: the layer at its laminate thickness with no
 * reflectance behind it. Only the layer's own scattering returns light, so a dyed mask is darker over a tented via's
 * drill than anywhere else on the board, while a pigmented white barely changes.
 * @param mask - The mask's colour over laminate.
 * @returns The colour of the mask over a hole.
 */
export const maskOverHole = (mask: Rgb): Rgb => maskOn(mask, 1, [0, 0, 0]);

/**
 * The laminate's moulded top and bottom faces far from any mask or copper, as linear reflectance. An estimate, not a
 * measurement: glass cloth in an index-matched epoxy scatters weakly, so a 1.6 mm sheet over a dark back returns
 * roughly a fifth of the light, less in the blue. Replace it with a reading of bare laminate over black and over white.
 * The mask's layer model reads the lighter {@link laminateColor} as its backing instead.
 */
const openLaminate: Rgb = [0.24, 0.22, 0.1];

/**
 * The share of the light under the mask beside a pad that still reaches the laminate in the pad's clearance: the pad is
 * opaque, so no light comes in on its side. From a Monte Carlo of a mask, a clearance and a pad on translucent
 * laminate, for a 0.6 mm pad.
 */
const padShadow = 0.75;

/** The width, millimetres, at which an opening's own light is half of what its laminate shows (same Monte Carlo). */
const laminateReach = 1.5;

/**
 * The transmittance of a pigmented layer alone, by the two-flux solution {@link layerReflectance} uses.
 * @param absorption - The layer's absorption optical thickness, `K·X`.
 * @param scatter - The layer's scattering optical thickness, `S·X`, above zero.
 * @returns The share of diffuse light the layer lets through.
 */
const layerTransmittance = (absorption: number, scatter: number): number => {
  const a = 1 + absorption / scatter;
  const b = Math.sqrt(a * a - 1);
  if (b < 1e-9) {
    return 1 / (1 + scatter);
  }
  const depth = Math.min(b * scatter, 300);
  return b / (a * Math.sinh(depth) + b * Math.cosh(depth));
};

/**
 * What bare laminate in a mask opening looks like. Laminate is translucent: light travels sideways in it for
 * millimetres, so nearly all the light seen in a pad's narrow clearance entered through the mask around it. It passed
 * the mask once, not twice as the light seen through the mask did, so a dyed mask's clearance shows the mask's hue,
 * and an opaque mask's (black or white) is dark because little light gets under it. The wider the opening, the more
 * of its light entered through the opening itself, up to {@link openLaminate}. No occlusion by the clearance's walls
 * belongs on top: the light does not arrive between them.
 * @param mask - The colour, over laminate, of the mask around the opening.
 * @param width - The width of the bare laminate, millimetres; infinite where no mask or copper bounds it.
 * @returns The laminate's reflectance there, linear RGB.
 */
export const laminateInOpening = (mask: Rgb, width: number): Rgb => {
  const { scatter, absorption } = maskLayer(mask);
  const own = 1 / (1 + laminateReach / width);
  return perChannel((index) => {
    const laminate = toLinear(laminateColor[index]);
    const under =
      ((1 - internalReflection) * laminate * layerTransmittance(absorption[index], scatter)) /
      ((1 - layerReflectance(absorption[index], scatter, 0) * laminate) *
        (1 - internalReflection * layerReflectance(absorption[index], scatter, laminate)));
    const open = openLaminate[index];
    const narrow = Math.min(open, padShadow * under);
    return narrow + (open - narrow) * own;
  });
};
