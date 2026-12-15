// @vitest-environment node
/* oxlint-disable @typescript-eslint/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any in structured assertions. */

/**
 * `kicad:` footprints outside Tau's KiCad pack, through the project's asset store (blueprint WP6, R7a). A stub `fetch`
 * stands in for tscircuit's KiCad library cache and serves a Tau-authored `.kicad_mod` and STEP box
 * (`fixtures/project-models.ts`) under a synthetic library name, so no KiCad library content enters the repository
 * (Q1, R19) and no test reaches the network.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
import { assertRootedPath } from '@taucad/runtime/kernel';
import { resolveRuntimePluginDefinition } from '@taucad/runtime/plugin';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import type { KernelIssue } from '@taucad/runtime/types';
import { createMockKernelRuntime, validateGlbData } from '@taucad/runtime-testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { acquisitionLimits, assetRecordPath, assetStoreRoot, createAssetStore } from '#asset-store.js';
import type { AssetFileSystem } from '#asset-store.js';
import { boxStep, twoPadKicadFootprint } from '#fixtures/project-models.js';
import { tscircuitKernel } from '#tscircuit.kernel.js';

// A library name KiCad does not have: no URL here names a real asset.
const name = 'Tau_Synthetic/TauTwoPad';
const base = `https://kicad-mod-cache.tscircuit.com/${name}`;
const footprintUrl = `${base}.kicad_mod`;
const modelUrl = `${base}.step`;
const body = { x: 3.2, y: 1.4, z: 0.9 };
// Authored in the footprint's frame, as KiCad models are: centred on the footprint origin, over every pad.
const upstream: Record<string, string> = {
  [footprintUrl]: twoPadKicadFootprint,
  [modelUrl]: boxStep(body, [-body.x / 2, -body.y / 2, 0]),
};

/**
 * U1 takes the KiCad footprint; R1 is a footprinter part, so the rest of the board can be checked intact. The trace
 * reaches U1's pin 1, so the footprint's pads are its ports; without U1's pads it cannot route.
 */
const board = (reference = `kicad:${name}`, offset = 0, trace = true) => `
  export default () => (
    <board width="16mm" height="12mm">
      <chip name="U1" footprint="${reference}" pinLabels={{ pin1: "IN", pin2: "OUT", pin3: "GND" }} pcbX={2} pcbY={1} />
      <resistor name="R1" resistance="1k" footprint="0402" pcbX={-4 + ${offset}} pcbY={-3} />
      ${trace ? '<trace from=".U1 > .IN" to=".R1 > .pin1" />' : ''}
    </board>
  );
`;

const urlOf = (input: string | URL | Request): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

/** The KiCad library cache as a stub: the synthetic files, or a 404. */
const cacheStub = (files: Record<string, string> = upstream) =>
  vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const text = files[urlOf(input)];
    return text === undefined ? new Response('not found', { status: 404 }) : new Response(text);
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

const open = (fileSystem: RuntimeFileSystem, parts?: 'local' | 'online') => {
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime: createRuntime(parts),
      fileSystem,
    }),
  });
  clients.add(client);
  const document = client.open({ source: { path: 'main.tsx' }, watch: false });
  return { client, document, view: document.view('board') };
};
type Session = ReturnType<typeof open>;

const directories: string[] = [];
const projectOnDisk = async (source = board()) => {
  const directory = await mkdtemp(join(tmpdir(), 'tau-tscircuit-kicad-'));
  directories.push(directory);
  await writeFile(join(directory, 'main.tsx'), source);
  return directory;
};

const projectOf = (source = board()) => fromMemoryFs({ [assertRootedPath('main.tsx')]: source });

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

type Element = { type: string } & Record<string, unknown>;

const elementsOf = async (session: Session): Promise<Element[]> => {
  const result = await session.document.export('circuit');
  if (!result.success) {
    throw new Error(result.issues.map((issue) => issue.message).join('; '));
  }
  const parsed: unknown = JSON.parse(new TextDecoder().decode(result.files[0].bytes));
  return parsed as Element[];
};

/** The elements of `type` that belong to the part named `part`. */
const ofPart = (elements: Element[], part: string, type: string): Element[] => {
  const source = elements.find((element) => element.type === 'source_component' && element['name'] === part);
  const pcbComponent = elements.find(
    (element) => element.type === 'pcb_component' && element['source_component_id'] === source?.['source_component_id'],
  );
  return elements.filter(
    (element) => element.type === type && element['pcb_component_id'] === pcbComponent?.['pcb_component_id'],
  );
};

/** U1's pads (the synthetic footprint's two SMD pads, at x 1 and 3 on the board) and R1's. */
const expectPlaced = async (session: Session) => {
  const elements = await elementsOf(session);
  expect(ofPart(elements, 'U1', 'pcb_smtpad').map((pad) => [pad['x'], pad['y']])).toEqual([
    [expect.closeTo(1, 3), expect.closeTo(0.5, 3)],
    [expect.closeTo(3, 3), expect.closeTo(0.5, 3)],
  ]);
  expect(ofPart(elements, 'U1', 'pcb_plated_hole')).toHaveLength(1);
  expect(ofPart(elements, 'R1', 'pcb_smtpad')).toHaveLength(2);
  expect(elements.some((element) => element.type === 'external_footprint_load_error')).toBe(false);
  // The canonical STEP reference, as tscircuit's own resolver gives it.
  expect(elements.find((element) => element.type === 'cad_component' && element['model_step_url'])).toMatchObject({
    // eslint-disable-next-line @typescript-eslint/naming-convention -- circuit JSON field name.
    model_step_url: modelUrl,
  });
};

/** U1's body extent in millimetres, sorted, or `undefined` when it has none. */
const extentOfU1 = async (rendering: Extract<Rendering<'board'>, { success: true }>) => {
  const artifact = asKnownArtifact(rendering.artifact);
  if (artifact?.mimeType !== 'model/gltf-binary') {
    throw new TypeError('Board view did not return a GLB artifact.');
  }
  validateGlbData(artifact.content);
  const io = await createNodeIo();
  const document = await io.readBinary(artifact.content);
  const node = document
    .getRoot()
    .listNodes()
    .find((candidate) => candidate.getName() === 'U1');
  if (!node?.getMesh()) {
    return undefined;
  }
  const { min, max } = getBounds(node);
  return max.map((value, axis) => (value - min[axis]!) * 1000).toSorted((a, b) => a - b);
};

const expectStepBody = async (rendering: Extract<Rendering<'board'>, { success: true }>) => {
  const extent = await extentOfU1(rendering);
  expect(extent, 'U1 has a body').toBeDefined();
  for (const [axis, value] of [body.x, body.y, body.z].toSorted((a, b) => a - b).entries()) {
    expect(extent![axis], `U1 axis ${axis}`).toBeCloseTo(value, 2);
  }
  expect(rendering.issues.filter((issue) => issue.message.includes('placeholder body'))).toEqual([]);
};

const footprintIssues = (issues: readonly KernelIssue[]) =>
  issues.filter((issue) => issue.message.includes('failed to load external footprint'));

/** The store as a stub-backed download leaves it, written into a plain map. */
const storeFiles = async (files: Record<string, string> = upstream) => {
  const written = new Map<string, Uint8Array<ArrayBuffer>>();
  const filesystem: AssetFileSystem = {
    exists: async (path) => written.has(path),
    readFile: async (path) => written.get(path) ?? new Uint8Array(),
    writeFile: async (path, content) => {
      written.set(path, typeof content === 'string' ? new TextEncoder().encode(content) : content);
    },
    ensureDir: async () => undefined,
  };
  const store = createAssetStore({
    filesystem,
    acquire: true,
    fetch: cacheStub(files),
    signal: AbortSignal.timeout(10_000),
  });
  await store.lookup(footprintUrl, 'kicad-footprint');
  await store.lookup(modelUrl);
  return Object.fromEntries(written);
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
  vi.restoreAllMocks();
  expect(fetchGuard).not.toHaveBeenCalled();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('kicad: footprints outside the pack', () => {
  it('places the pads and shows the STEP body on first render, then renders from the store with no request', async () => {
    const server = cacheStub();
    vi.stubGlobal('fetch', server);
    const directory = await projectOnDisk();

    const first = open(fromNodeFs(directory));
    const firstRendering = await rendered(first);

    // The footprint during evaluation, its model for the board view: each once, as tscircuit's resolver names them.
    expect(server.mock.calls.map(([input]) => urlOf(input))).toEqual([footprintUrl, modelUrl]);
    for (const [, init] of server.mock.calls) {
      expect(init).toMatchObject({
        credentials: 'omit',
        referrer: '',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
      });
    }
    await expectPlaced(first);
    await expectStepBody(firstRendering);

    // An edit renders again from the store, and so does a fresh runtime on the same project.
    server.mockClear();
    await first.document.update({
      stage: {
        'main.tsx': new TextEncoder().encode(board(`kicad:${name}`, -1)),
      },
    });
    await expectStepBody(await rendered(first));
    const fresh = open(fromNodeFs(directory));
    await expectStepBody(await rendered(fresh));
    await expectPlaced(fresh);
    expect(server).not.toHaveBeenCalled();
  }, 60_000);

  it('shows a placeholder body and a model-misaligned warning for a KiCad model that misses its pads', async () => {
    // The same box, authored 3 mm beside the footprint: placed in the footprint's frame it covers no pad.
    const server = cacheStub({ ...upstream, [modelUrl]: boxStep(body, [3, -body.y / 2, 0]) });
    vi.stubGlobal('fetch', server);
    const session = open(fromNodeFs(await projectOnDisk()));

    const rendering = await rendered(session);

    await expectPlaced(session);
    expect(rendering.issues.filter((issue) => issue.message.includes('placeholder body'))).toEqual([
      expect.objectContaining({
        severity: 'warning',
        message: expect.stringContaining("misses the part's pads and holes when placed on its footprint"),
        details: expect.objectContaining({
          producer: 'tscircuit',
          kind: 'model-placeholder',
          reason: 'model-misaligned',
          components: ['U1'],
          host: 'kicad-mod-cache.tscircuit.com',
          residual: expect.any(Number),
        }),
      }),
    ]);
    // The placeholder is the generic body, not the 3.2 mm box.
    const extent = await extentOfU1(rendering);
    expect(extent).toBeDefined();
    expect(extent!.at(-1)).not.toBeCloseTo(body.x, 1);
  }, 60_000);

  it('reports one warning naming the footprint when locked with an empty store, and keeps the rest of the board', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const server = cacheStub();
    vi.stubGlobal('fetch', server);
    const session = open(projectOf(board(`kicad:${name}`, 0, false)), 'local');

    const rendering = await rendered(session);

    expect(server).not.toHaveBeenCalled();
    expect(footprintIssues(rendering.issues)).toEqual([
      expect.objectContaining({
        severity: 'warning',
        message: expect.stringContaining(
          `KiCad footprint "${name}" is not in Tau's KiCad pack or the project's asset store, and this host does not download parts.`,
        ),
      }),
    ]);
    expect(rendering.issues.filter((issue) => issue.message.includes(name))).toHaveLength(1);
    expect(rendering.issues.some((issue) => issue.severity === 'error')).toBe(false);
    const elements = await elementsOf(session);
    expect(ofPart(elements, 'U1', 'pcb_smtpad')).toEqual([]);
    expect(ofPart(elements, 'R1', 'pcb_smtpad')).toHaveLength(2);
  }, 60_000);

  it('keeps a stored footprint when the upstream file changes: a stored board does not change', async () => {
    const directory = await projectOnDisk();
    vi.stubGlobal('fetch', cacheStub());
    await rendered(open(fromNodeFs(directory)));

    // The mutable host now serves pad 1 two millimetres further left.
    const changed = cacheStub({
      ...upstream,
      [footprintUrl]: twoPadKicadFootprint.replace('(at -1 0.5)', '(at -3 0.5)'),
    });
    vi.stubGlobal('fetch', changed);
    const fresh = open(fromNodeFs(directory));
    await rendered(fresh);

    expect(changed).not.toHaveBeenCalled();
    await expectPlaced(fresh);
  }, 60_000);

  it('places the pads and the body once the files reach the store, without a source edit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const session = open(projectOf(), 'local');
    const before = await rendered(session);
    expect(footprintIssues(before.issues)).toHaveLength(1);

    await session.document.update({ stage: await storeFiles() });
    const arrived = await rendered(session);

    expect(footprintIssues(arrived.issues)).toEqual([]);
    await expectPlaced(session);
    await expectStepBody(arrived);
  }, 60_000);

  it.each([
    ['a path outside one library', 'kicad:../escape/TauTwoPad'],
    ['a nested path', 'kicad:Tau_Synthetic/Nested/TauTwoPad'],
    ['a query', 'kicad:Tau_Synthetic/TauTwoPad?x=1'],
  ])(
    'never requests a name with %s, and reports it',
    async (_case, reference) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const server = cacheStub();
      vi.stubGlobal('fetch', server);

      const rendering = await rendered(open(projectOf(board(reference))));

      expect(server).not.toHaveBeenCalled();
      expect(footprintIssues(rendering.issues)).toEqual([
        expect.objectContaining({
          severity: 'warning',
          message: expect.stringContaining('is not a KiCad Library/Footprint name'),
        }),
      ]);
    },
    60_000,
  );

  it('gives up on a host that never answers within the timeout and keeps the rest of the board', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    acquisitionLimits.timeoutMilliseconds = 200;
    const silent = silentStub();
    vi.stubGlobal('fetch', silent);
    const session = open(projectOf());

    const started = performance.now();
    const rendering = await rendered(session);

    expect(performance.now() - started).toBeLessThan(20_000);
    expect(silent.mock.calls.map(([input]) => urlOf(input))).toEqual([footprintUrl]);
    expect(footprintIssues(rendering.issues)).toEqual([
      expect.objectContaining({
        message: expect.stringContaining(
          `KiCad footprint "${name}" could not be downloaded from kicad-mod-cache.tscircuit.com: the host did not answer in time.`,
        ),
      }),
    ]);
    expect(ofPart(await elementsOf(session), 'R1', 'pcb_smtpad')).toHaveLength(2);
  }, 60_000);

  it('aborts the footprint request when the evaluation is cancelled', async () => {
    const silent = silentStub();
    vi.stubGlobal('fetch', silent);
    const { React: react } = await import('#engine/react.js');
    const definition = await resolveRuntimePluginDefinition('kernel', tscircuitKernel());
    const controller = new AbortController();
    const runtime = createMockKernelRuntime({ signal: controller.signal });
    const part = react.createElement('chip', {
      name: 'U1',
      footprint: `kicad:${name}`,
    });
    vi.spyOn(runtime, 'execute').mockResolvedValue({
      success: true,
      value: {
        default: () => react.createElement('board', { width: '10mm', height: '10mm' }, part),
      },
    });
    vi.spyOn(runtime.bundler, 'bundle').mockResolvedValue({
      code: '',
      issues: [],
      success: true,
      dependencies: [],
      unresolvedPaths: [],
    });
    const context = await definition.initialize({}, runtime);

    const evaluation = definition.evaluate({ entryPath: 'main.tsx', parameters: {}, options: {} }, runtime, context);
    await vi.waitFor(() => {
      expect(silent).toHaveBeenCalledTimes(1);
    });
    controller.abort(new DOMException('cancelled', 'AbortError'));

    await expect(evaluation).rejects.toThrow();
    expect(silent.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  }, 60_000);

  it("lists the footprint and model records of each kicad: name outside the pack as dependencies, and no pack name's", async () => {
    const definition = await resolveRuntimePluginDefinition('kernel', tscircuitKernel());
    const footprintRecord = await assetRecordPath(footprintUrl);
    const runtime = createMockKernelRuntime({
      filesystemOverrides: {
        existsResult: (path: string) => path === footprintRecord,
      },
    });
    vi.spyOn(runtime.bundler, 'resolveDependencies').mockResolvedValue({
      resolved: ['main.tsx'],
      unresolved: [],
    });
    vi.spyOn(runtime.bundler, 'bundle').mockResolvedValue({
      code: `${board()}\nconst packed = "kicad:Package_SO/SOIC-8_3.9x4.9mm_P1.27mm";`,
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
    expect(records.sort()).toEqual([footprintRecord, await assetRecordPath(modelUrl)].sort());
    expect(dependencies.resolved).toContain(footprintRecord);
  });
});
