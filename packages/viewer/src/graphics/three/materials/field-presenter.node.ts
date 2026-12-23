/* oxlint-disable new-cap -- TSL's node factories (`Fn`) are capitalised. */
import {
  BackSide,
  BoxGeometry,
  ClampToEdgeWrapping,
  Color,
  Data3DTexture,
  DataTexture,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  MirroredRepeatWrapping,
  NearestFilter,
  NearestMipmapNearestFilter,
  NoBlending,
  NoColorSpace,
  RGBAFormat,
  RedFormat,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
} from 'three';
import type { Material, MeshBasicMaterial } from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, UniformNode } from 'three/webgpu';
import type { Node, Renderer } from 'three/webgpu';
import {
  Fn,
  OnBeforeMaterialUpdate,
  cameraProjectionMatrix,
  cameraViewMatrix,
  float,
  mix,
  normalViewGeometry,
  positionViewDirection,
  positionWorld,
  sampler,
  texture,
  texture3D,
  uniform,
  vec2,
  vec3,
  vec4,
  wgsl,
  wgslFn,
} from 'three/tsl';
import { decodeFieldTexels, fieldLimits, fieldMarchProfile } from '@taucad/field-core';
import type { FieldProgram, FieldTexture, FieldUniformType, FieldUniformValue } from '@taucad/field-core';
import { createFieldTraceSource } from '#graphics/three/materials/field-trace.js';
import { createFieldFrame, fieldConePrepass } from '#graphics/three/materials/field-frame.js';
import type { FieldPixelRay, FieldTraceFrame } from '#graphics/three/materials/field-frame.js';
import { hitSurfaceContext } from '#graphics/three/materials/hit-surface.node.js';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';
import { setFieldGroundCaster } from '#graphics/three/ground/ground-caster.js';
import type { FieldGroundCaster } from '#graphics/three/ground/ground-caster.js';
import { createFieldGroundTrace } from '#graphics/three/materials/field-ground-trace.js';
import { createFieldKeyTrace } from '#graphics/three/materials/field-key-trace.js';
import { getModelPickId } from '#graphics/three/materials/model-pick.material.js';
import { setModelOwnMaterials } from '#graphics/three/materials/model-own-materials.js';

/**
 * The presenter's march defaults, read from the shared `fieldMarchProfile` so the viewer and a headless capture march
 * alike. @public
 */
export const fieldPresenterDefaults = {
  maxSteps: fieldMarchProfile.maxSteps,
  hitEpsilon: fieldMarchProfile.hitDistance,
  normalEpsilon: fieldMarchProfile.march.normalOffset,
} as const;

/** Host march settings, fixed when the presenter is created. */
export type FieldPresenterOptions = Readonly<{
  /** Step cap, `fieldMarchProfile.maxSteps` by default and never above `fieldLimits.maximumSteps`. */
  maxSteps?: number;
  /** Hit distance in module millimetres, `fieldMarchProfile.hitDistance` by default. */
  hitEpsilon?: number;
  /** Finite-difference offset of the tap normal, in module millimetres, `fieldMarchProfile.march.normalOffset` by default. */
  normalEpsilon?: number;
  /**
   * Whether the scene pass shows the section cap, shaded by `material(p)` (the default). The viewer passes `false`:
   * its section caps pass draws the field's cap in the overlay phase from {@link FieldPresenter.sectionCap}, with the
   * mesh caps' tint, hatch and outline. The pick variant keeps the cap either way.
   */
  sceneCap?: boolean;
  /**
   * Whether traces of a field that bounds its distance (`distance.quality: 'bound'`) start their rays where the cone
   * prepass proved them empty (field render performance blueprint, section 3); `fieldConePrepass` by default. It moves
   * only where rays start, never what they find (P-2): the off switch for a device tier where it does not pay. A field
   * with no distance bound never runs it.
   */
  conePrepass?: boolean;
}>;

/**
 * The field at a point of the section caps pass (blueprint section 4.4, Section): nodes of the fragment's world
 * position, evaluated once per cap pixel with the presenter's own slots, clock and textures.
 *
 * @public
 */
export type FieldSectionCap = Readonly<{
  /** Whether the fragment's point lies inside the solid. */
  inside: Node<'bool'>;
  /** The field's value there: negative inside, zero on the surface. */
  distance: Node<'float'>;
  /**
   * The field's linear colour there: `material(p).color` (blueprint section 10.2: the module's material always wins),
   * or Tau's default surface colour (0.6 grey) for a module with no `material` entry. A slot or clock write reaches it
   * as it reaches the surface: no shader or pipeline.
   */
  color: Node<'vec3'>;
}>;

/**
 * The viewer's presenter of one field module (blueprint section 4.4): a back-faced proxy box in the scene pass, with
 * Tau's lights, depth and normals. Its material resolves the field from a retained G-buffer that a trace pass marches
 * once per trace key (field render performance blueprint, section 1), so a frame that changes nothing the trace reads
 * marches nothing.
 * @public
 */
export type FieldPresenter = Readonly<{
  /** The proxy box. Its local transform maps the unit box to `bounds` in module millimetres. */
  mesh: Mesh;
  material: MeshStandardNodeMaterial;
  /**
   * The pick variant on the same box (blueprint section 4.4, Picking): the pick record `(id, world position)` of the
   * hit the G-buffer holds for the pixel, cap included, and the hit's depth. It contains no module code: it reads the
   * trace the scene pass drew. The viewer's GPU picker draws it through `ModelOwnMaterials`.
   */
  pickMaterial: MeshBasicNodeMaterial;
  /** The field at the fragment's world point, for the section caps pass; shares the presenter's uniforms. */
  sectionCap: FieldSectionCap;
  /**
   * Trace passes drawn since the presenter was created: one per distinct trace key (camera, target size and scale,
   * revision, dirty rectangle), none for a frame whose key is unchanged. Diagnostics and tests.
   */
  countTraces: () => number;
  /**
   * Cone prepass passes drawn since the presenter was created: one per prepass level per trace pass of a field that
   * bounds its distance, none otherwise. Diagnostics and tests.
   */
  countConePasses: () => number;
  /**
   * How the field casts shadows (registered on {@link FieldPresenter.mesh} for the ground shadow to find):
   * its solid traced top down and bottom up over its footprint for the floor, and along the key light's samples for the
   * shadow on the model, once per change of its shape, never per frame.
   */
  ground: FieldGroundCaster;
  /** Ground trace passes drawn since the presenter was created. Diagnostics and tests. */
  countGroundTraces: () => number;
  /** The compile identity this presenter was built for. */
  moduleHash: string;
  /** Write slot values by slot name (already scaled). Creates no shader, pipeline or material. */
  writeValues: (values: Readonly<Record<string, FieldUniformValue>>) => void;
  /** Adopt a program with the same `module.hash`: values, bounds, step scale and textures. Throws on another hash. */
  adopt: (next: FieldProgram) => void;
  /**
   * Drive the clock slot in seconds, or pass `undefined` to let it rest at the program's `time.default` (the value of
   * every still), which an adopted program then updates. A program without `time` ignores it.
   */
  setTime: (seconds: number | undefined) => void;
  /**
   * Allow this share of the host's step cap per ray, from 0 to 1 (the frame governor's rung). A uniform write: no
   * shader or pipeline.
   */
  setStepShare: (share: number) => void;
  /** Set the matrix from module millimetres to world units; the host derives it from the box's parent. */
  setModuleToWorld: (matrix: Matrix4) => void;
  /**
   * Copy the viewer's section clip (its pieces in the render frame, as `section-clip.ts` writes them) into the march:
   * the field keeps what the clip keeps of a mesh and shows the cap where a cut meets it. A uniform write.
   */
  writeSection: (clip: FieldSectionClip) => void;
  dispose: () => void;
}>;

/**
 * The viewer's section clip as the presenter reads it: `settings` = (pieces in use, epsilon in render units), and per
 * piece its two half-spaces `(normal, constant)` in the render frame.
 * @public
 */
export type FieldSectionClip = Readonly<{
  settings: Vector2;
  first: readonly Vector4[];
  second: readonly Vector4[];
}>;

const nodeType: Readonly<Record<FieldUniformType, string>> = {
  f32: 'float',
  i32: 'int',
  u32: 'uint',
  bool: 'uint',
  vec2f: 'vec2',
  vec3f: 'vec3',
  vec4f: 'vec4',
};

/** Tau's surface colour for a module with no `material` entry, linear; the trace's default shades the same. */
const fieldDefaultColor = 0.6;

/**
 * `tau_probe_color`: assigns the slots and the clock as `tau_probe` does and returns `material(p).color`, for the
 * section cap's per-pixel tint (one material evaluation per cap pixel, no march). Its parameters carry the trace's
 * names, so the presenter binds the same slot, clock and texture nodes to it.
 */
const createColorProbeSource = (
  program: FieldProgram,
  source: Readonly<{
    slotParameters: readonly string[];
    textureParameters: ReadonlyArray<Readonly<{ texture: string; sampler: string }>>;
  }>,
  materialEntry: string,
): string => {
  const slots = program.uniforms.members;
  const textures = program.textures ?? [];
  const parameters = [
    'p: vec3f',
    ...(program.time ? ['clock: f32'] : []),
    ...slots.map((slot, index) => `${source.slotParameters[index]!}: ${slot.type === 'bool' ? 'u32' : slot.type}`),
    ...source.textureParameters.flatMap(({ texture: textureName, sampler: samplerName }, index) => [
      `${textureName}: texture_${textures[index]!.dimension}<f32>`,
      `${samplerName}: sampler`,
    ]),
  ];
  const assignments = [
    ...slots.map((slot, index) =>
      slot.type === 'bool'
        ? `${slot.name} = ${source.slotParameters[index]!} != 0u;`
        : `${slot.name} = ${source.slotParameters[index]!};`,
    ),
    ...(program.time ? [`${program.time.name} = clock;`] : []),
  ];
  const textureArguments = source.textureParameters
    .map(({ texture: textureName, sampler: samplerName }) => `, ${textureName}, ${samplerName}`)
    .join('');
  return `fn tau_probe_color(${parameters.join(', ')}) -> vec3f {
  ${assignments.join('\n  ')}
  return ${materialEntry}(p${textureArguments}).color;
}`;
};

const wrapping = { repeat: RepeatWrapping, mirror: MirroredRepeatWrapping, clamp: ClampToEdgeWrapping } as const;

type GpuTexture = DataTexture | Data3DTexture;
type CachedTexture = { texture: GpuTexture; users: number; bytes: number; lastUsed: number };

/**
 * One GPU texture per texture identity, shared between presenters. A texture whose last user goes stays while the
 * cache is within its budget, so an edit that brings it back uploads nothing; the least recently used goes first.
 */
const textureCache = new Map<string, CachedTexture>();

/** Proposed in blueprint section 4.11: 64 MiB of texels across artifacts. */
const defaultTextureBudgetBytes = 64 * 1024 * 1024;
let textureBudgetBytes = defaultTextureBudgetBytes;
let textureUses = 0;
/** Bytes of the private copies presenters hold (a slot whose texture another slot already holds): charged too. */
let privateTextureBytes = 0;

/**
 * Thrown when a field's textures would take the viewer past its texture budget with every texture in use.
 *
 * @public
 */
export class FieldTextureBudgetError extends Error {
  /** The issue code a host reports. */
  public get code(): 'RESOURCE_LIMIT' {
    return 'RESOURCE_LIMIT';
  }
  public constructor(bytes: number, budget: number) {
    super(
      `This field's textures need ${Math.ceil(bytes / 1024 / 1024)} MiB on the GPU beside the fields already shown, ` +
        `over the viewer's ${Math.floor(budget / 1024 / 1024)} MiB for field textures.`,
    );
    this.name = 'FieldTextureBudgetError';
  }
}

const bytesInUse = (): number =>
  [...textureCache.values()].reduce((total, entry) => total + (entry.users > 0 ? entry.bytes : 0), 0) +
  privateTextureBytes;

/** Release unused textures, least recently used first, until the cache and the private copies fit `budget`. */
const evictTextures = (budget: number): void => {
  let total = [...textureCache.values()].reduce((sum, entry) => sum + entry.bytes, 0) + privateTextureBytes;
  const unused = [...textureCache.entries()]
    .filter(([, entry]) => entry.users <= 0)
    .sort(([, a], [, b]) => a.lastUsed - b.lastUsed);
  for (const [key, entry] of unused) {
    if (total <= budget) {
      return;
    }
    entry.texture.dispose();
    textureCache.delete(key);
    total -= entry.bytes;
  }
};

const textureBytes = (field: FieldTexture): number => {
  const [width, height, depth] = field.size;
  const channels = field.format.startsWith('rgba') ? 4 : 1;
  const bytesPerChannel = field.format.endsWith('16float') ? 2 : 1;
  return width * height * (field.dimension === '3d' ? depth : 1) * channels * bytesPerChannel;
};

/**
 * Set the field texture budget in bytes, or restore the default. Test use only.
 *
 * @param bytes - The budget, or `undefined` for 64 MiB.
 * @public
 */
export const setFieldTextureBudget = (bytes: number | undefined): void => {
  textureBudgetBytes = bytes ?? defaultTextureBudgetBytes;
  evictTextures(textureBudgetBytes);
};

/** The texture hash covers format, size and texels, not the dimension: a 2D and a 3D texture may share bytes. */
const textureKey = (field: FieldTexture): string => `${field.dimension}:${field.hash}:${field.filter}:${field.address}`;

/** Texel bytes handed to the GPU since the page loaded: a texture created, not one the cache already held. */
let textureBytesUploaded = 0;

/**
 * Texel bytes the presenters have handed to the GPU since the page loaded, for the viewer's telemetry (blueprint
 * section 4.9). A texture the cache already held counts nothing.
 *
 * @returns The running total in bytes.
 * @public
 */
export const readFieldTextureBytesUploaded = (): number => textureBytesUploaded;

const createTexture = (field: FieldTexture): GpuTexture => {
  textureBytesUploaded += textureBytes(field);
  const bytes = decodeFieldTexels(field);
  const half = field.format === 'r16float' || field.format === 'rgba16float';
  const data = half ? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2) : bytes;
  const format = field.format.startsWith('rgba') ? RGBAFormat : RedFormat;
  const type = half ? HalfFloatType : UnsignedByteType;
  const [width, height, depth] = field.size;
  const created =
    field.dimension === '3d'
      ? new Data3DTexture(data, width, height, depth)
      : new DataTexture(data, width, height, format, type);
  created.format = format;
  created.type = type;
  created.colorSpace = field.format === 'rgba8unorm-srgb' ? SRGBColorSpace : NoColorSpace;
  // Three binds no sampler to a texture whose two filters are both nearest, but every entry takes one. With a single
  // level, a nearest mip filter samples exactly as nearest, and keeps the sampler.
  created.magFilter = field.filter === 'linear' ? LinearFilter : NearestFilter;
  created.minFilter = field.filter === 'linear' ? LinearFilter : NearestMipmapNearestFilter;
  created.generateMipmaps = false;
  created.wrapS = wrapping[field.address];
  created.wrapT = wrapping[field.address];
  if (created instanceof Data3DTexture) {
    created.wrapR = wrapping[field.address];
  }
  created.unpackAlignment = 1;
  created.needsUpdate = true;
  return created;
};

/** A texture one slot of a presenter holds: the shared cache entry, or a private copy. */
type HeldTexture = Readonly<{ field: FieldTexture; texture: GpuTexture; shared: boolean }>;

/** The bytes releasing `held` gives back: a private copy's, or a shared entry's when this slot is its last user. */
const bytesFreedBy = (held: HeldTexture): number => {
  if (!held.shared) {
    return textureBytes(held.field);
  }
  const cached = textureCache.get(textureKey(held.field));
  return cached?.users === 1 ? cached.bytes : 0;
};

/**
 * Hold a texture for one slot. Three gives two texture nodes that hold the same texture object one binding, so a slot
 * whose texture another slot of the same presenter already holds gets a private copy: a later adopt can then change
 * either slot alone. A private copy is charged to the budget like a shared one. `freed` is what the textures this
 * adopt replaces will give back: they stay held until every replacement is, so they are counted as gone, and a swap
 * of equal size at the budget is allowed.
 */
const holdTexture = (field: FieldTexture, others: readonly GpuTexture[], freed = 0): HeldTexture => {
  const key = textureKey(field);
  const cached = textureCache.get(key);
  const bytes = textureBytes(field);
  if (cached && others.includes(cached.texture)) {
    const needed = bytesInUse() - freed + bytes;
    if (needed > textureBudgetBytes) {
      throw new FieldTextureBudgetError(needed, textureBudgetBytes);
    }
    evictTextures(textureBudgetBytes - bytes);
    privateTextureBytes += bytes;
    return { field, texture: createTexture(field), shared: false };
  }
  if (cached === undefined || cached.users <= 0) {
    const needed = bytesInUse() - freed + bytes;
    if (needed > textureBudgetBytes) {
      throw new FieldTextureBudgetError(needed, textureBudgetBytes);
    }
    evictTextures(textureBudgetBytes - (cached === undefined ? bytes : 0));
  }
  const entry = cached ?? { texture: createTexture(field), users: 0, bytes: textureBytes(field), lastUsed: 0 };
  entry.users += 1;
  textureUses += 1;
  entry.lastUsed = textureUses;
  textureCache.set(key, entry);
  return { field, texture: entry.texture, shared: true };
};

const releaseTexture = (held: HeldTexture): void => {
  if (!held.shared) {
    held.texture.dispose();
    privateTextureBytes -= textureBytes(held.field);
    return;
  }
  const key = textureKey(held.field);
  const cached = textureCache.get(key);
  if (!cached) {
    return;
  }
  cached.users -= 1;
  if (cached.users <= 0) {
    evictTextures(textureBudgetBytes);
  }
};

/**
 * The number of field textures a presenter uses now. Test and diagnostics use only.
 *
 * @returns The count of distinct textures in use.
 * @public
 */
export const countFieldTextures = (): number => [...textureCache.values()].filter((entry) => entry.users > 0).length;

/**
 * The field textures the viewer keeps on the GPU, in use or kept for reuse. Test and diagnostics use only.
 *
 * @returns Their count and bytes.
 * @public
 */
export const measureFieldTextures = (): Readonly<{ count: number; bytes: number }> => ({
  count: textureCache.size,
  bytes: [...textureCache.values()].reduce((total, entry) => total + entry.bytes, 0),
});

/**
 * Build the presenter for one field program. `module.code` enters verbatim through one `wgsl()` code node and the
 * generated glue through a second; `tau_trace` is the only entry. The node graph is branch-free (`mix` with 0 or 1
 * flags): Three assigns a variable where it is first used, so a hit first used inside a `select` branch would be
 * stale on the other branch.
 *
 * @param program - The checked field program.
 * @param options - Host march settings.
 * @returns The presenter.
 * @public
 */
export function createFieldPresenter(program: FieldProgram, options: FieldPresenterOptions = {}): FieldPresenter {
  const source = createFieldTraceSource(program);
  const moduleNode = wgsl(program.module.code);
  const glueNode = wgsl(source.glue, [moduleNode]);
  const trace = wgslFn(source.entry, [glueNode]);
  const hitNormalOf = wgslFn('fn tau_read_normal(hit: vec4f) -> vec3f { return tau_hit_normal_of(hit); }', [glueNode]);
  const hitColorOf = wgslFn('fn tau_read_color(hit: vec4f) -> vec3f { return tau_hit_color_of(hit); }', [glueNode]);
  const hitSurfaceOf = wgslFn('fn tau_read_surface(hit: vec4f) -> vec2f { return tau_hit_surface_of(hit); }', [
    glueNode,
  ]);
  const probe = wgslFn(source.probe, [glueNode]);
  const cone = wgslFn(source.cone, [glueNode]);
  const isConeAllowed = options.conePrepass ?? fieldConePrepass;

  // Module space (mm, +z up) to the scene's world. The host replaces it from the box's parent every frame.
  const moduleToWorldMatrix = new Matrix4().makeScale(0.001, 0.001, 0.001);
  const moduleToWorld = uniform(moduleToWorldMatrix.clone());
  const worldToModule = uniform(moduleToWorldMatrix.clone().invert());
  const boundsMin = uniform(new Vector3());
  const boundsMax = uniform(new Vector3());
  const march = uniform(
    new Vector4(
      options.hitEpsilon ?? fieldPresenterDefaults.hitEpsilon,
      program.distance.stepScale,
      options.normalEpsilon ?? fieldPresenterDefaults.normalEpsilon,
      0,
    ),
  );
  const flags = uniform(new Vector4(program.distance.quality === 'unknown' ? 1 : 0, 0, 0, 0));
  const stepCap = Math.min(options.maxSteps ?? fieldPresenterDefaults.maxSteps, fieldLimits.maximumSteps);
  const maxSteps = new UniformNode(stepCap, 'uint');
  const section = uniform(new Vector2());
  const sectionArguments: Record<string, Node> = {};
  const sectionHalfSpaces: Array<UniformNode<'vec4', Vector4>> = [];
  for (const names of source.sectionParameters) {
    for (const name of [names.first, names.second]) {
      const node = uniform(new Vector4());
      sectionHalfSpaces.push(node);
      sectionArguments[name] = node;
    }
  }
  const time = uniform(program.time?.default ?? 0);
  // Whether the host drives the clock; while it does not, the clock rests at the adopted program's `time.default`.
  let clockHeld = false;
  let programTime = program.time;

  const slots: Record<string, UniformNode<string, number | Vector2 | Vector3 | Vector4>> = {};
  const slotArguments: Record<string, Node> = {};
  for (const [index, member] of program.uniforms.members.entries()) {
    const initial =
      member.type === 'vec2f'
        ? new Vector2()
        : member.type === 'vec3f'
          ? new Vector3()
          : member.type === 'vec4f'
            ? new Vector4()
            : 0;
    const node = new UniformNode<string, number | Vector2 | Vector3 | Vector4>(initial, nodeType[member.type]);
    slots[member.name] = node;
    slotArguments[source.slotParameters[index]!] = node;
  }

  const held: HeldTexture[] = [];
  try {
    for (const field of program.textures ?? []) {
      held.push(
        holdTexture(
          field,
          held.map((each) => each.texture),
        ),
      );
    }
  } catch (error) {
    // Over the texture budget: give back what this presenter took, and leave the decision to the host.
    for (const each of held.splice(0)) {
      releaseTexture(each);
    }
    throw error;
  }
  const textureNodes = held.map(({ texture: value }) =>
    value instanceof Data3DTexture ? texture3D(value) : texture(value),
  );
  const textureArguments: Record<string, Node> = {};
  for (const [index, names] of source.textureParameters.entries()) {
    textureArguments[names.texture] = textureNodes[index]!;
    textureArguments[names.sampler] = sampler(textureNodes[index]!);
  }

  const mesh = new Mesh(new BoxGeometry(1, 1, 1));
  mesh.name = 'TauFieldPresenter';
  // The box is a proxy, not geometry: nothing ray-casts against it, and it casts no ground shadow.
  mesh.raycast = () => undefined;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.userData[sceneTag.fieldPresentation] = true;

  // 1 for an orthographic camera, 0 for a perspective one: one shader serves both, the ray is chosen at run time.
  const orthographic = uniform(0).onRenderUpdate(({ camera }) =>
    (camera as Partial<{ isOrthographicCamera: boolean }> | undefined)?.isOrthographicCamera ? 1 : 0,
  );

  // The trace pass (field render performance blueprint, section 1): the field is marched once per pixel of the bounds'
  // screen rectangle into the retained G-buffer, and only when the trace key changed (P-1).
  const frame = createFieldFrame({
    worldToModule,
    moduleToWorld: () => moduleToWorld.value,
    boundsMin,
    boundsMax,
    revision: () => revision,
  });
  // The cone prepass: per tile, where no ray of the tile meets the surface, from the same slots, clock and textures.
  frame.setConeOutput(
    (tile) =>
      cone({
        ro: tile.ray.ro,
        rd: tile.ray.rd,
        spread: tile.spread,
        tFrom: tile.from,
        boundsMin,
        boundsMax,
        march,
        ...(program.time ? { clock: time } : {}),
        ...slotArguments,
        ...textureArguments,
      }) as unknown as Node<'float'>,
  );
  const traceRay = frame.fragmentRay();
  const traced = (
    trace({
      ro: traceRay.ro,
      rd: traceRay.rd,
      tFar: traceRay.far,
      tStart: frame.traceStart,
      boundsMin,
      boundsMax,
      march,
      flags,
      maxSteps,
      cone: traceRay.cone,
      toWorld: moduleToWorld,
      section,
      ...sectionArguments,
      ...(program.time ? { clock: time } : {}),
      ...slotArguments,
      ...textureArguments,
    }) as unknown as Node<'vec4'>
  ).toVar('tauHit');
  frame.setTraceOutput({
    t: traced.x,
    kind: traced.y,
    normal: hitNormalOf({ hit: traced }) as unknown as Node<'vec3'>,
    color: hitColorOf({ hit: traced }) as unknown as Node<'vec3'>,
    surface: hitSurfaceOf({ hit: traced }) as unknown as Node<'vec2'>,
  });

  // The resolve: the proxy box's fragment reads the G-buffer texel its point projects to through the trace camera (a
  // texel copy at scale 1), rebuilds that texel's ray and hit, and hands depth, normal and colour to Tau's lighting.
  const resolved = frame.sample(positionWorld);
  const resolvedRay = frame.rayAt(vec2(resolved.texel).add(0.5) as unknown as Node<'vec2'>);
  const resolvedPoint = resolvedRay.ro.add(resolvedRay.rd.mul(resolved.t)).toVar('tauResolvedPoint');
  const resolvedWorld = moduleToWorld.mul(vec4(resolvedPoint, 1)).xyz.toVar('tauResolvedWorld');
  const resolvedView = cameraViewMatrix.mul(vec4(resolvedWorld, 1)).xyz.toVar('tauResolvedView');
  // Normals transform by the inverse transpose; the module-to-world matrix is a similarity, so its rotation will do.
  const resolvedNormal = cameraViewMatrix
    .mul(vec4(moduleToWorld.mul(vec4(resolved.normal, 0)).xyz, 0))
    .xyz.normalize()
    .toVar('tauResolvedNormalView');
  const resolvedKind = resolved.kind.toVar('tauResolvedKind');

  const material = new MeshStandardNodeMaterial({ side: BackSide });
  material.name = 'TauFieldPresenter';
  // Hit kind (`fieldTraceKind`) 0 is a proven miss, 1 the surface, 2 the cap, 3 an unresolved ray: one that ran out of
  // steps, drawn, picked and depth-written as surface, never as background.
  const isResolvedHit = resolvedKind.greaterThan(0.5);
  const isResolvedCap = resolvedKind.greaterThan(1.5).and(resolvedKind.lessThan(2.5));
  material.maskNode = (options.sceneCap ?? true) ? isResolvedHit : isResolvedHit.and(isResolvedCap.not());
  // Lights read the marched hit, never the proxy box fragment behind it.
  material.contextNode = hitSurfaceContext({
    world: resolvedWorld as unknown as Node<'vec3'>,
    view: resolvedView as unknown as Node<'vec3'>,
    normalView: resolvedNormal as unknown as Node<'vec3'>,
  });
  material.colorNode = Fn(() => {
    // The scene pass owns the trace: before the box draws, the G-buffer is brought to this camera and state.
    OnBeforeMaterialUpdate((update: FieldTraceFrame) => {
      frame.ensure(update, true);
    });
    // Lighting reads the view direction of the marched hit, not of the proxy box fragment.
    positionViewDirection.assign(mix(resolvedView.negate().normalize(), vec3(0, 0, 1), orthographic));
    // Three derives extra specular roughness from screen-space derivatives of the geometry normal; the proxy box's
    // is constant, so the marched normal takes its place.
    normalViewGeometry.assign(resolvedNormal);
    return resolved.color;
  })();
  material.roughnessNode = Fn(() => resolved.roughness)();
  material.metalnessNode = Fn(() => resolved.metallic)();
  material.normalNode = Fn(() => resolvedNormal)();
  // The camera's projection matrix already carries the renderer's convention (reversed-Z, WebGPU clip range).
  material.depthNode = Fn(() => {
    const clip = cameraProjectionMatrix.mul(vec4(resolvedView, 1));
    return clip.z.div(clip.w);
  })();
  mesh.material = material;

  // The pick and overlay variants read the same G-buffer and contain no module code. Each pass that draws one first
  // makes sure the G-buffer holds a trace of this state from this eye (the scene pass's, normally): a pick's cropped
  // projection samples the same rays, so only a trace that does not exist yet is drawn, with the pass's own camera.
  const resolvedMask = (): Node<'bool'> =>
    Fn(() => {
      OnBeforeMaterialUpdate((update: FieldTraceFrame) => {
        frame.ensure(update, false);
      });
      return isResolvedHit;
    })() as unknown as Node<'bool'>;
  const resolvedDepth = material.depthNode;

  // The variants share every node above, so a uniform write reaches each of them; each is one more pipeline. The pick
  // and emphasis variants mask by the same hit as the scene: the surface, the cap and an unresolved ray.
  const pickId = uniform(0).onObjectUpdate(({ object }) => (object ? getModelPickId(object) : 0));
  const pickMaterial = new MeshBasicNodeMaterial({
    name: 'TauFieldPick',
    side: BackSide,
    blending: NoBlending,
    transparent: false,
    depthTest: true,
    depthWrite: true,
    toneMapped: false,
    fog: false,
  });
  pickMaterial.lights = false;
  pickMaterial.maskNode = resolvedMask();
  pickMaterial.depthNode = resolvedDepth;
  pickMaterial.outputNode = vec4(pickId, resolvedWorld);

  const overlayVariants = new Map<MeshBasicMaterial, MeshBasicNodeMaterial>();
  const overlayVariant = (base: MeshBasicMaterial): MeshBasicNodeMaterial => {
    let variant = overlayVariants.get(base);
    if (variant === undefined) {
      variant = new MeshBasicNodeMaterial({
        name: `TauField-${base.name}`,
        side: BackSide,
        blending: base.blending,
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
      // The base owns colour and opacity (the emphasis overlay repacks its mask channels in place).
      variant.colorNode = uniform(new Color()).onRenderUpdate(() => base.color);
      variant.opacityNode = uniform(1).onRenderUpdate(() => base.opacity);
      variant.maskNode = resolvedMask();
      variant.depthNode = resolvedDepth;
      overlayVariants.set(base, variant);
    }
    return variant;
  };
  // Three types a `wgslFn` call as an untyped function-call node, with no parameter for its WGSL return type; `tau_probe`
  // returns `f32`, so the call is read as a float node, as the trace's calls above are.
  const capPoint = worldToModule.mul(vec4(positionWorld, 1)).xyz.toVar('tauCapPoint');
  const capDistance = (
    probe({
      p: capPoint,
      ...(program.time ? { clock: time } : {}),
      ...slotArguments,
      ...textureArguments,
    }) as unknown as Node<'float'>
  ).toVar('tauCapDistance');
  const materialEntry = program.module.entries.material;
  const capColor =
    materialEntry === undefined
      ? vec3(fieldDefaultColor, fieldDefaultColor, fieldDefaultColor)
      : (
          wgslFn(createColorProbeSource(program, source, materialEntry), [glueNode])({
            p: capPoint,
            ...(program.time ? { clock: time } : {}),
            ...slotArguments,
            ...textureArguments,
          }) as unknown as Node<'vec3'>
        ).toVar('tauCapColor');
  const sectionCap: FieldSectionCap = { inside: capDistance.lessThan(0), distance: capDistance, color: capColor };

  /** Counts uniform writes that change what the box shows, for passes that cache what they drew. */
  let revision = 0;
  const changed = (): void => {
    revision += 1;
  };
  /** Counts the writes among those that change the solid itself, which is all a ground caster reads. */
  let shapeRevision = 0;
  const reshaped = (): void => {
    changed();
    shapeRevision += 1;
  };
  setModelOwnMaterials(mesh, {
    pick: (): Material => pickMaterial,
    basic: overlayVariant,
    revision: () => revision,
  });

  const writeBounds = (bounds: FieldProgram['bounds']): void => {
    const [x0, y0, z0] = bounds.min;
    const [x1, y1, z1] = bounds.max;
    boundsMin.value.set(x0, y0, z0);
    boundsMax.value.set(x1, y1, z1);
    // The unit box becomes the bounds box in module millimetres; setModuleToWorld places module space.
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    mesh.scale.set(Math.max(x1 - x0, 1e-6), Math.max(y1 - y0, 1e-6), Math.max(z1 - z0, 1e-6));
    mesh.updateMatrix();
  };

  const writeValues = (values: Readonly<Record<string, FieldUniformValue>>): void => {
    reshaped();
    for (const [name, value] of Object.entries(values)) {
      const slot = slots[name];
      if (!slot) {
        throw new Error(`The field module has no slot named ${name}.`);
      }
      if (typeof value === 'boolean') {
        slot.value = value ? 1 : 0;
      } else if (typeof value === 'number') {
        slot.value = value;
      } else if (typeof slot.value !== 'number') {
        slot.value.fromArray(value);
      }
    }
  };

  const adopt = (next: FieldProgram): void => {
    if (next.module.hash !== program.module.hash) {
      throw new Error('A field program with another module.hash needs a new presenter.');
    }
    // Hold every replacement texture before writing anything: a refusal over the budget then leaves the previous
    // program whole on screen (stage-1 review, bug B4). An equal module hash keeps each slot's dimension, so only the
    // texels or the sampler state changed: one upload per changed slot.
    const replacements = new Map<number, HeldTexture>();
    let freed = 0;
    try {
      for (const [index, field] of (next.textures ?? []).entries()) {
        const current = held[index]!;
        if (textureKey(current.field) === textureKey(field)) {
          continue;
        }
        const others = [
          ...held.filter((_, other) => other !== index && !replacements.has(other)),
          ...replacements.values(),
        ].map((each) => each.texture);
        freed += bytesFreedBy(current);
        replacements.set(index, holdTexture(field, others, freed));
      }
    } catch (error) {
      for (const each of replacements.values()) {
        releaseTexture(each);
      }
      throw error;
    }
    writeValues(next.uniforms.values);
    writeBounds(next.bounds);
    reshaped();
    march.value.y = next.distance.stepScale;
    flags.value.x = next.distance.quality === 'unknown' ? 1 : 0;
    // The cone's proof needs a distance bound: a field without one starts every ray at 0.
    frame.setConeEnabled(isConeAllowed && next.distance.quality === 'bound');
    programTime = next.time;
    if (!clockHeld) {
      time.value = next.time?.default ?? 0;
    }
    for (const [index, replacement] of replacements) {
      const current = held[index]!;
      textureNodes[index]!.value = replacement.texture;
      held[index] = replacement;
      releaseTexture(current);
    }
  };
  adopt(program);

  // The shadow traces: the same march, step cap and bounds clip as the picture, with no section (a mesh casts its whole
  // shape through a cut too) and the full step cap whatever the frame governor allows. The floor's goes down and up
  // vertical lines over the footprint, the key light's along each of its samples. Each builds its pipeline on its first
  // draw and never again.
  const groundSteps = new UniformNode(stepCap, 'uint');
  const noSection = uniform(new Vector2());
  const noHalfSpace = uniform(new Vector4());
  const shadowSource = { moduleToWorld: () => moduleToWorld.value, boundsMin, boundsMax };
  const traceShadowRay = (ray: FieldPixelRay): Node<'vec4'> =>
    trace({
      ro: ray.ro,
      rd: ray.rd,
      tFar: ray.far,
      tStart: float(0),
      boundsMin,
      boundsMax,
      march,
      flags,
      maxSteps: groundSteps,
      cone: ray.cone,
      toWorld: moduleToWorld,
      section: noSection,
      ...Object.fromEntries(Object.keys(sectionArguments).map((name) => [name, noHalfSpace])),
      ...(program.time ? { clock: time } : {}),
      ...slotArguments,
      ...textureArguments,
    }) as unknown as Node<'vec4'>;
  const groundTrace = createFieldGroundTrace(shadowSource, traceShadowRay);
  const keyTrace = createFieldKeyTrace(shadowSource, traceShadowRay);
  const canTrace = (renderer: unknown): renderer is Renderer =>
    (renderer as Partial<{ backend: { isWebGPUBackend?: boolean } }> | undefined)?.backend?.isWebGPUBackend === true;
  const ground: FieldGroundCaster = {
    revision: () => shapeRevision,
    trace: async (renderer, basis) => (canTrace(renderer) ? groundTrace.trace(renderer, basis) : undefined),
    bounds: () => groundTrace.measured() ?? keyTrace.bounds(),
    drawKeyTile(renderer, tile) {
      if (canTrace(renderer)) {
        keyTrace.draw(renderer, tile);
      }
    },
  };
  setFieldGroundCaster(mesh, ground);

  return {
    mesh,
    material,
    pickMaterial,
    sectionCap,
    moduleHash: program.module.hash,
    writeValues,
    adopt,
    setStepShare(share) {
      const next = Math.max(1, Math.round(stepCap * Math.min(Math.max(share, 0), 1)));
      if (next !== maxSteps.value) {
        maxSteps.value = next;
        changed();
      }
    },
    setTime(seconds) {
      clockHeld = seconds !== undefined;
      const next = seconds ?? programTime?.default ?? 0;
      if (next !== time.value) {
        time.value = next;
        reshaped();
      }
    },
    writeSection({ settings, first, second }) {
      // Called every frame: only a changed clip counts as a change.
      if (!section.value.equals(settings)) {
        section.value.copy(settings);
        changed();
      }
      for (const [index, node] of sectionHalfSpaces.entries()) {
        const piece = Math.floor(index / 2);
        const halfSpace = index % 2 === 0 ? first[piece] : second[piece];
        if (halfSpace !== undefined && !node.value.equals(halfSpace)) {
          node.value.copy(halfSpace);
          changed();
        }
      }
    },
    setModuleToWorld(matrix) {
      if (moduleToWorld.value.equals(matrix)) {
        return;
      }
      moduleToWorld.value.copy(matrix);
      worldToModule.value.copy(matrix).invert();
      reshaped();
    },
    countTraces: frame.traces,
    countConePasses: frame.conePasses,
    ground,
    countGroundTraces: groundTrace.traces,
    dispose() {
      setModelOwnMaterials(mesh, undefined);
      setFieldGroundCaster(mesh, undefined);
      frame.dispose();
      groundTrace.dispose();
      keyTrace.dispose();
      mesh.geometry.dispose();
      material.dispose();
      pickMaterial.dispose();
      for (const variant of overlayVariants.values()) {
        variant.dispose();
      }
      overlayVariants.clear();
      for (const each of held.splice(0)) {
        releaseTexture(each);
      }
    },
  };
}
