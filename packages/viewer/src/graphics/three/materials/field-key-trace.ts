/* oxlint-disable new-cap -- TSL's node factories are capitalised. */
import { LessDepth, NoBlending, Vector3 } from 'three';
import type { Matrix4 } from 'three';
import { NodeMaterial, QuadMesh } from 'three/webgpu';
import type { Node, Renderer } from 'three/webgpu';
import { float, floor, screenCoordinate, step, uniform, vec2, vec4 } from 'three/tsl';
import type { KeyTile } from '#graphics/three/ground/ground-caster.js';
import type { GroundBounds } from '#graphics/three/ground/ground-frame.js';
import type { FieldPixelRay } from '#graphics/three/materials/field-frame.js';
import type { FieldGroundSource } from '#graphics/three/materials/field-ground-trace.js';

/**
 * One presented field's surface in the key light's height atlas.
 *
 * @public
 */
export type FieldKeyTrace = Readonly<{
  /** March the field into a tile of the atlas: the renderer's current target, against its depth. */
  draw: (renderer: Renderer, tile: KeyTile) => void;
  /** The declared bounds in world units. */
  bounds: () => GroundBounds;
  dispose: () => void;
}>;

/** The world bounds of a field's declared box. */
const worldBounds = (moduleToWorld: Matrix4, min: Vector3, max: Vector3): GroundBounds => {
  const low = new Vector3(Infinity, Infinity, Infinity);
  const high = new Vector3(-Infinity, -Infinity, -Infinity);
  const corner = new Vector3();
  for (let index = 0; index < 8; index++) {
    corner
      .set(index % 2 ? max.x : min.x, Math.floor(index / 2) % 2 ? max.y : min.y, index >= 4 ? max.z : min.z)
      .applyMatrix4(moduleToWorld);
    low.min(corner);
    high.max(corner);
  }
  return { min: low.toArray(), max: high.toArray() };
};

/**
 * Create the pass that marches a field along the key light's samples. A texel's ray is the one its height stands for:
 * it comes down towards the floor point under the texel, along the sample's shear, and the first surface it meets is the
 * highest one there. `build` is the presenter's own `tau_trace` call, so the atlas holds the surface the picture shows.
 *
 * @param source - The presenter's placement and bounds.
 * @param build - The trace call for one ray, in module millimetres, returning `(t, kind, …)`.
 * @returns The pass. Its pipeline is built on the first draw.
 * @public
 */
export function createFieldKeyTrace(
  source: FieldGroundSource,
  build: (ray: FieldPixelRay) => Node<'vec4'>,
): FieldKeyTrace {
  // The ray of texel (0, 0), the top row's first, and the step to the next column and row; all in module millimetres.
  const origin = uniform(new Vector3());
  const stepColumn = uniform(new Vector3());
  const stepRow = uniform(new Vector3());
  const direction = uniform(new Vector3(0, 0, -1));
  const far = uniform(1);
  const footprint = uniform(1);
  /** The stored height where the ray starts, and how much of it one millimetre along the ray loses. */
  const storedTop = uniform(1);
  const storedStep = uniform(1);
  const reversed = uniform(0);
  const texel = floor(screenCoordinate.xy);
  const hit = build({
    ro: origin.add(stepColumn.mul(texel.x)).add(stepRow.mul(texel.y)) as unknown as Node<'vec3'>,
    rd: direction as unknown as Node<'vec3'>,
    far: far as unknown as Node<'float'>,
    // An orthographic pixel: the texel's width at every distance.
    cone: vec2(footprint, float(0)),
  }).toVar('tauKeyHit');
  // A miss (kind 0) stores 0, whose depth is the cleared one, so it draws nothing.
  const stored = storedTop.sub(hit.x.mul(storedStep)).max(0).mul(step(0.5, hit.y)).toVar('tauKeyStored');
  const depth = float(1).sub(stored.clamp());
  const material = new NodeMaterial();
  material.name = 'TauFieldKeyHeight';
  material.blending = NoBlending;
  material.depthTest = true;
  material.depthWrite = true;
  material.depthFunc = LessDepth;
  material.fog = false;
  material.depthNode = reversed.greaterThan(0.5).select(float(1).sub(depth), depth);
  material.fragmentNode = vec4(stored, 0, 0, 1);
  const quad = new QuadMesh(material);
  quad.name = 'TauFieldKeyHeight';

  const bounds = (): GroundBounds =>
    worldBounds(source.moduleToWorld(), source.boundsMin.value, source.boundsMax.value);

  return {
    bounds,
    draw(renderer, { basis, shear, corner, size, texels, floor: level, below, range }) {
      const across = new Vector3(...basis.across);
      const along = new Vector3(...basis.along);
      const up = new Vector3(...basis.up);
      const worldToModule = source.moduleToWorld().clone().invert();
      // A similarity: one world unit along any direction is this many module millimetres.
      const scale = worldToModule.getMaxScaleOnAxis();
      const { min, max } = bounds();
      const heights = [min, max].map((point) => new Vector3(...point).dot(up) - level);
      // The rays start a little above the bounds and end a little under them; the trace clips them to the bounds.
      const pad = 0.01 * (heights[1]! - heights[0]!) + 1e-3 * Math.max(...size);
      const top = heights[1]! + pad;
      const drop = top - heights[0]! + pad;
      const cell = [size[0] / texels, size[1] / texels] as const;
      const towards = up.clone().addScaledVector(across, shear[0]).addScaledVector(along, shear[1]);
      origin.value
        .set(0, 0, 0)
        .addScaledVector(across, corner[0] + cell[0] / 2)
        // The tile's rows run up the bake's view; the target's first row is the top one.
        .addScaledVector(along, corner[1] + size[1] - cell[1] / 2)
        .addScaledVector(up, level)
        .addScaledVector(towards, top)
        .applyMatrix4(worldToModule);
      stepColumn.value
        .copy(across)
        .transformDirection(worldToModule)
        .multiplyScalar(cell[0] * scale);
      stepRow.value
        .copy(along)
        .transformDirection(worldToModule)
        .multiplyScalar(-cell[1] * scale);
      const slant = towards.length();
      direction.value.copy(towards).negate().transformDirection(worldToModule);
      far.value = drop * slant * scale;
      footprint.value = Math.max(...cell) * scale;
      storedTop.value = (top + below) / range;
      storedStep.value = 1 / (slant * scale * range);
      reversed.value = renderer.reversedDepthBuffer ? 1 : 0;
      quad.render(renderer);
    },
    dispose() {
      material.dispose();
    },
  };
}
