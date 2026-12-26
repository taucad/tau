import { getGltfOccurrenceLayers } from '#graphics/three/utils/gltf-surface-batches.js';
import * as THREE from 'three';
import { isSectionRemoved } from '#graphics/section-cuts.js';
import type { SectionPiece } from '#graphics/section-cuts.js';
import { ensureBvh, getBvh, getBvhGeometryBounds, getBvhStatus } from '#graphics/three/utils/bvh-cache.js';

const inverseMatrix = new THREE.Matrix4();
const localRay = new THREE.Ray();
const worldPoint = new THREE.Vector3();
const entryPoint = new THREE.Vector3();

/** The section a raycast respects: the union of `pieces`, in the render frame, is removed. */
export type RaycastClipState = Readonly<{
  enabled: boolean;
  pieces: readonly SectionPiece[];
}>;

/**
 * Whether the section leaves a point, built once per raycast for its hits and snaps; `undefined` when nothing is
 * clipped.
 *
 * A point up to a few ulps of its coordinates past a cut face is left, so a hit on the face is kept, as the clip draws
 * it. Each piece is tested by its cut faces alone: the two halves of a cutaway wider than 180° share a plane that is no
 * face, and without it each half becomes its face's half-space. The halves then overlap, the removed union is the
 * same, and the tolerance leaves no kept band inside the cutaway.
 */
export const createRaycastClipTest = (
  clipping: RaycastClipState | undefined,
): ((point: THREE.Vector3) => boolean) | undefined => {
  if (!clipping?.enabled || clipping.pieces.length === 0) {
    return undefined;
  }
  const pieces = clipping.pieces.map((piece) => ({ ...piece, halfSpaces: piece.faces.map(({ plane }) => plane) }));
  return (point) =>
    !isSectionRemoved(
      [point.x, point.y, point.z],
      pieces,
      Math.max(1, Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)) * Number.EPSILON * 64,
    );
};

/**
 * Whether `object` is a fat line (`LineSegments2`, on WebGL and WebGPU alike): a `Mesh` subclass that draws edges, not
 * a surface a ray can meet.
 *
 * @param object - The scene object.
 * @returns `true` for a fat line.
 * @public
 */
export const isFatLineMesh = (object: THREE.Object3D): boolean => object.type === 'LineSegments2';

function isWorldVisible(object: THREE.Object3D): boolean {
  let current: THREE.Object3D | undefined = object;
  while (current) {
    if (!current.visible) {
      return false;
    }
    current = current.parent ?? undefined;
  }

  return true;
}

const toWorldHit = ({
  hit,
  mesh,
  raycaster,
}: {
  readonly hit: THREE.Intersection;
  readonly mesh: THREE.Mesh;
  readonly raycaster: THREE.Raycaster;
}): THREE.Intersection<THREE.Mesh> | undefined => {
  worldPoint.copy(hit.point).applyMatrix4(mesh.matrixWorld);
  const distance = worldPoint.distanceTo(raycaster.ray.origin);
  if (distance < raycaster.near || distance > raycaster.far) {
    return undefined;
  }

  return {
    ...hit,
    distance,
    point: worldPoint.clone(),
    object: mesh,
  };
};

/** Settles once every wait has, however each ends. */
const settleAll = async (waits: ReadonlyArray<Promise<unknown>>): Promise<void> => {
  await Promise.allSettled(waits);
};

/**
 * A model pick: the nearest visible, unclipped hit, or none. `pending` means a mesh whose tree is still building in the
 * worker lies nearer along the ray than any answered hit, so the answer is not known yet: a consumer treats it as "not
 * yet", never as a miss. `whenReady` settles when those trees land or fail, for the consumer to ask again.
 */
export type MeshPick = Readonly<{
  hit: THREE.Intersection<THREE.Mesh> | undefined;
  pending: boolean;
  whenReady: Promise<void> | undefined;
  /**
   * Set when `hit` is on a section cap: the fill a cut draws where it opens a solid. The hit's `object` is the solid,
   * its `face` carries the cap's normal toward the viewer, and it has no `faceIndex`.
   */
  cap?: SectionCapPick;
}>;

/**
 * The cut whose cap a pick landed on, and a triangle of the body the cap fills: where the ray leaves it, so a caller
 * can name the body (a measure point's) without a face of its own.
 */
export type SectionCapPick = Readonly<{ cutId: string; bodyFaceIndex?: number }>;

/**
 * Raycasts the surface meshes for the nearest visible hit that clipping keeps, through each geometry's tree; fat lines
 * among them are skipped. A geometry
 * under the synchronous threshold is built on first use; a larger one is requested from the BVH worker and makes the
 * pick pending only when the ray enters its bounds before the nearest answered hit, so a farther mesh never wins in its
 * place. A geometry whose build failed is skipped.
 */
export function raycastFirstVisibleMeshHit({
  raycaster,
  meshes,
  clipping,
  caps = false,
}: {
  readonly raycaster: THREE.Raycaster;
  readonly meshes: readonly THREE.Mesh[];
  readonly clipping?: RaycastClipState;
  /** Also stop on section caps, which the stencil draws but no mesh holds. */
  readonly caps?: boolean;
}): MeshPick {
  let nearest: THREE.Intersection<THREE.Mesh> | undefined;
  const solids: THREE.Mesh[] = [];
  let pendingDistance = Number.POSITIVE_INFINITY;
  const waits: Array<Promise<unknown>> = [];
  const isKept = createRaycastClipTest(clipping);

  for (const mesh of meshes) {
    const positionAttribute = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (
      // A fat line is a mesh only to the renderer: its position attribute is a quad template the shader widens per
      // segment, not a surface, so a tree over it answers rays that meet nothing drawn.
      isFatLineMesh(mesh) ||
      !isWorldVisible(mesh) ||
      !raycaster.layers.test(getGltfOccurrenceLayers(mesh)) ||
      positionAttribute === undefined
    ) {
      continue;
    }

    mesh.updateWorldMatrix(true, false);
    inverseMatrix.copy(mesh.matrixWorld).invert();
    localRay.copy(raycaster.ray).applyMatrix4(inverseMatrix);

    if (!localRay.intersectBox(getBvhGeometryBounds(mesh.geometry), entryPoint)) {
      continue;
    }

    const bvh = getBvh(mesh.geometry);
    if (bvh && caps) {
      solids.push(mesh);
    }
    if (!bvh) {
      if (getBvhStatus(mesh.geometry).status !== 'failed') {
        waits.push(ensureBvh(mesh.geometry));
        const entryDistance = entryPoint.applyMatrix4(mesh.matrixWorld).distanceTo(raycaster.ray.origin);
        if (entryDistance <= raycaster.far) {
          pendingDistance = Math.min(pendingDistance, entryDistance);
        }
      }
      continue;
    }

    const firstHit = isKept ? undefined : bvh.raycastFirst(localRay, mesh.material, 0, Number.POSITIVE_INFINITY);
    const hits = isKept
      ? bvh.raycast(localRay, mesh.material, 0, Number.POSITIVE_INFINITY)
      : firstHit
        ? [firstHit]
        : [];

    for (const hit of hits) {
      const nextNearest = toWorldHit({ hit, mesh, raycaster });
      if (!nextNearest) {
        continue;
      }

      if (isKept && !isKept(nextNearest.point)) {
        continue;
      }

      if (nearest && nextNearest.distance >= nearest.distance) {
        continue;
      }

      nearest = nextNearest;
      if (!isKept) {
        break;
      }
    }
  }

  const capHit =
    caps && isKept && clipping
      ? raycastSectionCap({
          raycaster,
          solids,
          pieces: clipping.pieces,
          isKept,
          before: Math.min(nearest?.distance ?? Number.POSITIVE_INFINITY, raycaster.far),
        })
      : undefined;
  const first = capHit?.hit ?? nearest;
  const pending = pendingDistance < (first?.distance ?? Number.POSITIVE_INFINITY);
  return {
    hit: pending ? undefined : first,
    pending,
    whenReady: pending ? settleAll(waits) : undefined,
    ...(capHit === undefined || pending
      ? {}
      : {
          cap: {
            cutId: capHit.cutId,
            ...(capHit.bodyFace === undefined ? {} : { bodyFaceIndex: capHit.bodyFace }),
          },
        }),
  };
}

const capPoint = new THREE.Vector3();
const capProbe = new THREE.Vector3();
const capNormal = new THREE.Vector3();
const capInverse = new THREE.Matrix4();
const capLocalRay = new THREE.Ray();
const capLocalPoint = new THREE.Vector3();

const capBounds = new THREE.Box3();

/**
 * What the ray meets of `mesh` past `distance`, in one pass over its tree: the winding number about the ray's point
 * there (how many more times the ray leaves the surface than it enters it, as the stencil counts it to draw a cap;
 * positive inside a closed, outward-facing solid), the distance to the nearest surface past it, and the triangle
 * where the ray leaves the innermost body that holds the point: the first exit no entry past the point pairs with.
 */
const surfacePast = (
  mesh: THREE.Mesh,
  ray: THREE.Ray,
  distance: number,
): { winding: number; exit: number; bodyFace: number | undefined } => {
  const bvh = getBvh(mesh.geometry);
  if (!bvh) {
    return { winding: 0, exit: Number.POSITIVE_INFINITY, bodyFace: undefined };
  }
  capInverse.copy(mesh.matrixWorld).invert();
  capLocalRay.copy(ray).applyMatrix4(capInverse);
  /* A mirroring transform turns faces inside out; the count follows the world, not the local frame. */
  const handedness = mesh.matrixWorld.determinant() < 0 ? -1 : 1;
  const crossings: Array<{ at: number; sign: number; faceIndex: number | undefined }> = [];
  for (const hit of bvh.raycast(capLocalRay, THREE.DoubleSide, 0, Number.POSITIVE_INFINITY)) {
    if (!hit.face) {
      continue;
    }
    const at = capLocalPoint.copy(hit.point).applyMatrix4(mesh.matrixWorld).distanceTo(ray.origin);
    if (at > distance) {
      crossings.push({
        at,
        sign: Math.sign(hit.face.normal.dot(capLocalRay.direction)) * handedness,
        faceIndex: hit.faceIndex ?? undefined,
      });
    }
  }
  crossings.sort((left, right) => left.at - right.at);
  let winding = 0;
  let depth = 0;
  let bodyFace: number | undefined;
  for (const { sign, faceIndex } of crossings) {
    winding += sign;
    if (bodyFace === undefined && sign > 0 && depth === 0) {
      bodyFace = faceIndex;
    }
    depth = Math.max(0, depth - sign);
  }
  return { winding, exit: crossings[0]?.at ?? Number.POSITIVE_INFINITY, bodyFace };
};

/** Where a ray passes a cut face from removed space into kept space: a cap is in view there if a solid holds the point. */
export type SectionOpening = Readonly<{
  distance: number;
  point: THREE.Vector3;
  cutId: string;
  /** The cut face's normal, turned against the ray. */
  normal: THREE.Vector3;
}>;

/**
 * The places where a ray passes into kept space through a cut face, nearest first.
 *
 * @param options - The ray, the section, what it keeps and the distance to stop before.
 * @returns Each place, whether or not a solid is there.
 */
export const sectionOpenings = ({
  raycaster,
  pieces,
  isKept,
  before,
}: {
  readonly raycaster: THREE.Raycaster;
  readonly pieces: readonly SectionPiece[];
  readonly isKept: (point: THREE.Vector3) => boolean;
  readonly before: number;
}): readonly SectionOpening[] => {
  const { ray } = raycaster;
  const openings: SectionOpening[] = [];
  for (const piece of pieces) {
    for (const face of piece.faces) {
      const [nx, ny, nz] = face.plane.normal;
      capNormal.set(nx, ny, nz);
      const facing = capNormal.dot(ray.direction);
      if (facing === 0) {
        continue;
      }
      const distance = (face.plane.constant - capNormal.dot(ray.origin)) / facing;
      if (!(distance > raycaster.near) || distance >= before) {
        continue;
      }
      ray.at(distance, capPoint);
      const step = 1e-6 * Math.max(1, distance, capPoint.length());
      /* Visible cap: removed just before the face along the ray, kept just past it. */
      if (isKept(ray.at(distance - step, capProbe)) || !isKept(ray.at(distance + step, capProbe))) {
        continue;
      }
      openings.push({
        distance,
        point: capPoint.clone(),
        cutId: face.cutId,
        normal: capNormal.clone().multiplyScalar(facing > 0 ? -1 : 1),
      });
    }
  }
  return openings.sort((left, right) => left.distance - right.distance);
};

/**
 * The nearest section cap along the ray before `before`: where the ray passes a cut face from removed space into kept
 * space inside a solid. The solid is the one whose next surface along the ray is nearest, the innermost when parts
 * nest. A cap on an open surface is found where its winding still counts it inside.
 */
const raycastSectionCap = ({
  solids,
  ...section
}: Parameters<typeof sectionOpenings>[0] & { readonly solids: readonly THREE.Mesh[] }):
  | { hit: THREE.Intersection<THREE.Mesh>; cutId: string; bodyFace: number | undefined }
  | undefined => {
  const { ray } = section.raycaster;
  for (const { distance, point, cutId, normal } of sectionOpenings(section)) {
    let solid: THREE.Mesh | undefined;
    let solidExit = Number.POSITIVE_INFINITY;
    let solidBodyFace: number | undefined;
    for (const mesh of solids) {
      if (!capBounds.copy(getBvhGeometryBounds(mesh.geometry)).applyMatrix4(mesh.matrixWorld).containsPoint(point)) {
        continue;
      }
      const { winding, exit, bodyFace } = surfacePast(mesh, ray, distance);
      if (winding > 0 && exit < solidExit) {
        solid = mesh;
        solidExit = exit;
        solidBodyFace = bodyFace;
      }
    }
    if (solid === undefined) {
      continue;
    }
    /* The cap faces the viewer, against the ray; the face normal is in the solid's frame like a mesh hit's. */
    const localNormal = normal.clone().transformDirection(capInverse.copy(solid.matrixWorld).invert()).normalize();
    return {
      cutId,
      bodyFace: solidBodyFace,
      hit: {
        distance,
        point,
        object: solid,
        face: { a: 0, b: 0, c: 0, normal: localNormal, materialIndex: 0 },
      },
    };
  }
  return undefined;
};
