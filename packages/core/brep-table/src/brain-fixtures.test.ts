import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { compareRays, readGzippedTable, readKernelRays, recomputedBoxViolations } from '#checks.test-support.js';
import { validateFaceTable } from '#validate.js';

/**
 * The full version 1 fixture set (the 14 bench models re-encoded from `TFT0`) lives in the research store, not in this
 * package. Opt in with `BREP_TABLE_FIXTURES=<dir>`: every `<id>.tft1.gz` there must validate strict and keep sampled
 * surface points inside its recomputed face boxes, and where `<dir>/rays/<id>.rays.json` exists, the reference
 * intersector must agree with the stored kernel section-query hits within 0.01 mm.
 */
const directory = process.env['BREP_TABLE_FIXTURES'];
const ids = directory
  ? readdirSync(directory)
      .filter((name) => name.endsWith('.tft1.gz'))
      .map((name) => name.slice(0, -'.tft1.gz'.length))
      .toSorted()
  : [];

describe.skipIf(!directory)('research-store fixtures (BREP_TABLE_FIXTURES)', () => {
  it('finds fixtures', () => {
    expect(ids.length).toBeGreaterThan(0);
  });

  describe.each(ids)('%s', (id) => {
    const path = join(directory!, `${id}.tft1.gz`);

    it('validates plain and strict', () => {
      const table = readGzippedTable(path);
      expect(validateFaceTable(table)).toEqual([]);
      expect(validateFaceTable(table, { strict: true })).toEqual([]);
    });

    it('has recomputed face boxes that contain sampled surface points', () => {
      const table = readGzippedTable(path);
      const { violations, sampled } = recomputedBoxViolations(table);
      expect(sampled).toBeGreaterThan(0);
      expect(violations.slice(0, 5)).toEqual([]);
    });

    const rays = join(directory!, 'rays', `${id}.rays.json`);
    it.runIf(existsSync(rays))('agrees with the stored kernel section-query hits within 0.01 mm', () => {
      const table = readGzippedTable(path);
      const stored = readKernelRays(rays);
      expect(stored.structure).toBe(table.header.structure);
      const result = compareRays(table, stored.rays, 0.01);
      expect(result.disagreements).toBe(0);
    });
  });
});
