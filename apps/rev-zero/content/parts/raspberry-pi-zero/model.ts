import { draw, drawCircle, drawRoundedRectangle, makeBaseBox, makeCompound } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  model: oneOf('Zero', ['Zero', 'Zero W', 'Zero 2 W']),
  high: mm(5),
};

const thick = 1.6;
// The chips of each: where the middle lies, and how long, deep and high it is.
const chips = {
  Zero: [[-2.8, -2, 12, 12, 1.2]],
  'Zero W': [
    [-6.8, -2, 12, 12, 1.2],
    [10.9, -1.6, 4.9, 2.9, 0.6],
  ],
  'Zero 2 W': [
    [-5.2, -0.9, 15, 15, 1],
    [11.3, -1.3, 12.3, 12.1, 1.6],
  ],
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

export default function main({ model, high } = defaultParams) {
  const holes = [-29, 29].flatMap((x) => [-11.5, 11.5].map((y) => drawCircle(1.375).translate(x, y)));
  const board = holes
    .reduce((plate, hole) => plate.cut(hole), drawRoundedRectangle(65, 30, 3))
    .sketchOnPlane('XY')
    .extrude(thick);
  const block = ([x, y, wide, deep, tall]) => makeBaseBox(wide, deep, tall).translate(x, y, thick);
  const facing = (shape, x, out) => shape.rotate(90).translate(x, -15 - out, thick);

  const gate = draw([-4.05, 0])
    .vLine(1.4)
    .hLine(11.9)
    .vLine(-1.4)
    .hLine(-0.4)
    .vLine(1.1)
    .hLine(-11.1)
    .vLine(-1.1)
    .close()
    .translate(0, thick)
    .sketchOnPlane('YZ', -30.75)
    .extrude(9.75);
  const card = makeCompound([gate, block([-20.225, 1.9, 1.55, 11.9, 1.4])]);
  const usb = facing(socket(7.6, 2.6, 5.7, 1), 8.9, 1.2);
  const camera = block([30.6, 0, 3.3, 16, 1.2]);
  return [
    { shape: board, name: 'Board', color: '#2f7d4f' },
    { shape: makeCompound(chips[model].map(block)), name: 'Chips', color: '#222222' },
    { shape: card, name: 'Card slot', color: '#b8b8b8' },
    { shape: facing(socket(10.9, high - thick, 7.4, 1.5), -20.1, 0.6), name: 'HDMI socket', color: '#b8b8b8' },
    { shape: usb, name: 'USB socket', color: '#b8b8b8' },
    { shape: usb.clone().translate(12.6, 0, 0), name: 'Power socket', color: '#b8b8b8' },
    ...(model === 'Zero' ? [] : [{ shape: camera, name: 'Camera socket', color: '#efe9da' }]),
  ];
}
