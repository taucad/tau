/**
 * The compiled artifact is a pure function of its input: the same trace and table give the same bytes, run after run
 * and process after process. A golden hash catches iteration over an object-keyed `Set` or `Map`, an unstable sort or
 * any other order that leaks into the program, its outputs, guards or levels.
 */
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { liftInputOf, loadModel, loadTrace } from '#fixtures.test-support.js';
import { lift } from '#lift.js';

/** SHA-256 of the program's three arrays and of the outputs, guards, slots and `notLifted`. */
function hashOf(model: string): string {
  const { artifact } = lift(liftInputOf(loadModel(model), loadTrace(model)));
  const hash = createHash('sha256');
  for (const array of [artifact.program.ops, artifact.program.args, artifact.program.constants]) {
    hash.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
  }
  hash.update(JSON.stringify([artifact.outputs, artifact.guards, artifact.slots, artifact.notLifted]));
  return hash.digest('hex');
}

describe('determinism', () => {
  it.each([
    ['hollow-box', '6d71c1760ec22f08ce5d410e0338e1b7e17ef34dbeb31a2c7a00fe7622be8c18'],
    ['ibeam', '85b09990adcd47fa9140890bb9bb8b5fc97d5d9c0a3aff4a5179ceb50331c526'],
    ['drinking-glass', '826b2bf3bf78dd8ab4f16f21cf83abf0b5c2a2a3dce274e6e8bdf6a55a8820da'],
  ])('%s compiles to the same bytes', (model, expected) => {
    const first = hashOf(model);
    expect(hashOf(model)).toBe(first);
    expect(first).toBe(expected);
  });
});
