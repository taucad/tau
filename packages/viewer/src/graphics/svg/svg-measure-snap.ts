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
 * A pad's centre: the centre of its circle or rectangle, the mean of its first ring's vertices for a polygon.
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
      if (ring === undefined || ring.length < 2) {
        return undefined;
      }
      let [sumX, sumY, count] = [0, 0, 0];
      for (let index = 0; index + 1 < ring.length; index += 2) {
        sumX += ring[index]!;
        sumY += ring[index + 1]!;
        count += 1;
      }
      return [sumX / count, sumY / count];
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
  // An object without a board is on the first board (the contract's default).
  const isOnBoard = (id: ElectricalBoardId | undefined): boolean => board === undefined || (id ?? firstBoard) === board;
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
 * The snap target nearest a board point within a tolerance. Pads win a tie with a via or trace end at the same
 * distance, so a trace ending on a pad's centre snaps to the pad.
 *
 * @param targets - The board's targets.
 * @param point - The board point, in millimetres.
 * @param options - The tolerance in millimetres and the layers shown (`undefined` shows every layer).
 * @returns The target, or `undefined` when none is close enough.
 * @public
 */
export const snapSvgBoardPoint = (
  targets: readonly SvgSnapTarget[],
  point: ElectricalPoint,
  options: Readonly<{ tolerance: number; visibleLayers: readonly ElectricalLayerId[] | undefined }>,
): SvgSnapTarget | undefined => {
  const visible = options.visibleLayers === undefined ? undefined : new Set(options.visibleLayers);
  let best: SvgSnapTarget | undefined;
  let bestDistance = options.tolerance;
  for (const target of targets) {
    if (visible !== undefined && !target.layers.some((layer) => visible.has(layer))) {
      continue;
    }
    const distance = Math.hypot(target.point[0] - point[0], target.point[1] - point[1]);
    if (distance < bestDistance || (distance === bestDistance && best === undefined)) {
      best = target;
      bestDistance = distance;
    }
  }
  return best;
};
