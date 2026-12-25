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
 * Not here yet (W42): authored opacity (`color.w`) is not applied by the scene material, and there is no section clip.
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
  Vector3,
  Vector4,
} from 'three';
import type { Material, MeshBasicMaterial } from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, StorageBufferAttribute } from 'three/webgpu';
import type { Node, Renderer } from 'three/webgpu';
import {
  Fn,
  cameraNear,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  cameraWorldMatrix,
  depth as fragmentDepth,
  instanceIndex,
  int,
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
  uniform,
  varying,
  vec3,
  vec4,
  wgsl,
  wgslFn,
} from 'three/tsl';
import type { FaceTable } from '@taucad/brep-table-core';
import { applyGltfSurfaceDepthBias } from '#graphics/three/materials/gltf-surface-depth-bias.js';
import { gltfEdgeLineWidth } from '#graphics/three/materials/gltf-edges.js';
import { hitSurfaceContext } from '#graphics/three/materials/hit-surface.node.js';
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
  brepTableFaceEntry,
  brepTableGridDrawEntry,
  brepTableGridInsideEntry,
  brepTableGridVertexEntry,
  brepTableHitEntry,
  brepTableLibrary,
  brepTableSurfaceEntry,
} from '#graphics/three/materials/brep-table-wgsl.js';
import { getModelPickId } from '#graphics/three/materials/model-pick.material.js';
import { setModelOwnMaterials } from '#graphics/three/materials/model-own-materials.js';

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

/**
 * The `userData` key of the first draw (analytic proxies) or the first grid (evaluated grids) a geometry's instances show.
 * It is on the geometry, not the mesh: the pick and emphasis passes draw a proxy mesh of their own that shares only the
 * geometry.
 */
export const brepInstanceOffsetKey = 'tauBrepInstanceOffset';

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

/** What the presenter reaches of a renderer to free a storage buffer: its attribute store (Three r184). */
type AttributeStore = Readonly<{
  delete: (attribute: StorageBufferAttribute) => unknown;
}>;

/**
 * Creates the presenter of a packed table.
 *
 * @param initial - The table, packed by `loadBrepTable`.
 * @param upload - Its blocks, when they are on the device already; the presenter owns them from then on.
 * @returns The presenter: its proxies, materials, hit nodes and writes.
 * @public
 */
// oxlint-disable-next-line max-lines-per-function -- One node graph: blocks, proxies, hit, materials and writes.
export function createBrepTablePresenter(initial: BrepTablePack, upload?: BrepTableUpload): BrepTablePresenter {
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
  const library = wgsl(brepTableLibrary, [wordsNode, hostNode]);
  const corner = wgslFn(brepTableCornerEntry, [library]);
  const trace = wgslFn(brepTableHitEntry, [library]);
  const faceOf = wgslFn(brepTableFaceEntry, [library]);
  const colorOf = wgslFn(brepTableColorEntry, [library]);
  const surfaceOf = wgslFn(brepTableSurfaceEntry, [library]);

  // One box a draw: the geometry's corners at ±0.5 become fractions of the face box in the vertex stage.
  const box = new BoxGeometry(1, 1, 1);
  const geometry = new InstancedBufferGeometry();
  geometry.index = box.index;
  geometry.setAttribute('position', box.getAttribute('position'));
  geometry.instanceCount = current.counts.analyticDraws;
  geometry.userData[brepInstanceOffsetKey] = 0;
  const mesh = new Mesh(geometry);
  mesh.name = 'TauBrepTablePresenter';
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
  const toPixel = pixelRay.mul(vec3(screenCoordinate.xy, 1)).toVar('tauBrepToPixel') as unknown as Node<'vec3'>;
  const rayDirection = select(isOrthographic, forward, toPixel.normalize() as unknown as Node<'vec3'>).toVar(
    'tauBrepRayDirection',
  );
  /** Where the ray starts, from the eye: small however far from the world's origin the eye is. */
  const rayStart = select(isOrthographic, toPixel, vec3(0) as unknown as Node<'vec3'>).toVar('tauBrepRayStart');
  const localOrigin = modelWorldMatrixInverse.mul(vec4(cameraPosition.add(rayStart), 1)).xyz;
  const localDirection = modelWorldMatrixInverse.mul(vec4(rayDirection, 0)).xyz;
  // The ray starts at the near plane, as a mesh is clipped there: a hit between the eye and the near plane would
  // otherwise be drawn at the nearest depth (WebGPU clamps fragment depth). Along the unit world ray, the near plane is
  // at near / cos(angle to the view direction); an orthographic ray starts on the eye's plane along the view direction.
  const near = (cameraNear as unknown as Node<'float'>).div(rayDirection.dot(forward)) as unknown as Node<'float'>;
  const traced = (
    trace({
      draw,
      ro: localOrigin,
      rd: localDirection,
      near,
    }) as unknown as Node<'vec4'>
  ).toVar('tauBrepHit');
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
  const hitRay = mix(view.normalize(), vec3(0, 0, -1), orthographic).toVar('tauBrepViewRay') as unknown as Node<'vec3'>;
  const depth = Fn(() => {
    const clip = cameraProjectionMatrix.mul(vec4(view, 1));
    return clip.z.div(clip.w);
  })() as unknown as Node<'float'>;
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
    world: world as unknown as Node<'vec3'>,
    view: view as unknown as Node<'vec3'>,
    normalView: normalView as unknown as Node<'vec3'>,
    depth,
    distance: traced.x as unknown as Node<'float'>,
  };

  const material = new MeshStandardNodeMaterial({ side: BackSide });
  material.name = 'TauBrepTablePresenter';
  material.positionNode = position;
  material.maskNode = mask;
  const color = (colorOf({ draw }) as unknown as Node<'vec4'>).toVar('tauBrepColor');
  const surface = (surfaceOf({ draw }) as unknown as Node<'vec2'>).toVar('tauBrepSurface');
  // Lights read the hit, never the proxy box fragment behind it.
  material.contextNode = hitSurfaceContext(hit);
  material.colorNode = Fn(() => {
    // Lighting reads the view direction of the hit, not of the proxy box's fragment.
    // Mixed, not selected: a variable first read inside one branch of a `select` is set in that branch alone, and the
    // depth below, which reads the same hit, would find it empty under the other camera.
    positionViewDirection.assign(hitRay.negate());
    // Three derives extra specular roughness from screen-space derivatives of the geometry normal; the box's is
    // constant, so the hit's normal takes its place (the field presenter's trap, S-02).
    normalViewGeometry.assign(normalView);
    return color.xyz;
  })();
  material.roughnessNode = Fn(() => surface.x)();
  material.metalnessNode = Fn(() => surface.y)();
  material.normalNode = Fn(() => normalView)();
  material.depthNode = Fn(() => {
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
  mesh.material = material;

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
  setModelOwnMaterials(mesh, {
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
  const freeformMask = (
    gridInside({
      draw: freeformDraw,
      uv: gridParameter,
    }) as unknown as Node<'float'>
  ).greaterThan(0.5) as unknown as Node<'bool'>;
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

  const freeformMaterial = new MeshStandardNodeMaterial({ side: DoubleSide });
  freeformMaterial.name = 'TauBrepTableGrids';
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
  freeformMaterial.positionNode = gridPosition.add(gridRay.mul(gridGiven));
  applyGltfSurfaceDepthBias(freeformMaterial, 'webgpu');
  freeformMaterial.maskNode = freeformMask;
  const freeformColor = (colorOf({ draw: freeformDraw }) as unknown as Node<'vec4'>).toVar('tauBrepGridColor');
  const freeformSurface = (surfaceOf({ draw: freeformDraw }) as unknown as Node<'vec2'>).toVar('tauBrepGridSurface');
  freeformMaterial.colorNode = Fn(() => {
    normalViewGeometry.assign(freeformNormalView);
    return freeformColor.xyz;
  })();
  freeformMaterial.roughnessNode = Fn(() => freeformSurface.x)();
  freeformMaterial.metalnessNode = Fn(() => freeformSurface.y)();
  freeformMaterial.normalNode = Fn(() => freeformNormalView)();
  for (const levelMesh of freeformMeshes) {
    levelMesh.material = freeformMaterial;
  }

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
  const freeformOwnMaterials = {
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

  const writeRange = (attribute: StorageBufferAttribute, start: number, values: Uint32Array): void => {
    (attribute.array as Uint32Array).set(values, start);
    if (uploaded?.write(attribute, start, values) !== true) {
      attribute.addUpdateRange(start, values.length);
      attribute.needsUpdate = true;
    }
    revision += 1;
  };

  const hidden = new Set<number>();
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
    },
    setBounds,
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
      revision += 1;
    },
    dispose: () => {
      release(wordsAttribute);
      release(hostAttribute);
      uploaded?.dispose();
      renderers.clear();
      setModelOwnMaterials(mesh, undefined);
      for (const levelMesh of freeformMeshes) {
        setModelOwnMaterials(levelMesh, undefined);
      }
      for (const variant of overlayVariants) {
        variant.dispose();
      }
      material.dispose();
      pickMaterial.dispose();
      geometry.dispose();
      box.dispose();
      freeformMaterial.dispose();
      freeformPickMaterial.dispose();
      for (const levelGeometry of freeformGeometries) {
        levelGeometry.dispose();
      }
    },
  };
}
