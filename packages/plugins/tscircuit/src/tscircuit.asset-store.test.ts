// @vitest-environment node
/* oxlint-disable @typescript-eslint/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any in structured assertions. */

/**
 * Default acquisition of 3D models into the project's asset store (blueprint WP4: R2, R3, R14, R17). A stub `fetch`
 * stands in for tscircuit's model CDN and serves synthetic Tau boxes (`fixtures/project-models.ts`); the URLs name no
 * real asset, so no vendor model enters the repository (R19) and no test reaches the network.
 */

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getBounds } from '@gltf-transform/core';
import { createNodeIo } from '@taucad/geometry-core';
import { esbuildBundler } from '@taucad/esbuild';
import { middleware } from '@taucad/middleware';
import { asKnownArtifact, defineRuntime } from '@taucad/runtime';
import { createRuntimeClient } from '@taucad/runtime/client';
import type { Rendering } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import type { RuntimeFileSystem } from '@taucad/runtime/filesystem';
import { fromNodeFs } from '@taucad/runtime/filesystem/node';
import { assertRootedPath, isRecordObject } from '@taucad/runtime/kernel';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import type { KernelIssue } from '@taucad/runtime/types';
import { createMockKernelRuntime, validateGlbData } from '@taucad/runtime-testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { acquisitionLimits, assetRecordPath, assetStoreRoot, createAssetStore } from '#asset-store.js';
import type { AssetFileSystem } from '#asset-store.js';
import { boxObject } from '#fixtures/project-models.js';
import { tscircuitKernel } from '#tscircuit.kernel.js';

// Synthetic references only: no URL here names a real asset.
const cdn = 'https://modelcdn.tscircuit.com/synthetic';
const sizes = {
  shared: { x: 1.6, y: 0.6, z: 0.8 },
  queried: { x: 2.2, y: 0.4, z: 1.1 },
} as const;
// Authored as a downloaded model must be: in the footprint's frame, centred on its origin, over its pads.
const centred = (size: { x: number; y: number; z: number }) => [-size.x / 2, -size.y / 2, 0] as const;
const models: Record<string, string> = {
  [`${cdn}/shared.obj`]: boxObject(sizes.shared, centred(sizes.shared)),
  [`${cdn}/queried.obj?uuid=0`]: boxObject(sizes.queried, centred(sizes.queried)),
};

/** Two parts share one model, a third has a query, and a fourth is on a host Tau never downloads from. */
const chip = (name: string, cadModel: string, x: number) => `
  <chip
    name="${name}"
    pcbX={${x}}
    cadModel={${cadModel}}
    footprint={
      <footprint>
        <smtpad portHints={['pin1']} shape="rect" width="0.6mm" height="0.8mm" pcbX={-1} pcbY={0} />
        <smtpad portHints={['pin2']} shape="rect" width="0.6mm" height="0.8mm" pcbX={1} pcbY={0} />
        <courtyardrect width="3mm" height="2mm" />
      </footprint>
    }
  />`;
const board = (offset = 0) => `
  export default () => (
    <board width="40mm" height="12mm">
      ${chip('M_A', `{ objUrl: '${cdn}/shared.obj' }`, -12 + offset)}
      ${chip('M_B', `{ objUrl: '${cdn}/shared.obj' }`, -4)}
      ${chip('M_Q', `{ objUrl: '${cdn}/queried.obj?uuid=0', stepUrl: '${cdn}/queried.step' }`, 4)}
      ${chip('M_X', "{ objUrl: 'https://parts.example.com/part.obj' }", 12)}
    </board>
  );
`;
const remoteParts = [
  ['M_A', sizes.shared],
  ['M_B', sizes.shared],
  ['M_Q', sizes.queried],
] as const;

const urlOf = (input: string | URL | Request): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

/** The model CDN as a stub: the synthetic models, or a 404. */
const cdnStub = () =>
  vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const body = models[urlOf(input)];
    return body === undefined ? new Response('not found', { status: 404 }) : new Response(body);
  });

/** A host that never answers, but stops, as `fetch` does, when its signal aborts. */
const silentStub = () =>
  vi.fn(
    async (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      }),
  );

const createRuntime = (parts?: 'local' | 'online') =>
  defineRuntime({
    plugins: [middleware()],
    kernels: [tscircuitKernel(parts === undefined ? undefined : { parts })],
    bundlers: [esbuildBundler({ acquisition: 'locked' })],
  });

const clients = new Set<{ shutdown(): Promise<void> }>();

/** A document over `fileSystem`, so a fresh runtime can open the same project. */
const open = (fileSystem: RuntimeFileSystem, parts?: 'local' | 'online') => {
  const client = createRuntimeClient({ transport: inProcessTransport({ runtime: createRuntime(parts), fileSystem }) });
  clients.add(client);
  const document = client.open({ source: { path: 'main.tsx' }, watch: false });
  return { client, document, view: document.view('board') };
};
type Session = ReturnType<typeof open>;

/** A project directory on disk, so the store outlives one runtime as it does on a user's machine. */
const directories: string[] = [];
const projectOnDisk = async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tau-tscircuit-assets-'));
  directories.push(directory);
  await writeFile(join(directory, 'main.tsx'), board());
  return directory;
};

const projectOf = () => fromMemoryFs({ [assertRootedPath('main.tsx')]: board() });

const rendered = async (session: Session): Promise<Extract<Rendering<'board'>, { success: true }>> => {
  const outcome = await session.view.rendering();
  if (outcome.superseded) {
    throw new Error('Test render was superseded');
  }
  const { rendering } = outcome;
  expect(
    rendering.success,
    rendering.success ? undefined : rendering.issues.map(({ message }) => message).join('\n'),
  ).toBe(true);
  if (!rendering.success) {
    throw new Error('unreachable');
  }
  return rendering;
};

/** Each named part body's extent in millimetres, sorted, so the check holds whatever axes OBJ maps to. */
const extentsOf = async (rendering: Extract<Rendering<'board'>, { success: true }>) => {
  const artifact = asKnownArtifact(rendering.artifact);
  if (artifact?.mimeType !== 'model/gltf-binary') {
    throw new TypeError('Board view did not return a GLB artifact.');
  }
  validateGlbData(artifact.content);
  const io = await createNodeIo();
  const document = await io.readBinary(artifact.content);
  const nodes = new Map(
    document
      .getRoot()
      .listNodes()
      .map((node) => [node.getName(), node]),
  );
  return (name: string): number[] | undefined => {
    const node = nodes.get(name);
    if (!node?.getMesh()) {
      return undefined;
    }
    const { min, max } = getBounds(node);
    return max.map((value, axis) => (value - min[axis]!) * 1000).toSorted((a, b) => a - b);
  };
};

const expectStubbedBodies = async (rendering: Extract<Rendering<'board'>, { success: true }>) => {
  const extentOf = await extentsOf(rendering);
  for (const [name, size] of remoteParts) {
    const extent = extentOf(name);
    expect(extent, `${name} has a body`).toBeDefined();
    for (const [axis, value] of [size.x, size.y, size.z].toSorted((a, b) => a - b).entries()) {
      expect(extent![axis], `${name} axis ${axis}`).toBeCloseTo(value, 2);
    }
  }
};

const placeholders = (issues: readonly KernelIssue[]) =>
  issues.filter((issue) => isRecordObject(issue.details) && issue.details['kind'] === 'model-placeholder');

const placeholderParts = (issues: readonly KernelIssue[]) =>
  placeholders(issues)
    .map((issue) => (isRecordObject(issue.details) ? String((issue.details['components'] as string[])[0]) : ''))
    .sort();

/** The store as a stub-backed download leaves it, written into a plain map. */
const storeFiles = async (): Promise<Record<string, Uint8Array<ArrayBuffer>>> => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const filesystem: AssetFileSystem = {
    exists: async (path) => files.has(path),
    readFile: async (path) => files.get(path) ?? new Uint8Array(),
    writeFile: async (path, content) => {
      files.set(path, typeof content === 'string' ? new TextEncoder().encode(content) : content);
    },
    ensureDir: async () => undefined,
  };
  const store = createAssetStore({
    filesystem,
    acquire: true,
    fetch: cdnStub(),
    signal: new AbortController().signal,
  });
  await Promise.all(Object.keys(models).map(async (url) => store.lookup(url)));
  return Object.fromEntries(files);
};

const fetchGuard = vi.fn((): never => {
  throw new Error('network access is not allowed during a tscircuit render');
});
const defaults = { ...acquisitionLimits };

beforeAll(() => {
  vi.stubGlobal('fetch', fetchGuard);
});

afterEach(async () => {
  await Promise.all([...clients].map(async (client) => client.shutdown()));
  clients.clear();
  await Promise.all(directories.splice(0).map(async (directory) => rm(directory, { recursive: true, force: true })));
  Object.assign(acquisitionLimits, defaults);
  vi.stubGlobal('fetch', fetchGuard);
  vi.stubGlobal('self', undefined);
  expect(fetchGuard).not.toHaveBeenCalled();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('model acquisition', () => {
  it('downloads each distinct model once by default, then renders it from the store with no request', async () => {
    // Core appends the host's origin to CDN URLs as `cachebust_origin`; the request must not carry it.
    vi.stubGlobal('self', { location: { origin: 'https://tau.example' } });
    const server = cdnStub();
    vi.stubGlobal('fetch', server);
    const directory = await projectOnDisk();

    const first = open(fromNodeFs(directory));
    const firstRendering = await rendered(first);

    expect(server.mock.calls.map(([input]) => urlOf(input)).sort()).toEqual(Object.keys(models).sort());
    for (const [, init] of server.mock.calls) {
      expect(init).toMatchObject({
        credentials: 'omit',
        referrer: '',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
      });
    }
    await expectStubbedBodies(firstRendering);
    // Only the part on another host is a placeholder.
    expect(placeholderParts(firstRendering.issues)).toEqual(['M_X']);
    // The store holds one object and one request record per distinct model.
    const store = join(directory, assetStoreRoot);
    const [objects, requests] = await Promise.all([readdir(join(store, 'objects')), readdir(join(store, 'requests'))]);
    expect(objects).toHaveLength(2);
    expect(requests).toHaveLength(2);

    // An edit renders again from the store, and so does a fresh runtime on the same project.
    server.mockClear();
    await first.document.update({ stage: { 'main.tsx': new TextEncoder().encode(board(-1)) } });
    await expectStubbedBodies(await rendered(first));
    const fresh = open(fromNodeFs(directory));
    await expectStubbedBodies(await rendered(fresh));
    expect(server).not.toHaveBeenCalled();
  }, 60_000);

  it('renders placeholders without a request when parts are local and the store is empty, as before acquisition', async () => {
    const server = cdnStub();
    vi.stubGlobal('fetch', server);

    const rendering = await rendered(open(projectOf(), 'local'));

    expect(server).not.toHaveBeenCalled();
    expect(placeholderParts(rendering.issues)).toEqual(['M_A', 'M_B', 'M_Q', 'M_X']);
    expect(placeholders(rendering.issues).map((issue) => issue.details)).toEqual([
      expect.objectContaining({ reason: 'offline', host: 'modelcdn.tscircuit.com' }),
      expect.objectContaining({ reason: 'offline', host: 'modelcdn.tscircuit.com' }),
      expect.objectContaining({ reason: 'offline', host: 'modelcdn.tscircuit.com', url: `${cdn}/queried.obj?uuid=0` }),
      expect.objectContaining({ reason: 'host-not-allowed', host: 'parts.example.com' }),
    ]);
  }, 60_000);

  it('renders real bodies once the assets reach the store, without a source edit', async () => {
    const session = open(projectOf(), 'local');
    const before = await rendered(session);
    expect(placeholderParts(before.issues)).toEqual(['M_A', 'M_B', 'M_Q', 'M_X']);

    await session.document.update({ stage: await storeFiles() });
    const arrived = await rendered(session);

    expect(placeholderParts(arrived.issues)).toEqual(['M_X']);
    await expectStubbedBodies(arrived);
  }, 60_000);

  it('gives up on a host that never answers within the timeout, with placeholders and warnings', async () => {
    acquisitionLimits.timeoutMilliseconds = 200;
    const silent = silentStub();
    vi.stubGlobal('fetch', silent);

    const started = performance.now();
    const rendering = await rendered(open(projectOf()));

    expect(performance.now() - started).toBeLessThan(20_000);
    expect(silent).toHaveBeenCalledTimes(2);
    expect(placeholderParts(rendering.issues)).toEqual(['M_A', 'M_B', 'M_Q', 'M_X']);
    expect(placeholders(rendering.issues).filter((issue) => issue.message.includes('did not answer in time'))).toEqual([
      expect.objectContaining({ details: expect.objectContaining({ reason: 'load-failed', cause: 'timeout' }) }),
      expect.objectContaining({ details: expect.objectContaining({ reason: 'load-failed', cause: 'timeout' }) }),
      expect.objectContaining({ details: expect.objectContaining({ reason: 'load-failed', cause: 'timeout' }) }),
    ]);
  }, 60_000);

  it('aborts its requests when the render is cancelled', async () => {
    const silent = silentStub();
    vi.stubGlobal('fetch', silent);
    const { React: react } = await import('#engine/react.js');
    const definition = await resolveRuntimePluginDefinition('kernel', tscircuitKernel());
    const controller = new AbortController();
    const runtime = createMockKernelRuntime({ signal: controller.signal });
    const part = react.createElement('chip', { name: 'U1', footprint: 'soic8', cadModel: { objUrl: `${cdn}/a.obj` } });
    vi.spyOn(runtime, 'execute').mockResolvedValue({
      success: true,
      value: { default: () => react.createElement('board', { width: '10mm', height: '10mm' }, part) },
    });
    vi.spyOn(runtime.bundler, 'bundle').mockResolvedValue({
      code: '',
      issues: [],
      success: true,
      dependencies: [],
      unresolvedPaths: [],
    });
    const context = await definition.initialize({}, runtime);
    const { handle } = await definition.evaluate(
      { entryPath: 'main.tsx', parameters: {}, options: {} },
      runtime,
      context,
    );

    const render = definition.render!({ handle, view: 'board', options: {} }, runtime, context);
    await vi.waitFor(() => {
      expect(silent).toHaveBeenCalledTimes(1);
    });
    controller.abort(new DOMException('cancelled', 'AbortError'));

    await expect(render).rejects.toThrow('cancelled');
    expect(silent.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  }, 60_000);

  it('lists each model URL the source names as a store record dependency, missing until it is stored', async () => {
    const files = await storeFiles();
    const definition = await resolveRuntimePluginDefinition('kernel', tscircuitKernel());
    const sharedRecord = await assetRecordPath(`${cdn}/shared.obj`);
    expect(Object.keys(files)).toContain(sharedRecord);
    // Every literal URL on the model host counts, the STEP sibling included; another host's never does.
    const named = await Promise.all(
      [`${cdn}/shared.obj`, `${cdn}/queried.obj?uuid=0`, `${cdn}/queried.step`].map(async (url) =>
        assetRecordPath(url),
      ),
    );
    const runtime = createMockKernelRuntime({
      filesystemOverrides: { existsResult: (path: string) => path === sharedRecord },
    });
    vi.spyOn(runtime.bundler, 'resolveDependencies').mockResolvedValue({ resolved: ['main.tsx'], unresolved: [] });
    vi.spyOn(runtime.bundler, 'bundle').mockResolvedValue({
      code: board(),
      issues: [],
      success: true,
      dependencies: ['main.tsx'],
      unresolvedPaths: [],
    });
    const context = await definition.initialize({}, runtime);

    const dependencies = await definition.resolve({ entryPath: 'main.tsx' }, runtime, context);

    const records = [...dependencies.resolved, ...dependencies.unresolved].filter((path) =>
      path.startsWith(`${assetStoreRoot}/requests/`),
    );
    expect(records.sort()).toEqual(named.sort());
    expect(dependencies.resolved).toContain(sharedRecord);
    expect(dependencies.unresolved).not.toContain(sharedRecord);
  });
});
