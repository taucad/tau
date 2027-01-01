import { createScalarEvaluator, planPreview } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { applyOutputs } from '#apply.js';
import type { AppliedOutputs } from '#apply.js';
import { readParametricArtifact } from '#artifact-read.js';
import type { ArtifactOutput, TracedArtifact } from '#artifact.js';
import { tracedCubeInput } from '#artifact.test-support.js';
import { encodeParametricArtifact } from '#artifact-write.js';
import { boxViolations } from '#checks.test-support.js';
import { faceFlag, faceKind } from '#constants.js';
import {
  cubeFaces,
  cubePart,
  encode,
  greyMaterial,
  partOf,
  rotateZ,
  sectionsOf,
  tableInput,
} from '#synthetic.test-support.js';
import type { FaceSpec } from '#synthetic.test-support.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';

const tracedCube = (): TracedArtifact => {
  const read = readParametricArtifact(encodeParametricArtifact(tracedCubeInput()));
  if (!read.ok || read.value.capability !== 'traced') {
    throw new Error('the traced cube does not read');
  }
  return read.value;
};
const tableOf = (bytes: Uint8Array<ArrayBuffer>): FaceTable => {
  const read = readFaceTable(bytes);
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  return read.value;
};

/** What a presenter's own copy of the block holds after it wrote the ranges. */
const uploaded = (before: Uint32Array, { ranges }: AppliedOutputs): Uint32Array => {
  const copy = Uint32Array.from(before);
  for (const { start, words } of ranges) {
    copy.set(words, start);
  }
  return copy;
};

describe('applyOutputs', () => {
  it('writes a plan as f32 words and transforms, and its ranges bring a copy of the block up to date', () => {
    const { table, outputs, ...subject } = tracedCube();
    const before = Uint32Array.from(table.surfaceBlock);
    const plan = planPreview({ outputs, ...subject }, { '/width': 12.3 });
    if (plan.lane !== 'program') {
      throw new Error('the cube is inside its guards');
    }
    const applied = applyOutputs({ table, outputs, values: plan });

    expect(table.floats(0, 'faces')[8]).toBe(Math.fround(12.3));
    expect(table.floats(0, 'surfaces')[14]).toBe(Math.fround(12.3));
    expect(table.floats(-1, 'instances')[4 + 9]).toBe(Math.fround(12.3 - 10));
    expect(applied.faces).toEqual([
      [0, 0],
      [0, 1],
    ]);
    expect(applied.instances).toEqual([0]);
    expect(uploaded(before, applied)).toEqual(table.surfaceBlock);
    // Face 1 is the cap at z = 10: its box follows the word, rounded outward.
    const box = table.floats(0, 'faceBoxes').subarray(6, 12);
    expect(box[2]).toBeLessThanOrEqual(Math.fround(12.3));
    expect(box[5]).toBeGreaterThanOrEqual(Math.fround(12.3));
    expect(boxViolations(table).violations).toEqual([]);
  });

  it('gives the same table from registers as from a plan', () => {
    const byPlan = tracedCube();
    const byRegisters = tracedCube();
    const plan = planPreview(byPlan, { '/width': 7 });
    if (plan.lane !== 'program') {
      throw new Error('the cube is inside its guards');
    }
    applyOutputs({ table: byPlan.table, outputs: byPlan.outputs, values: plan });
    const { registers } = createScalarEvaluator({ program: byRegisters.program, slots: [7] });
    applyOutputs({ table: byRegisters.table, outputs: byRegisters.outputs, values: registers });
    expect(byRegisters.table.bytes).toEqual(byPlan.table.bytes);
  });

  it('answers nothing for a step that changes nothing, and takes words back with a parameter that returns', () => {
    const { table, outputs, program } = tracedCube();
    const evaluator = createScalarEvaluator({ program, slots: [10] });
    const base = Uint32Array.from(table.surfaceBlock);
    expect(applyOutputs({ table, outputs, values: evaluator.registers })).toEqual({
      ranges: [],
      faces: [],
      instances: [],
    });
    evaluator.evaluate([14]);
    applyOutputs({ table, outputs, values: evaluator.registers });
    expect(table.surfaceBlock).not.toEqual(base);
    evaluator.evaluate([10]);
    applyOutputs({ table, outputs, values: evaluator.registers });
    const words = (section: 'faces' | 'surfaces') => table.words(0, section);
    const original = tracedCube().table;
    expect(words('faces')).toEqual(original.words(0, 'faces'));
    expect(words('surfaces')).toEqual(original.words(0, 'surfaces'));
    expect(table.words(-1, 'instances')).toEqual(original.words(-1, 'instances'));
  });

  it('writes nothing when a value is not finite as an f32', () => {
    const { table, outputs, program } = tracedCube();
    const before = Uint8Array.from(table.bytes);
    for (const width of [Number.NaN, 1e39]) {
      const { registers } = createScalarEvaluator({ program, slots: [width] });
      expect(() => applyOutputs({ table, outputs, values: registers })).toThrow(/not a finite f32/);
    }
    expect(table.bytes).toEqual(before);
  });

  it('reads each value once, so what it checked is what it writes', () => {
    const { table, outputs, program } = tracedCube();
    const { registers } = createScalarEvaluator({ program, slots: [12] });
    const reads = new Map<number, number>();
    const once = new Proxy([...registers], {
      get(target, key) {
        const index = Number(String(key));
        if (Number.isInteger(index)) {
          reads.set(index, (reads.get(index) ?? 0) + 1);
        }
        return Reflect.get(target, key) as unknown;
      },
    });
    applyOutputs({ table, outputs, values: once });
    for (const [register, count] of reads) {
      expect(count).toBe(outputs.filter(({ reg }) => reg === register).length);
    }
  });

  it('refuses values and outputs that belong to another artifact', () => {
    const { table, outputs, program } = tracedCube();
    const { registers } = createScalarEvaluator({ program, slots: [10] });
    expect(() => applyOutputs({ table, outputs, values: registers.slice(0, 1) })).toThrow(/registers were given/);
    const plan = { lane: 'program', slots: new Float64Array(1), outputs: new Float64Array(2), moved: [] } as const;
    expect(() => applyOutputs({ table, outputs, values: plan })).toThrow(/plan holds 2 outputs/);
    const outside: ArtifactOutput[][] = [
      [{ reg: 0, part: 0, section: 'surfaces', word: 9999 }],
      [{ reg: 0, part: 4, section: 'faces', word: 8 }],
      [{ reg: 0, instance: 3, component: 0 }],
      [{ reg: 0, instance: 0, component: 12 }],
    ];
    for (const wrong of outside) {
      expect(() => applyOutputs({ table, outputs: wrong, values: registers })).toThrow(RangeError);
    }
  });

  it('names the face of a line, an arc and a pole, in the part that holds it', () => {
    const disc: FaceSpec = {
      kind: faceKind.plane,
      surface: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
      flags: 0,
      box: [-5, 5, -5, 5],
      loops: [[{ type: 'arc', centre: [0, 0], radius: 5, start: 0, sweep: 2 * Math.PI }]],
    };
    const lens: FaceSpec = {
      ...disc,
      box: [0, 4, -2, 0],
      loops: [
        [
          {
            type: 'bezier',
            poles: [
              [0, 0, 1],
              [2, -4, 1],
              [4, 0, 1],
            ],
          },
          { type: 'line', from: [4, 0], to: [0, 0] },
        ],
      ],
    };
    const table = tableOf(
      encode(tableInput([cubePart(), partOf('disc', sectionsOf([disc, lens], undefined), { closed: false })])),
    );
    // The disc's radius and box, then the lens' middle pole and the cube's face 3 line.
    const outputs: ArtifactOutput[] = [
      { reg: 1, part: 1, section: 'trimPoles', word: 4 },
      { reg: 0, part: 1, section: 'curves', word: 3 },
      { reg: 2, part: 0, section: 'curves', word: 3 * 4 * 8 + 3 },
    ];
    const applied = applyOutputs({ table, outputs, values: [6, -6, 11] });
    expect(applied.faces).toEqual([
      [0, 3],
      [1, 0],
      [1, 1],
    ]);
    expect(table.floats(1, 'loopBoxes')[1]).toBeGreaterThanOrEqual(6);
    expect(table.floats(1, 'faceBoxes')[6 + 1]).toBeLessThanOrEqual(-3);
    expect(boxViolations(table).violations).toEqual([]);
  });

  it('moves the box of an offset face with its base', () => {
    const base: FaceSpec = {
      kind: faceKind.cylinder,
      surface: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 10],
      flags: faceFlag.untrimmed,
      box: [0, 2 * Math.PI, 0, 5],
      loops: [],
    };
    const floats = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0]);
    const offset: FaceSpec = { ...base, kind: faceKind.offsetOf, surface: new Uint32Array(floats.buffer) };
    const table = tableOf(
      encode(tableInput([partOf('shell', sectionsOf([base, offset], undefined), { closed: false })])),
    );
    const applied = applyOutputs({
      table,
      outputs: [{ reg: 0, part: 0, section: 'surfaces', word: 12 }],
      values: [20],
    });
    expect(applied.faces).toEqual([
      [0, 0],
      [0, 1],
    ]);
    expect(table.floats(0, 'faceBoxes')[3]).toBeGreaterThanOrEqual(20);
    expect(table.floats(0, 'faceBoxes')[6 + 3]).toBeGreaterThanOrEqual(22);
  });

  it('writes only the posed instance of a part placed twice, and no face', () => {
    const table = tableOf(
      encode({
        ...tableInput([cubePart()]),
        instances: [
          { part: 0, transform: rotateZ(0, [0, 0, 0]) },
          { part: 0, transform: rotateZ(0, [20, 0, 0]) },
        ],
        materials: [greyMaterial],
      }),
    );
    const before = Uint32Array.from(table.surfaceBlock);
    const applied = applyOutputs({ table, outputs: [{ reg: 0, instance: 1, component: 10 }], values: [3] });
    expect(applied).toMatchObject({ faces: [], instances: [1] });
    expect(applied.ranges.map(({ words }) => words.length)).toEqual([1]);
    expect(uploaded(before, applied)).toEqual(table.surfaceBlock);
  });

  it('keeps far words in separate, ascending ranges', () => {
    const table = tableOf(encode(tableInput([cubePart()])));
    const outputs: ArtifactOutput[] = cubeFaces().map((_, face) => ({
      reg: 0,
      part: 0,
      section: 'faces',
      word: face * 16 + 7,
    }));
    const { ranges } = applyOutputs({ table, outputs, values: [-1] });
    // Six face words 16 apart; the boxes that follow the last one join its range.
    expect(ranges).toHaveLength(6);
    for (const [index, { start }] of ranges.entries()) {
      const previous = ranges[index - 1];
      expect(start).toBeGreaterThan(previous ? previous.start + previous.words.length : -1);
    }
  });

  it('takes no kernel plan, and no anchors plan: a demoted parameter has the outputs that failed its check', () => {
    const { table, outputs, ...subject } = tracedCube();
    const before = Uint8Array.from(table.bytes);
    const kernel = planPreview({ outputs, ...subject }, { '/width': 0 });
    expect(kernel.lane).toBe('kernel');
    // @ts-expect-error -- a kernel plan has no outputs: it is not a step of the program.
    expect(() => applyOutputs({ table, outputs, values: kernel })).toThrow(RangeError);
    const slots = subject.slots.map((slot) => ({ ...slot, level: 'first-order', reason: 'check-failed' }) as const);
    const anchors = planPreview({ outputs, ...subject, slots }, { '/width': 12 });
    if (anchors.lane !== 'anchors') {
      throw new Error('the cube is inside its guards');
    }
    // @ts-expect-error -- an anchors plan promises no picture.
    expect(() => applyOutputs({ table, outputs, values: anchors })).toThrow(/anchors lane is not drawn/);
    expect(table.bytes).toEqual(before);
  });

  describe('a step it cannot draw', () => {
    const frame = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    const tube: FaceSpec = {
      kind: faceKind.cylinder,
      surface: [...frame, 10],
      flags: faceFlag.untrimmed,
      box: [0, 2 * Math.PI, 0, 5],
      loops: [],
    };
    const inner: FaceSpec = {
      ...tube,
      kind: faceKind.offsetOf,
      surface: new Uint32Array(Float32Array.from([...frame, 0, -2, 0, 0]).buffer),
    };
    const disc: FaceSpec = {
      kind: faceKind.plane,
      surface: frame,
      flags: 0,
      box: [-5, 5, -5, 5],
      loops: [[{ type: 'arc', centre: [0, 0], radius: 5, start: 0, sweep: 2 * Math.PI }]],
    };
    const shell = (): FaceTable =>
      tableOf(encode(tableInput([partOf('shell', sectionsOf([tube, inner, disc], undefined), { closed: false })])));
    /** The cylinder's origin and radius, then the disc's radius. */
    const outputs: ArtifactOutput[] = [
      { reg: 0, part: 0, section: 'surfaces', word: 0 },
      { reg: 1, part: 0, section: 'surfaces', word: 12 },
      { reg: 2, part: 0, section: 'curves', word: 3 },
    ];

    it.each([
      ['a radius of 0', [1, 0, 5], /not positive/],
      ['a negative radius', [1, -5, 5], /not positive/],
      ['a radius that rounds to 0', [1, 1e-60, 5], /not positive/],
      ['an arc of radius 0', [1, 10, 0], /not positive/],
      ['an offset past the axis', [1, 1.5, 5], /not positive/],
      ['a box past f32', [3e38, 3e38, 5], /not finite/],
    ] as const)('refuses %s and leaves every word as it was', (_, values, message) => {
      const table = shell();
      const before = Uint8Array.from(table.bytes);
      expect(() => applyOutputs({ table, outputs, values })).toThrow(message);
      expect(() => applyOutputs({ table, outputs, values })).toThrow(RangeError);
      expect(table.bytes).toEqual(before);
      // The next step is whole.
      expect(applyOutputs({ table, outputs, values: [1, 12, 6] }).faces).toHaveLength(3);
      expect(boxViolations(table).violations).toEqual([]);
    });

    it('ends on an angle too large to step from, with a box that holds the whole turn', () => {
      const table = shell();
      const angles: ArtifactOutput[] = [7, 8].map((word) => ({ reg: 0, part: 0, section: 'faces', word }));
      applyOutputs({ table, outputs: angles, values: [1e17] });
      const box = table.floats(0, 'faceBoxes');
      expect(box[0]).toBeLessThanOrEqual(-10);
      expect(box[4]).toBeGreaterThanOrEqual(10);
    });
  });
});
