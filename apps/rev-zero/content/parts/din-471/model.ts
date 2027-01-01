import { draw, drawCircle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d1: mm(10),
  d3: mm(9.3),
  s: mm(1),
  a: mm(3.3),
  b: mm(1.8),
  d5: mm(1.5),
};

type Point = [number, number];
const along = ([x, y]: Point, far: number): Point => [(x * far) / Math.hypot(x, y), (y * far) / Math.hypot(x, y)];
const sum = ([x, y]: Point, [u, v]: Point): Point => [x + u, y + v];
const less = ([x, y]: Point, [u, v]: Point): Point => [x - u, y - v];
const other = ([x, y]: Point): Point => [-x, y];

// One outline, the same on both sides of Y, with its split at -Y. Two circles that are not on one centre make the ring narrow
// from b to 0.6 b. A lug is a circle as wide as it is high, squared off at the split. Up to a shaft of 9 the pliers hold it by a
// half round in the end of each lug, and above by a hole.
export default function main({ d1, d3, s, a, b, d5 } = defaultParams) {
  const [edge, tip, wide] = [d3 / 2, d3 / 2 + a, d3 / 2 + b * 0.8];
  const centre: Point = [0, b * 0.2];
  const split = d5 / 2;
  const at = (far: number): Point => [split, -Math.sqrt(far * far - split * split)];
  const across = split + a / 2;
  const middle: Point = [across, -Math.sqrt(((edge + tip) / 2) ** 2 - across ** 2)];
  const top = along(middle, tip);
  // Where the lug's circle leaves the ring's.
  const [x, y] = less(middle, centre);
  const apart = Math.hypot(x, y);
  const near = (apart * apart + wide * wide - (a * a) / 4) / (2 * apart);
  const beside = Math.sqrt(wide * wide - near * near);
  const root = sum(centre, [(near * x - beside * y) / apart, (near * y + beside * x) / apart]);
  const round = sum(middle, along(sum(less(top, middle), less(root, middle)), a / 2));
  const crown = along(sum(at(tip), top), tip);
  const outline = draw(at(edge))
    .lineTo(at(tip))
    .threePointsArcTo(top, crown)
    .threePointsArcTo(root, round)
    .threePointsArcTo(other(root), [0, centre[1] + wide])
    .threePointsArcTo(other(top), other(round))
    .threePointsArcTo(other(at(tip)), other(crown))
    .lineTo(other(at(edge)))
    .threePointsArcTo(at(edge), [0, edge])
    .close();
  const eye: Point = [d1 > 9 ? middle[0] : split, middle[1]];
  return outline
    .cut(drawCircle(d5 / 2).translate(eye))
    .cut(drawCircle(d5 / 2).translate(other(eye)))
    .sketchOnPlane('XY')
    .extrude(s);
}
