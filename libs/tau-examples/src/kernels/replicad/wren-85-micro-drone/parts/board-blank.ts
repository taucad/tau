import {
  draw,
  makeBox,
  makeCylinder,
  type Shape3D,
  type Sketch,
} from 'replicad';
import { board, boardOutline, connectors } from '../lib/params.js';

const topZ = board.bottomZ + board.thickness;

/**
 * Mechanical model of the flight-controller board: the bare laminate cut to the shared
 * outline with its four mounting holes, plus the envelope of the USB-C receptacle that has to
 * clear the canopy's tail notch. The electrical design lives in board.tsx; both read
 * `boardOutline()` and `board.holes`, so this blank is the fit-check twin of that board.
 */
export function buildBoardBlank(): { laminate: Shape3D; usb: Shape3D } {
  const [first, ...rest] = boardOutline();
  if (!first) {
    throw new Error('Board outline is empty.');
  }
  let pen = draw([first.x, first.y]);
  for (const point of rest) {
    pen = pen.lineTo([point.x, point.y]);
  }
  const laminate = (pen.close().sketchOnPlane('XY', board.bottomZ) as Sketch)
    .extrude(board.thickness)
    .cutAll(
      board.holes.map(({ x, y }) =>
        makeCylinder(board.holeDiameter / 2, board.thickness + 1, [
          x,
          y,
          board.bottomZ - 0.5,
        ]),
      ),
    );
  const { length, width, height } = connectors.usb;
  const usb = makeBox(
    [board.usb.x - length / 2, board.usb.y - width / 2, topZ],
    [board.usb.x + length / 2, board.usb.y + width / 2, topZ + height],
  ).fillet(0.3, (edge) => edge.inDirection('X'));
  return { laminate, usb };
}

export default function main() {
  const { laminate, usb } = buildBoardBlank();
  return [
    {
      shape: laminate,
      name: 'board/laminate',
      color: '#14261c',
      roughness: 0.5,
    },
    {
      shape: usb,
      name: 'board/usb-c-envelope',
      color: '#b9bcc2',
      metalness: 0.9,
      roughness: 0.35,
    },
  ];
}
