import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor, createAsyncLogic, createCallbackLogic } from 'xstate';
import { electricalNetIdSchema, electricalPadIdSchema } from '@taucad/electrical';
import type { Actor } from 'xstate';
import { graphicsMachine } from '#machines/graphics.machine.js';
import type { SvgViewAdapterLogic } from '#machines/graphics.machine.js';
import { getModelInteractionUnitState, modelInteractionMachine } from '#machines/model-interaction.machine.js';
import {
  electricalDocument,
  extractSvgElectrical,
  screenSvgElectrical,
} from '#graphics/metadata/electrical-manifest.js';
import { createElectricalEmphasisShapes } from '#graphics/three/electrical-emphasis-geometry.js';
import { electricalEmphasisTriangles } from '#graphics/three/react/electrical-emphasis-overlay.jsx';
import { buildGltfComponentManifest } from '#graphics/metadata/gltf-component-manifest.js';
import {
  electricalDocumentText,
  glbWithElectrical,
  pcbSvgWithElectrical,
} from '#graphics/metadata/electrical-manifest.test-utils.js';

type GraphicsActor = Actor<typeof graphicsMachine>;
type ModelInteractionActor = Actor<typeof modelInteractionMachine>;

const stoppable: Array<GraphicsActor | ModelInteractionActor> = [];

afterEach(() => {
  for (const actor of stoppable.splice(0).reverse()) {
    actor.stop();
  }
});

const sourceFile = 'board.tsx';
const unitId = `file:${sourceFile}`;

/** Two panes of one file, as the project opens them: each its own graphics, one shared model interaction. */
const openPanes = () => {
  const modelInteraction = createActor(modelInteractionMachine, { input: {} }).start();
  const pane = (drawingOfferKey: string): GraphicsActor =>
    createActor(graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }), {
      input: { modelInteractionRef: modelInteraction, drawingOfferKey },
    }).start();
  const [model, pcb] = [pane('model'), pane('pcb')];
  stoppable.push(modelInteraction, model, pcb);
  return { modelInteraction, model, pcb };
};

/** The PCB pane shows its drawing and reads its document, as `SvgViewer` does once it parsed the drawing. */
const showDrawing = (pcb: GraphicsActor, text = electricalDocumentText()): void => {
  const content = pcbSvgWithElectrical(text);
  pcb.send({ type: 'updateArtifact', artifact: { mimeType: 'image/svg+xml', content }, hash: 'svg-1', sourceFile });
  const screened = screenSvgElectrical(content);
  const root = new DOMParser().parseFromString(screened.content, 'image/svg+xml').documentElement;
  pcb.send({ type: 'svgElectricalRead', content, electrical: extractSvgElectrical(root, screened) });
};

const unit = (modelInteraction: ModelInteractionActor) =>
  getModelInteractionUnitState(modelInteraction.getSnapshot().context, unitId);

describe('graphics drawing manifest (charter D11)', () => {
  it('offers the drawing manifest under the GLB one, and withdraws it when the drawing goes', () => {
    const { modelInteraction, model, pcb } = openPanes();
    const glb = buildGltfComponentManifest(glbWithElectrical(electricalDocumentText()), { sourceFile });
    model.send({ type: 'loadModelComponentManifest', unitId, manifest: glb });
    showDrawing(pcb);

    expect(unit(modelInteraction).manifest).toBe(glb);
    expect(Object.keys(unit(modelInteraction).drawingManifests ?? {})).toHaveLength(1);

    model.send({ type: 'clearModelComponentManifest', unitId });
    expect(unit(modelInteraction).manifest?.nodesById['component:u1']).toMatchObject({
      name: 'U1',
      capabilities: { canHide: false, canIsolate: false, canAdjustOpacity: false },
    });

    pcb.send({ type: 'clearArtifact' });
    expect(unit(modelInteraction).manifest).toBeUndefined();
    expect(unit(modelInteraction).drawingManifests).toEqual({});
  });

  it('withdraws the offer when a new drawing has no document, and ignores a read of a replaced drawing', () => {
    const { modelInteraction, pcb } = openPanes();
    showDrawing(pcb);
    expect(unit(modelInteraction).manifest).toBeDefined();

    pcb.send({ type: 'svgElectricalRead', content: '<svg/>', electrical: undefined });
    expect(unit(modelInteraction).manifest).toBeDefined();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    showDrawing(pcb, electricalDocumentText({ schemaVersion: 2 }));
    expect(unit(modelInteraction).manifest).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('keeps a standalone drawing selection across a new drawing of the same file, pruning what it lost', () => {
    const graphics = createActor(
      graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
      { input: {} },
    ).start();
    stoppable.push(graphics);
    const draw = (hash: string, text = electricalDocumentText()): void => {
      const content = pcbSvgWithElectrical(text);
      graphics.send({ type: 'updateArtifact', artifact: { mimeType: 'image/svg+xml', content }, hash, sourceFile });
      const screened = screenSvgElectrical(content);
      const root = new DOMParser().parseFromString(screened.content, 'image/svg+xml').documentElement;
      graphics.send({ type: 'svgElectricalRead', content, electrical: extractSvgElectrical(root, screened) });
    };
    const owned = () =>
      getModelInteractionUnitState(graphics.getSnapshot().context.modelInteractionRef.getSnapshot().context, unitId);
    const interaction = graphics.getSnapshot().context.modelInteractionRef;
    draw('svg-1');
    interaction.send({ type: 'selectComponent', unitId, componentId: 'component:u1' });

    // A re-evaluation of the same file that still has U1.
    draw('svg-2');
    expect(owned().manifest?.geometryHash).toBe('svg-2');
    expect(owned().selectedComponentIds).toEqual(['component:u1']);

    // One without J1, while J1 is selected.
    interaction.send({ type: 'selectComponent', unitId, componentId: 'component:j1' });
    const { components, pads } = JSON.parse(electricalDocumentText()) as {
      components: ReadonlyArray<{ id: string }>;
      pads: ReadonlyArray<{ component: string }>;
    };
    draw(
      'svg-3',
      electricalDocumentText({
        components: components.filter(({ id }) => id === 'component:u1'),
        pads: pads.filter(({ component }) => component === 'component:u1'),
      }),
    );
    expect(owned().manifest?.geometryHash).toBe('svg-3');
    expect(owned().selectedComponentIds).toEqual([]);
  });

  it('gives a drawing with no source file a unit of its own, so its document is read and inspected', () => {
    const graphics = createActor(
      graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
      { input: {} },
    ).start();
    stoppable.push(graphics);
    const draw = (hash: string): void => {
      const content = pcbSvgWithElectrical(electricalDocumentText());
      graphics.send({ type: 'updateArtifact', artifact: { mimeType: 'image/svg+xml', content }, hash });
      const screened = screenSvgElectrical(content);
      const root = new DOMParser().parseFromString(screened.content, 'image/svg+xml').documentElement;
      graphics.send({ type: 'svgElectricalRead', content, electrical: extractSvgElectrical(root, screened) });
    };
    const interaction = () => graphics.getSnapshot().context.modelInteractionRef.getSnapshot().context;

    draw('svg-1');
    const first = graphics.getSnapshot().context.modelInteractionUnitId;
    expect(first).toBeDefined();
    expect(getModelInteractionUnitState(interaction(), first!).manifest?.nodesById['component:u1']).toBeDefined();
    graphics.send({ type: 'selectModelComponent', unitId: first!, componentId: 'component:u1', source: 'viewer' });
    expect(getModelInteractionUnitState(interaction(), first!).selectedComponentIds).toEqual(['component:u1']);

    // Another source-less drawing is not known to be the same model: it gets its own unit, and the last one is cleared.
    draw('svg-2');
    const second = graphics.getSnapshot().context.modelInteractionUnitId;
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(getModelInteractionUnitState(interaction(), first!).selectedComponentIds).toEqual([]);
    expect(getModelInteractionUnitState(interaction(), second!).manifest).toBeDefined();

    // A drawing of a file keeps the file's unit.
    graphics.send({
      type: 'updateArtifact',
      artifact: { mimeType: 'image/svg+xml', content: pcbSvgWithElectrical(electricalDocumentText()) },
      hash: 'svg-3',
      sourceFile,
    });
    expect(graphics.getSnapshot().context.modelInteractionUnitId).toBe(unitId);
  });

  it('offers under the key its host gave it, which the host withdraws a stopped pane by', () => {
    const { modelInteraction, pcb } = openPanes();
    showDrawing(pcb);

    expect(Object.keys(unit(modelInteraction).drawingManifests ?? {})).toEqual(['pcb']);
  });
});

describe('frameModelSelection (charter W7 "Show in ‹view›")', () => {
  /** Attaches a drawing adapter that records what graphics asks it to frame. */
  const attachView = (pcb: GraphicsActor): unknown[] => {
    const received: unknown[] = [];
    const adapter: SvgViewAdapterLogic = createCallbackLogic(({ receive }) => {
      receive((event) => {
        received.push(event);
      });
    });
    pcb.send({ type: 'svgViewAttached', viewId: 'pcb-view', adapter });
    return received;
  };

  it('frames the selected part in a drawing already shown', () => {
    const { modelInteraction, pcb } = openPanes();
    const received = attachView(pcb);
    showDrawing(pcb);
    received.length = 0;
    modelInteraction.send({ type: 'selectComponent', unitId, componentId: 'component:j1' });

    pcb.send({ type: 'frameModelSelection', unitId });

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ type: 'frameBoard' });
  });

  it('waits for the next drawing when asked to frame after a view switch', () => {
    const { modelInteraction, pcb } = openPanes();
    const received = attachView(pcb);
    showDrawing(pcb);
    modelInteraction.send({ type: 'selectComponent', unitId, componentId: 'component:u1' });
    received.length = 0;

    pcb.send({ type: 'frameModelSelection', unitId, afterArtifact: true });
    expect(received).toStrictEqual([]);

    showDrawing(pcb);
    expect(received.filter((event) => (event as { type: string }).type === 'frameBoard')).toHaveLength(1);
  });

  it('fits the drawing when nothing selected is on the board', () => {
    const { pcb } = openPanes();
    const received = attachView(pcb);
    showDrawing(pcb);
    received.length = 0;

    pcb.send({ type: 'frameModelSelection', unitId });

    expect(received).toStrictEqual([{ type: 'fit' }]);
  });
});

describe('cross-probe between the 3D board and the PCB drawing (charter W7)', () => {
  /** What the 3D board's overlay draws for the unit's state, from the GLB's own document. */
  const drawnIn3d = (modelInteraction: ModelInteractionActor) => {
    const state = unit(modelInteraction);
    const document = electricalDocument(state.manifest);
    if (document === undefined) {
      throw new Error('The GLB carried no document.');
    }
    return electricalEmphasisTriangles(createElectricalEmphasisShapes(document, document.boards[0]!), {
      highlightedNetIds: state.highlightedNetIds ?? [],
      selectedFeatureId: state.selectedFeatureId,
      hoveredFeatureId: undefined,
    });
  };

  it("draws a net the PCB pane highlights on both of the 3D board's outer faces, and the reverse", () => {
    const { modelInteraction, model, pcb } = openPanes();
    model.send({
      type: 'loadModelComponentManifest',
      unitId,
      manifest: buildGltfComponentManifest(glbWithElectrical(electricalDocumentText()), { sourceFile }),
    });
    showDrawing(pcb);

    pcb.send({
      type: 'setHighlightedModelNets',
      unitId,
      netIds: [electricalNetIdSchema.parse('net:GND')],
      source: 'viewer',
    });
    const gnd = drawnIn3d(modelInteraction);
    expect(gnd.net.top.length).toBeGreaterThan(0);
    expect(gnd.net.bottom.length).toBeGreaterThan(0);
    expect(gnd.dim.top.length).toBeGreaterThan(0);

    model.send({ type: 'setHighlightedModelNets', unitId, netIds: [], source: 'viewer' });
    expect(unit(modelInteraction).highlightedNetIds).toEqual([]);
    model.send({
      type: 'setHighlightedModelNets',
      unitId,
      netIds: [electricalNetIdSchema.parse('net:~1')],
      source: 'viewer',
    });
    expect(unit(modelInteraction).highlightedNetIds).toEqual(['net:~1']);
    expect(drawnIn3d(modelInteraction).dim.top.length).toBeGreaterThan(0);
  });

  it('selects in both panes a part and pad clicked on the 3D board, and draws a pad the PCB pane selects', () => {
    const { modelInteraction, model, pcb } = openPanes();
    model.send({
      type: 'loadModelComponentManifest',
      unitId,
      manifest: buildGltfComponentManifest(glbWithElectrical(electricalDocumentText()), { sourceFile }),
    });
    showDrawing(pcb);

    // A click on pad U1.1 on the 3D board, as gltf-mesh dispatches it.
    model.send({ type: 'selectModelComponent', unitId, componentId: 'component:u1', source: 'viewer' });
    model.send({
      type: 'selectModelFeature',
      unitId,
      featureId: electricalPadIdSchema.parse('pad:u1.1'),
      source: 'viewer',
    });
    const pcbView = getModelInteractionUnitState(
      pcb.getSnapshot().context.modelInteractionRef.getSnapshot().context,
      unitId,
    );
    expect(pcbView.selectedComponentIds).toEqual(['component:u1']);
    expect(pcbView.selectedFeatureId).toBe('pad:u1.1');

    // The PCB pane selects the through pad of J1: the 3D board draws it on both faces.
    pcb.send({ type: 'selectModelComponent', unitId, componentId: 'component:j1', source: 'viewer' });
    pcb.send({
      type: 'selectModelFeature',
      unitId,
      featureId: electricalPadIdSchema.parse('pad:j1.1'),
      source: 'viewer',
    });
    expect(unit(modelInteraction).selectedComponentIds).toEqual(['component:j1']);
    const { selected } = drawnIn3d(modelInteraction);
    expect(selected.top.length).toBeGreaterThan(0);
    expect(selected.bottom.length).toBeGreaterThan(0);
  });
});
