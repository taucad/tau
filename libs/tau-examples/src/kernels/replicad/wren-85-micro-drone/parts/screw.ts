import { draw, makeBox, type Shape3D } from 'replicad';
import { screw } from '../lib/params.js';

/**
 * M2 x 4 pan-head thread-forming screw about its own axis, underside of the head at Z = 0.
 * The thread is a callout, not geometry: the shank is the thread's root cylinder, which clears
 * the standoff pilot, so the nominal assembly has no shared material to excuse.
 */
export function buildScrew(): Shape3D {
  const { rootDiameter, length, headRadius, headHeight } = screw;
  const blank = draw([0, -length])
    .hLineTo(rootDiameter / 2 - 0.3)
    .lineTo([rootDiameter / 2, -length + 0.4])
    .vLineTo(0)
    .hLineTo(headRadius)
    .vLineTo(headHeight * 0.35)
    .cubicBezierCurveTo(
      [0, headHeight],
      [headRadius, headHeight * 0.85],
      [headRadius * 0.6, headHeight],
    )
    .close()
    .sketchOnPlane('XZ')
    .revolve() as Shape3D;
  // Cross recess, two slots deep enough for a PH0 driver.
  const slot = (angle: number): Shape3D =>
    makeBox(
      [-1.15, -0.22, headHeight - 0.7],
      [1.15, 0.22, headHeight + 0.2],
    ).rotate(angle, [0, 0, 0], [0, 0, 1]);
  return blank.cutAll([slot(0), slot(90)]);
}

export default function main() {
  return [
    {
      shape: buildScrew(),
      name: 'screw-M2x4',
      color: '#2a2d31',
      metalness: 0.9,
      roughness: 0.4,
    },
  ];
}
