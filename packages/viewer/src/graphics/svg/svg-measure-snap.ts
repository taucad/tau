/**
 * The points a 2D measurement snaps to on a board: pad centres, via centres and trace ends, read from the admitted
 * electrical document in board millimetres (charter W8, D16). Snapping is optional: a drawing without a document
 * measures between the points clicked.
 */
import type {
  ElectricalBoardId,
  ElectricalLayerId,
  ElectricalPad,
  ElectricalPoint,
  TauElectricalPayload,
} from '@taucad/electrical';
import { electricalLookup, electricalNetName } from '#graphics/metadata/electrical-inspect.js';

/**
 * One point a measurement can snap to.
 *
 * @public
 */
export type SvgSnapTarget = Readonly<{
  /** What the point is, which decides the snap marker. */
  kind: 'pad' | 'via' | 'trace-end';
  /** Board millimetres. */
  point: ElectricalPoint;
  /** What a person hears and reads for the point, such as `U1 pin 3` or `via, GND`. */
  label: string;
  /** The layers the object is drawn on: a target on a hidden layer is passed over. */
  layers: readonly ElectricalLayerId[];
}>;

/**
 * The centroid of a closed ring: the centre of the area it encloses, which neither a repeated closing vertex nor an
 * extra vertex along an edge moves. A ring that encloses no area falls back to the mean of its distinct vertices.
 *
 * @param ring - Flat `[x0, y0, x1, y1, …]` vertices, closed or not.
 * @returns The centroid, or `undefined` for a ring without a vertex.
 */
const ringCentroid = (ring: readonly number[]): ElectricalPoint | undefined => {
  let count = Math.floor(ring.length / 2);
  if (count > 1 && ring[0] === ring[2 * count - 2] && ring[1] === ring[2 * count - 1]) {
    count -= 1;
  }
  if (count === 0) {
    return undefined;
  }
  // Relative to the first vertex, so board coordinates far from the origin keep their precision.
  const [originX, originY] = [ring[0]!, ring[1]!];
  let [twiceArea, sumX, sumY, meanX, meanY] = [0, 0, 0, 0, 0];
  for (let index = 0; index < count; index += 1) {
    const next = (index + 1) % count;
    const [x0, y0] = [ring[2 * index]! - originX, ring[2 * index + 1]! - originY];
    const [x1, y1] = [ring[2 * next]! - originX, ring[2 * next + 1]! - originY];
    const cross = x0 * y1 - x1 * y0;
    twiceArea += cross;
    sumX += (x0 + x1) * cross;
    sumY += (y0 + y1) * cross;
    meanX += x0;
    meanY += y0;
  }
  return Math.abs(twiceArea) > Number.EPSILON
    ? [originX + sumX / (3 * twiceArea), originY + sumY / (3 * twiceArea)]
    : [originX + meanX / count, originY + meanY / count];
};

/**
 * A pad's centre: the centre of its circle or rectangle, the area centroid of its first ring for a polygon.
 *
 * @param pad - The pad.
 * @returns The centre in board millimetres, or `undefined` for a pad without copper.
 */
const padCentre = (pad: ElectricalPad): ElectricalPoint | undefined => {
  const { shape } = pad;
  switch (shape.type) {
    case 'circle':
    case 'rect': {
      return shape.at;
    }
    case 'polygon': {
      const [ring] = shape.rings;
      return ring === undefined ? undefined : ringCentroid(ring);
    }
    case 'unknown': {
      return undefined;
    }
  }
};

/**
 * The snap targets of one board of a document: every pad centre, via centre and trace end on it.
 *
 * @param document - The admitted electrical document.
 * @param board - The board drawn; `undefined` is the document's first board.
 * @returns The targets, pads first.
 * @public
 */
export const createSvgSnapTargets = (
  document: TauElectricalPayload,
  board: ElectricalBoardId | undefined,
): readonly SvgSnapTarget[] => {
  const lookup = electricalLookup(document);
  const firstBoard = document.boards[0]?.id;
  // The board drawn, and the board of an object that names none, default to the first board (the contract's default).
  const shown = board ?? firstBoard;
  const isOnBoard = (id: ElectricalBoardId | undefined): boolean => (id ?? firstBoard) === shown;
  const targets: SvgSnapTarget[] = [];
  for (const pad of document.pads) {
    const component = lookup.components.get(pad.component);
    const centre = padCentre(pad);
    if (centre !== undefined && isOnBoard(component?.board)) {
      targets.push({
        kind: 'pad',
        point: centre,
        label: `${component?.refdes ?? pad.component} pin ${pad.pin}`,
        layers: pad.layers,
      });
    }
  }
  for (const via of document.vias) {
    if (isOnBoard(via.board)) {
      targets.push({
        kind: 'via',
        point: via.at,
        label: `via, ${electricalNetName(lookup, via.net)}`,
        layers: via.layers,
      });
    }
  }
  for (const trace of document.traces) {
    const { points } = trace;
    if (!isOnBoard(trace.board) || points.length < 4) {
      continue;
    }
    const label = `trace end, ${electricalNetName(lookup, trace.net)}`;
    targets.push(
      { kind: 'trace-end', point: [points[0]!, points[1]!], label, layers: [trace.layer] },
      { kind: 'trace-end', point: [points.at(-2)!, points.at(-1)!], label, layers: [trace.layer] },
    );
  }
  return targets;
};

/**
 * A linear map of a board offset in millimetres to the units a snap tolerance is in, such as CSS pixels: the offset
 * `[x, y]` maps to `[a·x + c·y, b·x + d·y]`, as in `DOMMatrix`.
 *
 * @public
 */
export type SvgSnapScale = readonly [a: number, b: number, c: number, d: number];

/**
 * The snap target nearest a board point within a tolerance. Pads win a tie with a via or trace end at the same
 * distance, so a trace ending on a pad's centre snaps to the pad.
 *
 * @param targets - The board's targets.
 * @param point - The board point, in millimetres.
 * @param options - The tolerance, the layers shown (`undefined` shows every layer), and the map of a board offset into
 * the tolerance's units: with `scale`, a distance is measured on screen, so a view stretched more one way than the
 * other keeps its radius; without it, the tolerance is in millimetres.
 * @returns The target, or `undefined` when none is close enough.
 * @public
 */
export const snapSvgBoardPoint = (
  targets: readonly SvgSnapTarget[],
  point: ElectricalPoint,
  options: Readonly<{
    tolerance: number;
    visibleLayers: readonly ElectricalLayerId[] | undefined;
    scale?: SvgSnapScale;
  }>,
): SvgSnapTarget | undefined => {
  const visible = options.visibleLayers === undefined ? undefined : new Set(options.visibleLayers);
  const [a, b, c, d] = options.scale ?? [1, 0, 0, 1];
  let best: SvgSnapTarget | undefined;
  let bestDistance = options.tolerance;
  for (const target of targets) {
    if (visible !== undefined && !target.layers.some((layer) => visible.has(layer))) {
      continue;
    }
    const [offsetX, offsetY] = [target.point[0] - point[0], target.point[1] - point[1]];
    const distance = Math.hypot(a * offsetX + c * offsetY, b * offsetX + d * offsetY);
    if (distance < bestDistance || (distance === bestDistance && best === undefined)) {
      best = target;
      bestDistance = distance;
    }
  }
  return best;
};
