import {
  draw,
  drawCircle,
  drawRectangle,
  drawRoundedRectangle,
  makeBaseBox,
  makeCompound,
  makeCylinder,
} from 'replicad';
import { oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  model: oneOf('4 B', ['4 B', '5']),
};

const thick = 1.4;
// Measured from the corner of the board at -X and -Y. A block is its middle, and how long, deep and high it is.
const boards = {
  '4 B': {
    holes: [],
    chips: [
      [29.25, 32.5, 15, 15, 2.4],
      [44.9, 32.4, 11.6, 15, 1],
      [59.6, 24, 8, 8, 1],
      [58.5, 38, 6, 6, 1],
    ],
    shields: [[12.05, 42.6, 10.7, 13, 1.5]],
    white: [],
    slots: [
      [3.45, 27.95, 4.1, 22.5, 5.5],
      [47.05, 11.45, 4.1, 22.5, 5.5],
    ],
    power: [11.2, -1.3, 8.7, 7.3],
    screens: { at: [26, 39.5], out: -1.4, wide: 6.2, high: 3, deep: 7.9 },
    usb: { at: [27, 9], deep: 17.6 },
    network: { at: 45.75, wide: 15.5 },
  },
  '5': {
    holes: [
      [3.5, 9.5],
      [61.5, 46.5],
    ],
    chips: [
      [33.1, 22.8, 17, 17, 2.4],
      [33.2, 38.9, 14.5, 10.2, 1],
      [58.4, 35, 12, 12, 1],
    ],
    shields: [
      [12.5, 42.3, 10.5, 13.1, 1.5],
      [1.7, 18.4, 2.6, 4.4, 3.3],
      [-0.025, 18.4, 0.85, 1.8, 1.5],
    ],
    white: [
      [32.35, 3.8, 5.3, 3.4, 4.4],
      [19.05, 4.6, 4.1, 3, 4.4],
      [67.55, 43.95, 4.5, 7.5, 4.4],
    ],
    slots: [
      [48.7, 8.4, 3, 15.6, 4.1],
      [55, 8.4, 3, 15.6, 4.1],
      [2.75, 29.9, 3.1, 10.6, 4.1],
    ],
    power: [11.2, -1.5, 8.8, 7.4],
    screens: { at: [25.8, 39.2], out: -1.7, wide: 6.5, high: 3.4, deep: 8.5 },
    usb: { at: [29.1, 47], deep: 16.7 },
    network: { at: 10.2, wide: 16 },
  },
};

const at = (shape, x, y) => shape.translate(x - 42.5, y - 28, thick);
const block = ([x, y, long, deep, high]) => at(makeBaseBox(long, deep, high), x, y);

// A socket opens towards -Y at the origin: a tube of its outline less what is open in it, and a closed back of 1.
const socket = (outline, open, deep) => [
  outline
    .cut(open)
    .sketchOnPlane('XZ', 1 - deep)
    .extrude(deep - 1),
  outline.sketchOnPlane('XZ', -deep).extrude(1),
];
const tongue = (wide, high, deep, z) => makeBaseBox(wide, deep - 1.5, high).translate(0, (deep - 0.5) / 2, z);
const screen = (half, high, low, slant) =>
  draw([-half, high])
    .lineTo([half, high])
    .lineTo([half, low + slant])
    .lineTo([half - slant, low])
    .lineTo([slant - half, low])
    .lineTo([-half, low + slant])
    .close();

export default function main({ model } = defaultParams) {
  const { holes, chips, shields, white, slots, power, screens, usb, network } = boards[model];
  const drill =
    (radius) =>
    ([x, y]) =>
      drawCircle(radius).translate(x - 42.5, y - 28);
  const fixing = [
    [3.5, 3.5],
    [61.5, 3.5],
    [3.5, 52.5],
    [61.5, 52.5],
  ].map(drill(1.35));
  const board = [...fixing, ...holes.map(drill(1.5))]
    .reduce((plate, hole) => plate.cut(hole), drawRoundedRectangle(85, 56, 3))
    .sketchOnPlane('XY')
    .extrude(thick);

  const [px, py, wide, deep] = power;
  const slot = (inset) => drawRoundedRectangle(wide - inset, 3.2 - inset, (3.2 - inset) / 2 - 0.01).translate(0, 1.6);
  const charger = makeCompound([...socket(slot(0), slot(0.6), deep), tongue(6.7, 0.7, deep, 1.25)]);

  const half = screens.wide / 2;
  const video = makeCompound([
    ...socket(screen(half, screens.high, 0, 1), screen(half - 0.3, screens.high - 0.3, 0.3, 0.8), screens.deep),
    tongue(half, 0.6, screens.deep, screens.high / 2),
  ]);

  // Two sockets over each other, and a tongue in each.
  const mouths = [4.3, 11.9].map((z) => drawRectangle(12.1, 5.2).translate(0, z));
  const stack = makeCompound([
    ...socket(drawRectangle(13.1, 16).translate(0, 8), mouths[0].fuse(mouths[1]), usb.deep),
    ...[4.3, 11.9].map((z) => tongue(11, 1.8, usb.deep, z)),
  ]).rotate(90);
  // The mouth of a network plug, with the step for its latch above.
  const plug = draw([-5.9, 2.5]).hLine(11.8).vLine(6.8).hLine(-2.9).vLine(2).hLine(-6).vLine(-2).hLine(-2.9).close();
  const net = makeCompound(socket(drawRectangle(network.wide, 13.5).translate(0, 6.75), plug, 21.3)).rotate(90);

  // A socket for a flat cable is open above, along its whole length.
  const cable = ([x, y, long, deep, high]) =>
    at(
      draw([-long / 2, 0])
        .hLine(long)
        .vLine(high)
        .hLine(0.5 - long / 2)
        .vLine(-high / 2)
        .hLine(-1)
        .vLine(high / 2)
        .hLine(0.5 - long / 2)
        .close()
        .sketchOnPlane('XZ', -deep / 2)
        .extrude(deep),
      x,
      y,
    );
  const audio = [
    { shape: block([53.95, 6.2, 7.1, 12.4, 6]), name: 'Audio socket', color: '#222222' },
    {
      shape: at(drawCircle(3).cut(drawCircle(1.75)).translate(0, 3).sketchOnPlane('XZ').extrude(2.5), 53.95, 0),
      name: 'Audio collar',
      color: '#222222',
    },
  ];

  const parts = [
    { shape: board, name: 'Board', color: '#2f7d4f' },
    { shape: makeCompound(chips.map(block)), name: 'Chips', color: '#222222' },
    { shape: makeCompound(shields.map(block)), name: 'Shields', color: '#b8b8b8' },
    { shape: makeCompound(slots.map(cable)), name: 'Flat cable sockets', color: '#3a3a3c' },
    { shape: at(charger, px, py), name: 'USB-C socket', color: '#b8b8b8' },
    {
      shape: makeCompound(screens.at.map((x) => at(video.clone(), x, screens.out))),
      name: 'HDMI sockets',
      color: '#b8b8b8',
    },
    { shape: makeCompound(usb.at.map((y) => at(stack.clone(), 88, y))), name: 'USB sockets', color: '#c4c7c9' },
    { shape: at(net, 88, network.at), name: 'Network socket', color: '#c4c7c9' },
  ];
  return [
    ...parts,
    ...(white.length ? [{ shape: makeCompound(white.map(block)), name: 'White sockets', color: '#efe9da' }] : audio),
  ];
}
