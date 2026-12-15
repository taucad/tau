// SPIKE(wgsl-field): S-02 question 1. Does Three r184 accept the contract module through `wgsl()` with module-scope
// `var<private>` slots assigned by a thin `wgslFn` entry, and does the generated shader compile with 0 errors?
import { expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { FloatType, NoColorSpace, RenderTarget } from 'three';
import { NodeMaterial, QuadMesh, WebGPUBackend } from 'three/webgpu';
import type { WebGPURenderer } from 'three/webgpu';
import { uniform, vec3, wgsl, wgslFn } from 'three/tsl';
import { createRenderer } from '#graphics/three/renderer.js';
import { envelope } from '#graphics/three/field-presenter-harness.spike.browser.test.js';

const lane = '../../out/field-presenter-spike/s-02';

type Device = {
  createShaderModule: (descriptor: { code: string }) => {
    getCompilationInfo: () => Promise<{ messages: Array<{ type: string; message: string; lineNum: number }> }>;
  };
  addEventListener: (type: string, callback: (event: { error: { message: string } }) => void) => void;
  queue: { onSubmittedWorkDone: () => Promise<void> };
};

it('should compile the contract module with private slots through wgsl() and a wgslFn entry', async () => {
  const renderer = (await createRenderer('showcase', 'webgpu', document.createElement('canvas'))) as WebGPURenderer;
  expect(renderer.backend).toBeInstanceOf(WebGPUBackend);
  const device = (renderer.backend as unknown as { device: Device }).device;
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
  const modules: Array<{
    code: string;
    info: Promise<{ messages: Array<{ type: string; message: string; lineNum: number }> }>;
  }> = [];
  const create = device.createShaderModule.bind(device);
  device.createShaderModule = (descriptor) => {
    const module = create(descriptor);
    modules.push({ code: descriptor.code, info: module.getCompilationInfo() });
    return module;
  };

  const moduleNode = wgsl(envelope.module.code);
  const entry = wgslFn(
    `fn tau_probe(p: vec3f, tau_width: f32, tau_boss_height: f32, tau_hole_diameter: f32, tau_blend: f32) -> vec4f {
      width = tau_width; boss_height = tau_boss_height; hole_diameter = tau_hole_diameter; blend = tau_blend;
      let m = material(p);
      return vec4f(field(p), m.color.b, m.roughness, m.metallic);
    }`,
    [moduleNode],
  );
  const slots = { width: uniform(60), boss_height: uniform(12), hole_diameter: uniform(10), blend: uniform(4) };
  const material = new NodeMaterial();
  material.fragmentNode = entry({
    p: vec3(40, 0, 0),
    tau_width: slots.width,
    tau_boss_height: slots.boss_height,
    tau_hole_diameter: slots.hole_diameter,
    tau_blend: slots.blend,
  });
  const target = new RenderTarget(4, 4, { type: FloatType, depthBuffer: false });
  target.texture.colorSpace = NoColorSpace;
  const quad = new QuadMesh(material);
  renderer.setRenderTarget(target);
  const started = performance.now();
  await quad.renderAsync(renderer);
  await device.queue.onSubmittedWorkDone();
  const elapsed = performance.now() - started;
  const read = async (): Promise<number[]> => [
    ...((await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1)) as Float32Array),
  ];
  const first = await read();
  slots.width.value = 90;
  quad.render(renderer);
  const second = await read();
  const infos = await Promise.all(
    modules.map(async (module) => ({
      bytes: module.code.length,
      hasModule: module.code.includes('var<private> width'),
      messages: (await module.info).messages.map((message) => ({
        type: message.type,
        line: message.lineNum,
        message: message.message,
      })),
    })),
  );
  const fragment = modules.find((module) => module.code.includes('var<private> width'));
  const result = { first, second, errors, elapsedMs: elapsed, modules: infos };
  await commands.writeFile(`${lane}/evidence/q1-compile.json`, JSON.stringify(result, null, 2));
  await commands.writeFile(`${lane}/evidence/q1-generated-fragment.wgsl`, fragment?.code ?? '');
  // CPU reference: p = (40, 0, 0), plate half width 30: distance 10 - ... = 40 - 30 = 10; with width 90: 40 - 45 = -5.
  expect(errors).toEqual([]);
  expect(infos.flatMap((info) => info.messages.filter((message) => message.type === 'error'))).toEqual([]);
  expect(fragment).toBeDefined();
  expect(first[0]).toBeCloseTo(10, 3);
  expect(second[0]).toBeCloseTo(-5, 3);
  expect(modules.length).toBe(2);
  renderer.dispose();
});

it('should report a module that declares a name Three generates as a compile error (negative control)', async () => {
  const renderer = (await createRenderer('showcase', 'webgpu', document.createElement('canvas'))) as WebGPURenderer;
  const device = (renderer.backend as unknown as { device: Device }).device;
  const uncaptured: string[] = [];
  device.addEventListener('uncapturederror', (event) => uncaptured.push(event.error.message));
  const infos: Array<Promise<{ messages: Array<{ type: string; message: string; lineNum: number }> }>> = [];
  const create = device.createShaderModule.bind(device);
  device.createShaderModule = (descriptor) => {
    const module = create(descriptor);
    infos.push(module.getCompilationInfo());
    return module;
  };
  // A legal contract module (it validates alone) that happens to use the identifier `output`.
  const clashing = `${envelope.module.code}\nconst output: f32 = 1.0;\n`;
  const alone = await create({ code: clashing }).getCompilationInfo();
  const entry = wgslFn('fn tau_probe(p: vec3f) -> vec4f { width = 60.0; return vec4f(field(p)); }', [wgsl(clashing)]);
  const material = new NodeMaterial();
  material.fragmentNode = entry({ p: vec3(40, 0, 0) });
  const target = new RenderTarget(4, 4, { type: FloatType, depthBuffer: false });
  renderer.setRenderTarget(target);
  let thrown = '';
  try {
    new QuadMesh(material).render(renderer);
    await device.queue.onSubmittedWorkDone();
  } catch (error) {
    thrown = String(error);
  }
  const messages = (await Promise.all(infos)).flatMap((info) =>
    info.messages
      .filter((message) => message.type === 'error')
      .map((message) => ({ line: message.lineNum, message: message.message })),
  );
  await commands.writeFile(
    `${lane}/evidence/q1-name-collision.json`,
    JSON.stringify(
      {
        aloneErrors: alone.messages.filter((message) => message.type === 'error').length,
        messages,
        uncaptured: uncaptured.map((message) => message.slice(0, 300)),
        thrown,
      },
      null,
      2,
    ),
  );
  expect(alone.messages.filter((message) => message.type === 'error')).toEqual([]);
  expect(messages.length).toBeGreaterThan(0);
  renderer.dispose();
});
