/* eslint-disable @typescript-eslint/naming-convention -- WGSL slot names are snake_case. */
/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any -- the WebGPU device is untyped here. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AmbientLight,
  DataUtils,
  Group,
  Mesh,
  MeshStandardMaterial,
  NoToneMapping,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
} from 'three';
import type { RenderTarget } from 'three';
import { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { createFieldProgram } from '@taucad/field-core';
import type { FieldProgram } from '@taucad/field-core';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { fieldGroundResolution } from '#graphics/three/materials/field-ground-trace.js';
import { groundCasterBounds, mergeGroundCasters } from '#graphics/three/ground/ground-caster.js';
import type { GroundCaster } from '#graphics/three/ground/ground-caster.js';
import { FieldGroundCasters } from '#graphics/three/ground/field-ground-casters.js';
import { groundBasis, resolveGroundFrame } from '#graphics/three/ground/ground-frame.js';
import { GroundShadowBaker } from '#graphics/three/ground/ground-shadow-bake.js';

/**
 * The field's ground caster on SwiftShader WebGPU: a sphere floating above the floor casts a round shadow under it
 * through the mesh bake, the caster is traced once per change of its shape (never for a camera move, nor during a
 * drag), and a slot write creates no module, pipeline or texture.
 */

const setupTimeout = 120_000;
const basis = groundBasis('z');

/** A sphere of radius `m_radius` mm centred 40 mm above the origin, in bounds that hold every allowed radius. */
const sphereProgram = (radius: number): FieldProgram =>
  createFieldProgram({
    code: `var<private> m_radius: f32;
fn m_field(p: vec3f) -> f32 { return length(p - vec3f(0.0, 0.0, 40.0)) - m_radius; }`,
    entries: { field: 'm_field' },
    uniforms: [{ name: 'm_radius', type: 'f32', pointer: '/radius', value: radius }],
    bounds: { min: [-25, -25, 15], max: [25, 25, 65], quality: 'declared' },
    part: { id: 'ball', name: 'Ball' },
  });

type Counts = { shaderModules: number; renderPipelines: number; textures: number };

const createRenderer = async (): Promise<{ renderer: WebGPURenderer; counts: Counts; errors: string[] }> => {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 64;
  const renderer = new WebGPURenderer({ canvas, antialias: false, samples: 0, reversedDepthBuffer: true });
  await renderer.init();
  if (!(renderer.backend instanceof WebGPUBackend)) {
    throw new TypeError('The field ground trace needs the native WebGPU backend');
  }
  const { device } = renderer.backend as any;
  const counts: Counts = { shaderModules: 0, renderPipelines: 0, textures: 0 };
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (event: any) => errors.push(String(event.error.message)));
  const createTexture = device.createTexture.bind(device);
  device.createTexture = (descriptor: unknown) => {
    counts.textures++;
    return createTexture(descriptor);
  };
  const createModule = device.createShaderModule.bind(device);
  device.createShaderModule = (descriptor: unknown) => {
    counts.shaderModules++;
    return createModule(descriptor);
  };
  for (const name of ['createRenderPipeline', 'createRenderPipelineAsync'] as const) {
    const create = device[name].bind(device);
    device[name] = (descriptor: unknown) => {
      counts.renderPipelines++;
      return create(descriptor);
    };
  }
  renderer.setPixelRatio(1);
  renderer.setSize(96, 64, false);
  renderer.toneMapping = NoToneMapping;
  return { renderer, counts, errors };
};

/** Alpha per texel, `[row][column]`, row 0 at `v = 0`. WebGPU reads row 0 at the top. */
const readAlpha = async (renderer: WebGPURenderer, target: RenderTarget): Promise<number[][]> => {
  const { width, height } = target;
  const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
  const rows: number[][] = [];
  for (let row = 0; row < height; row++) {
    const source = height - 1 - row;
    const values: number[] = [];
    for (let column = 0; column < width; column++) {
      const raw = pixels[(source * width + column) * 4 + 3]!;
      values.push(pixels instanceof Uint16Array ? DataUtils.fromHalfFloat(raw) : raw / 255);
    }
    rows.push(values);
  }
  return rows;
};

describe('the field ground caster on webgpu', () => {
  let renderer: WebGPURenderer;
  let counts: Counts;
  let errors: string[];
  let presenter: FieldPresenter;
  const scene = new Scene();
  const group = new Group();
  const baker = new GroundShadowBaker();
  const camera = new PerspectiveCamera(40, 96 / 64, 0.001, 10);
  camera.up.set(0, 0, 1);

  beforeAll(async () => {
    ({ renderer, counts, errors } = await createRenderer());
    presenter = createFieldPresenter(sphereProgram(15));
    group.scale.setScalar(0.001);
    group.add(presenter.mesh);
    scene.add(group, new AmbientLight(0xff_ff_ff, 1));
    group.updateMatrixWorld(true);
    presenter.setModuleToWorld(group.matrixWorld);
  }, setupTimeout);

  afterAll(() => {
    baker.dispose();
    presenter.dispose();
    renderer.dispose();
  });

  const look = (angle: number): void => {
    camera.position.set(0.15 * Math.cos(angle), 0.15 * Math.sin(angle), 0.08);
    camera.lookAt(0, 0, 0.04);
    camera.updateMatrixWorld(true);
  };

  /** The ground shadow's schedule for this field, as the viewer's frame loop drives it. */
  const casters = new FieldGroundCasters();
  const frame = (): void => {
    renderer.render(scene, camera);
    casters.update(
      async (source) => source.trace(renderer, basis),
      () => undefined,
    );
  };
  /** Frames until the schedule's trace lands. */
  const land = async (): Promise<GroundCaster> => {
    for (let attempt = 0; attempt < 500 && !casters.takeChange(); attempt++) {
      frame();
      // oxlint-disable-next-line eslint/no-await-in-loop -- each frame waits for the readback before the next.
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
    const [caster] = casters.casters();
    if (caster === undefined) {
      throw new Error('The field cast nothing.');
    }
    return caster;
  };

  it('should trace a floating sphere into a caster that casts a round shadow under it, and none beyond', async () => {
    const caster = await presenter.ground.trace(renderer, basis);
    expect(caster).toBeDefined();
    const { min, max } = groundCasterBounds(caster!);
    // The footprint is the sphere's to within a cell (50 mm / 64), its span 25 to 55 mm up to the march's hit epsilon.
    const cell = 50 / fieldGroundResolution;
    for (const axis of [0, 1]) {
      expect(Math.abs(min[axis]! * 1000 + 15)).toBeLessThan(cell * 1.5);
      expect(Math.abs(max[axis]! * 1000 - 15)).toBeLessThan(cell * 1.5);
    }
    expect(min[2] * 1000).toBeCloseTo(25, 1);
    expect(max[2] * 1000).toBeCloseTo(55, 1);

    // The oracle: the same sphere as a fine mesh, baked in the same frame through the same path.
    const ball = new Mesh(new SphereGeometry(0.015, 128, 64), new MeshStandardMaterial());
    ball.position.set(0, 0, 0.04);
    ball.updateMatrixWorld(true);
    const mesh = mergeGroundCasters([ball]);
    const frameOfBake = resolveGroundFrame({ bounds: groundCasterBounds(mesh), basis, originLevel: 0, tier: 'full' })!;
    baker.bake(renderer, { caster: mesh, frame: frameOfBake, basis });
    const expected = await readAlpha(renderer, baker.targets.area);
    baker.bake(renderer, { caster: caster!, frame: frameOfBake, basis });
    const area = await readAlpha(renderer, baker.targets.area);
    const at = (alpha: number[][], x: number, y: number): number => {
      const u = (x - frameOfBake.center[0]) / frameOfBake.areaSide + 0.5;
      const v = (y - frameOfBake.center[1]) / frameOfBake.areaSide + 0.5;
      return alpha[Math.round(v * (alpha.length - 1))]![Math.round(u * (alpha[0]!.length - 1))]!;
    };
    // The penumbra of an area light under a ball whose angular radius (22 degrees) is under the cone's.
    expect(at(area, 0, 0)).toBeGreaterThan(0.3);
    // Round: the same shade at the same distance along both floor axes and on the diagonal.
    const side = [0, 1, 2, 3, 4].map((index) =>
      at(area, 0.01 * Math.cos((index * Math.PI) / 2.5), 0.01 * Math.sin((index * Math.PI) / 2.5)),
    );
    for (const shade of side) {
      expect(shade).toBeGreaterThan(0.1);
      expect(Math.abs(shade - side[0]!)).toBeLessThan(0.05);
    }
    // Far out, the floor is open.
    expect(at(area, 0.06, 0)).toBeLessThan(0.02);
    // Every texel within a few percent of the mesh sphere's shadow.
    let worst = 0;
    let total = 0;
    for (const [row, values] of area.entries()) {
      for (const [column, value] of values.entries()) {
        const difference = Math.abs(value - expected[row]![column]!);
        worst = Math.max(worst, difference);
        total += difference;
      }
    }
    expect(worst).toBeLessThan(0.02);
    expect(total / (area.length * area[0]!.length)).toBeLessThan(0.002);
    expect(errors).toEqual([]);
  });

  it('should trace nothing more across camera-only frames, and nothing during a drag until it stops', async () => {
    casters.reset([presenter.ground]);
    look(0);
    const first = await land();
    expect(Math.abs(groundCasterBounds(first).max[0] * 1000 - 15)).toBeLessThan((1.5 * 50) / fieldGroundResolution);
    const groundTraces = presenter.countGroundTraces();
    const sceneTraces = presenter.countTraces();

    for (let step = 1; step <= 30; step++) {
      look(step * 0.1);
      frame();
    }
    // Every camera move traced the picture again, and the ground not once.
    expect(presenter.countTraces() - sceneTraces).toBe(30);
    expect(presenter.countGroundTraces()).toBe(groundTraces);

    // A drag: a slot write every frame. The shadow keeps its caster and traces nothing until the value holds.
    for (let write = 0; write < 30; write++) {
      presenter.writeValues({ m_radius: 15 + write * 0.2 });
      frame();
    }
    expect(presenter.countGroundTraces()).toBe(groundTraces);
    expect(casters.takeChange()).toBe(false);
    const settled = await land();
    expect(presenter.countGroundTraces()).toBe(groundTraces + 1);
    // It settled on the radius where the drag stopped, 20.8 mm.
    expect(groundCasterBounds(settled).max[0] * 1000).toBeGreaterThan(20.8 - (1.5 * 50) / fieldGroundResolution);
    expect(errors).toEqual([]);
  });

  it('should create no module, pipeline or texture across slot writes and the ground traces they settle on (P-6)', async () => {
    casters.reset([presenter.ground]);
    look(0.5);
    await land();
    const before = { ...counts };
    for (let drag = 0; drag < 5; drag++) {
      for (let write = 0; write < 20; write++) {
        presenter.writeValues({ m_radius: 10 + ((drag * 20 + write) % 13) });
        frame();
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- each drag settles before the next starts.
      await land();
    }
    expect(counts).toEqual(before);
    expect(errors).toEqual([]);
  }, 120_000);
});
