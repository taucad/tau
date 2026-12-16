import { extractFieldMesh, planFieldGrid } from '#mesh/index.js';
import { createFieldProgram } from '#render.js';
import { census, loadNaga, sphereRender } from '#webgl2/browser.test-support.js';
import { createFieldWebGl2Sampler } from '#webgl2/index.js';

// A dedicated worker of the browser suite: samples and meshes a sphere on the worker's own OffscreenCanvas, as a
// kernel worker on a WebGL2-only browser does, and posts what the page checks.

const run = async (): Promise<unknown> => {
  const program = createFieldProgram(sphereRender);
  const grid = planFieldGrid(program.bounds, { cells: 24 });
  const sampler = await createFieldWebGl2Sampler(program, {
    grid,
    naga: await loadNaga(),
  });
  try {
    const mesh = await extractFieldMesh(sampler);
    return {
      ok: true,
      inWorker: typeof document === 'undefined',
      adapter: sampler.adapter,
      values: sampler.values,
      triangles: mesh.indices.length / 3,
      census: census(mesh),
    };
  } finally {
    sampler.destroy();
  }
};

const answer = async (): Promise<void> => {
  try {
    self.postMessage(await run());
  } catch (error) {
    self.postMessage({ ok: false, message: String(error) });
  }
};

self.addEventListener('message', () => {
  // async-iife: bootstrap -- the page awaits the posted answer, and `answer` never rejects.
  void answer();
});
