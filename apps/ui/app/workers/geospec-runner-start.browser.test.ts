import { expect, it } from 'vitest';
import { MemoryProvider } from '@taucad/filesystem/backend';
import { createFileSystemBridgePort } from '@taucad/fs-bridge';
import { createBrowserGeoSpecWorker } from '#services/browser-geospec-worker.js';
import { createGeoSpecWorkerRpcClient } from '#workers/geospec-runner.client.js';
import type { GeoSpecRunnerWorkerResponse } from '#workers/geospec-runner.types.js';

/**
 * The GeoSpec runner's start in a real worker (GS-1): what a warmed runner saves the first run, and how long each
 * start phase takes in this browser. The phase times are logged, not asserted: they are this machine's.
 */
it('should answer its first run from a warmed runner without a start inside the call', async () => {
  const workspace = new MemoryProvider();
  await workspace.writeFile('main.ts', 'export const main = 1;\n');
  const responses: Array<Readonly<{ at: number; message: GeoSpecRunnerWorkerResponse }>> = [];
  let workers = 0;
  const createdAt = performance.now();
  const client = createGeoSpecWorkerRpcClient({
    openFileSystemBridge: () => createFileSystemBridgePort(workspace),
    runtimeConfig: { tauApiUrl: 'https://api.tau.test', tauWebSocketUrl: 'wss://api.tau.test' },
    // The bound under test is not the start bound: an unoptimised dev-server module graph may load slowly.
    initTimeout: 120_000,
    createWorker: () => {
      workers += 1;
      const worker = createBrowserGeoSpecWorker();
      worker.addEventListener('message', (event: MessageEvent<GeoSpecRunnerWorkerResponse>) => {
        responses.push({ at: performance.now() - createdAt, message: event.data });
      });
      return worker;
    },
  });

  try {
    client.warm();
    // What the worker has said so far, so a start that stalls shows the last phase it reached.
    await expect
      .poll(() => responses.map(({ message }) => (message.type === 'start-phase' ? message.phase : message.type)), {
        timeout: 120_000,
        interval: 50,
      })
      .toContain('initialized');
    const phases = responses.flatMap(({ at, message }) =>
      message.type === 'start-phase' ? [`${message.phase} ${Math.round(at)} ms`] : [],
    );
    const initializedAt = responses.find(({ message }) => message.type === 'initialized')?.at ?? Number.NaN;
    console.info(`[geospec start] ${phases.join(', ')}, initialized ${Math.round(initializedAt)} ms`);
    expect(new Set(phases.map((phase) => phase.split(' ')[0]))).toEqual(
      new Set(['entry', 'implementation', 'filesystem', 'modules', 'runtime', 'engine']),
    );

    const startedAt = performance.now();
    const result = await client.runTests({});
    const runTook = performance.now() - startedAt;

    expect(result).toMatchObject({ success: true, total: 0 });
    expect(workers).toBe(1);
    expect(responses.filter(({ message }) => message.type === 'initialized')).toHaveLength(1);
    console.info(`[geospec start] first run on the warmed runner took ${Math.round(runTook)} ms`);
  } finally {
    await client.close();
  }
}, 180_000);
