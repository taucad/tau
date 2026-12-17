import { Mesh } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createFieldFrameClock, hasFieldTimestamps } from '#graphics/three/materials/field-frame-timing.js';

/** A renderer as the clock reads it: a backend with a queue, and optionally the timestamp feature. */
const fakeRenderer = (timestamps: ReadonlyMap<string, number> | undefined) => {
  const backend = {
    trackTimestamp: false,
    device: { queue: { onSubmittedWorkDone: vi.fn(async () => undefined) } },
    timestampQueryPool: { render: { timestamps } },
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Three's backend method name.
    getTimestampUID: (context: { id: number }) => `r:${String(context.id)}:f1`,
  };
  return {
    backend,
    hasFeature: (name: string) => timestamps !== undefined && name === 'timestamp-query',
    resolveTimestampsAsync: vi.fn(async () => 9),
    _currentRenderContext: { id: 0 },
  };
};

/** Draw the mesh once in the renderer's current pass, as Three's render loop calls the hook. */
const march = (mesh: Mesh, renderer: ReturnType<typeof fakeRenderer>, passId: number): void => {
  renderer._currentRenderContext = { id: passId };
  // @ts-expect-error -- the hook's scene, camera, geometry, material and group are not read.
  mesh.onBeforeRender(renderer);
};

describe('field frame clock', () => {
  it('should time each pass that marched with timestamps, and restore the renderer and mesh', async () => {
    const renderer = fakeRenderer(
      new Map([
        ['r:1:f1', 4],
        ['r:2:f1', 1.5],
      ]),
    );
    const mesh = new Mesh();
    const hook = mesh.onBeforeRender;
    expect(hasFieldTimestamps(renderer)).toBe(true);
    const clock = createFieldFrameClock(renderer, mesh);
    expect(renderer.backend.trackTimestamp).toBe(true);

    march(mesh, renderer, 1);
    clock.setPass('emphasis');
    march(mesh, renderer, 2);
    march(mesh, renderer, 2);
    expect(await clock.measure()).toEqual({
      method: 'timestamp-query',
      frameMilliseconds: 9,
      traceMilliseconds: 5.5,
      marches: 3,
      passes: [
        { label: 'scene', milliseconds: 4, marches: 1 },
        { label: 'emphasis', milliseconds: 1.5, marches: 2 },
      ],
    });
    // The next frame starts from no marches.
    const next = await clock.measure();
    expect(next?.marches).toBe(0);

    clock.dispose();
    expect(renderer.backend.trackTimestamp).toBe(false);
    expect(mesh.onBeforeRender).toBe(hook);
  });

  it('should fall back to the submitted-work envelope without timestamp queries', async () => {
    const renderer = fakeRenderer(undefined);
    const mesh = new Mesh();
    const clock = createFieldFrameClock(renderer, mesh);
    expect(clock.method).toBe('submitted-work-done');
    expect(renderer.backend.trackTimestamp).toBe(false);
    march(mesh, renderer, 1);

    const timing = await clock.measure();
    expect(timing).toMatchObject({ method: 'submitted-work-done', marches: 1 });
    expect(timing?.traceMilliseconds).toBe(timing?.frameMilliseconds);
    expect(renderer.backend.device.queue.onSubmittedWorkDone).toHaveBeenCalledOnce();
    expect(renderer.resolveTimestampsAsync).not.toHaveBeenCalled();
    clock.dispose();
    expect(await clock.measure()).toBeUndefined();
  });
});
