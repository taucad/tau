import { drawRoundedRectangle, makeBox, type Shape3D, type Sketch } from 'replicad';
import { fuselageSolid } from '../lib/fuselage.js';
import { body, tailWindow } from '../lib/params.js';

const span = 200;

/** Depth of the locating lip that drops inside the lower shell's rim. */
const lipDepth = 1.4;
const lipWall = 0.8;

/**
 * Canopy: the top of the fuselage mould line as a shell, with a lip that registers inside
 * the lower shell, cooling slots over the electronics and a tail notch for the connectors.
 */
export function buildCanopy(): Shape3D {
  const cavity = fuselageSolid(body.wall);
  const dome = fuselageSolid(0)
    .cut(cavity.clone())
    .cut(makeBox([-span, -span, -span], [span, span, 0]));

  // The lip is the cavity's own skin, so it follows the inner wall at every station.
  const lip = cavity
    .cut(fuselageSolid(body.wall + lipWall))
    .intersect(makeBox([body.tailX + body.wall + 0.6, -span, -lipDepth], [body.noseX - 6, span, 0.4]));

  const tailNotch = (
    drawRoundedRectangle(2 * tailWindow.halfWidth, tailWindow.topZ - tailWindow.bottomZ, tailWindow.radius).sketchOnPlane(
      'YZ',
      body.tailX - 1,
    ) as Sketch
  )
    .extrude(body.wall + 4)
    .translateZ((tailWindow.topZ + tailWindow.bottomZ) / 2);

  // Six cooling slots in two rows over the motor drivers and the regulator.
  const slots = [-18, -12, -6].flatMap((x) =>
    [1, -1].map((side) =>
      (drawRoundedRectangle(4.2, 1.3, 0.64).sketchOnPlane('XY', 2) as Sketch)
        .extrude(body.crown)
        .rotate(side * 28, [0, 0, 0], [0, 0, 1])
        .translate([x, side * 4.4, 0]),
    ),
  );

  return dome.fuse(lip).cutAll([tailNotch, ...slots]);
}

export default function main() {
  return [{ shape: buildCanopy(), name: 'canopy', color: '#20242b', roughness: 0.35 }];
}
