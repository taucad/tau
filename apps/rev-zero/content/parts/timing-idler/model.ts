import { draw, drawCircle } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  teeth: 20,
  bore: mm(5),
  flange: mm(18),
  high: mm(8.5),
  face: mm(6.5),
  seat: mm(9),
  toothed: true,
  // One of its pieces alone, by the name that the datasheet has for it. With nothing said it is the whole part.
  piece: '',
};

const PITCH = 2;
const DEPTH = 0.75;
const BEARING = 3;

// The outline of the teeth: one groove, turned about the axis. A groove is a half round with straight sides,
// and a chamfer at its mouth up to 40 teeth. Beyond, the chamfer costs more than it shows.
const outline = (teeth, pitch, outside, depth) => {
  const [r, c] = [0.285 * pitch, teeth > 40 ? 0 : 0.06 * pitch];
  const at = (x) => Math.sqrt(outside * outside - x * x);
  const foot = outside - depth;
  const mouth = (side) => [[[side * (r + c), at(r + c)]], ...(c ? [[[side * r, at(r) - c]]] : [])];
  const groove = [
    ...mouth(1),
    [[r, foot + r]],
    [
      [-r, foot + r],
      [0, foot],
    ],
    ...mouth(-1).reverse(),
  ];
  const turn = ([x, y], angle) => [
    x * Math.cos(angle) - y * Math.sin(angle),
    x * Math.sin(angle) + y * Math.cos(angle),
  ];
  const pen = draw([-r - c, at(r + c)]);
  for (let i = 1; i <= teeth; i++) {
    const angle = (2 * Math.PI * i) / teeth;
    for (const [to, by] of groove)
      by ? pen.threePointsArcTo(turn(to, angle), turn(by, angle)) : pen.lineTo(turn(to, angle));
  }
  return pen.close();
};

export default function main({ teeth, bore, flange, high, face, seat, toothed, piece } = defaultParams) {
  const over = (teeth * PITCH) / Math.PI - 0.508;
  const hole = drawCircle(seat / 2);
  const rim = toothed ? outline(teeth, PITCH, over / 2, DEPTH) : drawCircle(over / 2);
  const middle = rim
    .cut(hole)
    .sketchOnPlane('XY', -face / 2)
    .extrude(face);
  const plate = drawCircle(flange / 2)
    .cut(hole)
    .sketchOnPlane('XY', -high / 2)
    .extrude((high - face) / 2);
  const ring = drawCircle(seat / 2)
    .cut(drawCircle(bore / 2))
    .sketchOnPlane('XY', -high / 2)
    .extrude(BEARING);
  const all = [
    { shape: middle.fuseAll([plate, plate.clone().translate(0, 0, (high + face) / 2)]), name: 'Idler' },
    { shape: ring.clone().translate(0, 0, high - BEARING), name: 'Upper bearing', color: '#b9bec4' },
    { shape: ring, name: 'Lower bearing', color: '#b9bec4' },
  ];
  return all.filter((one) => !piece || (piece === 'Rim') === (one.name === 'Idler'));
}
