/* oxlint-disable new-cap -- TSL's node factories (`Fn`) are capitalised. */
/**
 * The BRep table presenter (BRep WGSL blueprint, "Presenter programs" and "Relation to the field program"; work
 * packages W40, W41 and W45a): two instanced sets drawn as TSL node materials in Tau's scene pass, whose static WGSL bodies
 * (`brep-table-wgsl.ts`) enter through code nodes (policy `webgpu-shader-and-pipeline-policy.md` rule 10).
 *
 * - Analytic faces (kinds 0 to 4): each drawn face is one instance of a back-faced box; its fragment solves the face in
 *   closed form, tests the trims and writes depth, normal and colour from the hit, as the field presenter hands a hit to
 *   Tau's lighting.
 * - Bézier sets (kind 7, W41): evaluated grids, S4's technique (b). Each sub-patch is one instance of a fixed parameter
 *   grid evaluated in the vertex stage; its fragment tests the interpolated face parameter against the trims. Depth is
 *   the rasterised chord's. Grids draw kind 7 at rest and in motion (PA-4 strikes D22's Newton at rest).
 *
 * The word block and the host block are read-only storage buffers (the binding test, tau #3857: a sub-range write
 * uploads only the changed words). No edit creates a shader module or pipeline (invariant I2): a parameter step is a
 * sub-range write, a pose is a host-block write, and a new table rewrites or grows the buffers and the instance count.
 *
 * The presenter owns the arrays its buffers upload from: it copies a pack's blocks in, so a cached pack stays as it
 * was across `replace()`. It frees the buffers it drops on a grow and on `dispose()` on every renderer that drew it.
 *
 * The scene materials write their depth a little behind the surface, as Tau's glTF surfaces do for their edge lines: the
 * lines are drawn at their own depth, half a stroke wide of the edge and, being chords, up to `tolerance.edge` inside a
 * curved face. The pick, the emphasis passes and the hit materials keep the surface's own depth. Where a ray leaves a closed
 * part, that surface goes back at least as far as the one it entered by, so the part's own back never comes forward. What is
 * left is what the mesh view has too: beside an outline, another surface that starts within the depth given up is drawn
 * while the pick answers the one in front of it.
 *
 * A face light passes through (its material's opacity, or the one the host gives its instance) is left out of the opaque
 * draws and drawn after them, blended, by meshes of its instance alone (`brep-table-blend.ts`): the sides and layers the
 * glTF view's mesh would show, back to front. Their materials are made with the first such face, so a table without one
 * draws and compiles nothing more. Every scene material has a matcap twin, made when the host first asks for it.
 *
 * The section (W42): every program holds the viewer's section clip, all of its pieces, and reads how many are in use. A
 * traced ray goes past what the section removes to the next surface; a grid drops the fragment. A cap is where the ray
 * crosses the part's surface an odd number of times both past the cut and before it, counted by materials that are made
 * with the first cap (`section-stencil-caps.ts` draws them).
 *
 * Normals use the forward instance transform, which is right for the rigid and similarity transforms the contract
 * allows (face-table-v1.md § 7.1); the validator checks only a positive determinant (V7).
 */
import {
  BackSide,
  Box3,
  BoxGeometry,
  BufferAttribute,
  Color,
  DoubleSide,
  InstancedBufferGeometry,
  Matrix3,
  Mesh,
  NoBlending,
  Sphere,
  Vector2,
  Vector3,
  Vector4,
} from 'three';
import type { Material, MeshBasicMaterial } from 'three';
import {
  MeshBasicNodeMaterial,
  MeshMatcapNodeMaterial,
  MeshStandardNodeMaterial,
  StorageBufferAttribute,
} from 'three/webgpu';
import type { Node, Renderer } from 'three/webgpu';
import {
  Fn,
  cameraNear,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  cameraWorldMatrix,
  depth as fragmentDepth,
  float,
  frontFacing,
  instanceIndex,
  int,
  modelViewMatrix,
  modelWorldMatrix,
  mix,
  modelWorldMatrixInverse,
  normalViewGeometry,
  positionGeometry,
  positionView,
  positionViewDirection,
  positionWorld,
  renderGroup,
  screenCoordinate,
  select,
  storage,
  uint,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
  wgsl,
  wgslFn,
} from 'three/tsl';
import type { FaceTable } from '@taucad/brep-table-core';
import { applyGltfSurfaceDepthBias } from '#graphics/three/materials/gltf-surface-depth-bias.js';
import { gltfEdgeLineWidth } from '#graphics/three/materials/gltf-edges.js';
import { matcapMaterial } from '#graphics/three/materials/matcap-material.js';
import { brepLayerKey, createBrepTableBlend } from '#graphics/three/materials/brep-table-blend.js';
import type { BrepTableBlendLayer } from '#graphics/three/materials/brep-table-blend.js';
import { hitSurfaceContext } from '#graphics/three/materials/hit-surface.node.js';
import { brepInstanceOffsetKey } from '#graphics/three/materials/brep-table-instance-runs.js';
import { brepHostCapacity, drawnInstancesOf } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { brepPixelRay, brepRenderViewport } from '#graphics/three/materials/brep-table-ray.js';
import { brepTrimSlotFinder, rebuildBrepTrimIndex } from '#graphics/three/materials/brep-table-trims.js';
import type { BrepTrimSlot } from '#graphics/three/materials/brep-table-trims.js';
import type { BrepTableUpload } from '#graphics/three/materials/brep-table-upload.js';
import {
  brepGridLevels,
  brepHostTransformWords,
  brepTableColorEntry,
  brepTableCornerEntry,
  brepTableCrossingsEntry,
  brepTableFaceEntry,
  brepTableGridCountedEntry,
  brepTableGridDrawEntry,
  brepTableGridInsideEntry,
  brepTableGridVertexEntry,
  brepTableHitEntry,
  brepTableKeptEntry,
  brepTableLayerHitEntry,
  brepTableLibrary,
  brepTableOpacityEntry,
  brepTableReversedEntry,
  brepTableShownEntry,
  brepTableSurfaceEntry,
} from '#graphics/three/materials/brep-table-wgsl.js';
import { getModelPickId } from '#graphics/three/materials/model-pick.material.js';
import { sectionRegionKey, setModelOwnMaterials } from '#graphics/three/materials/model-own-materials.js';
import type {
  SectionCountPass,
  SectionOwnMaterials,
  SectionRegion,
} from '#graphics/three/materials/model-own-materials.js';
import { namedUniformArray } from '#graphics/three/materials/named-uniform-array.js';
import { createSectionClip, hasSectionClip } from '#graphics/three/materials/section-clip.js';
import type { SectionClip } from '#graphics/three/materials/section-clip.js';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';

/**
 * The hit a table presenter provides, as nodes of the fragment stage: what a host builds any variant from (the surface
 * provider's output, the shape the field presenter's resolve hands Tau's lighting).
 *
 * @public
 */
export type BrepTableHit = Readonly<{
  /** Whether the draw's face is hit in this fragment. */
  mask: Node<'bool'>;
  /**
   * The global face index of the hit (face base of the part plus the ordinal), exact below 2²⁴ (`loadBrepTable` refuses
   * a larger table). It names the face, not the instance: two instances of one part report the same index, so a pick
   * of `(instance, face)` reads the draw's instance from the host block.
   */
  face: Node<'float'>;
  /** The draw index (instance of the proxy set). */
  draw: Node<'uint'>;
  /** The hit in world space. */
  world: Node<'vec3'>;
  /** The hit in view space. */
  view: Node<'vec3'>;
  /** The unit normal in view space, facing the eye. */
  normalView: Node<'vec3'>;
  /**
   * The hit's depth in the renderer's convention (reversed-Z included). For an evaluated grid it is the rasterised
   * chord's depth, which the grid's materials leave to the fixed-function depth.
   */
  depth: Node<'float'>;
  /** The ray parameter of the hit along the world ray from the eye (unit direction): the distance, in world units. */
  distance: Node<'float'>;
}>;

/**
 * The table presenter of one packed table.
 *
 * @public
 */
export type BrepTablePresenter = Readonly<{
  /**
   * The analytic proxy set, with the evaluated grids ({@link BrepTablePresenter.freeformMeshes}) as children: adding it
   * to a scene adds both. Its transform maps table millimetres to the scene.
   */
  mesh: Mesh;
  material: MeshStandardNodeMaterial;
  /** The pick variant: `(pick id + draw, world position)` and the hit's depth (`ModelOwnMaterials.pickRange`). */
  pickMaterial: MeshBasicNodeMaterial;
  /** The analytic proxies' hit. */
  hit: BrepTableHit;
  /**
   * A material on the same proxies that writes `output` where a face is hit, with the hit's depth. It is a new material,
   * so a new pipeline: a host calls it at setup, never per edit (I2), and disposes what it returns.
   *
   * @param output - The colour to write, built from {@link BrepTablePresenter.hit}.
   * @param name - The material's name.
   */
  createHitMaterial: (output: Node<'vec4'>, name: string) => MeshBasicNodeMaterial;
  /**
   * The evaluated grids of the Bézier-set faces (W41): one instanced mesh a level of `brepGridLevels`, children of
   * {@link BrepTablePresenter.mesh}, sharing one material and its variants. The first is always visible, with no
   * instance when its level is empty: a pass that draws the visible meshes then compiles the grids' pipeline with its
   * first frame, whatever that table holds, and a later table compiles nothing (I2).
   */
  freeformMeshes: readonly Mesh[];
  freeformMaterial: MeshStandardNodeMaterial;
  /** The grids' scene material and pick variant. */
  freeformPickMaterial: MeshBasicNodeMaterial;
  /** The grids' hit: the same fields as the proxies', from the rasterised grid. */
  freeformHit: BrepTableHit;
  /**
   * A material on the grids that writes `output` where a face is kept by its trims, at the grid's depth. As
   * {@link BrepTablePresenter.createHitMaterial}: at setup, never per edit.
   *
   * @param output - The colour to write, built from {@link BrepTablePresenter.freeformHit}.
   * @param name - The material's name.
   */
  createFreeformHitMaterial: (output: Node<'vec4'>, name: string) => MeshBasicNodeMaterial;
  /** The packed table drawn now. */
  pack: () => BrepTablePack;
  /**
   * Write words of the `surface` block (a parameter step, then its derived boxes, T5): the host copy and one update
   * range. Creates no shader, pipeline, buffer or bind group. A face whose trims the write changes is walked whole, which
   * draws it right but slowly, until {@link BrepTablePresenter.indexTrims}. Values only: a write that moves a loop to
   * other curves, or a curve to other poles, changes the table's structure and needs {@link BrepTablePresenter.replace}.
   *
   * @param start - The first word, from the block's start.
   * @param values - The words.
   */
  writeWords: (start: number, values: Uint32Array) => void;
  /**
   * Rebuild the trim index of every face whose trims were written since the last call, from the written words (W45a,
   * D32): call it once a step, after its last {@link BrepTablePresenter.writeWords}. It writes words of the host block
   * and creates nothing on the device.
   */
  indexTrims: () => void;
  /**
   * Write words of the host block (an instance's transform and inverse after a pose step, one instance a call).
   *
   * @param start - The first word.
   * @param values - The words.
   */
  writeHost: (start: number, values: Uint32Array) => void;
  /**
   * Leave instances out of every pass (the scene, the pick and the emphasis): their transforms are uploaded as zeros, which
   * draws nothing, while the pack keeps the real ones. {@link BrepTablePresenter.replace} shows every instance again.
   *
   * @param instances - The instances to hide; every other one is shown.
   */
  setHiddenInstances: (instances: ReadonlySet<number>) => void;
  /**
   * Give instances an opacity in place of their materials' own, as the viewer fades a component. {@link
   * BrepTablePresenter.replace} gives every instance its own again.
   *
   * @param opacities - The opacity of each such instance, from 0; 1 and above leave the materials' own.
   */
  setOpacities: (opacities: ReadonlyMap<number, number>) => void;
  /**
   * Shade the faces by the viewer's matcap instead of the scene's lights.
   *
   * @param tint - What multiplies the matcap's colour, or `undefined` for the lights.
   */
  setMatcap: (tint: number | undefined) => void;
  /**
   * Move the bounds the stage frames and the picker culls by, in table millimetres: they are the packed table's until a
   * step moves its geometry. The meshes themselves are never culled.
   *
   * @param bounds - The world bounds of the drawn instances, minimums then maximums.
   */
  setBounds: (bounds: FaceTable['header']['bounds']) => void;
  /**
   * Present another packed table: the same buffers when it fits them, grown buffers otherwise; the draw count follows.
   * Creates no shader module or pipeline.
   *
   * @param next - The pack.
   * @param upload - Its blocks, when they are on the device already: they take the place of the buffers. The presenter
   *   owns them from then on.
   */
  replace: (next: BrepTablePack, upload?: BrepTableUpload) => void;
  dispose: () => void;
}>;

/**
 * The presenter's own copy of a block, padded to a capacity: the buffer uploads from it, and nothing outside the
 * presenter holds it.
 *
 * @param block - The packed block.
 * @param capacity - Words of the buffer.
 * @returns The padded copy.
 */
const owned = (block: Uint32Array, capacity: number): Uint32Array<ArrayBuffer> => {
  const out = new Uint32Array(Math.max(capacity, block.length));
  out.set(block);
  return out;
};

/**
 * The grid one evaluated-grid instance draws: `(u + 1)(v + 1)` vertices at the fractions `(i / u, j / v)` in
 * `position.xy` (exact in `f32`: `u` and `v` are powers of two) and `2uv` triangles.
 *
 * Exported for the hardware bench (`src/bench/brep-gh`), which draws the same grids.
 *
 * @internal
 * @param cells - Cells along `u` and `v`.
 * @returns The geometry's position and index attributes.
 */
export const gridAttributes = ([u, v]: readonly [number, number]): {
  position: BufferAttribute;
  index: BufferAttribute;
} => {
  const side = u + 1;
  const position = new Float32Array(side * (v + 1) * 3);
  for (let j = 0; j <= v; j++) {
    for (let i = 0; i <= u; i++) {
      position.set([i / u, j / v, 0], (j * side + i) * 3);
    }
  }
  const index = new Uint16Array(u * v * 6);
  for (let j = 0; j < v; j++) {
    for (let i = 0; i < u; i++) {
      const corner = j * side + i;
      index.set([corner, corner + 1, corner + side + 1, corner, corner + side + 1, corner + side], (j * u + i) * 6);
    }
  }
  return {
    position: new BufferAttribute(position, 3),
    index: new BufferAttribute(index, 1),
  };
};

/** A scene material of the presenter: lit, or shaded by the matcap. */
type SceneMaterial = MeshStandardNodeMaterial | MeshMatcapNodeMaterial;

/** The two sets of instances a table is drawn as. */
type SceneSet = 'analytic' | 'grids';

/** What a scene material draws: where, and what its lighting reads there. */
type SceneSurface = Readonly<{
  name: string;
  side: typeof BackSide | typeof DoubleSide;
  position: Node<'vec3'>;
  mask: Node<'bool'>;
  /** The hit, for the lights, when it is not on the drawn geometry. */
  hit?: Readonly<{ world: Node<'vec3'>; view: Node<'vec3'>; normalView: Node<'vec3'> }>;
  /** The unit direction from the eye to the surface in view space, where Three's own is not that of the surface. */
  ray?: Node<'vec3'>;
  normalView: Node<'vec3'>;
  color: Node<'vec4'>;
  /** Roughness and metallic. */
  surface: Node<'vec2'>;
  /** The depth, when it is not the geometry's. */
  depth?: Node<'float'>;
  /** The opacity, for the faces light passes through. */
  opacity?: Node<'float'>;
}>;

/** The least a surface counts as facing the eye when it gives up depth to its edge lines: beside its outline it would give up all. */
const leastFacing = 0.02;

/** Depth a surface always gives up to its edge lines, as a share of its distance: some units of `f32`. */
const depthRounding = 2e-6;

/** How far inside a curved face its edge polylines can run, in table millimetres: their deflection, at the largest instance's scale. */
const edgeSagOf = (table: FaceTable): number => {
  let largest = 1;
  for (const { scale } of drawnInstancesOf(table)) {
    largest = Math.max(largest, scale);
  }
  return (table.header.tolerance.edge?.linear ?? 0) * largest;
};

/** The cut of a pass that shows the whole part. */
const uncut = new Vector2();

/** The region of a cap that is not being drawn: it holds no point. */
const noRegion: SectionRegion = [new Vector4(0, 0, 0, 1), new Vector4(0, 0, 0, 1)];

/** What the presenter reaches of a renderer to free a storage buffer: its attribute store (Three r184). */
type AttributeStore = Readonly<{
  delete: (attribute: StorageBufferAttribute) => unknown;
}>;

/**
 * Creates the presenter of a packed table.
 *
 * @param initial - The table, packed by `loadBrepTable`.
 * @param upload - Its blocks, when they are on the device already; the presenter owns them from then on.
 * @param sectionClip - The viewer's section clip, read by reference on each render; without one nothing is cut.
 * @returns The presenter: its proxies, materials, hit nodes and writes.
 * @public
 */
// oxlint-disable-next-line max-lines-per-function -- One node graph: blocks, proxies, hit, materials and writes.
export function createBrepTablePresenter(
  initial: BrepTablePack,
  upload?: BrepTableUpload,
  sectionClip: SectionClip = createSectionClip('webgpu'),
): BrepTablePresenter {
  let current = initial;
  let wordsAttribute = upload?.words ?? new StorageBufferAttribute(owned(current.words, current.words.length), 1);
  let hostAttribute =
    upload?.host ?? new StorageBufferAttribute(owned(current.host, brepHostCapacity(current.host.length)), 1);
  // Buffers made before the draw: Three frees the ones it has drawn, and this the ones it never did.
  let uploaded = upload;
  // Renderers that drew the presenter: a dropped buffer is freed on each (Three frees storage attributes bound through
  // `storage()` nodes only when the renderer is disposed).
  const renderers = new Set<Renderer>();
  const release = (attribute: StorageBufferAttribute): void => {
    for (const renderer of renderers) {
      (renderer as unknown as Partial<Record<'_attributes', AttributeStore>>)._attributes?.delete(attribute);
    }
  };
  // In the group of the camera, which holds no texture: Three keeps the bind groups of a group with textures by those
  // textures alone, so after `replace` it would bind the buffers just freed again, and the whole pass would be dropped.
  const wordsNode = storage(wordsAttribute, 'uint', wordsAttribute.count)
    .toReadOnly()
    .setGroup(renderGroup)
    .setName('tau_brep_words');
  const hostNode = storage(hostAttribute, 'uint', hostAttribute.count)
    .toReadOnly()
    .setGroup(renderGroup)
    .setName('tau_brep_host');
  const library = wgsl(brepTableLibrary, [
    wordsNode,
    hostNode,
    namedUniformArray(sectionClip.first as Vector4[], 'tauSectionFirst'),
    namedUniformArray(sectionClip.second as Vector4[], 'tauSectionSecond'),
  ]);
  /** The variants of materials that show the whole part under a section, as the visibility pass of the emphasis does. */
  const wholeMaterials = new WeakSet<Material>();
  /** How many pieces are cut away, and past them by how much. A number the pass gives, so every pass has one text. */
  const cut = uniform(new Vector2()).onObjectUpdate(({ material: drawn }) =>
    drawn !== null && wholeMaterials.has(drawn) ? uncut : sectionClip.settings,
  );
  const corner = wgslFn(brepTableCornerEntry, [library]);
  const trace = wgslFn(brepTableHitEntry, [library]);
  const faceOf = wgslFn(brepTableFaceEntry, [library]);
  const colorOf = wgslFn(brepTableColorEntry, [library]);
  const surfaceOf = wgslFn(brepTableSurfaceEntry, [library]);
  const traceLayer = wgslFn(brepTableLayerHitEntry, [library]);
  const opacityOf = wgslFn(brepTableOpacityEntry, [library]);
  const reversedOf = wgslFn(brepTableReversedEntry, [library]);
  const shownIn = wgslFn(brepTableShownEntry, [library]);
  /** Nothing of a face the pass does not draw: every vertex of its box or grids at one point. */
  const whereShown = (at: Node<'vec3'>, face: Node<'uint'>, stage: Node<'uint'>): Node<'vec3'> =>
    at.mul(shownIn({ draw: face, stage }) as unknown as Node<'float'>) as unknown as Node<'vec3'>;
  const opaqueStage = uint(0) as unknown as Node<'uint'>;

  // One box a draw: the geometry's corners at ±0.5 become fractions of the face box in the vertex stage.
  const box = new BoxGeometry(1, 1, 1);
  const geometry = new InstancedBufferGeometry();
  geometry.index = box.index;
  geometry.setAttribute('position', box.getAttribute('position'));
  geometry.instanceCount = current.counts.analyticDraws;
  geometry.userData[brepInstanceOffsetKey] = 0;
  const mesh = new Mesh(geometry);
  mesh.name = 'TauBrepTablePresenter';
  mesh.userData[sceneTag.brepTablePresentation] = true;
  // The boxes are proxies, not geometry: nothing ray-casts against them, and their bounds are the table's.
  mesh.raycast = () => undefined;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const instanceOffset = uniform(0).onObjectUpdate(
    ({ object }) => ((object as Mesh | undefined)?.geometry.userData[brepInstanceOffsetKey] as number | undefined) ?? 0,
  );
  const drawnInstance = instanceIndex.add(instanceOffset.toUint()) as unknown as Node<'uint'>;
  const draw = drawnInstance;
  const position = corner({
    draw,
    fraction: positionGeometry.add(0.5),
    grown: float(0),
  }) as unknown as Node<'vec3'>;

  // One ray a pixel, from the pixel's centre and the camera alone: every face of a pixel is asked about the same point. A
  // ray interpolated from the proxy boxes is about 0.02 pixel off, differently for each, so both faces of a joint can miss.
  // Perspective rays start at the eye and orthographic ones on the eye's plane, chosen at run time so one shader serves
  // both.
  const orthographic = uniform(0).onRenderUpdate(({ camera, renderer }) => {
    if (renderer) {
      renderers.add(renderer);
    }
    return (camera as Partial<{ isOrthographicCamera: boolean }> | undefined)?.isOrthographicCamera ? 1 : 0;
  });
  const forward = cameraWorldMatrix.mul(vec4(0, 0, -1, 0)).xyz.normalize() as unknown as Node<'vec3'>;
  const isOrthographic = orthographic.greaterThan(0.5);
  const viewport = new Vector4();
  const rayOfPixel = new Matrix3();
  const pixelRay = uniform(rayOfPixel).onRenderUpdate(({ camera, renderer }) =>
    camera && renderer ? brepPixelRay(camera, brepRenderViewport(renderer, viewport), rayOfPixel) : rayOfPixel,
  );
  /** The ray through a point of the target, in device pixels: in the world, and in the table for the traces. */
  const rayThrough = (at: Node<'vec2'>) => {
    const toPixel = pixelRay.mul(vec3(at, 1)).toVar('tauBrepToPixel') as unknown as Node<'vec3'>;
    const direction = select(isOrthographic, forward, toPixel.normalize() as unknown as Node<'vec3'>).toVar(
      'tauBrepRayDirection',
    );
    /** Where the ray starts, from the eye: small however far from the world's origin the eye is. */
    const start = select(isOrthographic, toPixel, vec3(0) as unknown as Node<'vec3'>).toVar('tauBrepRayStart');
    const origin = cameraPosition.add(start);
    return {
      direction,
      start,
      traced: {
        ro: modelWorldMatrixInverse.mul(vec4(origin, 1)).xyz,
        rd: modelWorldMatrixInverse.mul(vec4(direction, 0)).xyz,
        wo: origin,
        wd: direction,
      },
    };
  };
  const { direction: rayDirection, start: rayStart, traced: ray } = rayThrough(screenCoordinate.xy);
  // The ray starts at the near plane, as a mesh is clipped there: a hit between the eye and the near plane would
  // otherwise be drawn at the nearest depth (WebGPU clamps fragment depth). Along the unit world ray, the near plane is
  // at near / cos(angle to the view direction); an orthographic ray starts on the eye's plane along the view direction.
  const near = (cameraNear as unknown as Node<'float'>).div(rayDirection.dot(forward)) as unknown as Node<'float'>;
  /** The point of a hit that the lighting, the depth and the passes read, from the hit of the ray with the draw's face. */
  const surfaceAt = (hitOfRay: Node<'vec4'>) => {
    const traced = hitOfRay.toVar('tauBrepHit') as unknown as Node<'vec4'>;
    const mask = traced.x.greaterThanEqual(0) as unknown as Node<'bool'>;
    // The hit from the eye, which the depth and the lighting read: a world position far from the origin has lost its digits.
    const fromEye = rayStart.add(rayDirection.mul(traced.x)).toVar('tauBrepFromEye');
    const world = cameraPosition.add(fromEye).toVar('tauBrepWorld');
    const view = cameraViewMatrix.mul(vec4(fromEye, 0)).xyz.toVar('tauBrepView') as unknown as Node<'vec3'>;
    const normalView = cameraViewMatrix
      .mul(vec4(modelWorldMatrix.mul(vec4(traced.yzw, 0)).xyz, 0))
      .xyz.normalize()
      .toVar('tauBrepNormalView');
    /** From the eye to the hit, in view space. */
    const hitRay = mix(view.normalize(), vec3(0, 0, -1), orthographic).toVar(
      'tauBrepViewRay',
    ) as unknown as Node<'vec3'>;
    const depth = Fn(() => {
      const clip = cameraProjectionMatrix.mul(vec4(view, 1));
      return clip.z.div(clip.w);
    })() as unknown as Node<'float'>;
    return {
      traced,
      mask,
      world: world as unknown as Node<'vec3'>,
      view,
      normalView: normalView as unknown as Node<'vec3'>,
      hitRay,
      depth,
    };
  };
  const { traced, mask, world, view, normalView, hitRay, depth } = surfaceAt(
    trace({ draw, ...ray, near, cut }) as unknown as Node<'vec4'>,
  );
  // What the scene materials leave for the edge lines (`gltf-surface-depth-bias.ts` does it for glTF surfaces).
  const sag = uniform(edgeSagOf(current.table));
  const strokeMargin = uniform(1).onRenderUpdate(
    ({ renderer }) => gltfEdgeLineWidth * 0.5 * (renderer?.getPixelRatio() ?? 1) + 0.5,
  );
  /** A device pixel's size in view space at unit depth, or at any depth for an orthographic camera. */
  const pixelSize = uniform(0).onRenderUpdate(({ camera, renderer }) =>
    camera && renderer
      ? 2 / (Math.abs(camera.projectionMatrix.elements[5]) * brepRenderViewport(renderer, viewport).w)
      : 0,
  );
  const modelScale = modelWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz.length() as unknown as Node<'float'>;
  const hit: BrepTableHit = {
    mask,
    face: faceOf({ draw }) as unknown as Node<'float'>,
    draw,
    world,
    view,
    normalView,
    depth,
    distance: traced.x as unknown as Node<'float'>,
  };

  /** What multiplies the matcap's colour. */
  const matcapTint = uniform(1);
  const createSceneMaterial = (look: 'lit' | 'matcap', surface: SceneSurface): SceneMaterial => {
    const { side, normalView: normal, ray, color, opacity } = surface;
    const created =
      look === 'lit'
        ? new MeshStandardNodeMaterial({ side })
        : new MeshMatcapNodeMaterial({ side, matcap: matcapMaterial() });
    created.name = surface.name;
    created.positionNode = surface.position;
    created.maskNode = surface.mask;
    if (surface.hit !== undefined) {
      // Lights read the hit, never the proxy box fragment behind it.
      created.contextNode = hitSurfaceContext(surface.hit);
    }
    created.colorNode = Fn(() => {
      if (ray !== undefined) {
        // Lighting reads the view direction of the hit, not of the proxy box's fragment.
        // Mixed, not selected: a variable first read inside one branch of a `select` is set in that branch alone, and the
        // depth below, which reads the same hit, would find it empty under the other camera.
        positionViewDirection.assign(ray.negate());
      }
      // Three derives extra specular roughness from screen-space derivatives of the geometry normal; the box's is
      // constant, so the hit's normal takes its place (the field presenter's trap, S-02).
      normalViewGeometry.assign(normal);
      return look === 'lit' ? color.xyz : color.xyz.mul(matcapTint);
    })();
    if (created instanceof MeshStandardNodeMaterial) {
      created.roughnessNode = Fn(() => surface.surface.x)();
      created.metalnessNode = Fn(() => surface.surface.y)();
    }
    created.normalNode = Fn(() => normal)();
    if (surface.depth !== undefined) {
      created.depthNode = surface.depth;
    }
    if (opacity !== undefined) {
      // Blended over the opaque scene, whose depth it leaves in place, as Tau's glTF surfaces do.
      created.opacityNode = opacity;
      created.transparent = true;
      created.depthWrite = false;
      // The two sides are draws of their own.
      created.forceSinglePass = true;
    }
    return created;
  };

  const color = (colorOf({ draw }) as unknown as Node<'vec4'>).toVar('tauBrepColor') as unknown as Node<'vec4'>;
  const surface = (surfaceOf({ draw }) as unknown as Node<'vec2'>).toVar('tauBrepSurface') as unknown as Node<'vec2'>;
  const opaqueDepth = Fn(() => {
    // The view distance the surface gives up to a line on it: the line's chord depth, and the depth the surface runs
    // through under half a stroke, both along the ray. Where the ray leaves a closed part it gives up the most any
    // surface does, or beside a rim it would be drawn over the surface in front of it, which the pick answers.
    const facing = hitRay.dot(normalView).abs().clamp(leastFacing, 1).toVar() as unknown as Node<'float'>;
    const sheer = facing.mul(facing).oneMinus().sqrt();
    const chord = sag.mul(modelScale);
    const across = pixelSize.mul(mix(view.z.negate(), 1, orthographic)).mul(strokeMargin);
    const isExit = traced.yzw.length().greaterThan(1.5);
    const given = select(isExit, chord.add(across).div(leastFacing), chord.add(across.mul(sheer)).div(facing));
    const behind = given.add(view.length().mul(depthRounding));
    const pushed = view.add(hitRay.mul(behind));
    const clip = cameraProjectionMatrix.mul(vec4(pushed, 1));
    return clip.z.div(clip.w);
  })() as unknown as Node<'float'>;
  const opaqueAnalytic: SceneSurface = {
    name: 'TauBrepTablePresenter',
    side: BackSide,
    position: whereShown(position, draw, opaqueStage),
    mask,
    hit,
    ray: hitRay,
    normalView,
    color,
    surface,
    depth: opaqueDepth,
  };

  // The faces light passes through: a mesh a side and a layer (`brep-table-blend.ts`), at the surface's own depth, as a
  // glTF surface that writes none.
  const layerOf = (object: unknown): BrepTableBlendLayer | undefined =>
    (object as Mesh | undefined)?.geometry.userData[brepLayerKey] as BrepTableBlendLayer | undefined;
  const blendSide = uniform(0).onObjectUpdate(({ object }) => layerOf(object)?.side ?? 0);
  const blendLayer = uniform(0).onObjectUpdate(({ object }) => layerOf(object)?.layer ?? 0);
  const blendStage = blendLayer.toUint().add(1) as unknown as Node<'uint'>;
  const layerHit = surfaceAt(
    traceLayer({
      draw,
      ...ray,
      near,
      cut,
      side: blendSide.toUint(),
      layer: blendLayer.toUint(),
    }) as unknown as Node<'vec4'>,
  );
  const blendedAnalytic: SceneSurface = {
    name: 'TauBrepTablePresenterBlended',
    side: BackSide,
    position: whereShown(position, draw, blendStage),
    mask: layerHit.mask,
    hit: layerHit,
    ray: layerHit.hitRay,
    normalView: layerHit.normalView,
    color,
    surface,
    depth: layerHit.depth,
    opacity: opacityOf({ draw }) as unknown as Node<'float'>,
  };

  const createHitMaterial = (output: Node<'vec4'>, name: string): MeshBasicNodeMaterial => {
    const variant = new MeshBasicNodeMaterial({
      name,
      side: BackSide,
      blending: NoBlending,
      transparent: false,
      depthTest: true,
      depthWrite: true,
      toneMapped: false,
      fog: false,
    });
    variant.lights = false;
    variant.positionNode = position;
    variant.maskNode = mask;
    variant.depthNode = depth;
    variant.outputNode = output;
    return variant;
  };

  const pickId = uniform(0).onObjectUpdate(({ object }) => (object ? getModelPickId(object) : 0));
  const pickMaterial = createHitMaterial(
    vec4(pickId.add(draw.toFloat()), world) as unknown as Node<'vec4'>,
    'TauBrepTablePick',
  );

  let revision = 0;
  /** A pick names the draw it hit, over every set: the host block's draws are one list. */
  const pickRange = (): Readonly<{ owner: Mesh; count: number }> => ({ owner: mesh, count: current.counts.draws });
  const overlayVariants: MeshBasicNodeMaterial[] = [];
  /**
   * The overlay variants of one set: the base's colour, opacity, blending and depth state on the set's surface.
   *
   * @param set - The set's name, side, position, mask and (for the proxies) depth.
   * @returns The variant of a base, made once a base.
   */
  const overlayVariantsOf = (
    set: Readonly<{
      name: string;
      side: typeof BackSide | typeof DoubleSide;
      position: Node;
      mask: Node<'bool'>;
    }> &
      Readonly<{ depth?: Node<'float'> }>,
  ): ((base: MeshBasicMaterial) => MeshBasicNodeMaterial) => {
    const variants = new Map<MeshBasicMaterial, MeshBasicNodeMaterial>();
    return (base) => {
      let variant = variants.get(base);
      if (variant === undefined) {
        variant = new MeshBasicNodeMaterial({
          name: `${set.name}-${base.name}`,
          side: set.side,
          blending: base.blending,
          // The outline's mask adds its layers up, at opacity 0.
          blendSrc: base.blendSrc,
          blendDst: base.blendDst,
          blendEquation: base.blendEquation,
          blendSrcAlpha: base.blendSrcAlpha,
          blendDstAlpha: base.blendDstAlpha,
          blendEquationAlpha: base.blendEquationAlpha,
          premultipliedAlpha: base.premultipliedAlpha,
          transparent: base.transparent,
          colorWrite: base.colorWrite,
          forceSinglePass: base.forceSinglePass,
          depthTest: base.depthTest,
          depthWrite: base.depthWrite,
          toneMapped: false,
          fog: false,
        });
        variant.lights = false;
        if (!hasSectionClip(base)) {
          wholeMaterials.add(variant);
        }
        variant.positionNode = set.position;
        variant.colorNode = uniform(new Color()).onRenderUpdate(() => base.color);
        variant.opacityNode = uniform(1).onRenderUpdate(() => base.opacity);
        variant.maskNode = set.mask;
        if (set.depth !== undefined) {
          variant.depthNode = set.depth;
        }
        variants.set(base, variant);
        overlayVariants.push(variant);
      }
      return variant;
    };
  };

  // ------------------------------------------------------------------------------------------------- section caps
  const regionOf = (object: unknown): SectionRegion =>
    ((object as Mesh | undefined)?.userData[sectionRegionKey] as SectionRegion | undefined) ?? noRegion;
  const region = [
    uniform(new Vector4()).onObjectUpdate(({ object }) => regionOf(object)[0]),
    uniform(new Vector4()).onObjectUpdate(({ object }) => regionOf(object)[1]),
  ] as const;
  const countMaterials: MeshBasicNodeMaterial[] = [];
  /** The pass each counts: numbers, so a set's passes have one text and differ by their stencil state alone. */
  const countPasses = new WeakMap<Material, SectionCountPass>();
  // A recount's rays are a fraction of a pixel beside the pixel's, each its own way, so no joint holds all three.
  const [secondOffset, thirdOffset, noOffset] = [new Vector2(0.31, 0.17), new Vector2(-0.17, 0.31), new Vector2()];
  const offsetOf = (pass: SectionCountPass | undefined): Vector2 =>
    pass?.startsWith('recount') === true ? secondOffset : pass?.startsWith('third') === true ? thirdOffset : noOffset;
  const rayOffset = uniform(new Vector2()).onObjectUpdate(({ material: drawn }) =>
    offsetOf(drawn === null ? undefined : countPasses.get(drawn)),
  );
  const countSide = uniform(0).onObjectUpdate(({ material: drawn }) =>
    drawn !== null && countPasses.get(drawn)?.endsWith('before') === true ? 1 : 0,
  );
  const targetSize = uniform(new Vector2()).onRenderUpdate(({ renderer }) => {
    const { z, w } = renderer ? brepRenderViewport(renderer, viewport) : viewport;
    return new Vector2(z, w);
  });
  const { traced: countedRay } = rayThrough(screenCoordinate.xy.add(rayOffset) as unknown as Node<'vec2'>);
  /** The counts of a set, made with the first cap. */
  const countsOf = (
    set: Readonly<{
      name: string;
      side: typeof BackSide | typeof DoubleSide;
      position: Node<'vec3'>;
      isOdd: Node<'bool'>;
    }>,
  ): SectionOwnMaterials['count'] => {
    const made: Partial<Record<SectionCountPass, MeshBasicNodeMaterial>> = {};
    return (pass) => {
      const known = made[pass];
      if (known !== undefined) {
        return known;
      }
      const created = new MeshBasicNodeMaterial({ name: `${set.name}Crossings-${pass}`, side: set.side, fog: false });
      created.lights = false;
      // At one depth wherever it is in front of the eye: a surface nearer than the near plane, or further than the far
      // one, is crossed all the same.
      created.vertexNode = Fn(() => {
        const clip = cameraProjectionMatrix
          .mul(cameraViewMatrix)
          .mul(modelWorldMatrix)
          .mul(vec4(set.position, 1))
          .toVar();
        // The geometry goes the other way for the pixel to see what is beside it; its rows run down, and clip space up.
        const shift = rayOffset.mul(vec2(-2, 2)).div(targetSize);
        return vec4(clip.xy.add(shift.mul(clip.w)), clip.w.mul(0.5), clip.w);
      })();
      created.maskNode = set.isOdd;
      countPasses.set(created, pass);
      made[pass] = created;
      countMaterials.push(created);
      return created;
    };
  };
  const crossingsOf = wgslFn(brepTableCrossingsEntry, [library]);
  // A count that misses one pixel of a face leaves a hole in the cap. The rasterizer moves a box's corners to its grid of
  // subpixels, so a face that ends at the pixel's centre can lose it: a counted box is a pixel larger each way, and the
  // count itself still asks the pixel's ray.
  const cornerDepth = modelViewMatrix.mul(vec4(position, 1)).z.abs();
  const countedPosition = corner({
    draw,
    fraction: positionGeometry.add(0.5),
    grown: pixelSize.mul(select(isOrthographic, float(1), cornerDepth)).div(modelScale),
  }) as unknown as Node<'vec3'>;
  /** From the eye for a perspective ray; an orthographic one is a whole line. */
  const countedFrom = select(isOrthographic, float(-3e37), float(0)) as unknown as Node<'float'>;
  const analyticSection: SectionOwnMaterials = {
    count: countsOf({
      name: 'TauBrepTable',
      side: BackSide,
      position: countedPosition,
      isOdd: (
        crossingsOf({
          draw,
          ...countedRay,
          near: countedFrom,
          a: region[0],
          b: region[1],
          side: countSide,
        }) as unknown as Node<'float'>
      )
        .mod(2)
        .greaterThan(0.5) as unknown as Node<'bool'>,
    }),
    outline: {
      name: 'TauBrepTable',
      side: BackSide,
      position,
      mask,
      world,
      view,
      normalView,
      isInside: traced.yzw.length().greaterThan(1.5) as unknown as Node<'bool'>,
      depth,
    },
  };
  setModelOwnMaterials(mesh, {
    section: analyticSection,
    pick: (): Material => pickMaterial,
    basic: overlayVariantsOf({
      name: 'TauBrepTable',
      side: BackSide,
      position,
      mask,
      depth,
    }),
    revision: () => revision,
    pickRange,
  });

  // ------------------------------------------------------------------------------------------ evaluated grids (W41)
  const gridVertex = wgslFn(brepTableGridVertexEntry, [library]);
  const gridDraw = wgslFn(brepTableGridDrawEntry, [library]);
  const gridInside = wgslFn(brepTableGridInsideEntry, [library]);
  const gridCounted = wgslFn(brepTableGridCountedEntry, [library]);
  const keptAt = wgslFn(brepTableKeptEntry, [library]);
  // One instanced draw a grid level, over that level's contiguous range of grids; each geometry carries where its range
  // starts.
  const freeformGeometries = brepGridLevels.map((cells) => {
    const grid = gridAttributes(cells);
    const levelGeometry = new InstancedBufferGeometry();
    levelGeometry.index = grid.index;
    levelGeometry.setAttribute('position', grid.position);
    return levelGeometry;
  });
  const freeformMeshes = freeformGeometries.map((levelGeometry, level) => {
    const levelMesh = new Mesh(levelGeometry);
    levelMesh.name = `TauBrepTableGrids${brepGridLevels[level]!.join('x')}`;
    levelMesh.raycast = () => undefined;
    levelMesh.frustumCulled = false;
    levelMesh.castShadow = false;
    levelMesh.receiveShadow = false;
    mesh.add(levelMesh);
    return levelMesh;
  });
  const setGridRanges = (levels: readonly number[]): void => {
    let offset = 0;
    for (const [level, levelMesh] of freeformMeshes.entries()) {
      const count = levels[level] ?? 0;
      const levelGeometry = freeformGeometries[level]!;
      levelGeometry.instanceCount = count;
      levelGeometry.userData[brepInstanceOffsetKey] = offset;
      // Three prepares the pipeline of a visible mesh and then draws none of its 0 instances.
      levelMesh.visible = count > 0 || level === 0;
      offset += count;
    }
  };
  setGridRanges(current.counts.gridLevels);
  // The geometries hold unit boxes and unit grids the vertex stage places, so Three's own bounds of them would be a
  // cubic millimetre at the origin: the stage would frame that, and the picker's proxies would be culled by it.
  const setBounds = ([x0, y0, z0, x1, y1, z1]: FaceTable['header']['bounds']): void => {
    const bounds = new Box3(new Vector3(x0, y0, z0), new Vector3(x1, y1, z1));
    const sphere = bounds.getBoundingSphere(new Sphere());
    for (const proxied of [geometry, ...freeformGeometries]) {
      proxied.boundingBox = bounds;
      proxied.boundingSphere = sphere;
    }
  };
  setBounds(current.table.header.bounds);
  const gridInstance = drawnInstance;

  const fraction = positionGeometry.xy as unknown as Node<'vec2'>;
  // One patch evaluation a vertex, used by the position and both varyings (one temporary in the vertex stage).
  const gridEvaluation = gridVertex({
    instance: gridInstance,
    xy: fraction,
  }) as unknown as Node<'mat3'>;
  const gridPosition = gridEvaluation.element(int(0)) as unknown as Node<'vec3'>;
  // Interpolated to the fragment stage: the face parameter is linear on each grid triangle.
  const gridParameter = varying(
    (gridEvaluation.element(int(2)) as unknown as Node<'vec3'>).xy as unknown as Node<'vec2'>,
  );
  const gridTableNormal = varying(gridEvaluation.element(int(1)) as unknown as Node<'vec3'>);
  const freeformDraw = (gridDraw({ instance: gridInstance }) as unknown as Node<'uint'>).toVar('tauBrepGridDraw');
  /** The grid's own point: the scene's grids are drawn a little behind it. */
  const gridWorld = varying(modelWorldMatrix.mul(vec4(gridPosition, 1)).xyz) as unknown as Node<'vec3'>;
  const freeformMask = (
    gridInside({
      draw: freeformDraw,
      uv: gridParameter,
    }) as unknown as Node<'float'>
  )
    .mul(keptAt({ point: gridWorld, cut }) as unknown as Node<'float'>)
    .greaterThan(0.5) as unknown as Node<'bool'>;
  const freeformView = positionView as unknown as Node<'vec3'>;
  const towardNormal = cameraViewMatrix
    .mul(vec4(modelWorldMatrix.mul(vec4(gridTableNormal, 0)).xyz, 0))
    .xyz.normalize() as unknown as Node<'vec3'>;
  // Facing the eye, as the analytic hit's: an open part's back is shaded as its front.
  const viewRay = select(
    isOrthographic,
    vec3(0, 0, -1) as unknown as Node<'vec3'>,
    freeformView,
  ) as unknown as Node<'vec3'>;
  const facesAway = towardNormal.dot(viewRay).greaterThan(0) as unknown as Node<'bool'>;
  const freeformNormalView = select(facesAway, towardNormal.negate(), towardNormal).toVar(
    'tauBrepGridNormalView',
  ) as unknown as Node<'vec3'>;
  const freeformWorld = positionWorld as unknown as Node<'vec3'>;
  const freeformHit: BrepTableHit = {
    mask: freeformMask,
    face: faceOf({ draw: freeformDraw }) as unknown as Node<'float'>,
    draw: freeformDraw,
    world: freeformWorld,
    view: freeformView,
    normalView: freeformNormalView,
    depth: fragmentDepth as unknown as Node<'float'>,
    distance: select(
      isOrthographic,
      freeformWorld.sub(cameraPosition).dot(forward),
      freeformWorld.sub(cameraPosition).length(),
    ) as unknown as Node<'float'>,
  };

  // Along the eye's ray, so every vertex stays on its pixel; the stroke's share is the rasteriser's offset.
  const eyeInTable = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
  const forwardInTable = modelWorldMatrixInverse.mul(vec4(forward, 0)).xyz.normalize();
  const gridRay = select(isOrthographic, forwardInTable, gridPosition.sub(eyeInTable).normalize());
  const gridFacing = gridRay
    .dot((gridEvaluation.element(int(1)) as unknown as Node<'vec3'>).normalize())
    .abs()
    .clamp(leastFacing, 1);
  // Where the ray leaves a closed part, the most any surface gives up, as the analytic faces do.
  const gridOutward = (gridEvaluation.element(int(2)) as unknown as Node<'vec3'>).z;
  const isGridExit = gridRay
    .dot(gridEvaluation.element(int(1)) as unknown as Node<'vec3'>)
    .mul(gridOutward)
    .greaterThan(0);
  const gridDistance = gridPosition.sub(eyeInTable).dot(forwardInTable);
  const gridStroke = pixelSize.mul(mix(gridDistance, modelScale.reciprocal(), orthographic)).mul(strokeMargin);
  const gridGiven = select(isGridExit, sag.add(gridStroke).div(leastFacing), sag.div(gridFacing));
  /** The draw of a grid, for the vertex stage. */
  const gridFace = gridDraw({ instance: gridInstance }) as unknown as Node<'uint'>;
  const opaqueGrids: SceneSurface = {
    name: 'TauBrepTableGrids',
    side: DoubleSide,
    position: whereShown(gridPosition.add(gridRay.mul(gridGiven)) as unknown as Node<'vec3'>, gridFace, opaqueStage),
    mask: freeformMask,
    normalView: freeformNormalView,
    color: (colorOf({ draw: freeformDraw }) as unknown as Node<'vec4'>).toVar(
      'tauBrepGridColor',
    ) as unknown as Node<'vec4'>,
    surface: (surfaceOf({ draw: freeformDraw }) as unknown as Node<'vec2'>).toVar(
      'tauBrepGridSurface',
    ) as unknown as Node<'vec2'>,
  };
  // The side a triangle shows is the rasteriser's: its winding is that of the patch's parameters, which the face's
  // orientation turns round.
  const isOutside = select(frontFacing, 1, 0)
    .sub(reversedOf({ draw: freeformDraw }) as unknown as Node<'float'>)
    .abs() as unknown as Node<'float'>;
  const blendedGrids: SceneSurface = {
    ...opaqueGrids,
    name: 'TauBrepTableGridsBlended',
    position: whereShown(gridPosition, gridFace, blendStage),
    mask: freeformMask.and(isOutside.add(blendSide).sub(1).abs().lessThan(0.5)) as unknown as Node<'bool'>,
    opacity: opacityOf({ draw: freeformDraw }) as unknown as Node<'float'>,
  };

  const sceneMaterials = new Map<SceneSurface, Partial<Record<'lit' | 'matcap', SceneMaterial>>>();
  let look: 'lit' | 'matcap' = 'lit';
  /** The material of a set's faces in the look on screen, made when it is first drawn. */
  const sceneMaterialOf = (set: SceneSet, isBlended: boolean): SceneMaterial => {
    const drawn = set === 'analytic' ? [opaqueAnalytic, blendedAnalytic] : [opaqueGrids, blendedGrids];
    const sceneSurface = drawn[isBlended ? 1 : 0]!;
    const looks = sceneMaterials.get(sceneSurface) ?? {};
    sceneMaterials.set(sceneSurface, looks);
    const known = looks[look];
    if (known !== undefined) {
      return known;
    }
    const created = createSceneMaterial(look, sceneSurface);
    if (sceneSurface === opaqueGrids) {
      applyGltfSurfaceDepthBias(created, 'webgpu');
    }
    looks[look] = created;
    return created;
  };
  const wearSceneMaterials = (): void => {
    mesh.material = sceneMaterialOf('analytic', false);
    for (const levelMesh of freeformMeshes) {
      levelMesh.material = sceneMaterialOf('grids', false);
    }
  };
  wearSceneMaterials();
  const material = mesh.material as MeshStandardNodeMaterial;
  const freeformMaterial = freeformMeshes[0]!.material as MeshStandardNodeMaterial;

  const createFreeformHitMaterial = (output: Node<'vec4'>, name: string): MeshBasicNodeMaterial => {
    const variant = new MeshBasicNodeMaterial({
      name,
      side: DoubleSide,
      blending: NoBlending,
      transparent: false,
      depthTest: true,
      depthWrite: true,
      toneMapped: false,
      fog: false,
    });
    variant.lights = false;
    variant.positionNode = gridPosition;
    variant.maskNode = freeformMask;
    variant.outputNode = output;
    return variant;
  };
  const freeformPickMaterial = createFreeformHitMaterial(
    vec4(pickId.add(freeformDraw.toFloat()), freeformWorld) as unknown as Node<'vec4'>,
    'TauBrepTableGridsPick',
  );
  const isPast = (halfSpace: (typeof region)[number]): Node<'bool'> =>
    gridWorld.dot(halfSpace.xyz).sub(halfSpace.w).greaterThan(0) as unknown as Node<'bool'>;
  const isInRegion = isPast(region[0]).and(isPast(region[1])) as unknown as Node<'bool'>;
  const freeformSection: SectionOwnMaterials = {
    count: countsOf({
      name: 'TauBrepTableGrids',
      side: DoubleSide,
      position: gridPosition,
      isOdd: (gridCounted({ draw: freeformDraw, uv: gridParameter }) as unknown as Node<'float'>)
        .greaterThan(0.5)
        .and(select(isInRegion, 1, 0).sub(countSide).abs().lessThan(0.5)) as unknown as Node<'bool'>,
    }),
    outline: {
      name: 'TauBrepTableGrids',
      side: DoubleSide,
      position: gridPosition,
      mask: freeformMask,
      world: gridWorld,
      view: freeformView,
      normalView: freeformNormalView,
      isInside: isOutside.lessThan(0.5) as unknown as Node<'bool'>,
    },
  };
  const freeformOwnMaterials = {
    section: freeformSection,
    pick: (): Material => freeformPickMaterial,
    basic: overlayVariantsOf({
      name: 'TauBrepTableGrids',
      side: DoubleSide,
      position: gridPosition,
      mask: freeformMask,
    }),
    revision: () => revision,
    pickRange,
  };
  for (const levelMesh of freeformMeshes) {
    setModelOwnMaterials(levelMesh, freeformOwnMaterials);
  }

  /** Upload words no pass but the scene's reads: what is picked and emphasised stays as it was. */
  const writeUnseen = (attribute: StorageBufferAttribute, start: number, values: Uint32Array): void => {
    (attribute.array as Uint32Array).set(values, start);
    if (uploaded?.write(attribute, start, values) !== true) {
      attribute.addUpdateRange(start, values.length);
      attribute.needsUpdate = true;
    }
  };
  const writeRange = (attribute: StorageBufferAttribute, start: number, values: Uint32Array): void => {
    writeUnseen(attribute, start, values);
    revision += 1;
  };

  const hidden = new Set<number>();
  /** The opacity the host gives instances in place of their own, each below 1. */
  let opacities: ReadonlyMap<number, number> = new Map();
  const blend = createBrepTableBlend({ analytic: mesh, grids: freeformMeshes }, (source) =>
    sceneMaterialOf(source === mesh ? 'analytic' : 'grids', true),
  );
  const updateBlend = (): void => {
    blend.update({ pack: current, opacities, hidden, isTwoSided: look === 'matcap' });
  };
  updateBlend();
  const transformAt = (instance: number): number => current.host[3]! + instance * brepHostTransformWords;
  const writeHost = (start: number, values: Uint32Array): void => {
    current.host.set(values, start);
    // A pose of a hidden instance waits in the pack until the instance is shown.
    if (!hidden.has((start - current.host[3]!) / brepHostTransformWords)) {
      writeRange(hostAttribute, start, values);
    }
  };
  /** Where the host block names a face's index, relative to the trim directory: 0 while its trims are newer. */
  const trimWordOf = (slot: BrepTrimSlot): number => current.host[7]! + slot.globalFace;
  let slotsOver = brepTrimSlotFinder(current.trims);
  const markStale = (start: number, values: Uint32Array): void => {
    // Only the words that change count: a write may cover a face's trims with the values they have. They are compared with
    // the uploaded ones, the presenter's own: the caller may have edited the pack's words in place and pass a view of them.
    const drawn = wordsAttribute.array as Uint32Array;
    let first = 0;
    let end = values.length;
    while (first < end && values[first] === drawn[start + first]) {
      first += 1;
    }
    while (end > first && values[end - 1] === drawn[start + end - 1]) {
      end -= 1;
    }
    if (first === end) {
      return;
    }
    for (const slot of slotsOver(start + first, start + end)) {
      if (current.host[trimWordOf(slot)] !== 0) {
        writeHost(trimWordOf(slot), Uint32Array.of(0));
      }
    }
  };

  return {
    mesh,
    material,
    pickMaterial,
    hit,
    createHitMaterial,
    freeformMeshes,
    freeformMaterial,
    freeformPickMaterial,
    freeformHit,
    createFreeformHitMaterial,
    pack: () => current,
    // The grids keep the split chosen when the table was packed. An edit that bends a Bézier set further than its
    // control net was then is drawn over the chord until the next `replace`, so `createBrepTablePreview` refuses such a step.
    writeWords: (start, values) => {
      // The pack is the host copy an edit keeps (so a later `replace` with it shows the edit); the buffer uploads from
      // the presenter's own array.
      markStale(start, values);
      current.words.set(values, start);
      writeRange(wordsAttribute, start, values);
    },
    indexTrims: () => {
      for (const slot of current.trims) {
        const index = current.host[trimWordOf(slot)] === 0 ? rebuildBrepTrimIndex(current.words, slot) : undefined;
        if (index !== undefined) {
          writeHost(current.host[7]! + slot.offset, index);
          writeHost(trimWordOf(slot), Uint32Array.of(slot.offset));
        }
      }
    },
    writeHost,
    setHiddenInstances: (instances) => {
      for (const instance of hidden) {
        if (!instances.has(instance)) {
          hidden.delete(instance);
          const at = transformAt(instance);
          writeRange(hostAttribute, at, current.host.subarray(at, at + brepHostTransformWords));
        }
      }
      for (const instance of instances) {
        if (!hidden.has(instance)) {
          hidden.add(instance);
          writeRange(hostAttribute, transformAt(instance), new Uint32Array(brepHostTransformWords));
        }
      }
      updateBlend();
    },
    setOpacities: (next) => {
      const given = new Map([...next].filter(([, opacity]) => opacity < 1));
      for (const instance of new Set([...opacities.keys(), ...given.keys()])) {
        const opacity = given.get(instance) ?? 1;
        if (opacity !== (opacities.get(instance) ?? 1)) {
          // What light the instance lets through, so that 0 is its materials' own.
          const transparency = new Uint32Array(Float32Array.of(1 - opacity).buffer);
          writeUnseen(hostAttribute, current.host[8]! + instance, transparency);
        }
      }
      opacities = given;
      updateBlend();
    },
    setMatcap: (tint) => {
      look = tint === undefined ? 'lit' : 'matcap';
      matcapTint.value = tint ?? 1;
      wearSceneMaterials();
      updateBlend();
    },
    setBounds: (bounds) => {
      setBounds(bounds);
      blend.follow();
    },
    replace: (next, nextUpload) => {
      current = next;
      hidden.clear();
      sag.value = edgeSagOf(next.table);
      slotsOver = brepTrimSlotFinder(next.trims);
      if (nextUpload === undefined && next.wordCount <= wordsAttribute.count) {
        writeRange(wordsAttribute, 0, next.words.subarray(0, next.wordCount));
      } else {
        const dropped = wordsAttribute;
        wordsAttribute = nextUpload?.words ?? new StorageBufferAttribute(owned(next.words, next.words.length), 1);
        wordsNode.value = wordsAttribute;
        release(dropped);
      }
      if (nextUpload === undefined && next.host.length <= hostAttribute.count) {
        writeRange(hostAttribute, 0, next.host);
      } else {
        const dropped = hostAttribute;
        hostAttribute =
          nextUpload?.host ?? new StorageBufferAttribute(owned(next.host, brepHostCapacity(next.host.length)), 1);
        hostNode.value = hostAttribute;
        release(dropped);
      }
      if (nextUpload !== undefined) {
        uploaded?.dispose();
        uploaded = nextUpload;
      }
      geometry.instanceCount = next.counts.analyticDraws;
      setGridRanges(next.counts.gridLevels);
      setBounds(next.table.header.bounds);
      opacities = new Map();
      updateBlend();
      revision += 1;
    },
    dispose: () => {
      release(wordsAttribute);
      release(hostAttribute);
      uploaded?.dispose();
      renderers.clear();
      setModelOwnMaterials(mesh, undefined);
      blend.dispose();
      for (const levelMesh of freeformMeshes) {
        setModelOwnMaterials(levelMesh, undefined);
      }
      for (const variant of overlayVariants) {
        variant.dispose();
      }
      for (const { lit, matcap } of sceneMaterials.values()) {
        lit?.dispose();
        matcap?.dispose();
      }
      for (const each of countMaterials) {
        each.dispose();
      }
      pickMaterial.dispose();
      geometry.dispose();
      box.dispose();
      freeformPickMaterial.dispose();
      for (const levelGeometry of freeformGeometries) {
        levelGeometry.dispose();
      }
    },
  };
}
