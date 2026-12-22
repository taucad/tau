/**
 * The ground shadow bake, on the node renderer (WebGPU, or its WebGL 2 backend).
 *
 * An overhead area light's shadow on a plane is the sum of its samples' planar projections, so the bake draws the
 * caster once, instanced per light sample: each instance shears the caster along its sample's direction onto the floor
 * and writes a per-sample depth layer, so a texel counts each sample once however many faces cover it, and adds `1/n`.
 * A separable 9-tap Gaussian then softens it. A second pass looks up from just under the floor at the caster's lowest
 * surfaces for the contact seam. Tau Brain `research/viewer-ground-shadow-blueprint.md` (Bake).
 *
 * @module
 */

import {
  AddEquation,
  Color,
  BackSide,
  CustomBlending,
  DoubleSide,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InterpolationSamplingType,
  LessDepth,
  Mesh,
  OneFactor,
  OrthographicCamera,
  PerspectiveCamera,
  RenderTarget,
  Scene,
  UnsignedByteType,
  Vector2,
  Vector3,
  BufferAttribute,
  BufferGeometry,
} from 'three';
import type { Camera, Texture } from 'three';
import { NodeMaterial, QuadMesh } from 'three/webgpu';
import type { Node, WebGPURenderer } from 'three/webgpu';
import { Fn, attribute, dot, float, positionLocal, texture, uniform, uv, varying, vec4 } from 'three/tsl';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import type { GroundBasis, GroundFrame } from '#graphics/three/ground/ground-frame.js';
import { groundSamples } from '#graphics/three/ground/ground-frame.js';
import type { GroundCaster } from '#graphics/three/ground/ground-caster.js';

/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- TSL fluent builder is typed loosely in @types/three. */

const { ground } = viewerRenderProfile;
const kernel = [...ground.kernel, ...ground.kernel.slice(0, -1).toReversed()];

type Vector = readonly [number, number, number];
const toVector3 = (value: Vector): Vector3 => new Vector3(value[0], value[1], value[2]);

/** A separable blur pass over `source`, stepping `direction` (in uv) per tap. */
const createDirection = () => uniform(new Vector2());
type Direction = ReturnType<typeof createDirection>;

const createBlurMaterial = (source: Texture, direction: Direction): NodeMaterial => {
  const material = new NodeMaterial();
  material.name = 'TauGroundShadowBlur';
  let sum: Node<'vec4'> = vec4(0);
  for (let tap = -4; tap <= 4; tap++) {
    sum = sum.add(texture(source, uv().add(direction.mul(tap))).mul(kernel[tap + 4]!));
  }
  material.fragmentNode = sum;
  material.depthTest = false;
  material.depthWrite = false;
  return material;
};

/** One bake's render targets and passes, reused across bakes of the same size. */
type BlurChain = Readonly<{
  source: RenderTarget;
  scratch: RenderTarget;
  output: RenderTarget;
  direction: Direction;
  fromSource: NodeMaterial;
  fromScratch: NodeMaterial;
  fromOutput: NodeMaterial;
}>;

const createTarget = (
  size: number,
  type: typeof HalfFloatType | typeof UnsignedByteType,
  depth: boolean,
): RenderTarget => {
  const target = new RenderTarget(size, size, { type, depthBuffer: depth });
  target.texture.generateMipmaps = false;
  return target;
};

const createBlurChain = (size: number, type: typeof HalfFloatType | typeof UnsignedByteType): BlurChain => {
  const source = createTarget(size, type, true);
  const scratch = createTarget(size, type, false);
  const output = createTarget(size, type, false);
  const direction = createDirection();
  return {
    source,
    scratch,
    output,
    direction,
    fromSource: createBlurMaterial(source.texture, direction),
    fromScratch: createBlurMaterial(scratch.texture, direction),
    fromOutput: createBlurMaterial(output.texture, direction),
  };
};

const disposeBlurChain = (chain: BlurChain): void => {
  for (const resource of [
    chain.source,
    chain.scratch,
    chain.output,
    chain.fromSource,
    chain.fromScratch,
    chain.fromOutput,
  ]) {
    resource.dispose();
  }
};

/**
 * The baked floor textures: `area` (alpha = the area light's occlusion) and `contact` (alpha = the seam), each laid
 * out on its quad with `u` along the basis' `across` and `v` along `along`.
 *
 * @public
 */
export type GroundShadowTextures = Readonly<{ area: Texture; contact: Texture | undefined }>;

/**
 * Owns the bake's targets and materials for one canvas; {@link GroundShadowBaker.bake} redraws them for a caster.
 *
 * @public
 */
export class GroundShadowBaker {
  readonly #area = createBlurChain(ground.area.resolution, HalfFloatType);
  #contact: BlurChain | undefined;
  readonly #quad = new QuadMesh();
  readonly #camera = new OrthographicCamera();
  readonly #scene = new Scene();
  readonly #across = uniform(new Vector3(1, 0, 0));
  readonly #along = uniform(new Vector3(0, 1, 0));
  readonly #up = uniform(new Vector3(0, 0, 1));
  readonly #floor = uniform(0);
  readonly #cut = uniform(0);
  readonly #weight = uniform(1 / 64);
  readonly #reversed = uniform(0);
  readonly #contactNear = uniform(0);
  readonly #contactRange = uniform(1);
  readonly #projection: NodeMaterial;
  readonly #seam: NodeMaterial;
  #casterGeometry: InstancedBufferGeometry | undefined;
  #seamGeometry: BufferGeometry | undefined;
  /*
   * One mesh per pass for the baker's life, so every bake reuses its render object. The node renderer keeps a render
   * object, with its uniform buffers, per mesh and frees it only when the mesh's material is disposed: a mesh made per
   * bake leaked two uniform buffers and about 140 KB of heap on every bake, and a pose settles (a pause, a seek, each
   * step of a slider) bake once each.
   */
  #casterMesh: Mesh | undefined;
  #seamMesh: Mesh | undefined;

  public constructor() {
    const sample = attribute('groundSample', 'vec3') as unknown as Node<'vec3'>;
    const height = dot(positionLocal, this.#up).sub(this.#floor);
    const heightVarying = varying(height, 'vGroundHeight');
    const layer = varying(sample.z, 'vGroundLayer').setInterpolation(InterpolationSamplingType.FLAT);
    const projection = new NodeMaterial();
    projection.name = 'TauGroundShadowProjection';
    projection.positionNode = positionLocal.sub(this.#across.mul(sample.x).add(this.#along.mul(sample.y)).mul(height));
    // Each sample owns one depth layer, written in the renderer's depth convention.
    projection.depthNode = this.#reversed.greaterThan(0.5).select(float(1).sub(layer), layer);
    // A fragment shader that returns a colour ignores `maskNode` in r184, so the discard lives here.
    // oxlint-disable-next-line eslint/new-cap -- Three TSL shader-function factory.
    projection.fragmentNode = Fn(() => {
      heightVarying.lessThanEqual(this.#cut).discard();
      return vec4(0, 0, 0, this.#weight);
    })();
    projection.side = BackSide;
    projection.transparent = true;
    projection.depthTest = true;
    projection.depthWrite = true;
    projection.depthFunc = LessDepth;
    Object.assign(projection, {
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneFactor,
    });
    this.#projection = projection;

    // Distance above the camera just under the floor, 0..1 over the seam's range; the nearest surface wins ("seat").
    const seamDistance = dot(positionLocal, this.#up).sub(this.#contactNear).div(this.#contactRange);
    const seamDepth = varying(seamDistance, 'vGroundSeam');
    const seam = new NodeMaterial();
    seam.name = 'TauGroundShadowContact';
    seam.depthNode = this.#reversed.greaterThan(0.5).select(float(1).sub(seamDepth.clamp()), seamDepth.clamp());
    // oxlint-disable-next-line eslint/new-cap -- Three TSL shader-function factory.
    seam.fragmentNode = Fn(() => {
      seamDepth.greaterThan(1).or(seamDepth.lessThan(0)).discard();
      const near = float(1).sub(seamDepth).clamp();
      return vec4(0, 0, 0, near.mul(near));
    })();
    seam.side = DoubleSide;
    seam.depthTest = true;
    seam.depthWrite = true;
    seam.depthFunc = LessDepth;
    this.#seam = seam;
  }

  /**
   * Bake the area shadow and, unless the part floats clear of the floor, the contact seam.
   *
   * @param renderer - The canvas renderer. Its render target, MRT and clear state are restored.
   * @param input - The merged caster in world units, the part's ground frame and the floor basis.
   * @returns The baked textures.
   */
  public bake(
    renderer: WebGPURenderer,
    { caster, frame, basis }: Readonly<{ caster: GroundCaster; frame: GroundFrame; basis: GroundBasis }>,
  ): GroundShadowTextures {
    this.#setCaster(caster, frame);
    this.#across.value.copy(toVector3(basis.across));
    this.#along.value.copy(toVector3(basis.along));
    this.#up.value.copy(toVector3(basis.up));
    this.#floor.value = frame.floor;
    this.#cut.value = -ground.cutBelowFloor * frame.diagonal;
    this.#weight.value = 1 / frame.samples;
    this.#reversed.value = renderer.reversedDepthBuffer ? 1 : 0;

    const previousTarget = renderer.getRenderTarget();
    const previousMrt = renderer.getMRT();
    const previousAutoClear = renderer.autoClear;
    const previousClearColor = renderer.getClearColor(Object.assign(new Color(), { a: 1 }));
    const previousClearAlpha = renderer.getClearAlpha();
    try {
      renderer.setMRT(null);
      renderer.autoClear = false;
      renderer.setClearColor(0x00_00_00, 0);

      const center = new Vector3()
        .addScaledVector(toVector3(basis.across), frame.center[0])
        .addScaledVector(toVector3(basis.along), frame.center[1]);
      const floorPoint = center.clone().addScaledVector(toVector3(basis.up), frame.floor);

      this.#placeCamera({ floorPoint, basis, side: frame.areaSide, diagonal: frame.diagonal, from: 'above' });
      const mesh = this.#casterMesh!;
      this.#scene.add(mesh);
      try {
        renderer.setRenderTarget(this.#area.source);
        renderer.clear(true, true, false);
        renderer.render(this.#scene, this.#camera);
      } finally {
        this.#scene.remove(mesh);
      }
      this.#blur(renderer, this.#area, [frame.blurStep, frame.blurStep * 0.5]);

      let contact: Texture | undefined;
      if (frame.contactFade > 0.01) {
        if (this.#contact?.source.width !== frame.contactResolution) {
          if (this.#contact) {
            disposeBlurChain(this.#contact);
          }
          this.#contact = createBlurChain(frame.contactResolution, UnsignedByteType);
        }
        const nearOffset = ground.contact.nearOffset * frame.diagonal;
        this.#contactNear.value = frame.floor - nearOffset;
        this.#contactRange.value = ground.contact.range * frame.diagonal;
        this.#placeCamera({ floorPoint, basis, side: frame.contactSide, diagonal: frame.diagonal, from: 'below' });
        const seamMesh = this.#seamMesh!;
        this.#scene.add(seamMesh);
        try {
          renderer.setRenderTarget(this.#contact.source);
          renderer.clear(true, true, false);
          renderer.render(this.#scene, this.#camera);
        } finally {
          this.#scene.remove(seamMesh);
        }
        const half = frame.contactBlur / 2;
        this.#blur(renderer, this.#contact, [half, half * 0.4]);
        contact = this.#contact.output.texture;
      }
      return { area: this.#area.output.texture, contact };
    } finally {
      renderer.setRenderTarget(previousTarget);
      renderer.setMRT(previousMrt);
      renderer.autoClear = previousAutoClear;
      renderer.setClearColor(previousClearColor, previousClearAlpha);
    }
  }

  /** The targets holding the last bake's results, for readback in tests. */
  public get targets(): Readonly<{ area: RenderTarget; contact: RenderTarget | undefined }> {
    return { area: this.#area.output, contact: this.#contact?.output };
  }

  /** Release every GPU resource. */
  public dispose(): void {
    disposeBlurChain(this.#area);
    if (this.#contact) {
      disposeBlurChain(this.#contact);
    }
    this.#projection.dispose();
    this.#seam.dispose();
    this.#casterGeometry?.dispose();
    this.#seamGeometry?.dispose();
  }

  #setCaster(caster: GroundCaster, { samples, coneDegrees, hasKey }: GroundFrame): void {
    this.#casterGeometry?.dispose();
    this.#seamGeometry?.dispose();
    const position = new BufferAttribute(caster.positions, 3);
    const index = new BufferAttribute(caster.indices, 1);
    const instanced = new InstancedBufferGeometry();
    instanced.setAttribute('position', position);
    instanced.setIndex(index);
    instanced.setAttribute(
      'groundSample',
      new InstancedBufferAttribute(groundSamples(samples, coneDegrees, hasKey), 3),
    );
    instanced.instanceCount = samples;
    this.#casterGeometry = instanced;
    const plain = new BufferGeometry();
    plain.setAttribute('position', position);
    plain.setIndex(index);
    this.#seamGeometry = plain;
    // A swapped geometry rebuilds the render object's attributes and keeps its bindings.
    this.#casterMesh ??= Object.assign(new Mesh(instanced, this.#projection), { frustumCulled: false });
    this.#casterMesh.geometry = instanced;
    this.#seamMesh ??= Object.assign(new Mesh(plain, this.#seam), { frustumCulled: false });
    this.#seamMesh.geometry = plain;
  }

  /** An orthographic camera over (or under) the floor quad, `u` along `across` and `v` along `along`. */
  #placeCamera({
    floorPoint,
    basis,
    side,
    diagonal,
    from,
  }: Readonly<{
    floorPoint: Vector3;
    basis: GroundBasis;
    side: number;
    diagonal: number;
    from: 'above' | 'below';
  }>): void {
    const camera = this.#camera;
    const up = toVector3(basis.up);
    camera.left = -side / 2;
    camera.right = side / 2;
    camera.top = side / 2;
    camera.bottom = -side / 2;
    camera.up.copy(toVector3(basis.along));
    if (from === 'above') {
      camera.near = 0.01 * diagonal;
      camera.far = 6 * diagonal;
      camera.position.copy(floorPoint).addScaledVector(up, 3 * diagonal);
      camera.lookAt(floorPoint);
    } else {
      // Looking up from just under the floor mirrors `across`: the composite samples the seam with `u` flipped.
      const nearOffset = ground.contact.nearOffset * diagonal;
      camera.near = 0;
      camera.far = ground.contact.range * diagonal;
      camera.position.copy(floorPoint).addScaledVector(up, -nearOffset);
      camera.lookAt(camera.position.clone().add(up));
    }
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  #blur(renderer: WebGPURenderer, chain: BlurChain, steps: readonly number[]): void {
    let from = chain.fromSource;
    for (const step of steps) {
      chain.direction.value.set(step, 0);
      this.#quad.material = from;
      renderer.setRenderTarget(chain.scratch);
      this.#quad.render(renderer);
      chain.direction.value.set(0, step);
      this.#quad.material = chain.fromScratch;
      renderer.setRenderTarget(chain.output);
      this.#quad.render(renderer);
      from = chain.fromOutput;
    }
  }
}

/* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */

/**
 * A world point from floor coordinates.
 *
 * @param basis - The floor basis.
 * @param coordinates - The coordinates along `across` and `along`.
 * @param level - The level along `up`.
 * @returns The point.
 * @public
 */
export const groundPoint = (
  basis: GroundBasis,
  [across, along]: readonly [across: number, along: number],
  level: number,
): Vector3 =>
  new Vector3()
    .addScaledVector(toVector3(basis.across), across)
    .addScaledVector(toVector3(basis.along), along)
    .addScaledVector(toVector3(basis.up), level);

const scratchDirection = new Vector3();

/**
 * The sine of a camera's elevation above the floor plane.
 *
 * @param camera - The camera.
 * @param up - The floor's up vector.
 * @param center - The point on the floor the elevation is measured from.
 * @returns The sine, positive above the floor.
 * @public
 */
export const cameraElevationSine = (camera: Camera, up: Vector3, center: Vector3): number => {
  if (camera instanceof PerspectiveCamera) {
    const toCamera = scratchDirection.setFromMatrixPosition(camera.matrixWorld).sub(center);
    const length = toCamera.length();
    return length > 0 ? toCamera.dot(up) / length : 1;
  }
  // An orthographic camera looks along its own axis wherever it stands.
  return -camera.getWorldDirection(scratchDirection).dot(up);
};
