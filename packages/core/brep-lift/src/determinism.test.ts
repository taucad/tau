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
    ['hollow-box', 'edd9272544536a9e8b73b7f166adb53819b0d0c280c66b9f0af53207c9897d2e'],
    ['ibeam', '0afd7274fa7e261f9c7598f4716e7ba727bcefabc86318c399a69900995fb9f9'],
    ['drinking-glass', '9ec9e340b65096ec8d080684bfc18651d0cae23cf8b512dfd76fcf36a0f79b64'],
  ])('%s compiles to the same bytes', (model, expected) => {
    const first = hashOf(model);
    expect(hashOf(model)).toBe(first);
    expect(first).toBe(expected);
  });
});
