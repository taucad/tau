import { describe, expect, it } from 'vitest';

import { readBase } from '#base.js';
import type { BaseRecord } from '#base.js';
import { loadModel } from '#fixtures.test-support.js';
import { finish } from '#lift.js';
import { bestLinearTriple, distinctFaces, lineQuadricOf, methodOf, plainEquations, readTopology } from '#topology.js';

type Equations = Parameters<typeof bestLinearTriple>[0];
const plane = (...normal: [number, number, number]) => ({ linear: { normal, d: 0 } });
const cylinder = { quadric: {} };
const at = (...list: unknown[]): Equations => list as Equations;

describe('the planes of a vertex', () => {
  it('should answer with the first plane of each normal, whichever way it faces', () => {
    const planes = at(plane(0, 0, 1), plane(0, 0, -1), plane(1, 0, 0), plane(0, 0, 1), plane(-1, 0, 0), plane(0, 1, 0));
    expect(bestLinearTriple(planes)).toEqual([0, 2, 5]);
    expect(lineQuadricOf(at(plane(0, 0, 1), plane(0, 0, 1), cylinder, plane(1, 0, 0)))).toEqual([0, 3, 2]);
    expect(bestLinearTriple(at(plane(0, 0, 1), plane(0, 0, -1), plane(1, 0, 0)))).toBeUndefined();
  });

  it('should solve a corner that hundreds of coplanar faces share', () => {
    const bottoms = Array.from({ length: 1000 }, () => plane(0, 0, 1));
    expect(bestLinearTriple(at(...bottoms, plane(1, 0, 0), plane(0, 1, 0)))).toEqual([0, 1000, 1001]);
  });
});

describe('a wall and its blend, each in two pieces', () => {
  const frame = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], radius: 0, semiAngle: 0, major: 0, minor: 0 } as const;
  const blend = (y: number, radius = 2): BaseRecord => ({
    ...frame,
    kind: 'cylinder',
    origin: [28, y, 8],
    x: [0, 0, 1],
    y: [1, 0, 0],
    z: [0, 1, 0],
    radius,
  });
  const wall: BaseRecord = { ...frame, kind: 'plane', origin: [30, 0, 0], x: [0, 1, 0], y: [0, 0, 1], z: [1, 0, 0] };
  const records = [wall, blend(0), blend(12)];

  it('should take pieces that start at two places of one axis for one cylinder', () => {
    expect(distinctFaces({ faces: [0, 1, 2] }, records)).toEqual([0, 1]);
    expect(distinctFaces({ faces: [0, 1] }, [blend(0), blend(12, 3)])).toEqual([0, 1]);
    expect(distinctFaces({ faces: [0, 1] }, [blend(0), { ...blend(0), origin: [28, 0, 9] }])).toEqual([0, 1]);
  });

  it('should leave the point on the line where they touch free', () => {
    const vertex = { faces: [0, 1, 2], seamFaces: [], tangentPairs: [[0, 1]], aux: [] } as unknown as Parameters<
      typeof plainEquations
    >[0];
    const touching = plainEquations(vertex, records, []);
    expect(lineQuadricOf(touching)).toBeDefined();
    expect(methodOf(touching, [30, 12, 8])).toBe('none');
    const across = { point: [0, 12, 0], normal: [0, 1, 0] } as const;
    expect(methodOf(plainEquations({ ...vertex, aux: [0] }, records, [across]), [30, 12, 8])).toBe('linear');
  });

  it('should still cut a cylinder by a line across it', () => {
    const vertex = { faces: [0, 1, 2], seamFaces: [], tangentPairs: [], aux: [0] } as unknown as Parameters<
      typeof plainEquations
    >[0];
    const across = { point: [0, 12, 0], normal: [0, 1, 0] } as const;
    const inside: BaseRecord = { ...wall, origin: [29, 0, 0] };
    const point = [29, 12, 8 + Math.sqrt(3)] as const;
    expect(methodOf(plainEquations(vertex, [inside, blend(0), blend(12)], [across]), point)).toBe('line-quadric');
  });
});

describe('a solid that is not closed', () => {
  const { table, shadows } = loadModel('drinking-glass');
  const [part] = finish(readBase(table, shadows));
  const openOf = (faces: NonNullable<typeof part>['faces']) =>
    finish(
      readTopology(
        { ...part!, faces },
        faces.map(({ record }) => record),
        [],
      ),
    ).open;

  it('should name no face of a solid whose edges are on two faces each', () => {
    expect(openOf(part!.faces)).toBeUndefined();
  });

  it('should name a face with an edge that no other face has', () => {
    const [first, ...others] = part!.faces;
    expect(openOf([{ ...first!, loops: [] }, ...others])).toBeTypeOf('number');
  });

  it('should not judge a solid with a trim that only comes near its edge', () => {
    const [first, second, ...others] = part!.faces;
    const loops = second!.loops.map((loop) => loop.map((curve) => ({ ...curve, type: 'bezier' }) as const));
    const near = { ...second!, loops };
    expect(openOf([{ ...first!, loops: [] }, near, ...others])).toBeUndefined();
  });

  it('should not judge a solid with a face that has no surface', () => {
    const [first, ...others] = part!.faces;
    expect(openOf([{ ...first!, record: undefined }, ...others])).toBeUndefined();
  });
});
