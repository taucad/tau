/**
 * The floor light pool: the light that the model's own light sources throw on the floor, drawn as one additive floor
 * quad under the "lights on" presentation. Tau Brain `research/viewer-emissive-scene-lighting.md` (C10).
 *
 * @module
 */

import {
  AddEquation,
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DoubleSide,
  Mesh,
  OneFactor,
  Vector3,
  ZeroFactor,
} from 'three';
import type { Light, Object3D } from 'three';
import { NodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn,
  abs,
  cameraPosition,
  dot,
  exp,
  float,
  max,
  mix,
  positionWorld,
  smoothstep,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import type { ViewerColorScheme } from '@taucad/types/constants/viewer-render-profile';
import type { GroundBasis, GroundFrame } from '#graphics/three/ground/ground-frame.js';
import { groundPoint } from '#graphics/three/ground/ground-shadow-bake.js';

/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- TSL fluent builder is typed loosely in @types/three. */

const { maxLights } = viewerRenderProfile.emission.lights;
const { floorPool } = viewerRenderProfile.presentations.lightsOn;
const { grazingFade } = viewerRenderProfile.ground;
const zero = new Vector3();

/**
 * One light the pool draws, in world space.
 *
 * @public
 */
export type GroundPoolLight = Readonly<{
  position: Vector3;
  /** Linear colour times intensity. */
  radiantColor: Vector3;
  /** The spot axis of a patch light; zero for a point light. */
  direction: Vector3;
}>;

/**
 * The pool quad and its inputs.
 *
 * @public
 */
export type GroundLightPool = Readonly<{
  /** The quad: add it to the overlay scene beside the ground composite. */
  mesh: Mesh;
  /** Place the quad on the floor of a baked ground frame. */
  update: (frame: GroundFrame, basis: GroundBasis) => void;
  /** The lights that reach the floor this frame (at most `viewerRenderProfile.emission.lights.maxLights`). */
  setLights: (lights: readonly GroundPoolLight[]) => void;
  /** The page's colour scheme, which sets the pool's strength. */
  setScheme: (scheme: ViewerColorScheme) => void;
  /** Fade the pool (0 hides it). */
  setFade: (fade: number) => void;
  dispose: () => void;
}>;

/**
 * A derived emitter light (named by `attachEmitterLights`) that a pool draws.
 *
 * @public
 */
export type PoolLightSource = Light & { target?: Object3D };

/**
 * Find the visible derived emitter lights under `root`. The set changes only with the model, its display or its
 * render frame, so a caller keeps it and reads placements each frame with `readPoolLights`.
 *
 * @param root - The model.
 * @returns At most `viewerRenderProfile.emission.lights.maxLights` lights.
 * @public
 */
export const findPoolLights = (root: Object3D): PoolLightSource[] => {
  const sources: PoolLightSource[] = [];
  root.traverseVisible((object) => {
    if (object.name === 'Tau emitter light' && 'isLight' in object) {
      sources.push(object as unknown as PoolLightSource);
    }
  });
  return sources.slice(0, maxLights);
};

/**
 * Read where `sources` are now, in world space: they move with the model's pose.
 *
 * @param sources - Lights from `findPoolLights`.
 * @param out - Entries to reuse, so a frame allocates nothing.
 * @returns `out`, holding one entry per source.
 * @public
 */
export const readPoolLights = (sources: readonly PoolLightSource[], out: GroundPoolLight[] = []): GroundPoolLight[] => {
  out.length = Math.min(out.length, sources.length);
  for (const [index, light] of sources.entries()) {
    out[index] ??= { position: new Vector3(), radiantColor: new Vector3(), direction: new Vector3() };
    const entry = out[index];
    light.getWorldPosition(entry.position);
    if (light.target) {
      light.target.getWorldPosition(entry.direction).sub(entry.position).normalize();
    } else {
      entry.direction.set(0, 0, 0);
    }
    entry.radiantColor.set(light.color.r, light.color.g, light.color.b).multiplyScalar(light.intensity);
  }
  return out;
};

/**
 * The derived emitter lights under `root` (named by `attachEmitterLights`), in world space.
 *
 * @param root - The model.
 * @returns The lights a pool draws.
 * @public
 */
export const collectPoolLights = (root: Object3D): GroundPoolLight[] => readPoolLights(findPoolLights(root));

/**
 * Build the floor light pool: one additive floor quad summing each light's Lambert irradiance.
 *
 * @returns The pool.
 * @public
 */
export const createGroundLightPool = (): GroundLightPool => {
  // One slot per light, unrolled: an unused slot has no colour and adds nothing.
  const slots = Array.from({ length: maxLights }, () => ({
    position: uniform(new Vector3()),
    color: uniform(new Vector3()),
    direction: uniform(new Vector3()),
    isSpot: uniform(0),
  }));
  const up = uniform(new Vector3(0, 0, 1));
  const center = uniform(new Vector3());
  const half = uniform(1);
  const exposure = uniform(floorPool.exposure);
  const strength = uniform(floorPool.strength.light);
  let scheme: ViewerColorScheme = 'light';
  const fade = uniform(0);

  const material = new NodeMaterial();
  material.name = 'TauGroundLightPool';
  // oxlint-disable-next-line eslint/new-cap -- Three TSL shader-function factory.
  material.fragmentNode = Fn(() => {
    let irradiance: Node<'vec3'> = vec3(0);
    for (const slot of slots) {
      const toLight = slot.position.sub(positionWorld);
      const distanceSquared = max(dot(toLight, toLight), 1e-8);
      const towards = toLight.normalize();
      const cosine = max(dot(towards, up), 0);
      // A patch light lights its hemisphere only, softly at its rim, as its spot's full penumbra does.
      const cone = mix(float(1), smoothstep(0, 1, max(dot(towards.negate(), slot.direction), 0)), slot.isSpot);
      irradiance = irradiance.add(slot.color.mul(cosine.mul(cone).div(distanceSquared)));
    }
    // Bounded, because the pool is added after tone mapping. It fades out well inside the quad, and as the view grazes
    // the floor, as the ground composite's floor light does, so neither the quad's edge nor a horizon shows.
    const reach = positionWorld
      .sub(center)
      .sub(up.mul(dot(positionWorld.sub(center), up)))
      .length()
      .div(half);
    const toEye = cameraPosition.sub(positionWorld).normalize();
    const grazing = smoothstep(grazingFade.light[0], grazingFade.light[1], abs(dot(toEye, up)));
    const compressed = vec3(1).sub(
      vec3(
        exp(irradiance.x.mul(exposure).negate()),
        exp(irradiance.y.mul(exposure).negate()),
        exp(irradiance.z.mul(exposure).negate()),
      ),
    );
    const pool = compressed.mul(
      strength
        .mul(fade)
        .mul(grazing)
        .mul(float(1).sub(smoothstep(0.25, 1, reach))),
    );
    return vec4(pool, 1);
  })();
  material.transparent = true;
  // Add light to the colour and leave the frame's alpha alone: adding to alpha turns the quad's square into a seam.
  material.blending = CustomBlending;
  material.blendEquation = AddEquation;
  material.blendSrc = OneFactor;
  material.blendDst = OneFactor;
  material.blendEquationAlpha = AddEquation;
  material.blendSrcAlpha = ZeroFactor;
  material.blendDstAlpha = OneFactor;
  material.depthTest = true;
  material.depthWrite = false;
  material.side = DoubleSide;
  material.toneMapped = false;

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(12), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const mesh = new Mesh(geometry, material);
  mesh.name = 'ground-light-pool';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  mesh.visible = false;

  let hasFrame = false;
  let lightCount = 0;
  const refreshVisibility = (): void => {
    mesh.visible = hasFrame && lightCount > 0 && fade.value > 0.001;
  };

  return {
    mesh,
    update(frame, basis) {
      const halfSide = floorPool.extent * frame.diagonal;
      half.value = halfSide;
      exposure.value = floorPool.exposure;
      strength.value = floorPool.strength[scheme];
      // Just above the ground composite, which sits 2e-5 diagonals above the floor.
      const level = frame.floor + 3e-5 * frame.diagonal;
      const corners = [
        [-halfSide, -halfSide],
        [halfSide, -halfSide],
        [halfSide, halfSide],
        [-halfSide, halfSide],
      ] as const;
      const position = geometry.getAttribute('position') as BufferAttribute;
      for (const [index, [u, v]] of corners.entries()) {
        const point = groundPoint(basis, [frame.center[0] + u, frame.center[1] + v], level);
        position.setXYZ(index, point.x, point.y, point.z);
      }
      position.needsUpdate = true;
      geometry.computeBoundingSphere();
      up.value.set(...basis.up);
      center.value.copy(groundPoint(basis, frame.center, frame.floor));
      hasFrame = true;
      refreshVisibility();
    },
    setLights(lights) {
      lightCount = Math.min(lights.length, maxLights);
      for (const [index, slot] of slots.entries()) {
        const light = index < lightCount ? lights[index] : undefined;
        slot.position.value.copy(light?.position ?? zero);
        slot.color.value.copy(light?.radiantColor ?? zero);
        slot.direction.value.copy(light?.direction ?? zero);
        slot.isSpot.value = light && light.direction.lengthSq() > 0 ? 1 : 0;
      }
      refreshVisibility();
    },
    setScheme(next) {
      scheme = next;
      strength.value = floorPool.strength[scheme];
    },
    setFade(next) {
      fade.value = next;
      refreshVisibility();
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
};

/* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
