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
    ['hollow-box', 'f3d045c36ff9d7fd72abd016e61a3eaebdd4f5d998b19b3cc33c83c151da80d7'],
    ['ibeam', 'f42bcb8fe05a4b3aebbeffd80c40cae84d9b0d3ec45aed8065c429f7271ab2ea'],
    ['drinking-glass', '05596a7e9ee320492724ba1474d98dd96bab5c4d600e6be0478896fc5cb15276'],
  ])('%s compiles to the same bytes', (model, expected) => {
    const first = hashOf(model);
    expect(hashOf(model)).toBe(first);
    expect(first).toBe(expected);
  });
});
