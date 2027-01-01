import {
  draw,
  drawCircle,
  drawPolysides,
  drawRectangle,
  drawRoundedRectangle,
  makeBaseBox,
  makeCylinder,
} from 'replicad';
import { mm, oneOf } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  kind: oneOf('toggle', ['toggle', 'rocker', 'push button']),
  cut: mm(6),
  cutWidth: mm(6),
  face: mm(8),
  faceWidth: mm(8),
  rim: mm(2),
  high: mm(17.8),
  body: mm(13.2),
  bodyWidth: mm(7.9),
  behind: mm(11.5),
  neck: mm(8.8),
  knob: mm(3),
  tail: mm(4),
  blade: mm(2),
  apart: mm(4.7),
};

const black = '#26262a';
const steel = '#c9ccd1';
// Toggles and push buttons are drawn in a panel 2 thick.
const panel = 2;

const turned = (outline) => outline.close().sketchOnPlane('XZ').revolve();
const nutAt = (flats, bore, from) =>
  drawPolysides(flats / Math.sqrt(3), 6)
    .rotate(30)
    .cut(drawCircle(bore / 2))
    .sketchOnPlane('XY', from)
    .extrude(2);

function toggle({ cut, face, high, body, bodyWidth, behind, neck, knob, tail, blade, apart }) {
  const large = cut > 10;
  const top = neck - panel;
  const r = knob / 2;
  // The lever leans to one side by 12 degrees, and is as long as brings its tip to the height given.
  const lean = (12 * Math.PI) / 180;
  const edge = r / 3;
  const long = (high - top - (r - edge) * Math.sin(lean)) / Math.cos(lean);
  const lever = turned(
    draw([0, 0])
      .hLineTo(r * 0.6)
      .vLineTo(long * 0.4)
      .lineTo([r, long * 0.6])
      .vLineTo(long - edge)
      .line(-edge, edge)
      .hLineTo(0),
  )
    .rotate(12, [0, 0, 0], [0, 1, 0])
    .translate(0, 0, top);
  const below = large
    ? [
        { shape: makeBaseBox(blade, bodyWidth - 3, 6.4).translate(0, 0, -behind - 6.4), name: 'Step', color: black },
        ...[
          [0, -behind - 6.4],
          [apart, -behind],
        ].map(([x, z], at) => ({
          shape: makeCylinder(3, tail, [x, 0, z - tail]),
          name: `Screw ${at + 1}`,
          color: steel,
        })),
      ]
    : [-1, 0, 1].map((at) => ({
        shape: makeBaseBox(0.8, blade, tail).translate(at * apart, 0, -behind - tail),
        name: `Terminal ${at + 2}`,
        color: steel,
      }));
  return [
    {
      shape: drawRoundedRectangle(body, bodyWidth, 0.5)
        .sketchOnPlane('XY', -behind)
        .extrude(behind - panel),
      name: 'Body',
      color: black,
    },
    {
      shape: turned(
        draw([0, -panel])
          .hLineTo(cut / 2)
          .vLineTo(top - 0.4)
          .line(-0.4, 0.4)
          .hLineTo(0),
      ),
      name: 'Bushing',
      color: steel,
    },
    { shape: nutAt(face, cut, 0), name: 'Nut', color: steel },
    { shape: lever, name: 'Lever', color: steel },
    ...below,
  ];
}

function rocker({ face, faceWidth, rim, high, body, bodyWidth, behind, knob, tail, blade, apart }) {
  const reach = face / 2 - 2;
  const frame = drawRoundedRectangle(face, faceWidth, 1)
    .cut(drawRectangle(2 * reach, knob))
    .sketchOnPlane('XY')
    .extrude(rim);
  // The rocker is pressed at -X and stands up at +X.
  const side = draw([-reach, 0])
    .vLineTo(rim + 0.3)
    .lineTo([0, rim + 0.8])
    .lineTo([reach - 0.8, high])
    .lineTo([reach - 0.2, high - 0.6])
    .lineTo([reach, 0])
    .close();
  const rows =
    faceWidth > 20
      ? [
          [-0.5, -5.1],
          [0.5, -5.1],
          [-0.5, 5.1],
          [0.5, 5.1],
        ]
      : [
          [0, 0],
          [1, 0],
        ];
  return [
    { shape: frame, name: 'Bezel', color: black },
    { shape: side.sketchOnPlane('XZ', -knob / 2).extrude(knob), name: 'Rocker', color: '#3b3b40' },
    {
      shape: drawRoundedRectangle(body, bodyWidth, 0.5).sketchOnPlane('XY', -behind).extrude(behind),
      name: 'Body',
      color: black,
    },
    ...rows.map(([x, y], at) => ({
      shape: makeBaseBox(0.8, blade, tail).translate(x * apart, y, -behind - tail),
      name: `Terminal ${at + 1}`,
      color: steel,
    })),
  ];
}

function push({ cut, face, faceWidth, rim, high, body, behind, neck, knob, tail, blade, apart }) {
  const r = cut / 2;
  const seat = knob / 2 + 0.2;
  const shell = turned(
    draw([0, -neck])
      .hLineTo(r - 0.4)
      .line(0.4, 0.4)
      .vLineTo(0)
      .hLineTo(faceWidth / 2)
      .vLineTo(rim * 0.4)
      .lineTo([faceWidth / 2 - rim * 0.6, rim])
      .hLineTo(seat)
      .vLineTo(0)
      .hLineTo(0),
  );
  return [
    { shape: shell, name: 'Housing', color: steel },
    {
      shape: turned(
        draw([0, 0])
          .hLineTo(knob / 2)
          .vLineTo(high - 0.4)
          .line(-0.4, 0.4)
          .hLineTo(0),
      ),
      name: 'Button',
      color: steel,
    },
    { shape: nutAt(face, cut, -panel - 2), name: 'Nut', color: steel },
    { shape: makeCylinder(body / 2, behind - neck, [0, 0, -behind]), name: 'Base', color: black },
    ...[-0.5, 0.5].map((at, index) => ({
      shape: makeBaseBox(0.5, blade, tail).translate(at * apart, 0, -behind - tail),
      name: `Terminal ${index + 1}`,
      color: steel,
    })),
  ];
}

export default function main(p = defaultParams) {
  return p.kind === 'toggle' ? toggle(p) : p.kind === 'rocker' ? rocker(p) : push(p);
}
