import {
  drawRoundedRectangle,
  makeBox,
  Sketcher,
  sketchCircle,
  type Shape3D,
  type Sketch,
} from 'replicad';
import {
  battery,
  batteryPlug,
  board,
  body,
  connectors,
} from '../lib/params.js';

const floorZ = -(body.depth - body.wall);
const boardTopZ = board.bottomZ + board.thickness;

/** Where the cell sits: between the guide rails, with the tunnel's clearance under it. */
export const batteryPlacement = {
  x: battery.tailX,
  z: floorZ + battery.clearance + battery.height / 2,
} as const;

/** The plug seated in the board's battery connector: its nose is home in the connector's socket. */
const plugRearX =
  board.batteryConnector.x -
  connectors.battery.length / 2 +
  batteryPlug.noseLength -
  batteryPlug.length;
const plugZ = boardTopZ + batteryPlug.axisHeight;
const leadOffset = 1;

/** One silicone lead from the cell's tab end up and round into the plug, drawn in the XZ plane. */
const lead = (y: number): Shape3D => {
  const startZ = batteryPlacement.z + 0.6;
  // A straight run out of the tab cover's end face, one tangent half-turn, and a straight run
  // to the back of the plug. Both ends butt against the faces they leave and enter.
  const path = new Sketcher('XZ', -y)
    .movePointerTo([battery.tailX, startZ])
    .lineTo([battery.tailX - 1.2, startZ])
    .tangentArcTo([battery.tailX - 1.2, plugZ])
    .lineTo([plugRearX, plugZ])
    .done();
  return path.sweepSketch((plane, origin) =>
    sketchCircle(0.55, { plane, origin }),
  );
};

/**
 * 1S 450 mAh LiHV cell with its wrap, tab cover, leads and PH 2.0 plug, in the frame it
 * flies in: slid into the tunnel from the tail, plug seated in the board connector.
 */
export function buildBattery(): {
  cell: Shape3D;
  tabCover: Shape3D;
  positiveLead: Shape3D;
  negativeLead: Shape3D;
  plug: Shape3D;
} {
  const tabLength = 3.2;
  const section = (width: number, height: number, radius: number): Sketch =>
    drawRoundedRectangle(width, height, radius).sketchOnPlane(
      'YZ',
      battery.tailX + tabLength,
    ) as Sketch;
  const cell = section(battery.width, battery.height, 1.7)
    .extrude(battery.length - tabLength)
    .fillet(0.9, (edge) => edge.inPlane('YZ', battery.tailX + battery.length))
    .translateZ(batteryPlacement.z);
  const tabCover = (
    drawRoundedRectangle(
      battery.width - 0.6,
      battery.height - 0.8,
      1.3,
    ).sketchOnPlane('YZ', battery.tailX) as Sketch
  )
    .extrude(tabLength)
    .translateZ(batteryPlacement.z);
  const plugY = board.batteryConnector.y;
  const { length, width, height, noseLength, noseWidth, noseHeight } =
    batteryPlug;
  const shoulderX = plugRearX + length - noseLength;
  const plugBody = makeBox(
    [plugRearX, plugY - width / 2, plugZ - height / 2],
    [shoulderX - 0.1, plugY + width / 2, plugZ + height / 2],
  )
    .fillet(0.35)
    .fuse(
      makeBox(
        [shoulderX - 0.6, plugY - noseWidth / 2, plugZ - noseHeight / 2],
        [plugRearX + length, plugY + noseWidth / 2, plugZ + noseHeight / 2],
      ),
    );
  return {
    cell,
    tabCover,
    positiveLead: lead(plugY + leadOffset),
    negativeLead: lead(plugY - leadOffset),
    plug: plugBody,
  };
}

export default function main() {
  const {
    cell,
    tabCover,
    positiveLead,
    negativeLead,
    plug: plugBody,
  } = buildBattery();
  return [
    {
      shape: cell,
      name: 'battery/cell',
      color: '#f2b705',
      metalness: 0.3,
      roughness: 0.45,
    },
    {
      shape: tabCover,
      name: 'battery/tab-cover',
      color: '#22262c',
      roughness: 0.6,
    },
    {
      shape: positiveLead,
      name: 'battery/lead-positive',
      color: '#d8232a',
      roughness: 0.7,
    },
    {
      shape: negativeLead,
      name: 'battery/lead-negative',
      color: '#17191c',
      roughness: 0.7,
    },
    { shape: plugBody, name: 'battery/plug', color: '#f4f1e8', roughness: 0.6 },
  ];
}
