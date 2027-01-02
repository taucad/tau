import { draw, makeBox, makeCylinder } from 'replicad';
import type { Shape3D } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  band: mm(250),
  sheet: mm(2.3),
  high: mm(100),
  wide: mm(20),
  leaf_holes: 3,
  band_holes: 4,
  hole: mm(4.5),
  // One of its pieces alone, by the name that the datasheet has for it. With nothing said it is the whole part.
  piece: '',
};

const pin = 3;
const play = 0.2;

export default function main({ band, sheet, high, wide, leaf_holes, band_holes, hole, piece } = defaultParams) {
  const round = pin + sheet;
  const edge = round + play;
  const middle = high / 2;
  const half = 0.18 * high;
  const drill = (x: number, z: number): Shape3D => makeCylinder(hole / 2, 2 * sheet, [x, -sheet / 2, z], [0, 1, 0]);

  let leaf = (makeBox([-wide, 0, 0], [0, sheet, high]) as Shape3D)
    .fuse(makeCylinder(round, high, [0, round, 0]))
    .cut(makeCylinder(pin, high, [0, round, 0]))
    .cut(makeBox([-edge, -play, middle - half], [edge, 2 * edge, middle + half]) as Shape3D) as Shape3D;
  for (let i = 0; i < leaf_holes; i++) {
    leaf = leaf.cut(drill(-(edge + wide) / 2, high * (0.1 + (0.8 * i) / (leaf_holes - 1)))) as Shape3D;
  }

  const root = half - play;
  const tip = 0.1 * high;
  let strap = draw([0, middle - root])
    .hLineTo(2 * round)
    .lineTo([band - tip, middle - tip])
    .threePointsArcTo([band - tip, middle + tip], [band, middle])
    .lineTo([2 * round, middle + root])
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .extrude(-sheet)
    .fuse(makeCylinder(round, 2 * root, [0, round, middle - root]))
    .cut(makeCylinder(pin, high, [0, round, 0])) as Shape3D;
  for (let i = 0; i < band_holes; i++) {
    strap = strap.cut(drill(band * (0.14 + (0.78 * i) / (band_holes - 1)), middle)) as Shape3D;
  }

  const fixed = [
    { shape: leaf, name: 'Leaf', color: '#b4b9be' },
    { shape: makeCylinder(pin, high, [0, round, 0]), name: 'Pin', color: '#8e9399' },
  ];
  return [
    ...(piece === 'Band' ? [] : fixed),
    ...(piece === 'Leaf' ? [] : [{ shape: strap, name: 'Band', color: '#b4b9be' }]),
  ];
}
