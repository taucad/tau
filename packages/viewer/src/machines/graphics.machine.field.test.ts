/* eslint-disable @typescript-eslint/naming-convention -- WGSL slot names (`m_radius`) are snake_case. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor, InputFrom } from 'xstate';
import type { Mechanism } from '@taucad/kinematics';
import type { KnownArtifact } from '@taucad/runtime';
import { selectFieldClockStatus, selectFieldClockValue } from '#machines/field-clock.machine.js';
import {
  graphicsMachine,
  selectFieldPreview,
  selectMeasuredGeometryKey,
  selectPresentedGeometryKey,
} from '#machines/graphics.machine.js';
import {
  deriveModelInteractionUnitId,
  getModelInteractionUnitState,
  modelInteractionMachine,
} from '#machines/model-interaction.machine.js';
import { getKinematicsUnitState } from '#machines/kinematics.machine.js';
import { poseQuiet } from '#machines/pose-observer.js';
import { createFieldComponentManifest } from '#graphics/metadata/field-component-manifest.js';

type GraphicsActor = Actor<typeof graphicsMachine>;

const actors: GraphicsActor[] = [];

afterEach(() => {
  for (const actor of actors.splice(0)) {
    actor.stop();
  }
});

const start = (input: InputFrom<typeof graphicsMachine> = {}): GraphicsActor => {
  const actor = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input },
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

const table = { mimeType: 'model/vnd.tau.brep-table', content: new Uint8Array(4) } as unknown as KnownArtifact;

describe('graphics presented BRep table key', () => {
  const presentation = (actor: GraphicsActor) => {
    const { requestedRevision, presentedRevision } = actor.getSnapshot().context.gltfPresentation;
    return { key: selectPresentedGeometryKey(actor.getSnapshot()), isCurrent: presentedRevision === requestedRevision };
  };

  it('should keep the table on screen as the presented geometry until the table mesh reports the next one', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'first', sourceFile: 'model.ts' });
    expect(presentation(actor)).toEqual({ key: 'first', isCurrent: true });
    actor.send({ type: 'brepTablePresented', key: 'first' });

    actor.send({ type: 'updateArtifact', artifact: table, hash: 'second', sourceFile: 'model.ts' });
    expect(presentation(actor)).toEqual({ key: 'first', isCurrent: false });
    actor.send({ type: 'brepTablePresented', key: 'second' });
    expect(presentation(actor)).toEqual({ key: 'second', isCurrent: true });

    // The same table sent again loads nothing, so nothing reports it.
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'second', sourceFile: 'model.ts' });
    expect(presentation(actor)).toEqual({ key: 'second', isCurrent: true });
  });

  it('should keep a report that comes before the artifact, and forget it when another kind or none replaces it', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: svg, hash: 'drawing', sourceFile: 'drawing.svg' });
    actor.send({ type: 'brepTablePresented', key: 'first' });
    expect(presentation(actor)).toEqual({ key: 'drawing', isCurrent: true });
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'first', sourceFile: 'model.ts' });
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'second', sourceFile: 'model.ts' });
    expect(presentation(actor)).toEqual({ key: 'first', isCurrent: false });

    actor.send({ type: 'updateArtifact', artifact: svg, hash: 'drawing', sourceFile: 'drawing.svg' });
    expect(presentation(actor)).toEqual({ key: 'drawing', isCurrent: true });
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'third', sourceFile: 'model.ts' });
    expect(presentation(actor)).toEqual({ key: 'third', isCurrent: true });
    actor.send({ type: 'brepTablePresented', key: 'third' });
    actor.send({ type: 'clearArtifact' });
    expect(actor.getSnapshot().context.brepTablePresentedKey).toBeUndefined();
  });

  it('should measure a parameter preview under a key of its own, until the values are a build again', () => {
    const actor = start();
    const measured = (): string => selectMeasuredGeometryKey(actor.getSnapshot());
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'first', sourceFile: 'model.ts' });
    actor.send({ type: 'brepTablePresented', key: 'first' });
    expect(measured()).toBe('first');
    actor.send({ type: 'brepTablePreviewChanged', isPreviewing: true });
    expect(measured()).toBe('first:preview');
    expect(selectPresentedGeometryKey(actor.getSnapshot())).toBe('first');
    // The build that ends the drag is on its way: the preview is still what is on screen.
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'second', sourceFile: 'model.ts' });
    expect(measured()).toBe('first:preview');
    actor.send({ type: 'brepTablePreviewChanged', isPreviewing: false });
    actor.send({ type: 'brepTablePresented', key: 'second' });
    expect(measured()).toBe('second');

    actor.send({ type: 'brepTablePreviewChanged', isPreviewing: true });
    actor.send({ type: 'updateArtifact', artifact: svg, hash: 'drawing', sourceFile: 'drawing.svg' });
    expect(measured()).toBe('drawing');
  });
});

describe('graphics field unit', () => {
  it('should load the field as a one-part unit whose part can be hovered and selected', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'first', sourceFile: 'model.wgsl' });
    const manifest = createFieldComponentManifest({ id: 'plate', name: 'Plate' }, { sourceFile: 'model.wgsl' });
    actor.send({ type: 'fieldPresented', key: 'first', unitId: 'source:model.wgsl', manifest });

    const { context } = actor.getSnapshot();
    expect(context.modelInteractionUnitId).toBe('source:model.wgsl');
    expect(context.presentedManifest?.nodesById['plate']?.kind).toBe('part');
    actor.send({ type: 'toggleModelComponentSelection', unitId: 'source:model.wgsl', componentId: 'plate' });
    actor.send({ type: 'setHoveredModelComponent', unitId: 'source:model.wgsl', componentId: 'plate' });
    const unit = getModelInteractionUnitState(context.modelInteractionRef.getSnapshot().context, 'source:model.wgsl');
    expect(unit.manifest?.rootId).toBe('root');
    expect(unit.selectedComponentIds).toEqual(['plate']);
    expect(unit.hoveredComponentId).toBe('plate');
  });

  it('should keep the part selected and focused across a new rendering of the same model, not of another', () => {
    const actor = start();
    const unitOf = (unitId: string) =>
      getModelInteractionUnitState(actor.getSnapshot().context.modelInteractionRef.getSnapshot().context, unitId);
    const manifest = createFieldComponentManifest({ id: 'plate', name: 'Plate' }, { sourceFile: 'model.wgsl' });
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'first', sourceFile: 'model.wgsl' });
    actor.send({ type: 'fieldPresented', key: 'first', unitId: 'source:model.wgsl', manifest });
    actor.send({ type: 'toggleModelComponentSelection', unitId: 'source:model.wgsl', componentId: 'plate' });
    actor.send({ type: 'focusModelComponent', unitId: 'source:model.wgsl', componentId: 'plate' });
    expect(unitOf('source:model.wgsl').focusedComponentId).toBe('plate');

    // A parameter commit: the same file, a new hash.
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'second', sourceFile: 'model.wgsl' });
    expect(unitOf('source:model.wgsl').selectedComponentIds).toEqual(['plate']);
    expect(unitOf('source:model.wgsl').focusedComponentId).toBe('plate');
    expect(actor.getSnapshot().context.presentedManifest).toBe(manifest);
    actor.send({ type: 'fieldPresented', key: 'second', unitId: 'source:model.wgsl', manifest });
    expect(unitOf('source:model.wgsl').selectedComponentIds).toEqual(['plate']);

    actor.send({ type: 'updateArtifact', artifact: field, hash: 'other', sourceFile: 'other.wgsl' });
    expect(unitOf('source:model.wgsl').selectedComponentIds).toEqual([]);
    expect(unitOf('source:model.wgsl').focusedComponentId).toBeUndefined();
    expect(actor.getSnapshot().context.presentedManifest).toBeUndefined();
  });
});

describe('graphics table unit', () => {
  const unitId = deriveModelInteractionUnitId({ sourceFile: 'model.ts' });
  // One part of the table and of the same build's glTF: they carry one id.
  const manifestOf = (geometryHash: string) =>
    createFieldComponentManifest({ id: 'plate', name: 'Plate' }, { sourceFile: 'model.ts', geometryHash });
  const unitIn = (actor: ReturnType<typeof start>) =>
    getModelInteractionUnitState(actor.getSnapshot().context.modelInteractionRef.getSnapshot().context, unitId);

  it('should keep the selection when the view changes between the table and the mesh of one file, and drop it for another file', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'table', sourceFile: 'model.ts' });
    actor.send({ type: 'brepTablePresented', key: 'table', unitId, manifest: manifestOf('table') });
    expect(actor.getSnapshot().context.modelInteractionUnitId).toBe(unitId);
    actor.send({ type: 'toggleModelComponentSelection', unitId, componentId: 'plate' });

    const glb = { mimeType: 'model/gltf-binary', content: new Uint8Array([1]) } as const;
    actor.send({ type: 'updateArtifact', artifact: glb, hash: 'mesh', sourceFile: 'model.ts' });
    const revision = actor.getSnapshot().context.gltfPresentation.requestedRevision;
    actor.send({ type: 'gltfPresentationCommitted', revision, key: 'mesh', unitId, manifest: manifestOf('mesh') });
    expect(unitIn(actor).selectedComponentIds).toEqual(['plate']);

    actor.send({ type: 'updateArtifact', artifact: table, hash: 'again', sourceFile: 'model.ts' });
    expect(unitIn(actor).selectedComponentIds).toEqual(['plate']);
    actor.send({ type: 'brepTablePresented', key: 'again', unitId, manifest: manifestOf('again') });
    expect(unitIn(actor).selectedComponentIds).toEqual(['plate']);
    expect(actor.getSnapshot().context.presentedManifest?.geometryHash).toBe('again');

    actor.send({ type: 'updateArtifact', artifact: table, hash: 'other', sourceFile: 'other.ts' });
    expect(unitIn(actor).selectedComponentIds).toEqual([]);
    expect(actor.getSnapshot().context.presentedManifest).toBeUndefined();
  });

  describe('the joints of a table', () => {
    const mechanism = (lower = 0): Mechanism => ({
      schemaVersion: 1,
      units: { length: 'm', angle: 'deg' },
      root: 'ground',
      links: { ground: { components: [] }, plate: { components: ['plate'] } },
      joints: {
        hinge: {
          type: 'revolute',
          parent: 'ground',
          child: 'plate',
          origin: [0, 0, 0],
          axis: [0, 1, 0],
          limits: { lower, upper: 90 },
        },
      },
    });
    const jointsIn = (actor: ReturnType<typeof start>) =>
      getKinematicsUnitState(actor.getSnapshot().context.kinematicsRef.getSnapshot().context, unitId);
    const update = (hash: string, sourceFile = 'model.ts') =>
      ({ type: 'updateArtifact', artifact: table, hash, sourceFile }) as const;
    const present = (key: string, joints = mechanism()) =>
      ({
        type: 'brepTablePresented',
        key,
        unitId,
        manifest: { ...manifestOf(key), mechanism: joints },
      }) as const;
    const pose = (actor: ReturnType<typeof start>, value: number): void => {
      actor.getSnapshot().context.kinematicsRef.send({ type: 'setCoordinate', unitId, id: 'hinge', value });
    };
    const posed = (): ReturnType<typeof start> => {
      const actor = start();
      actor.send(update('table'));
      actor.send(present('table'));
      pose(actor, 30);
      return actor;
    };

    it.each(['before', 'after'] as const)(
      'should keep their place in the next build, reported %s its update',
      (order) => {
        const actor = posed();
        const events = [present('next', mechanism(-10)), update('next')];
        for (const event of order === 'before' ? events : events.toReversed()) {
          actor.send(event);
          expect(jointsIn(actor).coordinates).toEqual({ hinge: 30 });
        }
        expect(jointsIn(actor).mechanism?.joints['hinge']).toMatchObject({ limits: { lower: -10 } });
      },
    );

    it('should keep their place in a change of view and back', () => {
      const actor = posed();
      const glb = { mimeType: 'model/gltf-binary', content: new Uint8Array([1]) } as const;
      actor.send({ type: 'updateArtifact', artifact: glb, hash: 'mesh', sourceFile: 'model.ts' });
      const revision = actor.getSnapshot().context.gltfPresentation.requestedRevision;
      actor.send({ ...present('mesh'), type: 'gltfPresentationCommitted', revision });
      expect(jointsIn(actor).coordinates).toEqual({ hinge: 30 });
      actor.send(update('again'));
      actor.send(present('again'));
      expect(jointsIn(actor).coordinates).toEqual({ hinge: 30 });
    });

    it('should go when the next table names none, is refused, or is of another file', () => {
      for (const events of [
        [update('next'), { ...present('next'), manifest: manifestOf('next') }],
        [update('next'), { type: 'brepTablePresented', key: 'next' } as const],
        [{ type: 'brepTablePresented', key: 'next' } as const, update('next')],
        [update('next', 'other.ts')],
      ]) {
        const actor = posed();
        for (const event of events) {
          actor.send(event);
        }
        expect(jointsIn(actor).mechanism).toBeUndefined();
      }
    });

    it('should go back to the committed pose when a parameter preview begins, and can be posed again after it', () => {
      const actor = posed();
      actor.getSnapshot().context.kinematicsRef.send({ type: 'setCoordinate', unitId, id: 'hinge', value: 40 });
      actor.send({ type: 'brepTablePreviewChanged', isPreviewing: true });
      expect(jointsIn(actor).coordinates).toEqual({ hinge: 0 });
      actor.send({ type: 'brepTablePreviewChanged', isPreviewing: false });
      pose(actor, 20);
      expect(jointsIn(actor).coordinates).toEqual({ hinge: 20 });
    });

    it('should have the measured parts looked up again once a pose rests', () => {
      vi.useFakeTimers();
      try {
        const actor = posed();
        const { pickableMeshesVersion } = actor.getSnapshot().context;
        vi.advanceTimersByTime(poseQuiet);
        expect(actor.getSnapshot().context.pickableMeshesVersion).toBe(pickableMeshesVersion + 1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('should load the components of a table the mesh drew before the update came', () => {
    const actor = start();
    actor.send({ type: 'brepTablePresented', key: 'early', unitId, manifest: manifestOf('early') });
    expect(unitIn(actor).manifest).toBeUndefined();
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'early', sourceFile: 'model.ts' });
    expect(unitIn(actor).manifest?.geometryHash).toBe('early');
    expect(actor.getSnapshot().context.presentedManifest?.geometryHash).toBe('early');
  });

  it('should take the unit of an early table that has no source file', () => {
    const actor = start();
    actor.send({ type: 'brepTablePresented', key: 'early', unitId: 'geometry:early', manifest: manifestOf('early') });
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'early' });
    expect(actor.getSnapshot().context.modelInteractionUnitId).toBe('geometry:early');
  });

  it('should load the components of a table that was refused and then drawn', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'table', sourceFile: 'model.ts' });
    actor.send({ type: 'brepTablePresented', key: 'table' });
    expect(unitIn(actor).manifest).toBeUndefined();
    actor.send({ type: 'brepTablePresented', key: 'table', unitId, manifest: manifestOf('table') });
    expect(unitIn(actor).manifest?.geometryHash).toBe('table');
  });

  it.each(['before', 'after'] as const)(
    'should let go of the table on screen when the next one is refused, reported %s its update',
    (order) => {
      const actor = start();
      const presented: unknown[] = [];
      actor.on('presentedUnitChanged', ({ mediaType }) => presented.push(mediaType));
      actor.send({ type: 'updateArtifact', artifact: table, hash: 'table', sourceFile: 'model.ts' });
      actor.send({ type: 'brepTablePresented', key: 'table', unitId, manifest: manifestOf('table') });

      const refusal = { type: 'brepTablePresented', key: 'next' } as const;
      const update = { type: 'updateArtifact', artifact: table, hash: 'next', sourceFile: 'model.ts' } as const;
      for (const event of order === 'before' ? [refusal, update] : [update, refusal]) {
        actor.send(event);
      }
      expect(actor.getSnapshot().context.presentedManifest).toBeUndefined();
      expect(unitIn(actor).manifest).toBeUndefined();
      expect(presented.at(-1)).toBeUndefined();
      expect(presented.length).toBeGreaterThan(1);
      // Nothing is on screen for a focus to frame.
      actor.send({ type: 'componentFocusObserved', focus: { [unitId]: 'plate' } });
      expect(actor.getSnapshot().context.framedFocusComponentId).toBeUndefined();

      actor.send({ type: 'updateArtifact', artifact: table, hash: 'last', sourceFile: 'model.ts' });
      actor.send({ type: 'brepTablePresented', key: 'last', unitId, manifest: manifestOf('last') });
      expect(actor.getSnapshot().context.presentedManifest?.geometryHash).toBe('last');
      expect(unitIn(actor).manifest?.geometryHash).toBe('last');
      expect(presented.at(-1)).toBe('model/vnd.tau.brep-table');
    },
  );

  it.each([
    { which: 'the next table, reported before its update', isOutrun: false },
    { which: 'the table after one reported early and never updated to', isOutrun: true },
  ])('should tell its observers of $which, when the one before was refused', ({ isOutrun }) => {
    const actor = start();
    const update = (hash: string): void => {
      actor.send({ type: 'updateArtifact', artifact: table, hash, sourceFile: 'model.ts' });
    };
    update('refused');
    actor.send({ type: 'brepTablePresented', key: 'refused' });
    const presented: unknown[] = [];
    actor.on('presentedUnitChanged', (event) => presented.push([event.unitId, event.mediaType]));
    actor.send({ type: 'brepTablePresented', key: 'next', unitId, manifest: manifestOf('next') });
    if (isOutrun) {
      update('other');
      actor.send({ type: 'brepTablePresented', key: 'other', unitId, manifest: manifestOf('other') });
    } else {
      update('next');
    }
    expect(presented).toEqual([[unitId, 'model/vnd.tau.brep-table']]);
    expect(actor.getSnapshot().context.presentedManifest).toBeDefined();
  });

  it('should tell its observers once of a table of another file, before and after a refused one', () => {
    const actor = start();
    const presented: unknown[] = [];
    actor.on('presentedUnitChanged', (event) => presented.push([event.unitId, event.mediaType]));
    const show = (file: string, { isRefused = false } = {}): string => {
      const shownUnit = deriveModelInteractionUnitId({ sourceFile: file });
      actor.send({ type: 'updateArtifact', artifact: table, hash: file, sourceFile: file });
      const model = isRefused ? {} : { unitId: shownUnit, manifest: manifestOf(file) };
      actor.send({ type: 'brepTablePresented', key: file, ...model });
      return shownUnit;
    };
    const [a, b, c, d] = [show('a.ts'), show('b.ts'), show('c.ts', { isRefused: true }), show('d.ts')];
    const media = 'model/vnd.tau.brep-table';
    expect(presented).toEqual([
      [a, media],
      [b, media],
      [c, media],
      [c, undefined],
      [d, media],
    ]);
  });

  it('should let go of a table that another device refuses after it was drawn', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: table, hash: 'table', sourceFile: 'model.ts' });
    actor.send({ type: 'brepTablePresented', key: 'table', unitId, manifest: manifestOf('table') });
    actor.send({ type: 'brepTablePresented', key: 'table' });
    expect(actor.getSnapshot().context.presentedManifest).toBeUndefined();
    expect(unitIn(actor).manifest).toBeUndefined();
  });

  it.each(['before', 'after'] as const)(
    'should frame a focus set before the table, reported %s its update',
    (order) => {
      // A host that shares one model interaction across views tells each view its focus.
      const shared = createActor(modelInteractionMachine, { input: {} }).start();
      const actor = start({ modelInteractionRef: shared });
      const base = manifestOf('table');
      const bounds = { min: [0, 0, 0], max: [1, 1, 1], center: [0.5, 0.5, 0.5], radius: 0.9 } as const;
      const manifest = {
        ...base,
        nodesById: { ...base.nodesById, plate: { ...base.nodesById['plate']!, bounds } },
      } as unknown as typeof base;
      const report = { type: 'brepTablePresented', key: 'table', unitId, manifest } as const;
      const update = { type: 'updateArtifact', artifact: table, hash: 'table', sourceFile: 'model.ts' } as const;
      actor.send({ type: 'componentFocusObserved', focus: { [unitId]: 'plate' } });
      for (const event of order === 'before' ? [report, update] : [update, report]) {
        actor.send(event);
      }
      expect(actor.getSnapshot().context.framedFocusComponentId).toBe('plate');
    },
  );
});

describe('graphics field with no source file', () => {
  it('should treat two fields with no source file as different models', () => {
    const actor = start();
    const unitOf = (unitId: string) =>
      getModelInteractionUnitState(actor.getSnapshot().context.modelInteractionRef.getSnapshot().context, unitId);
    const manifest = createFieldComponentManifest({ id: 'plate', name: 'Plate' }, {});
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'first' });
    actor.send({ type: 'fieldPresented', key: 'first', unitId: 'field:first', manifest, time: { default: 0 } });
    actor.send({ type: 'toggleModelComponentSelection', unitId: 'field:first', componentId: 'plate' });
    actor.getSnapshot().context.fieldClockRef.send({ type: 'play' });
    expect(unitOf('field:first').selectedComponentIds).toEqual(['plate']);

    actor.send({ type: 'updateArtifact', artifact: field, hash: 'second' });
    expect(unitOf('field:first').selectedComponentIds).toEqual([]);
    expect(selectFieldClockStatus(actor.getSnapshot().context.fieldClockRef.getSnapshot())).toBe('stopped');
  });
});

describe('graphics field clock', () => {
  const clockOf = (actor: GraphicsActor) => actor.getSnapshot().context.fieldClockRef.getSnapshot();

  it('should declare the clock the field on screen drew with, at rest until Play', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'first', sourceFile: 'model.wgsl' });
    // The artifact alone declares nothing: the clock follows what the field mesh drew.
    expect(selectFieldClockValue(clockOf(actor))).toBeUndefined();

    actor.send({ type: 'fieldPresented', key: 'first', time: { default: 2, loop: 8 } });
    expect(selectFieldClockStatus(clockOf(actor))).toBe('stopped');
    expect(selectFieldClockValue(clockOf(actor))).toBe(2);

    actor.getSnapshot().context.fieldClockRef.send({ type: 'play' });
    actor.send({ type: 'fieldPresented', key: 'second', time: { default: 2, loop: 8 } });
    // A module that keeps a clock keeps it playing.
    expect(selectFieldClockStatus(clockOf(actor))).toBe('playing');

    actor.send({ type: 'fieldPresented', key: 'third' });
    expect(selectFieldClockStatus(clockOf(actor))).toBe('stopped');
    expect(selectFieldClockValue(clockOf(actor))).toBeUndefined();
  });

  it('should leave the clock of a different model stopped when it replaces a playing one', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'first', sourceFile: 'a.wgsl' });
    actor.send({ type: 'fieldPresented', key: 'first', time: { default: 0, loop: 8 } });
    actor.getSnapshot().context.fieldClockRef.send({ type: 'play' });
    actor.getSnapshot().context.fieldClockRef.send({ type: 'tick', elapsed: 3 });

    // A new rendering of the same model keeps playing.
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'second', sourceFile: 'a.wgsl' });
    actor.send({ type: 'fieldPresented', key: 'second', time: { default: 0, loop: 8 } });
    expect(selectFieldClockStatus(clockOf(actor))).toBe('playing');
    expect(selectFieldClockValue(clockOf(actor))).toBe(3);

    // Nothing plays until asked: another model with a clock opens at rest.
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'other', sourceFile: 'b.wgsl' });
    actor.send({ type: 'fieldPresented', key: 'other', time: { default: 1, loop: 8 } });
    expect(selectFieldClockStatus(clockOf(actor))).toBe('stopped');
    expect(selectFieldClockValue(clockOf(actor))).toBe(1);
  });

  it('should stop the clock when another kind of artifact or none replaces the field', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'first', sourceFile: 'model.wgsl' });
    actor.send({ type: 'fieldPresented', key: 'first', time: { default: 0 } });
    actor.getSnapshot().context.fieldClockRef.send({ type: 'play' });
    actor.send({ type: 'updateArtifact', artifact: svg, hash: 'drawing', sourceFile: 'drawing.svg' });
    expect(selectFieldClockStatus(clockOf(actor))).toBe('stopped');
    expect(selectFieldClockValue(clockOf(actor))).toBeUndefined();

    // A late report from the field mesh that left does not bring its clock back.
    actor.send({ type: 'fieldPresented', key: 'first', time: { default: 0 } });
    expect(selectFieldClockValue(clockOf(actor))).toBeUndefined();

    actor.send({ type: 'updateArtifact', artifact: field, hash: 'second', sourceFile: 'model.wgsl' });
    actor.send({ type: 'fieldPresented', key: 'second', time: { default: 1 } });
    actor.send({ type: 'clearArtifact' });
    expect(selectFieldClockValue(clockOf(actor))).toBeUndefined();
  });
});

describe('graphics field preview (uniform preview lane)', () => {
  it('should hold a drag sample for the field on screen only, and drop it for the next artifact', () => {
    const actor = start();
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'first', sourceFile: 'model.wgsl' });
    actor.send({ type: 'fieldPreviewSampled', preview: { key: 'other', values: { m_radius: 3 } } });
    expect(selectFieldPreview(actor.getSnapshot())).toBeUndefined();

    actor.send({ type: 'fieldPreviewSampled', preview: { key: 'first', values: { m_radius: 3 } } });
    expect(selectFieldPreview(actor.getSnapshot())).toEqual({ key: 'first', values: { m_radius: 3 } });
    // The committed artifact that ends the drag carries the values; the preview of the previous one ends.
    actor.send({ type: 'updateArtifact', artifact: field, hash: 'second', sourceFile: 'model.wgsl' });
    expect(selectFieldPreview(actor.getSnapshot())).toBeUndefined();

    actor.send({ type: 'fieldPreviewSampled', preview: { key: 'second', values: { m_radius: 4 } } });
    actor.send({ type: 'fieldPreviewSampled', preview: undefined });
    expect(selectFieldPreview(actor.getSnapshot())).toBeUndefined();

    actor.send({ type: 'updateArtifact', artifact: svg, hash: 'drawing', sourceFile: 'drawing.svg' });
    actor.send({ type: 'fieldPreviewSampled', preview: { key: 'drawing', values: { m_radius: 4 } } });
    expect(selectFieldPreview(actor.getSnapshot())).toBeUndefined();
  });
});
