import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import * as root from '@taucad/brep-table-core';
import { openValidatedFaceTable } from '@taucad/brep-table-core/validated';

import { readGzippedTable } from '#checks.test-support.js';
import type { SectionName } from '#constants.js';

const read = readGzippedTable(join(import.meta.dirname, '../fixtures/tables/hollow-box.tft1.gz'));
/** What crosses a thread boundary, and comes out of a structured clone. */
const { header, bodyOffset } = structuredClone({ header: read.header, bodyOffset: read.bodyOffset });

describe('openValidatedFaceTable', () => {
  it('should open the table the reader read, over the bytes it is given', () => {
    const bytes = new Uint8Array(read.bytes);
    const opened = openValidatedFaceTable({ bytes, header, bodyOffset });
    expect(opened.bytes).toBe(bytes);
    expect(opened.header).toEqual(read.header);
    expect(opened.surfaceBlock).toEqual(read.surfaceBlock);
    expect(opened.surfaceBlock.buffer).toBe(bytes.buffer);
    expect(opened.linesBlock).toEqual(read.linesBlock);
    for (const { name, part } of read.header.sections) {
      expect(opened.words(part, name)).toEqual(read.words(part, name));
      expect(opened.floats(part, name)).toEqual(read.floats(part, name));
    }
    expect(opened.words(0, 'absent' as SectionName)).toHaveLength(0);
  });

  it('should be out of the package root, whose readers all validate', () => {
    expect(Object.keys(root)).not.toContain('openValidatedFaceTable');
  });
});
