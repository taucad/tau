import { draw, drawCircle, drawRectangle, drawRoundedRectangle, makeBaseBox, makeCylinder } from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  kind: oneOf('9 mm', ['9 mm', '16 mm', 'EC11 encoder']),
  end: oneOf('knurled', ['round', 'D', 'knurled']),
  shaft: mm(15),
  spindle: mm(6),
  width: mm(10),
  depth: mm(11),
  behind: mm(0),
  thick: mm(6.8),
  thread: mm(7),
  neck: mm(0.7),
  span: mm(11.4),
  lug: mm(2),
  reach: mm(3.8),
  pitch: mm(2.5),
  pin: mm(1.5),
  aside: mm(7),
  down: mm(3),
};

// By kind and by shaft: how long the flat of a D is, how long the teeth, and how deep the slot.
const ends = {
  '9 mm': { 15: [6, 7, 1.5], 20: [7, 7, 1.5], 25: [12, 7, 1.5], 30: [12, 7, 1.5] },
  '16 mm': { 15: [7, 6, 7], 20: [12, 10, 12], 25: [14, 12, 14] },
  'EC11 encoder': { 15: [7, 6, 8], 20: [10, 6, 7], 25: [12, 10, 12], 30: [12, 12, 16] },
};
const black = '#2b2b2e';
const steel = '#c9ccd1';
const board = '#8a5a2b';

const turned = (outline) => outline.close().sketchOnPlane('XZ').revolve();

function spindleOf(r, from, to, end, [flat, teeth, slot]) {
  const plain = (top) =>
    turned(
      draw([0, from])
        .hLineTo(r)
        .vLineTo(top - 0.5)
        .line(-0.5, 0.5)
        .hLineTo(0),
    );
  if (end === 'round') return plain(to);
  if (end === 'D') return plain(to).cut(makeBaseBox(2 * r, r, flat).translate(0, -r, to - flat));
  const star = Array.from({ length: 36 }, (_, at) => [
    (at % 2 ? 0.9 : 1) * r * Math.cos((at * Math.PI) / 18),
    (at % 2 ? 0.9 : 1) * r * Math.sin((at * Math.PI) / 18),
  ]);
  const outline = star
    .slice(1)
    .reduce((pen, point) => pen.lineTo(point), draw(star[0]))
    .close();
  return makeCylinder(r, to - teeth - from, [0, 0, from])
    .fuse(outline.sketchOnPlane('XY', to - teeth).extrude(teeth))
    .cut(makeBaseBox(2.2 * r, 1, slot).translate(0, 0, to - slot));
}

// The small ones: a box with its pins below, bent down behind it, and a lug on either side.
function boxed({ width, depth, behind, thick, span, lug, reach, pitch, pin, aside, down }) {
  const foot = -behind;
  const top = foot + thick;
  const ear = draw([-lug / 2, foot + 4])
    .hLineTo(lug / 2)
    .vLineTo(foot - reach + lug / 2)
    .threePointsArcTo([-lug / 2, foot - reach + lug / 2], [0, foot - reach])
    .close()
    .sketchOnPlane('YZ', width / 2)
    .extrude((span - width) / 2);
  const bent = draw([-depth / 2, foot + 3.5])
    .hLineTo(-aside)
    .vLineTo(foot - down)
    .hLine(0.3)
    .vLineTo(foot + 3.2)
    .hLineTo(-depth / 2)
    .close()
    .sketchOnPlane('YZ', -pin / 2)
    .extrude(pin);
  return [
    {
      shape: drawRectangle(width, depth * 0.55)
        .sketchOnPlane('XY', foot)
        .extrude(2),
      name: 'Base',
      color: black,
    },
    {
      shape: drawRoundedRectangle(width, depth, 0.6)
        .sketchOnPlane('XY', foot + 2)
        .extrude(top - foot - 2),
      name: 'Body',
      color: steel,
    },
    { shape: ear, name: 'Lug 1', color: steel },
    { shape: ear.clone().mirror('YZ'), name: 'Lug 2', color: steel },
    ...[-1, 0, 1].map((at) => ({
      shape: bent.clone().translate(at * pitch, 0, 0),
      name: `Pin ${at + 2}`,
      color: steel,
    })),
  ];
}

// The large one: a can behind a plate, with soldering lugs on a strip and a tab that keeps it from turning.
function round({ width, behind, span, pitch, pin, aside }) {
  const strip = drawRectangle(15, 10)
    .translate(0, -5)
    .cut(drawCircle(width / 2))
    .sketchOnPlane('XY', -2.6)
    .extrude(1.6);
  const tag = drawRoundedRectangle(pin, 5, 0.9)
    .translate(0, 2.5 - aside)
    .cut(drawCircle(0.6).translate(0, 1.5 - aside))
    .sketchOnPlane('XY', -3)
    .extrude(0.4);
  return [
    {
      shape: turned(
        draw([0, -behind])
          .hLineTo(width / 2 - 0.8)
          .line(0.8, 0.8)
          .vLineTo(-1)
          .hLineTo(0),
      ),
      name: 'Can',
      color: steel,
    },
    { shape: makeCylinder(span / 2, 1, [0, 0, -1]), name: 'Plate', color: steel },
    { shape: makeBaseBox(1.2, 2.8, 2).translate(-7.2, 0, 0), name: 'Tab', color: steel },
    { shape: strip, name: 'Strip', color: board },
    ...[-1, 0, 1].map((at) => ({
      shape: tag.clone().translate(at * pitch, 0, 0),
      name: `Lug ${at + 2}`,
      color: steel,
    })),
  ];
}

export default function main(p = defaultParams) {
  const from = p.thick - p.behind;
  // The encoder with the shortest shaft has a thread of 5 and not 7.
  const neck = p.kind === 'EC11 encoder' && p.shaft === 15 ? 5 : p.neck;
  return [
    ...(p.kind === '16 mm' ? round(p) : boxed(p)),
    {
      shape: turned(
        draw([0, from])
          .hLineTo(p.thread / 2)
          .vLineTo(from + neck - 0.3)
          .line(-0.3, 0.3)
          .hLineTo(0),
      ),
      name: 'Bushing',
      color: steel,
    },
    {
      shape: spindleOf(p.spindle / 2, from + neck, p.shaft, p.end, ends[p.kind][p.shaft]),
      name: 'Shaft',
      color: steel,
    },
  ];
}
