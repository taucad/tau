import type { BufferAttribute, Group, LineSegments, Object3D, Vector2 } from 'three';
import { DoubleSide, InterleavedBufferAttribute } from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 as WebGpuFatLineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { Line2NodeMaterial } from '#graphics/three/materials/line2.material.js';
import type { ResolvedGraphicsBackend } from '#graphics/graphics-settings.js';
import {
  gltfEdgeColorLightMode,
  gltfEdgeHoverColor,
  gltfEdgeSelectedColor,
} from '#graphics/three/overlay-colors.constants.js';
import type { ModelComponentEmphasis } from '#graphics/three/materials/model-component-appearance.js';
import { holdGeometry, releaseGeometry } from '#graphics/three/utils/shared-geometry.js';
import { viewportRenderTiers } from '#graphics/three/utils/render-order.utils.js';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';

/**
 * Default line width in CSS pixels for edge rendering, from the viewer render profile.
 * This is screen-space width, not world units.
 */
export const gltfEdgeLineWidth = viewerRenderProfile.edges.lineWidthCssPixels;

// Node edges do not write depth. Draw them after opaque surfaces so a later
// surface cannot overwrite their color; depth testing still rejects hidden edges.
// This is before section caps and emphasis tiers. Classic ordering is unchanged.
const nodeEdgeRenderOrder = 1;

/**
 * Disable raycast on edge meshes. Pointer events traverse the scene every move; the default
 * `LineSegments2.raycast` runs a per-segment screen-space intersection (~150 lines of math)
 * even when nothing in the codebase picks edges. See R5 in
 * `docs/research/gltf-edges-fat-line-performance.md`.
 */
const disableRaycast = (): void => undefined;

export type GltfFatLineMaterial = Line2NodeMaterial | LineMaterial;

export type CreateGltfFatLineMaterialOptions = Readonly<{
  backend: ResolvedGraphicsBackend;
  /** Required for the WebGL `LineMaterial` `resolution` uniform; ignored on WebGPU. */
  resolution: Vector2;
  edgeColor?: number;
}>;

export type CreateGltfFatLineSegmentsFromPositionsOptions = Readonly<{
  backend: ResolvedGraphicsBackend;
  positions: Float32Array;
  material: GltfFatLineMaterial;
}>;

/**
 * Extract positions from indexed geometry with InterleavedBufferAttribute, baking each
 * referenced vertex into a pre-allocated `Float32Array`. Drops the historical `?? 0`
 * fallback — for in-range indexed reads against a valid `InterleavedBufferAttribute`,
 * `array[v]` is always defined and the fallback only obscured genuine corruption.
 *
 * @param positionAttribute - Interleaved POSITION attribute (vec3 with arbitrary stride/offset).
 * @param indices - Vertex index buffer for the source geometry.
 * @returns Flat `[x1, y1, z1, x2, ...]` typed-array of the referenced vertices.
 */
function extractFromInterleavedIndexed(
  positionAttribute: InterleavedBufferAttribute,
  indices: Uint32Array | Uint16Array,
): Float32Array {
  const { stride } = positionAttribute.data;
  const { offset } = positionAttribute;
  const { array } = positionAttribute.data;
  const out = new Float32Array(indices.length * 3);
  let writeOffset = 0;
  // In-range typed-array reads return `number | undefined` under `noUncheckedIndexedAccess`;
  // the `!` short-circuits widening without re-introducing the `?? 0` fallback (R3 removed
  // it because silent zero substitution masked genuine vertex corruption).
  for (const indexValue of indices) {
    const base = indexValue * stride + offset;
    out[writeOffset] = array[base]!;
    out[writeOffset + 1] = array[base + 1]!;
    out[writeOffset + 2] = array[base + 2]!;
    writeOffset += 3;
  }
  return out;
}

/**
 * Extract positions from non-indexed geometry with InterleavedBufferAttribute.
 *
 * @param positionAttribute - Interleaved POSITION attribute (vec3 with arbitrary stride/offset).
 * @returns Flat `[x1, y1, z1, x2, ...]` typed-array of the referenced vertices.
 */
function extractFromInterleavedNonIndexed(positionAttribute: InterleavedBufferAttribute): Float32Array {
  const { stride } = positionAttribute.data;
  const { offset } = positionAttribute;
  const { array } = positionAttribute.data;
  const { count } = positionAttribute;
  const out = new Float32Array(count * 3);
  let writeOffset = 0;
  for (let vertex = 0; vertex < count; vertex++) {
    const base = vertex * stride + offset;
    out[writeOffset] = array[base]!;
    out[writeOffset + 1] = array[base + 1]!;
    out[writeOffset + 2] = array[base + 2]!;
    writeOffset += 3;
  }
  return out;
}

/**
 * Extract positions from indexed geometry with regular BufferAttribute.
 *
 * Exported for the in-place update path, which re-runs the same de-index when a result with an
 * unchanged LINES index buffer replaces the presented vertices.
 *
 * @param array - Tightly-packed `[x, y, z, x, y, z, ...]` POSITION storage.
 * @param indices - Vertex index buffer for the source geometry.
 * @returns Flat `[x1, y1, z1, x2, ...]` typed-array of the referenced vertices.
 */
export function deindexPositions(array: Float32Array, indices: Uint32Array | Uint16Array): Float32Array {
  const out = new Float32Array(indices.length * 3);
  let writeOffset = 0;
  for (const indexValue of indices) {
    const base = indexValue * 3;
    out[writeOffset] = array[base]!;
    out[writeOffset + 1] = array[base + 1]!;
    out[writeOffset + 2] = array[base + 2]!;
    writeOffset += 3;
  }
  return out;
}

/** The positions of a `KHR_mesh_quantization` attribute, which stores integers, as tightly packed floats. */
function decodeQuantizedPositions(attribute: BufferAttribute | InterleavedBufferAttribute): Float32Array {
  const out = new Float32Array(attribute.count * 3);
  for (let vertex = 0; vertex < attribute.count; vertex++) {
    out[vertex * 3] = attribute.getX(vertex);
    out[vertex * 3 + 1] = attribute.getY(vertex);
    out[vertex * 3 + 2] = attribute.getZ(vertex);
  }
  return out;
}

/**
 * Extract positions from a LineSegments geometry, handling both regular and interleaved buffers.
 * Returns a freshly-allocated `Float32Array` ready to be passed to `LineSegmentsGeometry.setPositions`
 * (which itself wraps the array in an `InstancedInterleavedBuffer` without re-copying).
 *
 * Pre-allocates the exact final length and uses indexed loops to avoid the historical
 * `number[]`-then-spread allocation cliff documented in `docs/research/gltf-edges-fat-line-performance.md`
 * Finding 3.
 *
 * @param lineSegments - The LineSegments object to extract positions from
 * @returns Float32Array of position values [x1, y1, z1, x2, y2, z2, ...] or undefined if extraction fails
 */
function extractPositions(lineSegments: LineSegments): Float32Array | undefined {
  const { geometry } = lineSegments;
  const positionAttribute = geometry.attributes['position'];

  if (!positionAttribute) {
    console.warn('[FatLines] No position attribute found on LineSegments');
    return undefined;
  }

  const indexAttribute = geometry.index;
  const indices = indexAttribute?.array as Uint32Array | Uint16Array | undefined;

  if (positionAttribute.normalized || !(positionAttribute.array instanceof Float32Array)) {
    const decoded = decodeQuantizedPositions(positionAttribute);
    return indices ? deindexPositions(decoded, indices) : decoded;
  }

  if (positionAttribute instanceof InterleavedBufferAttribute) {
    if (indices) {
      return extractFromInterleavedIndexed(positionAttribute, indices);
    }
    return extractFromInterleavedNonIndexed(positionAttribute);
  }

  const { array } = positionAttribute;

  if (indices) {
    return deindexPositions(array, indices);
  }

  // Non-indexed regular buffer — clone into a fresh Float32Array so downstream mutation
  // can never alias the GLTF loader's internal buffer. `new Float32Array(array)` copies
  // typed-array → typed-array in one allocation (no number[] roundtrip).
  return new Float32Array(array);
}

/**
 * WebGL fat-line material paired with `LineSegments2` (`three/addons/lines/LineSegments2`).
 *
 * Exported so the screenshot capability path can allocate fresh materials per capture
 * — sharing the live viewport's `LineMaterial` across renderer instances is structurally
 * unsafe (the shared `'dispose'` listeners purge pipeline state on every renderer using
 * the material). See `docs/research/screenshot-viewport-shared-material-state-bleed.md`.
 *
 * @param resolution - The viewport resolution for line width calculation.
 * @param edgeColor - sRGB hex edge tint (defaults to {@link gltfEdgeColorLightMode}).
 * @returns A configured LineMaterial that writes the line's geometric depth.
 */
export function createWebGlGltfFatLineMaterial(
  resolution: Vector2,
  edgeColor: number = gltfEdgeColorLightMode,
): LineMaterial {
  return new LineMaterial({
    color: edgeColor,
    linewidth: gltfEdgeLineWidth,
    worldUnits: false,
    // Screen-expanded winding does not inherit a mirrored source transform.
    side: DoubleSide,
    forceSinglePass: true,
    resolution: resolution.clone(),
  });
}

/**
 * WebGPU fat-line material paired with {@link LineSegmentsGeometry} via
 * `three/addons/lines/webgpu/LineSegments2`.
 *
 * Single-sample node frames use analytic transverse coverage and omit overlapping
 * round caps at CAD tessellation joins. Preserve geometric depth; do not convert
 * alpha into a vendor-dependent sample mask. Both quad faces are equivalent,
 * including under mirrored canonical parents, so render them in a single pass.
 *
 * @param edgeColor - sRGB hex edge tint (defaults to {@link gltfEdgeColorLightMode}).
 */
export function createWebGpuGltfFatLineMaterial(edgeColor: number = gltfEdgeColorLightMode): Line2NodeMaterial {
  const material = new Line2NodeMaterial({
    color: edgeColor,
    linewidth: gltfEdgeLineWidth,
    worldUnits: false,
    // Screen-expanded winding does not inherit a mirrored source transform.
    side: DoubleSide,
    forceSinglePass: true,
  });

  material.alphaToCoverage = false;
  material.depthWrite = false;
  material.transparent = true;
  material.analyticButtCaps = true;
  material.edgePresentationCoverage = false;
  material.edgePresentationLineWidth = gltfEdgeLineWidth;
  material.useViewportSrgbBlend = false;

  return material;
}

export function createGltfFatLineMaterial(options: CreateGltfFatLineMaterialOptions): GltfFatLineMaterial {
  const { backend, resolution, edgeColor = gltfEdgeColorLightMode } = options;
  return backend === 'webgpu'
    ? createWebGpuGltfFatLineMaterial(edgeColor)
    : createWebGlGltfFatLineMaterial(resolution, edgeColor);
}

export function createGltfFatLineSegmentsFromPositions(
  options: CreateGltfFatLineSegmentsFromPositionsOptions,
): LineSegments2 | WebGpuFatLineSegments2 | undefined {
  const { backend, positions, material } = options;
  if (positions.length === 0) {
    return undefined;
  }

  if (positions.length % 6 !== 0) {
    console.warn('[FatLines] Position buffer length must contain complete line segment endpoint pairs');
    return undefined;
  }

  const geometry = new LineSegmentsGeometry();
  geometry.setPositions(positions);

  const fatLine =
    backend === 'webgpu'
      ? new WebGpuFatLineSegments2(geometry, material as Line2NodeMaterial)
      : new LineSegments2(geometry, material as LineMaterial);

  // R5: edge meshes are render-only overlays; skip the expensive per-segment screen-space
  // raycast that R3F's pointermove handler would otherwise invoke on every mouse move.
  fatLine.raycast = disableRaycast;
  if (backend === 'webgpu') {
    fatLine.renderOrder = nodeEdgeRenderOrder;
  }

  return fatLine;
}

export function setGltfFatLineMaterialColor(material: GltfFatLineMaterial, edgeColor: number): void {
  if ('color' in material) {
    material.color.setHex(edgeColor);
  }
}

/**
 * Wrap a single owner-local source `LineSegments` into one `LineSegments2` for the active
 * backend, sharing a pre-built material so multiple edge sources still produce a single
 * shader pipeline.
 */
function wrapAsFatLineSegments(
  lineSegments: LineSegments,
  material: GltfFatLineMaterial,
  options: Readonly<{
    backend: ResolvedGraphicsBackend;
    prototypes: Map<LineSegments['geometry'], LineSegmentsGeometry>;
  }>,
): Object3D | undefined {
  const { backend, prototypes } = options;
  const reused = prototypes.get(lineSegments.geometry);
  const positions = reused ? undefined : extractPositions(lineSegments);

  if (!reused && (!positions || positions.length === 0)) {
    console.warn('[FatLines] Failed to extract positions from LineSegments');
    return undefined;
  }

  const fatLine = reused
    ? backend === 'webgpu'
      ? new WebGpuFatLineSegments2(reused, material as Line2NodeMaterial)
      : new LineSegments2(reused, material as LineMaterial)
    : createGltfFatLineSegmentsFromPositions({
        backend,
        positions: positions!,
        material,
      });
  if (!fatLine) {
    return undefined;
  }

  prototypes.set(lineSegments.geometry, fatLine.geometry);
  fatLine.raycast = disableRaycast;
  fatLine.position.copy(lineSegments.position);
  fatLine.rotation.copy(lineSegments.rotation);
  fatLine.scale.copy(lineSegments.scale);
  fatLine.quaternion.copy(lineSegments.quaternion);

  fatLine.name = lineSegments.name;
  fatLine.userData = { ...lineSegments.userData };

  // Reused prototypes bypass the allocating factory but have the same ordering contract.
  if (backend === 'webgpu') {
    fatLine.renderOrder = nodeEdgeRenderOrder;
  }

  return fatLine;
}

/**
 * Apply fat line segments to a GLTF scene by converting each owner-local `LineSegments` to
 * a shared-material `LineSegments2`.
 *
 * Runtime GLBs preserve kernel/component ownership by keeping LINES primitives on their
 * source meshes. This function may therefore find one or more source `LineSegments`; all
 * sources share a single allocated material so the pipeline count stays flat even when
 * draw calls remain owner-local.
 *
 * @param gltf - The GLTF scene to process
 * @param options - Backend, resolution, and optional edge tint for the host viewer.
 */
type ApplyFatLineSegmentsOptions = Readonly<{
  resolution: Vector2;
  backend: ResolvedGraphicsBackend;
  edgeColor?: number;
  /** Keep a live pose target as the parent when edges are expanded after presentation. */
  preserveSourceNodes?: boolean;
  /**
   * Fat lines another scene already draws, by the source geometry they were de-indexed from. This scene then holds
   * them too.
   */
  heldFatLines?: ReadonlyMap<LineSegments['geometry'], LineSegmentsGeometry>;
}>;

/**
 * The LINES index buffer each presented fat line was de-indexed with. The source `LineSegments` is
 * dropped from the scene, so this is the only surviving record of the topology behind the de-indexed
 * copy — the in-place update path compares a new result's LINES indices against it.
 */
const fatLineSourceIndices = new WeakMap<Object3D, Uint32Array | Uint16Array>();

/** The LINES index buffer `object` was de-indexed from, when `object` is a fat line. */
export function getFatLineSourceIndices(object: Object3D): Uint32Array | Uint16Array | undefined {
  return fatLineSourceIndices.get(object);
}

/** The shared theme-coloured material each fat line wears when its component is not emphasised. */
const fatLineBaseMaterials = new WeakMap<Object3D, GltfFatLineMaterial>();
const fatLinePrototypeSources = new WeakMap<Object3D, LineSegments['geometry']>();

/** Canonical loader prototype identity retained without hashing or flattening occurrences. */
export function getFatLinePrototypeSource(object: Object3D): LineSegments['geometry'] | undefined {
  return fatLinePrototypeSources.get(object);
}

type EdgeEmphasisMaterials = Readonly<{
  hover: GltfFatLineMaterial;
  selected: GltfFatLineMaterial;
}>;

/**
 * Per-base-material hover/selected variants, built lazily on first emphasis so an idle
 * presentation still pays for exactly one edge pipeline.
 */
const edgeEmphasisMaterials = new WeakMap<GltfFatLineMaterial, EdgeEmphasisMaterials>();

function createEdgeEmphasisMaterial(base: GltfFatLineMaterial, edgeColor: number): GltfFatLineMaterial {
  const material =
    base instanceof LineMaterial
      ? createWebGlGltfFatLineMaterial(base.resolution, edgeColor)
      : createWebGpuGltfFatLineMaterial(edgeColor);
  // Only visible edges carry the emphasis colour; the through-occluder shape is the silhouette
  // overlay's job (see viewer-emphasis-silhouette-outline-blueprint). Depth stays geometric.
  material.depthTest = true;
  material.depthWrite = false;
  return material;
}

function getOrCreateEdgeEmphasisMaterials(base: GltfFatLineMaterial): EdgeEmphasisMaterials {
  let materials = edgeEmphasisMaterials.get(base);
  if (!materials) {
    materials = {
      hover: createEdgeEmphasisMaterial(base, gltfEdgeHoverColor),
      selected: createEdgeEmphasisMaterial(base, gltfEdgeSelectedColor),
    };
    edgeEmphasisMaterials.set(base, materials);
  }
  return materials;
}

/**
 * Swap a fat line between its shared base material and the shared hover/selected overlay
 * material for its component's emphasis. `focused` reads as selected, matching the surface tint.
 *
 * The emphasised line also moves to {@link viewportRenderTiers.modelEmphasisEdge}. Every edge in
 * the scene sits at geometric depth under `LEQUAL`, so where an emphasised component's edge is
 * coincident with a neighbour's — a screw seated in its counterbore, two abutting faces — the
 * draw order alone decides which colour survives, and three sorts opaque draws front-to-back by
 * centroid, which reorders as the camera moves. Drawing last makes the emphasis colour win every
 * tie, in every state and from every angle.
 */
export function setGltfFatLineEmphasis(object: Object3D, emphasis: ModelComponentEmphasis): void {
  const base = fatLineBaseMaterials.get(object);
  if (!base) {
    return;
  }
  const line = object as LineSegments2;
  if (emphasis === 'none') {
    line.material = base as LineMaterial;
    line.renderOrder = base instanceof Line2NodeMaterial ? nodeEdgeRenderOrder : viewportRenderTiers.model;
    return;
  }
  const materials = getOrCreateEdgeEmphasisMaterials(base);
  line.material = (emphasis === 'hover' ? materials.hover : materials.selected) as LineMaterial;
  line.renderOrder = viewportRenderTiers.modelEmphasisEdge;
}

/**
 * One more fat line over a line geometry, for a caller that owns the geometry and the material: it is drawn, tinted and
 * emphasised as the lines of a glTF scene are ({@link setGltfFatLineEmphasis}, {@link updateGltfEdgeColor}).
 *
 * @param geometry - The segments, which other lines may share.
 * @param material - The shared material.
 * @returns The line, for the WebGPU backend.
 */
export function createWebGpuGltfFatLine(
  geometry: LineSegmentsGeometry,
  material: Line2NodeMaterial,
): WebGpuFatLineSegments2 {
  const line = new WebGpuFatLineSegments2(geometry, material);
  line.raycast = disableRaycast;
  line.renderOrder = nodeEdgeRenderOrder;
  fatLineBaseMaterials.set(line, material);
  return line;
}

/** Every material `object` can wear (base + any built emphasis variants), for disposal. */
export function collectGltfFatLineMaterials(object: Object3D): GltfFatLineMaterial[] {
  const base = fatLineBaseMaterials.get(object);
  if (!base) {
    return [];
  }
  const emphasis = edgeEmphasisMaterials.get(base);
  return emphasis ? [base, emphasis.hover, emphasis.selected] : [base];
}

export function applyFatLineSegments(
  gltf: {
    readonly scene: Object3D;
    readonly parser?: {
      readonly associations: Pick<ReadonlyMap<Object3D, unknown>, 'get'>;
    };
  },
  options: ApplyFatLineSegmentsOptions,
): void {
  const { resolution, backend, edgeColor = gltfEdgeColorLightMode } = options;
  // Capture paths and tests hand this function a scene without a loader parser.
  const associations = gltf.parser?.associations instanceof Map ? gltf.parser.associations : undefined;
  const sources: Array<{ parent: Group; lineSegments: LineSegments }> = [];

  gltf.scene.traverse((object) => {
    if (object.type === 'LineSegments' && object.userData['fatLineSource'] !== true) {
      const lineSegments = object as LineSegments;
      const parent = lineSegments.parent as Group | undefined;
      if (parent) {
        sources.push({ parent, lineSegments });
      }
    }
  });

  if (sources.length === 0) {
    return;
  }

  // Single material instance shared across every wrapped fat line — the R1 perf win.
  const sharedMaterial = createGltfFatLineMaterial({ backend, resolution, edgeColor });

  const prototypes = new Map(options.heldFatLines);
  const heldSources = new Set<LineSegments['geometry']>();
  const replacedSources = new Set<LineSegments['geometry']>();
  for (const { parent, lineSegments } of sources) {
    const fatLine = wrapAsFatLineSegments(lineSegments, sharedMaterial, {
      backend,
      prototypes,
    });
    if (!fatLine) {
      continue;
    }
    if (options.heldFatLines?.has(lineSegments.geometry)) {
      heldSources.add(lineSegments.geometry);
    }

    if (options.preserveSourceNodes) {
      // The kinematics composer owns this source node's matrix. Preserve that owner;
      // its render-only child inherits the pose, visibility and component membership.
      fatLine.position.set(0, 0, 0);
      fatLine.quaternion.identity();
      fatLine.scale.set(1, 1, 1);
      fatLine.matrix.identity();
      const hiddenMaterial = lineSegments.material;
      for (const material of Array.isArray(hiddenMaterial) ? hiddenMaterial : [hiddenMaterial]) {
        material.visible = false;
      }
      lineSegments.material = hiddenMaterial;
      lineSegments.raycast = disableRaycast;
      lineSegments.userData['fatLineSource'] = true;
      lineSegments.add(fatLine);
    } else {
      parent.remove(lineSegments);
      parent.add(fatLine);
    }
    fatLineBaseMaterials.set(fatLine, sharedMaterial);
    fatLinePrototypeSources.set(fatLine, lineSegments.geometry);

    const sourceIndices = lineSegments.geometry.index?.array;
    if (sourceIndices instanceof Uint32Array || sourceIndices instanceof Uint16Array) {
      fatLineSourceIndices.set(fatLine, sourceIndices);
    }
    // The replacement inherits the source's glTF identity, so consumers keyed on the loader's
    // associations (component annotation, in-place updates) still resolve the primitive.
    const association: unknown = associations?.get(lineSegments);
    if (association !== undefined) {
      if (!options.preserveSourceNodes) {
        associations?.delete(lineSegments);
      }
      associations?.set(fatLine, association);
    }

    if (options.preserveSourceNodes) {
      continue;
    }
    replacedSources.add(lineSegments.geometry);
    if (Array.isArray(lineSegments.material)) {
      for (const material of lineSegments.material) {
        material.dispose();
      }
    } else {
      lineSegments.material.dispose();
    }
  }
  for (const source of heldSources) {
    holdGeometry(prototypes.get(source)!);
  }
  for (const source of replacedSources) {
    releaseGeometry(source);
  }
}

/**
 * Update the resolution of all LineMaterial instances in a scene.
 * Call this when the viewport size changes to maintain correct line widths.
 *
 * @param scene - The scene to update
 * @param resolution - The new viewport resolution
 */
export function updateLineMaterialResolution(scene: Group, resolution: Vector2): void {
  const visited = new Set<GltfFatLineMaterial>();
  scene.traverse((object) => {
    if (object.type !== 'LineSegments2') {
      return;
    }

    const worn = (object as LineSegments2).material as GltfFatLineMaterial;
    const materials = fatLineBaseMaterials.has(object) ? collectGltfFatLineMaterials(object) : [worn];
    for (const material of materials) {
      if (!visited.has(material) && 'resolution' in material && !material.resolution.equals(resolution)) {
        material.resolution.copy(resolution);
      }
      visited.add(material);
    }
  });
}

/**
 * Update the edge tint on every `LineSegments2` in a scene.
 *
 * Shared materials mean one `setHex` updates all edge meshes. The tint lands on the base
 * material even while a line wears an emphasis overlay, so the overlay keeps its yellow.
 *
 * @param scene - Scene group containing fat-line edge meshes.
 * @param edgeColor - sRGB hex edge tint.
 * @returns The deduped edge materials whose color was updated.
 */
export function updateGltfEdgeColor(scene: Group, edgeColor: number): Set<GltfFatLineMaterial> {
  const updatedMaterials = new Set<GltfFatLineMaterial>();

  scene.traverse((object) => {
    if (object.type !== 'LineSegments2') {
      return;
    }

    const edgeMaterial =
      fatLineBaseMaterials.get(object) ?? ((object as LineSegments2).material as GltfFatLineMaterial);
    if (!updatedMaterials.has(edgeMaterial) && edgeMaterial.color.getHex() !== edgeColor) {
      setGltfFatLineMaterialColor(edgeMaterial, edgeColor);
    }
    updatedMaterials.add(edgeMaterial);
  });

  return updatedMaterials;
}
