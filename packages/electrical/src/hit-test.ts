import type { ElectricalPoint, ElectricalPolyline, ElectricalShape, TauElectricalPayload } from '#types.js';
import type {
  ElectricalBoardId,
  ElectricalComponentId,
  ElectricalLayerId,
  ElectricalNetId,
  ElectricalPadId,
  ElectricalPourId,
  ElectricalTraceId,
  ElectricalViaId,
} from '#electrical-ids.js';

/**
 * One object under a board point. `layer` is the layer it was hit on: the visible layer of the object nearest the side
 * the board is seen from.
 *
 * @public
 */
export type ElectricalHit =
  | {
      readonly kind: 'pad';
      readonly id: ElectricalPadId;
      readonly layer: ElectricalLayerId;
      readonly component: ElectricalComponentId;
      readonly net?: ElectricalNetId;
    }
  | {
      readonly kind: 'trace';
      readonly id: ElectricalTraceId;
      readonly layer: ElectricalLayerId;
      readonly net?: ElectricalNetId;
    }
  | {
      readonly kind: 'via';
      readonly id: ElectricalViaId;
      readonly layer: ElectricalLayerId;
      readonly net?: ElectricalNetId;
    }
  | {
      readonly kind: 'pour';
      readonly id: ElectricalPourId;
      readonly layer: ElectricalLayerId;
      readonly net?: ElectricalNetId;
    };

/**
 * What a hit query asks: the side the board is seen from, the layers drawn, and the slack around each shape.
 *
 * @public
 */
export type ElectricalHitQuery = {
  /** The side the board is seen from: hits come topmost first as seen from it. */
  readonly side: 'top' | 'bottom';
  /** The layers drawn. An object on none of them is skipped. Default: every layer of the board. */
  readonly visibleLayers?: Iterable<ElectricalLayerId>;
  /** Slack around every shape, in millimetres, such as half a pointer's width. Default 0. */
  readonly tolerance?: number;
};

/**
 * A board's copper, indexed for point queries in board millimetres.
 *
 * @public
 */
export type ElectricalHitIndex = {
  /** The board the index covers, or `undefined` when the document has no such board. */
  readonly board: ElectricalBoardId | undefined;
  /**
   * Every pad, trace, via and pour under a point, topmost first as seen from `query.side`: by the board's layer
   * order, then pads, vias, traces and pours on one layer, then the later in the document first, as a drawing paints
   * it over the earlier. Pads of shape `unknown` have no copper and are never hit.
   *
   * @param point - The point, in board millimetres.
   * @param query - The side, visible layers and tolerance.
   * @returns The hits, topmost first; empty when nothing is there.
   */
  readonly hitTest: (point: ElectricalPoint, query: ElectricalHitQuery) => readonly ElectricalHit[];
};

/** Board selection for {@link createElectricalHitIndex}. @public */
export type ElectricalHitIndexOptions = {
  /** The board to index. Default: the document's first board. */
  readonly board?: ElectricalBoardId;
};

/** A shape the index can test: an exact point test plus a bounding box. */
type Geometry =
  | { readonly type: 'circle'; readonly x: number; readonly y: number; readonly radius: number }
  | {
      readonly type: 'rect';
      readonly x: number;
      readonly y: number;
      readonly halfWidth: number;
      readonly halfHeight: number;
      readonly cos: number;
      readonly sin: number;
      readonly radius: number;
    }
  | { readonly type: 'polygon'; readonly rings: readonly ElectricalPolyline[] }
  | { readonly type: 'stroke'; readonly points: ElectricalPolyline; readonly halfWidth: number };

type Bounds = readonly [minX: number, minY: number, maxX: number, maxY: number];

/** A hit before its layer is known: the layer depends on the query's side and visible layers. */
type Unlayered<Hit> = Hit extends ElectricalHit ? Omit<Hit, 'layer'> : never;

type Entry = {
  readonly hit: Unlayered<ElectricalHit>;
  /** The object's layers, in document order. */
  readonly layers: readonly ElectricalLayerId[];
  /** On one layer: pads 0, vias 1, traces 2, pours 3. */
  readonly classRank: number;
  readonly order: number;
  readonly geometry: Geometry;
  readonly bounds: Bounds;
};

const degrees = Math.PI / 180;
const maxGridCells = 256;

const ringBounds = (rings: readonly ElectricalPolyline[]): Bounds => {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings) {
    for (let index = 0; index + 1 < ring.length; index += 2) {
      const [x = 0, y = 0] = [ring[index], ring[index + 1]];
      [minX, minY, maxX, maxY] = [Math.min(minX, x), Math.min(minY, y), Math.max(maxX, x), Math.max(maxY, y)];
    }
  }
  return [minX, minY, maxX, maxY];
};

const geometryBounds = (geometry: Geometry): Bounds => {
  switch (geometry.type) {
    case 'circle': {
      return [
        geometry.x - geometry.radius,
        geometry.y - geometry.radius,
        geometry.x + geometry.radius,
        geometry.y + geometry.radius,
      ];
    }
    case 'rect': {
      const extentX = Math.abs(geometry.cos) * geometry.halfWidth + Math.abs(geometry.sin) * geometry.halfHeight;
      const extentY = Math.abs(geometry.sin) * geometry.halfWidth + Math.abs(geometry.cos) * geometry.halfHeight;
      return [geometry.x - extentX, geometry.y - extentY, geometry.x + extentX, geometry.y + extentY];
    }
    case 'polygon': {
      return ringBounds(geometry.rings);
    }
    case 'stroke': {
      const [minX, minY, maxX, maxY] = ringBounds([geometry.points]);
      return [
        minX - geometry.halfWidth,
        minY - geometry.halfWidth,
        maxX + geometry.halfWidth,
        maxY + geometry.halfWidth,
      ];
    }
  }
};

/**
 * The geometry of a pad's copper.
 *
 * @param shape - What the document says the pad's copper is.
 * @returns Its geometry, or `undefined` for a shape of type `unknown`, which has none.
 */
const padGeometry = (shape: ElectricalShape): Geometry | undefined => {
  switch (shape.type) {
    case 'circle': {
      return { type: 'circle', x: shape.at[0], y: shape.at[1], radius: shape.diameter / 2 };
    }
    case 'rect': {
      const [width, height] = shape.size;
      const angle = (shape.rotation ?? 0) * degrees;
      return {
        type: 'rect',
        x: shape.at[0],
        y: shape.at[1],
        halfWidth: width / 2,
        halfHeight: height / 2,
        cos: Math.cos(angle),
        sin: Math.sin(angle),
        radius: Math.min(Math.max(shape.radius ?? 0, 0), width / 2, height / 2),
      };
    }
    case 'polygon': {
      return { type: 'polygon', rings: shape.rings };
    }
    case 'unknown': {
      return undefined;
    }
  }
};

/**
 * The squared distance from a point to a segment.
 *
 * @param point - Where the query asks, in board millimetres.
 * @param segment - The segment, `[ax, ay, bx, by]`.
 * @returns Distance squared, so callers compare without a square root.
 */
const segmentDistanceSquared = (point: ElectricalPoint, segment: readonly [number, number, number, number]): number => {
  const [px, py] = point;
  const [ax, ay, bx, by] = segment;
  const [dx, dy] = [bx - ax, by - ay];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
  const [cx, cy] = [ax + t * dx - px, ay + t * dy - py];
  return cx * cx + cy * cy;
};

/**
 * Whether a point lies inside the rings by the even-odd rule, so a later ring inside the first is a hole.
 *
 * @param rings - Flat rings.
 * @param point - Where the query asks, in board millimetres.
 * @returns Whether it is inside.
 */
const insideRings = (rings: readonly ElectricalPolyline[], [px, py]: ElectricalPoint): boolean => {
  let inside = false;
  for (const ring of rings) {
    const count = Math.floor(ring.length / 2);
    for (let index = 0, previous = count - 1; index < count; previous = index++) {
      const [xi = 0, yi = 0, xj = 0, yj = 0] = [
        ring[2 * index],
        ring[2 * index + 1],
        ring[2 * previous],
        ring[2 * previous + 1],
      ];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
};

/**
 * Whether a point is within `edge.limit` of a ring's edges (closed) or a polyline (open).
 *
 * @param points - The flat points.
 * @param point - Where the query asks, in board millimetres.
 * @param edge - Whether the line closes, and the distance limit.
 * @returns Whether the point is that near.
 */
const nearPolyline = (
  points: ElectricalPolyline,
  point: ElectricalPoint,
  edge: { closed: boolean; limit: number },
): boolean => {
  const count = Math.floor(points.length / 2);
  const limitSquared = edge.limit * edge.limit;
  if (count === 1) {
    return (
      segmentDistanceSquared(point, [points[0] ?? 0, points[1] ?? 0, points[0] ?? 0, points[1] ?? 0]) <= limitSquared
    );
  }
  const segments = edge.closed ? count : count - 1;
  for (let index = 0; index < segments; index++) {
    const next = (index + 1) % count;
    const segment = [
      points[2 * index] ?? 0,
      points[2 * index + 1] ?? 0,
      points[2 * next] ?? 0,
      points[2 * next + 1] ?? 0,
    ] as const;
    if (segmentDistanceSquared(point, segment) <= limitSquared) {
      return true;
    }
  }
  return false;
};

const contains = (geometry: Geometry, point: ElectricalPoint, tolerance: number): boolean => {
  const [px, py] = point;
  switch (geometry.type) {
    case 'circle': {
      const reach = geometry.radius + tolerance;
      return (px - geometry.x) ** 2 + (py - geometry.y) ** 2 <= reach * reach;
    }
    case 'rect': {
      // Into the rectangle's own frame, then the signed distance to a rounded rectangle.
      const [dx, dy] = [px - geometry.x, py - geometry.y];
      const localX = Math.abs(dx * geometry.cos + dy * geometry.sin);
      const localY = Math.abs(-dx * geometry.sin + dy * geometry.cos);
      const qx = localX - geometry.halfWidth + geometry.radius;
      const qy = localY - geometry.halfHeight + geometry.radius;
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
      return outside + Math.min(Math.max(qx, qy), 0) - geometry.radius <= tolerance;
    }
    case 'polygon': {
      return (
        // The even-odd test leaves out some boundary points, so the edges are tested too, at zero tolerance as well:
        // a polygon's boundary is copper, as a circle's and a rectangle's are.
        insideRings(geometry.rings, point) ||
        geometry.rings.some((ring) => nearPolyline(ring, point, { closed: true, limit: tolerance }))
      );
    }
    case 'stroke': {
      return nearPolyline(geometry.points, point, { closed: false, limit: geometry.halfWidth + tolerance });
    }
  }
};

const entriesOf = (payload: TauElectricalPayload, board: ElectricalBoardId): Entry[] => {
  const firstBoard = payload.boards[0]?.id;
  const onBoard = (objectBoard: ElectricalBoardId | undefined): boolean => (objectBoard ?? firstBoard) === board;
  const componentBoards = new Map(payload.components.map((component) => [component.id, component.board]));
  const entries: Array<Omit<Entry, 'bounds' | 'order'>> = [];

  for (const pad of payload.pads) {
    const geometry = padGeometry(pad.shape);
    if (geometry !== undefined && onBoard(componentBoards.get(pad.component))) {
      const net = pad.net === undefined ? {} : { net: pad.net };
      entries.push({
        hit: { kind: 'pad', id: pad.id, component: pad.component, ...net },
        layers: pad.layers,
        classRank: 0,
        geometry,
      });
    }
  }
  for (const via of payload.vias) {
    if (onBoard(via.board)) {
      const net = via.net === undefined ? {} : { net: via.net };
      entries.push({
        hit: { kind: 'via', id: via.id, ...net },
        layers: via.layers,
        classRank: 1,
        geometry: { type: 'circle', x: via.at[0], y: via.at[1], radius: via.diameter / 2 },
      });
    }
  }
  for (const trace of payload.traces) {
    if (onBoard(trace.board) && trace.points.length >= 2) {
      const net = trace.net === undefined ? {} : { net: trace.net };
      entries.push({
        hit: { kind: 'trace', id: trace.id, ...net },
        layers: [trace.layer],
        classRank: 2,
        geometry: { type: 'stroke', points: trace.points, halfWidth: trace.width / 2 },
      });
    }
  }
  for (const pour of payload.pours) {
    if (onBoard(pour.board)) {
      const net = pour.net === undefined ? {} : { net: pour.net };
      entries.push({
        hit: { kind: 'pour', id: pour.id, ...net },
        layers: [pour.layer],
        classRank: 3,
        geometry: { type: 'polygon', rings: pour.rings },
      });
    }
  }

  return entries.flatMap((entry, order) => {
    const bounds = geometryBounds(entry.geometry);
    // A shape with no finite extent (an empty ring list) has nothing to hit.
    return bounds.every((value) => Number.isFinite(value)) ? [{ ...entry, order, bounds }] : [];
  });
};

/**
 * A uniform grid of bounding boxes: each cell lists the entries whose box overlaps it. An entry whose box spans more
 * than {@link maxCellsPerEntry} cells is listed once in `broad` instead, and every query checks it, so the index holds
 * at most that many references per entry however large the boxes are.
 *
 * @internal
 */
export type Grid = {
  readonly bounds: Bounds;
  readonly columns: number;
  readonly rows: number;
  readonly cells: ReadonlyArray<readonly number[]>;
  readonly broad: readonly number[];
};

/** The most grid cells one entry is listed in; a broader entry goes to the grid's `broad` list. */
export const maxCellsPerEntry = 64;

/**
 * Builds the grid over the entries' bounds.
 *
 * @param entries - The entries, by their bounds.
 * @returns The grid.
 * @internal
 */
export const createGrid = (entries: ReadonlyArray<{ readonly bounds: Bounds }>): Grid => {
  let bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const {
    bounds: [x0, y0, x1, y1],
  } of entries) {
    bounds = [Math.min(bounds[0], x0), Math.min(bounds[1], y0), Math.max(bounds[2], x1), Math.max(bounds[3], y1)];
  }
  const side = Math.min(maxGridCells, Math.max(1, Math.ceil(Math.sqrt(entries.length))));
  const cells: number[][] = Array.from({ length: side * side }, () => []);
  const broad: number[] = [];
  const grid: Grid = { bounds, columns: side, rows: side, cells, broad };
  for (const [index, entry] of entries.entries()) {
    const [column0, row0, column1, row1] = cellRange(grid, entry.bounds);
    if ((column1 - column0 + 1) * (row1 - row0 + 1) > maxCellsPerEntry) {
      broad.push(index);
      continue;
    }
    for (let row = row0; row <= row1; row++) {
      for (let column = column0; column <= column1; column++) {
        cells[row * side + column]!.push(index);
      }
    }
  }
  return grid;
};

/**
 * The cells a box overlaps, clamped to the grid.
 *
 * @param grid - The uniform grid over every entry's bounds.
 * @param box - A query or entry box in board millimetres.
 * @returns `[column0, row0, column1, row1]`.
 */
const cellRange = (grid: Grid, [x0, y0, x1, y1]: Bounds): readonly [number, number, number, number] => {
  const [minX, minY, maxX, maxY] = grid.bounds;
  const cellWidth = (maxX - minX) / grid.columns || 1;
  const cellHeight = (maxY - minY) / grid.rows || 1;
  const clampColumn = (x: number): number =>
    Math.min(grid.columns - 1, Math.max(0, Math.floor((x - minX) / cellWidth)));
  const clampRow = (y: number): number => Math.min(grid.rows - 1, Math.max(0, Math.floor((y - minY) / cellHeight)));
  return [clampColumn(x0), clampRow(y0), clampColumn(x1), clampRow(y1)];
};

const overlaps = ([ax0, ay0, ax1, ay1]: Bounds, [bx0, by0, bx1, by1]: Bounds): boolean =>
  ax0 <= bx1 && bx0 <= ax1 && ay0 <= by1 && by0 <= ay1;

/**
 * Indexes one board of an admitted document for point queries: which pads, traces, vias and pours lie under a point
 * in board millimetres. The same index answers a 2D pointer (through the drawing's inverse transform) and a 3D pick
 * (through the inverse of the GLB's board binding); neither the drawing's elements nor the mesh are consulted.
 *
 * @param payload - An admitted document.
 * @param options - The board to index; the first board by default.
 * @returns The index. A document without that board gives an index that never hits.
 * @public
 *
 * @example <caption>The topmost copper under a point of the top side</caption>
 * ```typescript
 * import { admitElectrical, createElectricalHitIndex } from '@taucad/electrical';
 *
 * declare const text: string;
 * const outcome = admitElectrical(text);
 * if (outcome.status === 'admitted') {
 *   const [topmost] = createElectricalHitIndex(outcome.payload).hitTest([1, 2.5], { side: 'top' });
 *   console.log(topmost?.id); // 'trace:0'
 * }
 * ```
 */
export const createElectricalHitIndex = (
  payload: TauElectricalPayload,
  options: ElectricalHitIndexOptions = {},
): ElectricalHitIndex => {
  const board = payload.boards.find(({ id }) => id === (options.board ?? payload.boards[0]?.id));
  const entries = board === undefined ? [] : entriesOf(payload, board.id);
  const grid = createGrid(entries);
  const layerOrder = new Map(board?.layers.map(({ id }, index) => [id, index]));
  const allLayers = board?.layers.map(({ id }) => id) ?? [];
  const stamps = new Uint32Array(entries.length);
  let stamp = 0;

  const hitTest = (point: ElectricalPoint, query: ElectricalHitQuery): readonly ElectricalHit[] => {
    if (entries.length === 0) {
      return [];
    }
    const tolerance = Math.max(0, query.tolerance ?? 0);
    const visible = new Set(query.visibleLayers ?? allLayers);
    const depth = (layer: ElectricalLayerId): number => {
      const index = layerOrder.get(layer) ?? Number.POSITIVE_INFINITY;
      return query.side === 'top' ? index : -index;
    };
    const box: Bounds = [point[0] - tolerance, point[1] - tolerance, point[0] + tolerance, point[1] + tolerance];
    const [column0, row0, column1, row1] = cellRange(grid, box);
    stamp = stamp === 0xff_ff_ff_ff ? 1 : stamp + 1;
    if (stamp === 1) {
      stamps.fill(0);
    }
    const found: Array<{ readonly entry: Entry; readonly layer: ElectricalLayerId; readonly depth: number }> = [];
    const visit = (index: number): void => {
      if (stamps[index] === stamp) {
        return;
      }
      stamps[index] = stamp;
      const entry = entries[index]!;
      const shown = entry.layers.filter((layer) => visible.has(layer));
      if (shown.length === 0 || !overlaps(entry.bounds, box) || !contains(entry.geometry, point, tolerance)) {
        return;
      }
      let nearest = shown[0]!;
      for (const layer of shown) {
        nearest = depth(layer) < depth(nearest) ? layer : nearest;
      }
      found.push({ entry, layer: nearest, depth: depth(nearest) });
    };
    for (let row = row0; row <= row1; row++) {
      for (let column = column0; column <= column1; column++) {
        for (const index of grid.cells[row * grid.columns + column] ?? []) {
          visit(index);
        }
      }
    }
    for (const index of grid.broad) {
      visit(index);
    }
    found.sort(
      (left, right) =>
        left.depth - right.depth ||
        left.entry.classRank - right.entry.classRank ||
        right.entry.order - left.entry.order,
    );
    return found.map(({ entry, layer }) => ({ ...entry.hit, layer }));
  };

  return { board: board?.id, hitTest };
};
