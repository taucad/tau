/**
 * The daemon's shipped runtime child, built and sandboxed.
 *
 * `runtime-child-render.integration.test.ts` drives the TypeScript child, and a
 * TypeScript child runs without `--permission` (`permissionArguments` in
 * `runtime-child-supervisor.ts`). The distributed daemon forks the built
 * `host-runtime-child.mjs` under Node's permission model with no
 * `--allow-addons` and no `--allow-worker`, so a dependency that loads a native
 * addon at import, or a kernel that starts worker threads, passes from source
 * and fails only once shipped. These cases start the built child through
 * `startRuntimeChild` and render through the WebSocket client, as the daemon
 * does (`host-daemon.ts`, `agentRuntimes`).
 */

import { testToolCallId } from '#wire-ids.fixture.js';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { WebSocket } from 'ws';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeClient } from '@taucad/runtime';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { fromNodeFs } from '@taucad/runtime/filesystem/node';
import { nodeWorkerTransport } from '@taucad/runtime/transport/node';
import { webSocketTransport } from '@taucad/runtime/transport/websocket';

import { createHostToolRegistry } from '#agent-tools.js';
import type { HostRuntimeClient } from '#agent-tools.js';
import { startRuntimeChild } from '#runtime-child-supervisor.js';
import { rendererUnavailable } from '#fixtures/renderer-availability.js';
import type { RuntimeChildHandle } from '#runtime-child-supervisor.js';

const execFileAsync = promisify(execFile);

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const builtChildPath = resolve(repoRoot, 'packages/cli/dist/bin/host-runtime-child.mjs');
const builtImageRuntimePath = resolve(repoRoot, 'packages/cli/dist/bin/image-runtime-worker.mjs');

/** The built child's WebSocket client, as the daemon dials it (`host-daemon.ts`, `agentRuntimes`). */
const childClient = (started: RuntimeChildHandle) =>
  createRuntimeClient({
    transport: webSocketTransport({
      url: started.url,
      fileSystem: fromNodeFs(workspaceRoot),
      createSocket: (url) => new WebSocket(url, { headers: { authorization: `Bearer ${started.authorizationToken}` } }),
    }),
  });

const replicadBox = "import { makeBaseBox } from 'replicad';\nexport default () => makeBaseBox(10, 20, 30);\n";

let workspaceRoot: string;
let child: RuntimeChildHandle | undefined;
const originalDirectory = process.cwd();

beforeAll(async () => {
  /* The cli package resolves this package's source, so its bin needs only its own build and the private libraries it
   * bundles: its declaration step refuses a bundled library that builds but has no `dist` (`assertBundledMirror` in
   * `@taucad/nx/bundled-declarations`), and `build-libraries` builds exactly that closure. */
  /* Nx's own entry under this Node.js: Windows starts `pnpm` only as `pnpm.cmd`, which needs a shell. */
  const nx = join(dirname(createRequire(join(repoRoot, 'package.json')).resolve('nx/package.json')), 'dist/bin/nx.js');
  await execFileAsync(process.execPath, [nx, 'run', 'cli:build-libraries'], { cwd: repoRoot });
  await execFileAsync(process.execPath, [nx, 'build', 'cli', '--excludeTaskDependencies'], { cwd: repoRoot });
  workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-built-child-'));
  await writeFile(join(workspaceRoot, 'main.ts'), replicadBox, 'utf8');
  /* The child reads only the daemon's working directory and its own, and in this workspace its dependencies are the
   * repository's sources. */
  process.chdir(repoRoot);
}, 180_000);

afterEach(async () => {
  await child?.close();
  child = undefined;
});

afterAll(async () => {
  process.chdir(originalDirectory);
  await rm(workspaceRoot, { recursive: true, force: true });
});

describe('runtime child render (built, sandboxed)', () => {
  it('becomes ready under the permission model', { timeout: 60_000 }, async () => {
    child = await startRuntimeChild({ modulePath: builtChildPath });

    expect(child.url.protocol).toBe('ws:');
  });

  it('renders a replicad model without worker threads', { timeout: 120_000 }, async () => {
    const started = await startRuntimeChild({ modulePath: builtChildPath });
    child = started;
    const client = childClient(started);
    const document = client.open({ source: { path: 'main.ts' }, watch: false });
    try {
      const outcome = await document.view().rendering();

      expect(outcome.superseded).toBe(false);
      if (outcome.superseded) {
        throw new Error('The only render in this test must not be superseded.');
      }
      expect(outcome.rendering.success, JSON.stringify(outcome.rendering.issues)).toBe(true);
    } finally {
      document.close();
      await client.shutdown();
    }
  });

  /* PERF-10: `screenshot` under `tau serve` failed with "the native render addon did not load", because the image
   * transcode ran in this child, which may not load addons. The daemon now renders on an image-only runtime thread of
   * its own (`HostDaemonOptions.imageRuntime`), and the child keeps its sandbox. */
  it('refuses the native raster addon, so it cannot render images itself', { timeout: 120_000 }, async () => {
    child = await startRuntimeChild({ modulePath: builtChildPath });
    const client = childClient(child);
    try {
      const result = await client.transcode({
        from: 'glb',
        to: 'webp',
        files: [{ name: 'render.glb', mimeType: 'model/gltf-binary', bytes: new Uint8Array(64) }],
        options: {},
      });

      expect(result.success).toBe(false);
      expect(JSON.stringify(result.issues)).toContain('native render addon did not load');
    } finally {
      await client.shutdown();
    }
  });

  it.skipIf(rendererUnavailable !== undefined)(
    'answers screenshot on the image runtime while the child evaluates the model',
    { timeout: 180_000 },
    async () => {
      const started = await startRuntimeChild({ modulePath: builtChildPath });
      child = started;
      const client = childClient(started);
      const images = createRuntimeClient({
        transport: nodeWorkerTransport({ url: pathToFileURL(builtImageRuntimePath), fileSystem: fromMemoryFs() }),
      });
      try {
        const registry = createHostToolRegistry({
          workspaceRoot,
          // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the daemon casts the same way (host-daemon.ts).
          runtimeClient: async () => client as unknown as HostRuntimeClient,
          imageClient: async () => images,
          geospecRunner: false,
        });

        const outcome = await registry.invoke({
          toolCallId: testToolCallId('built-screenshot'),
          toolName: 'screenshot',
          input: { targetFile: 'main.ts', angles: ['isometric'] },
          signal: new AbortController().signal,
        });

        expect(outcome.isError, JSON.stringify(outcome.content)).toBe(false);
        expect(JSON.stringify(outcome.content)).toContain('data:image/webp;base64,');
      } finally {
        await images.shutdown();
        await client.shutdown();
      }
    },
  );
});
