import { draw, makeBox, makeCylinder } from 'replicad';
import type { Shape3D } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  rod: mm(100),
  d: mm(10),
  reach: mm(25),
  plate: mm(118),
  wide: mm(38),
  keep: mm(39),
  keep_wide: mm(25),
  holes: 6,
  // One of its pieces alone, by the name that the datasheet has for it. With nothing said it is the whole part.
  piece: '',
};

const sheet = 1.5;
const play = 0.3;
const loop = 8;

export default function main({ rod, d, reach, plate, wide, keep, keep_wide, holes, piece } = defaultParams) {
  const up = d / 2 + play;
  const axis = sheet + up;
  const arch = (half: number): ReturnType<ReturnType<typeof draw>['close']> =>
    draw([-half, sheet])
      .lineTo([half, sheet])
      .lineTo([half, axis])
      .threePointsArcTo([-half, axis], [0, axis + half])
      .close();
  // The bolt goes through a loop, which stands on its plate.
  const makeLoop = (x: number): Shape3D =>
    arch(up + 2)
      .cut(arch(up))
      .sketchOnPlane('YZ', x)
      .extrude(loop) as Shape3D;
  const drill = (x: number, y: number): Shape3D => makeCylinder(2.25, 2 * sheet, [x, y, -sheet / 2]);

  let base = makeBox([0, -wide / 2, 0], [plate, wide / 2, sheet]) as Shape3D;
  for (let i = 0; i < holes / 2; i++) {
    const x = 8 + ((plate - 16) * i) / (holes / 2 - 1);
    base = base.cut(drill(x, wide / 2 - 5)).cut(drill(x, 5 - wide / 2)) as Shape3D;
  }
  const start = plate + reach - rod;
  base = base.fuse(makeLoop(start + 3)).fuse(makeLoop(plate - 14)) as Shape3D;

  const beside = plate + 2;
  const middle = beside + keep_wide / 2;
  const catcher = (makeBox([beside, -keep / 2, 0], [beside + keep_wide, keep / 2, sheet]) as Shape3D)
    .cut(drill(middle, keep / 2 - 5))
    .cut(drill(middle, 5 - keep / 2))
    .fuse(makeLoop(beside + 5));
  const knob = makeCylinder(3, d / 2 + 14, [plate - 20, 0, axis]);
  const all = [
    { shape: base, name: 'Plate', color: '#b4b9be' },
    { shape: makeCylinder(d / 2, rod, [start, 0, axis], [1, 0, 0]).fuse(knob), name: 'Bolt', color: '#c4c9cd' },
    { shape: catcher, name: 'Keep', color: '#b4b9be' },
  ];
  return all.filter((one) => !piece || one.name === piece);
}
