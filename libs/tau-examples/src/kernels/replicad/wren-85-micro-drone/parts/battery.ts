import {
  drawRoundedRectangle,
  makeBox,
  Sketcher,
  sketchCircle,
  type Shape3D,
  type Sketch,
} from 'replicad';
import { battery, board, body } from '../lib/params.js';

const floorZ = -(body.depth - body.wall);
const boardTopZ = board.bottomZ + board.thickness;

/** Where the cell sits: on the tunnel floor, between the guide rails. */
export const batteryPlacement = {
  x: battery.tailX,
  z: floorZ + battery.height / 2,
} as const;

/** PH 2.0 plug seated in the board's battery connector, and the two lead stations. */
const plug = {
  length: 6.2,
  width: 5.6,
  height: 4.4,
  rearX: body.tailX - 2.4,
} as const;
const plugZ = boardTopZ + 0.5 + plug.height / 2;
const leadOffset = 1;

/** One silicone lead from the cell's tab end up and round into the plug, drawn in the XZ plane. */
const lead = (y: number): Shape3D => {
  const startX = battery.tailX + 1.2;
  const startZ = batteryPlacement.z + 0.6;
  const endX = plug.rearX + 0.8;
  // A straight run out of the tab end, one tangent half-turn, and a straight run into the plug.
  const path = new Sketcher('XZ', -y)
    .movePointerTo([startX, startZ])
    .lineTo([battery.tailX - 1.2, startZ])
    .tangentArcTo([battery.tailX - 1.2, plugZ])
    .lineTo([endX, plugZ])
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
  const plugBody = makeBox(
    [plug.rearX, plugY - plug.width / 2, plugZ - plug.height / 2],
    [plug.rearX + plug.length, plugY + plug.width / 2, plugZ + plug.height / 2],
  ).fillet(0.35);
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
