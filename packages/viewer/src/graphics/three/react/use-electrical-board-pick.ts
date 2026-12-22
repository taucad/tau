import { useCallback, useMemo, useRef } from 'react';
import { OrthographicCamera, PerspectiveCamera } from 'three';
import type { Camera, Object3D, Vector3 } from 'three';
import type { TauElectricalPayload } from '@taucad/electrical';
import { electricalClickTarget } from '#graphics/metadata/electrical-inspect.js';
import type { ElectricalInspectTarget } from '#graphics/metadata/electrical-inspect.js';
import {
  createElectricalBoardFrame,
  electricalBoardPointAt,
  electricalCandidatesAt,
  isElectricalBoardObject,
} from '#graphics/three/electrical-board-frame.js';
import type { ElectricalBoardFrame, ElectricalPickCandidate } from '#graphics/three/electrical-board-frame.js';

/*
 * Pointing at copper on the 3D board (electronics viewer charter W7): the pick's world point resolves through the
 * board binding to the document's pads, traces, vias and pours, with the PCB view's slack and click stepping, so the
 * 3D board answers as the 2D drawing does.
 */

/** Slack around copper under the pointer, in CSS pixels: the PCB view's. */
export const electricalPointerSlackPx = 3;

/**
 * World units one CSS pixel spans at a distance from the camera.
 *
 * @param camera - The camera.
 * @param input - The distance to the point and the viewport's height in CSS pixels.
 * @returns World units per pixel.
 * @public
 */
export const worldUnitsPerPixel = (
  camera: Camera,
  { distance, viewportHeight }: Readonly<{ distance: number; viewportHeight: number }>,
): number => {
  if (viewportHeight <= 0) {
    return 0;
  }
  if (camera instanceof OrthographicCamera) {
    return (camera.top - camera.bottom) / camera.zoom / viewportHeight;
  }
  const fov = camera instanceof PerspectiveCamera ? camera.fov : 50;
  return (2 * distance * Math.tan((fov * Math.PI) / 360)) / viewportHeight;
};

/** A pointer event on the model, as far as the board reads it. */
type BoardPointerEvent = Readonly<{ object: Object3D; point: Vector3; distance: number; camera: Camera }>;

/**
 * What a pointer is over on the board: the copper there, best first, on the side the point is on. Empty on bare board
 * and on the edge wall, which are the board itself.
 *
 * @public
 */
export type ElectricalBoardPick = Readonly<{ candidates: readonly ElectricalPickCandidate[] }>;

/**
 * The 3D board's pick: its frame in the presented scene, and the copper under a model pointer event.
 *
 * @param input - The presented scene and its loader associations, the admitted document, and the viewport height.
 * @returns The frame (for the emphasis overlay), the resolver, and the click stepper.
 * @public
 */
export function useElectricalBoardPick({
  scene,
  associations,
  document,
  viewportHeight,
}: Readonly<{
  scene: Object3D | undefined;
  associations: ReadonlyMap<Object3D, Readonly<{ nodes?: number }> | undefined> | undefined;
  document: TauElectricalPayload | undefined;
  viewportHeight: number;
}>): Readonly<{
  frame: ElectricalBoardFrame | undefined;
  pickAt: (event: BoardPointerEvent) => ElectricalBoardPick | undefined;
  stepClick: (
    candidates: readonly ElectricalPickCandidate[],
    selected: ElectricalInspectTarget,
  ) => ElectricalPickCandidate | undefined;
}> {
  const frame = useMemo(
    () =>
      scene === undefined || associations === undefined || document === undefined
        ? undefined
        : createElectricalBoardFrame({ document, scene, associations }),
    [associations, document, scene],
  );
  const lastClick = useRef<string | undefined>(undefined);

  const pickAt = useCallback(
    (event: BoardPointerEvent): ElectricalBoardPick | undefined => {
      if (frame === undefined || document === undefined || !isElectricalBoardObject(frame, event.object)) {
        return undefined;
      }
      const { point, face, millimetersPerWorldUnit } = electricalBoardPointAt(frame, event.point);
      if (face === 'edge') {
        return { candidates: [] };
      }
      const tolerance =
        worldUnitsPerPixel(event.camera, { distance: event.distance, viewportHeight }) *
        millimetersPerWorldUnit *
        electricalPointerSlackPx;
      return { candidates: electricalCandidatesAt({ document, board: frame.board, point, side: face, tolerance }) };
    },
    [document, frame, viewportHeight],
  );

  // A second click over the same objects steps to the next one, then to nothing, as in the PCB view.
  const stepClick = useCallback((candidates: readonly ElectricalPickCandidate[], selected: ElectricalInspectTarget) => {
    const key = candidates.map(({ componentId, featureId }) => `${componentId}\0${featureId}`).join('\n');
    const isRepeat = lastClick.current === key;
    lastClick.current = key;
    return electricalClickTarget(candidates, { selected, isRepeat });
  }, []);

  return useMemo(() => ({ frame, pickAt, stepClick }), [frame, pickAt, stepClick]);
}
