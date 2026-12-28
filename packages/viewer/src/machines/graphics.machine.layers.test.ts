import { afterEach, describe, expect, it } from 'vitest';
import { createActor, createAsyncLogic, createCallbackLogic } from 'xstate';
import { electricalLayerIdSchema, electricalMarkerIdSchema } from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import type { Actor } from 'xstate';
import { issueMarkerIdSchema } from '#graphics/metadata/issue-marker-id.js';
import { graphicsMachine, selectSvgMarkerIds, selectSvgVisibleLayers } from '#machines/graphics.machine.js';
import type { SvgDrawnLayer } from '#graphics/svg/svg-layer-style.js';
import { electricalDocumentFixture } from '#graphics/metadata/electrical-manifest.test-utils.js';

type GraphicsActor = Actor<typeof graphicsMachine>;

const stoppable: GraphicsActor[] = [];

afterEach(() => {
  for (const actor of stoppable.splice(0)) {
    actor.stop();
  }
});

const content = '<svg data-tau-side="top"/>';
/** A layer id as the electrical document writes it. */
const layerId = (text: string) => electricalLayerIdSchema.parse(text);
const layers: readonly SvgDrawnLayer[] = [
  { id: layerId('layer:top'), name: 'Top copper', kind: 'copper', side: 'top', count: 3, color: '#c80' },
  { id: layerId('layer:bottom'), name: 'Bottom copper', kind: 'copper', side: 'bottom', count: 0 },
  { id: layerId('layer:edge'), name: 'Board edge', kind: 'edge', count: 1 },
];

/** A PCB pane that shows a drawing and has read its layers, as `SvgViewer` reports them. */
const pane = (): GraphicsActor => {
  const actor = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: {} },
  ).start();
  stoppable.push(actor);
  actor.send({ type: 'updateArtifact', artifact: { mimeType: 'image/svg+xml', content }, hash: 'svg-1' });
  actor.send({ type: 'svgLayersRead', content, side: 'top', layers });
  return actor;
};

describe('graphics layer view (charter W9)', () => {
  it('holds the drawn layers of the drawing on screen only', () => {
    const actor = pane();
    actor.send({ type: 'svgLayersRead', content: '<svg/>', side: 'bottom', layers: [] });
    expect(actor.getSnapshot().context.svgLayers).toEqual({ side: 'top', layers });
  });

  it('takes the drawn and shown layers out of hit testing as they are hidden', () => {
    const actor = pane();
    expect(selectSvgVisibleLayers(actor.getSnapshot())).toEqual(['layer:top', 'layer:edge']);
    actor.send({ type: 'setSvgLayerView', view: { hidden: [layerId('layer:edge')], dim: false } });
    expect(selectSvgVisibleLayers(actor.getSnapshot())).toEqual(['layer:top']);
  });

  it('refuses a view that hides every drawn layer', () => {
    const actor = pane();
    actor.send({ type: 'setSvgLayerView', view: { hidden: [layerId('layer:edge')], dim: false } });
    actor.send({ type: 'setSvgLayerView', view: { hidden: [layerId('layer:edge'), layerId('layer:top')], dim: true } });
    expect(actor.getSnapshot().context.svgLayerView).toEqual({ hidden: ['layer:edge'], dim: false });
  });

  it('adopts the view record’s layers and keeps them when the drawing is redrawn', () => {
    const actor = pane();
    actor.send({
      type: 'adoptSvgLayerView',
      view: { hidden: [layerId('layer:top')], active: layerId('layer:top'), dim: true },
    });
    actor.send({ type: 'updateArtifact', artifact: { mimeType: 'image/svg+xml', content: '<svg/>' }, hash: 'svg-2' });
    expect(actor.getSnapshot().context.svgLayerView).toEqual({ hidden: ['layer:top'], active: 'layer:top', dim: true });
  });
});

describe('graphics check markers (charter W6)', () => {
  const marker = (index: number) => ({
    id: electricalMarkerIdSchema.parse(`marker:${index}`),
    severity: 'error',
    message: 'Too close',
    at: [index, -index] as const,
    refs: [],
  });
  const withMarkers = (): GraphicsActor => {
    const actor = pane();
    actor.send({
      type: 'svgElectricalRead',
      content,
      electrical: { ...electricalDocumentFixture, markers: [marker(0), marker(1)] } as unknown as TauElectricalPayload,
    });
    return actor;
  };

  it('holds the drawing’s markers and offers their ids to the issues dock', () => {
    const actor = withMarkers();
    expect([...selectSvgMarkerIds(actor.getSnapshot())]).toEqual(['marker:0', 'marker:1']);
    expect(selectSvgMarkerIds(actor.getSnapshot())).toBe(selectSvgMarkerIds(actor.getSnapshot()));
  });

  it('marks a revealed marker the drawing holds and ignores one it does not, with no view to frame it in', () => {
    const actor = withMarkers();
    actor.send({ type: 'revealSvgMarker', markerId: issueMarkerIdSchema.parse('marker:7') });
    expect(actor.getSnapshot().context.revealedSvgMarkerId).toBeUndefined();
    // No view is attached: there is nothing to frame, so nothing is marked.
    actor.send({ type: 'revealSvgMarker', markerId: issueMarkerIdSchema.parse('marker:1') });
    expect(actor.getSnapshot().context.revealedSvgMarkerId).toBeUndefined();
  });

  it('frames the marker in the attached view, and forgets it and the markers when the view goes (I11)', () => {
    const actor = pane();
    const received: unknown[] = [];
    actor.send({
      type: 'svgViewAttached',
      viewId: 'v',
      adapter: createCallbackLogic(({ receive }) => {
        receive((message) => received.push(message));
      }),
    });
    actor.send({
      type: 'svgElectricalRead',
      content,
      electrical: { ...electricalDocumentFixture, markers: [marker(0), marker(1)] } as unknown as TauElectricalPayload,
    });
    actor.send({ type: 'revealSvgMarker', markerId: issueMarkerIdSchema.parse('marker:1') });
    expect(actor.getSnapshot().context.revealedSvgMarkerId).toBe('marker:1');
    expect(received).toEqual([{ type: 'frameBoard', rect: [1 - 3, -1 - 3, 1 + 3, -1 + 3] }]);
    actor.send({ type: 'svgViewDetached', viewId: 'v' });
    expect(actor.getSnapshot().context.revealedSvgMarkerId).toBeUndefined();
    expect(actor.getSnapshot().context.svgMarkers).toEqual([]);
  });

  it('turns the markers off and on', () => {
    const actor = withMarkers();
    expect(actor.getSnapshot().context.isSvgMarkersShown).toBe(true);
    actor.send({ type: 'setSvgMarkersShown', isShown: false });
    expect(actor.getSnapshot().context.isSvgMarkersShown).toBe(false);
  });
});
