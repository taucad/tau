import {
  draw,
  makeBox,
  makeCylinder,
  type Shape3D,
  type Sketch,
} from 'replicad';
import { batteryPlug, board, boardOutline, connectors } from '../lib/params.js';

const topZ = board.bottomZ + board.thickness;

/**
 * Mechanical model of the flight-controller board: the bare laminate cut to the shared
 * outline with its four mounting holes, plus the envelopes of the two connectors that
 * have to clear the tail window. The battery connector's envelope carries the socket that the
 * cell's plug seats in. The electrical design lives in board.tsx; both read
 * `boardOutline()` and `board.holes`, so this blank is the fit-check twin of that board.
 */
export function buildBoardBlank(): {
  laminate: Shape3D;
  usb: Shape3D;
  batteryConnector: Shape3D;
} {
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
  const envelope = (
    centre: { x: number; y: number },
    size: { length: number; width: number; height: number },
  ) =>
    makeBox(
      [centre.x - size.length / 2, centre.y - size.width / 2, topZ],
      [
        centre.x + size.length / 2,
        centre.y + size.width / 2,
        topZ + size.height,
      ],
    ).fillet(0.3, (edge) => edge.inDirection('X'));
  const { noseLength, noseWidth, noseHeight, axisHeight, socketClearance } =
    batteryPlug;
  const mouthX = board.batteryConnector.x - connectors.battery.length / 2;
  const socket = makeBox(
    [
      mouthX - 1,
      board.batteryConnector.y - noseWidth / 2 - socketClearance,
      topZ + axisHeight - noseHeight / 2 - socketClearance,
    ],
    [
      mouthX + noseLength + 4 * socketClearance,
      board.batteryConnector.y + noseWidth / 2 + socketClearance,
      topZ + axisHeight + noseHeight / 2 + socketClearance,
    ],
  );
  return {
    laminate,
    usb: envelope(board.usb, connectors.usb),
    batteryConnector: envelope(board.batteryConnector, connectors.battery).cut(
      socket,
    ),
  };
}

export default function main() {
  const { laminate, usb, batteryConnector } = buildBoardBlank();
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
    {
      shape: batteryConnector,
      name: 'board/battery-connector-envelope',
      color: '#f4f1e8',
      roughness: 0.6,
    },
  ];
}
