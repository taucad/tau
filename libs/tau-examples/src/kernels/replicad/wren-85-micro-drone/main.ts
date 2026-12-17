import type { Shape3D } from 'replicad';
import { board, motor, motorCentre, motors, propeller } from './lib/params.js';
import { buildBattery } from './parts/battery.js';
import { buildBoardBlank } from './parts/board-blank.js';
import { buildCanopy } from './parts/canopy.js';
import { buildFrame } from './parts/frame.js';
import { buildMotor } from './parts/motor.js';
import { buildPropeller } from './parts/propeller.js';
import { buildScrew } from './parts/screw.js';

export const defaultParams = { canopy: true };

type Occurrence = {
  shape: Shape3D;
  name: string;
  color: string;
  metalness?: number;
  roughness?: number;
  opacity?: number;
};

/**
 * Wren 85 mechanical assembly. Every part is built in the vehicle frame (+X nose, +Y left,
 * +Z up, Z = 0 at the shell seam) or placed into it here from the shared motor table.
 * The board is the mechanical blank; `board.tsx` is the same board as a circuit.
 */
export default function main(
  p: Partial<typeof defaultParams> = defaultParams,
): Occurrence[] {
  const { canopy } = { ...defaultParams, ...p };
  const boardTopZ = board.bottomZ + board.thickness;
  const occurrences: Occurrence[] = [
    { shape: buildFrame(), name: 'frame', color: '#eceef1', roughness: 0.55 },
  ];

  if (canopy) {
    occurrences.push({
      shape: buildCanopy(),
      name: 'canopy',
      color: '#20242b',
      roughness: 0.35,
    });
  }

  const blank = buildBoardBlank();
  occurrences.push(
    {
      shape: blank.laminate,
      name: 'board/laminate',
      color: '#14261c',
      roughness: 0.5,
    },
    {
      shape: blank.usb,
      name: 'board/usb-c-envelope',
      color: '#b9bcc2',
      metalness: 0.9,
      roughness: 0.35,
    },
    {
      shape: blank.batteryConnector,
      name: 'board/battery-connector-envelope',
      color: '#f4f1e8',
      roughness: 0.6,
    },
  );

  const screwBlank = buildScrew();
  for (const [index, hole] of board.holes.entries()) {
    occurrences.push({
      shape: screwBlank.clone().translate([hole.x, hole.y, boardTopZ]),
      name: `screw-${index + 1}`,
      color: '#2a2d31',
      metalness: 0.9,
      roughness: 0.4,
    });
  }

  const cell = buildBattery();
  occurrences.push(
    {
      shape: cell.cell,
      name: 'battery/cell',
      color: '#f2b705',
      metalness: 0.3,
      roughness: 0.45,
    },
    {
      shape: cell.tabCover,
      name: 'battery/tab-cover',
      color: '#22262c',
      roughness: 0.6,
    },
    {
      shape: cell.positiveLead,
      name: 'battery/lead-positive',
      color: '#d8232a',
      roughness: 0.7,
    },
    {
      shape: cell.negativeLead,
      name: 'battery/lead-negative',
      color: '#17191c',
      roughness: 0.7,
    },
    {
      shape: cell.plug,
      name: 'battery/plug',
      color: '#f4f1e8',
      roughness: 0.6,
    },
  );

  const motorParts = buildMotor();
  const propellers = {
    CW: buildPropeller({ rotation: 'CW' }),
    CCW: buildPropeller({ rotation: 'CCW' }),
  };
  for (const { id, sx, sy, rotation } of motors) {
    const x = sx * motorCentre.x;
    const y = sy * motorCentre.y;
    occurrences.push(
      {
        shape: motorParts.can.clone().translate([x, y, motor.canTopZ]),
        name: `motor-${id}/can`,
        color: '#c9ccd1',
        metalness: 0.9,
        roughness: 0.32,
      },
      {
        shape: motorParts.endCap.clone().translate([x, y, motor.canTopZ]),
        name: `motor-${id}/end-cap`,
        color: '#2b2f36',
        roughness: 0.6,
      },
      {
        shape: motorParts.shaft.clone().translate([x, y, motor.canTopZ]),
        name: `motor-${id}/shaft`,
        color: '#8d9299',
        metalness: 1,
        roughness: 0.25,
      },
      {
        // Each rotor is clocked differently so the four do not read as copies.
        shape: propellers[rotation]
          .clone()
          .rotate(id * 37, [0, 0, 0], [0, 0, 1])
          .translate([x, y, propeller.planeZ]),
        name: `propeller-${id}-${rotation}`,
        color: rotation === 'CW' ? '#ff5b1f' : '#2f8cff',
        roughness: 0.3,
      },
    );
  }
  return occurrences;
}
