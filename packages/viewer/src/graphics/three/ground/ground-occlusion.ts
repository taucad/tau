/**
 * Ground occlusion on the part ("gao"): surfaces darken a little where they come close to the floor, most where they
 * face it, so the part reads as standing on the ground its shadow draws. It is a scene light whose lighting node scales
 * the material's ambient occlusion, so every lit surface material picks it up without being rebuilt by hand. Direct light
 * is left alone: three builds light nodes in the order the lights were made, so a node here sees an arbitrary part of
 * it, and the key light carries its own shadow. Tau Brain `research/viewer-ground-shadow-blueprint.md`
 * (Finding 7, rank 1).
 *
 * @module
 */

import { Light, Vector3 } from 'three';
import { LightingNode } from 'three/webgpu';
import type { NodeBuilder, Renderer } from 'three/webgpu';
import { dot, exp, float, mix, renderGroup, uniform } from 'three/tsl';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import { litSurface } from '#graphics/three/materials/hit-surface.node.js';

/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- TSL fluent builder is typed loosely in @types/three. */

const { occlusion } = viewerRenderProfile.ground;

/**
 * The scene object that carries ground occlusion. Its uniforms place the floor; `strength` 0 turns it off. They belong to
 * the render, since the node renderer rebinds an unchanged object's own uniforms only when the object changes.
 *
 * @public
 */
export class GroundOcclusionLight extends Light {
  /** The world up vector. */
  public readonly up_ = uniform(new Vector3(0, 0, 1)).setGroup(renderGroup);
  /** The floor's level along up. */
  public readonly floor = uniform(0).setGroup(renderGroup);
  /** The falloff length in world units. */
  public readonly falloff = uniform(1).setGroup(renderGroup);
  /** The occlusion at the floor for a downward face; 0 turns it off. */
  public readonly strength = uniform(0).setGroup(renderGroup);

  public constructor() {
    super(0xff_ff_ff, 0);
    this.name = 'ground-occlusion';
  }
}

/** The lighting node of {@link GroundOcclusionLight}. */
class GroundOcclusionNode extends LightingNode {
  readonly #light: GroundOcclusionLight;

  public constructor(light: GroundOcclusionLight) {
    super();
    this.#light = light;
  }

  public override setup(builder: NodeBuilder): undefined {
    const light = this.#light;
    const { position, normal } = litSurface(builder);
    const height = dot(position, light.up_).sub(light.floor).max(0);
    const near = exp(height.div(light.falloff).negate());
    const downward = float(0.5).sub(dot(normal, light.up_).mul(0.5)).clamp();
    const factor = float(1).sub(light.strength.mul(near).mul(mix(float(occlusion.upward), float(1), downward)));
    const { context } = builder as unknown as {
      context: {
        ambientOcclusion?: { mulAssign: (value: unknown) => void };
      };
    };
    context.ambientOcclusion?.mulAssign(factor);
    return undefined;
  }
}

const registered = new WeakSet<Renderer>();

/**
 * Teach a renderer's node library the ground occlusion light, once.
 *
 * @param renderer - The node renderer.
 * @public
 */
export const registerGroundOcclusion = (renderer: Renderer): void => {
  if (registered.has(renderer)) {
    return;
  }
  registered.add(renderer);
  renderer.library.addLight(
    GroundOcclusionNode as unknown as Parameters<Renderer['library']['addLight']>[0],
    GroundOcclusionLight as unknown as Parameters<Renderer['library']['addLight']>[1],
  );
};

/* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
