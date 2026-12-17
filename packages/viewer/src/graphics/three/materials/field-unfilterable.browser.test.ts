/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any -- the WebGPU backend's device is untyped. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AmbientLight,
  DirectionalLight,
  Group,
  NoColorSpace,
  NoToneMapping,
  PerspectiveCamera,
  RenderTarget,
  Scene,
  UnsignedByteType,
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createFieldProgram } from '@taucad/field-core';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
// Read as text: the spec tsconfig lists no WGSL files.
import bracketCode from '#graphics/three/fixtures/field-bracket.module.wgsl?raw';

type WebGpuRendererParameters = NonNullable<ConstructorParameters<typeof WebGPURenderer>[0]>;

// A row of RGBA8 texels must be a multiple of 256 bytes for an unpadded WebGPU readback: 64 texels.
const width = 128;
const height = 96;

/*
 * A device with no optional features, as iOS Safari's WebGPU is: no `float32-filterable`. The field's G-buffer depth
 * and its cone prepass starts are `r32float` render targets, which such a device can only bind as unfilterable
 * floats. Three bound every render target as a filterable float, so each bind group of the trace and the resolve
 * failed and the viewer drew the field's ground shadow but no field (Three's patch in tools/pnpm/patches).
 */
describe('the field presenter on a device without float32-filterable', () => {
  let renderer: WebGPURenderer;
  let presenter: FieldPresenter;
  let scene: Scene;
  let camera: PerspectiveCamera;
  let target: RenderTarget;
  const errors: string[] = [];

  beforeAll(async () => {
    // `lib.dom` here predates the WebGPU types: the adapter and device are read through the parts this row uses.
    const { gpu } = navigator as Navigator & { readonly gpu: { requestAdapter: () => Promise<any> } };
    const adapter = await gpu.requestAdapter();
    if (!adapter) {
      throw new Error('The field rows need a WebGPU adapter.');
    }
    const device: WebGpuRendererParameters['device'] = await adapter.requestDevice({ requiredFeatures: [] });
    (device as any).addEventListener('uncapturederror', (event: any) => errors.push(String(event.error.message)));
    const canvas = document.createElement('canvas');
    renderer = new WebGPURenderer({ canvas, device, alpha: true, antialias: false, samples: 0 });
    await renderer.init();
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.toneMapping = NoToneMapping;

    scene = new Scene();
    scene.add(new AmbientLight(0xff_ff_ff, 0.6));
    const light = new DirectionalLight(0xff_ff_ff, 2.5);
    light.position.set(1, -1, 1);
    scene.add(light);
    presenter = createFieldPresenter(
      createFieldProgram({
        code: bracketCode,
        entries: { field: 'm_field', material: 'm_material' },
        uniforms: [
          { name: 'm_width', type: 'f32', pointer: '/width', value: 60 },
          { name: 'm_boss_height', type: 'f32', pointer: '/boss_height', value: 12 },
          { name: 'm_hole_diameter', type: 'f32', pointer: '/hole_diameter', value: 10 },
          { name: 'm_blend', type: 'f32', pointer: '/blend', value: 4 },
        ],
        bounds: { min: [-46, -21, -9], max: [46, 21, 39], quality: 'declared' },
        // A bound turns the cone prepass on, so its r32float starts are bound too.
        distance: { quality: 'bound', stepScale: 1 },
        part: { id: 'bracket', name: 'Bracket' },
      }),
    );
    const group = new Group();
    group.scale.setScalar(0.001);
    group.add(presenter.mesh);
    scene.add(group);
    group.updateMatrixWorld(true);
    presenter.setModuleToWorld(group.matrixWorld);

    camera = new PerspectiveCamera(32, width / height, 0.01, 10);
    camera.up.set(0, 0, 1);
    camera.position.set(0.085, -0.115, 0.08);
    camera.lookAt(0, 0, 0.006);
    camera.updateMatrixWorld(true);
    target = new RenderTarget(width, height, { type: UnsignedByteType, depthBuffer: true });
    target.texture.colorSpace = NoColorSpace;
  });

  afterAll(() => {
    presenter.dispose();
    target.dispose();
    renderer.dispose();
  });

  it('should trace, cone-prepass and resolve the field with no GPU error', async () => {
    expect(renderer.hasFeature('float32-filterable')).toBe(false);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)) as Uint8Array<ArrayBuffer>;
    await (renderer.backend as any).device.queue.onSubmittedWorkDone();

    expect(errors).toEqual([]);
    expect(presenter.countTraces()).toBe(1);
    expect(presenter.countConePasses()).toBeGreaterThan(0);
    // The bracket covers a good part of the frame, lit: many covered texels and many shades.
    let covered = 0;
    const shades = new Set<number>();
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index + 3]! > 0) {
        covered += 1;
        shades.add(pixels[index]!);
      }
    }
    expect(covered).toBeGreaterThan(width * height * 0.1);
    expect(shades.size).toBeGreaterThan(16);
  });
});
