import { draw, drawCircle, drawRoundedRectangle, makeBaseBox } from 'replicad';
import { mm } from '@taucad/params';

// What this model takes, with the datasheet's first values. Admission holds the two equal.
export const defaultParams = {
  stack: mm(7.63),
  barrel: mm(3.105),
  lens: mm(5.75),
};

export default function main({ stack, barrel, lens } = defaultParams) {
  const [top, look] = [23.862 / 2, 14.4 - 23.862 / 2];
  const holes = [-10.5, 10.5].flatMap((x) => [2 - top, 14.5 - top].map((y) => drawCircle(1.1).translate(x, y)));
  const board = holes
    .reduce((plate, hole) => plate.cut(hole), drawRoundedRectangle(25, 2 * top, 2))
    .sketchOnPlane('XY')
    .extrude(1.12);

  const [r, seat, front] = [lens / 2, stack - barrel, stack];
  const sensor = drawRoundedRectangle(10.8, 10.8, 0.5)
    .sketchOnPlane('XY')
    .extrude(seat)
    .chamfer(0.3, (edges) => edges.inPlane('XY', seat));
  // The lens narrows by a tenth towards its front, and a cone opens to the glass.
  const tube = draw([0, seat])
    .lineTo([r + 0.1, seat])
    .lineTo([r, front])
    .lineTo([r - 0.4, front])
    .lineTo([r / 2, front - 1])
    .lineTo([0, front - 1])
    .close()
    .sketchOnPlane('XZ')
    .revolve();
  const glass = drawCircle(r / 2)
    .sketchOnPlane('XY', front - 1)
    .extrude(0.3);

  const slot = makeBaseBox(16.2, 4, 0.6).translate(0, top - 2, -1.6);
  const socket = makeBaseBox(19.61, 5.71, 2.75)
    .translate(0, top - 5.71 / 2, -2.75)
    .cut(slot);
  const at = (shape) => shape.translate(0, look, 1.12);
  return [
    { shape: board, name: 'Board', color: '#2f7d4f' },
    { shape: at(sensor), name: 'Sensor', color: '#2b2b2e' },
    { shape: at(tube), name: 'Lens', color: '#161618' },
    { shape: at(glass), name: 'Glass', color: '#34445c' },
    { shape: socket, name: 'Cable socket', color: '#e8e4d8' },
  ];
}
