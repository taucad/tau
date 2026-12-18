import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  boxViolations,
  compareRays,
  readCompactRays,
  readGzippedTable,
  recomputedBoxViolations,
} from '#checks.test-support.js';
import { recordWords } from '#constants.js';
import { recomputeDerived } from '#derived.js';
import { validateFaceTable } from '#validate.js';

/**
 * Two small version 1 fixtures re-encoded from the built `TFT0` bench tables (face-table-v1.md § 15), and 64 kernel
 * rays each, cast once against OpenCascade through the plugin's replicad build and stored. The larger fixtures stay in
 * the research store (see `brain-fixtures.test.ts`, opt-in with `BREP_TABLE_FIXTURES`).
 */
const fixtures = join(import.meta.dirname, 'fixtures');
const names = ['hollow-box', 'drinking-glass'] as const;

describe.each(names)('%s', (name) => {
  const table = readGzippedTable(join(fixtures, 'tables', `${name}.tft1.gz`));

  it('validates plain and strict', () => {
    expect(validateFaceTable(table)).toEqual([]);
    expect(validateFaceTable(table, { strict: true })).toEqual([]);
  });

  it('agrees with the stored kernel section-query hits within 0.01 mm', () => {
    const { structure, rays } = readCompactRays(join(fixtures, 'rays', `${name}.json`));
    expect(structure).toBe(table.header.structure);
    const result = compareRays(table, rays, 0.01);
    expect(result.rays).toBe(64);
    expect(result.disagreements).toBe(0);
    expect(result.faceMismatches).toBe(0);
    expect(result.hits).toBeGreaterThan(40);
    expect(result.worst).toBeLessThan(1e-3);
  });

  it('has face boxes that contain sampled surface points', () => {
    const { violations, sampled } = boxViolations(table);
    expect(sampled).toBeGreaterThan(table.header.parts[0]!.counts.faces * 10);
    expect(violations).toEqual([]);
  });

  it('has recomputed face boxes that contain sampled surface points (AR9)', () => {
    const copy = readGzippedTable(join(fixtures, 'tables', `${name}.tft1.gz`));
    const { violations, sampled } = recomputedBoxViolations(copy, 12);
    expect(sampled).toBeGreaterThan(copy.header.parts[0]!.counts.faces * 20);
    expect(violations).toEqual([]);
    expect(validateFaceTable(copy, { strict: true })).toEqual([]);
  });

  it('recomputes the boxes of a face after a float write', () => {
    const copy = readGzippedTable(join(fixtures, 'tables', `${name}.tft1.gz`));
    const faces = copy.words(0, 'faces');
    const surfaces = copy.floats(0, 'surfaces');
    const face = Array.from({ length: faces.length / recordWords.face }, (_, index) => index).find(
      (index) => faces[index * recordWords.face]! <= 4,
    )!;
    const offset = faces[face * recordWords.face + 1]!;
    const boxes = copy.floats(0, 'faceBoxes');
    const before = [...boxes.subarray(face * 6, face * 6 + 6)];
    // Move the face's frame origin 5 mm along x: a program output, then the host's derived recompute (T5).
    surfaces[offset] = surfaces[offset]! + 5;
    expect(validateFaceTable(copy, { strict: true }).map((issue) => issue.code)).toContain('TABLE_DERIVED_INVALID');
    recomputeDerived(copy, [[0, face]]);
    expect(boxes[face * 6]).toBeCloseTo(before[0]! + 5, 3);
    expect(boxes[face * 6 + 3]).toBeCloseTo(before[3]! + 5, 3);
    expect(validateFaceTable(copy, { strict: true })).toEqual([]);
  });
});
