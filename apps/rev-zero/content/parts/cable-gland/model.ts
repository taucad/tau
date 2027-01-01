import { draw, drawPolysides, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  d: mm(20),
  s: mm(24),
  height: mm(27),
  thread: mm(9),
  cable: mm(12),
};

export default function main({ d, s, height, thread, cable } = defaultParams) {
  const corner = s / Math.sqrt(3);
  const hexagon = (from, to) =>
    drawPolysides(corner, 6)
      .rotate(30)
      .sketchOnPlane('XY', from)
      .extrude(to - from);
  const turned = (points) =>
    points
      .slice(1)
      .reduce((pen, point) => pen.lineTo(point), draw(points[0]))
      .close()
      .sketchOnPlane('XZ')
      .revolve();
  // The nut of the body, a round neck, and the cap that is screwed down on it.
  const [nut, neck, dome] = [0.24, 0.32, 0.72].map((part) => part * height);
  const [flat, fall] = [s * 0.475, (corner - s * 0.475) / Math.sqrt(3)];
  const outer = hexagon(0, nut).intersect(
    turned([
      [0, 0],
      [corner, 0],
      [corner, nut - fall],
      [flat, nut],
      [0, nut],
    ]),
  );
  const inner = turned([
    [0, -thread],
    [d / 2 - 0.8, -thread],
    [d / 2, 0.8 - thread],
    [d / 2, 0],
    [s * 0.45, 0],
    [s * 0.45, neck],
    [0, neck],
  ]);
  const mouth = cable / 2 + (s - cable) * 0.12;
  const round = draw([0, neck])
    .lineTo([flat, neck])
    .lineTo([corner, neck + fall])
    .lineTo([corner, dome])
    .lineTo([s * 0.48, dome + 0.12 * height])
    .lineTo([mouth, height])
    .lineTo([0, height])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const bore = () => makeCylinder(cable / 2, thread + height, [0, 0, -thread]);
  return [
    { shape: outer.fuse(inner).cut(bore()), name: 'Body', color: '#8c9196' },
    { shape: hexagon(neck, height).intersect(round).cut(bore()), name: 'Cap', color: '#7c8186' },
  ];
}
