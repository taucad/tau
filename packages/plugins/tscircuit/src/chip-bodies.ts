/**
 * Tau's own bodies for the pack's two-terminal chip parts: capacitors, inductors, resistors, the chip fuse and LEDs.
 *
 * KiCad models these as plain boxes with one direction of edges eased, so they read as blocks. These follow how the
 * parts are made: a capacitor's ceramic is tumbled, so every edge and corner is round, and its ends are dipped in
 * metal; a resistor is a crisp alumina slab with a thin plated wrap at each end and a printed film set in from its
 * sides; a chip LED is a plated board with a moulded lens. Outer sizes and band widths are the package sizes KiCad's
 * models use; the corner radii are estimates, as manufacturers do not dimension them.
 *
 * Bodies are in the pack's frame (Z-up millimetres, footprint origin) and coloured from KiCad's palette, which the
 * presentation pass finishes. Each metal end has a flat underside on z = 0, its contact with the pad.
 *
 * Not part of the published bundles: only the pack build and the tests import it.
 */

import { roundedRectangle, roundedSlab, sweepRings, arcSteps } from '#chip-mesh.js';
import type { ChipMesh, Ring } from '#chip-mesh.js';
import type { KicadColorName } from '#engine/presentation-materials.js';

/** A body in one palette colour. */
export type ChipPart = { readonly color: KicadColorName; readonly mesh: ChipMesh };

/** A chip package's outer size and the width of its metal ends, in millimetres. */
type ChipSize = { readonly length: number; readonly width: number; readonly height: number; readonly band: number };

type ChipSpec = ChipSize & {
  readonly kind: 'capacitor' | 'inductor' | 'resistor' | 'led';
  /** An LED's board height, below its lens. */
  readonly board?: number;
};

const size = ([length, width, height, band]: readonly [number, number, number, number]): ChipSize => ({
  length,
  width,
  height,
  band,
});

/** Millimetres: the metal's thickness over a dipped ceramic and over a plated slab. */
const dippedMetal = 0.018;
const platedMetal = 0.012;

/** The chip parts by KiCad name. */
const chipSpecs: Readonly<Record<string, ChipSpec>> = {
  'Capacitor_SMD/C_0201_0603Metric': { kind: 'capacitor', ...size([0.6, 0.3, 0.3, 0.15]) },
  'Capacitor_SMD/C_0402_1005Metric': { kind: 'capacitor', ...size([1, 0.5, 0.5, 0.2]) },
  'Capacitor_SMD/C_0603_1608Metric': { kind: 'capacitor', ...size([1.6, 0.8, 0.8, 0.3]) },
  'Capacitor_SMD/C_0805_2012Metric': { kind: 'capacitor', ...size([2, 1.25, 1.25, 0.4]) },
  'Capacitor_SMD/C_1206_3216Metric': { kind: 'capacitor', ...size([3.2, 1.6, 1.6, 0.4]) },
  'Capacitor_SMD/C_1210_3225Metric': { kind: 'capacitor', ...size([3.2, 2.5, 2.5, 0.4]) },
  'Capacitor_SMD/C_1812_4532Metric': { kind: 'capacitor', ...size([4.5, 3.2, 2.5, 0.5]) },
  'Inductor_SMD/L_0402_1005Metric': { kind: 'inductor', ...size([1, 0.5, 0.5, 0.2]) },
  'Inductor_SMD/L_0603_1608Metric': { kind: 'inductor', ...size([1.6, 0.8, 0.8, 0.3]) },
  'Inductor_SMD/L_0805_2012Metric': { kind: 'inductor', ...size([2, 1.25, 1.25, 0.4]) },
  'Inductor_SMD/L_1206_3216Metric': { kind: 'inductor', ...size([3.2, 1.6, 1.6, 0.4]) },
  'Resistor_SMD/R_0201_0603Metric': { kind: 'resistor', ...size([0.6, 0.3, 0.23, 0.1]) },
  'Resistor_SMD/R_0402_1005Metric': { kind: 'resistor', ...size([1, 0.5, 0.35, 0.2]) },
  'Resistor_SMD/R_0603_1608Metric': { kind: 'resistor', ...size([1.6, 0.8, 0.45, 0.3]) },
  'Resistor_SMD/R_0805_2012Metric': { kind: 'resistor', ...size([2, 1.2, 0.45, 0.3]) },
  'Resistor_SMD/R_1206_3216Metric': { kind: 'resistor', ...size([3.2, 1.6, 0.55, 0.4]) },
  'Resistor_SMD/R_1210_3225Metric': { kind: 'resistor', ...size([3.2, 2.5, 0.55, 0.4]) },
  'Resistor_SMD/R_2010_5025Metric': { kind: 'resistor', ...size([5, 2.5, 0.6, 0.6]) },
  'Resistor_SMD/R_2512_6332Metric': { kind: 'resistor', ...size([6.3, 3.2, 0.6, 0.6]) },
  'Fuse/Fuse_1206_3216Metric': { kind: 'resistor', ...size([3.2, 1.6, 0.55, 0.5]) },
  'LED_SMD/LED_0402_1005Metric': { kind: 'led', ...size([1, 0.5, 0.5, 0.15]), board: 0.2 },
  'LED_SMD/LED_0603_1608Metric': { kind: 'led', ...size([1.6, 0.8, 1.1, 0.3]), board: 0.5 },
  'LED_SMD/LED_0805_2012Metric': { kind: 'led', ...size([2, 1.25, 1.1, 0.35]), board: 0.5 },
  'LED_SMD/LED_1206_3216Metric': { kind: 'led', ...size([3.2, 1.6, 1.1, 0.5]), board: 0.5 },
};

/** A straight bar along x, its long edges rounded, standing `lift` above z = 0. */
const bar = (
  { length, width, height }: Omit<ChipSize, 'band'>,
  { radius, lift }: { radius: number; lift: number },
): ChipMesh => {
  const outline = roundedRectangle([width / 2, height / 2], radius);
  const ringAt = (x: number): Ring =>
    outline.map(({ at, out }) => ({ at: [x, at[0], at[1] + lift + height / 2], normal: [0, out[0], out[1]] }));
  return sweepRings([ringAt(-length / 2), ringAt(length / 2)], { first: [-1, 0, 0], last: [1, 0, 0] });
};

type EndShape = ChipSize & {
  readonly end: 1 | -1;
  readonly radius: number;
  readonly metal: number;
  /** How far the inner edge bows toward the middle of each face. */
  readonly bow: number;
  /** The band's width on the side faces as a share of its width on top. */
  readonly side: number;
  /** How far the end face crowns. */
  readonly crown: number;
};

/** One metal end: a rolled inner edge, the band, rounded edges and corners, and a slightly crowned end face. */
const metalEnd = (shape: EndShape): ChipMesh => {
  const { length, width, height, band, end, radius, metal, bow, side, crown } = shape;
  const [halfW, halfH] = [width / 2, height / 2];
  const [edge, shoulder] = [length / 2 - band, length / 2 - crown - radius];
  const ringAt = (x: number, inset: number, lean: number): Ring =>
    roundedRectangle([halfW - inset, halfH - inset], radius - inset, 4).map(({ at, out }) => {
      const across = Math.abs(out[1]) > Math.SQRT1_2 ? at[0] / halfW : at[1] / halfH;
      // The band's inner edge wanders; the shape is regular again by the shoulder.
      const share = Math.min(1, Math.max(0, (shoulder - x) / (shoulder - edge)));
      const shift = share * (band * (1 - side) * out[0] ** 2 - bow * (1 - across ** 2));
      const normal = [Math.sin(lean), Math.cos(lean)] as const;
      return {
        at: [end * (x + shift), at[0], at[1] + halfH],
        normal: [end * normal[0], out[0] * normal[1], out[1] * normal[1]],
      };
    });
  const quarter = Array.from({ length: arcSteps + 1 }, (_, step) => (Math.PI / 2) * (step / arcSteps));
  const lip = quarter.map((angle) =>
    ringAt(edge + metal * (1 - Math.cos(angle)), metal * (1 - Math.sin(angle)), angle - Math.PI / 2),
  );
  const round = quarter.map((angle) =>
    ringAt(shoulder + radius * Math.sin(angle), radius * (1 - Math.cos(angle)), angle),
  );
  // The end face: the round's last ring drawn in to a point over the crown.
  const rim = round.at(-1)!;
  const slope = (2 * crown) / Math.min(halfW, halfH);
  const crowned = [0.5, 0].map(
    (share): Ring =>
      rim.map(({ at }) => {
        const [y, z] = [at[1] * share, (at[2] - halfH) * share];
        const lean = Math.atan(slope * share);
        const reach = Math.hypot(y, z) || 1;
        return {
          at: [end * (length / 2 - crown * share ** 2), y, z + halfH],
          normal: [end * Math.cos(lean), (Math.sin(lean) * y) / reach, (Math.sin(lean) * z) / reach],
        };
      }),
  );
  // Closed on the inside too, within the body, so a section cut through the part caps it.
  const inside = lip[0]!.map((): Ring[number] => ({ at: [end * edge, 0, halfH], normal: [-end, 0, 0] }));
  return sweepRings([inside, ...lip, ...round, ...crowned], {});
};

const ends = (shape: Omit<EndShape, 'end'>): ChipMesh[] => ([1, -1] as const).map((end) => metalEnd({ ...shape, end }));

/** A tumbled ceramic or ferrite block with dipped ends. */
const dippedChip = (spec: ChipSpec, color: KicadColorName): ChipPart[] => {
  const { length, width, height, band } = spec;
  // About a tenth of the section: 80 µm on a 0603, within what ceramic chips are tumbled to.
  const radius = Math.min(0.15, 0.1 * Math.min(width, height));
  const body = bar(
    { length: length - band, width: width - 2 * dippedMetal, height: height - 2 * dippedMetal },
    { radius: radius - dippedMetal, lift: dippedMetal },
  );
  return [
    { color, mesh: body },
    ...ends({ ...spec, radius, metal: dippedMetal, bow: 0.03 * width, side: 1, crown: 0.01 * width }).map(
      (mesh): ChipPart => ({ color: 'metal grey pins', mesh }),
    ),
  ];
};

/** A snapped alumina slab with plated ends and a film printed on top. */
const platedChip = (spec: ChipSpec): ChipPart[] => {
  const { length, width, height, band } = spec;
  const slab = bar(
    { length: length - band, width: width - 2 * platedMetal, height: height - 2 * platedMetal },
    { radius: 0.01, lift: platedMetal },
  );
  const filmTop = height - 0.002;
  const film = roundedSlab({
    // Its ends lap the rolled edge of the metal.
    length: length - 2 * band + 0.03,
    width: width - Math.min(0.12, 0.12 * width),
    base: height - 2 * platedMetal,
    top: filmTop,
    corner: 0.03,
    roll: { inset: 0.03, drop: filmTop - (height - 2 * platedMetal) },
  });
  return [
    { color: 'white body', mesh: slab },
    { color: 'resistor black body', mesh: film },
    ...ends({ ...spec, radius: 0.03, metal: platedMetal, bow: 0.01, side: 0.6, crown: 0.004 }).map(
      (mesh): ChipPart => ({ color: 'metal grey pins', mesh }),
    ),
  ];
};

/** A plated board with a moulded lens between its ends. */
const ledChip = (spec: ChipSpec): ChipPart[] => {
  const { length, width, height, band, board = height / 2 } = spec;
  const slab = bar(
    { length: length - band, width: width - 2 * platedMetal, height: board - 2 * platedMetal },
    { radius: 0.01, lift: platedMetal },
  );
  const round = 0.12 * width;
  const lens = roundedSlab({
    length: length - 2 * band - 0.02,
    width: width - 0.04,
    base: board - platedMetal + 0.001,
    top: height,
    corner: round / 2,
    roll: { inset: round, drop: round },
  });
  return [
    { color: 'white body', mesh: slab },
    { color: 'red body', mesh: lens },
    ...ends({ ...spec, height: board, radius: 0.03, metal: platedMetal, bow: 0, side: 1, crown: 0.004 }).map(
      (mesh): ChipPart => ({ color: 'gold pins', mesh }),
    ),
  ];
};

/** The KiCad names of the entries whose body Tau models. */
export const chipBodyNames: readonly string[] = Object.keys(chipSpecs);

/**
 * Tau's body for a chip part.
 *
 * @param name - The entry's KiCad name.
 * @returns Its coloured parts, or `undefined` when the entry keeps KiCad's model.
 */
export const chipBody = (name: string): ChipPart[] | undefined => {
  const spec = chipSpecs[name];
  switch (spec?.kind) {
    case 'capacitor': {
      return dippedChip(spec, 'brown body');
    }
    case 'inductor': {
      return dippedChip(spec, 'grey body');
    }
    case 'resistor': {
      return platedChip(spec);
    }
    case 'led': {
      return ledChip(spec);
    }
    default: {
      return undefined;
    }
  }
};
