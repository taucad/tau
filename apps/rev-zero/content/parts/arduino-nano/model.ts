import { draw, drawCircle, drawRectangle, makeBaseBox, makeCompound, makeCylinder } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  model: oneOf('Nano', ['Nano', 'Nano Every', 'Nano 33 IoT', 'Nano ESP32']),
  hole: mm(1.8),
};

const thick = 1.6;
// The chips of each: where the middle lies, how long, deep and high it is, and how far it is turned.
const chips = {
  Nano: [[-6, 0, 7, 7, 1, 45]],
  'Nano Every': [
    [10.1, 0, 7, 7, 1, 45],
    [-1, 0.35, 4, 4, 0.9, 0],
    [-6, -3.7, 3, 5, 1.1, 0],
  ],
  'Nano 33 IoT': [[1.1, 1.3, 7, 7, 1, 0]],
  'Nano ESP32': [[-3.6, 2.4, 5, 6, 0.8, 0]],
};
const radios = {
  'Nano 33 IoT': [14.5, 0, 13.8, 10, 2.2, 0],
  'Nano ESP32': [14.3, 0, 14.2, 10.4, 1.9, 0],
};
const buttons = { Nano: 2.5, 'Nano Every': -10.5, 'Nano 33 IoT': -10.5, 'Nano ESP32': -10.7 };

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

export default function main({ model, hole } = defaultParams) {
  const holes = [-20.32, 20.32].flatMap((x) => [-7.62, 7.62].map((y) => drawCircle(hole / 2).translate(x, y)));
  const board = holes
    .reduce((plate, one) => plate.cut(one), drawRectangle(43.18, 17.78))
    .sketchOnPlane('XY')
    .extrude(thick);
  const block = ([x, y, wide, deep, high, turn]) => makeBaseBox(wide, deep, high).rotate(turn).translate(x, y, thick);
  const at = buttons[model];
  const pieces = [
    { shape: board, name: 'Board', color: '#00717a' },
    { shape: makeCompound(chips[model].map(block)), name: 'Chips', color: '#222222' },
    { shape: block([at, 0, 3, 4, 1.6, 0]), name: 'Reset', color: '#c4c7cc' },
    { shape: makeCylinder(0.8, 0.4, [at, 0, thick + 1.6]), name: 'Button', color: '#efe9da' },
  ];
  if (radios[model]) pieces.push({ shape: block(radios[model]), name: 'Radio module', color: '#c4c7cc' });
  // The Nano ESP32 has a USB-C socket, which is a part of its own.
  if (model !== 'Nano ESP32') {
    const usb =
      model === 'Nano'
        ? socket(7.7, 3.8, 9.2, 1).translate(-23.29, 0, thick)
        : socket(7.5, 2.6, 5.6, 1).translate(-23.09, 0, thick);
    pieces.push({ shape: usb, name: 'USB socket', color: '#b8b8b8' });
  }
  return pieces;
}
