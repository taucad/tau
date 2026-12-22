import type { ElectricalMarker, ElectricalPolyline, TauElectricalPayload } from '@taucad/electrical';
import { componentOutline, electricalLookup, rotatedRectangle } from '#graphics/metadata/electrical-inspect.js';
import type { ElectricalFeatureId } from '#graphics/metadata/electrical-manifest.js';

/** A box on the board, `[minX, minY, maxX, maxY]` in board millimetres. @public */
export type ElectricalBoardRect = readonly [minX: number, minY: number, maxX: number, maxY: number];

/** The smallest box a framing shows, in millimetres a side: a pad alone would otherwise fill the view. */
export const minimumFramedSize = 6;

const extend = (rect: [number, number, number, number], points: ElectricalPolyline, pad = 0): void => {
  for (let index = 0; index + 1 < points.length; index += 2) {
    rect[0] = Math.min(rect[0], points[index]! - pad);
    rect[1] = Math.min(rect[1], points[index + 1]! - pad);
    rect[2] = Math.max(rect[2], points[index]! + pad);
    rect[3] = Math.max(rect[3], points[index + 1]! + pad);
  }
};

/**
 * The board box around a selection, for "Show in ‹view›" to frame in a drawing of the board: the selected parts'
 * bodies and the selected pad, trace, via or pour, grown to at least {@link minimumFramedSize} about its centre.
 *
 * @param document - An admitted document.
 * @param selection - The selected part ids and board feature.
 * @returns The box, or `undefined` when nothing selected is on the board.
 * @public
 */
export const electricalSelectionRect = (
  document: TauElectricalPayload,
  selection: Readonly<{ componentIds: readonly string[]; featureId: ElectricalFeatureId | undefined }>,
): ElectricalBoardRect | undefined => {
  const lookup = electricalLookup(document);
  const rect: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const componentId of selection.componentIds) {
    const component = lookup.components.get(componentId);
    const outline = component === undefined ? undefined : componentOutline(lookup, component);
    if (outline !== undefined) {
      extend(rect, outline);
    }
  }
  const { featureId } = selection;
  if (featureId !== undefined) {
    const pad = lookup.pads.get(featureId);
    const trace = lookup.traces.get(featureId);
    const via = lookup.vias.get(featureId);
    const pour = lookup.pours.get(featureId);
    switch (pad?.shape.type) {
      case 'circle': {
        extend(rect, pad.shape.at, pad.shape.diameter / 2);
        break;
      }
      case 'rect': {
        extend(rect, rotatedRectangle(pad.shape.at, pad.shape.size, pad.shape.rotation));
        break;
      }
      case 'polygon': {
        for (const ring of pad.shape.rings) {
          extend(rect, ring);
        }
        break;
      }
      default: {
        break;
      }
    }
    if (trace !== undefined) {
      extend(rect, trace.points, trace.width / 2);
    }
    if (via !== undefined) {
      extend(rect, via.at, via.diameter / 2);
    }
    for (const ring of pour?.rings ?? []) {
      extend(rect, ring);
    }
  }
  if (!rect.every((value) => Number.isFinite(value))) {
    return undefined;
  }
  const [centerX, centerY] = [(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2];
  const [halfWidth, halfHeight] = [
    Math.max(rect[2] - rect[0], minimumFramedSize) / 2,
    Math.max(rect[3] - rect[1], minimumFramedSize) / 2,
  ];
  return [centerX - halfWidth, centerY - halfHeight, centerX + halfWidth, centerY + halfHeight];
};

/**
 * The board box an issue's "Show on board" frames: a {@link minimumFramedSize} square about the check's marker.
 *
 * @param marker - The marker, from an admitted document.
 * @returns The box.
 * @public
 */
export const electricalMarkerRect = (marker: Pick<ElectricalMarker, 'at'>): ElectricalBoardRect => {
  const [x, y] = marker.at;
  const half = minimumFramedSize / 2;
  return [x - half, y - half, x + half, y + half];
};
