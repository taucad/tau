import { describe, expect, it } from 'vitest';
import { FieldGroundCasters } from '#graphics/three/ground/field-ground-casters.js';
import type { FieldGroundCaster, GroundCaster } from '#graphics/three/ground/ground-caster.js';

const caster = (triangles: number): GroundCaster => ({
  positions: new Float32Array(9 * triangles),
  indices: new Uint32Array(3 * triangles),
  triangles,
});

/** A field whose revision the test sets, and whose traces resolve when the test says. */
const createSource = () => {
  const state = { revision: 0, traced: [] as number[] };
  const pending: Array<() => void> = [];
  const source: FieldGroundCaster = {
    revision: () => state.revision,
    trace: async () => {
      state.traced.push(state.revision);
      const triangles = state.revision + 1;
      return new Promise<GroundCaster>((resolve) => {
        pending.push(() => {
          resolve(caster(triangles));
        });
      });
    },
    bounds: () => ({ min: [0, 0, 0], max: [1, 1, 1] }),
    drawKeyTile: () => undefined,
  };
  const flush = async (): Promise<void> => {
    for (const resolve of pending.splice(0)) {
      resolve();
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  };
  return { state, source, flush };
};

describe('FieldGroundCasters', () => {
  it('should trace a field once its revision holds, and not again for frames that change nothing', async () => {
    const { state, source, flush } = createSource();
    const casters = new FieldGroundCasters();
    casters.reset([source]);
    let settled = 0;
    const frame = (): boolean =>
      casters.update(
        async (each) => each.trace(undefined, { across: [1, 0, 0], along: [0, 1, 0], up: [0, 0, 1] }),
        () => {
          settled += 1;
        },
      );

    expect(frame()).toBe(true);
    expect(casters.isReady).toBe(false);
    expect(frame()).toBe(false);
    expect(state.traced).toEqual([0]);
    await flush();
    expect(settled).toBe(1);
    expect(casters.takeChange()).toBe(true);
    expect(casters.takeChange()).toBe(false);
    expect(casters.casters()).toHaveLength(1);

    // Camera-only frames: the revision holds, so no further trace.
    for (let index = 0; index < 100; index++) {
      expect(frame()).toBe(false);
    }
    expect(casters.traces).toBe(1);
  });

  it('should keep the last caster through a drag, and trace where the drag stopped', async () => {
    const { state, source, flush } = createSource();
    const casters = new FieldGroundCasters();
    casters.reset([source]);
    const frame = (): boolean =>
      casters.update(
        async (each) => each.trace(undefined, { across: [1, 0, 0], along: [0, 1, 0], up: [0, 0, 1] }),
        () => undefined,
      );
    frame();
    frame();
    await flush();
    casters.takeChange();

    for (let write = 1; write <= 30; write++) {
      state.revision = write;
      expect(frame()).toBe(true);
    }
    expect(casters.traces).toBe(1);
    expect(casters.takeChange()).toBe(false);
    expect(casters.casters()[0]!.triangles).toBe(1);

    // The drag stopped: the next frame sees the revision hold and traces it.
    expect(frame()).toBe(false);
    expect(state.traced).toEqual([0, 30]);
    await flush();
    expect(casters.takeChange()).toBe(true);
    expect(casters.casters()[0]!.triangles).toBe(31);
  });

  it('should drop a trace that lands after a reset', async () => {
    const { source, flush } = createSource();
    const casters = new FieldGroundCasters();
    casters.reset([source]);
    const frame = (): boolean =>
      casters.update(
        async (each) => each.trace(undefined, groundZ),
        () => undefined,
      );
    frame();
    frame();
    casters.reset([]);
    await flush();
    expect(casters.takeChange()).toBe(false);
    expect(casters.size).toBe(0);
  });
});

const groundZ = { across: [1, 0, 0], along: [0, 1, 0], up: [0, 0, 1] } as const;
