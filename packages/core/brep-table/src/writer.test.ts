import { describe, expect, it } from 'vitest';

import { faceFlag, faceKind, recordWords } from '#constants.js';
import { faceBoxesOf } from '#derived.js';
import type { FaceTablePartInput, PartShadows } from '#input.js';
import { normalizeFrames } from '#normalize.js';
import { evaluateSurface, readSurface } from '#surface.js';
import type { FaceSpec } from '#synthetic.test-support.js';
import { cubeIdsSkippingFace2, cubePart, partOf, sectionsOf, tableInput } from '#synthetic.test-support.js';
import { partWordsOf } from '#table.js';
import { readFaceTable } from '#validate.js';
import { floatOfBits } from '#words.js';
import { writeFaceTable } from '#writer.js';

const written = (parts: readonly FaceTablePartInput[]): Uint8Array<ArrayBuffer> => {
  const result = writeFaceTable(tableInput(parts));
  if (!result.ok) {
    throw new Error(result.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
  }
  return result.value;
};

const halfPi = Math.PI / 2;

/**
 * A half cylinder of radius 4 whose kernel frame is left-handed (`z = −(x × y)`), trimmed by three lines and an
 * arc that dips into the face, as OpenCascade hands over a face whose axis was mirrored.
 */
const leftHandedCylinder = (): FaceSpec => ({
  kind: faceKind.cylinder,
  surface: [1, 2, 3, 1, 0, 0, 0, 1, 0, 0, 0, -1, 4],
  flags: 0,
  box: [0, Math.PI, 0, 5],
  loops: [
    [
      { type: 'line', from: [0, 0], to: [Math.PI, 0] },
      { type: 'line', from: [Math.PI, 0], to: [Math.PI, 5] },
      {
        type: 'arc',
        centre: [halfPi, 5],
        radius: halfPi,
        start: 0,
        sweep: -Math.PI,
      },
      { type: 'line', from: [0, 5], to: [0, 0] },
    ],
  ],
});

/** The 64-bit shadows of sections whose float words are exact `f32` values. */
const shadowsOf = (sections: FaceTablePartInput['sections']): PartShadows => ({
  faces: Float64Array.from(sections.faces, floatOfBits),
  surfaces: Float64Array.from(sections.surfaces, floatOfBits),
  curves: Float64Array.from(sections.curves, floatOfBits),
  trimPoles: Float64Array.from(sections.trimPoles),
});

describe('writeFaceTable', () => {
  it('writes a table that validates strict, with derived boxes and bounds', () => {
    const bytes = written([cubePart()]);
    const read = readFaceTable(bytes, { strict: true });
    expect(read.ok).toBe(true);
    if (!read.ok) {
      return;
    }
    const { header } = read.value;
    expect(header.parts[0]!.bounds).toEqual([0, 0, 0, 10, 10, 10]);
    expect(header.bounds).toEqual([0, 0, 0, 10, 10, 10]);
    expect(header.parts[0]!.counts.faces).toBe(6);
    expect(header.ids.complete).toBe(true);
    const words = partWordsOf(read.value, 0);
    expect([...words.faceBoxes]).toEqual([...faceBoxesOf(words)]);
  });

  it('is deterministic', () => {
    expect(written([cubePart()])).toEqual(written([cubePart()]));
  });

  it('never serialises the host-only parameter maps, and normalizeFrames keeps them', () => {
    const parameterMaps = Uint8Array.of(0, 1, 2, 3, 0, 0);
    const mapped = { ...cubePart(), parameterMaps };
    expect(written([mapped])).toEqual(written([cubePart()]));
    expect(normalizeFrames(mapped).parameterMaps).toBe(parameterMaps);
  });

  it('marks ids incomplete when the mesh view skipped a face', () => {
    const bytes = written(
      [cubePart(undefined, undefined)].map((part) => ({
        ...part,
        ids: cubeIdsSkippingFace2(),
      })),
    );
    const read = readFaceTable(bytes, { strict: true });
    expect(read.ok && read.value.header.ids.complete).toBe(false);
  });

  it('refuses input that breaks a rule, with its code and no bytes', () => {
    const part = cubePart();
    const faces = Uint32Array.from(part.sections.faces);
    faces[recordWords.face + 2] = 99;
    const result = writeFaceTable(tableInput([{ ...part, sections: { ...part.sections, faces } }]));
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.issues.map((issue) => issue.code)).toContain('TABLE_FACE_RECORD_INVALID');
  });

  it.each([
    ['a sweep of 1e20', 0, 1e20],
    ['a start of 1e20', 1e20, 1],
  ])('bounds the box of an arc with %s before it validates the arc', (_name, start, sweep) => {
    const spec = leftHandedCylinder();
    const [line0, line1, , line3] = spec.loops[0]!;
    const arc = { type: 'arc', centre: [halfPi, 5], radius: halfPi, start, sweep } as const;
    const loops = [[line0!, line1!, arc, line3!]];
    const started = performance.now();
    const result = writeFaceTable(tableInput([partOf('half', sectionsOf([{ ...spec, loops }], []))]));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.ok).toBe(false);
  });

  it('refuses a left-handed frame that was not normalised', () => {
    const result = writeFaceTable(tableInput([partOf('half', sectionsOf([leftHandedCylinder()], []))]));
    expect(result.ok ? [] : result.issues.map((issue) => issue.code)).toContain('TABLE_FRAME_INVALID');
  });
});

describe('normalizeFrames (face-table-v1.md § 6)', () => {
  const sections = sectionsOf([leftHandedCylinder()], []);
  const part = partOf('half', sections, { shadows: shadowsOf(sections) });
  const normal = normalizeFrames(part);

  it('negates z, toggles reversed and maps the v box and every trim in v', () => {
    const { faces } = normal.sections;
    const float = (words: Uint32Array, word: number): number => floatOfBits(words[word]!);
    expect([9, 10, 11].map((word) => float(normal.sections.surfaces, word))).toEqual([-0, -0, 1]);
    expect(Math.floor(faces[4]! / faceFlag.reversed) % 2).toBe(1);
    expect([float(faces, 9), float(faces, 10)]).toEqual([-5, -0]);
    const curve = (index: number, word: number): number =>
      float(normal.sections.curves, index * recordWords.curve + word);
    // Line 1: (π, 0) → (π, 5) becomes (π, −0) → (π, −5).
    expect([curve(1, 1), curve(1, 2), curve(1, 3), curve(1, 4)]).toEqual([
      Math.fround(Math.PI),
      -0,
      Math.fround(Math.PI),
      -5,
    ]);
    // Arc: centre v, start angle and sweep negate.
    expect([curve(2, 2), curve(2, 4), curve(2, 5)]).toEqual([-5, -0, Math.fround(Math.PI)]);
  });

  it('keeps the 64-bit shadows in step and leaves its input unchanged', () => {
    expect(normal.shadows!.surfaces[11]).toBe(1);
    expect(normal.shadows!.faces[9]).toBe(-5);
    expect(normal.shadows!.curves[recordWords.curve * 2 + 5]).toBe(Math.fround(Math.PI));
    expect(floatOfBits(part.sections.surfaces[11]!)).toBe(-1);
    expect(part.shadows!.surfaces[11]).toBe(-1);
  });

  it('describes the same surface: the point at (u, −v) after equals the point at (u, v) before', () => {
    const read = readFaceTable(written([normal]), { strict: true });
    if (!read.ok) {
      throw new Error(read.issues.map((issue) => issue.code).join(', '));
    }
    const surface = readSurface(partWordsOf(read.value, 0), 0)!;
    for (const [u, v] of [
      [0, 0],
      [0.3, 1.2],
      [2, 4.5],
      [Math.PI, 5],
    ] as const) {
      const before = [1 + 4 * Math.cos(u), 2 + 4 * Math.sin(u), 3 - v];
      const after = evaluateSurface(surface, u, -v)!;
      for (const [axis, value] of after.entries()) {
        expect(value).toBeCloseTo(before[axis]!, 5);
      }
    }
  });

  it('turns the z of a plane without touching its parameters or reversed, and leaves right-handed frames alone', () => {
    const mirrored: FaceSpec = {
      kind: faceKind.plane,
      surface: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, -1],
      flags: 0,
      box: [0, 1, 0, 1],
      loops: [
        [
          { type: 'line', from: [0, 0], to: [1, 0] },
          { type: 'line', from: [1, 0], to: [0, 1] },
          { type: 'line', from: [0, 1], to: [0, 0] },
        ],
      ],
    };
    const plane = normalizeFrames(partOf('plane', sectionsOf([mirrored], [])));
    expect(floatOfBits(plane.sections.surfaces[11]!)).toBe(1);
    expect(plane.sections.faces[4]).toBe(0);
    const reversed = normalizeFrames(partOf('plane', sectionsOf([{ ...mirrored, flags: faceFlag.reversed }], [])));
    expect(floatOfBits(reversed.sections.surfaces[11]!)).toBe(1);
    expect(reversed.sections.faces[4]).toBe(faceFlag.reversed);
    expect([...plane.sections.curves]).toEqual([...sectionsOf([mirrored], []).curves]);
    const cube = cubePart();
    expect(normalizeFrames(cube).sections).toEqual(cube.sections);
  });
});
