/**
 * Ground occlusion on the part ("gao"): surfaces darken a little where they come close to the floor, most where they
 * face it, so the part reads as standing on the ground its shadow draws. It is a scene light whose lighting node scales
 * the material's ambient occlusion (indirect light in full) and the direct light gathered before it (60%), so every lit
 * surface material picks it up without being rebuilt by hand. Tau Brain `research/viewer-ground-shadow-blueprint.md`
 * (Finding 7, rank 1).
 *
 * @module
 */

import { Light, Vector3 } from 'three';
import { LightingNode } from 'three/webgpu';
import type { Node, NodeBuilder, Renderer } from 'three/webgpu';
import { dot, exp, faceDirection, float, mix, normalWorld, positionWorld, uniform } from 'three/tsl';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';

/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- TSL fluent builder is typed loosely in @types/three. */

const { occlusion } = viewerRenderProfile.ground;
/** The share of direct light the occlusion keeps from scaling: direct light is dimmed by 60% of the occlusion. */
const directShare = 0.6;

/**
 * The scene object that carries ground occlusion. Its uniforms place the floor; `strength` 0 turns it off.
 *
 * @public
 */
export class GroundOcclusionLight extends Light {
  /** The world up vector. */
  public readonly up_ = uniform(new Vector3(0, 0, 1));
  /** The floor's level along up. */
  public readonly floor = uniform(0);
  /** The falloff length in world units. */
  public readonly falloff = uniform(1);
  /** The occlusion at the floor for a downward face; 0 turns it off. */
  public readonly strength = uniform(0);
  /**
   * The share of the occlusion an upward face takes. The profile's share stands in for the sky the part hides from the
   * floor around it; where the overhead self-shadow measures that sky, an upward face takes none, so a thin part (a
   * board) is not dimmed evenly all over.
   */
  public readonly upward = uniform(occlusion.upward as number);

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
    const height = dot(positionWorld, light.up_).sub(light.floor).max(0);
    const near = exp(height.div(light.falloff).negate());
    const facing = normalWorld.mul(faceDirection as Node<'float'>);
    const downward = float(0.5).sub(dot(facing, light.up_).mul(0.5)).clamp();
    const factor = float(1).sub(light.strength.mul(near).mul(mix(light.upward, float(1), downward)));
    const { context } = builder as unknown as {
      context: {
        ambientOcclusion?: { mulAssign: (value: unknown) => void };
        reflectedLight?: {
          directDiffuse: { mulAssign: (value: unknown) => void };
          directSpecular: { mulAssign: (value: unknown) => void };
        };
      };
    };
    context.ambientOcclusion?.mulAssign(factor);
    const direct = mix(float(1), factor, directShare);
    context.reflectedLight?.directDiffuse.mulAssign(direct);
    context.reflectedLight?.directSpecular.mulAssign(direct);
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
