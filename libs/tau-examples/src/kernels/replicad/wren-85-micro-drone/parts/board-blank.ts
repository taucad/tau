import { draw, makeBox, makeCylinder, type Shape3D, type Sketch } from 'replicad';
import { board, boardOutline } from '../lib/params.js';

const topZ = board.bottomZ + board.thickness;

/** Body envelopes of the two tail connectors, as their datasheets size them. */
const envelopes = {
  usb: { length: 7.35, width: 8.94, height: 3.26 },
  batteryConnector: { length: 7.6, width: 5.9, height: 4.8 },
} as const;

/**
 * Mechanical model of the flight-controller board: the bare laminate cut to the shared
 * outline with its four mounting holes, plus the envelopes of the two connectors that
 * have to clear the tail window. The electrical design lives in board.tsx; both read
 * `boardOutline()` and `board.holes`, so this blank is the fit-check twin of that board.
 */
export function buildBoardBlank(): { laminate: Shape3D; usb: Shape3D; batteryConnector: Shape3D } {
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
        makeCylinder(board.holeDiameter / 2, board.thickness + 1, [x, y, board.bottomZ - 0.5]),
      ),
    );
  const envelope = (centre: { x: number; y: number }, size: { length: number; width: number; height: number }) =>
    makeBox(
      [centre.x - size.length / 2, centre.y - size.width / 2, topZ],
      [centre.x + size.length / 2, centre.y + size.width / 2, topZ + size.height],
    ).fillet(0.3, (edge) => edge.inDirection('X'));
  return {
    laminate,
    usb: envelope(board.usb, envelopes.usb),
    batteryConnector: envelope(board.batteryConnector, envelopes.batteryConnector),
  };
}

export default function main() {
  const { laminate, usb, batteryConnector } = buildBoardBlank();
  return [
    { shape: laminate, name: 'board/laminate', color: '#14261c', roughness: 0.5 },
    { shape: usb, name: 'board/usb-c-envelope', color: '#b9bcc2', metalness: 0.9, roughness: 0.35 },
    { shape: batteryConnector, name: 'board/battery-connector-envelope', color: '#f4f1e8', roughness: 0.6 },
  ];
}
