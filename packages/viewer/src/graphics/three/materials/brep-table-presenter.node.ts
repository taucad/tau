/* oxlint-disable new-cap -- TSL's node factories (`Fn`) are capitalised. */
/**
 * The BRep table presenter (BRep WGSL blueprint, "Presenter programs" and "Relation to the field program"; work
 * package W40): one instanced proxy set drawn as a TSL node material in Tau's scene pass, whose static WGSL bodies
 * (`brep-table-wgsl.ts`) enter through code nodes (policy `webgpu-shader-and-pipeline-policy.md` rule 10). Each drawn
 * face is one instance of a back-faced box; its fragment solves the face in closed form, tests the trims and writes
 * depth, normal and colour from the hit, as the field presenter hands a hit to Tau's lighting.
 *
 * The word block and the host block are read-only storage buffers (the binding test, tau #3857: a sub-range write
 * uploads only the changed words). No edit creates a shader module or pipeline (invariant I2): a parameter step is a
 * sub-range write, a pose is a host-block write, and a new table rewrites or grows the buffers and the instance count.
 */
import { BackSide, BoxGeometry, Color, InstancedBufferGeometry, Mesh, NoBlending } from 'three';
import type { Material, MeshBasicMaterial } from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, StorageBufferAttribute } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  cameraWorldMatrix,
  instanceIndex,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  normalViewGeometry,
  positionGeometry,
  positionViewDirection,
  positionWorld,
  select,
  storage,
  uniform,
  vec3,
  vec4,
  wgsl,
  wgslFn,
} from 'three/tsl';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import {
  brepTableColorEntry,
  brepTableCornerEntry,
  brepTableFaceEntry,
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
  /** The global face index of the hit (face base of the part plus the ordinal), exact below 2²⁴. */
  face: Node<'float'>;
  /** The draw index (instance of the proxy set). */
  draw: Node<'uint'>;
  /** The hit in world space. */
  world: Node<'vec3'>;
  /** The hit in view space. */
  view: Node<'vec3'>;
  /** The unit normal in view space, facing the eye. */
  normalView: Node<'vec3'>;
  /** The hit's depth in the renderer's convention (reversed-Z included). */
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
  /** The instanced proxy set. Its transform maps table millimetres to the scene. */
  mesh: Mesh;
  material: MeshStandardNodeMaterial;
  /** The pick variant: `(pick id, world position)` and the hit's depth. */
  pickMaterial: MeshBasicNodeMaterial;
  hit: BrepTableHit;
  /**
   * A material on the same proxies that writes `output` where a face is hit, with the hit's depth.
   *
   * @param output - The colour to write, built from {@link BrepTablePresenter.hit}.
   * @param name - The material's name.
   */
  createHitMaterial: (output: Node<'vec4'>, name: string) => MeshBasicNodeMaterial;
  /** The packed table drawn now. */
  pack: () => BrepTablePack;
  /**
   * Write words of the `surface` block (a parameter step, then its derived boxes, T5): the host copy and one update
   * range. Creates no shader, pipeline, buffer or bind group.
   *
   * @param start - The first word, from the block's start.
   * @param values - The words.
   */
  writeWords: (start: number, values: Uint32Array) => void;
  /**
   * Write words of the host block (an instance's transform and inverse after a pose step).
   *
   * @param start - The first word.
   * @param values - The words.
   */
  writeHost: (start: number, values: Uint32Array) => void;
  /**
   * Present another packed table: the same buffers when it fits them, grown buffers otherwise; the draw count follows.
   * Creates no shader module or pipeline.
   *
   * @param next - The pack.
   */
  replace: (next: BrepTablePack) => void;
  dispose: () => void;
}>;

/**
 * Rounds up to a power of two, at least 64 words.
 *
 * @param words - Words in use.
 * @returns The capacity in words.
 */
const capacityFor = (words: number): number => 2 ** Math.max(6, Math.ceil(Math.log2(Math.max(1, words))));

/**
 * A host block padded to a capacity, so a table with a few more draws reuses the buffer.
 *
 * @param host - The packed host block.
 * @param capacity - Words of the buffer.
 * @returns The padded copy.
 */
const padded = (host: Uint32Array, capacity: number): Uint32Array<ArrayBuffer> => {
  const out = new Uint32Array(capacity);
  out.set(host);
  return out;
};

/**
 * Creates the presenter of a packed table.
 *
 * @param initial - The table, packed by `loadBrepTable`.
 * @returns The presenter: its proxies, materials, hit nodes and writes.
 * @public
 */
// oxlint-disable-next-line max-lines-per-function -- One node graph: blocks, proxies, hit, materials and writes.
export function createBrepTablePresenter(initial: BrepTablePack): BrepTablePresenter {
  let current = initial;
  let wordsAttribute = new StorageBufferAttribute(current.words, 1);
  let hostAttribute = new StorageBufferAttribute(padded(current.host, capacityFor(current.host.length)), 1);
  const wordsNode = storage(wordsAttribute, 'uint', wordsAttribute.count).toReadOnly().setName('tau_brep_words');
  const hostNode = storage(hostAttribute, 'uint', hostAttribute.count).toReadOnly().setName('tau_brep_host');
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
  geometry.instanceCount = current.counts.draws;
  const mesh = new Mesh(geometry);
  mesh.name = 'TauBrepTablePresenter';
  // The boxes are proxies, not geometry: nothing ray-casts against them, and their bounds are the table's.
  mesh.raycast = () => undefined;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const draw = instanceIndex;
  const position = corner({
    draw,
    fraction: positionGeometry.add(0.5),
  }) as unknown as Node<'vec3'>;

  // The eye ray through the fragment in world space: from the eye (perspective) or from the eye's plane along the
  // view direction (orthographic), chosen at run time so one shader serves both projections.
  const orthographic = uniform(0).onRenderUpdate(({ camera }) =>
    (camera as Partial<{ isOrthographicCamera: boolean }> | undefined)?.isOrthographicCamera ? 1 : 0,
  );
  const forward = cameraWorldMatrix.mul(vec4(0, 0, -1, 0)).xyz.normalize() as unknown as Node<'vec3'>;
  const towardFragment = positionWorld.sub(cameraPosition).normalize() as unknown as Node<'vec3'>;
  const isOrthographic = orthographic.greaterThan(0.5);
  const rayDirection = select(isOrthographic, forward, towardFragment).toVar('tauBrepRayDirection');
  const rayOrigin = select(
    isOrthographic,
    positionWorld.add(forward.mul(cameraPosition.sub(positionWorld).dot(forward))) as unknown as Node<'vec3'>,
    cameraPosition as unknown as Node<'vec3'>,
  ).toVar('tauBrepRayOrigin');
  const localOrigin = modelWorldMatrixInverse.mul(vec4(rayOrigin, 1)).xyz;
  const localDirection = modelWorldMatrixInverse.mul(vec4(rayDirection, 0)).xyz;
  const traced = (
    trace({
      draw,
      ro: localOrigin,
      rd: localDirection,
    }) as unknown as Node<'vec4'>
  ).toVar('tauBrepHit');
  const mask = traced.x.greaterThanEqual(0) as unknown as Node<'bool'>;
  const world = rayOrigin.add(rayDirection.mul(traced.x)).toVar('tauBrepWorld');
  const view = cameraViewMatrix.mul(vec4(world, 1)).xyz.toVar('tauBrepView') as unknown as Node<'vec3'>;
  const normalView = cameraViewMatrix
    .mul(vec4(modelWorldMatrix.mul(vec4(traced.yzw, 0)).xyz, 0))
    .xyz.normalize()
    .toVar('tauBrepNormalView');
  const depth = Fn(() => {
    const clip = cameraProjectionMatrix.mul(vec4(view, 1));
    return clip.z.div(clip.w);
  })() as unknown as Node<'float'>;
  const hit: BrepTableHit = {
    mask,
    face: faceOf({ draw }) as unknown as Node<'float'>,
    draw: draw as unknown as Node<'uint'>,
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
  material.colorNode = Fn(() => {
    // Lighting reads the view direction of the hit, not of the proxy box's fragment.
    const eyeward = view.negate().normalize() as unknown as Node<'vec3'>;
    positionViewDirection.assign(select(isOrthographic, vec3(0, 0, 1) as unknown as Node<'vec3'>, eyeward));
    // Three derives extra specular roughness from screen-space derivatives of the geometry normal; the box's is
    // constant, so the hit's normal takes its place (the field presenter's trap, S-02).
    normalViewGeometry.assign(normalView);
    return color.xyz;
  })();
  material.roughnessNode = Fn(() => surface.x)();
  material.metalnessNode = Fn(() => surface.y)();
  material.normalNode = Fn(() => normalView)();
  material.depthNode = depth;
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
  const pickMaterial = createHitMaterial(vec4(pickId, world) as unknown as Node<'vec4'>, 'TauBrepTablePick');

  const overlayVariants = new Map<MeshBasicMaterial, MeshBasicNodeMaterial>();
  let revision = 0;
  const overlayVariant = (base: MeshBasicMaterial): MeshBasicNodeMaterial => {
    let variant = overlayVariants.get(base);
    if (variant === undefined) {
      variant = new MeshBasicNodeMaterial({
        name: `TauBrepTable-${base.name}`,
        side: BackSide,
        blending: base.blending,
        transparent: base.transparent,
        colorWrite: base.colorWrite,
        depthTest: base.depthTest,
        depthWrite: base.depthWrite,
        toneMapped: false,
        fog: false,
      });
      variant.lights = false;
      variant.positionNode = position;
      variant.colorNode = uniform(new Color()).onRenderUpdate(() => base.color);
      variant.opacityNode = uniform(1).onRenderUpdate(() => base.opacity);
      variant.maskNode = mask;
      variant.depthNode = depth;
      overlayVariants.set(base, variant);
    }
    return variant;
  };
  setModelOwnMaterials(mesh, {
    pick: (): Material => pickMaterial,
    basic: overlayVariant,
    revision: () => revision,
  });

  const writeRange = (attribute: StorageBufferAttribute, start: number, values: Uint32Array): void => {
    (attribute.array as Uint32Array).set(values, start);
    attribute.addUpdateRange(start, values.length);
    attribute.needsUpdate = true;
    revision += 1;
  };

  return {
    mesh,
    material,
    pickMaterial,
    hit,
    createHitMaterial,
    pack: () => current,
    writeWords: (start, values) => {
      current.words.set(values, start);
      // The pack's words are the attribute's array while they fit; a grown table has its own.
      if (wordsAttribute.array !== current.words) {
        (wordsAttribute.array as Uint32Array).set(values, start);
      }
      wordsAttribute.addUpdateRange(start, values.length);
      wordsAttribute.needsUpdate = true;
      revision += 1;
    },
    writeHost: (start, values) => {
      current.host.set(values, start);
      writeRange(hostAttribute, start, values);
    },
    replace: (next) => {
      current = next;
      if (next.wordCount <= wordsAttribute.count) {
        writeRange(wordsAttribute, 0, next.words.subarray(0, next.wordCount));
      } else {
        wordsAttribute = new StorageBufferAttribute(next.words, 1);
        wordsNode.value = wordsAttribute;
      }
      if (next.host.length <= hostAttribute.count) {
        writeRange(hostAttribute, 0, next.host);
      } else {
        hostAttribute = new StorageBufferAttribute(padded(next.host, capacityFor(next.host.length)), 1);
        hostNode.value = hostAttribute;
      }
      geometry.instanceCount = next.counts.draws;
      revision += 1;
    },
    dispose: () => {
      setModelOwnMaterials(mesh, undefined);
      for (const variant of overlayVariants.values()) {
        variant.dispose();
      }
      material.dispose();
      pickMaterial.dispose();
      geometry.dispose();
      box.dispose();
    },
  };
}
