import { draw, type Shape3D, type Sketch } from 'replicad';
import { body, bodyCrown, bodyDepth, bodyHalfWidth, sheer } from './params.js';

const span = 200;

/**
 * Largest share of a section's half-width and depth its bilge may take. Toward the nose the
 * sections shrink below the full bilge and this ratio takes over; kept under one half, it leaves
 * a keel flat and a wall flat in every section, down to the last one at the nose pad.
 */
const limit = 0.46;

/** Control-arm fraction that makes a cubic Bezier a quarter-ellipse. */
const quarter = 0.5523;

/**
 * One fuselage cross-section in the YZ plane, drawn from the right end of the seam: a wall
 * that drops vertically past the board, turns through a tall quarter-ellipse bilge into a flat
 * keel, and is closed by a two-span Bezier canopy arch. The arch leaves the seam vertically,
 * so the lower shell and the canopy meet tangent to each other. Every section has the same
 * seven edges, which lets the loft pair them station to station without twisting.
 */
const section = (x: number, inset: number): Sketch => {
  const halfWidth = bodyHalfWidth(x) - inset;
  const crown = bodyCrown(x) - inset;
  const depth = bodyDepth(x) - inset;
  const run = Math.min(body.bilgeRun - inset, limit * halfWidth);
  const rise = Math.min(body.bilgeRise - inset, limit * depth);
  const turn = -(depth - rise);
  const handle = body.canopyFullness;
  return draw([halfWidth, 0])
    .vLineTo(turn)
    .cubicBezierCurveTo(
      [halfWidth - run, -depth],
      [halfWidth, turn - quarter * rise],
      [halfWidth - run + quarter * run, -depth],
    )
    .hLineTo(-(halfWidth - run))
    .cubicBezierCurveTo(
      [-halfWidth, turn],
      [-(halfWidth - run + quarter * run), -depth],
      [-halfWidth, turn - quarter * rise],
    )
    .vLineTo(0)
    .cubicBezierCurveTo(
      [0, crown],
      [-halfWidth, handle * crown],
      [-handle * halfWidth, crown],
    )
    .cubicBezierCurveTo(
      [halfWidth, 0],
      [handle * halfWidth, crown],
      [halfWidth, handle * crown],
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
 * shell of that wall. The cavity stops at a flat bulkhead short of the tip, so the nose is a
 * solid bumper.
 */
export const fuselageSolid = (inset = 0): Shape3D => {
  const tail = body.tailX + inset;
  const last = body.noseX - (inset === 0 ? nosePad : 4);
  const [first, ...rest] = stations(tail, last).map((x) =>
    section(x, inset),
  ) as [Sketch, ...Sketch[]];
  return first.loftWith(rest, { ruled: false });
};

/**
 * Everything above the sheer line, lowered by `drop`: the tool that parts the mould line into
 * the lower shell (cut) and the canopy (intersect). One Bezier carries the seam from level to
 * its sweep over the bow, so the parting faces of the two shells are the same surface.
 */
export const aboveSheer = (drop = 0): Shape3D => {
  const { riseX, endX, endZ } = sheer;
  return (
    draw([-span, -drop])
      .hLineTo(riseX)
      .cubicBezierCurveTo(
        [endX, endZ - drop],
        [riseX + 9.5, -drop],
        [endX - 3.2, endZ - drop - 6.4],
      )
      .hLineTo(span)
      .vLineTo(span)
      .hLineTo(-span)
      .close()
      .sketchOnPlane('XZ', -span) as Sketch
  ).extrude(2 * span);
};
