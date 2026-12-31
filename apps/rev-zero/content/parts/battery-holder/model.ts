import { draw, drawCircle, drawRectangle, drawRoundedRectangle, makeBaseBox, makeCylinder } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  holds: oneOf('2 x AA', [
    '1 x AAA',
    '2 x AAA',
    '3 x AAA',
    '4 x AAA',
    '1 x AA',
    '2 x AA',
    '3 x AA',
    '4 x AA',
    '1 x 18650',
    '2 x 18650',
    '1 x CR2032',
  ]),
  mount: oneOf('wires', ['wires', 'pins', 'surface mount']),
  cells: 2,
  length: mm(59.5),
  width: mm(32.9),
  height: mm(16),
  diameter: mm(14.5),
  long: mm(50.5),
  inside: mm(55.5),
  along: mm(54.5),
  across: mm(15),
  tail: mm(0),
  tabs: mm(0),
};

const black = '#26262a';
const tin = '#c9ccd1';

// A tray with a trough for each cell, a contact at both ends of each and a spring on its minus side. Neighbours lie head to tail.
function tray({ holds, cells, mount, length, width, height, diameter, long, inside, along, across, tail, tabs }) {
  const floor = 1.2;
  const r = diameter / 2 + 0.2;
  const step = (width - 1.6) / cells;
  const middles = Array.from({ length: cells }, (_, at) => (at - (cells - 1) / 2) * step);
  // The troughs are one outline, joined above the tray, and one cut.
  const start = draw([middles[0] - r, height + 1]);
  const troughs = middles
    .reduce(
      (pen, y) =>
        pen
          .lineTo([y - r, height])
          .vLineTo(floor + r)
          .threePointsArcTo([y + r, floor + r], [y, floor])
          .vLineTo(height),
      start,
    )
    .vLine(1)
    .close();
  const block = drawRoundedRectangle(length, width, 1)
    .sketchOnPlane('XY')
    .extrude(height)
    .cut(troughs.sketchOnPlane('YZ', -inside / 2).extrude(inside));

  const axis = floor + r;
  const plate = makeBaseBox(0.4, diameter * 0.4, diameter * 0.4).translate(inside / 2 - 0.2, 0, axis - diameter * 0.2);
  const free = inside - long - 0.8;
  const spring = draw([0, 0])
    .hLineTo(diameter * 0.2)
    .lineTo([diameter * 0.13, free])
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve()
    .rotate(-90, [0, 0, 0], [0, 1, 0])
    .translate(inside / 2 - 0.4, 0, axis);
  const both = (shape, y, at) => (at % 2 ? shape.clone().mirror('YZ') : shape.clone()).translate(0, y, 0);
  const parts = [
    { shape: block, name: 'Tray', color: black },
    ...middles.flatMap((y, at) => [
      { shape: both(plate, y, at), name: `Minus ${at + 1}`, color: tin },
      { shape: both(plate, y, at + 1), name: `Plus ${at + 1}`, color: tin },
      { shape: both(spring, y, at), name: `Spring ${at + 1}`, color: tin },
    ]),
  ];
  const lithium = holds.endsWith('18650');
  // Pins stand under both ends of a single cell and of every 18650; the others have both at one end.
  const spots =
    lithium || cells === 1
      ? middles.flatMap((y) => [
          [-along / 2, y],
          [along / 2, y],
        ])
      : [
          [-along / 2, middles[0]],
          [-along / 2, middles[0] + across],
        ];
  if (mount === 'pins') {
    const pin = makeCylinder(0.4, tail, [0, 0, -tail]);
    parts.push(
      ...spots.map(([x, y], at) => ({ shape: pin.clone().translate(x, y, 0), name: `Pin ${at + 1}`, color: tin })),
    );
  }
  if (mount === 'surface mount') {
    const tab = makeBaseBox((tabs - length) / 2, 6.4, 0.4);
    parts.push(
      ...spots.map(([x, y], at) => ({
        shape: tab.clone().translate((Math.sign(x) * (tabs + length)) / 4, y, 0),
        name: `Tab ${at + 1}`,
        color: tin,
      })),
    );
  }
  if (lithium) {
    const peg = makeCylinder(1.85, 3.3, [0, 0, -3.3]);
    parts.push(
      ...[-1, 1].map((side) => ({
        shape: peg.clone().translate(side * 27.6, (side * across) / 2, 0),
        name: 'Peg',
        color: black,
      })),
    );
  }
  return parts;
}

// A coin cell drops into a round seat, open at the sides, on its minus contact and against its plus contact.
function seat({ mount, length, width, height, diameter, along, tail, tabs }) {
  const floor = 1.4;
  const outline = drawCircle(11.2).intersect(drawRectangle(length, width)).fuse(drawRectangle(length, 7));
  const frame = outline
    .sketchOnPlane('XY')
    .extrude(height)
    .cut(makeCylinder(diameter / 2 + 0.2, height, [0, 0, floor]));
  const parts = [
    { shape: frame, name: 'Frame', color: black },
    { shape: makeCylinder(4, 0.4, [0, 0, floor]), name: 'Minus', color: tin },
    { shape: makeBaseBox(0.3, 3.5, height - floor).translate(diameter / 2, 0, floor), name: 'Plus', color: tin },
  ];
  if (mount === 'pins') {
    const pin = makeCylinder(0.4, tail, [0, 0, -tail]);
    return [
      ...parts,
      ...[
        [-along / 2, 0],
        [along / 2, -1.27],
        [along / 2, 1.27],
      ].map(([x, y], at) => ({ shape: pin.clone().translate(x, y, 0), name: `Pin ${at + 1}`, color: tin })),
    ];
  }
  const tab = makeBaseBox((tabs - length) / 2, 3.5, 0.3);
  return [
    ...parts,
    ...[-1, 1].map((side) => ({
      shape: tab.clone().translate((side * (tabs + length)) / 4, 0, 0),
      name: 'Tab',
      color: tin,
    })),
  ];
}

export default function main(p = defaultParams) {
  return p.holds.endsWith('CR2032') ? seat(p) : tray(p);
}
