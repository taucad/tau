import { draw } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  diameter: mm(14.5),
  length: mm(50.5),
  pole: mm(5.5),
  proud: mm(1),
  base: mm(7),
};

// Three turned pieces: the wrapped can with a shallow well in its top, the plus pole standing in it, and the minus plate below.
export default function main({ diameter, length, pole, proud, base } = defaultParams) {
  const r = diameter / 2;
  const top = length - proud;
  const well = diameter * 0.36;
  const turn = (outline) => outline.close().sketchOnPlane('XZ').revolve();
  return [
    {
      shape: turn(
        draw([0, 0.2])
          .hLineTo(r - 0.5)
          .line(0.5, 0.5)
          .vLineTo(top - 0.5)
          .line(-0.5, 0.5)
          .hLineTo(well)
          .vLine(-0.5)
          .hLineTo(0),
      ),
      name: 'Can',
      color: '#2f5d8a',
    },
    {
      shape: turn(
        draw([0, top - 0.5])
          .hLineTo(pole / 2)
          .vLineTo(length - 0.2)
          .line(-0.2, 0.2)
          .hLineTo(0),
      ),
      name: 'Plus',
      color: '#d5d8dc',
    },
    {
      shape: turn(
        draw([0, 0])
          .hLineTo(base / 2)
          .vLineTo(0.2)
          .hLineTo(0),
      ),
      name: 'Minus',
      color: '#d5d8dc',
    },
  ];
}
