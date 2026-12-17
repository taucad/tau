import { draw, makeCylinder, type Shape3D, type Sketch } from 'replicad';
import { propeller } from '../lib/params.js';

export const defaultParams = { rotation: 'CW' };

/** Blade root radius, inside the hub, and the tip radius. */
const rootRadius = 1.8;
const tipRadius = propeller.radius;

/**
 * Blade stations, evenly spaced in span so the loft's B-spline has no crowded knots to
 * overshoot between. Each row is a span fraction from root (0) to tip (1); chord, thickness
 * and sweep are smooth functions of it below, so neighbouring sections differ only a little.
 */
const spans = [0, 0.14, 0.28, 0.42, 0.56, 0.7, 0.82, 0.92, 0.985];

/** The last span fraction, which sits on the tip radius. */
const tipSpan = 0.985;

/**
 * Planform: a quadratic chord peaking near 45 % span, multiplied by an elliptic tip factor
 * that rounds the tip without closing the loft to a point.
 */
const chordAt = (u: number): number =>
  (4.4 + 14 * u - 14.5 * u * u) * Math.sqrt(1 - u ** 8);

/** Thickness as a fraction of chord: thick at the root for stiffness, thin outboard. */
const thicknessAt = (u: number): number => 0.14 - 0.05 * u;

/** Sweep of the section toward the trailing edge, growing smoothly to the tip. */
const sweepAt = (u: number): number => 2 * u * u;

/**
 * Pitch angle for a constant geometric pitch, with the radius softened near the axis so the
 * root twist rises smoothly instead of standing the blade on edge or meeting a clamp.
 */
const pitchAngle = (radius: number): number =>
  (Math.atan(propeller.pitch / (2 * Math.PI * Math.hypot(radius, 3))) * 180) /
  Math.PI;

/**
 * Cambered blade section drawn with two Bezier spans, nose at the origin and chord along +X.
 * The nose handles are vertical, which rounds the leading edge; the spans meet again at a
 * fine trailing edge. Thickness scales the whole section uniformly, so every station is the
 * same shape and the loft between them stays fair.
 */
const aerofoil = (chord: number, thickness: number) => {
  const scale = thickness / 0.1;
  return draw([0, 0])
    .cubicBezierCurveTo(
      [chord, 0],
      [0, 0.085 * chord * scale],
      [0.45 * chord, 0.135 * chord * scale],
    )
    .cubicBezierCurveTo(
      [0, 0],
      [0.5 * chord, 0.03 * chord * scale],
      [0, -0.045 * chord * scale],
    )
    .close();
};

/**
 * One blade along +X for a clockwise rotor (seen from above): the leading edge faces -Y and
 * is the high edge. Each section is pitched about its 35 % chord point.
 */
const blade = (): Shape3D => {
  const sections = spans.map((u) => {
    const radius = rootRadius + ((tipRadius - rootRadius) * u) / tipSpan;
    const chord = chordAt(u);
    return aerofoil(chord, thicknessAt(u))
      .translate([-0.35 * chord + sweepAt(u), 0])
      .rotate(-pitchAngle(radius))
      .sketchOnPlane('YZ', radius) as Sketch;
  });
  // No loft end point: closing a twisted loft to a point re-pairs the section vertices and
  // spirals the surface. The last station is a short chord, which reads as a rounded tip.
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
