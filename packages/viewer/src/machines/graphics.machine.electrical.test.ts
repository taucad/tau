import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { graphicsMachine } from '#machines/graphics.machine.js';
import { getModelInteractionUnitState, modelInteractionMachine } from '#machines/model-interaction.machine.js';
import { extractSvgElectrical, screenSvgElectrical } from '#graphics/metadata/electrical-manifest.js';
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

  it('offers under the key its host gave it, which the host withdraws a stopped pane by', () => {
    const { modelInteraction, pcb } = openPanes();
    showDrawing(pcb);

    expect(Object.keys(unit(modelInteraction).drawingManifests ?? {})).toEqual(['pcb']);
  });
});
