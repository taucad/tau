import { draw, makeBaseBox, makeCompound, makeCylinder } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  model: oneOf('DevKitC V4', ['DevKitC V4', 'S3-DevKitC-1']),
  long: mm(48.26),
  wide: mm(27.94),
};

const thick = 1.6;
// Where things lie on each: the middles of the USB sockets across the board, and of the buttons, the USB chip and the regulator.
const places = {
  'DevKitC V4': { usb: [0], button: [-20.3, 8], chip: [-11.9, 0], regulator: [-4.95, 0] },
  'S3-DevKitC-1': { usb: [-6.7, 6.7], button: [-17.5, 5.2], chip: [-11.2, -0.9], regulator: [4.9, 0.3] },
};

// A socket in a metal shell that opens towards -X at the origin: narrower below, hollow, with its tongue.
const socket = (wide, high, deep, slant) => {
  const [half, inner, top, cut] = [wide / 2, wide / 2 - 0.3, high - 0.3, 0.8 * slant];
  // One strip of sheet, bent round, whose ends meet below in the middle.
  const strip = draw([0.02, 0])
    .lineTo([half - slant, 0])
    .lineTo([half, slant])
    .lineTo([half, high])
    .lineTo([-half, high])
    .lineTo([-half, slant])
    .lineTo([slant - half, 0])
    .lineTo([-0.02, 0])
    .lineTo([-0.02, 0.3])
    .lineTo([cut - inner, 0.3])
    .lineTo([-inner, 0.3 + cut])
    .lineTo([-inner, top])
    .lineTo([inner, top])
    .lineTo([inner, 0.3 + cut])
    .lineTo([inner - cut, 0.3])
    .lineTo([0.02, 0.3])
    .close();
  const shell = strip.sketchOnPlane('YZ').extrude(deep - 1);
  const back = draw([slant - half, 0])
    .lineTo([half - slant, 0])
    .lineTo([half, slant])
    .lineTo([half, high])
    .lineTo([-half, high])
    .lineTo([-half, slant])
    .close()
    .sketchOnPlane('YZ', deep - 1)
    .extrude(1);
  const tongue = makeBaseBox(deep - 1.5, 0.55 * wide, 0.6).translate((deep - 0.5) / 2, 0, high / 2 - 0.3);
  return makeCompound([shell, back, tongue]);
};

export default function main({ model, long, wide } = defaultParams) {
  const { usb, button, chip, regulator } = places[model];
  const block = ([x, y], length, depth, high) => makeBaseBox(length, depth, high).translate(x, y, thick);
  const [x, y] = button;
  const plug = socket(7.5, 2.6, 5.6, 1).translate(-long / 2 - 0.9, 0, thick);
  return [
    { shape: makeBaseBox(long, wide, thick), name: 'Board', color: '#26282c' },
    { shape: makeCompound([block(chip, 5, 5, 0.9), block(regulator, 6.5, 3.6, 1.6)]), name: 'Chips', color: '#3a3d42' },
    { shape: makeCompound([y, -y].map((at) => block([x, at], 4.2, 3.2, 1.6))), name: 'Buttons', color: '#c4c7cc' },
    {
      shape: makeCompound([y, -y].map((at) => makeCylinder(0.8, 0.4, [x, at, thick + 1.6]))),
      name: 'Caps',
      color: '#efe9da',
    },
    { shape: makeCompound(usb.map((at) => plug.clone().translate(0, at, 0))), name: 'USB', color: '#b8b8b8' },
  ];
}
