import {
  drawRoundedRectangle,
  makeCylinder,
  type Shape3D,
  type Sketch,
} from 'replicad';
import { aboveSeam, fuselageSolid } from '../lib/fuselage.js';
import { board, body, canopyPost, tailWindow } from '../lib/params.js';

const span = 200;

/**
 * Canopy: the mould line above the seam as a two-line shell, printed seam down. A post stands
 * on the board over each mounting hole; one screw through it clamps the canopy and the board to
 * the rail below, and its head sits in a pocket in the roof. The roof is flat between its two
 * shoulders and the cavity meets it through a 45 degree chamfer, so it prints as a bridge.
 */
export function buildCanopy(): Shape3D {
  const mould = fuselageSolid(0);
  const cavity = fuselageSolid(body.canopyWall, true);
  const dome = mould.clone().cut(cavity).intersect(aboveSeam());

  // Each post is the mould line's own material under the roof, so it meets the roof without a seam.
  const posts = board.holes.map(({ x, y }) =>
    makeCylinder(canopyPost.radius, span, [x, y, 0]).intersect(mould.clone()),
  );
  const holes = board.holes.flatMap(({ x, y }) => [
    makeCylinder(canopyPost.holeDiameter / 2, span, [x, y, -1]),
    makeCylinder(canopyPost.pocketRadius, span, [x, y, canopyPost.seatZ]),
  ]);

  // The USB-C plug and the cell's leads pass through one notch in the tail.
  const tailNotch = (
    drawRoundedRectangle(
      2 * tailWindow.halfWidth,
      2 * tailWindow.topZ,
      tailWindow.radius,
    ).sketchOnPlane('YZ', body.tailX - 1) as Sketch
  ).extrude(body.canopyWall + 3);

  // Six cooling slots in two rows over the regulator and the flight MCU.
  const slots = [-9, -3, 3].flatMap((x) =>
    [1, -1].map((side) =>
      (drawRoundedRectangle(4.2, 1.2, 0.59).sketchOnPlane('XY', 2) as Sketch)
        .extrude(body.crown)
        .rotate(side * 28, [0, 0, 0], [0, 0, 1])
        .translate([x, side * 3.6, 0]),
    ),
  );

  return dome.fuseAll(posts).cutAll([...holes, tailNotch, ...slots]);
}

export default function main() {
  return [
    { shape: buildCanopy(), name: 'canopy', color: '#20242b', roughness: 0.35 },
  ];
}
