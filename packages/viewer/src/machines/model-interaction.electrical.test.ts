import { describe, expect, it } from 'vitest';
import { createActor } from 'xstate';
import { electricalNetIdSchema, electricalTraceIdSchema, electricalViaIdSchema } from '@taucad/electrical';
import { buildGltfComponentManifest } from '#graphics/metadata/gltf-component-manifest.js';
import {
  createElectricalComponentManifest,
  electricalDocument,
  extractSvgElectrical,
} from '#graphics/metadata/electrical-manifest.js';
import {
  electricalDocumentText,
  glbWithElectrical,
  pcbSvgWithElectrical,
} from '#graphics/metadata/electrical-manifest.test-utils.js';
import { getModelInteractionUnitState, modelInteractionMachine } from '#machines/model-interaction.machine.js';

const unitId = 'file:board.tsx';
const glbOffer = (text = electricalDocumentText()) =>
  buildGltfComponentManifest(glbWithElectrical(text), { sourceFile: 'board.tsx', geometryHash: `glb:${text.length}` });
const drawingManifest = (text = electricalDocumentText(), geometryHash = 'svg') => {
  const root = new DOMParser().parseFromString(pcbSvgWithElectrical(text), 'image/svg+xml').documentElement;
  return createElectricalComponentManifest(extractSvgElectrical(root, { heldMarkup: false })!, {
    sourceFile: 'board.tsx',
    geometryHash,
  });
};

const start = () => createActor(modelInteractionMachine, { input: {} }).start();
const unitOf = (actor: ReturnType<typeof start>) => getModelInteractionUnitState(actor.getSnapshot().context, unitId);

describe('manifest precedence (charter D11)', () => {
  it('uses the GLB manifest over a drawing manifest, falls back to the drawing when the GLB leaves, and keeps the selection', () => {
    const actor = start();
    const glb = glbOffer();
    const drawing = drawingManifest();
    actor.send({ type: 'loadManifest', unitId, manifest: glb });
    actor.send({ type: 'loadDrawingManifest', unitId, offerKey: 'pcb', manifest: drawing });
    actor.send({ type: 'selectComponent', unitId, componentId: 'component:u1' });

    expect(unitOf(actor).manifest).toBe(glb);
    expect(unitOf(actor).selectedComponentIds).toEqual(['component:u1']);

    // The 3D pane closes: its last GLB view releases the manifest, and the drawing's populates the tree.
    actor.send({ type: 'clearManifest', unitId, releasesSelection: true });
    expect(unitOf(actor).manifest).toBe(drawing);
    expect(Object.keys(unitOf(actor).manifest!.nodesById)).toEqual(['component:u1', 'component:j1', 'root']);
    expect(unitOf(actor).selectedComponentIds).toEqual(['component:u1']);

    // The 3D pane comes back: its manifest wins again, and the selection survives that change too.
    actor.send({ type: 'loadManifest', unitId, manifest: glb });
    expect(unitOf(actor).manifest).toBe(glb);
    expect(unitOf(actor).selectedComponentIds).toEqual(['component:u1']);
    actor.stop();
  });

  it('never lets a drawing manifest replace a loaded GLB manifest', () => {
    const actor = start();
    const glb = glbOffer();
    actor.send({ type: 'loadManifest', unitId, manifest: glb });
    actor.send({ type: 'loadDrawingManifest', unitId, offerKey: 'pcb', manifest: drawingManifest() });

    expect(unitOf(actor).manifest).toBe(glb);
    actor.stop();
  });

  it('releases the selection with the last manifest, and only then', () => {
    const actor = start();
    actor.send({ type: 'loadManifest', unitId, manifest: glbOffer() });
    actor.send({ type: 'loadDrawingManifest', unitId, offerKey: 'pcb', manifest: drawingManifest() });
    actor.send({ type: 'selectComponent', unitId, componentId: 'component:u1' });
    actor.send({ type: 'clearDrawingManifest', unitId, offerKey: 'pcb' });
    actor.send({ type: 'clearManifest', unitId, releasesSelection: true });

    expect(unitOf(actor).manifest).toBeUndefined();
    expect(unitOf(actor).selectedComponentIds).toEqual([]);
    actor.stop();
  });
});

describe('drawing offers', () => {
  /** A drawing of the board's first part alone: J1 and its pad are gone. */
  const partialText = () => {
    const { components, pads } = JSON.parse(electricalDocumentText()) as {
      components: ReadonlyArray<{ id: string }>;
      pads: ReadonlyArray<{ component: string }>;
    };
    return electricalDocumentText({
      components: components.filter(({ id }) => id === 'component:u1'),
      pads: pads.filter(({ component }) => component === 'component:u1'),
    });
  };

  it('falls back to the drawing offered last, whatever its key, numeric-looking ones included', () => {
    const actor = start();
    const [second, first] = [drawingManifest(), drawingManifest(partialText(), 'svg-partial')];
    actor.send({ type: 'loadDrawingManifest', unitId, offerKey: '2', manifest: second });
    actor.send({ type: 'loadDrawingManifest', unitId, offerKey: '1', manifest: first });
    expect(unitOf(actor).manifest).toBe(first);

    actor.send({ type: 'loadDrawingManifest', unitId, offerKey: '2', manifest: drawingManifest() });
    expect(unitOf(actor).manifest).toBe(unitOf(actor).drawingManifests?.['2']);

    actor.send({ type: 'clearDrawingManifest', unitId, offerKey: '2' });
    expect(unitOf(actor).manifest).toBe(first);
    expect(unitOf(actor).drawingOfferOrder).toEqual(['1']);
    actor.stop();
  });

  it('counts a display change when the fallback prunes hidden parts, and none when the withdrawal prunes nothing', () => {
    const actor = start();
    actor.send({ type: 'loadManifest', unitId, manifest: glbOffer() });
    actor.send({
      type: 'loadDrawingManifest',
      unitId,
      offerKey: 'partial',
      manifest: drawingManifest(partialText(), 'svg-partial'),
    });
    actor.send({ type: 'loadDrawingManifest', unitId, offerKey: 'full', manifest: drawingManifest() });
    actor.send({ type: 'hideComponent', unitId, componentId: 'component:j1' });
    const revision = () => actor.getSnapshot().context.displayRevision;
    const hidden = revision();

    // The full drawing still has J1: nothing to prune.
    actor.send({ type: 'clearManifest', unitId, releasesSelection: true });
    expect(unitOf(actor).hiddenComponentIds).toEqual(['component:j1']);
    expect(revision()).toBe(hidden);

    // The partial drawing lacks J1: its hidden state goes, and that is a display change.
    actor.send({ type: 'clearDrawingManifest', unitId, offerKey: 'full' });
    expect(unitOf(actor).hiddenComponentIds).toEqual([]);
    expect(revision()).toBe(hidden + 1);

    actor.send({ type: 'loadManifest', unitId, manifest: glbOffer() });
    actor.send({ type: 'hideComponent', unitId, componentId: 'component:j1' });
    const hiddenAgain = revision();
    // The GLB leaves for the partial drawing, which prunes J1.
    actor.send({ type: 'clearManifest', unitId, releasesSelection: true });
    expect(unitOf(actor).hiddenComponentIds).toEqual([]);
    expect(revision()).toBe(hiddenAgain + 1);
    actor.stop();
  });
});

describe('feature selection and net highlight (charter D11, I11)', () => {
  const trace = electricalTraceIdSchema.parse('trace:0');
  const via = electricalViaIdSchema.parse('via:0');
  const gnd = electricalNetIdSchema.parse('net:GND');
  const unnamed = electricalNetIdSchema.parse('net:~1');

  it.each([trace, via])(
    'clears a selection holding %s when a new evaluation lands, and keeps a component',
    (feature) => {
      const actor = start();
      actor.send({ type: 'loadManifest', unitId, manifest: glbOffer() });
      actor.send({ type: 'selectComponent', unitId, componentId: 'component:u1' });
      actor.send({ type: 'selectFeature', unitId, featureId: feature });
      actor.send({ type: 'setHighlightedNets', unitId, netIds: [gnd, unnamed] });
      expect(unitOf(actor)).toMatchObject({ selectedFeatureId: feature, highlightedNetIds: [gnd, unnamed] });

      // A new evaluation: the same board with another producer stamp, so its trace and via ordinals mean nothing.
      actor.send({
        type: 'loadManifest',
        unitId,
        manifest: glbOffer(electricalDocumentText({ producer: { name: 'next', version: '2' } })),
      });

      expect(unitOf(actor).selectedFeatureId).toBeUndefined();
      expect(unitOf(actor).selectedComponentIds).toEqual(['component:u1']);
      expect(unitOf(actor).highlightedNetIds).toEqual([gnd]);
      actor.stop();
    },
  );

  it('keeps an evaluation-scoped selection when the same evaluation moves between carriers', () => {
    const actor = start();
    actor.send({ type: 'loadManifest', unitId, manifest: glbOffer() });
    actor.send({ type: 'loadDrawingManifest', unitId, offerKey: 'pcb', manifest: drawingManifest() });
    actor.send({ type: 'selectFeature', unitId, featureId: trace });
    actor.send({ type: 'clearManifest', unitId, releasesSelection: true });

    expect(electricalDocument(unitOf(actor).manifest)).toBeDefined();
    expect(unitOf(actor).selectedFeatureId).toBe(trace);
    actor.stop();
  });

  it('ignores a feature or net the document does not have, and clears the feature with the selection', () => {
    const actor = start();
    actor.send({ type: 'loadManifest', unitId, manifest: glbOffer() });
    actor.send({ type: 'selectFeature', unitId, featureId: electricalTraceIdSchema.parse('trace:99') });
    actor.send({ type: 'setHighlightedNets', unitId, netIds: [electricalNetIdSchema.parse('net:VCC')] });
    expect(unitOf(actor)).toMatchObject({ selectedFeatureId: undefined, highlightedNetIds: [] });

    actor.send({ type: 'selectFeature', unitId, featureId: via });
    actor.send({ type: 'clearSelection', unitId });
    expect(unitOf(actor).selectedFeatureId).toBeUndefined();
    actor.stop();
  });
});
