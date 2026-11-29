import { afterEach, describe, expect, it } from 'vitest';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { graphicsMachine } from '#machines/graphics.machine.js';

type GraphicsActor = Actor<typeof graphicsMachine>;

const actors: GraphicsActor[] = [];

afterEach(() => {
  for (const actor of actors.splice(0)) {
    actor.stop();
  }
});

describe('graphics model first frame (STO-25 E0)', () => {
  it('should emit the model first frame with the time the mesh submitted it', () => {
    const actor = createActor(
      graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
      { input: {} },
    ).start();
    actors.push(actor);
    const heard: number[] = [];
    actor.on('modelFramePresented', ({ at }) => heard.push(at));

    actor.send({ type: 'gltfFirstFrame', at: 1234.5 });

    expect(heard).toEqual([1234.5]);
  });
});
