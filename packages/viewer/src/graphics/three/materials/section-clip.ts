/* oxlint-disable new-cap -- three/tsl `Fn`/`If`/`Loop`/`Break` are shader graph factories */
import { namedUniformArray } from '#graphics/three/materials/named-uniform-array.js';
import { triangleWorldDerivatives } from '#graphics/three/materials/triangle-derivatives.node.js';
import { Vector2, Vector4 } from 'three';
import type { Material, Object3D, Vector3Like, WebGLProgramParametersWithUniforms, WebGLRenderer } from 'three';
import type { Node } from 'three/webgpu';
import { bool, Break, cameraWorldMatrix, float, Fn, If, Loop, positionView, uniform, vec4 } from 'three/tsl';
import { isSameSectionHalfSpace, maxSectionPieces } from '#graphics/section-cuts.js';
import type { SectionHalfSpace, SectionPiece } from '#graphics/section-cuts.js';
import type { ResolvedGraphicsBackend } from '#graphics/graphics-settings.js';

/**
 * The section clip: one viewer's removed volume, compiled into every model material once and changed only through
 * uniforms, so adding, moving or removing a cut never relinks a program or rebuilds a pipeline.
 *
 * A point is removed when some piece below the count holds it in both of its half-spaces by more than epsilon, which
 * is `isSectionRemoved` over render-space pieces. WebGL materials take a composed `onBeforeCompile`; WebGPU materials
 * take a TSL `maskNode`. Both read the same objects, written in place.
 */
type SectionClipStorage = Readonly<{
  /** `x` is the number of pieces in use; `y` the epsilon, in render units. */
  settings: Vector2;
  /** The same for {@link SectionClipStorage.open}. */
  openSettings: Vector2;
  /** The materials of parts that no cap closes, which keep what lies on a cut face ({@link setSectionOpenSurfaces}). */
  open: Set<Material>;
  /** Per piece, its first half-space as `(normal, constant)`. */
  first: readonly Vector4[];
  /** Per piece, its second half-space. A piece of one half-space repeats its first. */
  second: readonly Vector4[];
}>;

type SectionClipUniforms = Readonly<
  Record<'tauSectionClip' | 'tauSectionFirst' | 'tauSectionSecond', { value: unknown }>
>;

export type WebGlSectionClip = SectionClipStorage & Readonly<{ backend: 'webgl'; uniforms: SectionClipUniforms }>;
export type WebGpuSectionClip = SectionClipStorage & Readonly<{ backend: 'webgpu'; mask: Node<'bool'> }>;
export type SectionClip = WebGlSectionClip | WebGpuSectionClip;

const shaderCacheKey = 'tau-section-clip-v1';

const vertexDeclaration = /* glsl */ `
varying vec3 vTauSectionWorld;`;

/* After `project_vertex`: `transformed` holds morphs and skinning; batching and instancing follow as there. */
const meshWorldPosition = /* glsl */ `
vec4 tauSectionWorld = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  tauSectionWorld = batchingMatrix * tauSectionWorld;
#endif
#ifdef USE_INSTANCING
  tauSectionWorld = instanceMatrix * tauSectionWorld;
#endif
vTauSectionWorld = ( modelMatrix * tauSectionWorld ).xyz;`;

/* `LineMaterial` has no `transformed`: its vertex is a segment end, trimmed to the near plane, in view space. */
const lineWorldPosition = /* glsl */ `
vTauSectionWorld = ( inverse( viewMatrix ) * mvPosition ).xyz;`;

const fragmentDeclarations = /* glsl */ `
varying vec3 vTauSectionWorld;
uniform vec2 tauSectionClip;
uniform vec4 tauSectionFirst[ ${maxSectionPieces} ];
uniform vec4 tauSectionSecond[ ${maxSectionPieces} ];
bool tauSectionRemoved( vec3 point ) {
  for ( int i = 0; i < ${maxSectionPieces}; i ++ ) {
    if ( float( i ) >= tauSectionClip.x ) break;
    if ( dot( point, tauSectionFirst[ i ].xyz ) - tauSectionFirst[ i ].w > tauSectionClip.y &&
      dot( point, tauSectionSecond[ i ].xyz ) - tauSectionSecond[ i ].w > tauSectionClip.y ) return true;
  }
  return false;
}`;

const fragmentClip = /* glsl */ `
if ( tauSectionRemoved( vTauSectionWorld ) ) discard;`;

/** Appends `addition` after the one `anchor` chunk; a missing or repeated chunk means three changed under us. */
const appendAfterChunk = (source: string, anchor: string, addition: string): string => {
  const first = source.indexOf(anchor);
  if (first === -1 || first !== source.lastIndexOf(anchor)) {
    throw new Error(`Section clip requires exactly one ${anchor} chunk`);
  }
  const end = first + anchor.length;
  return `${source.slice(0, end)}${addition}${source.slice(end)}`;
};

/**
 * The world position comes from the view position, not `positionWorld`: three rebuilds `positionView` from clip space
 * for a material with its own `vertexNode` (Line2), whose `positionLocal` is the unit quad every segment shares.
 *
 * Retained-volume mask; optional device-pixel padding preserves an analytic outline's pixel footprint.
 * Surfaces and picking use zero padding. The outline still owns coverage and geometric depth.
 * @internal
 * @param storage - Per-owner section uniforms, updated in place.
 * @param paddingPixels - Conservative pixel footprint, zero for surfaces and picking.
 * @returns Retained-volume fragment mask.
 */
export const createSectionClipMask = (
  { settings, openSettings, open, first, second }: SectionClipStorage,
  paddingPixels = 0,
): Node<'bool'> => {
  const clip = uniform(new Vector2()).onObjectUpdate(({ material }) =>
    material !== null && open.has(material) ? openSettings : settings,
  );
  // The arrays are read by reference each frame, so writing their vectors in place is the whole update.
  const firstHalfSpaces = namedUniformArray(first as Vector4[], 'tauSectionFirst');
  const secondHalfSpaces = namedUniformArray(second as Vector4[], 'tauSectionSecond');
  return Fn(() => {
    const point = cameraWorldMatrix.mul(vec4(positionView, 1)).xyz.toVar();
    // Padding is used only by cap outlines, whose geometry has triangle normals.
    const derivatives = paddingPixels > 0 ? triangleWorldDerivatives() : undefined;
    const dx = derivatives?.dx;
    const dy = derivatives?.dy;
    const isKept = bool(true).toVar();
    Loop(maxSectionPieces, ({ i }) => {
      If(float(i).greaterThanEqual(clip.x), () => {
        Break();
      });
      const a = firstHalfSpaces.element(i);
      const b = secondHalfSpaces.element(i);
      const marginA = dx && dy ? dx.dot(a.xyz).abs().add(dy.dot(a.xyz).abs()).mul(paddingPixels).add(clip.y) : clip.y;
      const marginB = dx && dy ? dx.dot(b.xyz).abs().add(dy.dot(b.xyz).abs()).mul(paddingPixels).add(clip.y) : clip.y;
      If(point.dot(a.xyz).sub(a.w).greaterThan(marginA).and(point.dot(b.xyz).sub(b.w).greaterThan(marginB)), () => {
        isKept.assign(bool(false));
        Break();
      });
    });
    return isKept;
  })() as Node<'bool'>;
};

/** A new clip with no pieces, for one viewer. Never share it between viewers or renderers. */
export function createSectionClip(backend: 'webgl'): WebGlSectionClip;
export function createSectionClip(backend: 'webgpu'): WebGpuSectionClip;
export function createSectionClip(backend: ResolvedGraphicsBackend): SectionClip;
export function createSectionClip(backend: ResolvedGraphicsBackend): SectionClip {
  const storage: SectionClipStorage = {
    settings: new Vector2(),
    openSettings: new Vector2(),
    open: new Set(),
    first: Array.from({ length: maxSectionPieces }, () => new Vector4()),
    second: Array.from({ length: maxSectionPieces }, () => new Vector4()),
  };
  return backend === 'webgpu'
    ? { ...storage, backend, mask: createSectionClipMask(storage) }
    : {
        ...storage,
        backend,
        uniforms: {
          tauSectionClip: { value: storage.settings },
          tauSectionFirst: { value: storage.first },
          tauSectionSecond: { value: storage.second },
        },
      };
}

const clips = new WeakMap<Object3D, SectionClip>();

/** The clip of the viewer whose root scene is `scene`. */
export const getSectionClip = (scene: Object3D, backend: ResolvedGraphicsBackend): SectionClip => {
  let clip = clips.get(scene);
  if (clip?.backend !== backend) {
    clip = createSectionClip(backend);
    clips.set(scene, clip);
  }
  return clip;
};

/**
 * How far past its plane a cut reaches, as a share of the diameter of what it cuts: some units of the `f32` a fragment's
 * place is known to, and far under a pixel. A plane that lies on a face would otherwise remove it in one fragment and keep
 * it in the next. With this the face is the removed side's, and the cap closes the solid the cut keeps. Nothing would
 * take the place of a face that no cap closes, so there the cut stops as far before its plane and leaves the face.
 */
const planeReachShare = 2e-6;

/** The same of how far the model is from its file's origin, which the `f32` its corners are written in is known to. */
const originReachShare = 5e-7;

/**
 * How far past its planes a section reaches in a model: one length for its clip and for its caps, or a face the clip
 * removes is one the caps do not count.
 *
 * @param radius - The radius of the model's bounding sphere.
 * @param center - The sphere's centre, from the origin of the model's coordinates.
 * @returns The reach, in their unit.
 */
export const sectionReachOf = (radius: number, center: readonly number[]): number =>
  radius * 2 * planeReachShare + Math.hypot(...center) * originReachShare;

/**
 * Writes the pieces, in the render frame, into the clip's arrays in place: no uniform, array or program is created.
 *
 * @throws RangeError past {@link maxSectionPieces}: a piece is never dropped silently.
 */
export const writeSectionClip = (clip: SectionClip, pieces: readonly SectionPiece[], epsilon = 0): void => {
  if (pieces.length > maxSectionPieces) {
    throw new RangeError(`The section clip holds at most ${maxSectionPieces} pieces; received ${pieces.length}.`);
  }
  clip.settings.set(pieces.length, epsilon);
  clip.openSettings.set(pieces.length, Math.abs(epsilon));
  for (const [index, { halfSpaces, faces }] of pieces.entries()) {
    const [first, second = first] = halfSpaces;
    if (!first || !second) {
      throw new RangeError('A section piece needs one or two half-spaces.');
    }
    // The plane two halves of a wide cutaway share is no face: each goes on past it, or a cut that stops before its
    // planes would leave a band along it.
    const constantOf = (halfSpace: SectionHalfSpace): number =>
      faces.length === 0 || faces.some(({ plane }) => isSameSectionHalfSpace(plane, halfSpace))
        ? halfSpace.constant
        : halfSpace.constant - 2 * Math.abs(epsilon);
    clip.first[index]!.set(first.normal[0], first.normal[1], first.normal[2], constantOf(first));
    clip.second[index]!.set(second.normal[0], second.normal[1], second.normal[2], constantOf(second));
  }
};

type ClippableMaterial = Material & {
  maskNode?: Node;
  isNodeMaterial?: boolean;
  isLineMaterial?: boolean;
};

const installedClips = new WeakMap<Material, SectionClip>();

/** The settings each WebGL material reads: a uniform of its own, so it can follow {@link setSectionOpenSurfaces}. */
const webGlSettings = new WeakMap<Material, { value: Vector2 }>();

const installWebGlClip = (
  material: ClippableMaterial,
  { uniforms, settings, openSettings, open }: WebGlSectionClip,
): void => {
  const tauSectionClip = { value: open.has(material) ? openSettings : settings };
  webGlSettings.set(material, tauSectionClip);
  const previousHook = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey;
  const worldPosition = material.isLineMaterial ? lineWorldPosition : meshWorldPosition;
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer): void => {
    previousHook.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms, { tauSectionClip });
    shader.vertexShader = appendAfterChunk(
      appendAfterChunk(shader.vertexShader, '#include <clipping_planes_pars_vertex>', vertexDeclaration),
      '#include <clipping_planes_vertex>',
      worldPosition,
    );
    shader.fragmentShader = appendAfterChunk(
      appendAfterChunk(shader.fragmentShader, '#include <clipping_planes_pars_fragment>', fragmentDeclarations),
      '#include <clipping_planes_fragment>',
      fragmentClip,
    );
  };
  material.customProgramCacheKey = (): string => `${previousKey.call(material)}|${shaderCacheKey}`;
};

/**
 * Compiles the clip into `material`, once: it stays in for good, so Section on or off and any cut count reuse one
 * program. Chains any existing hook or mask. Idempotent for the same clip.
 *
 * @throws Error when the material already carries another viewer's clip (materials are per viewer).
 */
export const installSectionClip = (material: Material, clip: SectionClip): void => {
  const installed = installedClips.get(material);
  if (installed === clip) {
    return;
  }
  if (installed) {
    throw new Error('A material takes the section clip of one viewer only.');
  }
  installedClips.set(material, clip);
  const target = material as ClippableMaterial;
  if (clip.backend === 'webgpu') {
    // A node material's own mask defaults to null.
    const own = target.maskNode;
    target.maskNode = own ? (own as Node<'bool'>).and(clip.mask) : clip.mask;
  } else {
    installWebGlClip(target, clip);
  }
  material.needsUpdate = true;
};

/**
 * Says which materials show parts that no cap closes: open ones, and those whose census is not in. What of them lies on a
 * cut face is kept; anything else there is removed for its cap. It writes uniforms and compiles nothing.
 *
 * @param clip - The clip.
 * @param materials - The materials, in place of the last ones.
 */
export const setSectionOpenSurfaces = (clip: SectionClip, materials: readonly Material[]): void => {
  const before = [...clip.open];
  clip.open.clear();
  for (const material of materials) {
    clip.open.add(material);
  }
  for (const material of [...before, ...clip.open]) {
    const held = webGlSettings.get(material);
    if (held !== undefined) {
      held.value = clip.open.has(material) ? clip.openSettings : clip.settings;
    }
  }
};

/** Whether `material` carries a section clip: a surface that draws a variant of it is cut as it is. */
export const hasSectionClip = (material: Material): boolean => installedClips.has(material);

/**
 * What the clip removes of a segment, as shares of its length: spans in order, none over another.
 *
 * @param clip - The clip.
 * @param from - The segment's start, in the render frame.
 * @param to - Its end.
 * @param material - What draws the segment, which can be a part's that no cap closes ({@link setSectionOpenSurfaces}).
 * @returns The spans, each with its two ends; they run past 0 and 1 where the clip goes on past the segment.
 */
export const removedSectionSpans = (
  clip: SectionClip,
  from: Vector3Like,
  to: Vector3Like,
  material?: Material,
): ReadonlyArray<readonly [number, number]> => {
  const { first, second } = clip;
  const settings = material !== undefined && clip.open.has(material) ? clip.openSettings : clip.settings;
  const beyond = (halfSpace: Vector4, { x, y, z }: Vector3Like): number =>
    x * halfSpace.x + y * halfSpace.y + z * halfSpace.z - halfSpace.w - settings.y;
  const spans: Array<[number, number]> = [];
  for (let piece = 0; piece < settings.x; piece++) {
    let [low, high] = [-Infinity, Infinity];
    for (const halfSpace of [first[piece]!, second[piece]!]) {
      const [start, end] = [beyond(halfSpace, from), beyond(halfSpace, to)];
      const cross = start / (start - end);
      if (start === end) {
        [low, high] = start > 0 ? [low, high] : [0, 0];
      } else if (end > start) {
        low = Math.max(low, cross);
      } else {
        high = Math.min(high, cross);
      }
    }
    if (low < high && low < 1 && high > 0) {
      spans.push([low, high]);
    }
  }
  const merged: Array<[number, number]> = [];
  for (const [low, high] of spans.sort(([a], [b]) => a - b)) {
    const last = merged.at(-1);
    if (last !== undefined && low <= last[1]) {
      last[1] = Math.max(last[1], high);
    } else {
      merged.push([low, high]);
    }
  }
  return merged;
};

/** Gives a replacement material the clip its predecessor carried, if any. */
export const transferSectionClip = (from: Material, to: Material): void => {
  const clip = installedClips.get(from);
  if (clip) {
    if (clip.open.has(from)) {
      clip.open.add(to);
    }
    installSectionClip(to, clip);
  }
};
