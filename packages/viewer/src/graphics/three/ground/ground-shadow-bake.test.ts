import { describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import type { Color, Object3D } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { GroundShadowBaker } from '#graphics/three/ground/ground-shadow-bake.js';
import { groundBasis, resolveGroundFrame } from '#graphics/three/ground/ground-frame.js';
import { collectGroundCasters, mergeGroundCasters } from '#graphics/three/ground/ground-caster.js';

/** A renderer that records the meshes each render draws, enough of the node renderer for a bake. */
const createRecordingRenderer = () => {
  const drawn: Object3D[] = [];
  const renderer = {
    reversedDepthBuffer: false,
    autoClear: true,
    getRenderTarget: () => null,
    setRenderTarget: vi.fn(),
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Three's renderer method names.
    getMRT: () => null,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Three's renderer method names.
    setMRT: vi.fn(),
    getClearColor: (target: Color) => target,
    getClearAlpha: () => 1,
    setClearColor: vi.fn(),
    clear: vi.fn(),
    render: (scene: Object3D) => {
      drawn.push(...scene.children.filter((child) => child instanceof Mesh));
    },
  };
  return { renderer: renderer as unknown as WebGPURenderer, drawn };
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
