import { draw, drawRoundedRectangle, makeCylinder } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  side: mm(6),
  body: mm(3.5),
  height: mm(4.3),
  button: mm(3.5),
  long: mm(6.5),
  short: mm(4.5),
  leg: mm(0.7),
  span: mm(7.9),
  tail: mm(3.5),
  rivet: mm(4.3),
};

const black = '#26262a';
const steel = '#c9ccd1';

export default function main({ side, body, height, button, long, short, leg, span, tail, rivet } = defaultParams) {
  const plate = 0.3;
  const base = drawRoundedRectangle(side, side, 0.4)
    .sketchOnPlane('XY')
    .extrude(body - plate);
  const cover = drawRoundedRectangle(side, side, 0.4)
    .sketchOnPlane('XY', body - plate)
    .extrude(plate);
  const press = draw([0, body])
    .hLineTo(button / 2)
    .vLineTo(height - 0.2)
    .line(-0.2, 0.2)
    .hLineTo(0)
    .close()
    .sketchOnPlane('XZ')
    .revolve();

  // One leg, kinked so that it holds in its hole, and one rivet: each made once and set down four times.
  const inner = long / 2 - 0.15;
  const outer = span / 2;
  const knee = -tail / 2;
  const bent = draw([inner + 0.3, 1.5])
    .vLineTo(0)
    .lineTo([outer, knee])
    .lineTo([inner + 0.3, -tail])
    .hLine(-0.3)
    .lineTo([outer - 0.3, knee])
    .lineTo([inner, 0])
    .vLineTo(1.5)
    .close();
  const pin = bent.sketchOnPlane('XZ', -leg / 2).extrude(leg);
  const head = makeCylinder(side / 12, 0.4, [rivet / 2, rivet / 2, body]);
  const four = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ];
  return [
    { shape: base, name: 'Base', color: black },
    { shape: cover, name: 'Cover', color: steel },
    { shape: press, name: 'Button', color: black },
    ...four.map(([left, front], at) => ({
      shape: (left ? pin.clone().mirror('YZ') : pin.clone()).translate(0, front ? -short / 2 : short / 2, 0),
      name: `Pin ${at + 1}`,
      color: steel,
    })),
    ...four.map(([left, front], at) => ({
      shape: head.clone().translate(left ? -rivet : 0, front ? -rivet : 0, 0),
      name: `Rivet ${at + 1}`,
      color: black,
    })),
  ];
}
