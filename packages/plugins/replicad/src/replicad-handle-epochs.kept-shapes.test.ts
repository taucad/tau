// @vitest-environment node
/* oxlint-disable eslint/no-await-in-loop -- builds run in order: each one replaces the last. */
/**
 * A session keeps shapes from earlier builds. A later build must get from them what a new session makes, so no
 * operation may change the shapes it is given: OpenCascade raises tolerances on its input in place by default.
 */
import { describe, expect, it } from 'vitest';
import { closeClientsAfterEachTest, renderTimeout, session } from '#replicad-handle-epochs.test-utils.js';

closeClientsAfterEachTest();

/** The boss's side is at x = -14.4. At `width` 28.8002 the plate's side is 0.0001 mm outside it. */
const nearlyFlushBoss = `
  import { drawRectangle } from 'replicad';
  export const defaultParams = { width: 43.1 };
  export default function main(p = defaultParams) {
    const plate = drawRectangle(p.width, 44.5).sketchOnPlane('XY', 0).extrude(23.3);
    const boss = drawRectangle(7.4, 12.6).sketchOnPlane('XY', 23.3).extrude(8.5).translate([-10.7, 1.6, 0]);
    return plate.fuse(boss).fillet(0.45, (e) => e.inDirection('X').inPlane('XY', 23.3));
  }
`;

describe('replicad build epochs', () => {
  it(
    'should build from a kept shape what a new session builds',
    async () => {
      const kept = session(nearlyFlushBoss);
      // The first build touches the kept boss; the fourth and fifth would see it changed.
      for (const width of [28.8002, 28.8012, 29.5, 28.8001, 28.8003]) {
        const reused = await kept.build({ width });
        const anew = session(nearlyFlushBoss);
        const expected = await anew.build({ width });
        await anew.close();
        expect(reused, `width ${width}`).toBe(expected);
      }
    },
    renderTimeout,
  );
});
