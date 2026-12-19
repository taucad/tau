/*
 * The layers of a 2D board drawing (electronics viewer charter W9): which ones a pane shows, which one is active, and
 * whether the others are dimmed. The drawing is never edited for this (charter AR7): a stylesheet in the viewer's shadow
 * root hides and dims by `data-tau-layer`, and "Dim others" raises the active layer's elements to the end of their own
 * parents, which it puts back when dimming stops.
 */
import { electricalSvgAttributes } from '@taucad/electrical';
import type { ElectricalLayerId, TauElectricalPayload } from '@taucad/electrical';

/**
 * A pane's choice of layers: the layer ids it hides, the layer a person made active, and whether "Dim others" is on.
 * Persisted per pane with the view record.
 *
 * @public
 */
export type SvgLayerView = Readonly<{
  /** Layer ids (`layer:top`) this pane does not draw. */
  hidden: readonly ElectricalLayerId[];
  /** The active copper layer a person chose; absent, the first drawn copper layer on the side seen is active. */
  active?: ElectricalLayerId;
  /** Whether every copper layer but the active one is dimmed, with the active one painted above them. */
  dim: boolean;
}>;

/**
 * One layer the drawing's electrical document lists, with what the drawing holds of it.
 *
 * @public
 */
export type SvgDrawnLayer = Readonly<{
  id: ElectricalLayerId;
  name: string;
  /** The document's layer kind: `copper`, `mask`, `silkscreen`, `paste`, `fabrication`, `courtyard`, `edge`, `drill`, `through` or `unknown`. */
  kind: string;
  side?: 'top' | 'inner' | 'bottom';
  /** How many drawn elements carry the layer's id; `0` for a layer the document lists and this picture does not draw. */
  count: number;
  /** The colour most of its elements are filled with (stroked, for an outline-only layer), as the drawing writes it. */
  color?: string;
}>;

/** The view a pane starts with: every layer drawn, nothing dimmed. @public */
export const defaultSvgLayerView: SvgLayerView = { hidden: [], dim: false };

/**
 * The layer presets the Layers section offers.
 *
 * @public
 */
export type SvgLayerPreset = 'all' | 'front' | 'back' | 'copper';

/** The presets in the order they are offered. @public */
export const svgLayerPresets: readonly SvgLayerPreset[] = ['all', 'front', 'back', 'copper'];

/** Layer kinds that belong to no side and stay with either side's preset: the board's edge, its holes and notes. */
const sharedKinds = new Set(['edge', 'drill', 'through', 'fabrication']);

/** What the Copper preset keeps besides copper: the holes and the board's edge, so the copper has its context. */
const copperContextKinds = new Set(['edge', 'drill', 'through']);

const inPreset = (layer: SvgDrawnLayer, preset: SvgLayerPreset): boolean => {
  switch (preset) {
    case 'all': {
      return true;
    }
    case 'front': {
      return layer.side === 'top' || (layer.side === undefined && sharedKinds.has(layer.kind));
    }
    case 'back': {
      return layer.side === 'bottom' || (layer.side === undefined && sharedKinds.has(layer.kind));
    }
    case 'copper': {
      return layer.kind === 'copper' || copperContextKinds.has(layer.kind);
    }
  }
};

/**
 * The layers a preset hides among those the picture draws.
 *
 * @param layers - The document's layers with what the drawing holds of each.
 * @param preset - The preset.
 * @returns The hidden layer ids, in the document's order; every drawn layer when the preset keeps none of them.
 * @public
 */
export const presetHiddenLayers = (layers: readonly SvgDrawnLayer[], preset: SvgLayerPreset): ElectricalLayerId[] =>
  layers.filter((layer) => layer.count > 0 && !inPreset(layer, preset)).map(({ id }) => id);

/**
 * Whether a preset leaves at least one drawn layer shown, so it can be chosen.
 *
 * @param layers - The document's layers with what the drawing holds of each.
 * @param preset - The preset.
 * @returns True when the preset shows a drawn layer.
 * @public
 */
export const isPresetAvailable = (layers: readonly SvgDrawnLayer[], preset: SvgLayerPreset): boolean =>
  layers.some((layer) => layer.count > 0 && inPreset(layer, preset));

/**
 * The preset whose drawn layers are exactly the ones shown, or `undefined` for a person's own choice ("Custom").
 *
 * @param layers - The document's layers with what the drawing holds of each.
 * @param view - The pane's layer view.
 * @returns The matching preset, the first in offer order when several draw the same.
 * @public
 */
export const matchingSvgLayerPreset = (
  layers: readonly SvgDrawnLayer[],
  view: SvgLayerView,
): SvgLayerPreset | undefined => {
  const hidden = new Set(view.hidden);
  const drawnHidden = layers.filter((layer) => layer.count > 0 && hidden.has(layer.id)).map(({ id }) => id);
  return svgLayerPresets.find((preset) => {
    const presetHidden = presetHiddenLayers(layers, preset);
    return (
      isPresetAvailable(layers, preset) &&
      presetHidden.length === drawnHidden.length &&
      presetHidden.every((id, index) => id === drawnHidden[index])
    );
  });
};

/**
 * The layers the picture draws and the pane shows: what a hit test may find (`ElectricalHitQuery.visibleLayers`).
 *
 * @param layers - The document's layers with what the drawing holds of each.
 * @param view - The pane's layer view.
 * @returns The visible layer ids, in the document's order.
 * @public
 */
export const visibleSvgLayers = (layers: readonly SvgDrawnLayer[], view: SvgLayerView): ElectricalLayerId[] => {
  const hidden = new Set(view.hidden);
  return layers.filter((layer) => layer.count > 0 && !hidden.has(layer.id)).map(({ id }) => id);
};

/**
 * The copper layers the active-layer chip steps through: drawn and shown, in the stack's order as seen from `side` (the
 * nearest first).
 *
 * @param layers - The document's layers with what the drawing holds of each.
 * @param view - The pane's layer view.
 * @param side - The side the board is seen from.
 * @returns The layer ids.
 * @public
 */
export const steppableSvgLayers = (
  layers: readonly SvgDrawnLayer[],
  view: SvgLayerView,
  side: 'top' | 'bottom',
): ElectricalLayerId[] => {
  const visible = new Set(visibleSvgLayers(layers, view));
  const copper = layers.filter((layer) => layer.kind === 'copper' && visible.has(layer.id)).map(({ id }) => id);
  return side === 'bottom' ? copper.toReversed() : copper;
};

/**
 * The active copper layer: the one a person chose while it is drawn and shown, else the nearest to the side seen.
 *
 * @param layers - The document's layers with what the drawing holds of each.
 * @param view - The pane's layer view.
 * @param side - The side the board is seen from.
 * @returns The active layer id, or `undefined` when no copper layer is shown.
 * @public
 */
export const activeSvgLayer = (
  layers: readonly SvgDrawnLayer[],
  view: SvgLayerView,
  side: 'top' | 'bottom',
): ElectricalLayerId | undefined => {
  const steppable = steppableSvgLayers(layers, view, side);
  return view.active !== undefined && steppable.includes(view.active) ? view.active : steppable[0];
};

/**
 * A pane's view with one layer shown or hidden. The last shown layer of the picture is never hidden.
 *
 * @param layers - The document's layers with what the drawing holds of each.
 * @param view - The pane's layer view.
 * @param change - The layer and whether it is shown.
 * @returns The new view, or `view` itself when nothing changes.
 * @public
 */
export const withSvgLayerShown = (
  layers: readonly SvgDrawnLayer[],
  view: SvgLayerView,
  change: Readonly<{ id: ElectricalLayerId; isShown: boolean }>,
): SvgLayerView => {
  const isHidden = view.hidden.includes(change.id);
  if (isHidden !== change.isShown) {
    return view;
  }
  if (change.isShown) {
    return { ...view, hidden: view.hidden.filter((id) => id !== change.id) };
  }
  const visible = visibleSvgLayers(layers, view);
  if (visible.length === 1 && visible[0] === change.id) {
    return view;
  }
  return { ...view, hidden: [...view.hidden, change.id] };
};

/**
 * Whether two layer views draw the same.
 *
 * @param left - One view.
 * @param right - The other.
 * @returns True when they hide the same layers, in any order, with the same active layer and dimming.
 * @public
 */
export const isSameSvgLayerView = (left: SvgLayerView, right: SvgLayerView): boolean =>
  left.dim === right.dim &&
  left.active === right.active &&
  left.hidden.length === right.hidden.length &&
  left.hidden.every((id) => right.hidden.includes(id));

/** A CSS string literal of untrusted text (I4): quotes, backslashes and line breaks escaped. */
const cssString = (value: string): string =>
  `"${value.replaceAll(/["\\]/gu, String.raw`\$&`).replaceAll(/[\n\r\f]/gu, String.raw`\a `)}"`;

/**
 * The elements of one layer. A group carrying a layer may hold elements of another (a plated hole's drill), so only
 * drawn elements, never groups, are matched.
 */
const layerSelector = (id: ElectricalLayerId): string => `[${electricalSvgAttributes.layer}=${cssString(id)}]:not(g)`;

/** The design token the dimmed layers take their opacity from (`packages/ui/src/styles/tokens.css`). @public */
export const dimmedOpacityToken = '--opacity-dimmed';

/**
 * The shadow root's layer stylesheet: the hidden layers are not displayed, and with "Dim others" every other shown
 * copper layer takes the dim token's opacity.
 *
 * @param layers - The document's layers with what the drawing holds of each.
 * @param view - The pane's layer view.
 * @param side - The side the board is seen from.
 * @returns The stylesheet's text; empty when the view changes nothing.
 * @public
 */
export const svgLayerStyleSheet = (
  layers: readonly SvgDrawnLayer[],
  view: SvgLayerView,
  side: 'top' | 'bottom',
): string => {
  const hidden = view.hidden.map((id) => `${layerSelector(id)} { display: none; }`);
  const active = activeSvgLayer(layers, view, side);
  const dimmed =
    view.dim && active !== undefined
      ? steppableSvgLayers(layers, view, side)
          .filter((id) => id !== active)
          .map((id) => `${layerSelector(id)} { opacity: var(${dimmedOpacityToken}); }`)
      : [];
  return [...hidden, ...dimmed].join('\n');
};

/** Fill and stroke values that paint nothing. */
const unpainted = new Set(['', 'none', 'transparent']);

const mostCommon = (values: readonly string[]): string | undefined => {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let best: string | undefined;
  for (const [value, count] of counts) {
    if (best === undefined || count > (counts.get(best) ?? 0)) {
      best = value;
    }
  }
  return best;
};

const paint = (element: Element, name: 'fill' | 'stroke'): string | undefined => {
  const value = element.getAttribute(name)?.trim();
  return value === undefined || unpainted.has(value.toLowerCase()) ? undefined : value;
};

/**
 * The document's layers for the board a drawing shows, with how many elements the drawing holds of each and the colour
 * they are drawn in.
 *
 * @param root - The drawing's root, or the element its content was injected into.
 * @param electrical - The drawing's admitted electrical document.
 * @param board - The board the drawing names (`data-tau-board`); the document's first board when it names none.
 * @returns The layers in the board's stack order; empty without a document or board.
 * @public
 */
export function readSvgDrawnLayers(
  root: Element,
  electrical: TauElectricalPayload | undefined,
  board: string | undefined,
): SvgDrawnLayer[] {
  const stack = (board === undefined ? electrical?.boards[0] : electrical?.boards.find(({ id }) => id === board))
    ?.layers;
  if (!stack) {
    return [];
  }
  const elements = new Map<string, Element[]>();
  for (const element of root.querySelectorAll(`[${electricalSvgAttributes.layer}]:not(g)`)) {
    const id = element.getAttribute(electricalSvgAttributes.layer) ?? '';
    const list = elements.get(id);
    if (list) {
      list.push(element);
    } else {
      elements.set(id, [element]);
    }
  }
  return stack.map((layer): SvgDrawnLayer => {
    const drawn = elements.get(layer.id) ?? [];
    const fills = drawn.flatMap((element) => paint(element, 'fill') ?? []);
    const color = mostCommon(fills.length > 0 ? fills : drawn.flatMap((element) => paint(element, 'stroke') ?? []));
    return {
      id: layer.id,
      name: layer.name,
      kind: layer.kind,
      ...(layer.side === undefined ? {} : { side: layer.side }),
      count: drawn.length,
      ...(color === undefined ? {} : { color }),
    };
  });
}

/** Each parent's children in the drawing's own order, recorded before the first raise. */
type ElementOrder = WeakMap<Element, readonly Element[]>;

/**
 * Raises one layer's elements above the rest, or puts every element back in the drawing's order.
 *
 * @public
 */
export type SvgLayerOrder = Readonly<{
  /**
   * Paint `layer`'s elements last within their own parents, after restoring any earlier raise; `undefined` restores the
   * drawing's order.
   */
  raise: (layer: ElectricalLayerId | undefined) => void;
}>;

/**
 * The paint order of an injected drawing. Elements move only within their own parent, so none leaves its group's
 * transform (a bottom view's mirror), and the drawing's order is put back exactly.
 *
 * @param root - The element the drawing was injected into.
 * @returns The order's control.
 * @public
 */
export function createSvgLayerOrder(root: Element): SvgLayerOrder {
  const original: ElementOrder = new WeakMap();
  const raised = new Set<Element>();
  let current: ElectricalLayerId | undefined;
  const restore = (): void => {
    for (const parent of raised) {
      const children = original.get(parent);
      if (children) {
        for (const child of children) {
          parent.append(child);
        }
      }
    }
    raised.clear();
  };
  return {
    raise(layer) {
      if (layer === current) {
        return;
      }
      restore();
      current = layer;
      if (layer === undefined) {
        return;
      }
      const elements = [...root.querySelectorAll(layerSelector(layer))];
      for (const element of elements) {
        const parent = element.parentElement;
        if (parent && !raised.has(parent)) {
          original.set(parent, [...parent.children]);
          raised.add(parent);
        }
      }
      for (const element of elements) {
        element.parentElement?.append(element);
      }
    },
  };
}
