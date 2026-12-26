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
    ['hollow-box', 'a5d39e13ddadfc047b8d3db8003edea9b34b759104c77724d52cfd9fc5698cb2'],
    ['ibeam', 'fa5188b584bea0a25d840ea8cafe6a0cf8a91a9c919957fe2122d348c12a11ab'],
    ['drinking-glass', 'e9b6b83e76c76b72f71a0fa8886b3e7a1026a507089ca205a932860f452d321e'],
  ])('%s compiles to the same bytes', (model, expected) => {
    const first = hashOf(model);
    expect(hashOf(model)).toBe(first);
    expect(first).toBe(expected);
  });
});
