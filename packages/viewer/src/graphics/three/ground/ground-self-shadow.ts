/**
 * The key light: a world-fixed soft light above the part that casts the part's shadows onto itself. The rest of the
 * studio turns with the camera, so none of its lights can own a shadow that stays put while orbiting; the key takes
 * over part of the studio's light (`viewerRenderProfile.lighting.key`) and is the only light its shadow removes.
 *
 * It is a `DirectionalLight` whose colour is its intensity times its visibility, so the shadow reaches exactly the
 * light it belongs to (diffuse, specular and clearcoat alike) whatever order three builds the scene's lights in.
 *
 * Visibility comes from a height atlas baked once per geometry, never while orbiting. Each light sample over the key's
 * cone has a tile; the bake shears the caster along the sample onto the floor plane and keeps the highest surface that
 * lands on each texel. A point is lit by a sample when nothing on its ray towards the sample stands higher than it.
 * The average over samples is an area light's visibility, so penumbrae widen with the height of what casts them.
 * Tau Brain `research/viewer-board-self-shadow-visibility-audit.md`.
 *
 * @module
 */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  HalfFloatType,
  LessDepth,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  PlaneGeometry,
  RedFormat,
  RenderTarget,
  Scene,
  Vector2,
  Vector3,
} from 'three';
import type { Camera, Texture } from 'three';
import { NodeMaterial } from 'three/webgpu';
import type { Node, NodeBuilder, UniformNode, WebGPURenderer } from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  dot,
  float,
  floor,
  int,
  positionLocal,
  renderGroup,
  select,
  smoothstep,
  texture,
  uniform,
  uniformArray,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import { groundElevationFade, keyLightDirection, keyLightShears } from '#graphics/three/ground/ground-frame.js';
import type { GroundBasis, GroundFrame } from '#graphics/three/ground/ground-frame.js';
import type { StudioShare } from '#graphics/three/utils/lights.utils.js';
import { litSurface } from '#graphics/three/materials/hit-surface.node.js';
import type { GroundCaster } from '#graphics/three/ground/ground-caster.js';
import { cameraElevationSine, groundPoint } from '#graphics/three/ground/ground-shadow-bake.js';

/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- TSL fluent builder is typed loosely in @types/three. */

const { key } = viewerRenderProfile.lighting;
const { samples } = key;

/** The self-shadow's tier: atlas tile size and penumbra reads per sample. */
export type SelfShadowTier = 'full' | 'coarse';

/** Tiles in the atlas, one per light sample. */
const columns = Math.ceil(Math.sqrt(samples));
const rows = Math.ceil(samples / columns);

/** The shears of the key's samples: how far across the floor each moves per unit of height, towards the light. */
const shearVectors = keyLightShears(samples).map(([across, along]) => new Vector2(across, along));
/** How far apart neighbouring samples' silhouettes fall, per unit of height. */
const spread = (key.filter * Math.tan((key.coneDegrees * Math.PI) / 180)) / Math.sqrt(samples);

/**
 * A uniform every lit object reads. It belongs to the render, not to the object: the node renderer rebinds an object's
 * own uniforms only when the object or its material changes, so a light's would stay stale on most of the model.
 */
const shared = <T extends UniformNode<string, unknown>>(node: T): T => {
  node.setGroup(renderGroup);
  return node;
};

/** Where the last bake put the atlas: written by the bake, read by the visibility. */
const createAtlasUniforms = () => ({
  across: shared(uniform(new Vector3(1, 0, 0))),
  along: shared(uniform(new Vector3(0, 1, 0))),
  up: shared(uniform(new Vector3(0, 0, 1))),
  /** The floor's level along `up`. */
  floor: shared(uniform(0)),
  /** The corner and size, in floor coordinates, of the rectangle every tile covers. */
  corner: shared(uniform(new Vector2())),
  size: shared(uniform(new Vector2(1, 1))),
  /** Stored heights are `(height + below) / range`; 0 is a texel nothing lands on. */
  below: shared(uniform(0.01)),
  range: shared(uniform(1)),
  /** The longer side of a texel, in world units. */
  texel: shared(uniform(0.01)),
});
type AtlasUniforms = ReturnType<typeof createAtlasUniforms>;

/** The part of the key's light that reaches a surface point, 0 to 1. */
const visibilityNode = (
  { position, normal }: ReturnType<typeof litSurface>,
  { atlas, map, tier }: { atlas: AtlasUniforms; map: Texture; tier: SelfShadowTier },
): Node<'float'> => {
  const tile = key.tile[tier];
  const taps = key.taps[tier];
  const shearNodes = uniformArray(shearVectors, 'vec2');
  // oxlint-disable-next-line eslint/new-cap -- Three TSL shader-function factory.
  return Fn(() => {
    const slope = vec2(dot(normal, atlas.across), dot(normal, atlas.along)).toVar();
    const rise = dot(normal, atlas.up).toVar();
    // A curved wall's facets stand a little off the plane its smooth normal describes: lift walls clear of them.
    const point = position.add(normal.mul(atlas.texel.mul(key.wallOffset).mul(rise.abs().oneMinus()))).toVar();
    const height = dot(point, atlas.up).sub(atlas.floor).toVar();
    const plan = vec2(dot(point, atlas.across), dot(point, atlas.along)).toVar();

    /** How squarely the fragment's surface faces sample `index`; a sample behind the surface lights none of it. */
    const facingOf = (index: Node<'int'>): Node<'float'> =>
      slope
        .dot(shearNodes.element(index) as unknown as Node<'vec2'>)
        .add(rise)
        .max(0);

    /** How far the caster stands above the fragment's own surface where sample `index` reaches floor point `at`. */
    const clearance = (index: Node<'int'>, at: Node<'vec2'>, facing: Node<'float'>): Node<'float'> => {
      const cell = floor(at.sub(atlas.corner).div(atlas.size).mul(tile)).toVar();
      const inside = cell.x
        .greaterThanEqual(0)
        .and(cell.y.greaterThanEqual(0))
        .and(cell.x.lessThan(tile))
        .and(cell.y.lessThan(tile));
      const place = cell.add(0.5).div(tile).toVar();
      const slot = vec2(index.mod(columns), index.div(columns));
      const coordinates = place.add(slot).div(vec2(columns, rows));
      // The tiles run up the bake's view while a render target's `v` runs down it.
      const stored = texture(map, vec2(coordinates.x, float(1).sub(coordinates.y)), 0).r;
      // The texel holds the height at its own centre. The fragment's plane, followed there, is what a surface that
      // shades nothing would have stored, so slopes need no bias of their own.
      const drift = atlas.corner.add(place.mul(atlas.size)).sub(at);
      const own = slope.dot(drift).negate().div(facing.max(0.02)).max(0);
      const above = stored.mul(atlas.range).sub(atlas.below).sub(height).sub(own);
      return select(inside.and(stored.greaterThan(0)), above, float(-1).mul(atlas.range));
    };

    const start = atlas.texel.mul(key.bias).toVar();
    const end = start.add(atlas.texel.mul(key.soft)).toVar();
    const reach = (index: Node<'int'>): Node<'vec2'> =>
      plan.sub((shearNodes.element(index) as unknown as Node<'vec2'>).mul(height));

    // First the samples alone: how much of the key is blocked, and from how far.
    const total = float(1e-4).toVar();
    const blocked = float(0).toVar();
    const distance = float(0).toVar();
    // oxlint-disable-next-line eslint/new-cap -- Three TSL control flow.
    Loop(samples, ({ i }: { i: Node<'int'> }) => {
      const facing = facingOf(int(i)).toVar();
      total.addAssign(facing);
      const above = clearance(int(i), reach(int(i)), facing).toVar();
      const weight = smoothstep(start, end, above).mul(facing).toVar();
      blocked.addAssign(weight);
      distance.addAssign(weight.mul(above));
    });
    const lit = float(1).toVar();
    // oxlint-disable-next-line eslint/new-cap -- Three TSL control flow.
    If(blocked.greaterThan(0), () => {
      // Neighbouring samples' silhouettes sit about `spread × distance` apart. Reads on a ring that wide, turned from
      // sample to sample, blend them into one ramp; near the contact the ring keeps a texel's width, so the atlas'
      // grid never shows as steps.
      const radius = distance.div(blocked).mul(spread).max(atlas.texel.mul(0.75)).toVar();
      const shade = float(0).toVar();
      // oxlint-disable-next-line eslint/new-cap -- Three TSL control flow.
      Loop(samples, ({ i }: { i: Node<'int'> }) => {
        const at = reach(int(i)).toVar();
        const facing = facingOf(int(i)).toVar();
        for (let tap = 0; tap < taps; tap++) {
          const turn = float(i)
            .mul(viewerRenderProfile.ground.samples.goldenAngle)
            .add((tap * 2 * Math.PI) / taps);
          const step = vec2(turn.cos(), turn.sin()).mul(radius);
          shade.addAssign(smoothstep(start, end, clearance(int(i), at.add(step), facing)).mul(facing));
        }
      });
      lit.assign(shade.div(total.mul(taps)).oneMinus().clamp());
    });
    return lit;
  })();
};

type Bake = Readonly<{ caster: GroundCaster; frame: GroundFrame; basis: GroundBasis }>;

/** Draws one sample's tile: the caster sheared onto the floor, the highest surface winning the depth test. */
const createHeightMaterial = (atlas: AtlasUniforms, shear: Node<'vec2'>, reversed: Node<'float'>): NodeMaterial => {
  const height = dot(positionLocal, atlas.up).sub(atlas.floor);
  const plan = vec2(dot(positionLocal, atlas.across), dot(positionLocal, atlas.along));
  const place = plan.sub(shear.mul(height)).sub(atlas.corner).div(atlas.size);
  const stored = height.add(atlas.below).div(atlas.range);
  const material = new NodeMaterial();
  material.name = 'TauSelfShadowHeight';
  // Nearer means higher, in the renderer's depth convention.
  material.vertexNode = vec4(place.mul(2).sub(1), 0.5, 1);
  const depth = float(1).sub(varying(stored, 'vKeyShadowDepth').clamp());
  material.depthNode = reversed.greaterThan(0.5).select(float(1).sub(depth), depth);
  material.fragmentNode = vec4(varying(stored, 'vKeyShadowHeight').max(0), 0, 0, 1);
  material.side = DoubleSide;
  material.depthFunc = LessDepth;
  return material;
};

/** Copies the finished tile into its slot of the atlas. */
const createCopyMaterial = (tile: Texture, slot: Node<'vec2'>): NodeMaterial => {
  const material = new NodeMaterial();
  material.name = 'TauSelfShadowTile';
  material.vertexNode = vec4(uv().add(slot).div(vec2(columns, rows)).mul(2).sub(1), 0.5, 1);
  // A render target's `v` runs down the view it was drawn from.
  material.fragmentNode = vec4(texture(tile, vec2(uv().x, float(1).sub(uv().y)), 0).r, 0, 0, 1);
  material.side = DoubleSide;
  material.depthTest = false;
  material.depthWrite = false;
  return material;
};

const createTarget = (width: number, height: number, depthBuffer: boolean): RenderTarget =>
  new RenderTarget(width, height, {
    type: HalfFloatType,
    format: RedFormat,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    generateMipmaps: false,
    depthBuffer,
  });

/** One mesh and its scene for the light's life: the node renderer keeps a render object, with its buffers, per mesh. */
const createPass = (material: NodeMaterial, geometry: BufferGeometry): Readonly<{ mesh: Mesh; scene: Scene }> => {
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  const scene = new Scene();
  scene.add(mesh);
  return { mesh, scene };
};

/**
 * The key light of one canvas and the shadow atlas it reads.
 *
 * @public
 */
export class KeyLight {
  /** The scene light; add it to the scene. Its colour comes from the node, so `intensity` stays 0. */
  public readonly light = new DirectionalLight(0xff_ff_ff, 0);
  readonly #intensity = shared(uniform(0));
  /** 1 while the bake matches what is drawn; 0 leaves the key unshadowed. */
  readonly #shadow = shared(uniform(0));
  readonly #direction = shared(uniform(new Vector3(0, 0, 1)));
  readonly #atlas = createAtlasUniforms();
  readonly #tile: number;
  readonly #target: RenderTarget;
  // One tile at a time takes a depth buffer, so the atlas needs none.
  readonly #scratch: RenderTarget;
  readonly #camera = new OrthographicCamera();
  readonly #shear = uniform(new Vector2());
  readonly #slot = uniform(new Vector2());
  readonly #reversed = uniform(0);
  readonly #height: ReturnType<typeof createPass>;
  readonly #copy: ReturnType<typeof createPass>;
  readonly #center = new Vector3();

  public constructor(tier: SelfShadowTier) {
    this.#tile = key.tile[tier];
    this.#target = createTarget(this.#tile * columns, this.#tile * rows, false);
    this.#target.texture.name = 'TauSelfShadowAtlas';
    this.#scratch = createTarget(this.#tile, this.#tile, true);
    this.#height = createPass(createHeightMaterial(this.#atlas, this.#shear, this.#reversed), new BufferGeometry());
    this.#copy = createPass(createCopyMaterial(this.#scratch.texture, this.#slot), new PlaneGeometry());

    this.light.name = 'key';
    // oxlint-disable-next-line eslint/new-cap -- Three TSL shader-function factory.
    const visibility = Fn((builder: NodeBuilder) => {
      const surface = litSurface(builder);
      const lit = float(1).toVar();
      const facing = dot(surface.normal, this.#direction);
      // oxlint-disable-next-line eslint/new-cap -- Three TSL control flow.
      If(this.#shadow.mul(this.#intensity).greaterThan(0).and(facing.greaterThan(0)), () => {
        lit.assign(visibilityNode(surface, { atlas: this.#atlas, map: this.#target.texture, tier }));
      });
      return lit;
    })();
    // Three reads a light's `colorNode` in place of its colour and intensity.
    Object.assign(this.light, { colorNode: vec3(this.#intensity.mul(visibility)) });
  }

  /** The atlas target, for readback in tests. */
  public get target(): RenderTarget {
    return this.#target;
  }

  /**
   * Show the shadow, or leave the key unshadowed while the bake no longer matches the model that is drawn.
   *
   * @param isShown - Whether the shadow shows.
   */
  public showShadow(isShown: boolean): void {
    this.#shadow.value = isShown ? 1 : 0;
  }

  /**
   * Point the key down on the floor of `basis`.
   *
   * @param basis - The floor basis.
   */
  public aim({ across, along, up }: GroundBasis): void {
    const [towardsAcross, towardsAlong] = keyLightDirection;
    this.#direction.value
      .set(...up)
      .addScaledVector(new Vector3(...across), towardsAcross)
      .addScaledVector(new Vector3(...along), towardsAlong)
      .normalize();
    this.#atlas.up.value.set(...up);
    this.light.position.copy(this.#direction.value);
    this.light.updateMatrixWorld();
  }

  /**
   * Light the scene for a camera. The key hands its light back to the studio as the camera sinks below the floor, from
   * where only faces the key cannot reach are seen.
   *
   * @param camera - The camera that draws the scene.
   * @param level - The studio's level, 1 at its default intensities.
   * @returns The share of its light the studio keeps.
   */
  public apply(camera: Camera, level: number): StudioShare {
    const share = groundElevationFade(cameraElevationSine(camera, this.#atlas.up.value, this.#center));
    this.#intensity.value = key.intensity * share * level;
    return { headlamp: 1 - share, environment: 1 - share * (1 - key.environment) };
  }

  /**
   * Bake the shadow atlas for a caster on its floor.
   *
   * @param renderer - The canvas renderer. Its render target, MRT and clear state are restored.
   * @param input - The caster in world units, the part's ground frame and the floor basis.
   */
  public bake(renderer: WebGPURenderer, { caster, frame, basis }: Bake): void {
    if (caster.triangles > 0) {
      this.#setCaster(caster);
    }
    const atlas = this.#atlas;
    atlas.across.value.set(...basis.across);
    atlas.along.value.set(...basis.along);
    atlas.up.value.set(...basis.up);
    atlas.floor.value = frame.floor;
    atlas.below.value = 0.01 * frame.diagonal;
    atlas.range.value = frame.height + 0.02 * frame.diagonal;
    this.#center.copy(groundPoint(basis, frame.center, frame.floor));
    this.#fit(frame);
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
      renderer.setRenderTarget(this.#target);
      renderer.clear(true, false, false);
      if (caster.triangles > 0) {
        for (const [index, shear] of shearVectors.entries()) {
          this.#shear.value.copy(shear);
          this.#slot.value.set(index % columns, Math.floor(index / columns));
          renderer.setRenderTarget(this.#scratch);
          renderer.clear(true, true, false);
          renderer.render(this.#height.scene, this.#camera);
          renderer.setRenderTarget(this.#target);
          renderer.render(this.#copy.scene, this.#camera);
        }
      }
    } finally {
      renderer.setRenderTarget(previousTarget);
      renderer.setMRT(previousMrt);
      renderer.autoClear = previousAutoClear;
      renderer.setClearColor(previousClearColor, previousClearAlpha);
    }
  }

  /** Release every GPU resource. */
  public dispose(): void {
    this.#target.dispose();
    this.#scratch.dispose();
    for (const { mesh } of [this.#height, this.#copy]) {
      mesh.geometry.dispose();
      (mesh.material as NodeMaterial).dispose();
    }
    this.light.dispose();
  }

  /** Fit the tiles' rectangle to where the samples project the part: its footprint, slid away from the light. */
  #fit(frame: GroundFrame): void {
    const low = [0, 0];
    const high = [0, 0];
    for (const shear of shearVectors) {
      for (const [axis, value] of [shear.x, shear.y].entries()) {
        low[axis] = Math.min(low[axis]!, -value * frame.height);
        high[axis] = Math.max(high[axis]!, -value * frame.height);
      }
    }
    // Two texels of margin, so the rings round the outline read inside the tile.
    const margin = 1 + 4 / this.#tile;
    const sides = frame.halfExtents.map((half, axis) => (2 * half + high[axis]! - low[axis]!) * margin);
    const corner = frame.center.map((center, axis) => center + (low[axis]! + high[axis]!) / 2 - sides[axis]! / 2);
    const atlas = this.#atlas;
    atlas.size.value.set(sides[0]!, sides[1]!);
    atlas.corner.value.set(corner[0]!, corner[1]!);
    atlas.texel.value = Math.max(...sides) / this.#tile;
  }

  #setCaster(caster: GroundCaster): void {
    const { mesh } = this.#height;
    mesh.geometry.dispose();
    mesh.geometry = new BufferGeometry();
    mesh.geometry.setAttribute('position', new BufferAttribute(caster.positions, 3));
    mesh.geometry.setIndex(new BufferAttribute(caster.indices, 1));
  }
}

/* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
