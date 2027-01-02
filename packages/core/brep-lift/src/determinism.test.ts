/**
 * The compiled artifact is a pure function of its input: the same trace and table give the same bytes, run after run
 * and process after process. A golden hash catches iteration over an object-keyed `Set` or `Map`, an unstable sort or
 * any other order that leaks into the program, its outputs, guards or levels.
 */
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { liftInputOf, loadModel, loadTrace } from '#fixtures.test-support.js';
import { lift } from '#lift.js';

/** SHA-256 of the program's three arrays and of the outputs, guards, names, slots and `notLifted`. */
function hashOf(model: string): string {
  const { artifact } = lift(liftInputOf(loadModel(model), loadTrace(model)));
  const hash = createHash('sha256');
  for (const array of [artifact.program.ops, artifact.program.args, artifact.program.constants]) {
    hash.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
  }
  hash.update(JSON.stringify([artifact.outputs, artifact.guards, artifact.names, artifact.slots, artifact.notLifted]));
  return hash.digest('hex');
}

describe('determinism', () => {
  it.each([
    ['hollow-box', 'bad36da0e542d2f1ce7e5d69d74f81deb7877ea3fc1f948d81d2b091feddfd50'],
    ['ibeam', '8c80b65b52b1a77ed5f8e2f4f18d5890dde35b72293706789f78ad5524d6e5a3'],
    ['drinking-glass', '54f17c4746bd88a3b3b37fef4bf77037ac3656f3ce90b83c06b4e1d0f1ba8ea8'],
  ])('%s compiles to the same bytes', (model, expected) => {
    const first = hashOf(model);
    expect(hashOf(model)).toBe(first);
    expect(first).toBe(expected);
  });
});
