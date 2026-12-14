/**
 * SPIKE: the Omega Core kernel (`@taucad/omega`) through the runtime, after the S-01 pattern.
 * Record: docs/research/omega-core-kernel-post-implementation-blueprint.md. Disposable evidence, not production.
 *
 * Drives the S-10 models (blend, brushed_and_turned, sandworm) and a broken model through the public client with the
 * real worker inside the native sandbox, for the shipped compile-only shape and, when its layer exists, the full
 * (cgo) shape. Writes every envelope and measurement to `out/omega-spike/` for the validators (naga-wasm, Dawn) that
 * run outside the workspace.
 *
 * It lives in this package, not beside S-01 in `packages/runtime-testing/spikes/`: this package already depends on
 * `@taucad/runtime-testing`, and a spike there importing this package by path closes a project cycle that fails this
 * package's lint (`@nx/enforce-module-boundaries`).
 *
 * Needs `nx run omega:prepare-layer` first. The models are not in the workspace (the sandworm's licence is not
 * Tau's to redistribute): `TAU_OMEGA_MODELS` names their directory. It runs only when asked, from this package:
 *   TAU_OMEGA_SPIKE=1 pnpm vitest run spikes/omega-kernel.spike.test.ts
 */
/* oxlint-disable no-loop-func, no-unmodified-loop-condition, promise/param-names, typescript/consistent-type-assertions, typescript/no-unnecessary-condition -- disposable spike: sequential timing loops over closures, kept readable. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { RuntimeLogger } from '@taucad/runtime/types';
import { defineRuntime } from '@taucad/runtime/worker';
import { createTestRuntimeClient } from '@taucad/runtime-testing';

import { omega } from '#index.js';
import { omegaNative } from '#native.js';
import { nativeKernelOptions, nativeWorkerAvailable, prepareOmegaLayer, workspaceRoot } from '#omega-native.fixture.js';
import { OmegaSession } from '#omega-session.js';
import { omegaCompilationSchema, omegaDescriptionSchema } from '#omega.protocol.js';

const modelsRoot = process.env['TAU_OMEGA_MODELS'] ?? '/home/user/spikes/group-e/s10/models';
const models = ['blend', 'brushed_and_turned', 'sandworm'] as const;
const available =
  process.env['TAU_OMEGA_SPIKE'] === '1' &&
  nativeWorkerAvailable &&
  models.every((name) => existsSync(join(modelsRoot, `${name}.gsl`)));
const outRoot = resolve(workspaceRoot, 'out/omega-spike');
const fullRecord = resolve(workspaceRoot, 'out/omega-layer-full/linux-x64-full/tau-layer.json');
const fullAvailable = available && process.platform === 'linux' && process.arch === 'x64' && existsSync(fullRecord);

const files: Record<string, string> = available
  ? {
      ...Object.fromEntries(
        models.map((name) => [`${name}.gsl`, readFileSync(join(modelsRoot, `${name}.gsl`), 'utf8')]),
      ),
      'syntax_error.gsl': '@scene(8, 0.4)\n\nreturn sphere(1;\n',
    }
  : {};

const results: Record<string, unknown> = { host: `${process.platform}-${process.arch}`, node: process.version };
const round = (value: number): number => Math.round(value * 10) / 10;
const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const timed = async <Result>(run: () => Promise<Result>): Promise<[Result, number]> => {
  const started = performance.now();
  const value = await run();
  return [value, round(performance.now() - started)];
};

type Closure = typeof nativeKernelOptions;
const runtimeFor = (closure: Closure, boundsBudget: number) =>
  defineRuntime({
    plugins: [omega({ kernels: { default: { closure, requestTimeout: 300_000, boundsBudget } } })],
  });

const exercise = async (shape: string, closure: Closure, boundsBudget: number): Promise<Record<string, unknown>> => {
  const runtime = runtimeFor(closure, boundsBudget);
  const report: Record<string, unknown> = {};
  for (const name of models) {
    const path = `${name}.gsl`;
    // A new client per model: the first rendering pays sandbox start, process start, handshake and compile.
    const client = createTestRuntimeClient({ runtime, files });
    try {
      const render = async (parameters?: Record<string, unknown>) => {
        const document = client.open({ source: { path }, watch: false, ...(parameters ? { parameters } : {}) });
        const view = document.view('field');
        try {
          const outcome = await view.rendering();
          if (outcome.superseded) {
            throw new Error('superseded');
          }
          return outcome.rendering;
        } finally {
          view.close();
          document.close();
        }
      };
      // oxlint-disable-next-line no-await-in-loop -- one model at a time, so the timings do not overlap.
      const [described, describeCold] = await timed(async () => client.describe({ source: { path } }));
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const [first, firstRender] = await timed(async () => render());
      if (!described.success || !first.success || typeof first.artifact.content !== 'string') {
        throw new Error(`${shape} ${name}: ${JSON.stringify(first.issues)}`);
      }
      const envelope = JSON.parse(first.artifact.content) as {
        module: { code: string; hash: string; entries: Record<string, string> };
        uniforms: { members: Array<{ name: string }>; values: Record<string, number>; hash: string };
        bounds: { min: number[]; max: number[] };
        distance: unknown;
      };
      mkdirSync(outRoot, { recursive: true });
      writeFileSync(join(outRoot, `${name}.${shape}.envelope.json`), first.artifact.content);
      const [slider] = Object.keys(described.parameters.defaults);
      const moved: number[] = [];
      let movedHashEqual = true;
      for (let index = 0; index < 5 && slider !== undefined; index += 1) {
        const schema = (
          described.parameters.schema as { properties: Record<string, { minimum: number; maximum: number }> }
        ).properties[slider]!;
        const value = schema.minimum + ((schema.maximum - schema.minimum) * (index + 1)) / 7;
        // oxlint-disable-next-line no-await-in-loop -- sequential by design.
        const [rendering, elapsed] = await timed(async () => render({ [slider]: value }));
        moved.push(elapsed);
        movedHashEqual &&=
          rendering.success &&
          typeof rendering.artifact.content === 'string' &&
          (JSON.parse(rendering.artifact.content) as typeof envelope).module.hash === envelope.module.hash;
      }
      report[name] = {
        describeCold,
        firstRender,
        sliderRenderMedian: median(moved),
        sliderRenders: moved,
        moduleHashStableAcrossSliderValues: movedHashEqual,
        mimeType: first.artifact.mimeType,
        envelopeBytes: Buffer.byteLength(first.artifact.content),
        moduleBytes: Buffer.byteLength(envelope.module.code),
        moduleHash: envelope.module.hash,
        entries: envelope.module.entries,
        slots: envelope.uniforms.members.length,
        parameters: Object.keys(described.parameters.defaults).length,
        bounds: envelope.bounds,
        distance: envelope.distance,
        issues: first.issues.map(({ severity, code, message, details }) => ({
          severity,
          code,
          reason: (details as { reason?: string; workerCode?: string } | undefined)?.reason,
          workerCode: (details as { workerCode?: string } | undefined)?.workerCode,
          message,
        })),
      };
    } finally {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await client.shutdown();
    }
  }
  return report;
};

describe.runIf(available)('SPIKE: the Omega kernel on the S-10 models', () => {
  afterAll(() => {
    mkdirSync(outRoot, { recursive: true });
    writeFileSync(join(outRoot, 'results.json'), `${JSON.stringify(results, undefined, 2)}\n`);
  });

  it('renders field envelopes from the compile-only worker', async () => {
    const report = await exercise('compile', nativeKernelOptions, 2000);
    results['compile'] = report;

    for (const name of models) {
      expect(report[name]).toMatchObject({
        mimeType: 'model/vnd.tau.field+json',
        moduleHashStableAcrossSliderValues: true,
      });
    }
  }, 600_000);

  it('reports the broken model as one located compilation issue', async () => {
    const client = createTestRuntimeClient({ runtime: runtimeFor(nativeKernelOptions, 2000), files });
    try {
      const document = client.open({ source: { path: 'syntax_error.gsl' }, watch: false });
      const view = document.view('field');
      const [outcome, elapsed] = await timed(async () => view.rendering());
      view.close();
      document.close();
      if (outcome.superseded) {
        throw new Error('superseded');
      }
      results['syntaxError'] = { elapsed, success: outcome.rendering.success, issues: outcome.rendering.issues };

      expect(outcome.rendering.success).toBe(false);
      expect(outcome.rendering.issues).toMatchObject([
        {
          type: 'compilation',
          severity: 'error',
          location: { fileName: 'syntax_error.gsl', startLineNumber: 3, startColumn: 16 },
        },
      ]);
    } finally {
      await client.shutdown();
    }
  }, 120_000);

  it('measures the worker directly: start, warm describe and compile, gradients, resident memory, idle', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tau-omega-spike-')));
    const workspacePath = join(root, 'workspace');
    const artifactPath = join(root, 'artifacts');
    mkdirSync(workspacePath);
    mkdirSync(artifactPath);
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(workspacePath, name), text);
    }
    const log: string[] = [];
    const write = (message: string): void => {
      log.push(message);
    };
    const session = new OmegaSession({
      ...nativeKernelOptions,
      workspacePath,
      artifactPath,
      requestTimeout: 300_000,
      maxArtifactBytes: 64 * 1024 * 1024,
      logger: { log: write, debug: write, trace: write, warn: write, error: write } as unknown as RuntimeLogger,
    });
    const { signal } = new AbortController();
    const worker: Record<string, unknown> = {};
    let revision = 0;
    try {
      const [, start] = await timed(async () =>
        session.request({
          method: 'describe',
          params: { entryPath: 'blend.gsl', revision: 'start' },
          schema: omegaDescriptionSchema,
          signal,
        }),
      );
      worker['startToFirstDescribe'] = start;
      worker['ready'] = session.ready;
      worker['residentAfterStart'] = await session.sampleResident();
      for (const name of models) {
        const describes: number[] = [];
        const compiles: number[] = [];
        const assembles: number[] = [];
        let responseBytes = 0;
        for (let index = 0; index < 5; index += 1) {
          revision += 1;
          // oxlint-disable-next-line no-await-in-loop -- sequential timings.
          const [, describeElapsed] = await timed(async () =>
            session.request({
              method: 'describe',
              params: { entryPath: `${name}.gsl`, revision: String(revision) },
              schema: omegaDescriptionSchema,
              signal,
            }),
          );
          revision += 1;
          // oxlint-disable-next-line no-await-in-loop -- sequential timings.
          const [compiled, compileElapsed] = await timed(async () =>
            session.request({
              method: 'compile',
              params: { entryPath: `${name}.gsl`, revision: String(revision) },
              schema: omegaCompilationSchema,
              signal,
            }),
          );
          describes.push(describeElapsed);
          compiles.push(compileElapsed);
          assembles.push(compiled.timings.assemble);
          responseBytes = Buffer.byteLength(JSON.stringify(compiled));
        }
        // Same revision again: the worker's assembly cache answers.
        // oxlint-disable-next-line no-await-in-loop -- sequential timings.
        const [cached, cachedElapsed] = await timed(async () =>
          session.request({
            method: 'compile',
            params: { entryPath: `${name}.gsl`, revision: String(revision) },
            schema: omegaCompilationSchema,
            signal,
          }),
        );
        revision += 1;
        // oxlint-disable-next-line no-await-in-loop -- sequential timings.
        const [gradient, gradientElapsed] = await timed(async () =>
          session.request({
            method: 'compile',
            params: { entryPath: `${name}.gsl`, revision: String(revision), gradient: true },
            schema: omegaCompilationSchema,
            signal,
          }),
        );
        worker[name] = {
          describeMedian: median(describes),
          compileMedian: median(compiles),
          assembleMedian: round(median(assembles)),
          cachedCompile: cachedElapsed,
          cacheHit: cached.timings.cacheHit,
          responseBytes,
          gradientCompile: gradientElapsed,
          gradientModuleBytes: Buffer.byteLength(gradient.wgsl),
          // oxlint-disable-next-line no-await-in-loop -- sequential samples.
          residentAfter: await session.sampleResident(),
        };
      }
      // Process lifetime: the worker stays up with no request and answers at warm speed afterwards.
      await new Promise((done) => {
        setTimeout(done, 5000);
      });
      revision += 1;
      const [, afterIdle] = await timed(async () =>
        session.request({
          method: 'describe',
          params: { entryPath: 'blend.gsl', revision: String(revision) },
          schema: omegaDescriptionSchema,
          signal,
        }),
      );
      worker['describeAfterIdle'] = afterIdle;
      // The new revision reset the assembly cache, which hands freed heap back once the worker retains enough.
      await new Promise((resolve) => {
        setTimeout(resolve, 1000);
      });
      worker['residentAfterIdle'] = await session.sampleResident();
      const [, shutdown] = await timed(async () => session.cleanup());
      worker['shutdown'] = shutdown;
      worker['stderrLines'] = log.length;
      results['worker'] = worker;

      expect(worker['describeAfterIdle']).toBeLessThan(Number(worker['startToFirstDescribe']));
    } finally {
      await session.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  }, 600_000);

  it.runIf(fullAvailable)(
    'adds evaluator bounds and a GLB export with the full worker',
    async () => {
      const receipt = await prepareOmegaLayer(
        fullRecord,
        'out/cache/omega/full-store',
        resolve(workspaceRoot, 'out/omega-layer-full/seed'),
      );
      const closure = omegaNative.optionsFromClosure(receipt);
      const report = await exercise('full', closure, 5000);
      const exports: Record<string, unknown> = {};
      const client = createTestRuntimeClient({ runtime: runtimeFor(closure, 5000), files });
      try {
        for (const name of ['blend', 'brushed_and_turned'] as const) {
          const document = client.open({ source: { path: `${name}.gsl` }, watch: false });
          try {
            // oxlint-disable-next-line no-await-in-loop -- sequential timings.
            const [exported, elapsed] = await timed(async () =>
              document.export('glb', { options: { subdivision: 6 } }),
            );
            exports[name] = exported.success
              ? {
                  elapsed,
                  file: exported.files[0]?.name,
                  bytes: exported.files[0]?.bytes.byteLength,
                  issues: exported.issues,
                }
              : { elapsed, issues: exported.issues };
            if (exported.success && exported.files[0] !== undefined) {
              expect(Buffer.from(exported.files[0].bytes.subarray(0, 4)).toString('latin1')).toBe('glTF');
            }
          } finally {
            document.close();
          }
        }
      } finally {
        await client.shutdown();
      }
      results['full'] = report;
      results['fullExports'] = exports;
      // The default: no search, only a box the document declares or the analysis derives.
      results['fullDeclaredOnly'] = await exercise('full-declared', closure, 0);

      expect(Object.keys(report)).toEqual([...models]);
    },
    900_000,
  );
});
