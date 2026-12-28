/* oxlint-disable eslint/no-bitwise -- Stencil references and masks are bit fields. */
import * as THREE from 'three';
import type { MeshBasicNodeMaterial, Node, UniformNode } from 'three/webgpu';
import {
  clamp,
  dFdx,
  dFdy,
  dot,
  length,
  max,
  mix,
  sRGBTransferEOTF,
  sRGBTransferOETF,
  select,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import type { ResolvedGraphicsBackend } from '#graphics/graphics-settings.js';
import { isSameSectionHalfSpace, resolveSectionFaces, resolveSectionTrimmingPieces } from '#graphics/section-cuts.js';
import type { SectionFace, SectionHalfSpace, SectionPiece } from '#graphics/section-cuts.js';
import { createSectionCapOutlineNodeMaterial } from '#graphics/three/materials/section-cap-outline.node.js';
import { boxCrossesSectionRegion, boxDistanceRange } from '#graphics/three/utils/section-regions.js';
import { createSectionOutlineGeometryCache } from '#graphics/three/utils/section-outline-geometry.js';
import {
  createSectionCapOutlineFaces,
  createSectionCapOutlineMaterial,
  writeSectionCapOutlineCamera,
  writeSectionCapOutlineFaces,
} from '#graphics/three/materials/section-cap-outline.material.js';
import type { SectionCapOutlineFaces } from '#graphics/three/materials/section-cap-outline.material.js';
import {
  createSectionClip,
  createSectionClipMask,
  installSectionClip,
  writeSectionClip,
} from '#graphics/three/materials/section-clip.js';
import type { SectionClip } from '#graphics/three/materials/section-clip.js';
import {
  applySectionCapStencilPass,
  applySectionCountPass,
  createSectionStencilMaterial,
} from '#graphics/three/materials/section-stencil.material.js';
import type { SectionStencilPass } from '#graphics/three/materials/section-stencil.material.js';
import {
  createVertexColoredStripedMaterialForBackend,
  setVertexColoredStripedMaterialStripes,
} from '#graphics/three/materials/striped-material.js';
import type { StripedCapStripes } from '#graphics/three/materials/striped-material.js';
import { createVertexColoredStripedNodeMaterial } from '#graphics/three/materials/striped-material.node.js';
import type { StripedCapColorNodes } from '#graphics/three/materials/striped-material.node.js';
import {
  sectionCapDarkStripeScale,
  sectionCapLightStripeMix,
  sectionCapStripeLuminanceThreshold,
} from '#graphics/three/materials/striped-material-resolve-appearance.js';
import { applySectionCapDepthState } from '#graphics/three/materials/section-cap-depth-state.js';
import type { FieldSectionCap } from '#graphics/three/materials/field-presenter.node.js';
import { sectionCapOpenChainColor, sectionCapOpenChainWidthScale } from '#graphics/three/overlay-colors.constants.js';
import { getModelOwnMaterials, sectionRegionKey } from '#graphics/three/materials/model-own-materials.js';
import type {
  SectionCountPass,
  SectionOutlineSurface,
  SectionRegion,
} from '#graphics/three/materials/model-own-materials.js';
import { getBvhGeometryBounds } from '#graphics/three/utils/bvh-cache.js';
import { resolveSectionCapStyle } from '#graphics/three/utils/section-cap-style.js';
import type { SectionCapHatch } from '#graphics/three/utils/section-cap-stripe-angles.js';
import type { SectionLoopCapSource } from '#graphics/three/utils/section-loop-caps.js';

/** An sRGB hex colour's components as written, 0 to 1, without colour management. */
const writeSrgbComponents = (target: THREE.Vector3, hex: number): void => {
  target.set(((hex >> 16) & 0xff) / 255, ((hex >> 8) & 0xff) / 255, (hex & 0xff) / 255);
};

/**
 * A field cap's base and stripe colours per pixel, as a mesh cap derives them from its part's tint on the CPU
 * (`mixModelEmphasisTint` then `resolveStripedAppearance`): the field's linear colour is mixed toward the emphasis in
 * sRGB, and the stripe is the base darkened, or lightened when the base is dark.
 */
const fieldCapColors = (
  color: Node<'vec3'>,
  toward: UniformNode<'vec3', THREE.Vector3>,
  amount: UniformNode<'float', number>,
): StripedCapColorNodes => {
  // Three types both transfer functions as untyped nodes; each takes and returns a vec3.
  const own = sRGBTransferOETF(clamp(color, 0, 1)) as Node<'vec3'>;
  const base = (sRGBTransferEOTF(mix(own, toward, amount)) as Node<'vec3'>).toVar('tauFieldCapBase');
  const luminance = dot(base, vec3(0.2126, 0.7152, 0.0722));
  const stripe = select(
    luminance.greaterThan(sectionCapStripeLuminanceThreshold),
    base.mul(sectionCapDarkStripeScale),
    mix(base, vec3(1, 1, 1), sectionCapLightStripeMix),
  );
  return { base, stripe };
};

/** One source to cap: the meshes that bound it, as drawn, and how its cut faces look. */
export type SectionStencilCapSource = Readonly<{
  key: string;
  /** Overlap is shown only between sources of different owners. */
  ownerKey: string;
  /** The meshes the source shows: counted for an exact cap, and outlined either way. */
  meshes: readonly THREE.Mesh[];
  /**
   * Set for a source that is not a closed solid: its cap is counted from the fans over the closed loops each face's
   * slice found instead of from its meshes, and its open chains are outlined in the open-chain colour.
   */
  loops?: SectionLoopCapSource;
  /**
   * The cap's tint, emphasis included. A field's cap takes its tint per pixel from `field.color` instead, and mixes it
   * toward this colour by `tintMix`.
   */
  tintHex: number;
  /**
   * For a field: how far its colour at each cap pixel is mixed toward `tintHex` (the part's hover or selection), in
   * sRGB as `mixModelEmphasisTint` mixes a part's tint. 0, the default, shows the field's own colour.
   */
  tintMix?: number;
  /** The part's hatch angle and spacing; every source of one part shares it. Defaults to 45° at the cap spacing. */
  hatch?: SectionCapHatch;
  /** The outline colour where the cut meets the source's surfaces. */
  edgeHex: number;
  /**
   * Set for a field (WebGPU only): its `meshes` are the proxy box, which bounds the cap, and the field itself is the
   * inside test in place of the stencil count, evaluated once per cap pixel. Its outline is drawn by the same
   * fragment where the field's zero contour is within the outline width; a field takes no part in overlap marks.
   */
  field?: FieldSectionCap;
  /**
   * Set for a source whose surface is traced on its meshes (WebGPU only; each has {@link SectionOwnMaterials}). Its cap is
   * where the ray crosses that surface an odd number of times both past the cut and between it and the eye.
   */
  traced?: Readonly<{
    /** Whether the solid holds a point of the world: asked of an eye within its bounds. */
    holds: (point: THREE.Vector3) => boolean;
  }>;
}>;

export type SectionStencilCapFrame = Readonly<{
  camera: THREE.Camera;
  /** The removed pieces, in render space. */
  pieces: readonly SectionPiece[];
  /** How far past their planes the model's clip removes the pieces, in render units: the counts start there too. */
  reach?: number;
  sources: readonly SectionStencilCapSource[];
  stripes: StripedCapStripes;
  /** The outline width, and the height of the viewport it is drawn into, in device pixels. */
  outlineWidthPixels: number;
  viewportHeightPixels: number;
}>;

/** What one frame drew: counts that depend on the number of pieces and meshes, never on triangles. */
export type SectionStencilCapStats = {
  pieceCount: number;
  /** Pieces seen from their removed side, so with a cap to draw. */
  drawnPieceCount: number;
  /** Per drawn piece, the sources whose bounds cross its exit region, summed. */
  crossingSourceCount: number;
  /** Per drawn piece, the sources tested for overlap with an earlier owner, summed. */
  overlapCandidateSourceCount: number;
  outlineSourceCount: number;
  /** Per drawn piece, the crossing sources capped from their per-loop slices, summed. */
  loopSourceCount: number;
  /** Draws of open-chain outlines. */
  openChainDrawCount: number;
  /** Mesh draws of the sources' own geometry and per-loop slices: stencil counts and outlines. */
  meshDrawCount: number;
  /** Draws of cap polygons: caps, marks and clears. */
  polygonDrawCount: number;
  /** Whether this frame built its draw list, or reused the one a camera-only frame leaves untouched. */
  rebuilt: boolean;
  /** Building the draw list: bounds, crossing, grouping, overlap, polygon clipping, clips and outline faces. */
  buildMilliseconds: number;
  /** Building the draw list and submitting it, so `buildMilliseconds` is the part no draw pays for. */
  submitMilliseconds: number;
};

/** The part of a renderer the caps draw with; both backends have it. */
export type SectionStencilCapRenderer = {
  autoClear: boolean;
  render: (scene: THREE.Object3D, camera: THREE.Camera) => unknown;
};

export type SectionStencilCaps = Readonly<{
  /**
   * Draws the caps of `frame` over what the renderer's target holds, testing against its depth: call it after the
   * model's pass, with that pass's depth in the target, which needs a stencil. Each piece zeroes the stencil where it
   * reads it before drawing, so whatever the target held there does not matter.
   */
  render: (renderer: SectionStencilCapRenderer, frame: SectionStencilCapFrame) => SectionStencilCapStats;
  /** The pass's own scene, for inspection. */
  scene: THREE.Scene;
  dispose: () => void;
}>;

// ---------------------------------------------------------------------------
// Geometry on a cut plane
// ---------------------------------------------------------------------------

const maxPolygonVertices = 8;
const boxCorners = Array.from({ length: 8 }, () => new THREE.Vector3());
const boxEdges = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
] as const;
const cornerDistances = new Float64Array(8);
const _normal = new THREE.Vector3();
const _u = new THREE.Vector3();
const _v = new THREE.Vector3();
const _centroid = new THREE.Vector3();
const _scratch = new THREE.Vector3();

/** An attribute's revision, through its interleaved buffer where it has one. */
const attributeVersion = (attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): number =>
  'data' in attribute ? attribute.data.version : attribute.version;

const signedDistance = ({ normal, constant }: SectionHalfSpace, point: THREE.Vector3): number =>
  normal[0] * point.x + normal[1] * point.y + normal[2] * point.z - constant;

/** Two unit axes in the plane of `normal`, the same for every plane with that normal, so stripes line up. */
export const writeSectionPlaneAxes = (
  normal: readonly [number, number, number],
  u: THREE.Vector3,
  v: THREE.Vector3,
): void => {
  _normal.set(normal[0], normal[1], normal[2]);
  const arbitrary = Math.abs(normal[2]) < 0.9 ? _scratch.set(0, 0, 1) : _scratch.set(0, 1, 0);
  u.crossVectors(_normal, arbitrary).normalize();
  v.crossVectors(_normal, u);
};

/**
 * The polygon where the plane of `plane` meets `box`, clipped to the points every bound holds, in order around it.
 * Writes at most {@link maxPolygonVertices} points into `out` and returns how many; fewer than three is no polygon.
 */
// oxlint-disable-next-line max-params -- The plane, box, bounds and output buffer are distinct inputs of the hot clip.
export const writeSectionPlanePolygon = (
  plane: SectionHalfSpace,
  box: THREE.Box3,
  bounds: readonly SectionHalfSpace[],
  out: THREE.Vector3[],
): number => {
  for (let index = 0; index < 8; index++) {
    const corner = boxCorners[index]!.set(
      index & 1 ? box.max.x : box.min.x,
      index & 2 ? box.max.y : box.min.y,
      index & 4 ? box.max.z : box.min.z,
    );
    cornerDistances[index] = signedDistance(plane, corner);
  }
  let count = 0;
  for (const [start, end] of boxEdges) {
    const startDistance = cornerDistances[start]!;
    const endDistance = cornerDistances[end]!;
    if ((startDistance < 0 && endDistance < 0) || (startDistance > 0 && endDistance > 0)) {
      continue;
    }
    const span = startDistance - endDistance;
    const t = span === 0 ? 0 : startDistance / span;
    const point = (out[count] ??= new THREE.Vector3()).lerpVectors(boxCorners[start]!, boxCorners[end]!, t);
    // A corner on the plane ends three edges; keep it once.
    let isRepeat = false;
    for (let other = 0; other < count; other++) {
      if (out[other]!.distanceToSquared(point) <= 1e-24) {
        isRepeat = true;
        break;
      }
    }
    if (!isRepeat) {
      count++;
    }
  }
  if (count < 3) {
    return 0;
  }
  // Order the points by angle around their centroid, in the plane.
  writeSectionPlaneAxes(plane.normal, _u, _v);
  _centroid.set(0, 0, 0);
  for (let index = 0; index < count; index++) {
    _centroid.add(out[index]!);
  }
  _centroid.divideScalar(count);
  const angles = new Map<THREE.Vector3, number>();
  for (let index = 0; index < count; index++) {
    _scratch.subVectors(out[index]!, _centroid);
    angles.set(out[index]!, Math.atan2(_scratch.dot(_v), _scratch.dot(_u)));
  }
  const ordered = out.slice(0, count).sort((left, right) => angles.get(left)! - angles.get(right)!);
  for (let index = 0; index < count; index++) {
    out[index] = ordered[index]!;
  }
  for (const bound of bounds) {
    count = clipPolygon(out, count, bound);
    if (count < 3) {
      return 0;
    }
  }
  return count;
};

const clipInput: THREE.Vector3[] = Array.from({ length: maxPolygonVertices + 1 }, () => new THREE.Vector3());

/** Keeps the part of a convex polygon where `bound` holds (`distance ≥ 0`), in place. */
const clipPolygon = (points: THREE.Vector3[], count: number, bound: SectionHalfSpace): number => {
  for (let index = 0; index < count; index++) {
    clipInput[index]!.copy(points[index]!);
  }
  let written = 0;
  for (let index = 0; index < count; index++) {
    const current = clipInput[index]!;
    const next = clipInput[(index + 1) % count]!;
    const currentDistance = signedDistance(bound, current);
    const nextDistance = signedDistance(bound, next);
    if (currentDistance >= 0) {
      points[written++]!.copy(current);
    }
    if (currentDistance >= 0 !== nextDistance >= 0 && written < maxPolygonVertices) {
      points[written++]!.lerpVectors(current, next, currentDistance / (currentDistance - nextDistance));
    }
    if (written >= maxPolygonVertices) {
      break;
    }
  }
  return written;
};

// ---------------------------------------------------------------------------
// Pooled draw objects
// ---------------------------------------------------------------------------

type PolygonStyle = Readonly<{
  base: readonly [number, number, number];
  stripe: readonly [number, number, number];
  axis: readonly [number, number];
}>;

const neutralStyle: PolygonStyle = { base: [1, 1, 1], stripe: [1, 1, 1], axis: [0, 1] };

const polygonAttributes = [
  ['position', 3],
  ['aPlaneUv', 2],
  ['aCapBaseColor', 3],
  ['aCapStripeColor', 3],
  ['aCapStripeAxis', 2],
] as const;

/** Triangles of one convex polygon at most, as a fan. */
const maxPolygonIndices = (maxPolygonVertices - 2) * 3;

/** Room for `polygons` convex polygons, each a fan over its own vertices. */
const createPolygonGeometry = (polygons: number): THREE.BufferGeometry => {
  const geometry = new THREE.BufferGeometry();
  for (const [name, itemSize] of polygonAttributes) {
    geometry.setAttribute(
      name,
      new THREE.BufferAttribute(new Float32Array(polygons * maxPolygonVertices * itemSize), itemSize).setUsage(
        THREE.DynamicDrawUsage,
      ),
    );
  }
  geometry.setIndex(
    new THREE.BufferAttribute(new Uint32Array(polygons * maxPolygonIndices), 1).setUsage(THREE.DynamicDrawUsage),
  );
  geometry.setDrawRange(0, 0);
  return geometry;
};

/** Write the GPU payload only when its float32 representation changes. */
const writePolygonComponent = (attribute: THREE.BufferAttribute, offset: number, value: number): boolean => {
  const stored = attribute.array instanceof Float32Array ? Math.fround(value) : value;
  if (attribute.array[offset] === stored) {
    return false;
  }
  attribute.array[offset] = stored;
  return true;
};

/**
 * One draw of every polygon a pass takes at one order with one material. Polygons that share a draw must not cover
 * the same pixel, or must not care in which order they do.
 */
type PolygonBatch = {
  mesh: THREE.Mesh;
  /** Polygons the geometry has room for. */
  capacity: number;
  /** Vertices and indices written by this build. */
  vertices: number;
  indices: number;
  /** Per attribute (and the index last), whether this build changed it. */
  readonly changed: Uint8Array<ArrayBuffer>;
};

const createPolygonBatch = (): PolygonBatch => ({
  mesh: createDrawObject(createPolygonGeometry(1)),
  capacity: 1,
  vertices: 0,
  indices: 0,
  changed: new Uint8Array(polygonAttributes.length + 1),
});

/**
 * Doubles a batch's room in a new draw that keeps what this build already wrote, and returns the draw it replaces. A
 * new draw rather than new geometry on the old one: the WebGPU renderer keeps per-draw state that would otherwise
 * still read the old geometry.
 */
const growPolygonBatch = (batch: PolygonBatch): THREE.Mesh => {
  const previous = batch.mesh;
  const geometry = createPolygonGeometry(batch.capacity * 2);
  for (const [name] of polygonAttributes) {
    (geometry.getAttribute(name) as THREE.BufferAttribute).array.set(
      (previous.geometry.getAttribute(name) as THREE.BufferAttribute).array,
    );
  }
  geometry.index!.array.set(previous.geometry.index!.array);
  const mesh = createDrawObject(geometry);
  mesh.material = previous.material;
  mesh.matrix.copy(previous.matrix);
  mesh.matrixWorld.copy(previous.matrixWorld);
  mesh.renderOrder = previous.renderOrder;
  mesh.visible = previous.visible;
  batch.mesh = mesh;
  batch.capacity *= 2;
  batch.changed.fill(1);
  return previous;
};

// oxlint-disable-next-line max-params -- A pooled geometry write takes its points, count, normal and style apart.
const writePolygonToBatch = (
  batch: PolygonBatch,
  points: readonly THREE.Vector3[],
  count: number,
  normal: readonly [number, number, number],
  style: PolygonStyle,
): void => {
  const { geometry } = batch.mesh;
  writeSectionPlaneAxes(normal, _u, _v);
  const [position, planeUv, base, stripe, axis] = polygonAttributes.map(
    ([name]) => geometry.getAttribute(name) as THREE.BufferAttribute,
  ) as [
    THREE.BufferAttribute,
    THREE.BufferAttribute,
    THREE.BufferAttribute,
    THREE.BufferAttribute,
    THREE.BufferAttribute,
  ];
  // Per attribute (and the index last), whether this polygon changed it.
  const wrote: [boolean, boolean, boolean, boolean, boolean, boolean] = [false, false, false, false, false, false];
  const first = batch.vertices;
  for (let index = 0; index < count; index++) {
    const point = points[index]!;
    const vertex = first + index;
    wrote[0] = writePolygonComponent(position, vertex * 3, point.x) || wrote[0];
    wrote[0] = writePolygonComponent(position, vertex * 3 + 1, point.y) || wrote[0];
    wrote[0] = writePolygonComponent(position, vertex * 3 + 2, point.z) || wrote[0];
    wrote[1] = writePolygonComponent(planeUv, vertex * 2, point.dot(_u)) || wrote[1];
    wrote[1] = writePolygonComponent(planeUv, vertex * 2 + 1, point.dot(_v)) || wrote[1];
    for (let component = 0; component < 3; component++) {
      wrote[2] = writePolygonComponent(base, vertex * 3 + component, style.base[component]!) || wrote[2];
      wrote[3] = writePolygonComponent(stripe, vertex * 3 + component, style.stripe[component]!) || wrote[3];
    }
    wrote[4] = writePolygonComponent(axis, vertex * 2, style.axis[0]) || wrote[4];
    wrote[4] = writePolygonComponent(axis, vertex * 2 + 1, style.axis[1]) || wrote[4];
  }
  // A fan: the polygon is convex.
  const index = geometry.index!;
  for (let corner = 1; corner < count - 1; corner++) {
    wrote[5] = writePolygonComponent(index, batch.indices++, first) || wrote[5];
    wrote[5] = writePolygonComponent(index, batch.indices++, first + corner) || wrote[5];
    wrote[5] = writePolygonComponent(index, batch.indices++, first + corner + 1) || wrote[5];
  }
  for (const [index, isWritten] of wrote.entries()) {
    if (isWritten) {
      batch.changed[index] = 1;
    }
  }
  batch.vertices += count;
};

/** Hands this build's writes of `batch` to the renderer. */
const finishPolygonBatch = (batch: PolygonBatch): void => {
  const { geometry } = batch.mesh;
  const attributes = [
    ...polygonAttributes.map(([name]) => geometry.getAttribute(name) as THREE.BufferAttribute),
    geometry.index!,
  ];
  for (const [index, attribute] of attributes.entries()) {
    if (batch.changed[index]) {
      const length = index === attributes.length - 1 ? batch.indices : batch.vertices * attribute.itemSize;
      // Keep pending ranges until the renderer consumes them, including repeated writes before a draw.
      attribute.addUpdateRange(0, length);
      attribute.needsUpdate = true;
    }
  }
  batch.changed.fill(0);
  geometry.setDrawRange(0, batch.indices);
};

const createDrawObject = (geometry: THREE.BufferGeometry): THREE.Mesh => {
  const mesh = new THREE.Mesh(geometry);
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldAutoUpdate = false;
  mesh.frustumCulled = false;
  mesh.visible = false;
  return mesh;
};

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

type CapSlot = { clip: SectionClip; material: THREE.Material };
type CountSlot = { clip: SectionClip; back: THREE.Material; front: THREE.Material };
type FillSlot = { clip: SectionClip; material: THREE.Material };

type SourceBox = Readonly<{ source: SectionStencilCapSource; box: THREE.Box3 }>;

/** Bounds grown by this share of their diagonal, so a cap polygon covers every pixel of the solid's cut. */
const boundsMargin = 1e-3;

const writeSourceBox = (source: SectionStencilCapSource, box: THREE.Box3, scratch: THREE.Box3): THREE.Box3 => {
  box.makeEmpty();
  for (const mesh of source.meshes) {
    box.union(scratch.copy(getBvhGeometryBounds(mesh.geometry)).applyMatrix4(mesh.matrixWorld));
  }
  if (!box.isEmpty()) {
    box.expandByScalar(Math.max(box.min.distanceTo(box.max) * boundsMargin, 1e-9));
  }
  return box;
};

/** The pieces that remove what lies outside a face's bounds, so a fan on its plane counts only inside the face. */
const outsideFaceBounds = (face: SectionFace): SectionPiece[] =>
  face.bounds.map(({ normal, constant }) => ({
    cutId: face.cutId,
    halfSpaces: [{ normal: [-normal[0], -normal[1], -normal[2]], constant: -constant }],
    faces: [],
  }));

/**
 * Whether the eye is inside the solid of a traced source, where the section opened it: a ray then crosses its surface an
 * odd number of times in all. An orthographic ray is a whole line, from outside everything.
 */
const isEyeInside = (camera: THREE.Camera, { traced }: SectionStencilCapSource, box: THREE.Box3): boolean =>
  traced !== undefined &&
  !isOrthographic(camera) &&
  box.containsPoint(_scratch.setFromMatrixPosition(camera.matrixWorld)) &&
  traced.holds(_scratch);

const isOrthographic = (camera: THREE.Camera): boolean =>
  (camera as Partial<THREE.OrthographicCamera>).isOrthographicCamera === true;

/**
 * The half-spaces of `piece` a camera ray leaves it through: for a perspective camera, those whose removed side holds
 * the eye; for an orthographic one, those its parallel rays run out of.
 */
export const resolveSectionExitHalfSpaces = (camera: THREE.Camera, piece: SectionPiece): SectionHalfSpace[] => {
  if (isOrthographic(camera)) {
    camera.getWorldDirection(_scratch);
    return piece.halfSpaces.filter(
      ({ normal }) => normal[0] * _scratch.x + normal[1] * _scratch.y + normal[2] * _scratch.z < 0,
    );
  }
  _scratch.setFromMatrixPosition(camera.matrixWorld);
  return piece.halfSpaces.filter((halfSpace) => signedDistance(halfSpace, _scratch) > 0);
};

/**
 * The stencil section caps of one viewer and backend.
 *
 * For each piece seen from its removed side, every closed source whose bounds cross the piece's exit region counts its
 * surfaces behind the exit face into the stencil (back faces up, front faces down, clipped to the exit region alone),
 * so a pixel's count is non-zero exactly where its cap point lies inside the solid. A source that is not a closed solid
 * counts the fans over the closed loops its per-loop slice found on each face instead, even-odd, so it caps what closes
 * at the plane and leaves the rest open; its open chains are outlined in the open-chain colour. The cap is then drawn there in the
 * source's tint, trimmed to what the other cuts leave. Overlap marks where a later owner's solid also holds a point an
 * earlier owner's did, and the overlap colour is drawn over the visible caps there. An outline follows each face over
 * the sources' kept surfaces. Main-thread work per frame grows with pieces and meshes, never with triangles.
 */
export const createSectionStencilCaps = (backend: ResolvedGraphicsBackend): SectionStencilCaps => {
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  const ownedMaterials: THREE.Material[] = [];
  const meshPool: THREE.Mesh[] = [];
  const polygonPool: PolygonBatch[] = [];
  /** This build's batch for each order and material. */
  const polygonBatches = new Map<number, Map<THREE.Material, PolygonBatch>>();
  const emptyGeometry = new THREE.BufferGeometry();
  let meshesUsed = 0;
  let polygonsUsed = 0;

  const countSlots: CountSlot[] = [];
  const fillSlots: FillSlot[] = [];
  const capSlots: CapSlot[] = [];
  const outlineFaces = createSectionCapOutlineFaces();
  /** The same faces as {@link outlineFaces}, at the open chains' wider line. */
  const openChainFaces = createSectionCapOutlineFaces();
  const outlineClip = createSectionClip(backend);
  const outlineMask = outlineClip.backend === 'webgpu' ? createSectionClipMask(outlineClip, 0.5) : undefined;
  /** By the surface drawn, `undefined` for the triangles of a mesh, then by colour. */
  const outlineMaterials = new Map<SectionOutlineSurface | undefined, Map<number, THREE.Material>>();
  /** The count materials of traced sources that are turned into stencil passes. */
  const countPasses = new WeakSet<THREE.Material>();
  /** Per piece, the region between its exit and the eye. */
  const regions: SectionRegion[] = [];
  const outlineGeometry = backend === 'webgpu' ? createSectionOutlineGeometryCache() : undefined;
  let openChainMaterial: THREE.Material | undefined;
  const stencilMaterials = new Map<SectionStencilPass, THREE.Material>();
  let overlapCapMaterial: THREE.Material | undefined;
  let stripes: StripedCapStripes | undefined;
  type FieldCapMaterial = Readonly<{
    material: MeshBasicNodeMaterial;
    edge: UniformNode<'color', THREE.Color>;
    width: UniformNode<'float', number>;
    /** The emphasis colour as sRGB components, and how far the field's colour mixes toward it. */
    toward: UniformNode<'vec3', THREE.Vector3>;
    amount: UniformNode<'float', number>;
  }>;
  /** Per field and face slot: the field's cap material, its outline colour and width. */
  const fieldCapMaterials = new Map<FieldSectionCap, Map<number, FieldCapMaterial>>();
  const fieldCapsUsed = new Set<FieldSectionCap>();

  const own = <T extends THREE.Material>(material: T): T => {
    ownedMaterials.push(material);
    return material;
  };

  const stencilMaterial = (
    pass: Exclude<
      SectionStencilPass,
      'cap' | 'overlap-cap' | 'count-back' | 'count-front' | 'count-parity' | SectionCountPass
    >,
  ) => {
    let material = stencilMaterials.get(pass);
    if (!material) {
      material = own(createSectionStencilMaterial(backend, pass));
      stencilMaterials.set(pass, material);
    }
    return material;
  };

  const countSlot = (index: number): CountSlot => {
    let slot = countSlots[index];
    if (!slot) {
      const clip = createSectionClip(backend);
      const back = own(createSectionStencilMaterial(backend, 'count-back'));
      const front = own(createSectionStencilMaterial(backend, 'count-front'));
      installSectionClip(back, clip);
      installSectionClip(front, clip);
      slot = { clip, back, front };
      countSlots[index] = slot;
    }
    return slot;
  };

  const fillSlot = (index: number): FillSlot => {
    let slot = fillSlots[index];
    if (!slot) {
      const clip = createSectionClip(backend);
      const material = own(createSectionStencilMaterial(backend, 'count-parity'));
      installSectionClip(material, clip);
      slot = { clip, material };
      fillSlots[index] = slot;
    }
    return slot;
  };

  const capMaterial = (pass: 'cap' | 'overlap-cap'): THREE.Material => {
    const material = own(createVertexColoredStripedMaterialForBackend(backend));
    applySectionCapStencilPass(material, backend, pass);
    if (stripes) {
      setVertexColoredStripedMaterialStripes(material, stripes);
    }
    return material;
  };

  const capSlot = (index: number): CapSlot => {
    let slot = capSlots[index];
    if (!slot) {
      const clip = createSectionClip(backend);
      const material = capMaterial('cap');
      installSectionClip(material, clip);
      slot = { clip, material };
      capSlots[index] = slot;
    }
    return slot;
  };

  /**
   * A field's cap on one face: the mesh caps' striped material, trimmed by the other cuts as theirs are, with the field
   * at the plane point as the inside test, its colour there as the tint (mixed toward the part's emphasis) and its zero
   * contour as the outline (`-d / |∇d|` is the distance in pixels to it, inside the cap).
   */
  const fieldCapMaterial = (cap: FieldSectionCap, slot: number): FieldCapMaterial => {
    let bySlot = fieldCapMaterials.get(cap);
    if (!bySlot) {
      bySlot = new Map();
      fieldCapMaterials.set(cap, bySlot);
    }
    let entry = bySlot.get(slot);
    if (!entry) {
      const toward = uniform(new THREE.Vector3());
      const amount = uniform(0);
      const material = createVertexColoredStripedNodeMaterial(undefined, fieldCapColors(cap.color, toward, amount));
      if (stripes) {
        setVertexColoredStripedMaterialStripes(material, stripes);
      }
      material.toneMapped = false;
      applySectionCapDepthState(material, 'webgpu');
      const edge = uniform(new THREE.Color());
      const width = uniform(1);
      // The gradient's length, as the mesh caps' outline measures it: `fwidth` would widen a diagonal line by up to √2.
      // Three types no derivative of a float, so the distance is taken as a vector's x.
      const distance = vec2(cap.distance, 0);
      const slope = length(vec2(dFdx(distance).x, dFdy(distance).x));
      const pixels = cap.distance.negate().div(max(slope, 1e-12));
      // A zero width hides the outline, as it does for meshes; a positive one is filtered over half a pixel.
      const coverage = select(width.greaterThan(0), clamp(width.sub(pixels).add(0.5), 0, 1), 0);
      material.colorNode = mix(material.colorNode as Node<'vec3'>, edge, coverage);
      material.maskNode = cap.inside;
      installSectionClip(material, capSlot(slot).clip);
      entry = { material, edge, width, toward, amount };
      bySlot.set(slot, entry);
    }
    return entry;
  };

  /** Disposes the cap materials of fields the last build did not draw. */
  const retireFieldCaps = (): void => {
    for (const [cap, bySlot] of fieldCapMaterials) {
      if (fieldCapsUsed.has(cap)) {
        continue;
      }
      for (const { material } of bySlot.values()) {
        material.dispose();
      }
      fieldCapMaterials.delete(cap);
    }
    fieldCapsUsed.clear();
  };

  const createOutlineMaterial = (faces: SectionCapOutlineFaces, color: number): THREE.Material => {
    if (outlineMask) {
      const material = createSectionCapOutlineNodeMaterial(faces, color);
      material.maskNode = (material.maskNode as Node<'bool'>).and(outlineMask);
      return own(material);
    }
    const material = own(createSectionCapOutlineMaterial(faces, color));
    installSectionClip(material, outlineClip);
    return material;
  };

  const outlineMaterial = (color: number, surface?: SectionOutlineSurface): THREE.Material => {
    const byColor = outlineMaterials.get(surface) ?? new Map<number, THREE.Material>();
    outlineMaterials.set(surface, byColor);
    let material = byColor.get(color);
    if (!material) {
      // A traced surface is cut in its own mask.
      material =
        surface === undefined
          ? createOutlineMaterial(outlineFaces, color)
          : createSectionCapOutlineNodeMaterial(outlineFaces, color, surface);
      byColor.set(color, material);
    }
    return material;
  };

  const disposeOutline = (surface: SectionOutlineSurface): void => {
    for (const material of outlineMaterials.get(surface)?.values() ?? []) {
      material.dispose();
    }
    outlineMaterials.delete(surface);
  };

  /** The material that counts a traced mesh's crossings, as a stencil pass. */
  const crossingsMaterial = (mesh: THREE.Mesh, pass: SectionCountPass): THREE.Material => {
    const material = getModelOwnMaterials(mesh)!.section!.count(pass);
    if (!countPasses.has(material)) {
      countPasses.add(material);
      applySectionCountPass(material, pass);
    }
    return material;
  };

  const regionOf = (index: number, [first, second = first]: readonly SectionHalfSpace[]): SectionRegion => {
    regions[index] ??= [new THREE.Vector4(), new THREE.Vector4()];
    const region = regions[index];
    region[0].set(...first!.normal, first!.constant);
    region[1].set(...second!.normal, second!.constant);
    return region;
  };

  // oxlint-disable-next-line max-params -- Each pooled draw names its geometry, material, matrix and order.
  const takeMesh = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    matrix: THREE.Matrix4,
    order: number,
    region?: SectionRegion,
  ) => {
    let mesh = meshPool[meshesUsed];
    if (!mesh) {
      mesh = createDrawObject(emptyGeometry);
      meshPool.push(mesh);
      scene.add(mesh);
    }
    meshesUsed++;
    mesh.geometry = geometry;
    mesh.material = material;
    mesh.matrix.copy(matrix);
    mesh.matrixWorld.copy(matrix);
    mesh.renderOrder = order;
    mesh.visible = true;
    mesh.userData[sectionRegionKey] = region;
  };

  const polygonPoints: THREE.Vector3[] = Array.from({ length: maxPolygonVertices }, () => new THREE.Vector3());
  const identity = new THREE.Matrix4();

  /** Draws `plane ∩ box ∩ bounds` with `material`; false when they do not meet. */
  // oxlint-disable-next-line max-params -- Each pooled polygon names its plane, box, bounds, material, order and style.
  const takePolygon = (
    plane: SectionHalfSpace,
    box: THREE.Box3,
    bounds: readonly SectionHalfSpace[],
    material: THREE.Material,
    order: number,
    style: PolygonStyle = neutralStyle,
  ): boolean => {
    const count = writeSectionPlanePolygon(plane, box, bounds, polygonPoints);
    if (count < 3) {
      return false;
    }
    let byMaterial = polygonBatches.get(order);
    if (!byMaterial) {
      byMaterial = new Map();
      polygonBatches.set(order, byMaterial);
    }
    let batch = byMaterial.get(material);
    if (!batch) {
      batch = polygonPool[polygonsUsed];
      if (!batch) {
        batch = createPolygonBatch();
        polygonPool.push(batch);
        scene.add(batch.mesh);
      }
      polygonsUsed++;
      batch.vertices = 0;
      batch.indices = 0;
      byMaterial.set(material, batch);
      const { mesh } = batch;
      mesh.material = material;
      mesh.matrix.copy(identity);
      mesh.matrixWorld.copy(identity);
      mesh.renderOrder = order;
      mesh.visible = true;
    }
    if (batch.vertices + maxPolygonVertices > batch.capacity * maxPolygonVertices) {
      const previous = growPolygonBatch(batch);
      scene.remove(previous);
      previous.geometry.dispose();
      scene.add(batch.mesh);
    }
    writePolygonToBatch(batch, polygonPoints, count, plane.normal, style);
    return true;
  };

  const sourceBoxes: THREE.Box3[] = [];
  const unionBox = new THREE.Box3();
  const boxScratch = new THREE.Box3();

  // ---------------------------------------------------------------------------
  // The built draw list, reused while nothing it is built from has changed
  // ---------------------------------------------------------------------------

  /**
   * Every value the build reads, in a fixed order, so a frame can tell whether the pooled draws already hold its
   * answer. The camera enters it only through the pieces' exit half-space sets, which flip when the camera crosses a
   * cut plane; everything else the build reads comes from the committed cut, the sources and the pixel scale.
   */
  const signature: unknown[] = [];
  let signatureLength = -1;
  let signatureCursor = 0;
  let signatureMatches = false;

  const feed = (value: unknown): void => {
    if (signature[signatureCursor] !== value) {
      signatureMatches = false;
      signature[signatureCursor] = value;
    }
    signatureCursor++;
  };

  /** Writes `frame`'s signature and says whether it is the one the pooled draws were built from. */
  const holdsBuildOf = (frame: SectionStencilCapFrame, exits: ReadonlyArray<readonly SectionHalfSpace[]>): boolean => {
    signatureCursor = 0;
    signatureMatches = signatureLength >= 0;
    // The committed pieces are one array until a cut commits, so their identity carries every plane and bound.
    feed(frame.pieces);
    feed(frame.reach);
    feed(frame.stripes.stripeFrequency);
    feed(frame.stripes.stripeWidth);
    feed(frame.outlineWidthPixels);
    for (const exit of exits) {
      feed(exit.length);
      for (const halfSpace of exit) {
        feed(halfSpace);
      }
    }
    feed(frame.sources.length);
    for (const source of frame.sources) {
      feed(source.key);
      feed(source.ownerKey);
      feed(source.tintHex);
      feed(source.tintMix);
      feed(source.edgeHex);
      feed(source.hatch?.angle);
      feed(source.hatch?.spacingScale);
      feed(source.field);
      feed(source.traced === undefined);
      if (source.traced !== undefined) {
        const box = writeSourceBox(source, unionBox, boxScratch);
        feed(isEyeInside(frame.camera, source, box));
        // A traced surface moves with its geometry unchanged: its bounds are all the build reads of it.
        for (const value of [...box.min, ...box.max]) {
          feed(value);
        }
      }
      feed(source.meshes.length);
      for (const mesh of source.meshes) {
        feed(mesh.geometry);
        // A source's bounds, its outline geometry and its draw range all follow these.
        const position = mesh.geometry.getAttribute('position');
        feed(position);
        feed(attributeVersion(position));
        const index = mesh.geometry.getIndex();
        feed(index === null ? undefined : attributeVersion(index));
        feed(mesh.geometry.drawRange.start);
        feed(mesh.geometry.drawRange.count);
        for (const element of mesh.matrixWorld.elements) {
          feed(element);
        }
      }
      // A per-loop source's slices land in a fresh object each frame, so its contents carry it, not its identity.
      feed(source.loops === undefined);
      feed(source.loops?.bySlot.size);
      for (const element of source.loops?.matrix.elements ?? []) {
        feed(element);
      }
      for (const [slot, geometry] of source.loops?.bySlot ?? []) {
        feed(slot);
        feed(geometry.fill);
        feed(geometry.open);
        feed(geometry.closedLoopCount);
        feed(geometry.openChainCount);
      }
    }
    const holds = signatureMatches && signatureCursor === signatureLength;
    signatureLength = signatureCursor;
    return holds;
  };

  /** What the last build drew, reported again by every frame that reuses it. */
  let builtStats: SectionStencilCapStats | undefined;
  /** Whether the last build drew an outline, whose screen-space camera data each frame refreshes. */
  let builtOutlineFaces: readonly SectionFace[] = [];

  const submit = (renderer: SectionStencilCapRenderer, frame: SectionStencilCapFrame): void => {
    if (meshesUsed + polygonsUsed === 0) {
      return;
    }
    const previousAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      renderer.render(scene, frame.camera);
    } finally {
      renderer.autoClear = previousAutoClear;
    }
  };

  /**
   * The outline is drawn in screen space from the camera, so a reused draw list still needs this each frame; the faces
   * themselves are the built ones and do not move.
   */
  const refreshOutlineCamera = (frame: SectionStencilCapFrame): void => {
    if (builtOutlineFaces.length === 0) {
      return;
    }
    writeSectionCapOutlineCamera(outlineFaces, frame.camera, frame.viewportHeightPixels);
    writeSectionCapOutlineCamera(openChainFaces, frame.camera, frame.viewportHeightPixels);
  };

  const render = (renderer: SectionStencilCapRenderer, frame: SectionStencilCapFrame): SectionStencilCapStats => {
    const startedAt = performance.now();
    // The exit sets first: the camera reaches the build only through them.
    const exits = frame.pieces.map((piece) => resolveSectionExitHalfSpaces(frame.camera, piece));
    if (holdsBuildOf(frame, exits) && builtStats) {
      const reused: SectionStencilCapStats = { ...builtStats, rebuilt: false, buildMilliseconds: 0 };
      refreshOutlineCamera(frame);
      reused.buildMilliseconds = performance.now() - startedAt;
      submit(renderer, frame);
      reused.submitMilliseconds = performance.now() - startedAt;
      return reused;
    }
    const stats: SectionStencilCapStats = {
      pieceCount: frame.pieces.length,
      drawnPieceCount: 0,
      crossingSourceCount: 0,
      overlapCandidateSourceCount: 0,
      outlineSourceCount: 0,
      loopSourceCount: 0,
      openChainDrawCount: 0,
      meshDrawCount: 0,
      polygonDrawCount: 0,
      rebuilt: true,
      buildMilliseconds: 0,
      submitMilliseconds: 0,
    };
    meshesUsed = 0;
    polygonsUsed = 0;
    polygonBatches.clear();
    if (
      stripes?.stripeFrequency !== frame.stripes.stripeFrequency ||
      stripes.stripeWidth !== frame.stripes.stripeWidth
    ) {
      stripes = frame.stripes;
      for (const material of [...capSlots.map(({ material }) => material), overlapCapMaterial]) {
        if (material) {
          setVertexColoredStripedMaterialStripes(material, stripes);
        }
      }
      for (const bySlot of fieldCapMaterials.values()) {
        for (const { material } of bySlot.values()) {
          setVertexColoredStripedMaterialStripes(material, stripes);
        }
      }
    }

    const { reach = 0 } = frame;
    // A field needs the node renderer: its inside test is a WGSL evaluation of the module.
    const drawnSources = frame.sources.filter((source) => source.field === undefined || backend === 'webgpu');
    const boxes: SourceBox[] = drawnSources.flatMap((source, index) => {
      const box = writeSourceBox(source, (sourceBoxes[index] ??= new THREE.Box3()), boxScratch);
      // A face as far from the plane as the clip reaches is removed, and its solid capped, however small the solid is.
      return box.isEmpty() ? [] : [{ source, box: box.expandByScalar(reach) }];
    });
    let order = 0;

    for (const [pieceIndex, piece] of frame.pieces.entries()) {
      const exit = exits[pieceIndex]!;
      if (exit.length === 0) {
        continue;
      }
      const crossing = boxes.filter(({ box }) => boxCrossesSectionRegion(box, exit));
      if (crossing.length === 0) {
        continue;
      }
      const faces = piece.faces
        .map((face, faceIndex) => ({ face, slot: pieceIndex * 2 + faceIndex }))
        .filter(({ face }) => exit.some((halfSpace) => isSameSectionHalfSpace(halfSpace, face.plane)));
      stats.drawnPieceCount++;
      stats.crossingSourceCount += crossing.length;

      unionBox.makeEmpty();
      for (const { box } of crossing) {
        unionBox.union(box);
      }
      // Grown once more, so the clear covers every pixel a source's own polygon rasterizes on a shared edge.
      unionBox.expandByScalar(unionBox.min.distanceTo(unionBox.max) * boundsMargin);
      // Every stencil read of this piece falls on its exit planes within the crossing bounds: zero them first, so
      // nothing the frame or an earlier piece left there counts.
      const clearOrder = order++;
      for (const halfSpace of exit) {
        takePolygon(halfSpace, unionBox, [], stencilMaterial('clear-all'), clearOrder);
      }

      const counts = countSlot(pieceIndex);
      const counted = exit.map(({ normal, constant }) => ({ normal, constant: constant - reach }));
      writeSectionClip(counts.clip, [{ cutId: piece.cutId, halfSpaces: counted, faces: [] }]);
      const region = regionOf(pieceIndex, counted);
      for (const { face, slot } of faces) {
        writeSectionClip(
          capSlot(slot).clip,
          resolveSectionTrimmingPieces({ plane: face.plane, faces: [face] }, frame.pieces),
        );
        if (crossing.some(({ source }) => source.loops)) {
          writeSectionClip(fillSlot(slot).clip, outsideFaceBounds(face));
        }
      }

      // Owners in the order their first source appears; overlap is tested between owners only.
      const owners = new Map<string, SourceBox[]>();
      for (const entry of crossing) {
        const group = owners.get(entry.source.ownerKey) ?? [];
        group.push(entry);
        owners.set(entry.source.ownerKey, group);
      }
      const groups = [...owners.values()];
      const meets = (entry: SourceBox, group: readonly SourceBox[]): boolean =>
        group.some(({ box }) => box.intersectsBox(entry.box));
      const meetsAny = (entry: SourceBox, others: readonly SourceBox[][]): boolean =>
        others.some((group) => meets(entry, group));
      const groupsMeet = (a: readonly SourceBox[], b: readonly SourceBox[]): boolean =>
        a.some((entry) => meets(entry, b));
      let hasMarks = false;

      // Owners whose bounds do not meet share each pass's draw. Outside its own solid a source's surfaces count to
      // zero, and its polygons stay in its own bounds, so what one owner writes never reaches another's pixels. Each
      // owner goes one layer after the last earlier owner it meets, so owners that do meet keep their order, which is
      // all the overlap marks read.
      const layers: number[][] = [];
      const layerOf: number[] = [];
      for (const [groupIndex, group] of groups.entries()) {
        let layer = 0;
        for (let earlierIndex = 0; earlierIndex < groupIndex; earlierIndex++) {
          if (layerOf[earlierIndex]! >= layer && groupsMeet(group, groups[earlierIndex]!)) {
            layer = layerOf[earlierIndex]! + 1;
          }
        }
        layerOf.push(layer);
        (layers[layer] ??= []).push(groupIndex);
      }

      for (const layer of layers) {
        // An owner's sources still take their turns one after another: its nth source shares a round with the other
        // owners' nth.
        const rounds = Math.max(...layer.map((groupIndex) => groups[groupIndex]!.length));
        for (let round = 0; round < rounds; round++) {
          // At most one solid of a round holds the eye: their bounds do not meet. It is crossed before the cut on every ray,
          // the other sources' too, so the count is put right over all of them.
          const isInside = layer.some((groupIndex) => {
            const entry = groups[groupIndex]![round];
            return entry !== undefined && isEyeInside(frame.camera, entry.source, entry.box);
          });
          const settleEverywhere = (pass: Parameters<typeof stencilMaterial>[0], passOrder: number): void => {
            for (const halfSpace of exit) {
              takePolygon(halfSpace, unionBox, [], stencilMaterial(pass), passOrder);
            }
          };
          if (isInside) {
            settleEverywhere('eye-inside', order++);
          }
          const countOrder = order++;
          const agreeOrders = [order++, order++] as const;
          if (isInside) {
            settleEverywhere('eye-inside-again', order++);
          }
          const secondOrders = [order++, order++, order++, order++] as const;
          if (isInside) {
            settleEverywhere('eye-inside-again', order++);
          }
          const thirdOrders = [order++, order++, order++] as const;
          const markOrder = order++;
          const capOrder = order++;
          const clearCountOrder = order++;
          for (const groupIndex of layer) {
            const entry = groups[groupIndex]![round];
            if (!entry) {
              continue;
            }
            const { loops, field } = entry.source;
            if (field) {
              fieldCapsUsed.add(field);
              const fieldStyle = resolveSectionCapStyle({
                tintHex: entry.source.tintHex,
                stripeFrequency: frame.stripes.stripeFrequency,
                stripeWidth: frame.stripes.stripeWidth,
                stripeAngle: entry.source.hatch?.angle,
                stripeSpacingScale: entry.source.hatch?.spacingScale,
              });
              for (const { face, slot } of faces) {
                const cap = fieldCapMaterial(field, slot);
                cap.edge.value.setHex(entry.source.edgeHex);
                writeSrgbComponents(cap.toward.value, entry.source.tintHex);
                cap.amount.value = entry.source.tintMix ?? 0;
                cap.width.value = frame.outlineWidthPixels;
                takePolygon(face.plane, entry.box, face.bounds, cap.material, capOrder, {
                  base: fieldStyle.normalBaseColor,
                  stripe: fieldStyle.normalStripeColor,
                  axis: fieldStyle.normalStripeAxis,
                });
              }
              continue;
            }
            if (loops) {
              stats.loopSourceCount++;
              for (const { slot } of faces) {
                const geometry = loops.bySlot.get(slot);
                if (geometry && geometry.closedLoopCount > 0) {
                  takeMesh(geometry.fill, fillSlot(slot).material, loops.matrix, countOrder);
                }
              }
            } else if (entry.source.traced === undefined) {
              for (const mesh of entry.source.meshes) {
                takeMesh(mesh.geometry, counts.back, mesh.matrixWorld, countOrder);
                takeMesh(mesh.geometry, counts.front, mesh.matrixWorld, countOrder);
              }
            } else {
              const { meshes } = entry.source;
              const countInto = (pass: SectionCountPass, passOrder: number): void => {
                for (const mesh of meshes) {
                  takeMesh(mesh.geometry, crossingsMaterial(mesh, pass), mesh.matrixWorld, passOrder, region);
                }
              };
              const settle = (pass: Parameters<typeof stencilMaterial>[0], passOrder: number): void => {
                for (const halfSpace of exit) {
                  takePolygon(halfSpace, entry.box, [], stencilMaterial(pass), passOrder);
                }
              };
              const [raiseOrder, lowerOrder] = agreeOrders;
              const [recountOrder, oddOrder, evenOrder, clearOrder] = secondOrders;
              const [thirdOrder, tieOrder, settleOrder] = thirdOrders;
              countInto('count-past', countOrder);
              countInto('count-before', countOrder);
              settle('agree-raise', raiseOrder);
              settle('agree-lower', lowerOrder);
              countInto('recount-past', recountOrder);
              countInto('recount-before', recountOrder);
              settle('second-odd', oddOrder);
              settle('second-even', evenOrder);
              settle('second-clear', clearOrder);
              countInto('third-past', thirdOrder);
              countInto('third-before', thirdOrder);
              settle('settle-tie', tieOrder);
              settle('settle-both', settleOrder);
            }
            if (meetsAny(entry, groups.slice(0, groupIndex))) {
              stats.overlapCandidateSourceCount++;
              for (const { face } of faces) {
                hasMarks =
                  takePolygon(face.plane, entry.box, face.bounds, stencilMaterial('mark-overlap'), markOrder) ||
                  hasMarks;
              }
            }
            const style = resolveSectionCapStyle({
              tintHex: entry.source.tintHex,
              stripeFrequency: frame.stripes.stripeFrequency,
              stripeWidth: frame.stripes.stripeWidth,
              stripeAngle: entry.source.hatch?.angle,
              stripeSpacingScale: entry.source.hatch?.spacingScale,
            });
            for (const { face, slot } of faces) {
              takePolygon(face.plane, entry.box, face.bounds, capSlot(slot).material, capOrder, {
                base: style.normalBaseColor,
                stripe: style.normalStripeColor,
                axis: style.normalStripeAxis,
              });
            }
            for (const halfSpace of exit) {
              // A ray that slips through a joint of a traced surface leaves its count outside the source's own polygon.
              const cleared = entry.source.traced === undefined ? entry.box : unionBox;
              takePolygon(halfSpace, cleared, [], stencilMaterial('clear-count'), clearCountOrder);
            }
          }
        }
        const promoteOrder = order++;
        for (const groupIndex of layer) {
          const group = groups[groupIndex]!;
          if (groups.slice(groupIndex + 1).some((later) => groupsMeet(later, group))) {
            for (const entry of group) {
              for (const { face } of faces) {
                takePolygon(face.plane, entry.box, face.bounds, stencilMaterial('promote-owner'), promoteOrder);
              }
            }
          }
        }
      }

      if (hasMarks) {
        overlapCapMaterial ??= capMaterial('overlap-cap');
        const style = resolveSectionCapStyle({
          tintHex: 0,
          stripeFrequency: frame.stripes.stripeFrequency,
          stripeWidth: frame.stripes.stripeWidth,
        });
        const overlapOrder = order++;
        for (const { face } of faces) {
          takePolygon(face.plane, unionBox, face.bounds, overlapCapMaterial, overlapOrder, {
            base: style.overlapBaseColor,
            stripe: style.overlapStripeColor,
            axis: style.overlapStripeAxis,
          });
        }
      }
    }

    // The outline follows every face, from either side, over every source a face plane crosses.
    const allFaces: SectionFace[] = resolveSectionFaces(frame.pieces);
    builtOutlineFaces = allFaces.length > 0 && frame.outlineWidthPixels > 0 ? allFaces : [];
    if (allFaces.length > 0 && frame.outlineWidthPixels > 0) {
      writeSectionCapOutlineFaces(outlineFaces, allFaces, frame.outlineWidthPixels);
      writeSectionCapOutlineCamera(outlineFaces, frame.camera, frame.viewportHeightPixels);
      writeSectionCapOutlineFaces(openChainFaces, allFaces, frame.outlineWidthPixels * sectionCapOpenChainWidthScale);
      writeSectionCapOutlineCamera(openChainFaces, frame.camera, frame.viewportHeightPixels);
      writeSectionClip(outlineClip, frame.pieces);
      const outlineOrder = order++;
      for (const { source, box } of boxes) {
        // A field's outline is drawn by its cap fragment; its box is not its surface.
        if (source.field) {
          continue;
        }
        const isCut = allFaces.some((face) => {
          const [low, high] = boxDistanceRange(box, face.plane);
          return low <= 0 && high >= 0;
        });
        if (!isCut) {
          continue;
        }
        stats.outlineSourceCount++;
        if (source.meshes.some((mesh) => getModelOwnMaterials(mesh)?.section !== undefined)) {
          for (const mesh of source.meshes) {
            const { outline } = getModelOwnMaterials(mesh)!.section!;
            takeMesh(mesh.geometry, outlineMaterial(source.edgeHex, outline), mesh.matrixWorld, outlineOrder);
          }
          continue;
        }
        const material = outlineMaterial(source.edgeHex);
        for (const mesh of source.meshes) {
          takeMesh(outlineGeometry?.get(mesh.geometry) ?? mesh.geometry, material, mesh.matrixWorld, outlineOrder);
        }
      }
      // A surface no source has any more is a presenter that left. One the cut only misses is kept: it comes back.
      const surfaces = new Set(
        boxes.flatMap(({ source }) => source.meshes.map((mesh) => getModelOwnMaterials(mesh)?.section?.outline)),
      );
      for (const surface of outlineMaterials.keys()) {
        if (surface !== undefined && !surfaces.has(surface)) {
          disposeOutline(surface);
        }
      }
      // Open chains over the ordinary outline, in one colour on every theme and emphasis: the cut there bounds no cap.
      const openChainOrder = order++;
      for (const { source } of boxes) {
        for (const geometry of source.loops?.bySlot.values() ?? []) {
          if (geometry.openChainCount > 0) {
            stats.openChainDrawCount++;
            openChainMaterial ??= createOutlineMaterial(openChainFaces, sectionCapOpenChainColor);
            takeMesh(
              outlineGeometry?.get(geometry.open) ?? geometry.open,
              openChainMaterial,
              source.loops!.matrix,
              openChainOrder,
            );
          }
        }
      }
    }

    for (let index = meshesUsed; index < meshPool.length; index++) {
      const mesh = meshPool[index]!;
      mesh.visible = false;
      // Let go of the source's geometry, so a disposed model is not kept alive by the pool.
      mesh.geometry = emptyGeometry;
    }
    for (const [index, batch] of polygonPool.entries()) {
      if (index < polygonsUsed) {
        finishPolygonBatch(batch);
      } else {
        batch.mesh.visible = false;
      }
    }
    polygonBatches.clear();
    stats.meshDrawCount = meshesUsed;
    stats.polygonDrawCount = polygonsUsed;
    retireFieldCaps();
    outlineGeometry?.retireUnused();
    stats.buildMilliseconds = performance.now() - startedAt;
    builtStats = { ...stats };
    submit(renderer, frame);
    stats.submitMilliseconds = performance.now() - startedAt;
    return stats;
  };

  return {
    render,
    scene,
    dispose() {
      builtStats = undefined;
      builtOutlineFaces = [];
      signature.length = 0;
      signatureLength = -1;
      for (const material of ownedMaterials.splice(0)) {
        material.dispose();
      }
      for (const { mesh } of polygonPool.splice(0)) {
        mesh.geometry.dispose();
      }
      meshPool.length = 0;
      emptyGeometry.dispose();
      countSlots.length = 0;
      fillSlots.length = 0;
      capSlots.length = 0;
      for (const surface of outlineMaterials.keys()) {
        if (surface !== undefined) {
          disposeOutline(surface);
        }
      }
      outlineMaterials.clear();
      fieldCapsUsed.clear();
      retireFieldCaps();
      outlineGeometry?.dispose();
      openChainMaterial = undefined;
      stencilMaterials.clear();
      overlapCapMaterial = undefined;
      scene.clear();
    },
  };
};
