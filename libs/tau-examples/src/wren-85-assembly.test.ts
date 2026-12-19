// @vitest-environment node

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  board,
  canopyPost,
  motor,
  motorCentre,
  motors,
  propeller,
} from '#kernels/replicad/wren-85-micro-drone/lib/params.js';

const assemblyRoot = join(import.meta.dirname, 'kernels/replicad/wren-85-micro-drone/assembly');
const assembly = readFileSync(join(assemblyRoot, 'wren-85.usda'), 'utf8');
const openAssembly = readFileSync(join(assemblyRoot, 'wren-85-open.usda'), 'utf8');
const buildScript = readFileSync(join(assemblyRoot, 'build.sh'), 'utf8');

type Placement = { translate: number[]; turn: number; asset: string };

/** Each placement Xform of the assembly: its translation, its turn about the vertical and the part it references. */
const placements = Object.fromEntries(
  [
    ...assembly.matchAll(
      /def Xform "(\w+)"\n {4}\{\n {8}double3 xformOp:translate = \(([^)]+)\)\n(?: {8}float3 xformOp:rotateXYZ = \(0, (-?\d+), 0\)\n)?[^@]+@\.\/([\w-]+)\.usdc@/gu,
    ),
  ].map(([, name, translate, turn, asset]) => [
    name,
    { translate: translate!.split(',').map(Number), turn: Number(turn ?? 0), asset: asset! } satisfies Placement,
  ]),
) as Record<string, Placement>;

/** An airframe point in millimetres (+X nose, +Y left, +Z up) in the assembly's Y-up metres. */
const toStage = (x: number, y: number, z: number): number[] => [x / 1000, z / 1000, -y / 1000];
const expectClose = (actual: readonly number[] | undefined, expected: readonly number[], label: string): void => {
  expect(actual, label).toHaveLength(3);
  for (const [axis, value] of expected.entries()) {
    expect(actual?.[axis], `${label} axis ${axis}`).toBeCloseTo(value, 9);
  }
};

describe('Wren 85 USD assembly', () => {
  it('should place every motor and propeller where the airframe table puts them', () => {
    for (const { id, name, sx, sy, rotation } of motors) {
      const hand = rotation.toLowerCase();
      const motorPlacement = placements[`motor_${id}_${name.replace('-', '_')}`];
      const propellerPlacement = placements[`propeller_${id}_${hand}`];

      expectClose(
        motorPlacement?.translate,
        toStage(sx * motorCentre.x, sy * motorCentre.y, motor.canTopZ),
        `motor ${id}`,
      );
      expect(motorPlacement?.asset).toBe('motor');
      expectClose(
        propellerPlacement?.translate,
        toStage(sx * motorCentre.x, sy * motorCentre.y, propeller.planeZ),
        `propeller ${id}`,
      );
      expect(propellerPlacement?.asset).toBe(`propeller-${hand}`);
      expect(propellerPlacement?.turn).toBe(id * 37);
    }
  });

  it('should seat the board on its rails, facing the nose, with a screw on each canopy post', () => {
    expectClose(
      placements['flight_controller']?.translate,
      toStage(0, 0, board.bottomZ + board.thickness / 2),
      'board',
    );
    expect(placements['flight_controller']).toMatchObject({ turn: 180, asset: 'flight-controller' });
    for (const [index, hole] of board.holes.entries()) {
      expectClose(
        placements[`screw_${index + 1}`]?.translate,
        toStage(hole.x, hole.y, canopyPost.seatZ),
        `screw ${index + 1}`,
      );
    }
  });

  it('should reference only part files the build script exports', () => {
    const referenced = new Set([...assembly.matchAll(/@\.\/([\w-]+)\.usdc@/gu)].map(([, asset]) => asset));
    const exported = new Set(
      [...buildScript.matchAll(/^(?:part \S+ ([\w-]+)|.*--output assembly\/([\w-]+)\.usdc)/gmu)].map(
        ([, part, direct]) => part ?? direct,
      ),
    );

    expect(referenced).toStrictEqual(exported);
  });

  it('should take the canopy and its screws off in the open variant by stronger opinions, not a copy', () => {
    expect(openAssembly).toContain('@./wren-85.usda@');
    for (const prim of ['canopy', 'screw_1', 'screw_2', 'screw_3', 'screw_4']) {
      expect(openAssembly).toMatch(new RegExp(String.raw`over "${prim}" \(\n\s+active = false\n\s+\)`, 'u'));
    }
    expect(openAssembly).not.toContain('.usdc@');
  });
});
