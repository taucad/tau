import { Box3, BufferGeometry, Matrix4, Mesh, Vector3 } from 'three';
import type { Object3D } from 'three';
import { createElectricalHitIndex } from '@taucad/electrical';
import type {
  ElectricalBoard,
  ElectricalBoardId,
  ElectricalComponentId,
  ElectricalHit,
  ElectricalHitIndex,
  ElectricalLayerId,
  ElectricalPoint,
  TauElectricalPayload,
} from '@taucad/electrical';
import { electricalBoardBinding } from '#graphics/metadata/electrical-manifest.js';
import type { ElectricalFeatureId } from '#graphics/metadata/electrical-manifest.js';

/*
 * The 3D board's frame (electronics viewer charter D5, D6): a point the pick found on the board mesh goes through the
 * inverse of the GLB's board binding into board millimetres, and the document says what copper is there. Nothing in
 * the mesh names nets or pads; the side is read from the point's height in the board frame.
 */

/** Which face of the board a point lies on: a side's outer face, or the edge wall between them. @public */
export type ElectricalBoardFace = 'top' | 'bottom' | 'edge';

/**
 * A board of a presented GLB, placed: the node its document binds it to, and its extent through the board.
 *
 * @public
 */
export type ElectricalBoardFrame = Readonly<{
  board: ElectricalBoard;
  /** The object the binding names; the board's meshes are it or under it. */
  node: Object3D;
  /** Board millimetres to the node's local space: the binding's matrix. */
  boardToNode: Matrix4;
  /** The highest and lowest point of the board's own meshes, in board millimetres along its normal. */
  top: number;
  bottom: number;
}>;

/** The loader's record of which glTF node an object came from. */
type LoaderAssociation = Readonly<{ nodes?: number }>;

/**
 * Finds the board a document binds to a node of a loaded scene, and measures how far its meshes reach above and below
 * the board plane.
 *
 * @param input - The admitted document, the loaded scene and the loader's object-to-node associations.
 * @returns The frame, or `undefined` when the document has no board, no binding, or the bound node is not in the scene.
 * @public
 */
export const createElectricalBoardFrame = ({
  document,
  scene,
  associations,
}: Readonly<{
  document: TauElectricalPayload;
  scene: Object3D;
  associations: ReadonlyMap<Object3D, LoaderAssociation | undefined>;
}>): ElectricalBoardFrame | undefined => {
  const [board] = document.boards;
  const binding = board === undefined ? undefined : electricalBoardBinding(document, board.id);
  if (board === undefined || binding === undefined) {
    return undefined;
  }
  let node: Object3D | undefined;
  scene.traverse((object) => {
    node ??= associations.get(object)?.nodes === binding.node ? object : undefined;
  });
  if (node === undefined) {
    return undefined;
  }
  const boardToNode = new Matrix4().fromArray(binding.matrix);
  // The meshes' extent in the board frame: node space is the board's through the inverse binding.
  scene.updateWorldMatrix(true, true);
  const worldToBoard = new Matrix4().multiplyMatrices(node.matrixWorld, boardToNode).invert();
  const extent = new Box3();
  const local = new Box3();
  const meshToBoard = new Matrix4();
  node.traverse((object) => {
    const geometry: unknown = object instanceof Mesh ? object.geometry : undefined;
    if (!(geometry instanceof BufferGeometry)) {
      return;
    }
    if (!geometry.boundingBox) {
      geometry.computeBoundingBox();
    }
    if (geometry.boundingBox) {
      extent.union(
        local.copy(geometry.boundingBox).applyMatrix4(meshToBoard.multiplyMatrices(worldToBoard, object.matrixWorld)),
      );
    }
  });
  const half = board.thickness / 2;
  return extent.isEmpty()
    ? { board, node, boardToNode, top: half, bottom: -half }
    : { board, node, boardToNode, top: extent.max.z, bottom: extent.min.z };
};

/**
 * Whether an object is the board or one of its meshes.
 *
 * @param frame - The board's frame.
 * @param object - A picked object.
 * @returns `true` when the object is the bound node or under it.
 * @public
 */
export const isElectricalBoardObject = (frame: ElectricalBoardFrame, object: Object3D | undefined): boolean => {
  for (let current = object; current !== undefined; current = current.parent ?? undefined) {
    if (current === frame.node) {
      return true;
    }
  }
  return false;
};

/**
 * Board millimetres to world space, as the node is placed now.
 *
 * @param frame - The board's frame.
 * @param target - Receives the matrix.
 * @returns `target`.
 * @public
 */
export const electricalBoardToWorld = (frame: ElectricalBoardFrame, target: Matrix4 = new Matrix4()): Matrix4 =>
  target.multiplyMatrices(frame.node.matrixWorld, frame.boardToNode);

/**
 * A world point on the board, in the board frame: its plane point in millimetres and the face it lies on. A point
 * within a quarter of the board's thickness of a side's outermost surface is on that side; one between is on the edge
 * wall, which resolves to the board itself, never to copper.
 *
 * @param frame - The board's frame.
 * @param world - A point on the board mesh, in world space.
 * @returns The plane point, the face, and millimetres per world unit there.
 * @public
 */
export const electricalBoardPointAt = (
  frame: ElectricalBoardFrame,
  world: Vector3,
): Readonly<{ point: ElectricalPoint; face: ElectricalBoardFace; millimetersPerWorldUnit: number }> => {
  const boardToWorld = electricalBoardToWorld(frame);
  const local = world.clone().applyMatrix4(boardToWorld.clone().invert());
  const band = Math.min(frame.board.thickness / 4, (frame.top - frame.bottom) / 2);
  const face: ElectricalBoardFace =
    local.z >= frame.top - band ? 'top' : local.z <= frame.bottom + band ? 'bottom' : 'edge';
  const worldUnitsPerMillimeter = new Vector3().setFromMatrixColumn(boardToWorld, 0).length();
  return {
    point: [local.x, local.y],
    face,
    millimetersPerWorldUnit: worldUnitsPerMillimeter > 0 ? 1 / worldUnitsPerMillimeter : 1,
  };
};

/**
 * The copper layers seen from a side of the 3D board: its outer copper layer, the only one the mesh shows. A through
 * object (a via, a plated pad) lists that layer too.
 *
 * @param board - The board.
 * @param side - The side looked at.
 * @returns The layer ids.
 * @public
 */
export const outerCopperLayers = (board: ElectricalBoard, side: 'top' | 'bottom'): readonly ElectricalLayerId[] =>
  board.layers.filter((layer) => layer.kind === 'copper' && layer.side === side).map(({ id }) => id);

/**
 * One thing under the pointer on a board: what hovering or clicking it targets, as the PCB view names it (a pad names
 * its part too).
 *
 * @public
 */
export type ElectricalPickCandidate = Readonly<{
  componentId?: ElectricalComponentId;
  featureId?: ElectricalFeatureId;
}>;

const hitIndexes = new WeakMap<TauElectricalPayload, Map<ElectricalBoardId, ElectricalHitIndex>>();

/**
 * The document's hit index for a board, built once per document and board.
 *
 * @param document - An admitted document.
 * @param board - The board.
 * @returns The index.
 * @public
 */
export const electricalHitIndexOf = (document: TauElectricalPayload, board: ElectricalBoardId): ElectricalHitIndex => {
  let byBoard = hitIndexes.get(document);
  if (byBoard === undefined) {
    byBoard = new Map();
    hitIndexes.set(document, byBoard);
  }
  let index = byBoard.get(board);
  if (index === undefined) {
    index = createElectricalHitIndex(document, { board });
    byBoard.set(board, index);
  }
  return index;
};

const candidateOfHit = (hit: ElectricalHit): ElectricalPickCandidate =>
  hit.kind === 'pad' ? { componentId: hit.component, featureId: hit.id } : { featureId: hit.id };

/**
 * The copper under a point of a side of the 3D board, best first: pads, vias and traces as the hit test orders them on
 * that side's outer copper, then pours, which flood under everything else. Parts are their own meshes, so a part body
 * is found by the pick, not here.
 *
 * @param input - The document, its board, the plane point, the side and the slack in millimetres.
 * @returns The candidates, best first; empty on bare board.
 * @public
 */
export const electricalCandidatesAt = ({
  document,
  board,
  point,
  side,
  tolerance,
}: Readonly<{
  document: TauElectricalPayload;
  board: ElectricalBoard;
  point: ElectricalPoint;
  side: 'top' | 'bottom';
  tolerance: number;
}>): readonly ElectricalPickCandidate[] => {
  const hits = electricalHitIndexOf(document, board.id).hitTest(point, {
    side,
    visibleLayers: outerCopperLayers(board, side),
    tolerance,
  });
  return [
    ...hits.filter(({ kind }) => kind !== 'pour').map((hit) => candidateOfHit(hit)),
    ...hits.filter(({ kind }) => kind === 'pour').map((hit) => candidateOfHit(hit)),
  ];
};
