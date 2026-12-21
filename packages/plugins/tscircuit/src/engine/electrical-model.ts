/**
 * Tau's electrical metadata for a tscircuit board (electronics viewer charter W2): the `TAU_electrical` document, built
 * from settled circuit JSON, and the `TAU_cad_topology` components that give every placed part and the board one id.
 *
 * {@link electricalModelOf} is pure: circuit JSON in, a kernel-neutral document out, in board millimetres (x right, y up,
 * seen from the top, rounded to 1 µm). Nets come from tscircuit's own connectivity map, so a pad, trace or via is on the
 * net its source declarations put it on. {@link attachElectricalMetadata} writes both extensions onto the board's glTF
 * document, and {@link glbMetadataIssues} checks them on the bytes that were written. It lives in the lazily loaded
 * engine so the toolkit stays small.
 */

import type { Document, Node, mat4 } from '@gltf-transform/core';
import {
  electricalBoardIdSchema,
  electricalComponentIdSchema,
  electricalLayerIdSchema,
  electricalMarkerIdSchema,
  electricalNetIdSchema,
  electricalPadIdSchema,
  electricalPourIdSchema,
  electricalTraceIdSchema,
  electricalViaIdSchema,
  serializeElectrical,
  validateTauElectrical,
} from '@taucad/electrical';
import type {
  ElectricalBoard,
  ElectricalBoardBinding,
  ElectricalComponent,
  ElectricalLayer,
  ElectricalLayerId,
  ElectricalMarker,
  ElectricalNet,
  ElectricalNetId,
  ElectricalObjectId,
  ElectricalPad,
  ElectricalPoint,
  ElectricalPolyline,
  ElectricalPour,
  ElectricalShape,
  ElectricalTrace,
  ElectricalVia,
  TauElectricalPayload,
} from '@taucad/electrical';
import {
  TauCadTopology,
  TauElectrical,
  formatNamedComponentId,
  uniqueComponentId,
  validateTauCadTopology,
} from '@taucad/geometry-core';
import type {
  TauCadTopologyComponent,
  TauCadTopologyDocumentBounds,
  TauCadTopologyPayload,
  TauCadTopologyPrimitiveRef,
} from '@taucad/geometry-core';
import { tauCadTopologyExtension, tauElectricalExtension } from '@taucad/runtime/types';
import type { JSONObject } from '@taucad/runtime/types';
import { getFullConnectivityMapFromCircuitJson } from 'circuit-json-to-connectivity-map';
import { circlePoints, ringPoints, roundedRectPoints, wireTaperOf } from '#engine/arcs.js';
import type { AnyCircuitElement } from 'circuit-json';

type Element = { readonly type: string } & Readonly<Record<string, unknown>>;

/** Who wrote the document: provenance only, readers never branch on it. */
export type ElectricalProducer = { readonly name: string; readonly version: string };

/** How much of the circuit's copper the document resolved, counted over circuit JSON elements. */
export type ElectricalCoverage = {
  readonly pads: { readonly total: number; readonly withComponent: number; readonly withNet: number };
  readonly traces: { readonly total: number; readonly withNet: number };
  readonly vias: { readonly total: number; readonly withNet: number };
  readonly pours: { readonly total: number; readonly withNet: number };
};

/**
 * The board frame to the `pcb` node's space: the converter's scene is Y-up millimetres with board x mirrored
 * (`[-x, height, y]`), the frame `board-geometry.ts` builds its slabs in. Column-major.
 */
const boardToPcbNode: mat4 = [-1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1];

/** The topology id of the board; parts take the slug of their designator. */
const boardComponentName = 'Board';

// =============================================================================
// Circuit JSON readers
// =============================================================================

const stringOf = (element: Element | undefined, key: string): string | undefined => {
  const value = element?.[key];
  return typeof value === 'string' ? value : undefined;
};

const numberOf = (element: Element | undefined, key: string): number | undefined => {
  const value = element?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

const pointOf = (value: unknown): { x: number; y: number } | undefined => {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { x, y } = value as { x?: unknown; y?: unknown };
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)
    ? { x, y }
    : undefined;
};

/** The circuit JSON ids an element carries, by their own keys: the opaque `source` of an object. */
const idsOf = (element: Element, keys: readonly string[]): Record<string, string> =>
  Object.fromEntries(
    keys.flatMap((key) => (stringOf(element, key) === undefined ? [] : [[key, stringOf(element, key)!]])),
  );

/** Millimetres rounded to 1 µm. */
const mm = (value: number): number => Math.round(value * 1000) / 1000;

const at = (x: number, y: number): ElectricalPoint => [mm(x), mm(y)];

const ring = (points: readonly unknown[]): ElectricalPolyline =>
  points.flatMap((point) => {
    const xy = pointOf(point);
    return xy ? [mm(xy.x), mm(xy.y)] : [];
  });

/**
 * A circle as a ring, for outlines and cutouts, traced through points on it to the 3D board's tolerance
 * ({@link circlePoints}).
 * @param centre - The circle's centre.
 * @param radius - Its radius.
 * @returns The ring.
 */
const circleRing = (centre: { x: number; y: number }, radius: number): ElectricalPolyline =>
  ring(circlePoints(centre, radius));

/**
 * A rectangle as a ring, counter-clockwise from its bottom left corner (bottom right with rounded corners), rotated
 * about its centre by `rotation` degrees, its rounded corners traced as the 3D board traces them.
 * @param centre - The rectangle's centre.
 * @param size - Its width, height, turn in degrees and corner radius.
 * @returns The ring.
 */
const rectRing = (
  centre: { x: number; y: number },
  [width, height, rotation, radius = 0]: readonly [number, number, number, number?],
): ElectricalPolyline => {
  if (radius > 0) {
    return ring(roundedRectPoints({ center: centre, width, height, rotation, radius }));
  }
  const turn = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].flatMap(([u, v]) => {
    const [dx, dy] = [(u! * width) / 2, (v! * height) / 2];
    return [mm(centre.x + dx * cos - dy * sin), mm(centre.y + dx * sin + dy * cos)];
  });
};

// =============================================================================
// Layers
// =============================================================================

const copperLayerNames = (count: number): string[] => [
  'top',
  ...Array.from({ length: Math.max(0, count - 2) }, (_, index) => `inner${String(index + 1)}`),
  'bottom',
];

const layer = (
  name: string,
  [label, kind, side]: readonly [string, ElectricalLayer['kind'], ElectricalLayer['side']],
): ElectricalLayer => ({
  id: electricalLayerIdSchema.parse(`layer:${name}`),
  name: label,
  kind,
  ...(side === undefined ? {} : { side }),
});

/**
 * The board's stack, top to bottom: courtyard, silkscreen, paste, mask, the copper layers, then the same on the bottom.
 * After the stack come what is drawn through it or for the whole board: via barrels and plated holes, drill holes,
 * fabrication notes (which the drawing shows on both sides) and the edge. Every layer a PCB view can draw is listed,
 * whatever the view's options, so every view and the GLB carry the same document (charter I5).
 */
const boardLayers = (copperCount: number): ElectricalLayer[] => [
  layer('top-courtyard', ['Top courtyard', 'courtyard', 'top']),
  layer('top-silkscreen', ['Top silkscreen', 'silkscreen', 'top']),
  layer('top-paste', ['Top paste', 'paste', 'top']),
  layer('top-mask', ['Top mask', 'mask', 'top']),
  ...copperLayerNames(copperCount).map((name) => {
    const inner = /^inner(\d+)$/u.exec(name)?.[1];
    return inner === undefined
      ? layer(name, [name === 'top' ? 'Top copper' : 'Bottom copper', 'copper', name as 'top' | 'bottom'])
      : layer(name, [`Inner ${inner}`, 'copper', 'inner']);
  }),
  layer('bottom-mask', ['Bottom mask', 'mask', 'bottom']),
  layer('bottom-paste', ['Bottom paste', 'paste', 'bottom']),
  layer('bottom-silkscreen', ['Bottom silkscreen', 'silkscreen', 'bottom']),
  layer('bottom-courtyard', ['Bottom courtyard', 'courtyard', 'bottom']),
  layer('through', ['Vias and plated holes', 'through', undefined]),
  layer('drill', ['Drill holes', 'drill', undefined]),
  layer('fabrication', ['Fabrication notes', 'fabrication', undefined]),
  layer('edge', ['Board edge', 'edge', undefined]),
];

/** The number of copper layers: the most any board declares, and at least two. */
const copperCountOf = (pcbBoards: readonly Element[]): number =>
  Math.max(2, ...pcbBoards.map((board) => numberOf(board, 'num_layers') ?? 2));

/**
 * The layer stack the electrical document declares for a circuit's boards, to name the layers a drawing of it uses.
 *
 * @param circuitJson - The settled circuit JSON.
 * @returns The layers, top to bottom; `undefined` without a board.
 */
export const electricalLayersOf = (circuitJson: readonly Element[]): readonly ElectricalLayer[] | undefined => {
  const pcbBoards = circuitJson.filter((element) => element.type === 'pcb_board');
  return pcbBoards.length === 0 ? undefined : boardLayers(copperCountOf(pcbBoards));
};

/** A circuit JSON layer reference (`'top'` or `{ name: 'top' }`) as a name. */
const layerName = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return value;
  }
  return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'name') === 'string'
    ? (Reflect.get(value, 'name') as string)
    : undefined;
};

// =============================================================================
// Boards
// =============================================================================

const boardOutline = (board: Element, cutouts: readonly Element[]): ElectricalPolyline[] => {
  const outline = Array.isArray(board['outline']) ? ring(board['outline'] as unknown[]) : [];
  const centre = pointOf(board['center']) ?? { x: 0, y: 0 };
  const edge =
    outline.length >= 6
      ? outline
      : rectRing(centre, [
          numberOf(board, 'width') ?? 0,
          numberOf(board, 'height') ?? 0,
          0,
          numberOf(board, 'border_radius') ?? 0,
        ]);
  const holes = cutouts.flatMap((cutout): ElectricalPolyline[] => {
    const shape = stringOf(cutout, 'shape');
    const middle = pointOf(cutout['center']);
    if (shape === 'polygon' && Array.isArray(cutout['points'])) {
      return [ring(cutout['points'] as unknown[])];
    }
    if (shape === 'rect' && middle) {
      return [
        rectRing(middle, [
          numberOf(cutout, 'width') ?? 0,
          numberOf(cutout, 'height') ?? 0,
          numberOf(cutout, 'rotation') ?? 0,
          numberOf(cutout, 'corner_radius') ?? 0,
        ]),
      ];
    }
    if (shape === 'circle' && middle) {
      return [circleRing(middle, numberOf(cutout, 'radius') ?? 0)];
    }
    return [];
  });
  return [edge, ...holes.filter((hole) => hole.length >= 6)];
};

// =============================================================================
// Pads
// =============================================================================

const rect = (
  element: Element,
  [width, height, rotation, radius]: readonly [number?, number?, number?, number?],
): ElectricalShape => ({
  type: 'rect',
  at: at(numberOf(element, 'x') ?? 0, numberOf(element, 'y') ?? 0),
  size: [mm(width ?? 0), mm(height ?? 0)],
  ...(rotation ? { rotation } : {}),
  ...(radius ? { radius: mm(radius) } : {}),
});

const pill = (element: Element, [width, height, rotation]: readonly [number?, number?, number?]): ElectricalShape =>
  rect(element, [width, height, rotation, Math.min(width ?? 0, height ?? 0) / 2]);

/** A pad's copper in the document's four shapes: circles, rotated rounded rectangles (pills too) and polygons. */
const padShape = (element: Element): ElectricalShape => {
  const n = (key: string): number | undefined => numberOf(element, key);
  const x = n('x') ?? 0;
  const y = n('y') ?? 0;
  switch (stringOf(element, 'shape')) {
    case 'circle': {
      const diameter = n('outer_diameter') ?? 2 * (n('radius') ?? 0);
      return { type: 'circle', at: at(x, y), diameter: mm(diameter) };
    }
    case 'rect':
    case 'rotated_rect': {
      return rect(element, [n('width'), n('height'), n('ccw_rotation'), n('rect_border_radius') ?? n('corner_radius')]);
    }
    case 'pill':
    case 'oval':
    case 'rotated_pill': {
      return element.type === 'pcb_plated_hole'
        ? pill(element, [n('outer_width'), n('outer_height'), n('ccw_rotation')])
        : pill(element, [n('width'), n('height'), n('ccw_rotation')]);
    }
    case 'circular_hole_with_rect_pad':
    case 'pill_hole_with_rect_pad':
    case 'rotated_pill_hole_with_rect_pad': {
      return rect(element, [
        n('rect_pad_width'),
        n('rect_pad_height'),
        n('rect_ccw_rotation'),
        n('rect_border_radius'),
      ]);
    }
    case 'polygon': {
      return { type: 'polygon', rings: [ring((element['points'] as unknown[] | undefined) ?? [])] };
    }
    case 'hole_with_polygon_pad': {
      // The outline is relative to the pad's position.
      const outline = ((element['pad_outline'] as unknown[] | undefined) ?? []).flatMap((point) => {
        const xy = pointOf(point);
        return xy ? [{ x: x + xy.x, y: y + xy.y }] : [];
      });
      return { type: 'polygon', rings: [ring(outline)] };
    }
    default: {
      return { type: 'unknown' };
    }
  }
};

const padHole = (element: Element): ElectricalPad['hole'] => {
  if (element.type !== 'pcb_plated_hole') {
    return undefined;
  }
  const diameter = numberOf(element, 'hole_diameter');
  const width = numberOf(element, 'hole_width') ?? diameter;
  const height = numberOf(element, 'hole_height') ?? diameter;
  return width === undefined || height === undefined ? undefined : { size: [mm(width), mm(height)], plated: true };
};

// =============================================================================
// Traces
// =============================================================================

type Run = { readonly layer: string; readonly width: number; readonly points: number[] };

/**
 * A routed trace as same-layer, same-width runs. A via point ends a run; a width change starts the next run at the
 * shared point.
 */
const traceRuns = (trace: Element): Run[] => {
  const runs: Run[] = [];
  let current: Run | undefined;
  for (const point of Array.isArray(trace['route']) ? (trace['route'] as Element[]) : []) {
    const xy = pointOf(point);
    if (stringOf(point, 'route_type') !== 'wire' || !xy) {
      current = undefined;
      continue;
    }
    const name = layerName(point['layer']) ?? current?.layer ?? 'top';
    // A teardrop's taper keeps its trace's own width: the document's runs have one width each, and the narrow one is it.
    const taper = wireTaperOf(point);
    const width =
      (taper ? Math.min(taper.startWidth, taper.endWidth) : numberOf(point, 'width')) ??
      current?.width ??
      numberOf(trace, 'width') ??
      0;
    if (current?.layer !== name || current.width !== width) {
      const shared = current?.layer === name ? current.points.slice(-2) : [];
      current = { layer: name, width, points: shared };
      runs.push(current);
    }
    current.points.push(mm(xy.x), mm(xy.y));
  }
  return runs.filter((run) => run.points.length >= 4);
};

// =============================================================================
// Document
// =============================================================================

/** The id of an element, by its circuit JSON id field (`pcb_smtpad` → `pcb_smtpad_id`). */
const ownIdOf = (element: Element): string | undefined => stringOf(element, `${element.type}_id`);

const firstDisplayValue = (source: Element | undefined): string | undefined =>
  [
    'display_value',
    'display_resistance',
    'display_capacitance',
    'display_inductance',
    'display_frequency',
    'symbol_display_value',
  ]
    .map((key) => stringOf(source, key))
    .find((value) => value !== undefined && value.length > 0);

/** Natural order of designators: `R2` before `R10`. */
const naturalOrder = (left: string, right: string): number =>
  left.localeCompare(right, 'en', { numeric: true }) || (left < right ? -1 : left > right ? 1 : 0);

/**
 * Component ids by `pcb_component_id`: the slug of each part's designator, the convention replicad uses, so an id
 * survives a rebuild and any reordering of the source. Parts are minted in designator order, so a repeated slug's
 * `-2` suffix does not depend on element order either.
 */
const componentIdsOf = (
  elements: readonly Element[],
): Map<string, { readonly id: string; readonly refdes: string }> => {
  const sources = new Map(
    elements
      .filter((element) => element.type === 'source_component')
      .map((element) => [stringOf(element, 'source_component_id'), element]),
  );
  const parts = elements
    .filter((element) => element.type === 'pcb_component')
    .flatMap((element) => {
      const key = stringOf(element, 'pcb_component_id');
      const refdes = stringOf(sources.get(stringOf(element, 'source_component_id')), 'name');
      return key === undefined || refdes === undefined ? [] : [{ key, refdes }];
    })
    .toSorted((left, right) => naturalOrder(left.refdes, right.refdes) || naturalOrder(left.key, right.key));
  const used = new Map<string, number>([[formatNamedComponentId(boardComponentName, 0)!, 1]]);
  return new Map(
    parts.map(({ key, refdes }) => [
      key,
      { id: uniqueComponentId(formatNamedComponentId(refdes, 0) ?? 'component:part', used), refdes },
    ]),
  );
};

/** The id of the board's topology component, shared with no part (a part designated `Board` becomes `board-2`). */
export const boardComponentId = formatNamedComponentId(boardComponentName, 0)!;

/**
 * Build the electrical document of a settled circuit.
 *
 * @param circuitJson - The settled circuit JSON (the kernel's handle).
 * @param producer - Provenance written into the document.
 * @returns The document, and how much of the circuit's copper resolved to a component and a net; `undefined` without
 * a board.
 */
export const electricalModelOf = (
  circuitJson: readonly Element[],
  producer: ElectricalProducer,
): { readonly payload: TauElectricalPayload; readonly coverage: ElectricalCoverage } | undefined => {
  const byType = (type: string): Element[] => circuitJson.filter((element) => element.type === type);
  const pcbBoards = byType('pcb_board');
  if (pcbBoards.length === 0) {
    return undefined;
  }
  const copperCount = copperCountOf(pcbBoards);
  const layers = boardLayers(copperCount);
  const copperIds = new Map(
    copperLayerNames(copperCount).map((name) => [name, electricalLayerIdSchema.parse(`layer:${name}`)] as const),
  );
  const copperLayer = (value: unknown): ElectricalLayerId | undefined => copperIds.get(layerName(value) ?? '');
  const boards: ElectricalBoard[] = pcbBoards.map((board, index) => ({
    id: electricalBoardIdSchema.parse(`board:${String(index)}`),
    outline: boardOutline(board, byType('pcb_cutout')),
    thickness: mm(numberOf(board, 'thickness') ?? 1.6),
    layers,
  }));

  // Nets: tscircuit's connectivity from source declarations. A net is written when an authored `source_net` names it
  // or when it joins two pieces of copper; a pin on nothing else is unconnected.
  const connectivity = getFullConnectivityMapFromCircuitJson(circuitJson as AnyCircuitElement[]);
  const groupOf = (key: string | undefined): string | undefined =>
    key === undefined ? undefined : connectivity.getNetConnectedToId(key);
  const pads = [...byType('pcb_smtpad'), ...byType('pcb_plated_hole')];
  const traces = byType('pcb_trace');
  const vias = byType('pcb_via');
  const pours = byType('pcb_copper_pour');
  const copperGroups = new Map<Element, string | undefined>([
    ...[...pads, ...traces, ...vias].map((element) => [element, groupOf(ownIdOf(element))] as const),
    ...pours.map((pour) => [pour, groupOf(stringOf(pour, 'source_net_id'))] as const),
  ]);
  const members = new Map<string, number>();
  for (const group of copperGroups.values()) {
    if (group !== undefined) {
      members.set(group, (members.get(group) ?? 0) + 1);
    }
  }
  const namesByGroup = new Map<string, string[]>();
  for (const net of byType('source_net')) {
    const group = groupOf(stringOf(net, 'source_net_id'));
    const name = stringOf(net, 'name');
    if (group !== undefined && name !== undefined) {
      namesByGroup.set(group, [...(namesByGroup.get(group) ?? []), name].toSorted(naturalOrder));
    }
  }

  // Components and their pads.
  const componentIds = componentIdsOf(circuitJson);
  const sources = new Map(
    byType('source_component').map((element) => [stringOf(element, 'source_component_id'), element]),
  );
  const cads = new Map(byType('cad_component').map((element) => [stringOf(element, 'pcb_component_id'), element]));
  const sourcePorts = new Map(byType('source_port').map((element) => [stringOf(element, 'source_port_id'), element]));
  const pcbPorts = new Map(byType('pcb_port').map((element) => [stringOf(element, 'pcb_port_id'), element]));
  const components: ElectricalComponent[] = byType('pcb_component').flatMap((element) => {
    const key = stringOf(element, 'pcb_component_id');
    const identity = componentIds.get(key ?? '');
    if (key === undefined || identity === undefined) {
      return [];
    }
    const source = sources.get(stringOf(element, 'source_component_id'));
    const centre = pointOf(element['center']) ?? { x: 0, y: 0 };
    const [width, height] = [numberOf(element, 'width'), numberOf(element, 'height')];
    const kind = stringOf(source, 'ftype')?.replace(/^simple_/u, '');
    const value = firstDisplayValue(source);
    const mpn = stringOf(source, 'manufacturer_part_number');
    const manufacturer = stringOf(source, 'manufacturer');
    const footprint = stringOf(cads.get(key), 'footprinter_string');
    return [
      {
        id: electricalComponentIdSchema.parse(identity.id),
        refdes: identity.refdes,
        ...(kind ? { kind } : {}),
        ...(value ? { value } : {}),
        ...(mpn ? { mpn } : {}),
        ...(manufacturer ? { manufacturer } : {}),
        ...(footprint ? { footprint } : {}),
        side: layerName(element['layer']) === 'bottom' ? 'bottom' : 'top',
        at: at(centre.x, centre.y),
        rotation: mm(numberOf(element, 'rotation') ?? 0),
        ...(width === undefined || height === undefined ? {} : { size: [mm(width), mm(height)] as const }),
        source: idsOf(element, ['pcb_component_id', 'source_component_id']),
      },
    ];
  });

  const padRows = pads.flatMap((element) => {
    const identity = componentIds.get(stringOf(element, 'pcb_component_id') ?? '');
    if (identity === undefined) {
      return [];
    }
    const port = sourcePorts.get(stringOf(pcbPorts.get(stringOf(element, 'pcb_port_id')), 'source_port_id'));
    const hints = Array.isArray(element['port_hints']) ? (element['port_hints'] as unknown[]) : [];
    const pinNumber = numberOf(port, 'pin_number');
    const pin =
      pinNumber === undefined
        ? (stringOf(port, 'name') ?? hints.find((hint): hint is string => typeof hint === 'string') ?? '')
        : String(pinNumber);
    const xy = { x: numberOf(element, 'x') ?? 0, y: numberOf(element, 'y') ?? 0 };
    return [{ element, identity, port, pin, xy }];
  });
  // Pads are minted in component, pin and position order, so a repeated pin's `#2` does not depend on element order.
  padRows.sort(
    (left, right) =>
      naturalOrder(left.identity.id, right.identity.id) ||
      naturalOrder(left.pin, right.pin) ||
      left.xy.x - right.xy.x ||
      left.xy.y - right.xy.y,
  );

  // Net ids: `net:<name>` for an authored net, `net:~<n>` otherwise, numbered in the order of their display names
  // (the first pin on them, `U1.GPIO7`) so the numbering does not depend on element order.
  const pinLabels = new Map<string, string[]>();
  for (const { element, identity, port, pin } of padRows) {
    const group = copperGroups.get(element);
    if (group !== undefined) {
      pinLabels.set(group, [...(pinLabels.get(group) ?? []), `${identity.refdes}.${stringOf(port, 'name') ?? pin}`]);
    }
  }
  const usedNets = new Map<string, number>();
  const netOf = new Map<string, ElectricalNet>();
  const written = [...members.keys()].filter((group) => namesByGroup.has(group) || members.get(group)! >= 2);
  for (const group of written
    .filter((candidate) => namesByGroup.has(candidate))
    .toSorted((left, right) => naturalOrder(namesByGroup.get(left)![0]!, namesByGroup.get(right)![0]!))) {
    const name = namesByGroup.get(group)![0]!;
    const occurrence = (usedNets.get(name) ?? 0) + 1;
    usedNets.set(name, occurrence);
    const suffix = occurrence === 1 ? '' : `#${String(occurrence)}`;
    netOf.set(group, { id: electricalNetIdSchema.parse(`net:${name}${suffix}`), name });
  }
  const unnamed = written
    .filter((group) => !namesByGroup.has(group))
    .map((group) => ({ group, label: (pinLabels.get(group) ?? []).toSorted(naturalOrder)[0] }))
    .toSorted((left, right) => naturalOrder(left.label ?? '\uFFFF', right.label ?? '\uFFFF'));
  for (const [index, { group, label }] of unnamed.entries()) {
    netOf.set(group, {
      id: electricalNetIdSchema.parse(`net:~${String(index)}`),
      name: label ?? `Net ${String(index)}`,
    });
  }
  const netIdOf = (element: Element): ElectricalNetId | undefined => netOf.get(copperGroups.get(element) ?? '')?.id;
  const nets = [...netOf.values()].toSorted((left, right) => naturalOrder(left.id, right.id));

  const usedPads = new Map<string, number>();
  const circuitToElectrical = new Map<string, ElectricalObjectId[]>();
  const link = (key: string | undefined, id: ElectricalObjectId): void => {
    if (key !== undefined) {
      circuitToElectrical.set(key, [...(circuitToElectrical.get(key) ?? []), id]);
    }
  };
  for (const component of components) {
    link(component.source?.['pcb_component_id'], component.id);
  }
  const electricalPads: ElectricalPad[] = padRows.map(({ element, identity, port, pin }) => {
    const base = `pad:${identity.id.slice('component:'.length)}.${pin || 'pad'}`;
    const occurrence = (usedPads.get(base) ?? 0) + 1;
    usedPads.set(base, occurrence);
    const id = electricalPadIdSchema.parse(occurrence === 1 ? base : `${base}#${String(occurrence)}`);
    link(ownIdOf(element), id);
    link(stringOf(element, 'pcb_port_id'), id);
    const net = netIdOf(element);
    const name = stringOf(port, 'name');
    const hole = padHole(element);
    const padLayers =
      element.type === 'pcb_plated_hole'
        ? [...copperIds.values()].filter((id) =>
            ((element['layers'] as unknown[] | undefined) ?? []).some((value) => copperLayer(value) === id),
          )
        : [copperLayer(element['layer'])].flatMap((id) => (id === undefined ? [] : [id]));
    return {
      id,
      component: electricalComponentIdSchema.parse(identity.id),
      pin,
      ...(name === undefined || name === pin ? {} : { name }),
      ...(net === undefined ? {} : { net }),
      layers: padLayers,
      shape: padShape(element),
      ...(hole === undefined ? {} : { hole }),
    };
  });

  const electricalTraces: ElectricalTrace[] = [];
  for (const trace of traces) {
    const net = netIdOf(trace);
    for (const run of traceRuns(trace)) {
      const traceLayer = copperIds.get(run.layer);
      if (traceLayer === undefined) {
        continue;
      }
      const id = electricalTraceIdSchema.parse(`trace:${String(electricalTraces.length)}`);
      link(ownIdOf(trace), id);
      electricalTraces.push({
        id,
        ...(net === undefined ? {} : { net }),
        layer: traceLayer,
        width: mm(run.width),
        points: run.points,
      });
    }
  }

  const electricalVias: ElectricalVia[] = vias.map((via, index) => {
    const id = electricalViaIdSchema.parse(`via:${String(index)}`);
    link(ownIdOf(via), id);
    const net = netIdOf(via);
    const listed = new Set(((via['layers'] as unknown[] | undefined) ?? []).map((value) => copperLayer(value)));
    const spanned = [...copperIds.values()].filter((id) => listed.has(id));
    return {
      id,
      ...(net === undefined ? {} : { net }),
      at: at(numberOf(via, 'x') ?? 0, numberOf(via, 'y') ?? 0),
      diameter: mm(numberOf(via, 'outer_diameter') ?? 0),
      drill: mm(numberOf(via, 'hole_diameter') ?? 0),
      layers: spanned.length > 0 ? spanned : [copperIds.get('top')!, copperIds.get('bottom')!],
    };
  });

  const electricalPours: ElectricalPour[] = pours.flatMap((pour, index) => {
    const pourLayer = copperLayer(pour['layer']);
    const shape = stringOf(pour, 'shape');
    const brep = pour['brep_shape'] as
      | { outer_ring?: { vertices?: unknown[] }; inner_rings?: Array<{ vertices?: unknown[] }> }
      | undefined;
    const centre = pointOf(pour['center']);
    // A B-rep ring's bulged edges are traced as their arcs, through the points the 3D board's copper is drawn with.
    const rings =
      shape === 'brep'
        ? [brep?.outer_ring?.vertices ?? [], ...(brep?.inner_rings ?? []).map((inner) => inner.vertices ?? [])].map(
            (vertices) => ring(ringPoints(vertices)),
          )
        : shape === 'rect' && centre
          ? [
              rectRing(centre, [
                numberOf(pour, 'width') ?? 0,
                numberOf(pour, 'height') ?? 0,
                numberOf(pour, 'rotation') ?? 0,
              ]),
            ]
          : [ring((pour['points'] as unknown[] | undefined) ?? [])];
    const kept = rings.filter((candidate) => candidate.length >= 6);
    if (pourLayer === undefined || kept.length === 0) {
      return [];
    }
    // A skipped degenerate pour does not shift the ids of the rest.
    const id = electricalPourIdSchema.parse(`pour:${String(index)}`);
    link(ownIdOf(pour), id);
    const net = netIdOf(pour);
    return [{ id, ...(net === undefined ? {} : { net }), layer: pourLayer, rings: kept }];
  });

  for (const sourceNet of byType('source_net')) {
    const net = netOf.get(groupOf(stringOf(sourceNet, 'source_net_id')) ?? '');
    if (net !== undefined) {
      link(stringOf(sourceNet, 'source_net_id'), net.id);
    }
  }

  const markers: ElectricalMarker[] = circuitJson.flatMap((element) => {
    const severity = element.type.endsWith('_error')
      ? 'error'
      : element.type.endsWith('_warning')
        ? 'warning'
        : undefined;
    const centre = pointOf(element['center']);
    const message = stringOf(element, 'message');
    if (severity === undefined || !centre || message === undefined) {
      return [];
    }
    const own = ownIdOf(element);
    const references = [
      ...new Set(
        Object.values(element)
          .flatMap((value): unknown[] => (Array.isArray(value) ? (value as unknown[]) : [value]))
          .filter((value): value is string => typeof value === 'string' && value !== own)
          .flatMap((value) => circuitToElectrical.get(value) ?? []),
      ),
    ];
    const code = (stringOf(element, 'error_type') ?? stringOf(element, 'warning_type') ?? element.type)
      .replace(/^pcb_/u, '')
      .replace(/_(?:error|warning)$/u, '')
      .replaceAll('_', '-');
    const markerLayer = copperLayer(element['layer']);
    return [
      {
        id: electricalMarkerIdSchema.parse('marker:0'),
        severity,
        code,
        message,
        at: at(centre.x, centre.y),
        ...(markerLayer === undefined ? {} : { layer: markerLayer }),
        refs: references,
      },
    ];
  });

  const payload: TauElectricalPayload = {
    schemaVersion: 1,
    units: { length: 'mm', angle: 'deg' },
    producer,
    boards,
    nets,
    components: components.toSorted((left, right) => naturalOrder(left.id, right.id)),
    pads: electricalPads,
    traces: electricalTraces,
    vias: electricalVias,
    pours: electricalPours,
    markers: markers.map((marker, index) => ({
      ...marker,
      id: electricalMarkerIdSchema.parse(`marker:${String(index)}`),
    })),
  };
  const netted = (elements: readonly Element[]): number =>
    elements.filter((element) => netIdOf(element) !== undefined).length;
  const coverage: ElectricalCoverage = {
    pads: { total: pads.length, withComponent: padRows.length, withNet: netted(padRows.map(({ element }) => element)) },
    traces: { total: traces.length, withNet: netted(traces) },
    vias: { total: vias.length, withNet: netted(vias) },
    pours: { total: pours.length, withNet: netted(pours) },
  };
  return { payload, coverage };
};

// =============================================================================
// glTF carriers
// =============================================================================

/** The circuit JSON ids a converter part node or a marking node carries in `extras.tscircuit`. */
const partKeyOf = (node: Node): string | undefined => {
  const metadata: unknown = Reflect.get(node.getExtras(), 'tscircuit');
  if (typeof metadata !== 'object' || metadata === null) {
    return undefined;
  }
  const own: unknown = Reflect.get(metadata, 'pcb_component_id');
  const marking: unknown = Reflect.get(metadata, 'marking');
  const marked: unknown =
    typeof marking === 'object' && marking !== null ? Reflect.get(marking, 'pcb_component_id') : undefined;
  return typeof own === 'string' ? own : typeof marked === 'string' ? marked : undefined;
};

/** Every primitive of a node and its descendants, by the indices of the document as it will be written. */
const primitiveReferencesOf = (
  nodes: readonly Node[],
  indices: { readonly node: ReadonlyMap<Node, number>; readonly mesh: ReadonlyMap<unknown, number> },
): TauCadTopologyPrimitiveRef[] =>
  nodes.flatMap((node) => {
    const mesh = node.getMesh();
    const nodeIndex = indices.node.get(node);
    const meshIndex = mesh ? indices.mesh.get(mesh) : undefined;
    return nodeIndex === undefined || meshIndex === undefined || !mesh
      ? []
      : mesh.listPrimitives().map((_, primitiveIndex) => ({ nodeIndex, meshIndex, primitiveIndex }));
  });

const subtree = (node: Node): Node[] => [node, ...node.listChildren().flatMap((child) => subtree(child))];

/**
 * Write `TAU_cad_topology` (one component per placed part, over its body and its marking, and one for the board, over
 * the board and every other converter mesh) and, with a board, `TAU_electrical` bound to the board node. Call it on
 * the final scene: topology indices are the document's current node and mesh order, which glTF-Transform writes as is.
 *
 * @param document - The board's glTF document, after every scene edit.
 * @param input - The settled circuit JSON, the document's provenance and the board node.
 * @returns The electrical document written, to check against the written bytes; `undefined` without a board.
 */
export const attachElectricalMetadata = (
  document: Document,
  {
    circuitJson,
    producer,
    board,
  }: { readonly circuitJson: readonly Element[]; readonly producer: ElectricalProducer; readonly board?: Node },
): TauElectricalPayload | undefined => {
  const root = document.getRoot();
  const nodes = root.listNodes();
  const indices = {
    node: new Map(nodes.map((node, index) => [node, index])),
    mesh: new Map<unknown, number>(root.listMeshes().map((mesh, index) => [mesh, index])),
  };
  const ids = componentIdsOf(circuitJson);
  const partNodes = new Map<string, Node[]>();
  const claimed = new Set<Node>(board ? subtree(board) : []);
  for (const node of nodes) {
    const key = partKeyOf(node);
    if (key !== undefined && ids.has(key) && !claimed.has(node)) {
      const owned = subtree(node).filter((member) => !claimed.has(member));
      partNodes.set(key, [...(partNodes.get(key) ?? []), ...owned]);
      for (const member of owned) {
        claimed.add(member);
      }
    }
  }
  const boardNodes = [
    ...(board ? subtree(board) : []),
    ...nodes.filter((node) => !claimed.has(node) && node.getMesh()),
  ];
  const sourceReferences = new Map(
    circuitJson
      .filter((element) => element.type === 'cad_component')
      .map((element) => [
        stringOf(element, 'pcb_component_id'),
        idsOf(element, ['cad_component_id', 'pcb_component_id', 'source_component_id']),
      ]),
  );
  // Parts are meshes, not B-reps: nothing in them is a face or edge a measure could name.
  const capabilities = { hasPreciseTopology: false };
  const components: TauCadTopologyComponent[] = [
    ...(boardNodes.length > 0
      ? [
          {
            id: boardComponentId,
            name: boardComponentName,
            kind: 'part',
            selector: boardComponentId,
            primitiveRefs: primitiveReferencesOf(boardNodes, indices),
            capabilities,
          },
        ]
      : []),
    ...[...ids]
      .toSorted(([, left], [, right]) => naturalOrder(left.refdes, right.refdes))
      .map(([key, { id, refdes }]) => ({
        id,
        name: refdes,
        kind: 'part',
        selector: id,
        primitiveRefs: primitiveReferencesOf(partNodes.get(key) ?? [], indices),
        sourceRefs: sourceReferences.get(key) ?? Object.fromEntries([['pcb_component_id', key]]),
        capabilities,
      })),
  ];
  if (components.length === 0) {
    return undefined;
  }
  const topology: TauCadTopologyPayload = { schemaVersion: 1, components };
  root.setExtension(
    tauCadTopologyExtension,
    document
      .createExtension(TauCadTopology)
      .createRoot()
      .setPayload(topology as unknown as JSONObject),
  );
  const model = board ? electricalModelOf(circuitJson, producer) : undefined;
  if (!model || !board) {
    return undefined;
  }
  const text = serializeElectrical(model.payload);
  root.setExtension(
    tauElectricalExtension,
    document
      .createExtension(TauElectrical)
      .createRoot()
      .setPayload(new TextEncoder().encode(text))
      .setBindings(model.payload.boards.map(({ id }) => ({ board: id, node: board, matrix: boardToPcbNode }))),
  );
  return model.payload;
};

/** Remove both extensions, for a document whose written metadata failed its check. */
export const detachElectricalMetadata = (document: Document): void => {
  const names = new Set<string>([tauCadTopologyExtension, tauElectricalExtension]);
  for (const extension of document.getRoot().listExtensionsUsed()) {
    if (names.has(extension.extensionName)) {
      // Disposing the extension disposes its root property and undeclares it.
      extension.dispose();
    }
  }
};

type GlbJson = {
  readonly nodes?: ReadonlyArray<{ readonly mesh?: number }>;
  readonly meshes?: ReadonlyArray<{
    readonly primitives: ReadonlyArray<{
      readonly mode?: number;
      readonly indices?: number;
      readonly attributes: Readonly<Record<string, number>>;
    }>;
  }>;
  readonly accessors?: ReadonlyArray<{ readonly count: number }>;
  readonly bufferViews?: ReadonlyArray<{ readonly byteOffset?: number; readonly byteLength: number }>;
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>;
};

/** A GLB's JSON chunk and a reader for its bufferViews, as a reader of the file sees them. */
const readGlb = (
  bytes: Uint8Array<ArrayBuffer>,
): { json: GlbJson; view: (index: unknown) => Uint8Array<ArrayBuffer> | undefined } => {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = data.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as GlbJson;
  const binStart = 20 + jsonLength + 8;
  const bin =
    binStart <= bytes.byteLength ? bytes.subarray(binStart, binStart + data.getUint32(binStart - 8, true)) : undefined;
  const view = (index: unknown): Uint8Array<ArrayBuffer> | undefined => {
    const entry = typeof index === 'number' ? json.bufferViews?.[index] : undefined;
    const offset = entry?.byteOffset ?? 0;
    return entry && bin ? bin.subarray(offset, offset + entry.byteLength) : undefined;
  };
  return { json, view };
};

/**
 * Check the metadata of written GLB bytes: the topology payload against the file's nodes and meshes, and the
 * electrical document (byte for byte the one built) against the topology's component ids, the node count and the
 * board bindings the file declares.
 *
 * @param bytes - The final GLB.
 * @param payload - The electrical document that was attached, or `undefined` when none was.
 * @returns Human-readable issues; empty when the metadata may ship.
 */
export const glbMetadataIssues = (
  bytes: Uint8Array<ArrayBuffer>,
  payload: TauElectricalPayload | undefined,
): string[] => {
  const { json, view } = readGlb(bytes);
  const definition = json.extensions?.[tauCadTopologyExtension];
  const topologyBytes = view(definition?.['topologyBufferView']);
  if (!topologyBytes) {
    return [`${tauCadTopologyExtension} is missing from the written GLB.`];
  }
  const topology = JSON.parse(new TextDecoder().decode(topologyBytes)) as TauCadTopologyPayload;
  const bounds: TauCadTopologyDocumentBounds = {
    nodes: (json.nodes ?? []).map((node) => (node.mesh === undefined ? {} : { meshIndex: node.mesh })),
    meshes: (json.meshes ?? []).map((mesh) =>
      mesh.primitives.map((primitive) => ({
        mode: primitive.mode ?? 4,
        indexCount: json.accessors?.[primitive.indices ?? primitive.attributes['POSITION'] ?? -1]?.count ?? 0,
      })),
    ),
  };
  const issues = [...validateTauCadTopology(topology, bounds)];
  if (payload === undefined) {
    return issues;
  }
  const electrical = json.extensions?.[tauElectricalExtension];
  const written = view(electrical?.['payloadBufferView']);
  if (!written || new TextDecoder().decode(written) !== serializeElectrical(payload)) {
    return [...issues, `${tauElectricalExtension} is missing from the written GLB or differs from the built document.`];
  }
  const boards = (electrical?.['boards'] ?? {}) as Readonly<Record<string, ElectricalBoardBinding>>;
  return [
    ...issues,
    ...validateTauElectrical(payload, {
      componentIds: topology.components.map(({ id }) => id),
      nodeCount: json.nodes?.length ?? 0,
      boards,
    }).map(({ code, path, message }) => `${code} at ${path}: ${message}`),
  ];
};
