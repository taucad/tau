/**
 * What the host check calls the same surface, on small tables written here: a plane whose frame moved or turned inside
 * itself, a posed Bézier set, and one `f32` step far from the origin.
 */
import { faceFlag, faceKind, identityTransform, writeFaceTable } from '@taucad/brep-table-core';
import type { FaceTable, FaceTablePartInput, TracedArtifact, Transform } from '@taucad/brep-table-core';
import { createScalarProgramBuilder } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { tableOf } from '#check.test-support.js';
import { checkArrivedTable } from '#surface-check.js';

/** A record or curve as numbers, with the positions of its `u32` words. */
const words = (values: readonly number[], integers: readonly number[] = []): Uint32Array => {
  const out = new Uint32Array(Float32Array.from(values).buffer);
  for (const at of integers) {
    out[at] = values[at]!;
  }
  return out;
};

type Face = Readonly<{ kind: number; surface: Uint32Array; box: readonly number[]; curves: readonly Uint32Array[] }>;

/** A table of one face, placed once. */
const tableWith = ({ kind, surface, box, curves }: Face, transform: Transform = identityTransform): FaceTable => {
  const faces = words([kind, 0, 0, curves.length > 0 ? 1 : 0, 0, 0, 0, ...box, 0, 0, 0, 0, 0], [0, 3]);
  faces[4] = curves.length > 0 ? 0 : faceFlag.untrimmed;
  const part: FaceTablePartInput = {
    name: 'face',
    componentId: 'face',
    selector: '#face',
    closed: false,
    material: 0,
    tolerance: { surfaceFit: 0, trimApproximation: 0 },
    sections: {
      faces,
      surfaces: surface,
      loops: curves.length > 0 ? Uint32Array.of(0, curves.length, 1, 0) : new Uint32Array(0),
      curves: Uint32Array.from(curves.flatMap((curve) => [...curve])),
      trimPoles: new Float32Array(0),
    },
  };
  const written = writeFaceTable({
    build: { kernel: 'synthetic', kernelVersion: '1', extractor: 'tests', extractorVersion: '1' },
    parts: [part],
    instances: [{ part: 0, transform }],
    materials: [{ authored: false, colour: [0.7, 0.7, 0.7], opacity: 1, roughness: 0.5, metallic: 0 }],
  });
  if (!written.ok) {
    throw new Error(JSON.stringify(written.issues.slice(0, 3)));
  }
  return tableOf(written.value);
};

/** A program of one slot, `/s` (base 0), that writes `outputs` from it and promises every other word holds still. */
const programOn = (table: FaceTable, outputs: TracedArtifact['outputs'] = []): TracedArtifact => {
  const builder = createScalarProgramBuilder();
  builder.slot(0);
  return {
    format: 'tau.parametric/0',
    producer: { kernel: 'synthetic', kernelVersion: '1' },
    capability: 'traced',
    table,
    structure: table.header.structure,
    slots: [{ name: 's', pointer: '/s', scale: 1, base: 0, level: 'exact', reason: 'lifted' }],
    structural: [],
    program: builder.build(),
    outputs,
    guards: [],
    checked: { base: { maxWordError: 0, words: outputs.length } },
  };
};
const changed = { '/s': 5 };

/** A half disc of radius 2 about a point of the plane `z = height`, in a frame at `origin` turned by `turn`. */
const halfDisc = (
  { origin, turn, height = 0 }: Readonly<{ origin: readonly [number, number]; turn: number; height?: number }>,
  radius = 2,
): Face => {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const to = (x: number, y: number): [number, number] => {
    const [dx, dy] = [x - origin[0], y - origin[1]];
    return [c * dx + s * dy, c * dy - s * dx];
  };
  const [centre, start, end] = [to(10, 4), to(10 + radius, 4), to(10 - radius, 4)];
  return {
    kind: faceKind.plane,
    surface: words([...origin, height, c, s, 0, -s, c, 0, 0, 0, 1]),
    box: [centre[0] - radius, centre[0] + radius, centre[1] - radius, centre[1] + radius],
    curves: [words([1, ...centre, radius, -turn, Math.PI, 0, 0], [0]), words([0, ...end, ...start, 0, 0, 0], [0])],
  };
};

describe('a plane', () => {
  const base = programOn(tableWith(halfDisc({ origin: [0, 0], turn: 0 })));

  it.each([
    ['shifted', { origin: [7, -3], turn: 0 }],
    ['turned', { origin: [0, 0], turn: 0.7 }],
    ['shifted and turned back', { origin: [-4, 9], turn: Math.PI }],
  ] as const)('is the same with its frame %s inside it', (_, place) => {
    expect(checkArrivedTable(base, changed, tableWith(halfDisc(place)))).toMatchObject({ outcome: 'agrees' });
    // The same frame around another outline is not.
    expect(checkArrivedTable(base, changed, tableWith(halfDisc(place, 2.001)))).toMatchObject({
      outcome: 'differs',
      demoted: ['/s'],
    });
  });

  it('differs when it moved along its normal, and allows two f32 steps far from the origin', () => {
    const at = (height: number): FaceTable => tableWith(halfDisc({ origin: [0, 0], turn: 0, height }));
    expect(checkArrivedTable(base, changed, at(2e-4)).outcome).toBe('differs');
    const far = programOn(at(3000));
    const step = 2 ** -12;
    expect(checkArrivedTable(far, changed, at(3000 + 2 * step))).toMatchObject({
      outcome: 'agrees',
      maxError: 2 * step,
    });
    expect(checkArrivedTable(far, changed, at(3000 + 3 * step)).outcome).toBe('differs');
  });
});

describe('a posed Bézier set', () => {
  /** One bilinear patch, `x` from `at` to `at + width`. */
  const patch = (at: number, width = 4): Face => ({
    kind: faceKind.bezierSet,
    surface: words(
      [
        [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0, 1, 0, 1, 0, 1],
        [at, 0, 0, 1, at + width, 0, 0, 1, at, 3, 1, 1, at + width, 3, 2, 1],
      ].flat(),
      [12, 13, 14, 15],
    ),
    box: [0, 1, 0, 1],
    curves: [],
  });
  const slid = programOn(tableWith(patch(0)), [{ reg: 0, instance: 0, component: 9 }]);

  it('is the same when the kernel moved its poles, and not when it moved them elsewhere', () => {
    expect(checkArrivedTable(slid, changed, tableWith(patch(5)))).toMatchObject({ outcome: 'agrees', maxError: 0 });
    expect(checkArrivedTable(slid, changed, tableWith(patch(5.001)))).toMatchObject({ demoted: ['/s'] });
    expect(checkArrivedTable(slid, changed, tableWith(patch(5, 4.001)))).toMatchObject({ demoted: ['/s'] });
  });

  it('is the same when the kernel moved the instance', () => {
    const moved = tableWith(patch(0), [1, 0, 0, 0, 1, 0, 0, 0, 1, 5, 0, 0]);
    expect(checkArrivedTable(slid, changed, moved)).toMatchObject({ outcome: 'agrees' });
  });
});
