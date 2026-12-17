import { draw, makeCylinder, type Shape3D, type Sketch } from 'replicad';
import { propeller } from '../lib/params.js';

export const defaultParams = { rotation: 'CW' };

/**
 * Blade stations from the hub to the tip: radius, chord, thickness as a fraction of chord,
 * and sweep toward the trailing edge. Pitch angle comes from the geometric pitch, so every
 * station advances the same distance per revolution.
 */
const stations: ReadonlyArray<
  readonly [radius: number, chord: number, thickness: number, sweep: number]
> = [
  [1.8, 4.4, 0.16, 0],
  [4.8, 6.3, 0.13, 0],
  [8, 7.6, 0.11, 0.1],
  [12, 7.4, 0.1, 0.4],
  [16, 6, 0.09, 0.9],
  [18.4, 4.3, 0.09, 1.45],
  [19.5, 2.5, 0.1, 1.85],
  [19.9, 1.2, 0.14, 2.1],
  [20, 0.5, 0.2, 2.2],
];

/** Largest pitch angle, at the root, where the helix would otherwise stand the blade on edge. */
const maxPitch = 40;

const pitchAngle = (radius: number): number =>
  Math.min(
    maxPitch,
    (Math.atan(propeller.pitch / (2 * Math.PI * radius)) * 180) / Math.PI,
  );

/**
 * Cambered blade section drawn with two Bezier spans, nose at the origin and chord along +X.
 * The nose handles are vertical, which rounds the leading edge; the spans meet again at a
 * fine trailing edge.
 */
const aerofoil = (chord: number, thickness: number) => {
  const scale = thickness / 0.1;
  return draw([0, 0])
    .cubicBezierCurveTo(
      [chord, 0],
      [0, 0.085 * chord * scale],
      [0.45 * chord, (0.06 + 0.075 * scale) * chord],
    )
    .cubicBezierCurveTo(
      [0, 0],
      [0.5 * chord, (0.06 - 0.03 * scale) * chord],
      [0, -0.045 * chord * scale],
    )
    .close();
};

/**
 * One blade along +X for a clockwise rotor (seen from above): the leading edge faces -Y and
 * is the high edge. Each section is pitched about its 35 % chord point.
 */
const blade = (): Shape3D => {
  const sections = stations.map(
    ([radius, chord, thickness, sweep]) =>
      aerofoil(chord, thickness)
        .translate([-0.35 * chord + sweep, 0])
        .rotate(-pitchAngle(radius))
        .sketchOnPlane('YZ', radius) as Sketch,
  );
  // No loft end point: closing a twisted loft to a point re-pairs the section vertices and
  // spirals the surface. The last station is a 0.5 mm chord, which reads as a rounded tip.
  const [root, ...outer] = sections as [Sketch, ...Sketch[]];
  return root.loftWith(outer, { ruled: false });
};

/** Propeller about its own axis with the blade plane at Z = 0. */
export function buildPropeller(p = defaultParams): Shape3D {
  if (p.rotation !== 'CW' && p.rotation !== 'CCW') {
    throw new Error('Propeller rotation must be CW or CCW.');
  }
  const bottom = propeller.hubBottomZ - propeller.planeZ;
  const top = propeller.hubTopZ - propeller.planeZ;
  const hub = draw([0, bottom])
    .hLineTo(propeller.hubRadius - 0.3)
    .lineTo([propeller.hubRadius, bottom + 0.3])
    .vLineTo(top - 1.5)
    .cubicBezierCurveTo([0, top], [propeller.hubRadius, top - 0.5], [1.4, top])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const blades = Array.from({ length: propeller.blades }, (_, index) =>
    blade().rotate((360 / propeller.blades) * index, [0, 0, 0], [0, 0, 1]),
  );
  // The bore is blind: the hub presses on until the shaft tip seats.
  const bore = makeCylinder(propeller.bore / 2, top - bottom - 0.6, [
    0,
    0,
    bottom - 0.1,
  ]);
  const rotor = hub.fuseAll(blades).cut(bore);
  return p.rotation === 'CCW' ? (rotor.mirror('XZ') as Shape3D) : rotor;
}

export default function main(p = defaultParams) {
  return [
    {
      shape: buildPropeller(p),
      name: `propeller-${p.rotation}`,
      color: p.rotation === 'CW' ? '#ff5b1f' : '#2f8cff',
      roughness: 0.3,
    },
  ];
}
