/**
 * A parameter record resolved by `resolveParameters` and declared `keyedBy: 'parameters'` is keyed through the
 * parameters it resolves, not its bytes: a record holding a value's default keys like no record at all, so an
 * editor revert reuses the open's build. A record that sets a value keys apart. A watched record change still
 * re-evaluates, though its bytes are not hashed.
 */

import { describe, it, expect, vi } from 'vitest';
import { KernelRuntimeWorker } from '#framework/kernel-runtime-worker.js';
import { defineRuntime } from '#worker/runtime-definition.js';
import { defineMiddlewareV2 as defineMiddleware } from '#middleware/runtime-middleware-v2.js';
import { defineKernelV2 as defineKernel } from '#types/runtime-kernel-v2.types.js';
/* oxlint-disable no-restricted-imports, import/extensions -- Runtime-private white-box fixture stays outside the package build graph. */
import {
  createGeometryFile,
  getTestFileSystem,
  initializeWorkerForTesting,
  seedTestFileSystem,
} from '../../test/support/kernel-worker.fixture.js';
import { runtimeDocumentIdSchema, runtimeRequestIdSchema, runtimeSubscriptionIdSchema } from '#types/runtime-ids.js';
/* oxlint-enable no-restricted-imports, import/extensions */

const entry = 'main.ts';
const record = 'main.ts.record.json';
const encoder = new TextEncoder();

const declaration = {
  schema: {
    $schema: 'https://json-structure.org/meta/extended/v0/#',
    $id: 'urn:taucad:test:keyed-parameters',
    $uses: ['JSONSchemaUnits'],
    name: 'KeyedParameters',
    type: 'object',
    properties: { width: { type: 'double' }, height: { type: 'double' } },
  },
  defaults: { width: 1, height: 5 },
} as const;

const createWorker = async (options: { preserves: boolean }) => {
  const builds: Array<Record<string, unknown>> = [];
  const keys: string[] = [];
  const kernel = defineKernel({
    id: 'keyed-kernel',
    extensions: ['ts'],
    detectImport: /from 'keyed-kernel'/,
    name: 'Keyed kernel',
    version: '1.0.0',
    views: { display: { title: 'Display', mimeType: 'image/svg+xml' } },
    exports: {},
    async initialize() {
      return {};
    },
    async resolve(input) {
      return { resolved: [input.entryPath], unresolved: [] };
    },
    async describe() {
      return { success: true, data: { parameters: declaration }, issues: [] };
    },
    async evaluate(input) {
      builds.push(input.parameters);
      return { handle: { width: Number(input.parameters['width']) } };
    },
    async render({ handle }) {
      return { content: `<svg xmlns="http://www.w3.org/2000/svg"><text>${String(handle.width)}</text></svg>` };
    },
  })();
  // The parameter-file resolver's shape: the record fills omitted values below the caller's.
  const recordResolver = defineMiddleware({
    id: 'record-resolver',
    name: 'RecordResolver',
    resolve() {
      return [{ path: record, affects: ['evaluate'], keyedBy: 'parameters' }];
    },
    async resolveParameters(input, services) {
      let stored: Record<string, unknown> = {};
      try {
        stored = JSON.parse(await services.filesystem.readFile(record, 'utf8')) as Record<string, unknown>;
      } catch {
        // No record: the caller's parameters stand.
      }
      return { ...stored, ...input.parameters };
    },
  })();
  // A cache stands here: it sees the evaluate key and hands parameters on untouched.
  const keyObserver = defineMiddleware({
    id: 'key-observer',
    name: 'KeyObserver',
    ...(options.preserves ? { preservesParameters: true } : {}),
    async wrapEvaluate(input, handler, runtime) {
      keys.push(runtime.dependencyHash);
      return handler(input);
    },
  })();
  await seedTestFileSystem({ [entry]: "import { box } from 'keyed-kernel';" });
  const worker = new KernelRuntimeWorker({
    runtime: defineRuntime({ kernels: [kernel], middleware: [recordResolver, keyObserver] }),
  });
  await initializeWorkerForTesting(worker);
  worker.setComputeBinding({ mode: 'memory' });
  let rendered = 0;
  worker.onRendered = () => {
    rendered++;
  };
  worker.handleOpenDocument({
    documentId: runtimeDocumentIdSchema.parse('doc'),
    intent: 0,
    file: createGeometryFile(entry),
    parameters: {},
    watch: true,
  });
  worker.handleOpenView({
    documentId: runtimeDocumentIdSchema.parse('doc'),
    subscriptionId: runtimeSubscriptionIdSchema.parse('view'),
    requestId: runtimeRequestIdSchema.parse('initial'),
    view: 'display',
  });
  await vi.waitFor(() => {
    expect(rendered).toBe(1);
  });
  /* The host writes the record and the watch re-evaluates, as the editor's committed edit does. */
  const persistRecord = async (values: Record<string, unknown>): Promise<void> => {
    const before = rendered;
    await getTestFileSystem().writeFile(record, encoder.encode(JSON.stringify(values)));
    await vi.waitFor(() => {
      expect(rendered).toBe(before + 1);
    });
  };
  return { worker, builds, keys, persistRecord };
};

describe('KernelWorker parameters keyed after resolution', () => {
  it('should key a record at its default like no record, and a record that sets a value apart', async () => {
    const { worker, builds, keys, persistRecord } = await createWorker({ preserves: true });
    try {
      await persistRecord({ width: 2 });
      await persistRecord({ width: 1 });
      await persistRecord({ width: 1, height: 5 });

      // The last record spells the same kernel input as the one before: the live build is reused, not rebuilt.
      expect(builds.map(({ width, height }) => [width, height])).toEqual([
        [1, 5],
        [2, 5],
        [1, 5],
      ]);
      expect(keys).toHaveLength(4);
      const [open, edit, revert, explicit] = keys;
      expect(edit).not.toBe(open);
      expect(revert).toBe(open);
      expect(explicit).toBe(open);
    } finally {
      await worker.cleanup();
    }
  });

  it('should not merge defaults into the key while an evaluate wrapper may read an omission', async () => {
    const { worker, builds, keys, persistRecord } = await createWorker({ preserves: false });
    try {
      await persistRecord({ width: 1 });

      expect(builds.map(({ width }) => width)).toEqual([1, 1]);
      // `{}` and `{ width: 1 }` reach the wrapper differently, so they key apart.
      expect(keys[1]).not.toBe(keys[0]);
    } finally {
      await worker.cleanup();
    }
  });

  it('should re-evaluate when the record changes after the resolver read it and before its hash was taken', async () => {
    let racedOnce = false;
    const { worker, builds } = await openWithResolver({
      seed: { width: 1 },
      resolver: {
        resolve() {
          return [{ path: record, affects: ['evaluate'], keyedBy: 'parameters' }];
        },
        async resolveParameters(input, services) {
          const stored = JSON.parse(await services.filesystem.readFile(record, 'utf8')) as Record<string, unknown>;
          if (!racedOnce) {
            racedOnce = true;
            // A writer lands between this read and the worker's hash of the record (first open, no watch yet).
            await getTestFileSystem().writeFile(record, encoder.encode(JSON.stringify({ width: 2 })));
          }
          return { ...stored, ...input.parameters };
        },
      },
    });
    try {
      await vi.waitFor(() => {
        expect(builds.map(({ width }) => width)).toEqual([1, 2]);
      });
    } finally {
      await worker.cleanup();
    }
  });

  it('should keep watching a record that refused the evaluation, so correcting it re-evaluates', async () => {
    const { worker, builds } = await openWithResolver({
      seed: '{invalid',
      resolver: {
        resolve() {
          return [{ path: record, affects: ['evaluate'], keyedBy: 'parameters' }];
        },
        async resolveParameters(input, services) {
          const text = await services.filesystem.readFile(record, 'utf8');
          let stored: Record<string, unknown>;
          try {
            stored = JSON.parse(text) as Record<string, unknown>;
          } catch {
            throw Object.assign(new Error('Unreadable record'), {
              issues: [{ message: 'Unreadable record', code: 'INVALID_RECORD', type: 'kernel', severity: 'error' }],
            });
          }
          return { ...stored, ...input.parameters };
        },
      },
      settled: (evaluated) => evaluated >= 1,
    });
    try {
      expect(builds).toEqual([]);
      await getTestFileSystem().writeFile(record, encoder.encode(JSON.stringify({ width: 3 })));
      await vi.waitFor(() => {
        expect(builds.map(({ width }) => width)).toEqual([3]);
      });
    } finally {
      await worker.cleanup();
    }
  });

  it('should run a middleware that declares only resolveParameters', async () => {
    const { worker, builds } = await openWithResolver({
      resolver: {
        async resolveParameters(input) {
          return { width: 4, ...input.parameters };
        },
      },
    });
    try {
      expect(builds.map(({ width }) => width)).toEqual([4]);
    } finally {
      await worker.cleanup();
    }
  });
});

/**
 * Open one watched document under a single parameter resolver, after seeding its record (a value is written as
 * JSON, a string as is). Resolves once `settled` holds for the count of evaluations delivered, by default one render.
 */
async function openWithResolver(input: {
  seed?: Record<string, unknown> | string;
  resolver: Pick<Parameters<typeof defineMiddleware>[0], 'resolve' | 'resolveParameters'>;
  settled?: (evaluated: number) => boolean;
}) {
  const builds: Array<Record<string, unknown>> = [];
  const kernel = defineKernel({
    id: 'keyed-kernel',
    extensions: ['ts'],
    detectImport: /from 'keyed-kernel'/,
    name: 'Keyed kernel',
    version: '1.0.0',
    views: { display: { title: 'Display', mimeType: 'image/svg+xml' } },
    exports: {},
    async initialize() {
      return {};
    },
    async resolve(resolveInput) {
      return { resolved: [resolveInput.entryPath], unresolved: [] };
    },
    async describe() {
      return { success: true, data: { parameters: declaration }, issues: [] };
    },
    async evaluate(evaluateInput) {
      builds.push(evaluateInput.parameters);
      return { handle: { width: Number(evaluateInput.parameters['width']) } };
    },
    async render({ handle }) {
      return { content: `<svg xmlns="http://www.w3.org/2000/svg"><text>${String(handle.width)}</text></svg>` };
    },
  })();
  const resolver = defineMiddleware({ id: 'record-resolver', name: 'RecordResolver', ...input.resolver })();
  await seedTestFileSystem({
    [entry]: "import { box } from 'keyed-kernel';",
    ...(input.seed === undefined
      ? {}
      : { [record]: typeof input.seed === 'string' ? input.seed : JSON.stringify(input.seed) }),
  });
  const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel], middleware: [resolver] }) });
  await initializeWorkerForTesting(worker);
  let evaluated = 0;
  let rendered = 0;
  worker.onEvaluated = () => {
    evaluated++;
  };
  worker.onRendered = () => {
    rendered++;
  };
  worker.handleOpenDocument({
    documentId: runtimeDocumentIdSchema.parse('doc'),
    intent: 0,
    file: createGeometryFile(entry),
    parameters: {},
    watch: true,
  });
  worker.handleOpenView({
    documentId: runtimeDocumentIdSchema.parse('doc'),
    subscriptionId: runtimeSubscriptionIdSchema.parse('view'),
    requestId: runtimeRequestIdSchema.parse('initial'),
    view: 'display',
  });
  await vi.waitFor(() => {
    expect(input.settled ? input.settled(evaluated) : rendered >= 1).toBe(true);
  });
  return { worker, builds };
}
