import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  diameter: mm(20),
  height: mm(3.2),
  cap: mm(17),
  step: mm(0.05),
};

// Three turned pieces: the plus can, the minus cap that stands out below it, and the seal in the gap between them.
export default function main({ diameter, height, cap, step } = defaultParams) {
  const r = diameter / 2;
  const edge = height * 0.12;
  const seal = 0.4;
  const floor = step + height * 0.2;
  const turn = (outline) => outline.close().sketchOnPlane('XZ').revolve();
  return [
    {
      shape: turn(
        draw([0, floor])
          .hLineTo(cap / 2 + seal)
          .vLineTo(step)
          .hLineTo(r - edge)
          .line(edge * 0.7, edge * 0.3)
          .lineTo([r, step + edge])
          .vLineTo(height - edge / 2)
          .line(-edge / 2, edge / 2)
          .hLineTo(0),
      ),
      name: 'Can',
      color: '#d5d8dc',
    },
    {
      shape: turn(
        draw([0, 0])
          .hLineTo(cap / 2)
          .vLineTo(floor)
          .hLineTo(0),
      ),
      name: 'Cap',
      color: '#c3c7cc',
    },
    {
      shape: turn(
        draw([cap / 2, step + height * 0.05])
          .hLine(seal)
          .vLineTo(floor)
          .hLine(-seal),
      ),
      name: 'Seal',
      color: '#26262a',
    },
  ];
}
