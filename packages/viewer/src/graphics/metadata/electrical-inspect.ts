import type {
  ElectricalBoardId,
  ElectricalComponent,
  ElectricalComponentId,
  ElectricalLayer,
  ElectricalLayerId,
  ElectricalNet,
  ElectricalNetId,
  ElectricalPad,
  ElectricalPoint,
  ElectricalPolyline,
  ElectricalPour,
  ElectricalTrace,
  ElectricalVia,
  TauElectricalPayload,
} from '@taucad/electrical';
import type { GeometryComponentManifest } from '@taucad/types';
import { electricalDocument } from '#graphics/metadata/electrical-manifest.js';
import type { ElectricalFeatureId } from '#graphics/metadata/electrical-manifest.js';

/**
 * What the inspect surfaces read from an admitted electrical document: names, nets and the shapes of a net, by id.
 * Every text comes from the document, never from a producer's vocabulary (charter D3, I1), and is rendered as text.
 */

/** A pad, trace, via or pour id, as the inspect surfaces name it. @public */
export type BoardFeatureId = ElectricalFeatureId;
/** A net id of a board's document. @public */
export type BoardNetId = ElectricalNetId;
/** One net of a board's document. @public */
export type BoardNet = ElectricalNet;
/** A board's admitted electrical document. @public */
export type BoardDocument = TauElectricalPayload;

/**
 * The admitted document a manifest carries, typed; `undefined` for a manifest without one.
 *
 * @param manifest - A component manifest, or nothing.
 * @returns The document.
 * @public
 */
export const inspectedElectricalDocument = (
  manifest: Pick<GeometryComponentManifest, 'electrical'> | undefined,
): TauElectricalPayload | undefined => electricalDocument(manifest);

/**
 * Every object of a document by id, and each component's pads and each net's members.
 *
 * @public
 */
export type ElectricalLookup = Readonly<{
  components: ReadonlyMap<string, ElectricalComponent>;
  pads: ReadonlyMap<string, ElectricalPad>;
  traces: ReadonlyMap<string, ElectricalTrace>;
  vias: ReadonlyMap<string, ElectricalVia>;
  pours: ReadonlyMap<string, ElectricalPour>;
  nets: ReadonlyMap<string, ElectricalNet>;
  /** Each board's layers by id: two boards may both have `layer:top`. */
  layersByBoard: ReadonlyMap<string, ReadonlyMap<string, ElectricalLayer>>;
  /** The board an object without a `board` is on. */
  firstBoard: ElectricalBoardId | undefined;
  padsByComponent: ReadonlyMap<string, readonly ElectricalPad[]>;
  membersByNet: ReadonlyMap<string, ElectricalNetMembers>;
}>;

/**
 * The copper of one net.
 *
 * @public
 */
export type ElectricalNetMembers = Readonly<{
  pads: readonly ElectricalPad[];
  traces: readonly ElectricalTrace[];
  vias: readonly ElectricalVia[];
  pours: readonly ElectricalPour[];
}>;

const lookupCache = new WeakMap<TauElectricalPayload, ElectricalLookup>();

type MutableMembers = {
  pads: ElectricalPad[];
  traces: ElectricalTrace[];
  vias: ElectricalVia[];
  pours: ElectricalPour[];
};

const byId = <Item extends { readonly id: string }>(items: readonly Item[]): ReadonlyMap<string, Item> =>
  new Map(items.map((item) => [item.id, item]));

/**
 * The document's objects by id, built once per document.
 *
 * @param document - An admitted document.
 * @returns Its lookup.
 * @public
 */
export const electricalLookup = (document: TauElectricalPayload): ElectricalLookup => {
  const cached = lookupCache.get(document);
  if (cached !== undefined) {
    return cached;
  }
  const membersByNet = new Map<string, MutableMembers>(
    document.nets.map(({ id }) => [id, { pads: [], traces: [], vias: [], pours: [] }]),
  );
  const padsByComponent = new Map<string, ElectricalPad[]>();
  for (const pad of document.pads) {
    const pads = padsByComponent.get(pad.component) ?? [];
    pads.push(pad);
    padsByComponent.set(pad.component, pads);
    if (pad.net !== undefined) {
      membersByNet.get(pad.net)?.pads.push(pad);
    }
  }
  for (const trace of document.traces) {
    if (trace.net !== undefined) {
      membersByNet.get(trace.net)?.traces.push(trace);
    }
  }
  for (const via of document.vias) {
    if (via.net !== undefined) {
      membersByNet.get(via.net)?.vias.push(via);
    }
  }
  for (const pour of document.pours) {
    if (pour.net !== undefined) {
      membersByNet.get(pour.net)?.pours.push(pour);
    }
  }
  const lookup: ElectricalLookup = {
    components: byId(document.components),
    pads: byId(document.pads),
    traces: byId(document.traces),
    vias: byId(document.vias),
    pours: byId(document.pours),
    nets: byId(document.nets),
    layersByBoard: new Map(document.boards.map(({ id, layers }) => [id, byId(layers)])),
    firstBoard: document.boards[0]?.id,
    padsByComponent,
    membersByNet,
  };
  lookupCache.set(document, lookup);
  return lookup;
};

/**
 * What kind of board feature an id names, from its class prefix.
 *
 * @param id - A feature id.
 * @returns `pad`, `trace`, `via` or `pour`.
 * @public
 */
export const electricalFeatureKind = (id: ElectricalFeatureId): 'pad' | 'trace' | 'via' | 'pour' => {
  if (id.startsWith('pad:')) {
    return 'pad';
  }
  if (id.startsWith('trace:')) {
    return 'trace';
  }
  return id.startsWith('via:') ? 'via' : 'pour';
};

/**
 * The net a board feature belongs to.
 *
 * @param document - An admitted document.
 * @param featureId - A pad, trace, via or pour of it.
 * @returns The net id, or `undefined` for an unconnected feature or one the document lacks.
 * @public
 */
export const electricalFeatureNet = (
  document: TauElectricalPayload,
  featureId: ElectricalFeatureId,
): ElectricalNetId | undefined => {
  const lookup = electricalLookup(document);
  const feature =
    lookup.pads.get(featureId) ??
    lookup.traces.get(featureId) ??
    lookup.vias.get(featureId) ??
    lookup.pours.get(featureId);
  return feature?.net;
};

/**
 * The display unit lengths are read in: its symbol and the metres one of it spans.
 *
 * @public
 */
export type ElectricalLengthUnit = Readonly<{ symbol: string; metersPerUnit: number }>;

/** Millimetres, the document's own unit and the default. @public */
export const millimeterLengthUnit: ElectricalLengthUnit = { symbol: 'mm', metersPerUnit: 0.001 };

/**
 * A board length in the display unit, to at most three decimals: `0.15 mm`, `5.906 mil`.
 *
 * @param millimeters - The length in millimetres.
 * @param unit - The display unit; millimetres by default.
 * @returns The length with its unit.
 * @public
 */
export const formatBoardLength = (millimeters: number, unit: ElectricalLengthUnit = millimeterLengthUnit): string => {
  const value = (millimeters * 0.001) / unit.metersPerUnit;
  return `${Number(value.toFixed(3)).toString()} ${unit.symbol}`;
};

/**
 * The length of a polyline, in its own unit.
 *
 * @param points - Flat `[x0, y0, x1, y1, …]`.
 * @returns The sum of its segments.
 * @public
 */
export const polylineLength = (points: ElectricalPolyline): number => {
  let length = 0;
  for (let index = 2; index + 1 < points.length; index += 2) {
    length += Math.hypot(points[index]! - points[index - 2]!, points[index + 1]! - points[index - 1]!);
  }
  return length;
};

/**
 * The board an object is on: its own, or the first board when it names none.
 *
 * @param lookup - The document's lookup.
 * @param object - A component, trace, via or pour.
 * @returns The board id, or `undefined` for a document without boards.
 * @public
 */
export const electricalBoardOf = (
  lookup: ElectricalLookup,
  object: Readonly<{ board?: ElectricalBoardId }>,
): ElectricalBoardId | undefined => object.board ?? lookup.firstBoard;

/**
 * The board a pad is on: its part's.
 *
 * @param lookup - The document's lookup.
 * @param pad - The pad.
 * @returns The board id, or `undefined` for a document without boards.
 * @public
 */
export const electricalPadBoard = (lookup: ElectricalLookup, pad: ElectricalPad): ElectricalBoardId | undefined =>
  electricalBoardOf(lookup, lookup.components.get(pad.component) ?? {});

/**
 * The board a view of the document shows: the one it names, or the first board when it names none or one the document
 * lacks, as the hit index picks it.
 *
 * @param document - An admitted document.
 * @param board - The board the view names, if any.
 * @returns The board id, or `undefined` for a document without boards.
 * @public
 */
export const electricalDisplayedBoard = (
  document: TauElectricalPayload,
  board: string | undefined,
): ElectricalBoardId | undefined => (document.boards.find(({ id }) => id === board) ?? document.boards[0])?.id;

/**
 * A layer's name on one board.
 *
 * @param lookup - The document's lookup.
 * @param board - The board the layer is on.
 * @param id - The layer id.
 * @returns The layer's name, or its id when that board has no such layer.
 * @public
 */
export const electricalLayerName = (
  lookup: ElectricalLookup,
  board: ElectricalBoardId | undefined,
  id: ElectricalLayerId,
): string => (board === undefined ? undefined : lookup.layersByBoard.get(board)?.get(id))?.name ?? id;

/**
 * A net's name, or what to call a feature that has none.
 *
 * @param lookup - The document's lookup.
 * @param id - The net, or nothing.
 * @returns The name to show.
 * @public
 */
export const electricalNetName = (lookup: ElectricalLookup, id: ElectricalNetId | undefined): string =>
  id === undefined ? 'No net' : (lookup.nets.get(id)?.name ?? id);

/**
 * What the pointer is over in a board view, or what is selected: a part, and a pad, trace, via or pour.
 *
 * @public
 */
export type ElectricalInspectTarget = Readonly<{
  componentId?: string;
  featureId?: ElectricalFeatureId;
}>;

const isSameTarget = (left: ElectricalInspectTarget, right: ElectricalInspectTarget): boolean =>
  left.componentId === right.componentId && left.featureId === right.featureId;

/**
 * What a click on a board selects. It takes the topmost object under it, or nothing when that is selected already, as a
 * click on a selected part does. A repeated click steps from the selected object to the next one under it, and after the
 * last one selects nothing.
 *
 * @param candidates - Everything under the click, best first.
 * @param input - What is selected now, and whether the click repeats the last one over the same objects.
 * @returns The object to select, or `undefined` to clear the selection.
 * @public
 */
export const electricalClickTarget = <Candidate extends ElectricalInspectTarget>(
  candidates: readonly Candidate[],
  { selected, isRepeat }: Readonly<{ selected: ElectricalInspectTarget; isRepeat: boolean }>,
): Candidate | undefined => {
  const selectedIndex = candidates.findIndex((candidate) => isSameTarget(candidate, selected));
  if (isRepeat) {
    return candidates[selectedIndex + 1];
  }
  return selectedIndex === 0 ? undefined : candidates[0];
};

/**
 * The hover label for a board object: its name, and a quieter second line. A pad is named by its part with
 * `pin 3 · GND`; a trace by its net with `Top copper · 0.25 mm`; a via and a pour by their net; a part alone by its
 * designator with its value or part number.
 *
 * @param document - An admitted document.
 * @param target - The part and feature under the pointer.
 * @param unit - The display unit for widths; millimetres by default.
 * @returns The label, or `undefined` when the document has neither.
 * @public
 */
export const describeElectricalObject = (
  document: TauElectricalPayload,
  target: ElectricalInspectTarget,
  unit: ElectricalLengthUnit = millimeterLengthUnit,
): Readonly<{ name: string; detail?: string }> | undefined => {
  const lookup = electricalLookup(document);
  const { featureId, componentId } = target;
  if (featureId !== undefined) {
    const pad = lookup.pads.get(featureId);
    if (pad !== undefined) {
      const part = lookup.components.get(pad.component)?.refdes ?? pad.component;
      const net = pad.net === undefined ? undefined : electricalNetName(lookup, pad.net);
      return { name: part, detail: net === undefined ? `pin ${pad.pin}` : `pin ${pad.pin} · ${net}` };
    }
    const trace = lookup.traces.get(featureId);
    if (trace !== undefined) {
      return {
        name: electricalNetName(lookup, trace.net),
        detail: `${electricalLayerName(lookup, electricalBoardOf(lookup, trace), trace.layer)} · ${formatBoardLength(trace.width, unit)}`,
      };
    }
    const via = lookup.vias.get(featureId);
    if (via !== undefined) {
      return { name: electricalNetName(lookup, via.net), detail: `Via · ${formatBoardLength(via.diameter, unit)}` };
    }
    const pour = lookup.pours.get(featureId);
    if (pour !== undefined) {
      return {
        name: electricalNetName(lookup, pour.net),
        detail: `${electricalLayerName(lookup, electricalBoardOf(lookup, pour), pour.layer)} pour`,
      };
    }
  }
  const component = componentId === undefined ? undefined : lookup.components.get(componentId);
  if (component === undefined) {
    return undefined;
  }
  const detail = component.value ?? component.mpn;
  return detail === undefined ? { name: component.refdes } : { name: component.refdes, detail };
};

const degrees = Math.PI / 180;

/**
 * The four corners of a rectangle centred at `at`, `size` wide and high before a counter-clockwise rotation.
 *
 * @param at - The centre.
 * @param size - Width and height.
 * @param rotation - Degrees, counter-clockwise.
 * @returns The corners as one flat ring.
 * @public
 */
export const rotatedRectangle = (at: ElectricalPoint, size: ElectricalPoint, rotation = 0): ElectricalPolyline => {
  const [cos, sin] = [Math.cos(rotation * degrees), Math.sin(rotation * degrees)];
  const [halfWidth, halfHeight] = [size[0] / 2, size[1] / 2];
  return [
    [-halfWidth, -halfHeight],
    [halfWidth, -halfHeight],
    [halfWidth, halfHeight],
    [-halfWidth, halfHeight],
  ].flatMap(([x = 0, y = 0]) => [at[0] + x * cos - y * sin, at[1] + x * sin + y * cos]);
};

/**
 * A part's body on the board: its declared size about its centre, rotated, or, without a size, the box around its pads.
 *
 * @param lookup - The document's lookup.
 * @param component - The part.
 * @returns The body's outline, or `undefined` when the part declares no size and has no pad with copper.
 * @public
 */
export const componentOutline = (
  lookup: ElectricalLookup,
  component: ElectricalComponent,
): ElectricalPolyline | undefined => {
  if (component.size !== undefined) {
    return rotatedRectangle(component.at, component.size, component.rotation);
  }
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const pad of lookup.padsByComponent.get(component.id) ?? []) {
    const { shape } = pad;
    const ring =
      shape.type === 'circle'
        ? rotatedRectangle(shape.at, [shape.diameter, shape.diameter])
        : shape.type === 'rect'
          ? rotatedRectangle(shape.at, shape.size, shape.rotation)
          : shape.type === 'polygon'
            ? shape.rings.flat()
            : [];
    for (let index = 0; index + 1 < ring.length; index += 2) {
      [minX, minY] = [Math.min(minX, ring[index]!), Math.min(minY, ring[index + 1]!)];
      [maxX, maxY] = [Math.max(maxX, ring[index]!), Math.max(maxY, ring[index + 1]!)];
    }
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, minY, maxX, maxY, minX, maxY] : undefined;
};

/**
 * Whether a point lies inside a closed ring (even-odd).
 *
 * @param ring - Flat ring coordinates.
 * @param point - The point.
 * @returns `true` inside.
 */
const ringContains = (ring: ElectricalPolyline, [x, y]: ElectricalPoint): boolean => {
  let inside = false;
  const count = Math.floor(ring.length / 2);
  for (let index = 0, previous = count - 1; index < count; previous = index++) {
    const [xi, yi, xj, yj] = [ring[index * 2]!, ring[index * 2 + 1]!, ring[previous * 2]!, ring[previous * 2 + 1]!];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
};

/**
 * The part whose body is under a board point, among the parts on the side the board is seen from; the smallest wins,
 * so a part inside another's outline can still be pointed at.
 *
 * @param document - An admitted document.
 * @param query - The point in board millimetres, the side the board is seen from and, for a view of one board, that
 * board: a part of another board is never found there.
 * @returns The part's id, or `undefined`.
 * @public
 */
export const electricalComponentAt = (
  document: TauElectricalPayload,
  query: Readonly<{ point: ElectricalPoint; side: 'top' | 'bottom'; board?: ElectricalBoardId }>,
): ElectricalComponentId | undefined => {
  const lookup = electricalLookup(document);
  let best: { readonly id: ElectricalComponentId; readonly area: number } | undefined;
  for (const component of document.components) {
    if (component.side !== query.side && component.side !== 'unknown') {
      continue;
    }
    if (query.board !== undefined && electricalBoardOf(lookup, component) !== query.board) {
      continue;
    }
    const outline = componentOutline(lookup, component);
    if (outline === undefined || !ringContains(outline, query.point)) {
      continue;
    }
    const area = Math.abs(ringArea(outline));
    if (best === undefined || area < best.area) {
      best = { id: component.id, area };
    }
  }
  return best?.id;
};

const ringArea = (ring: ElectricalPolyline): number => {
  let area = 0;
  const count = Math.floor(ring.length / 2);
  for (let index = 0, previous = count - 1; index < count; previous = index++) {
    area += ring[previous * 2]! * ring[index * 2 + 1]! - ring[index * 2]! * ring[previous * 2 + 1]!;
  }
  return area / 2;
};
