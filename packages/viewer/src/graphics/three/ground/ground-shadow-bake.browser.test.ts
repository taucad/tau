import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BoxGeometry, DataUtils, Group, Mesh, MeshStandardMaterial } from 'three';
import type { RenderTarget } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { createRenderer } from '#graphics/three/renderer.js';
import { groundBasis, resolveGroundFrame } from '#graphics/three/ground/ground-frame.js';
import { collectGroundCasters, mergeGroundCasters } from '#graphics/three/ground/ground-caster.js';
import { GroundShadowBaker } from '#graphics/three/ground/ground-shadow-bake.js';

/**
 * The ground shadow bake on a real GPU, on both node backends, as the viewport configures them (reversed depth on
 * WebGPU, logarithmic depth on WebGL 2): an L-shaped caster standing on the floor must shade the floor under it, most
 * under its tall arm, nothing far away, and leave a contact seam along its footprint.
 */

const setupTimeout = 120_000;

/** A tall block at +across, +along and a long low slab along -along, both standing on z = 0. */
const createCaster = (): Group => {
  const group = new Group();
  const material = new MeshStandardMaterial();
  const tall = new Mesh(new BoxGeometry(20, 20, 60), material);
  tall.position.set(20, 20, 30);
  const slab = new Mesh(new BoxGeometry(60, 20, 6), material);
  slab.position.set(0, -20, 3);
  group.add(tall, slab);
  group.updateMatrixWorld(true);
  return group;
};

/** Alpha per texel, `[row][column]`, with row 0 at `v = 0` (the `-along` edge). */
const readAlpha = async (
  renderer: WebGPURenderer,
  target: RenderTarget,
  rowZeroAtTop: boolean,
): Promise<number[][]> => {
  const { width, height } = target;
  const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
  const half = pixels instanceof Uint16Array;
  const rows: number[][] = [];
  for (let row = 0; row < height; row++) {
    const source = rowZeroAtTop ? height - 1 - row : row;
    const values: number[] = [];
    for (let column = 0; column < width; column++) {
      const raw = pixels[(source * width + column) * 4 + 3]!;
      values.push(half ? DataUtils.fromHalfFloat(raw) : raw / 255);
    }
    rows.push(values);
  }
  return rows;
};

const at = (alpha: number[][], u: number, v: number): number =>
  alpha[Math.round(v * (alpha.length - 1))]![Math.round(u * (alpha[0]!.length - 1))]!;

describe.each(['webgpu', 'webgl'] as const)('ground shadow bake on %s', (backend) => {
  let renderer: WebGPURenderer;
  const baker = new GroundShadowBaker();

  beforeAll(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    renderer = (await createRenderer('viewport', backend, { canvas, nodePipeline: true })) as unknown as WebGPURenderer;
  }, setupTimeout);

  afterAll(() => {
    baker.dispose();
    renderer.dispose();
  });

  it('should shade the floor under the caster, most under its tall arm, with a seam along its footprint', async () => {
    const caster = createCaster();
    const meshes = collectGroundCasters(caster);
    const merged = mergeGroundCasters(meshes);
    const basis = groundBasis('z');
    const frame = resolveGroundFrame({
      bounds: { min: [-30, -30, 0], max: [30, 30, 60] },
      basis,
      originLevel: 0,
      tier: 'full',
    })!;
    baker.bake(renderer, { caster: merged, frame, basis });
    const rowZeroAtTop = backend === 'webgpu';
    const area = await readAlpha(renderer, baker.targets.area, rowZeroAtTop);
    const contact = await readAlpha(renderer, baker.targets.contact!, rowZeroAtTop);
    const toUv = (x: number, side: number): number => x / side + 0.5;

    const underTall = at(area, toUv(20, frame.areaSide), toUv(20, frame.areaSide));
    const underSlab = at(area, toUv(0, frame.areaSide), toUv(-20, frame.areaSide));
    const open = at(area, toUv(-20, frame.areaSide), toUv(20, frame.areaSide));
    const far = at(area, 0.02, 0.02);
    expect(underTall).toBeGreaterThan(0.8);
    expect(underSlab).toBeGreaterThan(0.3);
    expect(underTall).toBeGreaterThan(open);
    expect(far).toBeLessThan(0.01);

    // The seam was seen from below, so `u` runs against `across`.
    const seamUv = (x: number, y: number): [number, number] => [
      0.5 - x / frame.contactSide,
      y / frame.contactSide + 0.5,
    ];
    expect(at(contact, ...seamUv(20, 20))).toBeGreaterThan(0.3);
    expect(at(contact, ...seamUv(-20, 20))).toBeLessThan(0.05);
  });
});
