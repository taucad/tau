/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any -- the WebGPU backend's device is untyped. */
/* eslint-disable @typescript-eslint/naming-convention -- WGSL slot names are snake_case. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Group, NoColorSpace, NoToneMapping, PerspectiveCamera, RenderTarget, Scene, UnsignedByteType } from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createFieldProgram } from '@taucad/field-core';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';

/*
 * The cone prepass on a target smaller than one tile, through the whole presenter (trace, cone prepass, resolve), as
 * the viewer draws it. field-cone.browser.test.ts holds the same case against the oracle walk on the trace source
 * alone; this row proves the presenter's own tile extent and target size reach the prepass. The reviewed case of
 * #3809: a one-pixel target at 60 degrees, the eye inside the bounds, 10 mm from a 0.1 mm ball. An unclipped 16-pixel
 * tile proved a start past the ball, so the pixel drew nothing. The larger targets use a 4 mm ball, as that file does,
 * so the centre pixel's ray meets it on even sizes too.
 */
describe('the field presenter on a target smaller than a cone tile', () => {
  let renderer: WebGPURenderer;
  let presenter: FieldPresenter;
  let scene: Scene;
  let group: Group;
  const errors: string[] = [];

  beforeAll(async () => {
    // `lib.dom` here predates the WebGPU types: the adapter and device are read through the parts this row uses.
    const { gpu } = navigator as Navigator & {
      readonly gpu: { requestAdapter: () => Promise<any> };
    };
    const adapter = await gpu.requestAdapter();
    if (!adapter) {
      throw new Error('The field rows need a WebGPU adapter.');
    }
    const device = await adapter.requestDevice();
    device.addEventListener('uncapturederror', (event: any) => errors.push(String(event.error.message)));
    renderer = new WebGPURenderer({
      canvas: document.createElement('canvas'),
      device,
      antialias: false,
      samples: 0,
    });
    await renderer.init();
    renderer.setPixelRatio(1);
    renderer.toneMapping = NoToneMapping;

    scene = new Scene();
    presenter = createFieldPresenter(
      createFieldProgram({
        code: 'var<private> m_radius: f32;\nfn m_field(p: vec3f) -> f32 { return length(p - vec3f(0.0, 0.0, -10.0)) - m_radius; }',
        entries: { field: 'm_field' },
        uniforms: [{ name: 'm_radius', type: 'f32', pointer: '/radius', value: 0.1 }],
        bounds: {
          min: [-30, -30, -30],
          max: [30, 30, 30],
          quality: 'declared',
        },
        // A bound turns the cone prepass on.
        distance: { quality: 'bound', stepScale: 1 },
        part: { id: 'ball', name: 'Ball' },
      }),
    );
    group = new Group();
    group.scale.setScalar(0.001);
    group.add(presenter.mesh);
    scene.add(group);
    group.updateMatrixWorld(true);
    presenter.setModuleToWorld(group.matrixWorld);
  });

  afterAll(() => {
    presenter.dispose();
    renderer.dispose();
  });

  /** One frame: the ball's radius in millimetres, the target in pixels and the vertical field of view. */
  type Frame = Readonly<{
    radius: number;
    width: number;
    height: number;
    degrees: number;
  }>;

  /** Draw one frame and read every pixel's alpha, row by row (a 1x1 read needs no row padding). */
  const draw = async ({ radius, width, height, degrees }: Frame): Promise<number[]> => {
    presenter.writeValues({ m_radius: radius });
    renderer.setSize(width, height, false);
    const camera = new PerspectiveCamera(degrees, width / height, 0.0001, 1);
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -0.01);
    camera.updateMatrixWorld(true);
    const target = new RenderTarget(width, height, {
      type: UnsignedByteType,
      depthBuffer: true,
    });
    target.texture.colorSpace = NoColorSpace;
    try {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      const alphas: number[] = [];
      for (let row = 0; row < height; row += 1) {
        for (let column = 0; column < width; column += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one texel after another from one target.
          const texel = (await renderer.readRenderTargetPixelsAsync(
            target,
            column,
            row,
            1,
            1,
          )) as Uint8Array<ArrayBuffer>;
          alphas.push(texel[3]!);
        }
      }
      await (renderer.backend as any).device.queue.onSubmittedWorkDone();
      return alphas;
    } finally {
      target.dispose();
    }
  };

  /**
   * Whether each pixel's centre ray meets the ball, by its distance from the ball's centre 10 mm ahead: 1 hit, 0 miss,
   * undefined within 2% of the radius (not scored). The ball sits on the axis, so the read's row order does not matter.
   */
  const expected = ({ radius, width, height, degrees }: Frame): Array<number | undefined> => {
    const tan = Math.tan((degrees * Math.PI) / 360);
    const answers: Array<number | undefined> = [];
    for (let row = 0; row < height; row += 1) {
      for (let column = 0; column < width; column += 1) {
        const x = (((column + 0.5) / width) * 2 - 1) * tan * (width / height);
        const y = (((row + 0.5) / height) * 2 - 1) * tan;
        const miss = (10 * Math.hypot(x, y)) / Math.hypot(x, y, 1);
        answers.push(Math.abs(miss - radius) < radius * 0.02 ? undefined : miss < radius ? 1 : 0);
      }
    }
    return answers;
  };

  it('should draw the ball on a one-pixel target at 60 degrees, with the cone prepass on', async () => {
    const passes = presenter.countConePasses();
    const [alpha] = await draw({
      radius: 0.1,
      width: 1,
      height: 1,
      degrees: 60,
    });

    expect(errors).toEqual([]);
    expect(presenter.countConePasses()).toBeGreaterThan(passes);
    expect(alpha).toBeGreaterThan(0);
  });

  it('should draw a 4 mm ball wherever a pixel ray meets it, on targets up to a tile at 60 and 120 degrees', async () => {
    const wrong: string[] = [];
    let hits = 0;
    for (const degrees of [60, 120]) {
      for (const [width, height] of [
        [1, 1],
        [3, 2],
        [5, 3],
        [17, 9],
      ] as const) {
        const frame = { radius: 4, width, height, degrees };
        // oxlint-disable-next-line no-await-in-loop -- one frame after another on one device.
        const alphas = await draw(frame);
        for (const [index, answer] of expected(frame).entries()) {
          if (answer !== undefined && answer !== (alphas[index]! > 0 ? 1 : 0)) {
            wrong.push(`${String(width)}x${String(height)} at ${String(degrees)} degrees, pixel ${String(index)}`);
          }
          hits += answer ?? 0;
        }
      }
    }

    expect(errors).toEqual([]);
    expect(hits).toBeGreaterThan(20);
    expect(wrong).toEqual([]);
  });
});
