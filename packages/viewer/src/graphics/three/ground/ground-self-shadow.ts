/**
 * Overhead self-shadow on the part: the floor shadow's own overhead area light, cast onto the model as well, so a tall
 * part shades the surface beside it (a terminal block on a board, a boss on a plate) with the same light, cone and
 * direction the floor shadow shows. Tau Brain `research/viewer-ground-shadow-blueprint.md` (O3: further improvements
 * of the overhead light) and `research/viewer-scene-presentation.md` (Finding 3: the camera-relative headlamp casts no
 * shadow, so this light is world-fixed and never re-bakes while orbiting).
 *
 * The bake draws the caster once per light sample into one tile of a height atlas: each sample's tile holds, for every
 * point on the floor, the highest caster surface whose ray towards that sample lands there (max blending, no depth
 * buffer). A surface point is lit by a sample when nothing on its ray towards the light stands higher than it, so the
 * lighting node projects the point along each sample onto the floor, reads that tile, and compares heights. The
 * average over samples, weighted by how much each faces the surface, is the area light's visibility; it scales the
 * material's ambient occlusion and, by a smaller share, its direct light, as the ground occlusion does.
 *
 * @module
 */

import {
  Color,
  DoubleSide,
  HalfFloatType,
  LessDepth,
  NearestFilter,
  Light,
  Mesh,
  OrthographicCamera,
  RedFormat,
  RenderTarget,
  Scene,
  Vector2,
  Vector3,
  BufferAttribute,
  BufferGeometry,
} from 'three';
import type { Texture } from 'three';
import { LightingNode, NodeMaterial } from 'three/webgpu';
import type { Node, NodeBuilder, Renderer, WebGPURenderer } from 'three/webgpu';
import {
  Fn,
  abs,
  dot,
  faceDirection,
  float,
  max,
  mix,
  normalWorld,
  positionLocal,
  positionWorld,
  select,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec4,
  varying,
} from 'three/tsl';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import type { GroundBasis, GroundFrame } from '#graphics/three/ground/ground-frame.js';
import { groundSamples } from '#graphics/three/ground/ground-frame.js';
import type { GroundCaster } from '#graphics/three/ground/ground-caster.js';
import { groundPoint } from '#graphics/three/ground/ground-shadow-bake.js';

/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- TSL fluent builder is typed loosely in @types/three. */

const { selfShadow } = viewerRenderProfile.ground;

/** The bake's tier: tile size per light sample. */
export type GroundSelfShadowTier = 'full' | 'coarse';

/** Light samples, laid out as a `columns × rows` atlas of tiles. */
const { samples } = selfShadow;
const columns = Math.ceil(Math.sqrt(samples));
const rows = Math.ceil(samples / columns);

type Vector = readonly [number, number, number];
const toVector3 = (value: Vector): Vector3 => new Vector3(value[0], value[1], value[2]);

/**
 * Where the last bake put the atlas: the uniforms the lighting node reads. Shared by the baker, which writes them, and
 * every light built over it.
 */
const vectorUniform = () => uniform(new Vector3());
const numberUniform = () => uniform(0);
const shearUniform = () => uniform(new Vector2());

type AtlasUniforms = Readonly<{
  center: ReturnType<typeof vectorUniform>;
  across: ReturnType<typeof vectorUniform>;
  along: ReturnType<typeof vectorUniform>;
  up: ReturnType<typeof vectorUniform>;
  side: ReturnType<typeof numberUniform>;
  below: ReturnType<typeof numberUniform>;
  range: ReturnType<typeof numberUniform>;
  texel: ReturnType<typeof numberUniform>;
  spread: ReturnType<typeof numberUniform>;
  shears: ReadonlyArray<ReturnType<typeof shearUniform>>;
}>;

const createAtlasUniforms = (): AtlasUniforms => ({
  center: uniform(new Vector3()),
  across: uniform(new Vector3(1, 0, 0)),
  along: uniform(new Vector3(0, 1, 0)),
  up: uniform(new Vector3(0, 0, 1)),
  side: uniform(1),
  below: uniform(0.01),
  range: uniform(1),
  texel: uniform(0.01),
  spread: uniform(0.1),
  shears: Array.from({ length: samples }, () => uniform(new Vector2())),
});

/**
 * Owns the height atlas and its bake material for one canvas; {@link GroundSelfShadowBaker.bake} redraws it.
 *
 * @public
 */
export class GroundSelfShadowBaker {
  /** The uniforms that place the atlas; the light reads them. */
  public readonly atlas: AtlasUniforms = createAtlasUniforms();
  /** Atlas reads per light sample in the lighting node: the filtered penumbra on the full tier. */
  public readonly taps: 1 | 5;
  readonly #target: RenderTarget;
  readonly #tile: number;
  readonly #camera = new OrthographicCamera();
  readonly #scene = new Scene();
  readonly #shear = uniform(new Vector2());
  readonly #floor = uniform(0);
  readonly #reversed = uniform(0);
  readonly #material: NodeMaterial;
  #geometry: BufferGeometry | undefined;

  public constructor(tier: GroundSelfShadowTier) {
    this.#tile = selfShadow.tile[tier];
    this.taps = tier === 'full' ? 5 : 1;
    this.#target = new RenderTarget(this.#tile * columns, this.#tile * rows, {
      type: HalfFloatType,
      format: RedFormat,
      depthBuffer: true,
    });
    this.#target.texture.generateMipmaps = false;
    // Interpolating heights across a silhouette invents a surface between the top and the floor that shades its own
    // edges; nearest texels keep each sample's heights exact, and the sixteen samples soften the result.
    this.#target.texture.minFilter = NearestFilter;
    this.#target.texture.magFilter = NearestFilter;
    this.#target.texture.name = 'TauGroundSelfShadowAtlas';

    const { across, along, up, center, side, below, range } = this.atlas;
    const height = dot(positionLocal, up).sub(this.#floor);
    const sheared = positionLocal.sub(across.mul(this.#shear.x).add(along.mul(this.#shear.y)).mul(height));
    const relative = sheared.sub(center);
    const floorCoordinates = varying(
      vec2(dot(relative, across), dot(relative, along)).div(side),
      'vGroundSelfShadowFloor',
    );
    const heightVarying = varying(height, 'vGroundSelfShadowHeight');
    const material = new NodeMaterial();
    material.name = 'TauGroundSelfShadowHeight';
    material.positionNode = sheared;
    // oxlint-disable-next-line eslint/new-cap -- Three TSL shader-function factory.
    material.fragmentNode = Fn(() => {
      // A sample's tile holds its own floor quad only: anything sheared past it would land in a neighbour's tile.
      max(abs(floorCoordinates.x), abs(floorCoordinates.y)).greaterThan(0.5).discard();
      // 0 is the cleared "nothing here"; every surface above `below` under the floor stores a positive height.
      return vec4(heightVarying.add(below).div(range), 0, 0, 1);
    })();
    // The highest surface wins: depth runs from 1 at the floor to 0 at the top, in the renderer's convention.
    const depth = float(1).sub(heightVarying.add(below).div(range).clamp());
    material.depthNode = this.#reversed.greaterThan(0.5).select(float(1).sub(depth), depth);
    material.side = DoubleSide;
    material.depthTest = true;
    material.depthWrite = true;
    material.depthFunc = LessDepth;
    this.#material = material;
  }

  /** The atlas texture the lighting node samples. */
  public get texture(): Texture {
    return this.#target.texture;
  }

  /** The atlas target, for readback in tests. */
  public get target(): RenderTarget {
    return this.#target;
  }

  /**
   * Bake the height atlas for a caster on its floor.
   *
   * @param renderer - The canvas renderer. Its render target, MRT and clear state are restored.
   * @param input - The caster in world units (the full-resolution surfaces, not the floor's simplified proxy), the
   *   part's ground frame and the floor basis.
   */
  public bake(
    renderer: WebGPURenderer,
    {
      caster,
      frame,
      basis,
    }: Readonly<{
      caster: GroundCaster;
      frame: GroundFrame;
      basis: GroundBasis;
    }>,
  ): void {
    this.#setCaster(caster);
    const { atlas } = this;
    const up = toVector3(basis.up);
    atlas.across.value.copy(toVector3(basis.across));
    atlas.along.value.copy(toVector3(basis.along));
    atlas.up.value.copy(up);
    const center = groundPoint(basis, frame.center, frame.floor);
    atlas.center.value.copy(center);
    // The sky over the part is wider than the floor shadow's cone: a wider cone shades the foot of a tall part more
    // and reaches further, as an overcast sky does. The quad holds every sample's projection of the part.
    const coneDegrees = Math.max(frame.coneDegrees, selfShadow.coneDegrees);
    const side = 2 * (frame.footprint + frame.height * Math.tan((coneDegrees * Math.PI) / 180)) * 1.05;
    atlas.side.value = side;
    atlas.below.value = 0.01 * frame.diagonal;
    atlas.range.value = frame.height + 0.02 * frame.diagonal;
    atlas.texel.value = side / this.#tile;
    atlas.spread.value = (selfShadow.filter * Math.tan((coneDegrees * Math.PI) / 180)) / Math.sqrt(samples);
    this.#floor.value = frame.floor;
    this.#reversed.value = renderer.reversedDepthBuffer ? 1 : 0;
    const shears = groundSamples(samples, coneDegrees);
    for (const [index, shear] of atlas.shears.entries()) {
      shear.value.set(shears[index * 3]!, shears[index * 3 + 1]!);
    }

    const previousTarget = renderer.getRenderTarget();
    const previousMrt = renderer.getMRT();
    const previousAutoClear = renderer.autoClear;
    const previousClearColor = renderer.getClearColor(Object.assign(new Color(), { a: 1 }));
    const previousClearAlpha = renderer.getClearAlpha();
    const mesh = new Mesh(this.#geometry, this.#material);
    mesh.frustumCulled = false;
    this.#scene.add(mesh);
    try {
      renderer.setMRT(null);
      renderer.autoClear = false;
      renderer.setRenderTarget(this.#target);
      renderer.setClearColor(0x00_00_00, 0);
      renderer.clear(true, true, false);
      for (let index = 0; index < samples; index++) {
        this.#shear.value.copy(atlas.shears[index]!.value);
        this.#placeCamera({ center, basis, diagonal: frame.diagonal, side, index });
        renderer.render(this.#scene, this.#camera);
      }
    } finally {
      this.#scene.remove(mesh);
      renderer.setRenderTarget(previousTarget);
      renderer.setMRT(previousMrt);
      renderer.autoClear = previousAutoClear;
      renderer.setClearColor(previousClearColor, previousClearAlpha);
    }
  }

  /** Release every GPU resource. */
  public dispose(): void {
    this.#target.dispose();
    this.#material.dispose();
    this.#geometry?.dispose();
  }

  #setCaster(caster: GroundCaster): void {
    this.#geometry?.dispose();
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(caster.positions, 3));
    geometry.setIndex(new BufferAttribute(caster.indices, 1));
    this.#geometry = geometry;
  }

  /**
   * An orthographic camera over the floor quad, `u` along `across` and `v` along `along`, widened so the quad lands in
   * the sample's tile of the atlas: tile `index` is column `index % columns`, row `⌊index / columns⌋` from the bottom.
   */
  #placeCamera({
    center,
    basis,
    diagonal,
    side,
    index,
  }: Readonly<{ center: Vector3; basis: GroundBasis; diagonal: number; side: number; index: number }>): void {
    const camera = this.#camera;
    const column = index % columns;
    const row = Math.floor(index / columns);
    camera.left = -side / 2 - column * side;
    camera.right = camera.left + columns * side;
    camera.bottom = -side / 2 - row * side;
    camera.top = camera.bottom + rows * side;
    camera.up.copy(toVector3(basis.along));
    camera.near = 0.01 * diagonal;
    camera.far = 6 * diagonal;
    camera.position.copy(center).addScaledVector(toVector3(basis.up), 3 * diagonal);
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
}

/**
 * The scene object that carries the self-shadow. `indirect` and `direct` are the shares of the visibility applied to
 * the material's ambient occlusion and to its direct light; 0 turns either off.
 *
 * @public
 */
export class GroundSelfShadowLight extends Light {
  /** The visibility's share of indirect light (ambient occlusion). */
  public readonly indirect = uniform(0);
  /** The visibility's share of direct light. */
  public readonly direct = uniform(0);
  /** The baker whose atlas this light reads. */
  public readonly baker: GroundSelfShadowBaker;

  public constructor(baker: GroundSelfShadowBaker) {
    super(0xff_ff_ff, 0);
    this.name = 'ground-self-shadow';
    this.baker = baker;
  }

  /** Turn the light's effect on at the profile's strengths for a colour scheme, or off. */
  public setActive(active: boolean, scheme: 'light' | 'dark'): void {
    const strength = selfShadow.strength[scheme];
    this.indirect.value = active ? strength.indirect : 0;
    this.direct.value = active ? strength.direct : 0;
  }
}

/**
 * The area light's visibility at the fragment, 1 where every sample reaches it. Each sample reads its tile at the
 * fragment's projection; with `taps` 5 it also reads four neighbours, spread by the distance to what occludes it, so the
 * sixteen shifted silhouettes blend into one penumbra rather than stacking as steps.
 *
 * @param atlas - The atlas uniforms.
 * @param map - The atlas texture.
 * @param taps - Reads per sample: 1, or 5 for the filtered penumbra.
 * @returns The visibility node.
 */
const visibilityNode = (atlas: AtlasUniforms, map: Texture, taps: 1 | 5): Node<'float'> => {
  const atlasTexture = texture(map);
  const normal = normalWorld.mul(faceDirection as Node<'float'>);
  // Push the receiver off its own surface so it never shadows itself where the atlas' texels straddle a slope; a wall
  // goes further, since its projection lands beside the texels of the top it stands under.
  const steep = float(1).sub(abs(dot(normal, atlas.up)));
  const offset = atlas.texel.mul(steep.mul(selfShadow.wallOffset).add(selfShadow.normalOffset));
  const point = positionWorld.add(normal.mul(offset));
  const relative = point.sub(atlas.center);
  const height = dot(relative, atlas.up);
  const across = dot(relative, atlas.across);
  const along = dot(relative, atlas.along);
  const bias = atlas.texel.mul(selfShadow.bias);
  const soft = atlas.texel.mul(selfShadow.soft);
  const inset = float(0.5 / selfShadow.tile.coarse);

  /** Whether the sample's tile holds a surface above the fragment on its ray, 0 to 1, and how far above. */
  const occlusionAt = (
    floor: Node<'vec2'>,
    column: number,
    row: number,
  ): Readonly<{ occluded: Node<'float'>; distance: Node<'float'> }> => {
    const local = floor.div(atlas.side).add(0.5);
    const inside = max(abs(local.x.sub(0.5)), abs(local.y.sub(0.5))).lessThan(0.5);
    // The atlas' tiles run up the camera's view while a render target's `v` runs down it.
    const tile = local.clamp(inset, float(1).sub(inset)).add(vec2(column, row)).div(vec2(columns, rows));
    const stored = atlasTexture.sample(vec2(tile.x, float(1).sub(tile.y))).r;
    const distance = stored.mul(atlas.range).sub(atlas.below).sub(height);
    const occluded = select(inside.and(stored.greaterThan(0)), smoothstep(bias, bias.add(soft), distance), 0);
    return { occluded, distance };
  };

  let lit: Node<'float'> = float(0);
  let weight: Node<'float'> = float(0);
  for (const [index, shear] of atlas.shears.entries()) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const floor = vec2(across.sub(shear.x.mul(height)), along.sub(shear.y.mul(height)));
    const center = occlusionAt(floor, column, row);
    let { occluded } = center;
    if (taps > 1) {
      // Neighbouring samples' silhouettes sit about `spread × distance` apart on the floor: four more reads on a cross
      // that turns from sample to sample spread each silhouette's edge over that gap, so the edges ramp rather than step.
      const radius = center.distance.max(0).mul(atlas.spread);
      const angle = index * viewerRenderProfile.ground.samples.goldenAngle;
      for (let tap = 0; tap < 4; tap++) {
        const turn = angle + (tap * Math.PI) / 2;
        const step = vec2(Math.cos(turn), Math.sin(turn)).mul(radius);
        occluded = occluded.add(occlusionAt(floor.add(step), column, row).occluded);
      }
      occluded = occluded.div(5);
    }
    const direction = atlas.across.mul(shear.x).add(atlas.along.mul(shear.y)).add(atlas.up).normalize();
    const facing = dot(normal, direction).max(0);
    lit = lit.add(facing.mul(float(1).sub(occluded)));
    weight = weight.add(facing);
  }
  return select(weight.greaterThan(1e-4), lit.div(weight.max(1e-4)), float(1));
};

/** The lighting node of {@link GroundSelfShadowLight}. */
class GroundSelfShadowNode extends LightingNode {
  readonly #light: GroundSelfShadowLight;

  public constructor(light: GroundSelfShadowLight) {
    super();
    this.#light = light;
  }

  public override setup(builder: NodeBuilder): undefined {
    const light = this.#light;
    const visibility = visibilityNode(light.baker.atlas, light.baker.texture, light.baker.taps);
    const { context } = builder as unknown as {
      context: {
        ambientOcclusion?: { mulAssign: (value: unknown) => void };
        reflectedLight?: {
          directDiffuse: { mulAssign: (value: unknown) => void };
          directSpecular: { mulAssign: (value: unknown) => void };
        };
      };
    };
    context.ambientOcclusion?.mulAssign(mix(float(1), visibility, light.indirect));
    const direct = mix(float(1), visibility, light.direct);
    context.reflectedLight?.directDiffuse.mulAssign(direct);
    context.reflectedLight?.directSpecular.mulAssign(direct);
    return undefined;
  }
}

const registered = new WeakSet<Renderer>();

/**
 * Teach a renderer's node library the self-shadow light, once.
 *
 * @param renderer - The node renderer.
 * @public
 */
export const registerGroundSelfShadow = (renderer: Renderer): void => {
  if (registered.has(renderer)) {
    return;
  }
  registered.add(renderer);
  renderer.library.addLight(
    GroundSelfShadowNode as unknown as Parameters<Renderer['library']['addLight']>[0],
    GroundSelfShadowLight as unknown as Parameters<Renderer['library']['addLight']>[1],
  );
};

/* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
