import { draw, drawCircle, makeBaseBox, makeCompound, makeCylinder } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  revision: oneOf('R3', ['R3', 'R4 Minima', 'R4 WiFi']),
  thick: mm(1.6),
};

// What stands on each: where the middle lies from the middle of the board, and how long, deep and high it is.
const blocks = {
  R3: [
    [12.11, -10.27, 35, 10.2, 4.3],
    [-15.19, -0.37, 11.4, 5, 3.6],
    [-14.09, 8.03, 5, 5, 0.9],
  ],
  'R4 Minima': [[9.31, 4.73, 10, 10, 1.4]],
  'R4 WiFi': [
    [18.91, 9.33, 10, 10, 1.4],
    [-23.49, -5.07, 20.5, 15.4, 2.4],
    [12.21, -7.47, 25.4, 16.8, 0.7],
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

export default function main({ revision, thick } = defaultParams) {
  // Measured from the lower left corner, as the maker does.
  const [x0, y0] = [-34.29, -26.67];
  const outline = draw([0, 0])
    .lineTo([66.04, 0])
    .lineTo([66.04, 2.54])
    .lineTo([68.58, 5.08])
    .lineTo([68.58, 37.846])
    .lineTo([66.04, 40.386])
    .lineTo([66.04, 51.816])
    .lineTo([64.516, 53.34])
    .lineTo([0, 53.34])
    .close();
  const holes = [
    [15.24, 50.8],
    [13.97, 2.54],
    [66.04, 35.56],
    [66.04, 7.62],
  ].map(([x, y]) => drawCircle(1.6).translate(x, y));
  const board = holes
    .reduce((plate, hole) => plate.cut(hole), outline)
    .translate(x0, y0)
    .sketchOnPlane('XY')
    .extrude(thick);
  const block = ([x, y, wide, deep, high]) => makeBaseBox(wide, deep, high).translate(x, y, thick);

  const old = revision === 'R3';
  const [x, y] = old ? [6.5 + x0, 49.2 + y0] : [5.7 + x0, 49.4 + y0];
  const pieces = [
    { shape: board, name: 'Board', color: '#00717a' },
    { shape: makeCompound(blocks[revision].map(block)), name: 'Chips', color: '#222222' },
    { shape: block([x, y, 6.4, 6.4, 3.5]), name: 'Reset', color: '#c4c7cc' },
    { shape: makeCylinder(1.7, 0.8, [x, y, thick + 3.5]), name: 'Button', color: '#b5422f' },
  ];
  if (!old) return pieces;
  const chip = makeBaseBox(34.8, 7, 3.3).translate(12.11, -10.27, thick + 4.3);
  const cans = [18.6, 25.7].map((at) => makeCylinder(3.15, 5.4, [at + x0, 9.2 + y0, thick]));
  const usb = socket(12, 10.9, 16.2, 0.5).translate(x0 - 6.4, 38 + y0, thick);
  return [
    ...pieces,
    { shape: chip, name: 'ATmega328P', color: '#222222' },
    { shape: makeCompound(cans), name: 'Capacitors', color: '#b8bcc2' },
    { shape: usb, name: 'USB socket', color: '#c4c7cc' },
  ];
}
