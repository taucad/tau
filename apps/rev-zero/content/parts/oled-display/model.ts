import { drawCircle, drawRectangle, makeBaseBox } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  size: oneOf('0.96 in', ['0.91 in', '0.96 in', '1.3 in']),
  long: mm(26),
  wide: mm(26),
  thick: mm(1.2),
  seen_long: mm(21.74),
  seen_wide: mm(10.86),
};

// The glass and where its middle lies, the middle of the picture, the notch for the ribbon, and the holes with their diameter.
const sizes = {
  '0.91 in': { glass: [30, 11.5, 1.41], middle: 2.1, picture: [0.39, 0.86], notch: [], holes: [] },
  '0.96 in': { glass: [24.74, 16.9, 1.5], middle: 0, picture: [0, 1.52], notch: [14, 2], holes: [11, 11, 2] },
  '1.3 in': { glass: [34.5, 23, 1.5], middle: 0, picture: [0, 2.05], notch: [14, 3.9], holes: [15.2, 14.25, 3] },
};

export default function main({ size, long, wide, thick, seen_long, seen_wide } = defaultParams) {
  const { glass, middle, picture, notch, holes } = sizes[size];
  let plate = drawRectangle(long, wide);
  if (holes.length) {
    const [x, y, across] = holes;
    plate = plate.cut(drawRectangle(notch[0], 2 * notch[1]).translate(0, -wide / 2));
    plate = [
      [-x, -y],
      [-x, y],
      [x, -y],
      [x, y],
    ].reduce((rest, at) => rest.cut(drawCircle(across / 2).translate(at)), plate);
  }
  const top = thick + glass[2];
  // The picture is a thin tile let into the glass.
  const tile = makeBaseBox(seen_long, seen_wide, 0.1).translate(picture[0], picture[1], top - 0.1);
  return [
    { shape: plate.sketchOnPlane('XY').extrude(thick), name: 'Board', color: '#1f4e8c' },
    {
      shape: makeBaseBox(...glass)
        .translate(middle, 0, thick)
        .cut(tile),
      name: 'Glass',
      color: '#3b4046',
    },
    { shape: tile, name: 'Picture', color: '#0b0d10' },
  ];
}
