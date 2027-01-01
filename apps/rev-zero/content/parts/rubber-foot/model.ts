import { draw, drawRoundedRectangle } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  style: oneOf('dome', ['dome', 'cylinder', 'square']),
  w: mm(9.5),
  h: mm(3.8),
};

const rim = 0.4;

export default function main({ style, w, h } = defaultParams) {
  const r = w / 2;
  if (style === 'dome') {
    // A cap of a ball under a straight rim: `half` is the point half way along its arc.
    const cap = h - rim;
    const ball = (r * r + cap * cap) / (2 * cap);
    const angle = Math.asin(r / ball) / 2;
    const half: [number, number] = [ball * Math.sin(angle), ball * (1 - Math.cos(angle))];
    return draw([0, 0])
      .threePointsArcTo([r, cap], half)
      .lineTo([r, h])
      .lineTo([0, h])
      .close()
      .sketchOnPlane('XZ')
      .revolve();
  }
  // The sides lean in by three twentieths of the height, and the edge at the floor is broken by a fifth of it.
  const [edge, floor] = [h / 5, r - 0.15 * h];
  const half = draw([0, 0])
    .lineTo([floor - edge, 0])
    .lineTo([floor + 0.15 * edge, edge])
    .lineTo([r, h])
    .lineTo([0, h])
    .close();
  if (style === 'cylinder') return half.sketchOnPlane('XZ').revolve();
  // A square foot is what its two outlines and its rounded square have in common.
  const outline = half.fuse(half.mirror([0, 1], [0, 0], 'plane'));
  const across = (plane) => outline.sketchOnPlane(plane, -r).extrude(w);
  return drawRoundedRectangle(w, w, w / 10)
    .sketchOnPlane('XY')
    .extrude(h)
    .intersect(across('XZ'))
    .intersect(across('YZ'));
}
