/* oxlint-disable new-cap -- TSL's node factories (`Fn`) are capitalised. */
import {
  FloatType,
  HalfFloatType,
  Matrix4,
  NearestFilter,
  NoBlending,
  NoColorSpace,
  RGBAFormat,
  RedFormat,
  RenderTarget,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  Color,
} from 'three';
import type { Camera } from 'three';
import { NodeMaterial, QuadMesh } from 'three/webgpu';
import type { Node, Renderer, UniformNode } from 'three/webgpu';
import {
  abs,
  clamp,
  dot,
  float,
  floor,
  ivec2,
  max,
  mix,
  mrt,
  normalize,
  screenCoordinate,
  select,
  sqrt,
  textureLoad,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';

/**
 * The retained field G-buffer (field render performance blueprint, section 1): one trace pass marches the field once per
 * pixel of the bounds' screen rectangle into three attachments, and every pass that shows the field reads them.
 *
 * - `t`, `r32float`: the ray distance of the hit in module millimetres along the pixel's ray.
 * - `normal`, `rgba16float`: the module-space normal, octahedral in `xy`, then roughness and metallic.
 * - `color`, `rgba8unorm`: the square root of `material(p).color` (a perceptual step for dark albedo), and the hit
 *   kind over 3 in alpha (`fieldTraceKind`: miss, surface, cap, unresolved).
 *
 * @public
 */
export const fieldTargetLayout = [
  { name: 't', format: 'r32float', bytes: 4 },
  { name: 'normal', format: 'rgba16float', bytes: 8 },
  { name: 'color', format: 'rgba8unorm', bytes: 4 },
] as const;

/** The per-side scale of the `motion` target against the drawing buffer (blueprint section 1). @public */
export const fieldMotionScale = 0.71;

/**
 * A screen rectangle in target pixels, top row first (WebGPU's framebuffer convention), as the trace pass scissors.
 *
 * @public
 */
export type FieldRectangle = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
}>;

const corner = new Vector4();

/**
 * The pixels of a `width` by `height` target that a box can cover, from its eight corners in world space: the bounding
 * rectangle of their projections, grown by one pixel and clamped to the target. A corner at or behind the eye's plane
 * (perspective) covers the whole target, so a ray from inside the box is never cut.
 *
 * @param corners - The box's eight corners in world space.
 * @param viewProjection - The camera's projection times its world-to-view matrix.
 * @param size - The target's width and height in pixels.
 * @returns The rectangle; empty (zero width or height) when the box lies off screen.
 * @public
 */
export const fieldTraceRectangle = (
  corners: readonly Vector3[],
  viewProjection: Matrix4,
  size: Readonly<{ width: number; height: number }>,
): FieldRectangle => {
  const { width, height } = size;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of corners) {
    corner.set(point.x, point.y, point.z, 1).applyMatrix4(viewProjection);
    if (!(corner.w > 1e-9)) {
      return { x: 0, y: 0, width, height };
    }
    const x = ((corner.x / corner.w) * 0.5 + 0.5) * width;
    const y = (0.5 - (corner.y / corner.w) * 0.5) * height;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const x0 = Math.min(Math.max(Math.floor(minX) - 1, 0), width);
  const y0 = Math.min(Math.max(Math.floor(minY) - 1, 0), height);
  const x1 = Math.min(Math.max(Math.ceil(maxX) + 1, 0), width);
  const y1 = Math.min(Math.max(Math.ceil(maxY) + 1, 0), height);
  return {
    x: x0,
    y: y0,
    width: Math.max(x1 - x0, 0),
    height: Math.max(y1 - y0, 0),
  };
};

/** Entries of a trace key: the camera's world and projection matrices, the target size and scale, the revision, the rectangle. */
const keyLength = 16 + 16 + 3 + 1 + 4;

/**
 * Write the trace key of one state into `key` (field render performance blueprint, P-1): equal keys trace the same rays
 * through the same field, so the second needs no trace pass.
 *
 * @param key - The key to fill, {@link createFieldTraceKey} long.
 * @param state - The camera, the target size and scale, the presenter's revision and the dirty rectangle.
 * @returns `key`.
 * @public
 */
export const writeFieldTraceKey = (
  key: Float64Array,
  state: Readonly<{
    camera: Readonly<{ matrixWorld: Matrix4; projectionMatrix: Matrix4 }>;
    width: number;
    height: number;
    scale: number;
    revision: number;
    rectangle: FieldRectangle;
  }>,
): Float64Array => {
  key.set(state.camera.matrixWorld.elements, 0);
  key.set(state.camera.projectionMatrix.elements, 16);
  key[32] = state.width;
  key[33] = state.height;
  key[34] = state.scale;
  key[35] = state.revision;
  key[36] = state.rectangle.x;
  key[37] = state.rectangle.y;
  key[38] = state.rectangle.width;
  key[39] = state.rectangle.height;
  return key;
};

/**
 * A trace key that equals no state, for a G-buffer that holds no trace yet.
 *
 * @returns The key.
 * @public
 */
export const createFieldTraceKey = (): Float64Array => new Float64Array(keyLength).fill(Number.NaN);

/**
 * Whether two trace keys are equal; a key holding `NaN` (no trace) equals none.
 *
 * @param a - One key.
 * @param b - The other.
 * @returns Whether every entry is equal.
 * @public
 */
export const isSameFieldTraceKey = (a: Float64Array, b: Float64Array): boolean => {
  for (let index = 0; index < keyLength; index++) {
    if (a[index] !== b[index]) {
      return false;
    }
  }
  return true;
};

/** A pixel's ray in module millimetres: origin, direction, far limit and pixel footprint `cone.x + cone.y * t`. */
export type FieldPixelRay = Readonly<{
  ro: Node<'vec3'>;
  rd: Node<'vec3'>;
  far: Node<'float'>;
  cone: Node<'vec2'>;
}>;

/** One G-buffer texel as the resolve reads it. */
export type FieldTargetSample = Readonly<{
  /** The integer texel. */
  texel: Node<'ivec2'>;
  /** Ray distance in module millimetres. */
  t: Node<'float'>;
  /** Module-space unit normal. */
  normal: Node<'vec3'>;
  roughness: Node<'float'>;
  metallic: Node<'float'>;
  /** Linear `material(p).color`. */
  color: Node<'vec3'>;
  /** The hit kind, `fieldTraceKind`, as a float: 0, 1, 2 or 3. */
  kind: Node<'float'>;
}>;

/** What the trace pass writes for one pixel. */
export type FieldTraceOutput = Readonly<{
  t: Node<'float'>;
  kind: Node<'float'>;
  normal: Node<'vec3'>;
  color: Node<'vec3'>;
  surface: Node<'vec2'>;
}>;

/** A frame as Three's node frame gives it to an update-before hook. */
export type FieldTraceFrame = Readonly<{
  renderer?: unknown;
  camera?: unknown;
}>;

/**
 * The trace pass and the G-buffer of one presented field. The presenter supplies the trace's fragment; the frame owns
 * the targets, the trace camera's uniforms, the key and the pass, and builds the resolve's reads.
 *
 * @public
 */
export type FieldFrame = Readonly<{
  /** The ray of a pixel centre of the trace target, from the trace camera's uniforms. */
  rayAt: (pixelCentre: Node<'vec2'>) => FieldPixelRay;
  /** The trace pass's own pixel ray, at the fragment's centre. */
  fragmentRay: () => FieldPixelRay;
  /** The G-buffer texel a world point projects to through the trace camera, and its contents. */
  sample: (world: Node<'vec3'>) => FieldTargetSample;
  /** Install the trace pass's outputs. Call once. */
  setTraceOutput: (output: FieldTraceOutput) => void;
  /**
   * Trace the field for this frame's camera unless the G-buffer holds that state already. `exact` compares the whole
   * key (the scene pass); otherwise a trace of the same revision from the same eye serves (the pick and overlay
   * passes, whose cropped projection samples the same rays), and a trace is taken only when none does.
   */
  ensure: (frame: FieldTraceFrame, exact: boolean) => void;
  /** Trace passes drawn since the frame was created. */
  traces: () => number;
  /** The rest target, for diagnostics and tests. */
  rest: RenderTarget;
  dispose: () => void;
}>;

/** What the frame reads from its presenter. */
export type FieldFrameSource = Readonly<{
  /** World to module millimetres. */
  worldToModule: UniformNode<'mat4', Matrix4>;
  /** Module millimetres to world, as a value (for the dirty rectangle). */
  moduleToWorld: () => Matrix4;
  boundsMin: UniformNode<'vec3', Vector3>;
  boundsMax: UniformNode<'vec3', Vector3>;
  /** The presenter's revision: slots, clock, section, placement, bounds, step cap and textures. */
  revision: () => number;
}>;

const createTarget = (name: string): RenderTarget => {
  const target = new RenderTarget(1, 1, {
    count: fieldTargetLayout.length,
    depthBuffer: false,
    samples: 0,
  });
  target.texture.name = name;
  const [t, normal, color] = target.textures;
  for (const [index, texture] of target.textures.entries()) {
    texture.name = fieldTargetLayout[index]!.name;
    texture.minFilter = NearestFilter;
    texture.magFilter = NearestFilter;
    texture.generateMipmaps = false;
    texture.colorSpace = NoColorSpace;
  }
  t!.type = FloatType;
  t!.format = RedFormat;
  normal!.type = HalfFloatType;
  normal!.format = RGBAFormat;
  color!.type = UnsignedByteType;
  color!.format = RGBAFormat;
  return target;
};

/** Octahedral encoding of a unit vector into [-1, 1]^2, branch-free. */
const octahedralEncode = (n: Node<'vec3'>): Node<'vec2'> => {
  const folded = n.div(abs(n.x).add(abs(n.y)).add(abs(n.z)));
  const signs = vec2(select(folded.x.greaterThanEqual(0), 1, -1), select(folded.y.greaterThanEqual(0), 1, -1));
  const lower = vec2(float(1).sub(abs(folded.y)), float(1).sub(abs(folded.x))).mul(signs);
  return mix(folded.xy, lower, select(folded.z.lessThan(0), 1, 0));
};

/** The inverse of {@link octahedralEncode}. */
const octahedralDecode = (encoded: Node<'vec2'>): Node<'vec3'> => {
  const z = float(1).sub(abs(encoded.x)).sub(abs(encoded.y));
  const fold = max(z.negate(), 0);
  const x = encoded.x.add(select(encoded.x.greaterThanEqual(0), fold.negate(), fold));
  const y = encoded.y.add(select(encoded.y.greaterThanEqual(0), fold.negate(), fold));
  return normalize(vec3(x, y, z));
};

const isRenderer = (value: unknown): value is Renderer => (value as Partial<Renderer> | undefined)?.isRenderer === true;

const isCamera = (value: unknown): value is Camera => (value as Partial<Camera> | undefined)?.isCamera === true;

const unitCorners = [0, 1].flatMap((z) => [0, 1].flatMap((y) => [0, 1].map((x) => new Vector3(x, y, z))));

/**
 * Create the trace pass and G-buffer of one presented field: two fixed-size targets, `rest` at the drawing-buffer size
 * and `motion` at {@link fieldMotionScale} per side (allocated on first use; only `rest` is drawn at scale 1), the
 * trace camera's uniforms, and the trace key.
 *
 * @param source - The presenter's placement, bounds and revision.
 * @returns The frame.
 * @public
 */
export function createFieldFrame(source: FieldFrameSource): FieldFrame {
  const rest = createTarget('TauFieldRest');
  const motion = createTarget('TauFieldMotion');
  const cameraWorld = uniform(new Matrix4());
  const inverseProjection = uniform(new Matrix4());
  const viewProjection = uniform(new Matrix4());
  const size = uniform(new Vector2(1, 1));
  // (orthographic flag, pixel span): the pixel's footprint is 2 / (P[1][1] * height), an angle for a perspective
  // camera and a length in world units for an orthographic one.
  const lens = uniform(new Vector2());

  const rayAt = (pixelCentre: Node<'vec2'>): FieldPixelRay => {
    const orthographic = lens.x;
    const ndc = vec2(pixelCentre.x.div(size.x).mul(2).sub(1), float(1).sub(pixelCentre.y.div(size.y).mul(2)));
    const viewPoint = inverseProjection.mul(vec4(ndc, 0.5, 1));
    const view = viewPoint.xyz.div(viewPoint.w);
    const { worldToModule, boundsMin, boundsMax } = source;
    const eye = worldToModule.mul(cameraWorld.mul(vec4(0, 0, 0, 1))).xyz;
    const forward = normalize(worldToModule.mul(cameraWorld.mul(vec4(0, 0, -1, 0))).xyz);
    // Perspective: from the eye along the view direction of the pixel, rotated without a subtraction near the eye.
    const perspectiveDirection = normalize(worldToModule.mul(cameraWorld.mul(vec4(view, 0))).xyz);
    // Orthographic: the pixel's point, moved along the view direction to a span before the box's centre.
    const point = worldToModule.mul(cameraWorld.mul(vec4(view, 1))).xyz;
    const span = boundsMax.sub(boundsMin).length();
    const centre = boundsMin.add(boundsMax).mul(0.5);
    const orthographicOrigin = point.add(forward.mul(dot(centre.sub(point), forward).sub(span)));
    const moduleUnitsPerWorld = worldToModule.mul(vec4(1, 0, 0, 0)).xyz.length();
    return {
      ro: mix(eye, orthographicOrigin, orthographic),
      rd: mix(perspectiveDirection, forward, orthographic),
      // A select, not a mix: a mix of 3e38 and a span loses the span.
      far: select(orthographic.greaterThan(0.5), span.mul(2), float(3e38)),
      cone: mix(vec2(0, lens.y), vec2(lens.y.mul(moduleUnitsPerWorld), 0), orthographic),
    };
  };

  const { textures } = rest;
  const sample = (world: Node<'vec3'>): FieldTargetSample => {
    const clip = viewProjection.mul(vec4(world, 1));
    const ndc = clip.xy.div(clip.w);
    const pixel = vec2(ndc.x.mul(0.5).add(0.5).mul(size.x), float(0.5).sub(ndc.y.mul(0.5)).mul(size.y));
    const texel = ivec2(clamp(floor(pixel), vec2(0, 0), size.sub(1))).toVar('tauFieldTexel');
    const t = textureLoad(textures[0], texel).x;
    const normalSurface = textureLoad(textures[1], texel);
    const colorKind = textureLoad(textures[2], texel);
    return {
      texel,
      t,
      normal: octahedralDecode(normalSurface.xy),
      roughness: normalSurface.z,
      metallic: normalSurface.w,
      color: colorKind.rgb.mul(colorKind.rgb),
      kind: colorKind.a.mul(3).round(),
    };
  };

  const quad = new QuadMesh();
  quad.name = 'TauFieldTrace';
  let traceMaterial: NodeMaterial | undefined;
  const setTraceOutput = (output: FieldTraceOutput): void => {
    const material = new NodeMaterial();
    material.name = 'TauFieldTrace';
    material.blending = NoBlending;
    material.depthTest = false;
    material.depthWrite = false;
    material.fog = false;
    material.premultipliedAlpha = false;
    material.fragmentNode = mrt({
      t: vec4(output.t, 0, 0, 1),
      normal: vec4(octahedralEncode(output.normal), output.surface),
      color: vec4(
        sqrt(clamp(output.color.x, 0, 1)),
        sqrt(clamp(output.color.y, 0, 1)),
        sqrt(clamp(output.color.z, 0, 1)),
        output.kind.div(3),
      ),
    });
    quad.material = material;
    traceMaterial = material;
  };

  const key = createFieldTraceKey();
  const next = createFieldTraceKey();
  const drawingBuffer = new Vector2();
  const viewMatrix = new Matrix4();
  const viewProjectionValue = new Matrix4();
  const worldCorners = unitCorners.map(() => new Vector3());
  // Three's `Color4` (a colour with alpha) is not exported; the renderer writes its four components into this.
  const clearColor = Object.assign(new Color(), { a: 1 }) as unknown as Parameters<Renderer['getClearColor']>[0];
  // What the G-buffer last traced: a pass whose camera has the same placement and kind of projection samples its rays
  // (a perspective camera's all pass through its eye, an orthographic camera's run along its view direction).
  let traced: { renderer: Renderer; revision: number; placement: Matrix4; orthographic: boolean } | undefined;
  let traceCount = 0;

  // Whether the traced view holds every ray of `camera`'s view: its four corner rays project inside the trace's view.
  const viewCorner = new Vector4();
  const inverseViewProjection = new Matrix4();
  const isCovered = (camera: Camera): boolean => {
    inverseViewProjection.copy(camera.projectionMatrix).invert().premultiply(camera.matrixWorld);
    for (const [x, y] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      viewCorner.set(x, y, 0.5, 1).applyMatrix4(inverseViewProjection);
      viewCorner.applyMatrix4(viewProjection.value);
      if (
        !(viewCorner.w > 0) ||
        Math.abs(viewCorner.x / viewCorner.w) > 1 + 1e-6 ||
        Math.abs(viewCorner.y / viewCorner.w) > 1 + 1e-6
      ) {
        return false;
      }
    }
    return true;
  };

  const ensure = ({ renderer, camera }: FieldTraceFrame, exact: boolean): void => {
    if (!isRenderer(renderer) || !isCamera(camera) || traceMaterial === undefined) {
      return;
    }
    const revision = source.revision();
    const orthographic = (camera as Partial<{ isOrthographicCamera: boolean }>).isOrthographicCamera === true;
    // A G-buffer lives on one renderer's device: another renderer (a capture's) traces into its own.
    const sameRenderer = traced?.renderer === renderer;
    if (
      !exact &&
      traced?.renderer === renderer &&
      traced.revision === revision &&
      traced.orthographic === orthographic &&
      traced.placement.equals(camera.matrixWorld) &&
      isCovered(camera)
    ) {
      return;
    }
    renderer.getDrawingBufferSize(drawingBuffer);
    // A pass that traces for itself (a pick before any covering scene frame) traces at its own target's size, so the
    // texel centres are its pixel centres.
    const passTarget = exact ? null : renderer.getRenderTarget();
    if (passTarget !== null) {
      drawingBuffer.set(passTarget.width, passTarget.height);
    }
    const width = Math.max(Math.floor(drawingBuffer.x), 1);
    const height = Math.max(Math.floor(drawingBuffer.y), 1);
    viewMatrix.copy(camera.matrixWorld).invert();
    viewProjectionValue.multiplyMatrices(camera.projectionMatrix, viewMatrix);
    const moduleToWorld = source.moduleToWorld();
    const min = source.boundsMin.value;
    const max = source.boundsMax.value;
    for (const [index, unit] of unitCorners.entries()) {
      worldCorners[index]!.set(
        min.x + unit.x * (max.x - min.x),
        min.y + unit.y * (max.y - min.y),
        min.z + unit.z * (max.z - min.z),
      ).applyMatrix4(moduleToWorld);
    }
    const rectangle = fieldTraceRectangle(worldCorners, viewProjectionValue, {
      width,
      height,
    });
    writeFieldTraceKey(next, {
      camera,
      width,
      height,
      scale: 1,
      revision,
      rectangle,
    });
    if (sameRenderer && isSameFieldTraceKey(next, key)) {
      return;
    }
    key.set(next);
    traced = { renderer, revision, placement: camera.matrixWorld.clone(), orthographic };

    cameraWorld.value.copy(camera.matrixWorld);
    inverseProjection.value.copy(camera.projectionMatrix).invert();
    viewProjection.value.copy(viewProjectionValue);
    size.value.set(width, height);
    lens.value.set(orthographic ? 1 : 0, 2 / (camera.projectionMatrix.elements[5] * height));
    if (rest.width !== width || rest.height !== height) {
      // The targets follow the drawing buffer, never a scale: a resize of the canvas is the only reallocation.
      rest.setSize(width, height);
      motion.setSize(
        Math.max(Math.round(width * fieldMotionScale), 1),
        Math.max(Math.round(height * fieldMotionScale), 1),
      );
    }
    // The scissor holds the bounds' rectangle (an empty one draws one pixel, so the clear still lands).
    rest.scissor.set(rectangle.x, rectangle.y, Math.max(rectangle.width, 1), Math.max(rectangle.height, 1));

    const previousTarget = renderer.getRenderTarget();
    const previousFace = renderer.getActiveCubeFace();
    const previousLevel = renderer.getActiveMipmapLevel();
    const previousMrt = renderer.getMRT();
    const previousAutoClear = renderer.autoClear;
    const previousClearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(clearColor);
    const previousScissorTest = renderer.getScissorTest();
    try {
      renderer.setRenderTarget(rest);
      renderer.setMRT(null);
      renderer.autoClear = true;
      // Cleared to kind 0, a proven miss, outside the rectangle.
      renderer.setClearColor(0x00_00_00, 0);
      renderer.setScissorTest(true);
      quad.render(renderer);
      traceCount += 1;
    } finally {
      renderer.setScissorTest(previousScissorTest);
      renderer.setClearColor(clearColor, previousClearAlpha);
      renderer.autoClear = previousAutoClear;
      renderer.setMRT(previousMrt);
      renderer.setRenderTarget(previousTarget, previousFace, previousLevel);
    }
  };

  return {
    rayAt,
    fragmentRay: () => rayAt(floor(screenCoordinate.xy).add(0.5)),
    sample,
    setTraceOutput,
    ensure,
    traces: () => traceCount,
    rest,
    dispose() {
      rest.dispose();
      motion.dispose();
      traceMaterial?.dispose();
    },
  };
}
