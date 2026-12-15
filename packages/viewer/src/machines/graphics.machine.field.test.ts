import { afterEach, describe, expect, it } from 'vitest';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import type { KnownArtifact } from '@taucad/runtime';
import { graphicsMachine, selectPresentedGeometryKey } from '#machines/graphics.machine.js';

type GraphicsActor = Actor<typeof graphicsMachine>;

const actors: GraphicsActor[] = [];

afterEach(() => {
  for (const actor of actors.splice(0)) {
    actor.stop();
  }
});

const start = (): GraphicsActor => {
  const actor = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: {} },
  ).start();
  actors.push(actor);
  return actor;
};

const field = { mimeType: 'model/vnd.tau.field+json', content: '{}' } as unknown as KnownArtifact;
const svg = { mimeType: 'image/svg+xml', content: '<svg />' } as unknown as KnownArtifact;

describe('graphics presented field key', () => {
  it('should keep the field on screen as the presented geometry until the field mesh reports the next one', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'first', sourceFile: 'model.wgsl' });
    // Nothing is on screen yet: the bounds hook measures the artifact's key, and finds an empty scene until it draws.
    expect(selectPresentedGeometryKey(actor.getSnapshot())).toBe('first');
    actor.send({ type: 'fieldPresented', key: 'first' });

    actor.send({ type: 'updateArtifact', artifact: field, hash: 'second', sourceFile: 'model.wgsl' });
    // The new module compiles behind the previous field, whose bounds stay the presented ones.
    expect(selectPresentedGeometryKey(actor.getSnapshot())).toBe('first');

    actor.send({ type: 'fieldPresented', key: 'second' });
    expect(selectPresentedGeometryKey(actor.getSnapshot())).toBe('second');
  });

  it('should forget the presented field when another kind of artifact or none replaces it', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'first', sourceFile: 'model.wgsl' });
    actor.send({ type: 'fieldPresented', key: 'first' });
    actor.send({ type: 'updateArtifact', artifact: svg, hash: 'drawing', sourceFile: 'drawing.svg' });
    expect(selectPresentedGeometryKey(actor.getSnapshot())).toBe('drawing');

    actor.send({ type: 'fieldPresented', key: 'first' });
    expect(selectPresentedGeometryKey(actor.getSnapshot())).toBe('drawing');

    actor.send({ type: 'updateArtifact', artifact: field, hash: 'second', sourceFile: 'model.wgsl' });
    actor.send({ type: 'fieldPresented', key: 'second' });
    actor.send({ type: 'clearArtifact' });
    expect(actor.getSnapshot().context.fieldPresentedKey).toBeUndefined();
  });
});
