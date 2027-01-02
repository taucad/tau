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

/** A table of one part of these faces, placed once; only the first may have curves. */
const tableOfFaces = (list: readonly Face[], transform: Transform = identityTransform): FaceTable => {
  const [{ curves }] = list as [Face];
  let record = 0;
  const faces = list.flatMap(({ kind, surface, box, curves: own }, face) => {
    const loops = own.length > 0 ? 1 : 0;
    const head = [
      kind,
      record,
      face > 0 && curves.length > 0 ? 1 : 0,
      loops,
      loops > 0 ? 0 : faceFlag.untrimmed,
      face,
      0,
    ];
    record += surface.length;
    return [...words([...head, ...box, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5])];
  });
  const part: FaceTablePartInput = {
    name: 'face',
    componentId: 'face',
    selector: '#face',
    closed: false,
    material: 0,
    tolerance: { surfaceFit: 0, trimApproximation: 0 },
    sections: {
      faces: Uint32Array.from(faces),
      surfaces: Uint32Array.from(list.flatMap(({ surface }) => [...surface])),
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

/** A table of one face, placed once. */
const tableWith = (face: Face, transform?: Transform): FaceTable => tableOfFaces([face], transform);

/** A program of one slot, `/s` (base 0), that writes `outputs` from it and promises every other word holds still. */
const programOn = (table: FaceTable, outputs: TracedArtifact['outputs'] = []): TracedArtifact => {
  const builder = createScalarProgramBuilder();
  // Register 0 is `s`, 1 the constant, and 2 is `s + 1`.
  builder.emit('add', [builder.slot(0), builder.constant(1)]);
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
    names: [],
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

/** A program that draws these values at these words of the table's only part, whatever `/s` is. */
const drawing = (
  table: FaceTable,
  values: Readonly<Partial<Record<'surfaces' | 'curves', Readonly<Record<number, number>>>>>,
): TracedArtifact => {
  const builder = createScalarProgramBuilder();
  builder.slot(0);
  const outputs = (['surfaces', 'curves'] as const).flatMap((section) =>
    Object.entries(values[section] ?? {}).map(
      ([word, value]) => ({ reg: builder.constant(value), part: 0, section, word: Number(word) }) as const,
    ),
  );
  return { ...programOn(table, outputs), program: builder.build() };
};

describe("a plane's in-plane axes", () => {
  /** An untrimmed rectangle in a frame turned by `turn`. */
  const sheet = (turn: number, box: readonly number[]): FaceTable => {
    const [c, s] = [Math.round(Math.cos(turn)), Math.round(Math.sin(turn))];
    return tableWith({ kind: faceKind.plane, surface: words([0, 0, 0, c, s, 0, -s, c, 0, 0, 0, 1]), box, curves: [] });
  };

  it.each([
    ['y turned round', 6, [0, -1, 0]],
    ['y of half its length', 6, [0, 0.5, 0]],
    ['y out of the plane', 6, [0, 1, 1e-3]],
    ['x out of the plane', 3, [1, 0, 1e-3]],
    ['x and y askew', 6, [1e-3, 1, 0]],
  ] as const)('differ with %s', (_, first, axis) => {
    for (const table of [tableWith(halfDisc({ origin: [0, 0], turn: 0 })), sheet(0, [0, 4, 0, 3])]) {
      const wrong = drawing(table, {
        surfaces: { [first]: axis[0], [first + 1]: axis[1], [first + 2]: axis[2] },
      });
      expect(checkArrivedTable(wrong, changed, table)).toMatchObject({ outcome: 'differs', demoted: ['/s'] });
    }
  });

  it('are the same turned round where the trims turned round with them', () => {
    const table = tableWith(halfDisc({ origin: [0, 0], turn: 0 }));
    const curves = { 2: -4, 5: -Math.PI, 10: -4, 12: -4 };
    const mirrored = drawing(table, { surfaces: { 7: -1 }, curves });
    expect(checkArrivedTable(mirrored, changed, table).outcome).toBe('agrees');
    const other = drawing(table, { surfaces: { 7: -1 }, curves: { ...curves, 5: Math.PI } });
    expect(checkArrivedTable(other, changed, table).outcome).toBe('differs');
  });

  it('are compared by the region of a face with no trims', () => {
    const base = programOn(sheet(0, [0, 4, 0, 3]));
    expect(checkArrivedTable(base, changed, sheet(Math.PI / 2, [0, 4, 0, 3])).outcome).toBe('differs');
    expect(checkArrivedTable(base, changed, sheet(Math.PI / 2, [0, 3, -4, 0])).outcome).toBe('agrees');
    expect(checkArrivedTable(base, changed, sheet(Math.PI, [-4, 0, -3, 0])).outcome).toBe('agrees');
    // A strip thinner than the tolerance: its corners fall on two of the other's, whose other two are far away.
    const strip = programOn(sheet(0, [0, 1, 0, 1e-5]));
    expect(checkArrivedTable(strip, changed, sheet(Math.PI / 2, [0, 10, -1, 0])).outcome).toBe('differs');
  });

  it('allow the rounding of two f32 frames of one plane at 5 m', () => {
    let seed = 7;
    const random = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31 - 0.5;
    };
    const unit = (v: readonly number[]): number[] => v.map((x) => x / Math.hypot(...v));
    const cross = (p: readonly number[], q: readonly number[]): number[] =>
      [0, 1, 2].map((i) => p[(i + 1) % 3]! * q[(i + 2) % 3]! - p[(i + 2) % 3]! * q[(i + 1) % 3]!);
    const sized = (surface: readonly number[], box: readonly number[]): FaceTable =>
      tableWith({ kind: faceKind.plane, surface: words(surface), box, curves: [] });
    for (let round = 0; round < 200; round++) {
      const z = unit([random(), random(), random()]);
      const x = unit(cross(z, [random(), random(), random()]));
      const y = cross(z, x);
      const [du, dv] = [5000 * random(), 5000 * random()];
      const origin = [5000 * random(), 5000 * random(), 5000 * random()];
      const moved = origin.map((value, i) => value + du * x[i]! + dv * y[i]!);
      const here = sized([...origin, ...x, ...y, ...z], [0, 2500, 0, 2500]);
      const there = sized([...moved, ...x, ...y, ...z], [-du, 2500 - du, -dv, 2500 - dv]);
      expect(checkArrivedTable(programOn(here), changed, there).outcome).toBe('agrees');
      // A quarter turn inside the plane.
      const turned = sized([...moved, ...y, ...x.map((value) => -value), ...z], [-dv, 2500 - dv, du - 2500, du]);
      expect(checkArrivedTable(programOn(here), changed, turned).outcome).toBe('agrees');
    }
  });
});

describe('a cylinder', () => {
  /** A quarter of a cylinder of radius 3 from `low` to `low + 5` along its axis, trimmed by four lines. */
  const quarter = (origin: number, low: number, side = 0): FaceTable => {
    const [u, high] = [Math.PI / 2, low + 5];
    const line = (...ends: readonly number[]): Uint32Array => words([0, ...ends, 0, 0, 0], [0]);
    return tableWith({
      kind: faceKind.cylinder,
      surface: words([side, 0, origin, 1, 0, 0, 0, 1, 0, 0, 0, 1, 3]),
      box: [0, u, low, high],
      curves: [line(0, low, u, low), line(u, low, u, high), line(u, high, 0, high), line(0, high, 0, low)],
    });
  };
  const base = programOn(quarter(0, 0));

  it('is the same with its origin slid along its axis and its trims slid back', () => {
    expect(checkArrivedTable(base, changed, quarter(2, -2))).toMatchObject({ outcome: 'agrees', demoted: [] });
    expect(checkArrivedTable(base, changed, quarter(-7, 7))).toMatchObject({ outcome: 'agrees', demoted: [] });
  });

  it('differs slid without its trims, by another length, or off its axis', () => {
    for (const other of [quarter(2, 0), quarter(2, -2.001), quarter(0, 0, 0.001), quarter(2, -2, 0.001)]) {
      expect(checkArrivedTable(base, changed, other)).toMatchObject({ outcome: 'differs', demoted: ['/s'] });
    }
  });

  const turn = (low: number, high: number): FaceTable =>
    tableWith({
      kind: faceKind.cylinder,
      surface: words([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 3]),
      box: [low, high, 0, 5],
      curves: [],
    });

  it('keeps how far it goes round, and may start a whole turn away', () => {
    const half = Math.PI;
    expect(checkArrivedTable(programOn(turn(0, 2 * half)), changed, turn(0, 1e-7)).outcome).toBe('differs');
    expect(checkArrivedTable(programOn(turn(0, half)), changed, turn(0, 3 * half)).outcome).toBe('differs');
    expect(checkArrivedTable(programOn(turn(0, half)), changed, turn(2 * half, 3 * half)).outcome).toBe('agrees');
    expect(checkArrivedTable(programOn(turn(0, half)), changed, turn(-2 * half, -half)).outcome).toBe('agrees');
  });
});

describe('an offset face', () => {
  /** A base plane with its frame at `x`, from 0 to 10 in the world, and a face 2 above it from `low` to `low + 10`. */
  const pair = (x: number, low: number): FaceTable => {
    const frame = [x, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    return tableOfFaces([
      { kind: faceKind.plane, surface: words(frame), box: [-x, 10 - x, 0, 5], curves: [] },
      {
        kind: faceKind.offsetOf,
        surface: words([...frame, 0, 2, 0, 0], [12, 14, 15]),
        box: [low, low + 10, 0, 5],
        curves: [],
      },
    ]);
  };

  it('is trimmed in the frame of its base', () => {
    const base = programOn(pair(0, 0));
    expect(checkArrivedTable(base, changed, pair(5, -5)).outcome).toBe('agrees');
    expect(checkArrivedTable(base, changed, pair(5, 0)).outcome).toBe('differs');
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

describe('a rational Bézier set', () => {
  /** A bilinear patch of weight 0.01, `x` from 0 to `width`. */
  const light = (width: number, weight = 0.01): Face => ({
    kind: faceKind.bezierSet,
    surface: words(
      [
        [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1, 1, 0, 1, 0, 1],
        [0, 0, 0, weight, width * weight, 0, 0, weight],
        [0, 3 * weight, weight, weight, width * weight, 3 * weight, 2 * weight, weight],
      ].flat(),
      [12, 13, 14, 15],
    ),
    box: [0, 1, 0, 1],
    curves: [],
  });

  it('is compared by where its poles are, not by their numerators', () => {
    const slid = programOn(tableWith(light(4)), [{ reg: 0, instance: 0, component: 9 }]);
    for (const [artifact, place] of [
      [programOn(tableWith(light(4))), identityTransform],
      [slid, [1, 0, 0, 0, 1, 0, 0, 0, 1, 5, 0, 0]],
    ] as const) {
      expect(checkArrivedTable(artifact, changed, tableWith(light(4), place)).outcome).toBe('agrees');
      expect(checkArrivedTable(artifact, changed, tableWith(light(4.001), place)).outcome).toBe('differs');
    }
  });
});

describe('a scaled instance', () => {
  const scaled = (scale: number): Transform => [scale, 0, 0, 0, scale, 0, 0, 0, scale, 0, 0, 0];
  const frame = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
  const sphere = (radius: number): Face => ({
    kind: faceKind.sphere,
    surface: words([...frame, radius]),
    box: [0, 2 * Math.PI, -Math.PI / 2, Math.PI / 2],
    curves: [],
  });
  /** A cylinder of radius 1 as a meridian. */
  const tube = (size: number): Face => ({
    kind: faceKind.revgen,
    surface: words([...frame, 1, 1, 0, 0, size, 0, 1, size, size, 1], [12, 13, 15]),
    box: [0, 2 * Math.PI, 0, 1],
    curves: [],
  });
  // `s + 1` is 6 where the drag ends.
  const growing = [0, 4, 8].map((component) => ({ reg: 2, instance: 0, component }) as const);

  it('is the same with the scale in its records, a meridian included', () => {
    for (const shape of [sphere, tube]) {
      const artifact = programOn(tableWith(shape(1)), growing);
      expect(checkArrivedTable(artifact, changed, tableWith(shape(6)))).toMatchObject({ outcome: 'agrees' });
      expect(checkArrivedTable(artifact, changed, tableWith(shape(6.001))).outcome).toBe('differs');
    }
  });

  it('is compared at the size it is drawn, the same scale on both sides', () => {
    const artifact = programOn(tableWith(sphere(1), scaled(1000)));
    expect(checkArrivedTable(artifact, changed, tableWith(sphere(1), scaled(1000))).outcome).toBe('agrees');
    // 0.05 mm of a sphere of 1 m.
    expect(checkArrivedTable(artifact, changed, tableWith(sphere(1.00005), scaled(1000))).outcome).toBe('differs');
    const tall: Transform = [1, 0, 0, 0, 1000, 0, 0, 0, 1, 0, 0, 0];
    const stretched = programOn(tableWith(sphere(1), tall));
    expect(checkArrivedTable(stretched, changed, tableWith(sphere(1), tall)).outcome).toBe('agrees');
    expect(checkArrivedTable(stretched, changed, tableWith(sphere(1.00005), tall)).outcome).toBe('differs');
  });

  it('differs with an arc on a cylinder, whose height scales and whose angle does not', () => {
    const drum = (size: number, radius = 1): Face => ({
      kind: faceKind.cylinder,
      surface: words([...frame, size]),
      box: [0, 2 * Math.PI, -size, size],
      curves: [words([1, Math.PI, 0, radius, 0, 2 * Math.PI, 0, 0], [0])],
    });
    const artifact = programOn(tableWith(drum(1)), growing);
    expect(checkArrivedTable(artifact, { '/s': 1 }, tableWith(drum(2))).outcome).toBe('differs');
  });

  it('blames the scale with the radius when either may be wrong', () => {
    const base = programOn(tableWith(sphere(1)), growing);
    const builder = createScalarProgramBuilder();
    const scale = builder.emit('add', [builder.slot(0), builder.constant(1)]);
    const radius = builder.emit('add', [builder.slot(1), builder.constant(1)]);
    const artifact: TracedArtifact = {
      ...base,
      slots: [base.slots[0]!, { ...base.slots[0]!, name: 'r', pointer: '/r' }],
      program: builder.build(),
      outputs: [
        ...growing.map((output) => ({ ...output, reg: scale })),
        { reg: radius, part: 0, section: 'surfaces', word: 12 },
      ],
    };
    const check = checkArrivedTable(artifact, { '/s': 1, '/r': 1 }, tableWith(sphere(2), scaled(3)));
    expect(check).toMatchObject({ outcome: 'differs', demoted: ['/s', '/r'] });
  });
});

describe('a program that writes only some words', () => {
  const firstOrder = (table: FaceTable, outputs: TracedArtifact['outputs']): TracedArtifact => {
    const artifact = programOn(table, outputs);
    return { ...artifact, slots: [{ ...artifact.slots[0]!, level: 'first-order', reason: 'no-rule' }] };
  };
  const tube = (radius: number, x = 0): Face => ({
    kind: faceKind.cylinder,
    surface: words([x, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, radius]),
    box: [0, 2 * Math.PI, 0, 5],
    curves: [],
  });

  it('answers for a radius, whether or not the kernel moved the frame it did not write', () => {
    const artifact = firstOrder(tableWith(tube(1)), [{ reg: 2, part: 0, section: 'surfaces', word: 12 }]);
    for (const x of [0, 3]) {
      expect(checkArrivedTable(artifact, changed, tableWith(tube(6, x))).outcome).toBe('agrees');
      expect(checkArrivedTable(artifact, changed, tableWith(tube(5, x)))).toMatchObject({
        outcome: 'differs',
        demoted: ['/s'],
      });
    }
  });

  it('answers for a side of its box whose other side the kernel moved', () => {
    const artifact = firstOrder(tableWith(tube(1)), [{ reg: 2, part: 0, section: 'faces', word: 10 }]);
    const upTo = (u: number, v: number): FaceTable => tableWith({ ...tube(1), box: [0, u, 0, v] });
    expect(checkArrivedTable(artifact, changed, upTo(3, 6)).outcome).toBe('agrees');
    expect(checkArrivedTable(artifact, changed, upTo(3, 7))).toMatchObject({ outcome: 'differs', demoted: ['/s'] });
  });

  it('answers for a translation whose rotation it did not write', () => {
    const artifact = firstOrder(tableWith(tube(1)), [{ reg: 0, instance: 0, component: 9 }]);
    const at = (x: number): Transform => [1, 0, 0, 0, 1, 0, 0, 0, 1, x, 0, 0];
    expect(checkArrivedTable(artifact, changed, tableWith(tube(1), at(5))).outcome).toBe('agrees');
    expect(checkArrivedTable(artifact, changed, tableWith(tube(1), at(4))).outcome).toBe('differs');
    // The kernel turned the part, which this program does not promise.
    const turned: Transform = [0, 1, 0, -1, 0, 0, 0, 0, 1, 4, 0, 0];
    expect(checkArrivedTable(artifact, changed, tableWith(tube(1), turned)).outcome).toBe('agrees');
  });
});

describe('a change of two parameters, one already demoted', () => {
  const frame = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
  /** A half disc in its plane and a sphere of this radius. */
  const scene = (radius: number, disc = halfDisc({ origin: [0, 0], turn: 0 })): FaceTable =>
    tableOfFaces([
      disc,
      {
        kind: faceKind.sphere,
        surface: words([...frame, radius]),
        box: [0, 2 * Math.PI, -Math.PI / 2, Math.PI / 2],
        curves: [],
      },
    ]);
  /** The word after the plane's frame and the sphere's. */
  const sphereRadius = 24;
  type Written = Readonly<{ section: 'faces' | 'surfaces' | 'curves'; word: number; value: number }>;

  /** `/x`, demoted by an earlier check, and `/r` write these values where the drag ends, `s = r = 1`. */
  const program = (table: FaceTable, x: readonly Written[], r: readonly Written[]): TracedArtifact => {
    const builder = createScalarProgramBuilder();
    const outputs = [x, r].flatMap((list, slot) =>
      list.map(({ value, ...at }) => ({
        reg: builder.emit('mul', [builder.slot(slot), builder.constant(value)]),
        part: 0,
        ...at,
      })),
    );
    const artifact = programOn(table, outputs);
    const [slot] = artifact.slots as [TracedArtifact['slots'][number]];
    return {
      ...artifact,
      slots: [
        { ...slot, name: 'x', pointer: '/x', level: 'first-order', reason: 'check-failed' },
        { ...slot, name: 'r', pointer: '/r' },
      ],
      program: builder.build(),
    };
  };
  const both = { '/x': 1, '/r': 1 };
  // `/x` slides the plane's frame by 3 and leaves the trims, which the kernel did not.
  const slides: Written = { section: 'surfaces', word: 0, value: 3 };

  it('blames the other for a radius of another face', () => {
    const artifact = program(scene(1), [slides], [{ section: 'surfaces', word: sphereRadius, value: 2 }]);
    expect(checkArrivedTable(artifact, both, scene(2.5))).toMatchObject({ outcome: 'differs', demoted: ['/r'] });
    expect(checkArrivedTable(artifact, both, scene(2))).toMatchObject({ outcome: 'no-claim', demoted: [] });
  });

  it('does not blame the other for trims that differ with the frame they are in', () => {
    // The box's right side, as the kernel has it.
    const side = program(scene(1), [slides], [{ section: 'faces', word: 8, value: 12 }]);
    expect(checkArrivedTable(side, both, scene(1))).toMatchObject({ outcome: 'no-claim', demoted: [] });
    // `/x` turns the frame, and `/r` writes the arc's start as the kernel has it.
    const [c, s] = [Math.cos(0.7), Math.sin(0.7)];
    const turns = [c, s, 0, -s, c].map((value, at): Written => ({ section: 'surfaces', word: 3 + at, value }));
    const start = 0.4;
    const disc = halfDisc({ origin: [0, 0], turn: -start });
    const arc = program(scene(1, disc), turns, [{ section: 'curves', word: 4, value: start }]);
    expect(checkArrivedTable(arc, both, scene(1, disc))).toMatchObject({ outcome: 'no-claim', demoted: [] });
  });
});

describe('faces listed another way', () => {
  const sheet = (height: number): Face => ({
    kind: faceKind.plane,
    surface: words([0, 0, height, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    box: [0, 4, 0, 3],
    curves: [],
  });
  const tube = (radius: number): Face => ({
    kind: faceKind.cylinder,
    surface: words([9, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, radius]),
    box: [-Math.PI, Math.PI, 0, 5],
    curves: [],
  });
  const base = programOn(tableOfFaces([sheet(0), sheet(5), tube(2)]));

  it.each([
    ['of one structure', [sheet(5), sheet(0), tube(2)]],
    ['of another structure', [tube(2), sheet(0), sheet(5)]],
  ] as const)('should agree in tables %s', (_, faces) => {
    expect(checkArrivedTable(base, changed, tableOfFaces(faces))).toMatchObject({
      outcome: 'agrees',
      relisted: true,
      demoted: [],
    });
  });

  it.each([
    ['a radius is another', [tube(2.001), sheet(0), sheet(5)]],
    ['a plane is elsewhere', [sheet(5.001), sheet(0), tube(2)]],
    ['a face is missing', [tube(2), sheet(0)]],
    ['a face is there twice', [tube(2), sheet(0), sheet(0)]],
  ] as const)('should differ, never make no claim, where %s', (_, faces) => {
    expect(checkArrivedTable(base, changed, tableOfFaces(faces))).toMatchObject({
      outcome: 'differs',
      relisted: false,
      demoted: ['/s'],
    });
  });

  /** Part of a tube, from angle `from` to `to` about its axis, in a frame turned by `turn`. */
  const turnedTube = (turn: number, from = -Math.PI, to = Math.PI): Face => {
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    return {
      ...tube(2),
      surface: words([9, 0, 0, c, s, 0, -s, c, 0, 0, 0, 1, 2]),
      box: [from - turn, to - turn, 0, 5],
    };
  };

  it('should agree where a table of the same structure cuts a tube open at another angle', () => {
    const arrived = tableOfFaces([sheet(0), sheet(5), { ...turnedTube(Math.PI), box: tube(2).box }]);
    expect(arrived.header.structure).toBe(base.table.header.structure);
    expect(checkArrivedTable(base, changed, arrived)).toMatchObject({ outcome: 'agrees', relisted: true });
  });

  it('should say how near a program that failed was to its guards, in lengths alone', () => {
    const wrong = tableOfFaces([sheet(0), sheet(5.001), tube(2)]);
    const near = { source: 'topology', margin: 1e-4, slots: [0] } as const;
    const differenceWith = (guards: TracedArtifact['guards']) =>
      checkArrivedTable({ ...base, guards }, changed, wrong).difference;
    const value = changed['/s'];
    // Register 0 is the parameter and 2 one more; a residual and a script's value are no lengths.
    const others = [
      { reg: 0, source: 'solve', margin: 0, slots: [0] },
      { reg: 0, source: 'script', margin: 0, slots: [0] },
    ] as const;
    expect(differenceWith([...others, { ...near, reg: 2 }])!.guardDistance).toBeCloseTo(value + 1 - 1e-4, 9);
    expect(
      differenceWith([
        { ...near, reg: 2 },
        { ...near, reg: 0, source: 'rule' },
      ]),
    ).toEqual({
      guardDistance: value - 1e-4,
      approximatedTrims: false,
    });
    expect(differenceWith(others)).toEqual({ guardDistance: Number.POSITIVE_INFINITY, approximatedTrims: false });
    expect(checkArrivedTable(base, changed, base.table).difference).toBeUndefined();
  });

  it('should agree where another structure cuts a tube open at another angle, and not where it is another part of it', () => {
    const cut = { ...turnedTube(2.5), box: tube(2).box };
    expect(checkArrivedTable(base, changed, tableOfFaces([cut, sheet(0), sheet(5)])).outcome).toBe('agrees');
    const half = programOn(tableOfFaces([sheet(0), sheet(5), turnedTube(0, 0, 3)]));
    const compareWith = (face: Face) => checkArrivedTable(half, changed, tableOfFaces([face, sheet(0), sheet(5)]));
    expect(compareWith(turnedTube(2.5, 0, 3)).outcome).toBe('agrees');
    expect(compareWith(turnedTube(2.5, 0.01, 3.01)).outcome).toBe('differs');
    expect(compareWith(turnedTube(0, 0.01, 3.01)).outcome).toBe('differs');
    // An axis that leaves the plane across the tube is no turn.
    const table = tableOfFaces([sheet(0), sheet(5), tube(2)]);
    const askew = drawing(table, { surfaces: { 29: 1e-3 } });
    expect(checkArrivedTable(askew, changed, tableOfFaces([cut, sheet(0), sheet(5)])).outcome).toBe('differs');
  });

  it('should hold a freeform face to the tolerance of its poles, where its instance puts them', () => {
    /** A bilinear patch with a corner at `x`. */
    const patch = (x: number): Face => ({
      kind: faceKind.bezierSet,
      surface: words(
        [
          [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0, 1, 0, 1, 0, 1],
          [x, 0, 0, 1, 4, 0, 0, 1, 0, 3, 1, 1, 4, 3, 2, 1],
        ].flat(),
        [12, 13, 14, 15],
      ),
      box: [0, 1, 0, 1],
      curves: [],
    });
    const slid = programOn(tableOfFaces([tube(2), patch(0)]), [{ reg: 0, instance: 0, component: 9 }]);
    const compareAt = (x: number) =>
      checkArrivedTable(slid, changed, tableOfFaces([patch(x), tube(2)], [1, 0, 0, 0, 1, 0, 0, 0, 1, 5, 0, 0]));
    expect(compareAt(0)).toMatchObject({ outcome: 'agrees', relisted: true });
    expect(compareAt(5e-5)).toMatchObject({ outcome: 'agrees', relisted: true });
    expect(compareAt(1e-3).outcome).toBe('differs');
  });

  it('should pair an offset face by the frame of its base', () => {
    const plane = (x: number): Face => ({ ...sheet(0), surface: words([x, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]) });
    const offset = (base: number, distance: number, box: readonly number[]): Face => ({
      kind: faceKind.offsetOf,
      surface: words([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, base, distance, 0, 0], [12, 14, 15]),
      box,
      curves: [],
    });
    const drawn = programOn(tableOfFaces([plane(0), offset(0, 2, [0, 4, 0, 3])]));
    const compareWith = (distance: number, box: readonly number[]) =>
      checkArrivedTable(drawn, changed, tableOfFaces([offset(1, distance, box), { ...plane(5), box: [-5, -1, 0, 3] }]))
        .outcome;
    expect(compareWith(2, [-5, -1, 0, 3])).toBe('agrees');
    expect(compareWith(2, [0, 4, 0, 3])).toBe('differs');
    expect(compareWith(2.001, [-5, -1, 0, 3])).toBe('differs');
  });

  it('should make no claim about the faces of a first-order parameter', () => {
    const [slot] = base.slots;
    const partial: TracedArtifact = { ...base, slots: [{ ...slot!, level: 'first-order' }] };
    expect(checkArrivedTable(partial, changed, tableOfFaces([tube(2), sheet(0), sheet(5)])).outcome).toBe('no-claim');
  });
});
