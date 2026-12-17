/** The media type of a field artifact: a WGSL library module and its manifest, as one JSON string. @public */
export const fieldMimeType = 'model/vnd.tau.field+json';
/** @public */
export type FieldMimeType = typeof fieldMimeType;

/** The view id a kernel declares for its field rendering. @public */
export const fieldViewId = 'field';

/** The contract version this package reads and writes. A reader refuses any other. @public */
export const fieldContractVersion = 0;

/** Features of version 0 beyond the base contract, in the order an emitter lists them. @public */
export const fieldFeatures = ['textures', 'time'] as const;
/** @public */
export type FieldFeature = (typeof fieldFeatures)[number];

/** Names reserved for later versions. Every version 0 reader refuses an artifact that requires one. @public */
export const reservedFieldFeatures = ['parts', 'transforms', 'march'] as const;

/** Limits of contract version 0 (contract section 7). An emitter reports a breach; a reader refuses one. @public */
export const fieldLimits = {
  /** UTF-8 bytes of `module.code`. */
  moduleBytes: 262_144,
  /** Members of the uniform block. */
  uniformMembers: 128,
  /** Bytes of the uniform block. */
  uniformBytes: 1024,
  /** The host's default march step cap. */
  defaultSteps: 256,
  /** The host's highest march step cap. */
  maximumSteps: 1024,
  /** Textures per artifact. */
  textures: 4,
  /** Texels along each side of a `2d` texture. */
  texture2dSide: 2048,
  /** Texels along each side of a `3d` texture. */
  texture3dSide: 256,
  /** Decoded texel bytes of all textures of one artifact. */
  texelBytes: 4_194_304,
  /**
   * UTF-16 code units of the whole envelope, checked before it is parsed: the module, the texels as base64 and room
   * for escapes, slots and sources.
   */
  envelopeCharacters: 8_388_608,
} as const;

/**
 * The ray-march parameters every renderer of a field uses: the live viewer's trace and a NanoRaster capture. One
 * source, so the two draw the same surface. Lengths are module millimetres.
 *
 * The shape follows a generic sphere-tracing input: `maxSteps` and `hitDistance` at the top, the crossing,
 * unresolved-ray, relaxation and normal settings under `march`. A host maps it member by member and adds what depends
 * on the artifact: whether the module's `gradient` entry is used for the normal, and the field's `distance.stepScale`.
 *
 * @public
 */
export const fieldMarchProfile = {
  /**
   * Steps of one march along a ray: `fieldLimits.defaultSteps`. Fixed: a host never lowers it to save frame time
   * (owner ruling, 2026-12-16).
   */
  maxSteps: fieldLimits.defaultSteps,
  /** A sample whose distance is below this, in millimetres, is a hit. Fixed, not scaled by the field's bounds. */
  hitDistance: 0.002,
  march: {
    /** Halvings of the bracket a step leaves behind when it lands past the surface, placing the hit on it. */
    bisections: 12,
    /**
     * A ray that runs out of steps has proved only that nothing lies behind its last step. It searches the rest of
     * its interval for a sign change, else takes its closest approach, and is drawn, picked and depth-written as
     * surface, never as background (owner ruling, 2026-12-16).
     */
    unresolved: 'surface',
    /**
     * Over-relaxed step, in safe radii (Keinert et al. 2014), while the safe spheres at a step's two ends overlap.
     * Where they do not, the march returns to the safe step and relaxes no more. A field whose `distance.quality` is
     * `unknown` never relaxes: its host marches it at 1.
     */
    relaxation: 1.4,
    /** Finite-difference offset of the four normal taps around a hit, in millimetres. */
    normalOffset: 0.02,
  },
} as const;

/** @public */
export type FieldUniformType = 'f32' | 'i32' | 'u32' | 'bool' | 'vec2f' | 'vec3f' | 'vec4f';
/** @public */
export type FieldUniformValue = number | boolean | readonly number[];
/** @public */
export type FieldVector = readonly [number, number, number];
/** A box in model space. @public */
export type FieldBox = Readonly<{ min: FieldVector; max: FieldVector }>;
/**
 * The box that contains the surface for every parameter value in range. `proven` when the emitter derived it
 * conservatively, `declared` (the default) when an author or an upstream compiler asserted it.
 * @public
 */
export type FieldBounds = FieldBox & Readonly<{ quality?: 'proven' | 'declared' }>;
/** Names of the contract functions inside the module. Signatures are fixed by the contract; names are data. @public */
export type FieldEntries = Readonly<{ field: string; material?: string; gradient?: string }>;
/**
 * `bound`: `field(p) * stepScale` never exceeds the true distance. `unknown`: no such promise, so the host divides
 * each step by the local gradient magnitude.
 * @public
 */
export type FieldDistance = Readonly<{ quality: 'bound' | 'unknown'; stepScale: number }>;
/** @public */
// oxlint-disable-next-line tau-lint/branded-id-signature -- a part id is wire data the kernel names, not a Tau entity id.
export type FieldPart = Readonly<{ id: string; name: string }>;
/** Module lines `at … at + count - 1` came from `file` lines `line … line + count - 1`. 1-based. @public */
export type FieldSourceSpan = Readonly<{ file: string; at: number; line: number; count: number }>;

/** One parameter slot: a module-scope `var<private>` the host fills from the uniform block. @public */
export type FieldUniform = Readonly<{
  /** WGSL identifier of the slot in `module.code`. */
  name: string;
  type: FieldUniformType;
  /** Byte offset and size in the uniform block (WGSL uniform layout; a `bool` is stored as a `u32`). */
  offset: number;
  size: number;
  /** JSON pointer of the Tau parameter that drives the slot, such as `/width`. */
  pointer: string;
  /** Slot value = parameter value × scale. */
  scale: number;
}>;

/** @public */
export type FieldTextureFormat = 'r8unorm' | 'rgba8unorm' | 'rgba8unorm-srgb' | 'r16float' | 'rgba16float';

/** An image the module samples. Entries receive textures by position, each followed by its sampler. @public */
export type FieldTexture = Readonly<{
  name: string;
  dimension: '2d' | '3d';
  format: FieldTextureFormat;
  /** Texels along x, y and z. z is 1 for `2d`. */
  size: FieldVector;
  filter: 'nearest' | 'linear';
  address: 'repeat' | 'mirror' | 'clamp';
  /** Raw texels, x fastest, then y, then z, no row padding, as padded base64. */
  data: string;
  /** Texture identity: format, size and texels. */
  hash: string;
}>;

/** The clock: a private `f32` slot the host feeds. Not a parameter and not in `uniforms`. @public */
export type FieldTime = Readonly<{
  /** WGSL identifier of the clock slot in `module.code`. */
  name: string;
  /** The clock value of every host whose clock is not running. Seconds. */
  default: number;
  /** A running clock returns to 0 at this value; absent, at 3,600. Seconds. */
  loop?: number;
}>;

/** What `Artifact.content` of a field artifact holds once parsed (contract v0, section 2). @public */
export type FieldProgram = Readonly<{
  version: 0;
  requires: readonly string[];
  module: Readonly<{ code: string; entries: FieldEntries; hash: string }>;
  uniforms: Readonly<{
    members: readonly FieldUniform[];
    byteLength: number;
    /** Slot values of this rendering, keyed by slot name, in member order. */
    values: Readonly<Record<string, FieldUniformValue>>;
    hash: string;
  }>;
  frame: Readonly<{ length: 'mm'; up: '+z' }>;
  bounds: FieldBounds;
  distance: FieldDistance;
  parts: readonly [FieldPart];
  /** Present, and not empty, exactly when `requires` lists `textures`. */
  textures?: readonly FieldTexture[];
  /** Present exactly when `requires` lists `time`. */
  time?: FieldTime;
  sources?: readonly FieldSourceSpan[];
}>;

/** Bytes per texel of each format. @public */
export const fieldTexelBytes: Readonly<Record<FieldTextureFormat, number>> = {
  r8unorm: 1,
  rgba8unorm: 4,
  'rgba8unorm-srgb': 4,
  r16float: 2,
  rgba16float: 8,
};

/** Seconds at which a running clock with no `loop` returns to 0. @public */
export const fieldDefaultLoop = 3600;
