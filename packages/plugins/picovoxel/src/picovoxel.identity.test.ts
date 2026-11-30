/**
 * BP-1b: the PicoVoxel kernel's `identityOptions`, through the runtime's real keys. An exact build always runs the
 * serial artifact and no initialization option changes its bytes, so every host configuration keys it alike; a fast
 * build's bytes depend on its artifact, so its key reads `wasm` and nothing else.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { esbuild } from '@taucad/esbuild';
import { extractGltfFromResult } from '@taucad/runtime-testing';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { defineMiddleware } from '@taucad/runtime/middleware';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import { picovoxelKernel } from '#picovoxel.kernel.js';
import type { PicovoxelOptionsInput } from '#picovoxel.schemas.js';

const directory = fileURLToPath(
  new URL('../../../../libs/tau-examples/src/kernels/picovoxel/sphere-minus-beams/', import.meta.url),
);
const files = Object.fromEntries(
  readdirSync(directory)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.geospec.ts'))
    .map((name) => [name, readFileSync(`${directory}${name}`, 'utf8')]),
);

/**
 * The build key and output bytes of one render, on a fresh worker configured with `options`.
 *
 * @param options - The kernel's initialization options.
 * @param lane - The build's lane.
 * @returns The evaluate key the build was keyed on, and its GLB bytes as hex.
 */
const render = async (
  options: PicovoxelOptionsInput,
  lane: 'fast' | 'exact',
): Promise<{ readonly key: string; readonly bytes: string }> => {
  const keys: string[] = [];
  const keyObserver = defineMiddleware({
    id: 'key-observer',
    name: 'KeyObserver',
    async wrapEvaluate(evaluation, handler, runtime) {
      keys.push(runtime.dependencyHash);
      return handler(evaluation);
    },
  })();
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({ kernels: [picovoxelKernel(options)], middleware: [keyObserver], plugins: [esbuild()] }),
      fileSystem: fromMemoryFs(),
    }),
  });
  try {
    const document = client.open({ source: { entry: 'main.ts', files }, evaluateOptions: { lane } });
    const result = await document.view('model').rendering();
    if (result.superseded || !result.rendering.success) {
      throw new Error(`${lane}: the render failed`);
    }
    return { key: keys[0]!, bytes: Buffer.from(extractGltfFromResult(result.rendering)!).toString('hex') };
  } finally {
    await client.shutdown();
  }
};

/** Each configuration's render in turn, so one PicoVoxel module runs at a time. */
const renders = async (configurations: readonly PicovoxelOptionsInput[], lane: 'fast' | 'exact') => {
  const results = [];
  for (const options of configurations) {
    // oxlint-disable-next-line no-await-in-loop -- one worker at a time keeps the wasm instances bounded.
    results.push(await render(options, lane));
  }
  return results;
};

describe('picovoxel build keys (BP-1b)', () => {
  it('should key an exact build alike on every artifact, heap policy and reuse setting, with equal bytes', async () => {
    const exact = await renders(
      [
        { wasm: 'serial' },
        { wasm: 'multi' },
        { wasm: 'serial', recycleHeapBytes: 512 * 2 ** 20 },
        { wasm: 'multi', recycleHeapBytes: 512 * 2 ** 20, computeReuse: false },
      ],
      'exact',
    );
    expect(new Set(exact.map(({ key }) => key)).size).toBe(1);
    expect(new Set(exact.map(({ bytes }) => bytes)).size).toBe(1);
  }, 300_000);

  it('should key a fast build by its artifact and by nothing else', async () => {
    const [serial, serialSmallHeap, multi] = await renders(
      [{ wasm: 'serial' }, { wasm: 'serial', recycleHeapBytes: 512 * 2 ** 20, computeReuse: false }, { wasm: 'multi' }],
      'fast',
    );
    expect(serialSmallHeap!.key).toBe(serial!.key);
    expect(multi!.key).not.toBe(serial!.key);
  }, 300_000);
});
