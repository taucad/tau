/**
 * The daemon's geometry vertical, from source.
 *
 * `tau serve` forks `packages/cli/src/host-runtime-child.ts` under the tsx
 * loader, dials it over loopback with `fromNodeFs(workspaceRoot)` bridged back,
 * and answers `evaluate_model` from it. Every layer of that was covered by a
 * unit test with a fake runtime client and none of it was covered *together*:
 * the G4 live proof (2026-09-03 07:14) answered all 20 `evaluate_model` and
 * both `screenshot` calls with `This Tau Host could not render main.scad:
 * Runtime render failed` on a valid OpenSCAD file, and no vertical caught it.
 *
 * This one does. The model is the live proof's own hex nut, and the probe runs
 * in its own process because a TypeScript runtime child needs a tsx parent
 * (`fixtures/render-child-probe.ts`).
 *
 * Root cause and status of the failure it pins:
 * `docs/research/agent-host-transports-and-offline.md` § "Addendum:
 * FIX-DAEMON-RENDER".
 */

import { testToolCallId } from '#wire-ids.fixture.js';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNodeVmFileSystem } from 'geospec/runner/node';
import { Engine, initialize } from 'geospec-engine/wasm';
import { createNativeGeoSpecRunner } from 'geospec/runner/native';
import type { RuntimeClient } from '@taucad/runtime/client';
import { buildImageWarmup } from '@taucad/agent-tools/runtime';

import { createHostToolRegistry } from '#agent-tools.js';
import type { HostRuntimeClient } from '#agent-tools.js';
import { writeHostCredential } from '#credential-store.js';
import { rendererUnavailable } from '#fixtures/renderer-availability.js';
import { startHostDaemon } from '#host-daemon.js';
import * as projectHosts from '#project-host.js';
import type * as runtimeChildSupervisor from '#runtime-child-supervisor.js';
import type { RuntimeChildHandle } from '#runtime-child-supervisor.js';
import { pairedDeviceIdSchema } from '@taucad/project-core/paired-device-id';

/* Observe every runtime child the daemon starts, without changing it. */
const runtimeChildren = vi.hoisted(() => [] as RuntimeChildHandle[]);
vi.mock('#runtime-child-supervisor.js', async (importOriginal) => {
  const original = await importOriginal<typeof runtimeChildSupervisor>();
  return {
    ...original,
    startRuntimeChild: async (
      options: Parameters<typeof original.startRuntimeChild>[0],
    ): Promise<RuntimeChildHandle> => {
      const handle = await original.startRuntimeChild(options);
      runtimeChildren.push(handle);
      return handle;
    },
  };
});

/* Observe the admission and per-root runtime client the daemon hands its project host, without changing them. */
const projectHostSpy = vi.spyOn(projectHosts, 'createProjectHost');

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const probePath = resolve(here, 'fixtures/render-child-probe.ts');
const tsxCliPath = fileURLToPath(import.meta.resolve('tsx/cli'));

/** The `main.scad` the live daemon refused to render. */
const hexNut = 'difference(){ cylinder(d=34,h=14,$fn=6); cylinder(d=8,h=16,$fn=32); }\n';

/* A bundled TypeScript entry, because the reported stale verdicts were served from a retained
 * *bundle*: a kernel that re-reads its own entry (OpenSCAD) cannot show the defect. */
const brokenModel =
  "import { makeCylinder } from 'replicad';\nexport default () => makeCylinder(5, 20).notAMethod();\n";
const repairedModel = "import { makeCylinder } from 'replicad';\nexport default () => makeCylinder(5, 20);\n";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

type ProbeOutcome = { readonly isError: boolean; readonly content: unknown };

const probe = async (workspaceRoot: string, targetFile: string, repairedSource?: string): Promise<ProbeOutcome> => {
  const answers = await probeSequence(workspaceRoot, targetFile, repairedSource);
  return answers[0]!;
};

/** Every `PROBE`/`PROBE2` answer the driver printed, in order. */
const probeSequence = async (
  workspaceRoot: string,
  targetFile: string,
  repairedSource?: string,
): Promise<ProbeOutcome[]> => {
  const argv = [tsxCliPath, probePath, workspaceRoot, targetFile];
  if (repairedSource !== undefined) {
    argv.push(repairedSource);
  }
  const child = spawn(process.execPath, argv, {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const chunks: string[] = [];
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => chunks.push(chunk));
  child.stderr.on('data', (chunk: string) => chunks.push(chunk));
  const exitCode = await new Promise<number | undefined>((resolve) => {
    child.once('exit', (code) => {
      resolve(code ?? undefined);
    });
  });
  const output = chunks.join('');
  const answers = output
    .split('\n')
    .filter((entry) => entry.startsWith('PROBE ') || entry.startsWith('PROBE2 '))
    .map((entry) => JSON.parse(entry.slice(entry.indexOf(' ') + 1)) as ProbeOutcome);
  if (answers.length === 0) {
    throw new Error(`render probe produced no answer (exit ${String(exitCode)}):\n${output}`);
  }
  return answers;
};

describe('runtime child render (from source)', () => {
  it('answers evaluate_model for a valid model on the supervised child', { timeout: 120_000 }, async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-render-'));
    roots.push(workspaceRoot);
    await writeFile(join(workspaceRoot, 'main.scad'), hexNut, 'utf8');

    const outcome = await probe(workspaceRoot, 'main.scad');

    expect(outcome.isError, JSON.stringify(outcome.content)).toBe(false);
    expect(JSON.stringify(outcome.content)).toContain('"status":"ready"');
  });

  it('names the reason it could not render, never an invented one', { timeout: 120_000 }, async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-render-'));
    roots.push(workspaceRoot);
    await writeFile(join(workspaceRoot, 'main.scad'), 'this is not OpenSCAD @@@\n', 'utf8');

    const outcome = await probe(workspaceRoot, 'main.scad');

    /* A geometry error is a verdict, not a host failure: it comes back as a
     * successful tool call carrying the kernel's own issues. What must never
     * come back is `Runtime render failed` — the placeholder
     * `runtime-client-core` invents when a terminal error state arrives with
     * nothing to say. */
    expect(JSON.stringify(outcome.content)).not.toContain('Runtime render failed');
  });

  it('answers the repaired source, not the failure it already reported', { timeout: 120_000 }, async () => {
    /* The reported desktop sequence, on the daemon's own vertical: one
     * `evaluate_model` on a broken model, an edit that fixes it, and a
     * second `evaluate_model` on the same registry and runtime client. */
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-render-'));
    roots.push(workspaceRoot);
    await writeFile(join(workspaceRoot, 'main.ts'), brokenModel, 'utf8');

    const [broken, repaired] = await probeSequence(workspaceRoot, 'main.ts', repairedModel);

    expect(JSON.stringify(broken?.content)).not.toContain('"status":"ready"');
    expect(repaired, 'the driver printed no second answer').toBeDefined();
    expect(repaired?.isError, JSON.stringify(repaired?.content)).toBe(false);
    expect(JSON.stringify(repaired?.content)).toContain('"status":"ready"');
  });
});

/*
 * One realm per agent root (kernel-realm-shared-state blueprint, WP-B4,
 * invariant I8; operator ruling Q8).
 *
 * The daemon gives each agent root (and each relay session) its own
 * sandboxed runtime child process. With one child for every root, replicad's
 * module-level OpenCASCADE binding belongs to whichever root initialised last,
 * so an earlier root's shapes meet a foreign heap (`KERNEL_BINDING_FAILED`),
 * one root's runaway model blocks every root, and one child exit ends them
 * all. These cases drive the real daemon over the real CLI child from source:
 * the served workspace is root A, and every other root is admitted the way a
 * candidate checkout is.
 */

const replicadBox = (x: number, y: number, z: number): string =>
  `import { makeBaseBox } from 'replicad';\nexport default () => makeBaseBox(${String(x)}, ${String(y)}, ${String(z)});\n`;

/** Never returns: the box keeps the replicad import live through bundling. */
const hungModel =
  "import { makeBaseBox } from 'replicad';\nexport default () => { const box = makeBaseBox(1, 1, 1); while (box) { /* hang */ } return box; };\n";

type RuntimeDocument = ReturnType<RuntimeClient['open']>;

/** A daemon serving `workspace` (root A) over the CLI's source runtime child, with no relay to reach. */
const startSourceDaemon = async (workspaceSource: string) => {
  const directory = await mkdtemp(join(tmpdir(), 'tau-host-realm-'));
  roots.push(directory);
  const workspaceRoot = join(directory, 'workspace');
  await mkdir(workspaceRoot);
  await writeFile(join(workspaceRoot, 'main.ts'), workspaceSource, 'utf8');
  const originalDirectory = process.cwd();
  const originalExecArgv = process.execArgv;
  process.env['TAU_CONFIG_DIR'] = directory;
  process.chdir(repoRoot);
  /* The supervisor forks a `.ts` child only from a tsx-carrying parent, and the daemon starts one per root. */
  process.execArgv = [...originalExecArgv, '--import', 'tsx'];
  await writeHostCredential({
    v: 1,
    deviceId: pairedDeviceIdSchema.parse('device-1'),
    credential: 'secret-credential-value-that-never-enters-a-url',
  });
  projectHostSpy.mockClear();
  const childrenBefore = runtimeChildren.length;
  const daemon = startHostDaemon({
    /* Nothing listens: the agent channel and its runtime clients serve without a relay. */
    relayUrl: new URL('http://127.0.0.1:1'),
    runtimeHost: { modulePath: resolve(here, '../../cli/src/host-runtime-child.ts') },
    imageRuntime: { modulePath: resolve(here, '../../cli/src/image-runtime.worker.ts') },
    agent: {
      workspaceRoot,
      gatewayBaseUrl: 'http://127.0.0.1:1',
      model: { id: 'fixture-model', contextWindow: 1000 },
      systemPrompt: 'You are a fixture.',
      token: 'daemon-agent-token-with-at-least-32-characters',
      port: 0,
      testModel: false,
    },
  });
  await daemon.ready;
  /* The run loop starts and closes a version-probe child after `ready`. Let it finish, so a case can name each
   * root's child by the order its first use started it. */
  await vi.waitFor(
    () => {
      expect(runtimeChildren.length).toBeGreaterThan(childrenBefore);
    },
    { timeout: 60_000 },
  );
  await runtimeChildren[childrenBefore]?.closed;
  const options = projectHostSpy.mock.calls.at(-1)?.[0];
  if (options === undefined) {
    throw new TypeError('Expected the daemon to open a project host.');
  }
  return {
    workspaceRoot,
    /** Admit another root, as a candidate checkout is, holding `source` as its `main.ts`. */
    admitRoot: async (
      name: string,
      source: string,
    ): Promise<{ readonly root: string; readonly release: () => void }> => {
      const root = join(directory, name);
      await mkdir(root);
      await writeFile(join(root, 'main.ts'), source, 'utf8');
      return { root, release: options.fileSystem.admit(root) };
    },
    /** The daemon's image-only runtime, as `screenshot` gets it. */
    imageClient: options.imageClient,
    /** Admit an existing root again; returns its release. */
    admit: options.fileSystem.admit,
    /** The root's daemon-owned runtime client, as the geometry tools get it. */
    clientFor: async (root: string): Promise<RuntimeClient> =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the daemon creates a full runtime client; the project host only narrows its type.
      (await options.runtimeClient(root)) as unknown as RuntimeClient,
    close: async (): Promise<void> => {
      try {
        await daemon.close();
      } finally {
        process.execArgv = originalExecArgv;
        process.chdir(originalDirectory);
        delete process.env['TAU_CONFIG_DIR'];
      }
    },
  };
};

const withTimeout = async <Value>(promise: Promise<Value>, milliseconds: number, label: string): Promise<Value> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} did not settle within ${String(milliseconds)} ms`));
        }, milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const issuesOf = (issues: ReadonlyArray<{ readonly code: string; readonly message: string }>): string =>
  issues
    .map(({ code, message }) => `${code}: ${message}`)
    .join('; ')
    .slice(0, 240);

/** `'ok'`, or the reason the step failed — collected so one run shows the whole matrix. */
const step = async (label: string, action: () => Promise<string>, milliseconds = 60_000): Promise<string> => {
  try {
    return await withTimeout(action(), milliseconds, label);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

const render = async (document: RuntimeDocument): Promise<string> => {
  const outcome = await document.view().rendering();
  if (outcome.superseded) {
    return 'superseded';
  }
  return outcome.rendering.success ? 'ok' : issuesOf(outcome.rendering.issues);
};

/* The WASM engine, not the NAPI binding: CI ships the binding only to its Darwin lane, and the Linux lanes that run
 * this suite carry the WASM product. */
const loadWasm = async (): Promise<void> => {
  const bytes = await readFile(createRequire(import.meta.url).resolve('geospec-engine/wasm-binary'));
  await initialize(new Uint8Array(bytes));
};
let wasmReady: Promise<void> | undefined;
const initializeWasm = async (): Promise<void> => {
  wasmReady ??= loadWasm();
  await wasmReady;
};

/**
 * The document's STEP export, re-imported through GeoSpec's STEP reader on the WASM engine and held to `size`.
 * Returns the size on a pass, so the per-step log reads as the measured box.
 */
const stepSize = async (document: RuntimeDocument, size: readonly [number, number, number]): Promise<string> => {
  const exported = await document.export('step');
  if (!exported.success) {
    return issuesOf(exported.issues);
  }
  const root = await mkdtemp(join(tmpdir(), 'tau-host-step-'));
  roots.push(root);
  const stepPath = join(root, 'export.step');
  await writeFile(stepPath, exported.files[0].bytes);
  await writeFile(
    join(root, 'size.geospec.ts'),
    [
      "import { it, expectGeo } from 'geospec';",
      "import { loadModel } from 'geospec/model';",
      "it('re-imported STEP size', async () => {",
      `  const model = await loadModel({ source: ${JSON.stringify(stepPath)}, format: 'step' });`,
      `  expectGeo(model).toHaveBoundingBox({ size: ${JSON.stringify(size)}, tolerance: 1e-3 });`,
      '});',
      '',
    ].join('\n'),
  );
  await initializeWasm();
  const engine = new Engine();
  const runner = createNativeGeoSpecRunner({
    filesystem: createNodeVmFileSystem(root),
    nativeAssertions: { engine },
    model: {
      projectPath: root,
      readSource: async (source) => {
        if (typeof source !== 'string') {
          throw new TypeError('Only path sources are read from disk.');
        }
        return new Uint8Array(await readFile(source));
      },
    },
  });
  try {
    const result = await runner.run({ files: ['size.geospec.ts'] });
    if (result.passed !== 1) {
      return `STEP did not re-import at ${size.join('x')}: ${JSON.stringify(result).slice(0, 240)}`;
    }
    return size.map((value) => value.toFixed(3)).join('x');
  } finally {
    await runner.close();
    engine.close();
  }
};

const exportsGlb = async (document: RuntimeDocument): Promise<string> => {
  const exported = await document.export('glb');
  return exported.success ? 'ok' : issuesOf(exported.issues);
};

describe('daemon runtime child per agent root (from source)', () => {
  it.skipIf(rendererUnavailable !== undefined)(
    'answers screenshot on its own image runtime, beside the root runtime child (PERF-10)',
    { timeout: 300_000 },
    async () => {
      const daemon = await startSourceDaemon(replicadBox(10, 20, 30));
      try {
        expect(daemon.imageClient).toBeDefined();
        const registry = createHostToolRegistry({
          workspaceRoot: daemon.workspaceRoot,
          // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the daemon casts the same way (host-daemon.ts).
          runtimeClient: async (root) => (await daemon.clientFor(root)) as unknown as HostRuntimeClient,
          ...(daemon.imageClient === undefined ? {} : { imageClient: daemon.imageClient }),
          geospecRunner: false,
        });

        const outcome = await registry.invoke({
          toolCallId: testToolCallId('daemon-screenshot'),
          toolName: 'screenshot',
          input: { targetFile: 'main.ts', angles: ['isometric'] },
          signal: new AbortController().signal,
        });

        expect(outcome.isError, JSON.stringify(outcome.content)).toBe(false);
        expect(JSON.stringify(outcome.content)).toContain('data:image/webp;base64,');
      } finally {
        await daemon.close();
      }
    },
  );

  it.skipIf(rendererUnavailable !== undefined)(
    'renders an export and a project STEP on send on its image runtime, beside the root runtime child (R9)',
    { timeout: 300_000 },
    async () => {
      const daemon = await startSourceDaemon(replicadBox(10, 20, 30));
      try {
        const { imageClient } = daemon;
        if (imageClient === undefined) {
          throw new TypeError('Expected the daemon to start an image runtime.');
        }
        /* Every render goes through the image runtime; the root's runtime child is never asked to transcode. */
        const transcodes: string[] = [];
        const warmups: number[] = [];
        const renders: number[] = [];
        const outcomes: string[] = [];
        const registry = createHostToolRegistry({
          workspaceRoot: daemon.workspaceRoot,
          runtimeClient: async (root) => {
            const client = await daemon.clientFor(root);
            return new Proxy(client, {
              get: (target, key, receiver): unknown =>
                key === 'transcode'
                  ? () => {
                      throw new Error('The runtime child rendered an image.');
                    }
                  : Reflect.get(target, key, receiver),
            }) as unknown as HostRuntimeClient;
          },
          imageClient: async () => {
            const client = await imageClient();
            return {
              transcode: async (input) => {
                /* A warm-up render starts the renderer and is never shown. */
                const warmup = input.files[0]?.bytes.byteLength === buildImageWarmup().content.byteLength;
                const started = performance.now();
                const result = await client.transcode(input);
                if (warmup) {
                  warmups.push(Math.round(performance.now() - started));
                } else {
                  transcodes.push(`${input.from}->${input.to}`);
                  renders.push(Math.round(performance.now() - started));
                }
                return result;
              },
            };
          },
          geospecRunner: false,
          recordRenderOutcome: (event) => outcomes.push(`${event.tool}:${event.outcome}`),
        });
        const call = async (
          toolCallId: string,
          toolName: string,
          input: Parameters<typeof registry.invoke>[0]['input'],
        ) => {
          const started = performance.now();
          const outcome = await registry.invoke({
            toolCallId: testToolCallId(toolCallId),
            toolName,
            input,
            signal: new AbortController().signal,
          });
          return { ...outcome, ms: Math.round(performance.now() - started) };
        };
        const webpAt = async (path: string): Promise<string> => {
          const bytes = await readFile(join(daemon.workspaceRoot, path));
          return `${bytes.subarray(0, 4).toString('latin1')}${bytes.subarray(8, 12).toString('latin1')}`;
        };

        /* The first transcode starts the image runtime's renderer: 1.2 to 2.4 s on this 4-core lavapipe host, more than
         * a cold export's 2 s render budget. The export starts it with a warm-up render while the model builds, so even
         * the cold export's render is made. */
        const cold = await call('export-cold', 'export_model', { targetFile: 'main.ts', to: 'stl' });
        expect(cold.isError, JSON.stringify(cold.content)).toBe(false);
        expect(outcomes[0]).toBe('export_model:made');
        const exported = await call('export-stl', 'export_model', { targetFile: 'main.ts', to: 'stl' });
        expect(exported.isError, JSON.stringify(exported.content)).toBe(false);
        const stlRender = (exported.content as { render?: { path: string } }).render;
        expect(outcomes.slice(1)).toEqual(['export_model:made']);
        expect(stlRender?.path).toBe('.tau/artifacts/export-stl__main.ts-stl/main.stl.render.webp');
        expect(await webpAt(stlRender!.path)).toBe('RIFFWEBP');

        /* A STEP in the project that nobody exported in this call: sent, it is imported and rendered on send. */
        const step = await call('export-step', 'export_model', { targetFile: 'main.ts', to: 'step' });
        expect(step.isError, JSON.stringify(step.content)).toBe(false);
        const stepArtifact = (step.content as { files: Array<{ artifactPath: string }> }).files[0]!.artifactPath;
        await writeFile(
          join(daemon.workspaceRoot, 'plate.step'),
          await readFile(join(daemon.workspaceRoot, stepArtifact)),
        );
        const sendStep = async (toolCallId: string) => {
          const reply = await call(toolCallId, 'send_files', {
            caption: 'Box as STEP',
            files: [{ path: 'plate.step' }],
          });
          expect(reply.isError, JSON.stringify(reply.content)).toBe(false);
          /* Rendered or not, the call answers inside the render budget. */
          expect(reply.ms).toBeLessThan(2500);
          return reply;
        };
        /* The first send also loads the STEP import kernel on the image runtime. Where that cold load passes the budget
         * (a slower runner), the receipt carries no render and the outcome says `timeout`; the next send is warm and
         * must render. */
        const first = await sendStep('send-1');
        const firstOutcome = outcomes.at(-1);
        /* A render that failed for another reason names it: the STEP opened on the root's runtime child, as the send did. */
        const reason =
          firstOutcome === 'send_files:made' || firstOutcome === 'send_files:timeout'
            ? ''
            : await (async () => {
                const client = await daemon.clientFor(daemon.workspaceRoot);
                const document = client.open({
                  source: { path: 'plate.step' },
                  watch: false,
                });
                try {
                  return await withTimeout(render(document), 60_000, 'plate.step render');
                } catch (error) {
                  return error instanceof Error ? error.message : String(error);
                } finally {
                  document.close();
                }
              })();
        expect(['send_files:made', 'send_files:timeout'], reason).toContain(firstOutcome);
        const sentId = firstOutcome === 'send_files:made' ? 'send-1' : 'send-2';
        const sent = sentId === 'send-1' ? first : await sendStep(sentId);
        const [plate] = (sent.content as { files: Array<{ render?: { path: string } }> }).files;
        expect(plate?.render?.path).toBe(`.tau/artifacts/${sentId}__send/1-plate.step.render.webp`);
        expect(await webpAt(plate!.render!.path)).toBe('RIFFWEBP');
        expect(outcomes.slice(1, 3)).toEqual(['export_model:made', 'export_model:made']);
        expect(outcomes.at(-1)).toBe('send_files:made');
        /* Every image is rendered from a GLB on the image runtime, never on the root child. */
        expect(transcodes.length).toBeGreaterThanOrEqual(4);
        expect(new Set(transcodes)).toEqual(new Set(['glb->webp']));
        /* One warm-up as each export and the send start, never two at once. */
        expect(warmups.length).toBeGreaterThanOrEqual(1);
        expect(warmups.length).toBeLessThanOrEqual(4);
        console.log(
          `[render] cold export ${String(cold.ms)} ms (${outcomes[0]!}, render ${String(renders[0])} ms), warm-ups ${warmups.join('/')} ms, warm export ${String(exported.ms)} ms, step export ${String(step.ms)} ms, send ${String(first.ms)} ms (${firstOutcome ?? 'none'})`,
        );
      } finally {
        await daemon.close();
      }
    },
  );

  it('renders and STEP-exports two replicad roots interleaved and concurrently', { timeout: 300_000 }, async () => {
    const daemon = await startSourceDaemon(replicadBox(10, 20, 30));
    const log: Record<string, string> = {};
    try {
      const rootA = daemon.workspaceRoot;
      const { root: rootB } = await daemon.admitRoot('root-b', replicadBox(12, 24, 36));
      const clientA = await daemon.clientFor(rootA);
      const clientB = await daemon.clientFor(rootB);
      let documentA = clientA.open({ source: { path: 'main.ts' }, watch: false });
      const documentB = clientB.open({ source: { path: 'main.ts' }, watch: false });

      log['1 render A'] = await step('render A', async () => render(documentA));
      log['2 render B'] = await step('render B', async () => render(documentB));
      log['3 STEP A after B'] = await step('STEP A after B', async () => stepSize(documentA, [10, 20, 30]));
      log['4 GLB A after B'] = await step('GLB A after B', async () => exportsGlb(documentA));

      documentA.close();
      documentA = clientA.open({ source: { path: 'main.ts' }, watch: false });
      log['5 re-opened A render'] = await step('re-opened A render', async () => render(documentA));
      log['6 re-opened A STEP'] = await step('re-opened A STEP', async () => stepSize(documentA, [10, 20, 30]));

      documentA.close();
      await writeFile(join(rootA, 'main.ts'), replicadBox(14, 20, 30), 'utf8');
      documentA = clientA.open({ source: { path: 'main.ts' }, watch: false });
      log['7 edited A render'] = await step('edited A render', async () => render(documentA));
      log['8 edited A STEP'] = await step('edited A STEP', async () => stepSize(documentA, [14, 20, 30]));

      const [concurrentA, concurrentB] = await Promise.all([
        step('concurrent STEP A', async () => stepSize(documentA, [14, 20, 30])),
        step('concurrent STEP B', async () => stepSize(documentB, [12, 24, 36])),
      ]);
      log['9 concurrent STEP A'] = concurrentA;
      log['9 concurrent STEP B'] = concurrentB;
    } finally {
      await daemon.close();
    }

    expect(log).toEqual({
      '1 render A': 'ok',
      '2 render B': 'ok',
      '3 STEP A after B': '10.000x20.000x30.000',
      '4 GLB A after B': 'ok',
      '5 re-opened A render': 'ok',
      '6 re-opened A STEP': '10.000x20.000x30.000',
      '7 edited A render': 'ok',
      '8 edited A STEP': '14.000x20.000x30.000',
      '9 concurrent STEP A': '14.000x20.000x30.000',
      '9 concurrent STEP B': '12.000x24.000x36.000',
    });
  });

  it(
    "keeps serving other roots while one root's model hangs, and serves that root again after its release",
    { timeout: 300_000 },
    async () => {
      const daemon = await startSourceDaemon(replicadBox(12, 24, 36));
      const log: Record<string, string> = {};
      try {
        const rootB = daemon.workspaceRoot;
        const hung = await daemon.admitRoot('root-h', hungModel);
        const clientB = await daemon.clientFor(rootB);
        const documentB = clientB.open({ source: { path: 'main.ts' }, watch: false });
        log['1 render B'] = await step('render B', async () => render(documentB));

        const clientH = await daemon.clientFor(hung.root);
        const documentH = clientH.open({ source: { path: 'main.ts' }, watch: false });
        /* Settles only when its client closes: the model loops. `allSettled` observes that rejection. */
        const hungRendering = Promise.allSettled([documentH.view().rendering()]);
        /* Let the hung root's kernel initialise and enter its loop. */
        await delay(5000);

        log['2 STEP B while H hangs'] = await step(
          'STEP B while H hangs',
          async () => stepSize(documentB, [12, 24, 36]),
          30_000,
        );
        log['3 GLB B while H hangs'] = await step('GLB B while H hangs', async () => exportsGlb(documentB), 30_000);

        /* The last release of a checkout root closes its runtime, as a finished candidate turn does. */
        hung.release();
        await Promise.race([hungRendering, delay(15_000)]);
        await writeFile(join(hung.root, 'main.ts'), replicadBox(5, 6, 7), 'utf8');
        daemon.admit(hung.root);
        const clientH2 = await daemon.clientFor(hung.root);
        const documentH2 = clientH2.open({ source: { path: 'main.ts' }, watch: false });
        log['4 new client for H after release'] = await step(
          'new client for H after release',
          async () => stepSize(documentH2, [5, 6, 7]),
          60_000,
        );
      } finally {
        await daemon.close();
      }

      expect(log).toEqual({
        '1 render B': 'ok',
        '2 STEP B while H hangs': '12.000x24.000x36.000',
        '3 GLB B while H hangs': 'ok',
        '4 new client for H after release': '5.000x6.000x7.000',
      });
    },
  );

  it(
    "ends only the exited child's root, and serves that root again on its next use",
    { timeout: 300_000 },
    async () => {
      const daemon = await startSourceDaemon(replicadBox(10, 20, 30));
      try {
        const rootA = daemon.workspaceRoot;
        const { root: rootB } = await daemon.admitRoot('root-b', replicadBox(12, 24, 36));
        const clientA = await daemon.clientFor(rootA);
        const childA = runtimeChildren.at(-1);
        const clientB = await daemon.clientFor(rootB);
        const documentA = clientA.open({ source: { path: 'main.ts' }, watch: false });
        const documentB = clientB.open({ source: { path: 'main.ts' }, watch: false });
        expect([await render(documentA), await render(documentB)]).toEqual(['ok', 'ok']);

        await childA?.close();

        await vi.waitFor(
          () => {
            expect(clientA.lifecycleState).toBe('terminated');
          },
          { timeout: 15_000 },
        );
        expect(clientB.lifecycleState).not.toBe('terminated');
        expect(await stepSize(documentB, [12, 24, 36])).toBe('12.000x24.000x36.000');
        const replacement = await daemon.clientFor(rootA);
        expect(replacement).not.toBe(clientA);
        const replacementDocument = replacement.open({ source: { path: 'main.ts' }, watch: false });
        expect(await stepSize(replacementDocument, [10, 20, 30])).toBe('10.000x20.000x30.000');
      } finally {
        await daemon.close();
      }
    },
  );
});
