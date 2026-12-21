import { draw, makeBox, type Shape3D, type Sketch } from 'replicad';
import { body, bodyCrown, bodyDepth, bodyHalfWidth } from './params.js';

const span = 200;

/**
 * Largest share of a section's half-width and depth its bilge may take. Toward the nose the
 * sections shrink below the full bilge and this ratio takes over; kept under one half, it leaves
 * a keel flat and a wall flat in every section, down to the last one at the nose pad.
 */
const limit = 0.46;

/** Control-arm fraction that makes a cubic Bezier a quarter-ellipse. */
const quarter = 0.5523;

type Point = [number, number];

/**
 * One rounded corner of a section, in (Y, distance from the seam): from the wall at `turn`
 * round to the flat `extent` from the seam. The mould line turns through a quarter-ellipse. A
 * cavity does the same until its surface is 45 degrees from the flat, then runs straight to it:
 * each shell is printed with its seam on the build plate, and that chamfer is the steepest
 * ceiling its inside may have. The flat beyond it is printed as a bridge.
 */
const corner = ({
  halfWidth,
  extent,
  run,
  rise,
  chamfered,
}: {
  halfWidth: number;
  extent: number;
  run: number;
  rise: number;
  chamfered: boolean;
}): { turn: number; end: Point; handles: [Point, Point]; flat?: Point } => {
  const turn = extent - rise;
  const centre = halfWidth - run;
  if (!chamfered) {
    return {
      turn,
      end: [centre, extent],
      handles: [
        [halfWidth, turn + quarter * rise],
        [centre + quarter * run, extent],
      ],
    };
  }
  // The arc from the wall to the point whose tangent is at 45 degrees, as one cubic Bezier.
  const sweep = Math.atan2(rise, run);
  const handle = (4 / 3) * Math.tan(sweep / 4);
  const onArc = (u: number, v: number): Point => [
    centre + run * u,
    turn + rise * v,
  ];
  const end = onArc(Math.cos(sweep), Math.sin(sweep));
  return {
    turn,
    end,
    handles: [
      onArc(1, handle),
      onArc(
        Math.cos(sweep) + handle * Math.sin(sweep),
        Math.sin(sweep) - handle * Math.cos(sweep),
      ),
    ],
    flat: [end[0] - (extent - end[1]), extent],
  };
};

/**
 * One fuselage cross-section in the YZ plane, drawn from the right end of the seam: a wall
 * that drops vertically past the board, turns through a quarter-ellipse bilge into a flat keel,
 * and is closed over the top by the same form, two rounded shoulders and a flat roof. The walls
 * cross the seam vertically, so the lower shell and the canopy meet tangent to each other. Every
 * section of one loft has the same edges, which lets the loft pair them station to station
 * without twisting.
 */
const section = (x: number, inset: number, chamfered: boolean): Sketch => {
  const halfWidth = bodyHalfWidth(x) - inset;
  const crown = bodyCrown(x) - inset;
  const depth = bodyDepth(x) - inset;
  const below = corner({
    halfWidth,
    extent: depth,
    run: Math.min(body.bilgeRun - inset, limit * halfWidth),
    rise: Math.min(body.bilgeRise - inset, limit * depth),
    chamfered,
  });
  const above = corner({
    halfWidth,
    extent: crown,
    run: Math.min(body.shoulderRun - inset, limit * halfWidth),
    rise: Math.min(body.shoulderRise - inset, limit * crown),
    chamfered,
  });
  const down = ([y, d]: Point): Point => [y, -d];
  const left = ([y, z]: Point): Point => [-y, z];
  let pen = draw([halfWidth, 0])
    .vLineTo(-below.turn)
    .cubicBezierCurveTo(
      down(below.end),
      down(below.handles[0]),
      down(below.handles[1]),
    );
  pen = below.flat
    ? pen
        .lineTo(down(below.flat))
        .lineTo(left(down(below.flat)))
        .lineTo(left(down(below.end)))
    : pen.lineTo(left(down(below.end)));
  pen = pen
    .cubicBezierCurveTo(
      [-halfWidth, -below.turn],
      left(down(below.handles[1])),
      left(down(below.handles[0])),
    )
    .vLineTo(above.turn)
    .cubicBezierCurveTo(
      left(above.end),
      left(above.handles[0]),
      left(above.handles[1]),
    );
  pen = above.flat
    ? pen.lineTo(left(above.flat)).lineTo(above.flat).lineTo(above.end)
    : pen.lineTo(above.end);
  return pen
    .cubicBezierCurveTo(
      [halfWidth, above.turn],
      above.handles[1],
      above.handles[0],
    )
    .close()
    .sketchOnPlane('YZ', x) as Sketch;
};

/** How far short of the nose station the mould line ends, in a small flat pad. */
const nosePad = 0.3;

/** Where the parallel mid-body ends and the nose starts to close. */
const shoulderX = 14;

/**
 * Stations from `from` to `to`: evenly spaced along the parallel mid-body, then packed toward the
 * nose where the form closes. Sine-packing the whole length leaves the long, straight tail with
 * too few sections, and the B-spline loft then bulges past its own sections there by more than
 * the wall, which pushes the cavity through the keel.
 */
const stations = (from: number, to: number): number[] => {
  const straight = 6;
  const nose = 8;
  return [
    ...Array.from(
      { length: straight },
      (_, index) => from + ((shoulderX - from) * index) / straight,
    ),
    ...Array.from(
      { length: nose },
      (_, index) =>
        shoulderX +
        (to - shoulderX) * Math.sin((Math.PI / 2) * (index / (nose - 1))),
    ),
  ];
};

/**
 * The fuselage mould line lofted through its sections. It stops just short of the nose station
 * in a small flat pad: closing the loft to a point leaves a pole there that no tessellator
 * shades cleanly. `inset` shrinks every section by the same amount, which gives the cavity for a
 * shell of that wall. A cavity stops at a flat bulkhead short of the tip, so the nose is a
 * solid bumper, and `chamfered` gives it the 45 degree bilge the lower shell prints with.
 */
export const fuselageSolid = (inset = 0, chamfered = false): Shape3D => {
  const tail = body.tailX + inset;
  const last = body.noseX - (inset === 0 ? nosePad : body.noseBlock);
  const [first, ...rest] = stations(tail, last).map((x) =>
    section(x, inset, chamfered),
  ) as [Sketch, ...Sketch[]];
  return first.loftWith(rest, { ruled: false });
};

/**
 * Everything above the seam plane: the tool that parts the mould line into the lower shell
 * (cut) and the canopy (intersect). The seam is level from tail to nose, so each shell has one
 * flat face to print on.
 */
export const aboveSeam = (): Shape3D =>
  makeBox([-span, -span, 0], [span, span, span]);
