import {
  drawRoundedRectangle,
  makeBox,
  Sketcher,
  sketchCircle,
  type Shape3D,
  type Sketch,
} from 'replicad';
import { battery, batteryPlug, body } from '../lib/params.js';

const floorZ = -(body.depth - body.wall);

/** Where the cell sits: on the tunnel floor's clearance, pinched between the fins. */
export const batteryPlacement = {
  x: battery.tailX,
  z: floorZ + battery.clearance + battery.height / 2,
} as const;

/** The plug pair lies on the board, whose top face is the seam plane. */
const plugRearX = batteryPlug.frontX - batteryPlug.length;
const plugZ = batteryPlug.height / 2;
const leadOffset = 1;

/** One silicone lead from the cell's tab end, round a half-turn and into the back of its plug. */
const lead = (y: number): Shape3D => {
  const startZ = batteryPlacement.z + 0.6;
  const turnX = plugRearX - 1.5;
  // A straight run out of the tab cover's end face, one tangent half-turn, and a straight run
  // to the back of the plug. Both ends butt against the faces they leave and enter.
  const path = new Sketcher('XZ', -y)
    .movePointerTo([battery.tailX, startZ])
    .lineTo([turnX, startZ])
    .tangentArcTo([turnX, plugZ])
    .lineTo([plugRearX, plugZ])
    .done();
  return path.sweepSketch((plane, origin) =>
    sketchCircle(0.55, { plane, origin }),
  );
};

/**
 * 1S 450 mAh LiHV cell with its wrap, tab cover, leads and BT2.0 plug, in the frame it flies
 * in: slid into the tunnel from the tail, its plug mated with the pigtail's on the board.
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
  const { length, width, height, frontX, y } = batteryPlug;
  // The pair as one body with a waist where the two housings meet.
  const half = length / 2;
  const housing = (from: number, to: number, inset: number): Shape3D =>
    makeBox(
      [from, y - width / 2 + inset, inset],
      [to, y + width / 2 - inset, height - inset],
    ).fillet(0.5, (edge) => edge.inDirection('X'));
  const plugBody = housing(frontX - half + 0.3, frontX, 0)
    .fuse(housing(plugRearX, frontX - half - 0.3, 0))
    .fuse(housing(frontX - half - 0.4, frontX - half + 0.4, 0.6));
  return {
    cell,
    tabCover,
    positiveLead: lead(y + leadOffset),
    negativeLead: lead(y - leadOffset),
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
