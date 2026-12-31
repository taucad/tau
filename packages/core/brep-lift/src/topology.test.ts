import { describe, expect, it } from 'vitest';

import { readBase } from '#base.js';
import { loadModel } from '#fixtures.test-support.js';
import { finish } from '#lift.js';
import { bestLinearTriple, lineQuadricOf, readTopology } from '#topology.js';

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
