import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import type { Object3D } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { GroundShadowBaker } from '#graphics/three/ground/ground-shadow-bake.js';
import { groundBasis, resolveGroundFrame } from '#graphics/three/ground/ground-frame.js';
import { collectGroundCasters, mergeGroundCasters } from '#graphics/three/ground/ground-caster.js';

/** A renderer that records the meshes each render draws; the bake's other renderer calls are inert mocks. */
const createRecordingRenderer = () => {
  const drawn: Object3D[] = [];
  const renderer = mock<WebGPURenderer>({
    getClearColor: <T>(target: T) => target,
    getClearAlpha: () => 1,
    render: (scene: Object3D) => {
      drawn.push(...scene.children.filter((child) => child instanceof Mesh));
    },
  });
  return { renderer, drawn };
};

const createBake = () => {
  const group = new Group();
  const tall = new Mesh(new BoxGeometry(20, 20, 60), new MeshStandardMaterial());
  tall.position.set(0, 0, 30);
  group.add(tall);
  group.updateMatrixWorld(true);
  const basis = groundBasis('z');
  const frame = resolveGroundFrame({
    bounds: { min: [-10, -10, 0], max: [10, 10, 60] },
    basis,
    originLevel: 0,
    tier: 'full',
  })!;
  return { caster: mergeGroundCasters(collectGroundCasters(group)), frame, basis };
};

describe('GroundShadowBaker', () => {
  it('should release its area targets on dispose', () => {
    const baker = new GroundShadowBaker();
    const released = vi.fn();
    const { area, contact } = baker.targets;
    area.addEventListener('dispose', released);

    expect(contact).toBeUndefined();
    baker.dispose();

    expect(released).toHaveBeenCalledOnce();
  });

  it('should draw every bake with the same caster and seam meshes, so the renderer keeps one render object for each', () => {
    // The node renderer frees a mesh's render object (and its uniform buffers) only with its material: a mesh made per
    // bake leaked them on every settled pose.
    const baker = new GroundShadowBaker();
    const { renderer, drawn } = createRecordingRenderer();
    const input = createBake();

    baker.bake(renderer, input);
    const first = [...new Set(drawn)];
    drawn.length = 0;
    baker.bake(renderer, createBake());
    baker.bake(renderer, input);

    expect(first).toHaveLength(2);
    expect(new Set(drawn)).toEqual(new Set(first));
    baker.dispose();
  });
});
