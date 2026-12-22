import { describe, expect, it } from 'vitest';
import { createElectricalHitIndex, electricalLayerIdSchema } from '@taucad/electrical';
import { extractSvgElectrical, screenSvgElectrical } from '#graphics/metadata/electrical-manifest.js';
import {
  activeSvgLayer,
  createSvgLayerOrder,
  defaultSvgLayerView,
  isPresetAvailable,
  matchingSvgLayerPreset,
  presetHiddenLayers,
  readSvgDrawnLayers,
  steppableSvgLayers,
  svgLayerStyleSheet,
  visibleSvgLayers,
  withSvgLayerShown,
} from '#graphics/svg/svg-layer-style.js';
import type { SvgDrawnLayer, SvgLayerView } from '#graphics/svg/svg-layer-style.js';
import drawing from '#graphics/svg/fixtures/pcb-electrical.svg?raw';

/*
 * The JST programmer board's top side as the PCB producer draws it (charter W3). The element counts per layer are the
 * producer's layer-count fixture for this view (`jst-layer-counts.json`, view `top`), recorded with W3.
 */
const producerCounts: Readonly<Record<string, number>> = {
  'layer:drill': 129,
  'layer:edge': 2,
  'layer:through': 125,
  'layer:top': 1290,
  'layer:top-mask': 1,
  'layer:top-silkscreen': 211,
};

const read = () => {
  const screened = screenSvgElectrical(drawing);
  const root = new DOMParser().parseFromString(screened.content, 'image/svg+xml').documentElement;
  const electrical = extractSvgElectrical(root, screened);
  return { root, electrical, layers: readSvgDrawnLayers(root, electrical, 'board:0') };
};

/** A layer id as the electrical document writes it. */
const layerId = (text: string) => electricalLayerIdSchema.parse(text);

const layer = (id: string, rest: Partial<SvgDrawnLayer> = {}): SvgDrawnLayer => ({
  id: layerId(id),
  name: id,
  kind: 'copper',
  count: 1,
  ...rest,
});

/** An engineering view's stack: four copper layers drawn, a mask on each side and the shared layers. */
const stack: readonly SvgDrawnLayer[] = [
  layer('layer:top-silkscreen', { kind: 'silkscreen', side: 'top' }),
  layer('layer:top-mask', { kind: 'mask', side: 'top' }),
  layer('layer:top', { side: 'top' }),
  layer('layer:inner1', { side: 'inner' }),
  layer('layer:inner2', { side: 'inner', count: 0 }),
  layer('layer:bottom', { side: 'bottom' }),
  layer('layer:bottom-mask', { kind: 'mask', side: 'bottom' }),
  layer('layer:through', { kind: 'through' }),
  layer('layer:drill', { kind: 'drill' }),
  layer('layer:edge', { kind: 'edge' }),
];

describe('the drawing’s layers', () => {
  it('counts the drawn elements of each layer as the producer recorded them, and lists the layers it does not draw', () => {
    const { layers } = read();
    const drawn = Object.fromEntries(layers.filter(({ count }) => count > 0).map(({ id, count }) => [id, count]));
    expect(drawn).toEqual(producerCounts);
    // The document lists every layer a view can draw; this top view draws no inner or bottom copper.
    expect(layers.filter(({ count }) => count === 0).map(({ id }) => id)).toEqual(
      expect.arrayContaining(['layer:inner1', 'layer:inner2', 'layer:bottom']),
    );
  });

  it('takes each swatch from the colour most of the layer’s elements are drawn in', () => {
    const { layers } = read();
    const colorOf = (id: string) => layers.find((entry) => entry.id === id)?.color;
    expect(colorOf('layer:top-mask')).toBe('rgb(34, 82, 31)');
    expect(colorOf('layer:through')).toBe('rgb(219, 173, 82)');
    expect(colorOf('layer:inner1')).toBeUndefined();
  });
});

describe('the layer stylesheet', () => {
  it('hides exactly the elements of a hidden layer, never a group holding another layer', () => {
    const { root, layers } = read();
    const css = svgLayerStyleSheet(layers, { hidden: [layerId('layer:through')], dim: false }, 'top');
    expect(css).toBe('[data-tau-layer="layer:through"]:not(g) { display: none; }');
    const selector = css.slice(0, css.indexOf(' {'));
    expect(root.querySelectorAll(selector)).toHaveLength(producerCounts['layer:through']!);
  });

  it('escapes a layer id that would end the selector (I4)', () => {
    expect(svgLayerStyleSheet(stack, { hidden: [layerId('layer:"] *{x}\n')], dim: false }, 'top')).toBe(
      String.raw`[data-tau-layer="layer:\"] *{x}\a "]:not(g) { display: none; }`,
    );
  });

  it('dims every shown copper layer but the active one to the dim token', () => {
    const css = svgLayerStyleSheet(
      stack,
      { hidden: [layerId('layer:bottom')], active: layerId('layer:inner1'), dim: true },
      'top',
    );
    expect(css.split('\n')).toEqual([
      '[data-tau-layer="layer:bottom"]:not(g) { display: none; }',
      '[data-tau-layer="layer:top"]:not(g) { opacity: var(--opacity-dimmed); }',
    ]);
    expect(svgLayerStyleSheet(stack, defaultSvgLayerView, 'top')).toBe('');
  });
});

describe('the layer view', () => {
  it('never hides the last shown layer', () => {
    const two = [layer('layer:top'), layer('layer:edge', { kind: 'edge' })];
    const one = withSvgLayerShown(two, defaultSvgLayerView, { id: layerId('layer:top'), isShown: false });
    expect(one.hidden).toEqual(['layer:top']);
    expect(withSvgLayerShown(two, one, { id: layerId('layer:edge'), isShown: false })).toBe(one);
    expect(withSvgLayerShown(two, one, { id: layerId('layer:top'), isShown: true }).hidden).toEqual([]);
  });

  it('sets each preset’s layers and calls any other choice Custom', () => {
    expect(presetHiddenLayers(stack, 'all')).toEqual([]);
    expect(presetHiddenLayers(stack, 'front')).toEqual(['layer:inner1', 'layer:bottom', 'layer:bottom-mask']);
    expect(presetHiddenLayers(stack, 'back')).toEqual([
      'layer:top-silkscreen',
      'layer:top-mask',
      'layer:top',
      'layer:inner1',
    ]);
    expect(presetHiddenLayers(stack, 'copper')).toEqual([
      'layer:top-silkscreen',
      'layer:top-mask',
      'layer:bottom-mask',
    ]);
    for (const preset of ['all', 'front', 'back', 'copper'] as const) {
      expect(matchingSvgLayerPreset(stack, { hidden: presetHiddenLayers(stack, preset), dim: false })).toBe(preset);
    }
    expect(matchingSvgLayerPreset(stack, { hidden: [layerId('layer:edge')], dim: false })).toBeUndefined();
    // A layer the picture does not draw does not make a choice Custom.
    expect(matchingSvgLayerPreset(stack, { hidden: [layerId('layer:inner2')], dim: false })).toBe('all');
    expect(isPresetAvailable([layer('layer:top', { side: 'top' })], 'back')).toBe(false);
  });

  it('steps the shown copper layers from the side seen, and keeps a chosen layer active while it is shown', () => {
    const view: SvgLayerView = { hidden: [layerId('layer:inner1')], dim: false };
    expect(steppableSvgLayers(stack, view, 'top')).toEqual(['layer:top', 'layer:bottom']);
    expect(steppableSvgLayers(stack, view, 'bottom')).toEqual(['layer:bottom', 'layer:top']);
    expect(activeSvgLayer(stack, view, 'bottom')).toBe('layer:bottom');
    expect(activeSvgLayer(stack, { ...view, active: layerId('layer:top') }, 'bottom')).toBe('layer:top');
    expect(activeSvgLayer(stack, { ...view, active: layerId('layer:inner1') }, 'top')).toBe('layer:top');
  });

  it('removes a hidden layer from hit testing', () => {
    const { electrical, layers } = read();
    const index = createElectricalHitIndex(electrical!, { board: undefined });
    const top = electricalLayerIdSchema.parse('layer:top');
    const pad = electrical!.pads.find(({ layers: padLayers, shape }) => padLayers.includes(top) && 'at' in shape);
    const at = pad && 'at' in pad.shape ? pad.shape.at : ([0, 0] as const);
    const hits = (view: SvgLayerView) =>
      index.hitTest(at, {
        side: 'top',
        visibleLayers: visibleSvgLayers(layers, view),
      });
    expect(hits(defaultSvgLayerView).some(({ id }) => id === pad!.id)).toBe(true);
    expect(hits({ hidden: [layerId('layer:top')], dim: false }).some(({ layer: hit }) => hit === top)).toBe(false);
  });
});

describe('the paint order', () => {
  it('raises the active layer within its parents and puts the drawing’s order back', () => {
    const { root } = read();
    const order = () => [...root.querySelectorAll('[data-tau-layer]')];
    const before = order();
    const raise = createSvgLayerOrder(root);
    raise.raise(layerId('layer:top-mask'));
    const raised = order();
    expect(raised).not.toEqual(before);
    expect(root.querySelector<SVGElement>(':scope > :last-child')?.dataset['tauLayer']).toBe('layer:top-mask');
    raise.raise(layerId('layer:edge'));
    expect(root.querySelector<SVGElement>(':scope > :last-child')?.dataset['tauLayer']).toBe('layer:edge');
    raise.raise(undefined);
    expect(order()).toEqual(before);
  });
});
