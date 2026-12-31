import { draw, makeBaseBox, makeCompound } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  pins: 4,
  rows: 1,
  grid: mm(2.54),
  one: mm(2.5),
  two: mm(5.08),
  height: mm(8.5),
  spare: mm(0.5),
  depth: mm(6.1),
  hole: mm(0.8),
  blade: mm(0.64),
  thick: mm(0.4),
  below: mm(3.1),
};

// A hole and a tail are made once and placed many times, and all holes are cut at once.
export default function main({
  pins,
  rows,
  grid,
  one,
  two,
  height,
  spare,
  depth,
  hole,
  blade,
  thick,
  below,
} = defaultParams) {
  const everywhere = (shape) =>
    makeCompound(
      Array.from({ length: pins * rows }, (_, at) =>
        shape.clone().translate(Math.floor(at / rows) * grid, (at % rows) * grid, 0),
      ),
    );

  // The mouth slopes at 45 degrees and is as wide as leaves a wall between two.
  const mouth = grid * 0.7;
  const slope = (mouth - hole) / 2;
  const funnel = makeBaseBox(mouth, mouth, 2 * slope)
    .translate(0, 0, height - slope)
    .chamfer(slope, (edges) => edges.inPlane('XY', height - slope));
  const holes = everywhere(funnel.fuse(makeBaseBox(hole, hole, depth - slope).translate(0, 0, height - depth)));
  const body = makeBaseBox(pins * grid + spare, rows === 1 ? one : two, height)
    .translate(((pins - 1) * grid) / 2, ((rows - 1) * grid) / 2, 0)
    .cut(holes);

  const [half, tip] = [blade / 2, blade / 4];
  const tail = draw([-half, 0])
    .lineTo([-half, 2 * tip - below])
    .lineTo([-tip, -below])
    .lineTo([tip, -below])
    .lineTo([half, 2 * tip - below])
    .lineTo([half, 0])
    .close()
    .sketchOnPlane('XZ', -thick / 2)
    .extrude(thick);
  return [
    { shape: body, name: 'Body', color: '#1d1d1f' },
    { shape: everywhere(tail), name: 'Tails', color: '#d4af37' },
  ];
}
