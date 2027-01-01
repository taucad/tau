// @vitest-environment node
/**
 * Holds `cubeRings` to the Lean model `specs/lean/CubeRings.lean` for each of the 256 cubes that there are, so what is
 * proved of the model is so of the code. `openrscad:formal:lean` regenerates the golden with the oracle and fails on a
 * stale one, so this test needs no Lean. `FORMAL_UPDATE=1` rewrites the trace.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { cubeRings } from '#field/cube-rings.js';

const corpusDirectory = fileURLToPath(new URL('../../specs/lean/corpus/', import.meta.url));
const cubes = Array.from({ length: 256 }, (_, inside) => inside);

describe('cube rings differential (Lean goldens)', () => {
  it('regenerates the committed corpus', () => {
    const trace = `${cubes.map((inside) => `C ${inside}`).join('\n')}\n`;
    if (process.env['FORMAL_UPDATE'] === '1') {
      writeFileSync(`${corpusDirectory}base.trace`, trace);
    }
    expect(trace).toBe(readFileSync(`${corpusDirectory}base.trace`, 'utf8'));
  });

  it('makes the rings of the model in every cube', () => {
    const lines = cubes.map((inside) =>
      [
        `C ${inside}`,
        ...cubeRings(inside).map(({ edges, isCentred }) => `${isCentred ? 'C' : 'F'} ${edges.join(',')}`),
      ].join(' '),
    );
    expect(lines).toEqual(readFileSync(`${corpusDirectory}base.expected`, 'utf8').trimEnd().split('\n'));
  });
});
