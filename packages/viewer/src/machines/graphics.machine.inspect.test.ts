import { afterEach, describe, expect, it } from 'vitest';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { electricalPadIdSchema, electricalTraceIdSchema } from '@taucad/electrical';
import { graphicsMachine } from '#machines/graphics.machine.js';
import type { ViewerShortcut, ViewerShortcutOutcome } from '#machines/graphics.machine.js';
import { getModelInteractionUnitState, modelInteractionMachine } from '#machines/model-interaction.machine.js';
import { extractSvgElectrical, screenSvgElectrical } from '#graphics/metadata/electrical-manifest.js';
import { electricalDocumentText, pcbSvgWithElectrical } from '#graphics/metadata/electrical-manifest.test-utils.js';

/*
 * The board's keys and inspect events on graphics (electronics viewer charter W5): the backtick toggles the net under
 * the pointer or of the selected feature, Escape clears that highlight and then the selection, and hover carries the
 * feature under the pointer beside its part.
 */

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
const trace = electricalTraceIdSchema.parse('trace:0');
const pad = electricalPadIdSchema.parse('pad:u1.1');
const camera = {
  direction: [0, 0, 1],
  requestedVerticalFieldOfView: 0,
  lastPerspectiveVerticalFieldOfView: 50,
} as const;

const openBoard = (): { pcb: GraphicsActor; modelInteraction: ModelInteractionActor } => {
  const modelInteraction = createActor(modelInteractionMachine, { input: {} }).start();
  const pcb = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: { modelInteractionRef: modelInteraction, drawingOfferKey: 'pcb' } },
  ).start();
  stoppable.push(modelInteraction, pcb);
  const content = pcbSvgWithElectrical(electricalDocumentText());
  pcb.send({ type: 'updateArtifact', artifact: { mimeType: 'image/svg+xml', content }, hash: 'svg-1', sourceFile });
  const screened = screenSvgElectrical(content);
  const root = new DOMParser().parseFromString(screened.content, 'image/svg+xml').documentElement;
  pcb.send({ type: 'svgElectricalRead', content, electrical: extractSvgElectrical(root, screened) });
  return { pcb, modelInteraction };
};

let presses = 0;
const press = (pcb: GraphicsActor, shortcut: ViewerShortcut): ViewerShortcutOutcome | undefined => {
  let outcome: ViewerShortcutOutcome | undefined;
  const subscription = pcb.on('viewerShortcutApplied', (event) => {
    outcome = event.outcome;
  });
  presses += 1;
  pcb.send({ type: 'viewerShortcutPressed', pressId: `test:${presses}`, shortcut, camera });
  subscription.unsubscribe();
  return outcome;
};

const unit = (modelInteraction: ModelInteractionActor) =>
  getModelInteractionUnitState(modelInteraction.getSnapshot().context, unitId);

describe('board inspect keys (charter W5, D17)', () => {
  it('toggles the net of the hovered feature with the backtick, and leaves the key unclaimed with no net', () => {
    const { pcb, modelInteraction } = openBoard();
    expect(
      pcb.getSnapshot().can({ type: 'viewerShortcutPressed', pressId: 'x', shortcut: 'highlightNet', camera }),
    ).toBe(false);

    pcb.send({ type: 'setHoveredModelComponent', unitId, componentId: undefined, featureId: trace });
    expect(unit(modelInteraction).hoveredFeatureId).toBe('trace:0');
    expect(press(pcb, 'highlightNet')).toBe('netHighlighted');
    expect(unit(modelInteraction).highlightedNetIds).toEqual(['net:GND']);
    expect(press(pcb, 'highlightNet')).toBe('netHighlightCleared');
    expect(unit(modelInteraction).highlightedNetIds).toEqual([]);
  });

  it('uses the selected pad when nothing is hovered, then Escape clears the highlight and then the selection', () => {
    const { pcb, modelInteraction } = openBoard();
    pcb.send({ type: 'selectModelComponent', unitId, componentId: 'component:u1' });
    pcb.send({ type: 'selectModelFeature', unitId, featureId: pad });
    expect(unit(modelInteraction)).toMatchObject({
      selectedComponentIds: ['component:u1'],
      selectedFeatureId: 'pad:u1.1',
    });

    expect(press(pcb, 'highlightNet')).toBe('netHighlighted');
    expect(unit(modelInteraction).highlightedNetIds).toEqual(['net:GND']);

    expect(press(pcb, 'escape')).toBe('netHighlightCleared');
    expect(unit(modelInteraction).highlightedNetIds).toEqual([]);
    expect(unit(modelInteraction).selectedFeatureId).toBe('pad:u1.1');

    expect(press(pcb, 'escape')).toBe('selectionCleared');
    expect(unit(modelInteraction)).toMatchObject({ selectedComponentIds: [], selectedFeatureId: undefined });

    // With nothing left to clear, Escape is not the board's.
    expect(press(pcb, 'escape')).toBeUndefined();
  });

  it('drops a hovered feature the document does not have, and clears it with the hovered part', () => {
    const { pcb, modelInteraction } = openBoard();
    pcb.send({
      type: 'setHoveredModelComponent',
      unitId,
      componentId: 'component:u1',
      featureId: electricalPadIdSchema.parse('pad:nope'),
    });
    expect(unit(modelInteraction)).toMatchObject({ hoveredComponentId: 'component:u1', hoveredFeatureId: undefined });
    pcb.send({ type: 'setHoveredModelComponent', unitId, componentId: 'component:u1', featureId: pad });
    expect(unit(modelInteraction).hoveredFeatureId).toBe('pad:u1.1');
    pcb.send({ type: 'setHoveredModelComponent', unitId, componentId: undefined });
    expect(unit(modelInteraction)).toMatchObject({ hoveredComponentId: undefined, hoveredFeatureId: undefined });
  });
});
