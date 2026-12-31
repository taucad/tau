import { draw, drawCircle, drawRectangle, makeCompound } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  poles: 2,
  grid: mm(5),
  depth: mm(9.8),
  front: mm(4.6),
  height: mm(13.8),
  margin: mm(2.5),
  sill: mm(7.3),
  back: mm(4.5),
  crest: mm(2.1),
  crown: mm(4.7),
  clamp: mm(3.8),
  screw: mm(3.4),
  tail: mm(3.5),
  wide: mm(0.9),
  thick: mm(0.9),
};

export default function main({
  poles,
  grid,
  depth,
  front,
  height,
  margin,
  sill,
  back,
  crest,
  crown,
  clamp,
  screw,
  tail,
  wide,
  thick,
} = defaultParams) {
  // A block is one place of it, set side by side, and a thin end where the maker's body is longer than its places.
  const along = (shape) =>
    makeCompound(Array.from({ length: poles }, (_, at) => shape.clone().translate(at * grid, 0, 0)));
  const over = margin - grid / 2;

  // For each pole a funnel for the wire, a clamp behind it, and a shaft for the screw over the clamp.
  const [floor, wall] = [height / 10, depth / 5];
  const [middle, face, top] = [floor + clamp / 2, wall - front, floor + clamp];
  const mouth = drawRectangle(clamp - 0.2, clamp - 0.2)
    .translate(0, middle)
    .sketchOnPlane('XZ', front);
  const funnel = mouth.extrude(-wall, { extrusionProfile: { profile: 'linear', endFactor: 0.8 } });
  const chamber = drawRectangle(clamp, clamp)
    .translate(0, face + clamp / 2)
    .sketchOnPlane('XY', floor)
    .extrude(clamp);
  const shaft = drawCircle(screw / 2 + 0.1)
    .translate(0, face + clamp / 2)
    .sketchOnPlane('XY', top)
    .extrude(height - top);
  const side = draw([-front, 0])
    .lineTo([depth - front, 0])
    .lineTo([depth - front, back])
    .lineTo([crest + crown - front, height])
    .lineTo([crest - front, height])
    .lineTo([-front, sill])
    .close();
  const strip = (from, wide) => side.sketchOnPlane('YZ', from).extrude(wide);
  const place = strip(-grid / 2, grid)
    .cut(chamber)
    .cut(funnel)
    .cut(shaft);
  const ends = over > 0 ? [strip(-margin, over), strip((poles - 1) * grid + grid / 2, over)] : [];

  const cage = drawRectangle(clamp, clamp)
    .cut(drawRectangle(clamp * 0.7, clamp * 0.6))
    .translate(0, middle)
    .sketchOnPlane('XZ', -face)
    .extrude(-clamp);
  const turned = drawCircle(screw / 2)
    .sketchOnPlane('XY', top)
    .extrude(height - 1.5 - top);
  const slot = drawRectangle(screw * 2, screw / 6)
    .sketchOnPlane('XY', height - 2.2)
    .extrude(1);
  const bolt = turned.cut(slot).translate(0, face + clamp / 2, 0);
  const pin = draw([-wide / 2, 0])
    .lineTo([wide / 2, 0])
    .lineTo([wide / 2, 1 - tail])
    .lineTo([wide / 4, -tail])
    .lineTo([-wide / 4, -tail])
    .lineTo([-wide / 2, 1 - tail])
    .close()
    .sketchOnPlane('XZ', -thick / 2)
    .extrude(thick);

  return [
    { shape: makeCompound([along(place), ...ends]), name: 'Body', color: '#3a9a4b' },
    { shape: along(cage), name: 'Clamps', color: '#b9bdc4' },
    { shape: along(bolt), name: 'Screws', color: '#d0d3d8' },
    { shape: along(pin), name: 'Pins', color: '#d9dbe0' },
  ];
}
