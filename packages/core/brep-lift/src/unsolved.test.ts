/**
 * A vertex the topology cannot solve (`method: 'none'`: a near-tangent or degenerate vertex) keeps the line and arc
 * trims that end there. Their words are then not outputs, so no slot may stay `exact` (parametric-v0.md § 3: `lifted`
 * means every word in the cone is a program output), though every surface is still right at the base (`at-base`). The stored models solve every vertex, so the topology pass is
 * wrapped here to leave the first vertex of each part unsolved.
 */
import { describe, expect, it, vi } from 'vitest';

import { liftInputOf, loadModel, loadTrace } from '#fixtures.test-support.js';
import { lift } from '#lift.js';
import type * as Topology from '#topology.js';

vi.mock('#topology.js', async (importOriginal) => {
  const original = await importOriginal<typeof Topology>();
  return {
    ...original,
    *readTopology(...args: Parameters<typeof original.readTopology>) {
      const topology = yield* original.readTopology(...args);
      topology.vertices[0]!.method = 'none';
      return topology;
    },
  };
});

describe('an unsolved vertex', () => {
  it.each(['hollow-box', 'ibeam', 'drinking-glass'])('%s: keeps its trims and demotes every slot', (model) => {
    const result = lift(liftInputOf(loadModel(model), loadTrace(model)));
    expect(result.statistics.unsolved).toBe(1);
    expect(result.statistics.curvesKept).toBeGreaterThan(0);
    expect(result.artifact.notLifted['no-rule']).toBeGreaterThan(0);
    for (const slot of result.artifact.slots) {
      expect(slot, slot.name).toMatchObject({
        level: 'first-order',
        reason: 'at-base',
      });
    }
  });
});
