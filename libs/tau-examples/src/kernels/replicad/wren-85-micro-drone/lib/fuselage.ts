import { draw, type Shape3D, type Sketch } from 'replicad';
import { body, bodyCrown, bodyDepth, bodyHalfWidth } from './params.js';

/**
 * One fuselage cross-section in the YZ plane, drawn from the right end of the seam:
 * a flat-sided belly with two radiused corners, closed by a two-span Bezier canopy
 * arch. The arch leaves the seam vertically, so the lower shell and the canopy meet
 * tangent to each other. Every section has the same seven edges, which lets the
 * loft pair them station to station without twisting.
 */
const section = (x: number, inset: number): Sketch => {
  const halfWidth = bodyHalfWidth(x) - inset;
  const crown = bodyCrown(x) - inset;
  const depth = bodyDepth(x) - inset;
  const radius = Math.min(body.bellyRadius - inset, 0.46 * halfWidth, 0.46 * depth);
  const handle = body.canopyFullness;
  return draw([halfWidth, 0])
    .vLineTo(-(depth - radius))
    .tangentArcTo([halfWidth - radius, -depth])
    .hLineTo(-(halfWidth - radius))
    .tangentArcTo([-halfWidth, -(depth - radius)])
    .vLineTo(0)
    .cubicBezierCurveTo([0, crown], [-halfWidth, handle * crown], [-handle * halfWidth, crown])
    .cubicBezierCurveTo([halfWidth, 0], [handle * halfWidth, crown], [halfWidth, handle * crown])
    .close()
    .sketchOnPlane('YZ', x) as Sketch;
};

/** Stations from `from` to `to`, packed toward the nose where the form closes. */
const stations = (from: number, to: number, count: number): number[] =>
  Array.from({ length: count }, (_, index) => from + (to - from) * Math.sin((Math.PI / 2) * (index / (count - 1))));

/**
 * The fuselage mould line lofted through its sections and closed to a point at the nose.
 * `inset` shrinks every section by the same amount, which gives the cavity for a shell of
 * that wall. The cavity stops at a flat bulkhead short of the tip, so the nose is a solid bumper.
 */
export const fuselageSolid = (inset = 0): Shape3D => {
  const tail = body.tailX + inset;
  const last = body.noseX - (inset === 0 ? 1.2 : 4);
  const [first, ...rest] = stations(tail, last, 10).map((x) => section(x, inset)) as [Sketch, ...Sketch[]];
  return first.loftWith(rest, inset === 0 ? { ruled: false, endPoint: [body.noseX, 0, 0] } : { ruled: false });
};
