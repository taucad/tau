/**
 * Why this machine cannot render an image at all, or `undefined` when it can, for the cases that render a
 * `screenshot` for real.
 *
 * The raster backend is loaded through the image plugin's own loader, as the transcoder loads it. A runner with no GPU
 * adapter and no software rasterizer (GitHub's Ubuntu runners without lavapipe) has nothing to render with, wherever
 * it renders, so those cases skip there.
 */

import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');

export const rendererUnavailable = await (async (): Promise<string | undefined> => {
  try {
    const backend = pathToFileURL(join(repoRoot, 'packages/plugins/image/src/image-backend.ts')).href;
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the loader's one export, typed without a dependency on the renderer.
    const { loadImageBackend } = (await import(backend)) as {
      loadImageBackend: () => Promise<{ describeAdapter: () => Promise<unknown> }>;
    };
    const renderer = await loadImageBackend();
    const adapter = await renderer.describeAdapter();
    return adapter === undefined ? 'no GPU adapter on this host' : undefined;
  } catch (error) {
    return `the renderer does not load here: ${error instanceof Error ? error.message : String(error)}`;
  }
})();
