/* eslint-disable @typescript-eslint/naming-convention -- glTF extension keys use standardized names. */
import { draw, drawRoundedRectangle } from 'replicad';
import type { Material, Model } from '@taucad/replicad/model';

export const defaultParams = {
  rows: 8,
  columns: 8,
  /** Centre-to-centre spacing; a 5 mm lens at 6 mm pitch overlaps its neighbours from any oblique view. */
  pitch: 6,
  lensDiameter: 5,
  lensHeight: 8.6,
  boardThickness: 1.6,
  roughness: 0.05,
};

/** One hue per row, as a lens dye (sRGB). */
const rowColors: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0.08, 0.06],
  [1, 0.42, 0.02],
  [1, 0.82, 0.05],
  [0.25, 0.85, 0.2],
  [0.05, 0.8, 0.75],
  [0.1, 0.3, 0.95],
  [0.5, 0.15, 0.95],
  [0.95, 0.15, 0.6],
];

const srgbToLinear = (value: number): number =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;

/**
 * A dyed, clear-cast 5 mm lens: full transmission with the colour carried by volume attenuation, so a lens seen
 * through another lens mixes both dyes. Thickness and attenuation distance are metres (glTF units).
 * @param lens - Material name, dye colour (sRGB), diameter in millimetres and surface roughness.
 * @returns The lens material.
 */
const lensMaterial = (lens: {
  name: string;
  color: readonly [number, number, number];
  diameter: number;
  roughness: number;
}): Material => {
  const tint: [number, number, number] = [
    srgbToLinear(lens.color[0]),
    srgbToLinear(lens.color[1]),
    srgbToLinear(lens.color[2]),
  ];
  return {
    name: lens.name,
    pbrMetallicRoughness: {
      baseColorFactor: [...tint, 1],
      metallicFactor: 0,
      roughnessFactor: lens.roughness,
    },
    extensions: {
      KHR_materials_transmission: { transmissionFactor: 1 },
      KHR_materials_ior: { ior: 1.5 },
      KHR_materials_volume: {
        thicknessFactor: lens.diameter / 1000,
        attenuationColor: tint,
        attenuationDistance: lens.diameter / 500,
      },
    },
  };
};

/**
 * An 8 × 8 matrix of standing 5 mm dome LEDs on a black board: every oblique view stacks several dyed lenses in
 * front of one another. Each lens is its own part, so the viewer draws each separately. Dimensions are millimetres.
 * @param p - Parameters.
 * @returns The model.
 */
export default function main(p = defaultParams): Model {
  const radius = p.lensDiameter / 2;
  const flange = radius + 0.4;
  const shoulder = p.lensHeight - radius;
  const diagonal = Math.SQRT1_2 * radius;
  // Flange, cylindrical body and hemispherical dome, revolved about +Z: a solid cast lens.
  const lens = draw([0, 0])
    .hLine(flange)
    .vLine(1)
    .hLineTo(radius)
    .vLineTo(shoulder)
    .threePointsArcTo([0, p.lensHeight], [diagonal, shoulder + diagonal])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const width = p.columns * p.pitch + 4;
  const depth = p.rows * p.pitch + 4;
  const board = drawRoundedRectangle(width, depth, 1.5)
    .sketchOnPlane('XY', -p.boardThickness)
    .extrude(p.boardThickness);
  const materials = rowColors.map((color, index) =>
    lensMaterial({
      name: `Dyed lens ${index + 1}`,
      color,
      diameter: p.lensDiameter,
      roughness: p.roughness,
    }),
  );
  const leds: Model['shapes'] = [];
  for (let row = 0; row < p.rows; row += 1) {
    for (let column = 0; column < p.columns; column += 1) {
      leds.push({
        name: `LED R${row + 1}C${column + 1}`,
        shape: lens
          .clone()
          .translate([
            (column - (p.columns - 1) / 2) * p.pitch,
            (row - (p.rows - 1) / 2) * p.pitch,
            0,
          ]),
        material: materials[row % materials.length]!,
      });
    }
  }
  return {
    shapes: [
      {
        name: 'Matrix board',
        shape: board,
        material: {
          name: 'Black solder mask',
          pbrMetallicRoughness: {
            baseColorFactor: [0.016, 0.016, 0.018, 1],
            metallicFactor: 0,
            roughnessFactor: 0.45,
          },
        },
      },
      ...leds,
    ],
  };
}
