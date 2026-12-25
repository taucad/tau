import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { msgpackCodec } from '@taucad/rpc/codec/msgpack';
import { digestContent } from '@taucad/cache-core';
import { createFieldRender } from '@taucad/field-core';
import { createKernelSuccess } from '#kernels/kernel-helpers.js';
import { KernelRuntimeWorker } from '#framework/kernel-runtime-worker.js';
import { sourceRevisionFileDigest } from '#framework/kernel-worker.js';
import { defineKernelV2 } from '#types/runtime-kernel-v2.types.js';
import type { Artifact, TessellationReport } from '#types/runtime-kernel-v2.types.js';
import { defineMiddlewareV2 } from '#middleware/runtime-middleware-v2.js';
import { defineRuntime } from '#worker/runtime-definition.js';
import { defineTranscoder } from '#types/runtime-transcoder.types.js';
import { abortReason } from '#types/runtime-wire.types.js';
import { runtimeDocumentProtocolSchemas } from '#types/runtime-document-protocol.schemas.js';
import { checkAbort } from '#framework/cooperative-abort.js';
import { signalDocumentAbort } from '#transport/_internal/abort-channel.js';
/* oxlint-disable no-restricted-imports, import/extensions -- Runtime-private white-box fixture. */
import {
  createGeometryFile,
  getTestFileSystem,
  initializeWorkerForTesting,
  seedTestFileSystem,
} from '../../test/support/kernel-worker.fixture.js';
import {
  runtimeDocumentIdSchema,
  runtimeEvaluationIdSchema,
  runtimeOperationIdSchema,
  runtimeRequestIdSchema,
  runtimeSubscriptionIdSchema,
} from '#types/runtime-ids.js';
/* oxlint-enable no-restricted-imports, import/extensions */

const parameters = {
  schema: {
    $schema: 'https://json-structure.org/meta/extended/v0/#',
    $id: 'urn:taucad:test:v2-kernel',
    $uses: ['JSONSchemaUnits'],
    name: 'V2KernelParameters',
    type: 'object',
  },
  defaults: {},
} as const;

/** A minimal valid field envelope: a sphere whose radius is a live parameter. */
const sphereField = createFieldRender({
  code: 'var<private> m_radius: f32;\nfn m_field(p: vec3f) -> f32 { return length(p) - m_radius; }',
  entries: { field: 'm_field' },
  uniforms: [{ name: 'm_radius', type: 'f32', pointer: '/radius', value: 10 }],
  bounds: { min: [-20, -20, -20], max: [20, 20, 20] },
  part: { id: 'sphere', name: 'Sphere' },
});

describe('v2 kernel boundary with the current client', () => {
  it.each([
    ['publishes the original evaluation and view failures when watch rearming also fails', true],
    ['refuses successful evaluation and view publication when initial watch admission fails', false],
  ] as const)('%s', async (_name, resolveFails) => {
    const kernel = defineKernelV2({
      id: 'lost-filesystem',
      extensions: ['circuit'] as const,
      name: 'Lost filesystem',
      version: '1.0.0',
      views: { model: { title: 'Model', mimeType: 'image/svg+xml' } },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve() {
        if (resolveFails) {
          throw new Error('Bridge proxy closed');
        }
        return { resolved: ['model.circuit'], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, views: ['model'] as const, exports: [] as const };
      },
      async render() {
        return { content: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const base = getTestFileSystem();
    const watchReady = vi.fn(() => ({
      unsubscribe: () => undefined,
      ready: Promise.reject(new Error('Filesystem watch channel closed')),
      closed: Promise.resolve(),
    }));
    const inlineFileSystem = Object.assign(base, { watch: () => () => undefined, watchReady });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await worker.initialize({
      callbacks: { onLog: () => undefined },
      transferables: { inlineFileSystem },
      options: {},
    });
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    worker.onRendered = (event) => {
      rendered.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 0,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: true,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('view'),
        requestId: runtimeRequestIdSchema.parse('request'),
        view: 'model',
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
        expect(rendered).toHaveLength(1);
      });
      expect(watchReady).toHaveBeenCalledOnce();
      expect(evaluated[0]).toMatchObject({
        success: false,
        issues: [
          expect.objectContaining({
            message: resolveFails ? 'Bridge proxy closed' : 'Filesystem watch channel closed',
          }),
        ],
      });
      expect(rendered[0]).toMatchObject({
        success: false,
        issues: [
          expect.objectContaining({
            message: resolveFails ? 'Bridge proxy closed' : 'Filesystem watch channel closed',
          }),
        ],
      });
    } finally {
      await worker.cleanup();
    }
  });

  it('delivers a failed view when evaluation has no source revision', async () => {
    const kernel = defineKernelV2({
      id: 'unavailable-source',
      extensions: ['circuit'] as const,
      name: 'Unavailable source',
      version: '1.0.0',
      views: { model: { title: 'Model', mimeType: 'image/svg+xml' } },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve() {
        throw Object.assign(new Error('Bridge proxy closed'), {
          issues: [{ path: ['bridge', 'metadata'], code: 'custom', message: 'Expected record' }],
        });
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, views: ['model'] as const, exports: [] as const };
      },
      async render() {
        return { content: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
    worker.onRendered = (event) => {
      rendered.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 0,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('view'),
        requestId: runtimeRequestIdSchema.parse('request'),
        view: 'model',
      });
      await vi.waitFor(() => {
        expect(rendered).toHaveLength(1);
      });
      expect(rendered[0]?.success).toBe(false);
      expect(Object.hasOwn(rendered[0] ?? {}, 'sourceRevision')).toBe(false);
      expect(rendered[0]?.issues).toEqual([
        expect.objectContaining({ code: 'RUNTIME', severity: 'error', message: 'Bridge proxy closed' }),
      ]);
      const decoded = msgpackCodec.decode(msgpackCodec.encode(rendered[0]));
      expect(runtimeDocumentProtocolSchemas.notifies.rendered.safeParse(decoded).success).toBe(true);
    } finally {
      await worker.cleanup();
    }
  });

  it('retains missing optional dependencies as wire revision tokens', () => {
    const path = '.tau/parameters/model.circuit.json';
    expect(sourceRevisionFileDigest('missing', path)).toBe('missing');
    expect(sourceRevisionFileDigest('a'.repeat(64), path)).toBe(`sha256:${'a'.repeat(64)}`);
  });

  it('names the exact entry digest on evaluated and exported results after a staged rewrite', async () => {
    const kernel = defineKernelV2({
      id: 'revision-provenance',
      extensions: ['circuit'] as const,
      name: 'Revision provenance',
      version: '1.0.0',
      views: {},
      exports: { text: { title: 'Text', mimeType: 'text/plain', extension: 'txt' } },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate({ entryPath }, services) {
        const source = await services.filesystem.readFile(entryPath, 'utf8');
        return { handle: source, views: [] as const, exports: ['text'] as const };
      },
      async export({ handle }) {
        return {
          files: [{ name: 'source.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode(handle) }] as const,
        };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'first' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      const first = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        operationId: runtimeOperationIdSchema.parse('first'),
        target: 'text',
      });
      worker.handleUpdateDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 2,
        stage: { 'model.circuit': new TextEncoder().encode('second') },
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(2);
      });
      const second = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        operationId: runtimeOperationIdSchema.parse('second'),
        target: 'text',
      });
      expect(first.success).toBe(true);
      expect(second.success).toBe(true);
      const digests = await Promise.all(
        ['first', 'second'].map(async (source) => digestContent({ bytes: new TextEncoder().encode(source) })),
      );
      for (const [index, source, result] of [
        [0, 'first', first],
        [1, 'second', second],
      ] as const) {
        expect(evaluated[index]?.sourceRevision?.files['model.circuit']).toBe(digests[index]);
        expect(result.sourceRevision).toEqual(evaluated[index]?.sourceRevision);
        expect(result.success && new TextDecoder().decode(result.files[0].bytes)).toBe(source);
      }
    } finally {
      await worker.cleanup();
    }
  });

  it('preserves a model dependency named __proto__ as an own source-revision key', async () => {
    const kernel = defineKernelV2({
      id: 'prototype-path',
      extensions: ['circuit'] as const,
      name: 'Prototype path',
      version: '1.0.0',
      views: {},
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath, '__proto__'], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate(_input, runtime) {
        const dependency = await runtime.filesystem.readFile('__proto__', 'utf8');
        return { handle: { dependency }, views: [] as const, exports: [] as const };
      },
    })();
    await seedTestFileSystem(
      Object.fromEntries([
        ['model.circuit', 'board'],
        ['__proto__', 'dependency'],
      ]),
    );
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      expect(evaluated[0]?.success, JSON.stringify(evaluated[0]?.issues)).toBe(true);
      const files = evaluated[0]?.sourceRevision?.files;
      expect(Object.hasOwn(files ?? {}, '__proto__')).toBe(true);
      expect(Object.getOwnPropertyDescriptor(files, '__proto__')?.value).toMatch(/^sha256:[0-9a-f]{64}$/u);
    } finally {
      await worker.cleanup();
    }
  });

  it('admits own prototype-named views and instances without admitting inherited view names', async () => {
    const kernel = defineKernelV2({
      id: 'special-view-names',
      extensions: ['circuit'] as const,
      name: 'Special views',
      version: '1.0.0',
      views: {
        ['__proto__']: { title: 'Prototype', mimeType: 'image/svg+xml', instances: true },
        constructor: { title: 'Constructor', mimeType: 'image/svg+xml', instances: true },
      },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return {
          handle: {},
          views: ['__proto__', 'constructor'] as const,
          exports: [] as const,
          instances: {
            ['__proto__']: [{ id: 'part', title: 'Part' }],
            constructor: [{ id: 'other', title: 'Other' }],
          },
        };
      },
      async render() {
        return { content: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    worker.onRendered = (event) => {
      rendered.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('special'),
        intent: 0,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      expect(evaluated[0]?.success, JSON.stringify(evaluated[0]?.issues)).toBe(true);
      if (evaluated[0]?.success) {
        expect(evaluated[0].views.map((view) => view.id)).toEqual(['__proto__', 'constructor']);
        expect(evaluated[0].views[0]?.instances).toEqual([{ id: 'part', title: 'Part' }]);
        expect(evaluated[0].views[1]?.instances).toEqual([{ id: 'other', title: 'Other' }]);
      }
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('special'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('own'),
        requestId: runtimeRequestIdSchema.parse('r1'),
        view: '__proto__',
        instance: 'part',
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('special'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('inherited'),
        requestId: runtimeRequestIdSchema.parse('r2'),
        view: 'toString',
      });
      await vi.waitFor(() => {
        expect(rendered).toHaveLength(2);
      });
      expect(rendered.find((event) => event.subscriptionId === runtimeSubscriptionIdSchema.parse('own'))?.success).toBe(
        true,
      );
      expect(
        rendered.find((event) => event.subscriptionId === runtimeSubscriptionIdSchema.parse('inherited'))?.issues[0]
          ?.code,
      ).toBe('VIEW_UNKNOWN');
    } finally {
      await worker.cleanup();
    }
  });

  it.each([
    ['image/svg+xml', new Uint8Array([1]), 'SVG_DOCUMENT_INVALID'],
    ['model/gltf-binary', 'not bytes', 'GLTF_BYTES_INVALID'],
    ['model/vnd.tau.field+json', '{"version":0}', 'FIELD_PROGRAM_INVALID'],
    ['model/vnd.tau.field+json', new Uint8Array([123]), 'FIELD_PROGRAM_INVALID'],
    ['model/vnd.tau.field+json', sphereField.content, undefined],
    ['model/vnd.tau.brep-table', 'TFT1', 'BREP_TABLE_INVALID'],
    ['model/vnd.tau.brep-table', new Uint8Array(), 'BREP_TABLE_INVALID'],
    [
      'model/vnd.tau.brep-table',
      new Uint8Array([0x54, 0x46, 0x54, 0x30, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      'BREP_TABLE_INVALID',
    ],
    [
      'model/vnd.tau.brep-table',
      new Uint8Array([0x54, 0x46, 0x54, 0x31, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      undefined,
    ],
    ['application/x-cad', 'opaque', undefined],
  ] as const)('admits a %s view with its media-specific content rule', async (mimeType, content, expectedCode) => {
    const kernel = defineKernelV2({
      id: 'media',
      extensions: ['circuit'] as const,
      name: 'Media',
      version: '1.0.0',
      views: { display: { title: 'Display', mimeType } },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, views: ['display'] as const, exports: [] as const };
      },
      async render() {
        return { content };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
    worker.onRendered = (event) => {
      rendered.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      // Named: a table is never the default view (D24), so a table-only kernel renders it by choice.
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('view'),
        requestId: runtimeRequestIdSchema.parse('r1'),
        view: 'display',
        options: {},
      });
      await vi.waitFor(() => {
        expect(rendered).toHaveLength(1);
      });
      expect(rendered[0]?.success).toBe(expectedCode === undefined);
      if (expectedCode) {
        expect(rendered[0]?.issues[0]?.code).toBe(expectedCode);
      }
    } finally {
      await worker.cleanup();
    }
  });

  it('acknowledges a cooperative document timeout with its exact operation ID', async () => {
    const evaluating = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const kernel = defineKernelV2({
      id: 'deadline',
      extensions: ['circuit'] as const,
      name: 'Deadline',
      version: '1.0.0',
      views: {},
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        evaluating.resolve();
        await release.promise;
        return { handle: {}, views: [] as const, exports: [] as const };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const errors: Array<Parameters<NonNullable<KernelRuntimeWorker['onDocumentError']>>[0]> = [];
    const evaluations: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluating']>>[0]> = [];
    worker.onDocumentError = (event) => {
      errors.push(event);
    };
    worker.onEvaluating = (event) => {
      evaluations.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await evaluating.promise;
      const evaluationId = evaluations[0]?.evaluationId;
      expect(evaluationId).toBeDefined();
      worker.handleOperationAbort({
        operationId: runtimeOperationIdSchema.parse(`evaluate:doc:${evaluationId}`),
        reason: abortReason.timeout,
      });
      release.resolve();
      await vi.waitFor(() => {
        expect(errors).toContainEqual(
          expect.objectContaining({
            scope: 'operation',
            operationId: `evaluate:doc:${evaluationId}`,
            evaluationId,
            code: 'OPERATION_TIMEOUT',
          }),
        );
      });
    } finally {
      release.resolve();
      await worker.cleanup();
    }
  });

  it('aborts a superseded unpinned native document evaluation', async () => {
    const entered = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let calls = 0;
    const kernel = defineKernelV2({
      id: 'supersession',
      extensions: ['circuit'] as const,
      name: 'Supersession',
      version: '1.0.0',
      views: {},
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate(_input, runtime) {
        calls++;
        if (calls === 2) {
          entered.resolve();
          await Promise.race([
            release.promise,
            new Promise<void>((resolve) => {
              runtime.signal.addEventListener(
                'abort',
                () => {
                  resolve();
                },
                { once: true },
              );
            }),
          ]);
          if (runtime.signal.aborted) {
            stopped.resolve();
          }
          runtime.signal.throwIfAborted();
        }
        return { handle: {}, views: [] as const, exports: [] as const };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      worker.handleUpdateDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 2,
        stage: { 'model.circuit': new TextEncoder().encode('heavy') },
      });
      await entered.promise;
      worker.handleUpdateDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 3,
        stage: { 'model.circuit': new TextEncoder().encode('light') },
      });
      await stopped.promise;
      await vi.waitFor(() => {
        expect(evaluated.at(-1)?.intent).toBe(3);
      });
      expect(evaluated.map((event) => event.intent)).toEqual([1, 3]);
    } finally {
      release.resolve();
      await worker.cleanup();
    }
  });

  it('uses an exact SAB generation to interrupt synchronous native work without aborting another document', async () => {
    const kernel = defineKernelV2({
      id: 'shared-abort',
      extensions: ['circuit'] as const,
      name: 'Shared abort',
      version: '1.0.0',
      views: {},
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        checkAbort();
        return { handle: {}, views: [] as const, exports: [] as const };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const signalBuffer = new SharedArrayBuffer(8);
    worker.setSignalBuffer(signalBuffer);
    let oldGeneration: number | undefined;
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    worker.onDocumentProgressUpdate = (event) => {
      if (event.phase === 'evaluate' && event.documentId === runtimeDocumentIdSchema.parse('first')) {
        oldGeneration = event.detail?.['abortGeneration'] as number;
        // An evaluating notification already exposed the ID; the progress
        // payload carrying the generation may still be in transit.
        expect(signalDocumentAbort(signalBuffer, event.evaluationId, undefined, abortReason.superseded)).toBe(true);
      }
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('first'),
        intent: 0,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(oldGeneration).toBeDefined();
      });
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('second'),
        intent: 0,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated.some((event) => event.documentId === runtimeDocumentIdSchema.parse('second'))).toBe(true);
      });
      expect(
        signalDocumentAbort(signalBuffer, runtimeEvaluationIdSchema.parse('1'), oldGeneration, abortReason.superseded),
      ).toBe(false);
      expect(evaluated.some((event) => event.documentId === runtimeDocumentIdSchema.parse('first'))).toBe(false);
      expect(evaluated.find((event) => event.documentId === runtimeDocumentIdSchema.parse('second'))?.success).toBe(
        true,
      );
    } finally {
      await worker.cleanup();
    }
  });

  it('arms distinct shared abort tokens at native render and export hooks', async () => {
    const render = vi.fn(async () => {
      checkAbort();
      return { content: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
    });
    const exportFiles = vi.fn(async () => {
      checkAbort();
      return { files: [{ name: 'bom.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode('ok') }] as const };
    });
    const kernel = defineKernelV2({
      id: 'native-hook-abort',
      extensions: ['circuit'] as const,
      name: 'Native hook abort',
      version: '1.0.0',
      views: { model: { title: 'Model', mimeType: 'image/svg+xml' } },
      exports: { bom: { title: 'BOM', mimeType: 'text/plain', extension: 'txt' } },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, views: ['model'] as const, exports: ['bom'] as const };
      },
      render,
      export: exportFiles,
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const buffer = new SharedArrayBuffer(8);
    worker.setSignalBuffer(buffer);
    const phases: string[] = [];
    worker.onDocumentProgressUpdate = (event) => {
      if (event.phase !== 'render' && event.phase !== 'export') {
        return;
      }
      phases.push(event.phase);
      const sequence = event.detail?.['abortSequence'];
      const generation = event.detail?.['abortGeneration'];
      expect(typeof sequence).toBe('number');
      expect(typeof generation).toBe('number');
      expect(
        signalDocumentAbort(
          buffer,
          runtimeEvaluationIdSchema.parse(String(sequence)),
          generation as number,
          abortReason.timeout,
        ),
      ).toBe(true);
    };
    const errors: Array<Parameters<NonNullable<KernelRuntimeWorker['onDocumentError']>>[0]> = [];
    worker.onDocumentError = (event) => {
      errors.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 0,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('view'),
        requestId: runtimeRequestIdSchema.parse('r1'),
        options: {},
      });
      await vi.waitFor(() => {
        expect(errors.some((event) => event.scope === 'operation' && event.phase === 'render')).toBe(true);
      });
      await expect(
        worker.exportDocument({
          documentId: runtimeDocumentIdSchema.parse('doc'),
          operationId: runtimeOperationIdSchema.parse('export'),
          target: 'bom',
        }),
      ).rejects.toThrow();
      expect(errors.some((event) => event.scope === 'operation' && event.phase === 'export')).toBe(true);
      expect(phases).toEqual(['render', 'export']);
      expect(render).toHaveBeenCalledOnce();
      expect(exportFiles).toHaveBeenCalledOnce();
    } finally {
      await worker.cleanup();
    }
  });

  it('releases a closed document handle only after an active view render leaves the lane', async () => {
    const rendering = Promise.withResolvers<void>();
    const releaseRender = Promise.withResolvers<void>();
    const releaseHandle = vi.fn();
    const kernel = defineKernelV2({
      id: 'close-render',
      extensions: ['circuit'] as const,
      name: 'Close render',
      version: '1.0.0',
      views: { display: { title: 'Display', mimeType: 'image/svg+xml' } },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: { id: 1 }, views: ['display'] as const, exports: [] as const };
      },
      async render() {
        rendering.resolve();
        await releaseRender.promise;
        return { content: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
      },
      releaseHandle,
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const rendered = vi.fn();
    worker.onRendered = rendered;
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('view'),
        requestId: runtimeRequestIdSchema.parse('r1'),
        options: {},
      });
      await rendering.promise;
      worker.handleCloseDocument({ documentId: runtimeDocumentIdSchema.parse('doc') });
      expect(releaseHandle).not.toHaveBeenCalled();
      releaseRender.resolve();
      await vi.waitFor(() => {
        expect(releaseHandle).toHaveBeenCalledOnce();
      });
      expect(rendered).not.toHaveBeenCalled();
    } finally {
      releaseRender.resolve();
      await worker.cleanup();
    }
    expect(releaseHandle).toHaveBeenCalledOnce();
  });

  it('does not publish a watched evaluation whose new dependency changes while arming observation', async () => {
    const evaluate = vi.fn(async () => ({ handle: {}, views: [] as const, exports: [] as const }));
    const kernel = defineKernelV2({
      id: 'watch-arm',
      extensions: ['circuit'] as const,
      name: 'Watch arm',
      version: '1.0.0',
      views: {},
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath, 'dep.circuit'], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      evaluate,
    })();
    await seedTestFileSystem({ 'model.circuit': 'board', 'dep.circuit': 'old' });
    const base = getTestFileSystem();
    let changed = false;
    const inlineFileSystem = Object.assign(base, {
      watch: () => () => undefined,
      watchReady: (request: { paths: readonly string[] }) => ({
        unsubscribe: () => undefined,
        ready: (async () => {
          if (!changed && request.paths.includes('dep.circuit')) {
            changed = true;
            await base.writeFile('dep.circuit', new TextEncoder().encode('new'));
          }
        })(),
      }),
    });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await worker.initialize({
      callbacks: { onLog: () => undefined },
      transferables: { inlineFileSystem },
      options: {},
    });
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: true,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      expect(changed).toBe(true);
      expect(evaluate).toHaveBeenCalledTimes(2);
      expect(evaluated[0]?.success).toBe(true);
    } finally {
      await worker.cleanup();
    }
  });

  it('rejects a route with a required edge option owned by its source export', async () => {
    const kernel = defineKernelV2({
      id: 'route-collision',
      extensions: ['circuit'] as const,
      name: 'Route collision',
      version: '1.0.0',
      views: {},
      exports: {
        source: {
          title: 'Source',
          mimeType: 'text/plain',
          extension: 'txt',
          optionsSchema: z.object({ delimiter: z.string() }),
        },
      },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, views: [] as const, exports: ['source'] as const };
      },
      async export() {
        return { files: [{ name: 'source.txt', mimeType: 'text/plain', bytes: new Uint8Array([1]) }] as const };
      },
    })();
    const transcoder = defineTranscoder({
      id: 'required-collision',
      name: 'Required collision',
      version: '1.0.0',
      edges: [{ from: 'txt', to: 'csv', optionsSchema: z.object({ delimiter: z.string() }) }],
      async initialize() {
        return {};
      },
      async transcode() {
        return {
          success: true,
          data: [{ name: 'out.csv', mimeType: 'text/csv', bytes: new Uint8Array([1]) }],
          issues: [],
        };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({
      runtime: defineRuntime({ kernels: [kernel], transcoders: [transcoder] }),
    });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      expect(evaluated[0]?.success).toBe(false);
      expect(evaluated[0]?.issues[0]?.message).toMatch(/requires source-owned export options delimiter/);
    } finally {
      await worker.cleanup();
    }
  });

  it('rejects a first offered view whose options are not defaultable', async () => {
    const render = vi.fn(async () => ({ content: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
    const kernel = defineKernelV2({
      id: 'bad-default',
      extensions: ['circuit'] as const,
      name: 'Bad default',
      version: '1.0.0',
      views: {
        required: { title: 'Required', mimeType: 'image/svg+xml', optionsSchema: z.object({ label: z.string() }) },
      },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, views: ['required'] as const, exports: [] as const };
      },
      render,
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      expect(evaluated[0]).toMatchObject({
        success: false,
        issues: [expect.objectContaining({ code: 'VIEW_OPTIONS_INVALID' })],
      });
      expect(render).not.toHaveBeenCalled();
    } finally {
      await worker.cleanup();
    }
  });

  it('projects two subscriptions from one evaluation and admits a required secondary view', async () => {
    const evaluate = vi.fn(async () => ({
      handle: { value: 1 },
      views: ['primary', 'secondary'] as const,
      exports: [] as const,
    }));
    const render = vi.fn(async ({ view }: { view: string }) => ({
      content: `<svg xmlns="http://www.w3.org/2000/svg"><text>${view}</text></svg>`,
    }));
    const kernel = defineKernelV2({
      id: 'two-views',
      extensions: ['circuit'] as const,
      name: 'Two views',
      version: '1.0.0',
      views: {
        primary: { title: 'Primary', mimeType: 'image/svg+xml' },
        secondary: {
          title: 'Secondary',
          mimeType: 'image/svg+xml',
          optionsSchema: z.object({ label: z.string() }),
          content: ['includeEdges'] as const,
        },
      },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      evaluate,
      render,
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
    worker.onRendered = (event) => {
      rendered.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('a'),
        requestId: runtimeRequestIdSchema.parse('r1'),
        options: {},
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('b'),
        requestId: runtimeRequestIdSchema.parse('r2'),
        view: 'secondary',
        options: { label: 'ok' },
        content: { includeEdges: true },
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('c'),
        requestId: runtimeRequestIdSchema.parse('r3'),
        view: 'primary',
        options: {},
        content: { includeEdges: true },
      });
      await vi.waitFor(() => {
        expect(rendered).toHaveLength(3);
      });
      expect(rendered.map((event) => event.view)).toEqual(['primary', 'secondary', 'primary']);
      expect(rendered.map((event) => event.success)).toEqual([true, true, false]);
      expect(rendered.every((event) => !Object.hasOwn(event, 'instance'))).toBe(true);
      for (const event of rendered) {
        const decoded = msgpackCodec.decode(msgpackCodec.encode(event));
        expect(runtimeDocumentProtocolSchemas.notifies.rendered.safeParse(decoded).success).toBe(true);
      }
      expect(evaluate).toHaveBeenCalledOnce();
      expect(render).toHaveBeenCalledTimes(2);
    } finally {
      await worker.cleanup();
    }
  });

  it('reevaluates another watched document after a staged shared source change', async () => {
    const evaluate = vi.fn(async () => ({ handle: {}, views: [] as const, exports: [] as const }));
    const kernel = defineKernelV2({
      id: 'watch-shared',
      extensions: ['circuit'] as const,
      name: 'Watch shared',
      version: '1.0.0',
      views: {},
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      evaluate,
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      for (const documentId of ['a', 'b'].map((id) => runtimeDocumentIdSchema.parse(id))) {
        worker.handleOpenDocument({
          documentId,
          intent: 1,
          file: createGeometryFile('model.circuit'),
          parameters: {},
          watch: true,
        });
      }
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(2);
      });
      worker.handleUpdateDocument({
        documentId: runtimeDocumentIdSchema.parse('a'),
        intent: 2,
        stage: { 'model.circuit': new TextEncoder().encode('changed') },
      });
      await vi.waitFor(() => {
        expect(evaluated.filter((event) => event.documentId === runtimeDocumentIdSchema.parse('b'))).toHaveLength(2);
      });
      const bRevisions = evaluated
        .filter((event) => event.documentId === runtimeDocumentIdSchema.parse('b'))
        .map((event) => event.sourceRevision);
      expect(bRevisions[0]).not.toEqual(bRevisions[1]);
      expect(evaluate).toHaveBeenCalledTimes(2);
    } finally {
      await worker.cleanup();
    }
  });

  it('selects same-extension document exports by ID and refuses unavailable declared IDs', async () => {
    const exportFiles = vi.fn(
      async ({ exportId, options }: { exportId: string; options: Record<string, unknown> }) => ({
        files: [
          { name: `${exportId}.txt`, mimeType: 'text/plain', bytes: new TextEncoder().encode(JSON.stringify(options)) },
        ] as const,
      }),
    );
    const kernel = defineKernelV2({
      id: 'same-extension',
      extensions: ['circuit'] as const,
      name: 'Same extension',
      version: '1.0.0',
      views: {},
      exports: {
        plain: { title: 'Plain', mimeType: 'text/plain', extension: 'txt' },
        configured: {
          title: 'Configured',
          mimeType: 'text/plain',
          extension: 'txt',
          optionsSchema: z.object({ label: z.string() }),
        },
        txt: { title: 'Unavailable', mimeType: 'text/plain', extension: 'txt' },
      },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, views: [] as const, exports: ['plain', 'configured'] as const };
      },
      export: exportFiles,
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      const plain = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        operationId: runtimeOperationIdSchema.parse('plain'),
        target: 'plain',
      });
      const configured = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        operationId: runtimeOperationIdSchema.parse('configured'),
        target: 'configured',
        options: { label: 'ok' },
      });
      const unavailable = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        operationId: runtimeOperationIdSchema.parse('unavailable'),
        target: 'txt',
      });
      expect(plain.success).toBe(true);
      expect(configured.success).toBe(true);
      expect(exportFiles.mock.calls.map(([input]) => input.exportId)).toEqual(['plain', 'configured']);
      expect(unavailable.success).toBe(false);
      expect(unavailable.issues[0]?.code).toBe('EXPORT_UNKNOWN');
    } finally {
      await worker.cleanup();
    }
  });

  it('pins an in-flight committed evaluation for export while a newer update waits', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const writes: number[] = [];
    const kernel = defineKernelV2({
      id: 'pending-export-pin',
      extensions: ['circuit'] as const,
      name: 'Pending export pin',
      version: '1.0.0',
      views: {},
      exports: { bom: { title: 'BOM', mimeType: 'text/plain', extension: 'txt' } },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate({ entryPath, parameters: input }, services) {
        const source = await services.filesystem.readFile(entryPath, 'utf8');
        const version = Number(input['version']);
        if (version === 1) {
          entered.resolve();
          await release.promise;
        }
        return { handle: { version, source }, views: [] as const, exports: ['bom'] as const };
      },
      async export({ handle }) {
        writes.push(handle.version);
        return {
          files: [
            {
              name: 'bom.txt',
              mimeType: 'text/plain',
              bytes: new TextEncoder().encode(`${handle.version}:${handle.source}`),
            },
          ] as const,
        };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: { version: 1 },
        watch: false,
      });
      await entered.promise;
      const pinned = worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        operationId: runtimeOperationIdSchema.parse('pinned'),
        target: 'bom',
      });
      worker.handleUpdateDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 2,
        parameters: { version: 2 },
        stage: { 'model.circuit': new TextEncoder().encode('board-two') },
      });
      release.resolve();
      const old = await pinned;
      expect(old.success).toBe(true);
      if (old.success) {
        expect(new TextDecoder().decode(old.files[0].bytes)).toBe('1:board');
        expect(old.sourceRevision?.files['model.circuit']).toBe(
          await digestContent({ bytes: new TextEncoder().encode('board') }),
        );
      }
      await vi.waitFor(() => {
        expect(evaluated.at(-1)?.intent).toBe(2);
      });
      const latest = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        operationId: runtimeOperationIdSchema.parse('latest'),
        target: 'bom',
      });
      expect(latest.success).toBe(true);
      if (latest.success) {
        expect(new TextDecoder().decode(latest.files[0].bytes)).toBe('2:board-two');
        expect(latest.sourceRevision?.files['model.circuit']).toBe(
          await digestContent({ bytes: new TextEncoder().encode('board-two') }),
        );
      }
      expect(writes).toEqual([1, 2]);
    } finally {
      release.resolve();
      await worker.cleanup();
    }
  });

  it('settles a pinned export from a failed evaluation without borrowing a newer success', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const exportFiles = vi.fn(async ({ handle }: { handle: unknown }) => {
      if (!handle || typeof handle !== 'object' || !('version' in handle) || typeof handle.version !== 'number') {
        throw new Error('Expected the pinned evaluation handle.');
      }
      return {
        files: [
          { name: 'bom.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode(String(handle.version)) },
        ] as const,
      };
    });
    const kernel = defineKernelV2({
      id: 'failed-export-pin',
      extensions: ['circuit'] as const,
      name: 'Failed export pin',
      version: '1.0.0',
      views: {},
      exports: { bom: { title: 'BOM', mimeType: 'text/plain', extension: 'txt' } },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate({ parameters: input }) {
        const version = Number(input['version']);
        if (version === 1) {
          entered.resolve();
          await release.promise;
          throw new Error('Pinned evaluation failed.');
        }
        return { handle: { version }, views: [] as const, exports: ['bom'] as const };
      },
      export: exportFiles,
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: { version: 1 },
        watch: false,
      });
      await entered.promise;
      const pinned = worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        operationId: runtimeOperationIdSchema.parse('pinned-failure'),
        target: 'bom',
      });
      worker.handleUpdateDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 2,
        parameters: { version: 2 },
      });
      release.resolve();
      const failed = await pinned;
      expect(failed.success).toBe(false);
      await vi.waitFor(() => {
        expect(evaluated.at(-1)?.intent).toBe(2);
      });
      const failedEvent = evaluated[0];
      expect(failedEvent).toBeDefined();
      if (failedEvent) {
        const decoded = msgpackCodec.decode(msgpackCodec.encode(failedEvent));
        expect(runtimeDocumentProtocolSchemas.notifies.evaluated.safeParse(decoded).success).toBe(true);
      }
      expect(evaluated.at(-1)?.success).toBe(true);
      expect(exportFiles).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await worker.cleanup();
    }
  });

  it('should validate a v2 source export and transcoder edge separately', async () => {
    const exportFiles = vi.fn(async ({ options }: { options: { source: string } }) => ({
      files: [{ name: 'source.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode(options.source) }] as const,
    }));
    const transcode = vi.fn(async () => ({
      success: true,
      data: [{ name: 'out.csv', mimeType: 'text/csv', bytes: new Uint8Array([1]) }],
      issues: [],
    }));
    const kernel = defineKernelV2({
      id: 'v2-routed',
      extensions: ['circuit'] as const,
      name: 'Routed',
      version: '1.0.0',
      views: {},
      exports: {
        source: {
          title: 'Source',
          mimeType: 'text/plain',
          extension: 'txt',
          optionsSchema: z.object({ source: z.string() }),
        },
      },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, views: [] as const, exports: ['source'] as const };
      },
      export: exportFiles,
    })();
    const transcoder = defineTranscoder({
      id: 'txt-csv',
      name: 'Text to CSV',
      version: '1.0.0',
      edges: [{ from: 'txt', to: 'csv', optionsSchema: z.object({ edge: z.boolean() }) }],
      async initialize() {
        return {};
      },
      transcode,
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({
      runtime: defineRuntime({ kernels: [kernel], transcoders: [transcoder] }),
    });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('routed-doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      const result = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('routed-doc'),
        operationId: runtimeOperationIdSchema.parse('routed-valid'),
        target: 'csv',
        options: { source: 'ok', edge: true },
      });
      expect(result.success, JSON.stringify(result.issues)).toBe(true);
      expect(exportFiles).toHaveBeenCalledWith(
        expect.objectContaining({ options: { source: 'ok' } }),
        expect.any(Object),
        expect.any(Object),
      );
      expect(transcode).toHaveBeenCalledOnce();
      const invalid = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('routed-doc'),
        operationId: runtimeOperationIdSchema.parse('routed-invalid'),
        target: 'csv',
        options: { source: 1, edge: true },
      });
      expect(invalid.success).toBe(false);
      expect(invalid.issues[0]?.code).toBe('EXPORT_OPTIONS_INVALID');
    } finally {
      await worker.cleanup();
    }
  });

  it('should parse evaluate, view and export transforms once and advertise sendable defaults', async () => {
    const evaluate = vi.fn(async ({ options }: { options: { build: number } }) => ({
      handle: options.build,
      views: ['view'] as const,
      exports: ['data'] as const,
    }));
    const render = vi.fn(async ({ options }: { options: { scale: number } }) => ({
      content: `<svg xmlns="http://www.w3.org/2000/svg"><text>${options.scale}</text></svg>`,
    }));
    const exportFiles = vi.fn(async ({ options }: { options: { count: number } }) => ({
      files: [
        { name: 'data.csv', mimeType: 'text/csv', bytes: new TextEncoder().encode(String(options.count)) },
      ] as const,
    }));
    const kernel = defineKernelV2({
      id: 'v2-transforms',
      extensions: ['circuit'] as const,
      name: 'Transforms',
      version: '1.0.0',
      evaluateOptionsSchema: z.object({ build: z.string().default('2').transform(Number) }),
      views: {
        view: {
          title: 'View',
          mimeType: 'image/svg+xml',
          optionsSchema: z.object({ scale: z.string().default('3').transform(Number) }),
        },
      },
      exports: {
        data: {
          title: 'Data',
          mimeType: 'text/csv',
          extension: 'csv',
          optionsSchema: z.object({ count: z.string().default('4').transform(Number) }),
        },
      },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      evaluate,
      render,
      export: exportFiles,
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    try {
      const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
      const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
      worker.onEvaluated = (event) => {
        evaluated.push(event);
      };
      worker.onRendered = (event) => {
        rendered.push(event);
      };
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('transform-doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        evaluateOptions: { build: '5' },
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('transform-doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('transform-view'),
        requestId: runtimeRequestIdSchema.parse('transform-render'),
        view: 'view',
        options: { scale: '6' },
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
        expect(rendered).toHaveLength(1);
      });
      expect(evaluated[0]?.success).toBe(true);
      expect(rendered[0]?.success).toBe(true);
      expect(worker.capabilitiesManifest.renderCapabilities['v2-transforms']?.renderOptions.defaults).toEqual({
        scale: '3',
      });
      expect(
        worker.capabilitiesManifest.routes.find((route) => route.targetFormat === 'csv')?.exportOptions.defaults,
      ).toEqual({ count: '4' });
      expect(evaluate).toHaveBeenCalledWith(
        expect.objectContaining({ options: { build: 5 } }),
        expect.any(Object),
        expect.any(Object),
      );
      expect(render).toHaveBeenCalledWith(
        expect.objectContaining({ options: { scale: 6 } }),
        expect.any(Object),
        expect.any(Object),
      );
      const exported = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('transform-doc'),
        operationId: runtimeOperationIdSchema.parse('transform-export'),
        target: 'data',
        options: { count: '7' },
      });
      expect(exported.success, JSON.stringify(exported.issues)).toBe(true);
      expect(exportFiles).toHaveBeenCalledWith(
        expect.objectContaining({ options: { count: 7 } }),
        expect.any(Object),
        expect.any(Object),
      );
    } finally {
      await worker.cleanup();
    }
  });

  it.each([
    ['the kernel reports the export options', (): Record<string, unknown> => ({ fidelity: 0 }), 1],
    ['the kernel reports nothing', (): undefined => undefined, 2],
    ['the kernel reports other options', (): Record<string, unknown> => ({ fidelity: 0.5 }), 2],
    ['the kernel reports options its schema refuses', (): Record<string, unknown> => ({ fidelity: 'x' }), 2],
    [
      'the hook throws',
      (): never => {
        throw new Error('hook failed');
      },
      2,
    ],
  ])('should export from a view built with other options only when %s', async (_case, effectiveOptions, builds) => {
    const evaluate = vi.fn(async ({ options }: { options: { fidelity?: number } }) => ({
      handle: { fidelity: options.fidelity },
      views: ['view'] as const,
      exports: ['data'] as const,
    }));
    const effective = vi.fn(effectiveOptions);
    const exportFiles = vi.fn(async ({ handle }: { handle: { fidelity?: number } }) => ({
      files: [
        { name: 'data.csv', mimeType: 'text/csv', bytes: new TextEncoder().encode(String(handle.fidelity)) },
      ] as const,
    }));
    const kernel = defineKernelV2({
      id: 'v2-effective',
      extensions: ['circuit'] as const,
      name: 'Effective',
      version: '1.0.0',
      evaluateOptionsSchema: z.object({ fidelity: z.number().min(0).lt(1).optional() }),
      views: { view: { title: 'View', mimeType: 'image/svg+xml' } },
      exports: {
        data: {
          title: 'Data',
          mimeType: 'text/csv',
          extension: 'csv',
          optionsSchema: z.object({ fidelity: z.literal(0).default(0) }),
        },
      },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      evaluate,
      async render() {
        return { content: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
      },
      export: exportFiles,
      effectiveOptions: effective,
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    try {
      const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
      worker.onRendered = (event) => {
        rendered.push(event);
      };
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('effective-doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('effective-doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('effective-view'),
        requestId: runtimeRequestIdSchema.parse('effective-render'),
        view: 'view',
        options: {},
      });
      await vi.waitFor(() => {
        expect(rendered).toHaveLength(1);
      });
      const exported = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('effective-doc'),
        operationId: runtimeOperationIdSchema.parse('effective-export'),
        target: 'data',
        options: {},
      });
      expect(exported.success, JSON.stringify(exported.issues)).toBe(true);
      // The view's build asked for no fidelity; the hook is asked about that build with the options it had.
      expect(effective).toHaveBeenCalledWith(
        { handle: { fidelity: undefined }, options: {} },
        expect.any(Object),
        expect.any(Object),
      );
      expect(evaluate).toHaveBeenCalledTimes(builds);
      // A served export reads the view's handle; any other export reads the handle built with the export's options.
      expect(exportFiles).toHaveBeenCalledWith(
        expect.objectContaining({ handle: { fidelity: builds === 1 ? undefined : 0 } }),
        expect.any(Object),
        expect.any(Object),
      );
    } finally {
      await worker.cleanup();
    }
  });

  it('should offer the kernel evaluate options on an evaluation and rebuild with an updated value', async () => {
    const evaluate = vi.fn(async ({ options }: { options: { fidelity?: number } }) => ({
      handle: { fidelity: options.fidelity },
      views: ['view'] as const,
      exports: [] as const,
    }));
    const kernel = defineKernelV2({
      id: 'v2-evaluate-offer',
      extensions: ['circuit'] as const,
      name: 'Evaluate offer',
      version: '1.0.0',
      evaluateOptionsSchema: z.object({
        fidelity: z
          .number()
          .min(0)
          .lt(1)
          .optional()
          .meta({ examples: [0.25] }),
      }),
      views: { view: { title: 'View', mimeType: 'image/svg+xml' } },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      evaluate,
      async render() {
        return { content: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('offer-doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      const [first] = evaluated;
      expect(first?.success, JSON.stringify(first?.issues)).toBe(true);
      if (first?.success) {
        expect(Object.keys(first.evaluateOptions?.schema.properties ?? {})).toEqual(['fidelity']);
        expect(first.evaluateOptions?.schema.properties?.['fidelity']).toMatchObject({
          type: 'number',
          minimum: 0,
          exclusiveMaximum: 1,
          examples: [0.25],
        });
        // A view without options of its own offers none.
        expect(first.views[0]?.options).toBeUndefined();
      }
      worker.handleUpdateDocument({
        documentId: runtimeDocumentIdSchema.parse('offer-doc'),
        intent: 2,
        evaluateOptions: { fidelity: 0.5 },
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(2);
      });
      expect(evaluate).toHaveBeenLastCalledWith(
        expect.objectContaining({ options: { fidelity: 0.5 } }),
        expect.any(Object),
        expect.any(Object),
      );
    } finally {
      await worker.cleanup();
    }
  });

  it.each([
    [{ views: 'a' }, 'invalid views'],
    [{ exports: 'bom' }, 'invalid exports'],
    [{ instances: 'a' }, 'invalid instances'],
    [{ views: ['missing'] }, 'unknown view'],
    [{ views: ['a', 'a'] }, 'duplicate view'],
    [{ exports: ['missing'] }, 'unknown export'],
    [
      {
        views: ['a'],
        instances: {
          a: [
            { id: 'x', title: 'X' },
            { id: 'x', title: 'Again' },
          ],
        },
      },
      'duplicate instance',
    ],
    [{ views: ['b'], instances: { b: [{ id: 'x', title: 'X' }] } }, 'undeclared-instance view'],
  ])('should reject invalid evaluation offers before rendering: %s', async (bad, message) => {
    const render = vi.fn(async () => ({ content: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
    const releaseHandle = vi.fn();
    const kernel = defineKernelV2({
      id: 'v2-invalid-offers',
      extensions: ['circuit'] as const,
      name: 'Invalid offers',
      version: '1.0.0',
      views: {
        a: { title: 'A', mimeType: 'image/svg+xml', instances: true },
        b: { title: 'B', mimeType: 'image/svg+xml' },
      },
      exports: { bom: { title: 'BOM', mimeType: 'text/csv', extension: 'csv' } },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, ...bad } as unknown as {
          handle: Record<string, unknown>;
          views: Array<'a' | 'b'>;
          exports: Array<'bom'>;
        };
      },
      releaseHandle,
      render,
      async export() {
        return { files: [{ name: 'bom.csv', mimeType: 'text/csv', bytes: new Uint8Array([1]) }] as const };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('invalid-offers-doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      expect(evaluated[0]?.success).toBe(false);
      expect(evaluated[0]?.issues[0]?.message).toContain(message);
      expect(render).not.toHaveBeenCalled();
      await vi.waitFor(() => {
        expect(releaseHandle).toHaveBeenCalledOnce();
      });
    } finally {
      await worker.cleanup();
    }
    expect(releaseHandle).toHaveBeenCalledOnce();
  });

  it('evaluates once, renders its first offered view with options, writes nonempty files, and disposes', async () => {
    const evaluate = vi.fn(async () => ({
      handle: { source: 'board' },
      views: ['schematic'] as const,
      exports: ['bom'] as const,
    }));
    const render = vi.fn(
      async ({
        view,
        options,
        content,
      }: {
        view: 'board' | 'schematic';
        options: Record<string, unknown>;
        content?: { includeEdges?: boolean };
      }) => ({
        content: `<svg xmlns="http://www.w3.org/2000/svg"><text>${view}:${String(options['labels'])}:${String(content?.includeEdges)}</text></svg>`,
      }),
    );
    const exportFiles = vi.fn(async () => ({
      files: [{ name: 'bom.csv', mimeType: 'text/csv', bytes: new TextEncoder().encode('part,count\nR1,1') }] as const,
    }));
    const onDispose = vi.fn(async () => undefined);
    const kernel = defineKernelV2({
      id: 'v2-test',
      extensions: ['circuit'] as const,
      name: 'V2 test',
      version: '1.0.0',
      views: {
        board: { title: 'Board', mimeType: 'model/gltf-binary' },
        schematic: {
          title: 'Schematic',
          mimeType: 'image/svg+xml',
          optionsSchema: z.object({ labels: z.boolean().default(false) }),
          content: ['includeEdges'] as const,
        },
      },
      exports: { bom: { title: 'BOM', mimeType: 'text/csv', extension: 'csv' } },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      evaluate,
      render,
      export: exportFiles,
      onDispose,
    })();
    const phases: string[] = [];
    const middleware = defineMiddlewareV2({
      id: 'v2-chain',
      name: 'V2 chain',
      content: {
        views: { 'image/svg+xml': ['includeTopology'] as const },
        exports: { csv: ['includeTopology'] as const },
      },
      async wrapEvaluate(input, next) {
        phases.push(`evaluate:${input.entryPath}`);
        return next(input);
      },
      async wrapRender(input, next) {
        phases.push(`render:${input.view}:${input.mimeType}:${String(input.content?.includeTopology)}`);
        return next(input);
      },
      async wrapExport(input, next) {
        phases.push(
          `export:${input.exportId}:${input.mimeType}:${input.extension}:${String(input.content?.includeTopology)}`,
        );
        return next(input);
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel], middleware: [middleware] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    worker.onRendered = (event) => {
      rendered.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('content-doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('content-doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('content-view'),
        requestId: runtimeRequestIdSchema.parse('content-render'),
        view: 'schematic',
        options: { labels: true },
        content: { includeEdges: true, includeTopology: true },
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
        expect(rendered).toHaveLength(1);
      });
      expect(rendered[0]?.success).toBe(true);
      if (rendered[0]?.success && rendered[0].artifact.mimeType === 'image/svg+xml') {
        expect(rendered[0].artifact.content).toContain('schematic:true:true');
      }
      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(render).toHaveBeenCalledTimes(1);
      const exported = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('content-doc'),
        operationId: runtimeOperationIdSchema.parse('content-export'),
        target: 'bom',
        content: { includeTopology: true },
      });
      expect(exported.success, JSON.stringify(exported.issues)).toBe(true);
      if (exported.success) {
        expect(exported.files).toHaveLength(1);
      }
      expect(exportFiles).toHaveBeenCalledTimes(1);
      expect(phases).toContain('evaluate:model.circuit');
      expect(phases).toContain('render:schematic:image/svg+xml:true');
      expect(phases).toContain('export:bom:text/csv:csv:true');
      expect(phases.filter((phase) => phase === 'export:bom:text/csv:csv:true')).toHaveLength(1);
    } finally {
      await worker.cleanup();
    }
    expect(onDispose).toHaveBeenCalledTimes(1);
  });

  it('uses the first offered view and does not reuse it when the next evaluation offers none', async () => {
    const render = vi.fn(async ({ view }: { view: 'a' | 'b' }) => ({
      content: `<svg xmlns="http://www.w3.org/2000/svg"><text>${view}</text></svg>`,
    }));
    const kernel = defineKernelV2({
      id: 'v2-offers',
      extensions: ['circuit'] as const,
      name: 'V2 offers',
      version: '1.0.0',
      views: {
        a: { title: 'A', mimeType: 'image/svg+xml' },
        b: { title: 'B', mimeType: 'image/svg+xml' },
      },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate({ entryPath }) {
        return { handle: 'same-primitive-handle', views: entryPath === 'empty.circuit' ? [] : ['b', 'a'] };
      },
      render,
    })();
    await seedTestFileSystem({ 'first.circuit': 'first', 'empty.circuit': 'empty' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
    worker.onRendered = (event) => {
      rendered.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('first-doc'),
        intent: 1,
        file: createGeometryFile('first.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('first-doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('first-view'),
        requestId: runtimeRequestIdSchema.parse('first-render'),
        options: {},
      });
      await vi.waitFor(() => {
        expect(
          rendered.some(
            (event) =>
              event.subscriptionId === runtimeSubscriptionIdSchema.parse('first-view') &&
              event.requestId === runtimeRequestIdSchema.parse('first-render'),
          ),
        ).toBe(true);
      });
      const first = rendered.find((event) => event.requestId === runtimeRequestIdSchema.parse('first-render'));
      expect(first?.success).toBe(true);
      if (first?.success && first.artifact.mimeType === 'image/svg+xml') {
        expect(first.artifact.content).toContain('b');
      }
      worker.handleUpdateView({
        subscriptionId: runtimeSubscriptionIdSchema.parse('first-view'),
        requestId: runtimeRequestIdSchema.parse('unsupported-render'),
        content: { includeEdges: true },
      });
      await vi.waitFor(() => {
        expect(rendered.some((event) => event.requestId === runtimeRequestIdSchema.parse('unsupported-render'))).toBe(
          true,
        );
      });
      const unsupported = rendered.find(
        (event) => event.requestId === runtimeRequestIdSchema.parse('unsupported-render'),
      );
      expect(unsupported?.success).toBe(false);
      expect(unsupported?.issues[0]?.code).toBe('RUNTIME_CONTENT_UNSUPPORTED');
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('empty-doc'),
        intent: 1,
        file: createGeometryFile('empty.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('empty-doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('empty-view'),
        requestId: runtimeRequestIdSchema.parse('empty-render'),
        options: {},
      });
      await vi.waitFor(() => {
        expect(rendered.some((event) => event.requestId === runtimeRequestIdSchema.parse('empty-render'))).toBe(true);
      });
      expect(rendered.find((event) => event.requestId === runtimeRequestIdSchema.parse('empty-render'))?.success).toBe(
        false,
      );
      expect(render).toHaveBeenCalledTimes(1);
    } finally {
      await worker.cleanup();
    }
  });

  it('keeps view and export offers on separate evaluations with the same undefined handle', async () => {
    const render = vi.fn(async ({ view }: { view: 'a' | 'b' }) => ({
      content: `<svg xmlns="http://www.w3.org/2000/svg"><text>${view}</text></svg>`,
    }));
    const exportFiles = vi.fn(async ({ exportId }: { exportId: 'first' | 'second' }) => ({
      files: [{ name: `${exportId}.txt`, mimeType: 'text/plain', bytes: new TextEncoder().encode(exportId) }] as const,
    }));
    const kernel = defineKernelV2({
      id: 'v2-undefined-offers',
      extensions: ['circuit'] as const,
      name: 'V2 undefined offers',
      version: '1.0.0',
      views: {
        a: { title: 'A', mimeType: 'image/svg+xml' },
        b: { title: 'B', mimeType: 'image/svg+xml' },
      },
      exports: {
        first: { title: 'First', mimeType: 'text/plain', extension: 'txt' },
        second: { title: 'Second', mimeType: 'text/csv', extension: 'csv' },
      },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate({ entryPath }) {
        return entryPath === 'first.circuit'
          ? { handle: undefined, views: ['a'] as const, exports: ['first'] as const }
          : { handle: undefined, views: ['b'] as const, exports: ['second'] as const };
      },
      render,
      export: exportFiles,
    })();
    await seedTestFileSystem({ 'first.circuit': 'first', 'second.circuit': 'second' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
    worker.onRendered = (event) => {
      rendered.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('first-offers-doc'),
        intent: 1,
        file: createGeometryFile('first.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('first-offers-doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('first-offers-view'),
        requestId: runtimeRequestIdSchema.parse('first-offers-render'),
        options: {},
      });
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('second-offers-doc'),
        intent: 1,
        file: createGeometryFile('second.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('second-offers-doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('second-offers-view'),
        requestId: runtimeRequestIdSchema.parse('second-offers-render'),
        options: {},
      });
      await vi.waitFor(() => {
        expect(rendered).toHaveLength(2);
      });
      const first = rendered.find((event) => event.requestId === runtimeRequestIdSchema.parse('first-offers-render'));
      const second = rendered.find((event) => event.requestId === runtimeRequestIdSchema.parse('second-offers-render'));
      expect(first?.success).toBe(true);
      expect(second?.success).toBe(true);
      if (first?.success && first.artifact.mimeType === 'image/svg+xml') {
        expect(first.artifact.content).toContain('a');
      }
      if (second?.success && second.artifact.mimeType === 'image/svg+xml') {
        expect(second.artifact.content).toContain('b');
      }
      const unavailable = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('second-offers-doc'),
        operationId: runtimeOperationIdSchema.parse('unavailable-first-export'),
        target: 'first',
      });
      expect(unavailable.success).toBe(false);
      expect(unavailable.issues[0]?.code).toBe('EXPORT_UNKNOWN');
      const available = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('second-offers-doc'),
        operationId: runtimeOperationIdSchema.parse('available-second-export'),
        target: 'second',
      });
      expect(available.success, JSON.stringify(available.issues)).toBe(true);
      expect(exportFiles).toHaveBeenCalledOnce();
      expect(exportFiles).toHaveBeenCalledWith(
        expect.objectContaining({ exportId: 'second', handle: undefined }),
        expect.any(Object),
        expect.any(Object),
      );
      expect(render).toHaveBeenCalledTimes(2);
    } finally {
      await worker.cleanup();
    }
  });

  it('exports from a zero-view evaluation without inventing a display offer', async () => {
    const exportFiles = vi.fn(async () => ({
      files: [{ name: 'bom.csv', mimeType: 'text/csv', bytes: new TextEncoder().encode('part,count\nR1,1') }] as const,
    }));
    const kernel = defineKernelV2({
      id: 'v2-export-only',
      extensions: ['circuit'] as const,
      name: 'V2 export only',
      version: '1.0.0',
      views: {},
      exports: { bom: { title: 'BOM', mimeType: 'text/csv', extension: 'csv' } },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: undefined, views: [] as const, exports: ['bom'] as const };
      },
      export: exportFiles,
    })();
    await seedTestFileSystem({ 'export.circuit': 'export only' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('export-only-doc'),
        intent: 1,
        file: createGeometryFile('export.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      expect(evaluated[0]?.success).toBe(true);
      const result = await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('export-only-doc'),
        operationId: runtimeOperationIdSchema.parse('export-only-export'),
        target: 'bom',
      });
      expect(result.success, JSON.stringify(result.issues)).toBe(true);
      expect(exportFiles).toHaveBeenCalledOnce();
    } finally {
      await worker.cleanup();
    }
  });
});

describe('issues carried by a throwing evaluate or render', () => {
  const zodFailure = (): Error =>
    z.object({ wasmUrl: z.string() }).safeParse({}).error ?? new Error('The fixture schema accepted its input.');

  const createThrowingKernel = (phase: 'evaluate' | 'render') =>
    defineKernelV2({
      id: `throwing-${phase}`,
      extensions: ['circuit'] as const,
      name: 'Throwing kernel',
      version: '1.0.0',
      views: { model: { title: 'Model', mimeType: 'image/svg+xml' } },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        if (phase === 'evaluate') {
          throw zodFailure();
        }
        return { handle: {}, views: ['model'] as const, exports: [] as const };
      },
      async render() {
        throw zodFailure();
      },
    })();

  it('should not forward a ZodError thrown by evaluate as kernel issues', async () => {
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [createThrowingKernel('evaluate')] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 0,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      expect(evaluated[0]?.success).toBe(false);
      expect(evaluated[0]?.issues).toEqual([
        expect.objectContaining({ severity: 'error', message: zodFailure().message }),
      ]);
      const decoded = msgpackCodec.decode(msgpackCodec.encode(evaluated[0]));
      expect(runtimeDocumentProtocolSchemas.notifies.evaluated.safeParse(decoded).success).toBe(true);
    } finally {
      await worker.cleanup();
    }
  });

  it('should not forward a ZodError thrown by render as kernel issues', async () => {
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [createThrowingKernel('render')] }) });
    await initializeWorkerForTesting(worker);
    const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
    worker.onRendered = (event) => {
      rendered.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 0,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('view'),
        requestId: runtimeRequestIdSchema.parse('request'),
        view: 'model',
      });
      await vi.waitFor(() => {
        expect(rendered).toHaveLength(1);
      });
      expect(rendered[0]?.success).toBe(false);
      expect(rendered[0]?.issues).toEqual([
        expect.objectContaining({ code: 'KERNEL_BINDING_FAILED', severity: 'error', message: zodFailure().message }),
      ]);
      const decoded = msgpackCodec.decode(msgpackCodec.encode(rendered[0]));
      expect(runtimeDocumentProtocolSchemas.notifies.rendered.safeParse(decoded).success).toBe(true);
    } finally {
      await worker.cleanup();
    }
  });
});

describe('issues carried by a throwing export', () => {
  const budgetIssue = {
    message: 'Export tessellation produced 20000001 triangles, over the 20000000-triangle export budget.',
    code: 'RESOURCE_LIMIT',
    type: 'kernel',
    severity: 'error',
    details: {
      producer: 'fixture',
      requested: { form: 'fine', linearTolerance: 0.01, angularTolerance: 5 },
      suggested: { linearTolerance: 0.02, angularTolerance: 9 },
      triangles: 20_000_001,
      budget: 20_000_000,
    },
  } as const;

  class FixtureBuildError extends Error {
    public readonly issues: unknown[];
    public constructor(issues: unknown[]) {
      super('fixture build failed');
      this.issues = issues;
    }
  }

  const exportFailure = async (
    thrown: unknown,
  ): Promise<Awaited<ReturnType<KernelRuntimeWorker['exportDocument']>>> => {
    const kernel = defineKernelV2({
      id: 'throwing-export',
      extensions: ['circuit'] as const,
      name: 'Throwing export kernel',
      version: '1.0.0',
      views: {},
      exports: { mesh: { title: 'Mesh', mimeType: 'model/stl', extension: 'stl' } },
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, views: [] as const, exports: ['mesh'] as const };
      },
      async export() {
        throw thrown;
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const evaluated: Array<Parameters<NonNullable<KernelRuntimeWorker['onEvaluated']>>[0]> = [];
    worker.onEvaluated = (event) => {
      evaluated.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 1,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      await vi.waitFor(() => {
        expect(evaluated).toHaveLength(1);
      });
      return await worker.exportDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        operationId: runtimeOperationIdSchema.parse('export'),
        target: 'mesh',
      });
    } finally {
      await worker.cleanup();
    }
  };

  it('should surface a RESOURCE_LIMIT issue thrown by export with its details intact', async () => {
    const result = await exportFailure(new FixtureBuildError([budgetIssue]));

    expect(result.success).toBe(false);
    expect(result.issues).toEqual([expect.objectContaining(budgetIssue)]);
    expect(result.issues.some((issue) => issue.code === 'KERNEL_BINDING_FAILED')).toBe(false);
  });

  it('should keep a ZodError thrown by export as KERNEL_BINDING_FAILED', async () => {
    const zodFailure = z.object({ wasmUrl: z.string() }).safeParse({}).error ?? new Error('The fixture accepted.');
    const result = await exportFailure(zodFailure);

    expect(result.success).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({ code: 'KERNEL_BINDING_FAILED', severity: 'error', message: zodFailure.message }),
    ]);
  });
});

describe('effective tessellation on the render span', () => {
  const renderMeshSpan = async (
    tessellation: TessellationReport | undefined,
  ): Promise<Record<string, unknown> | undefined> => {
    const kernel = defineKernelV2({
      id: 'reporting-render',
      extensions: ['circuit'] as const,
      name: 'Reporting render kernel',
      version: '1.0.0',
      views: { model: { title: 'Model', mimeType: 'image/svg+xml' } },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, views: ['model'] as const, exports: [] as const };
      },
      async render() {
        return { content: '<svg/>', ...(tessellation === undefined ? {} : { tessellation }) };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const worker = new KernelRuntimeWorker({ runtime: defineRuntime({ kernels: [kernel] }) });
    await initializeWorkerForTesting(worker);
    const telemetry: Array<{ readonly name: string; readonly detail?: Record<string, unknown> }> = [];
    worker.setTelemetrySend(({ entries }) => telemetry.push(...entries));
    const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
    worker.onRendered = (event) => {
      rendered.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 0,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('view'),
        requestId: runtimeRequestIdSchema.parse('request'),
        view: 'model',
      });
      await vi.waitFor(() => {
        expect(rendered).toHaveLength(1);
      });
      expect(rendered[0]?.success, JSON.stringify(rendered[0]?.issues)).toBe(true);
      worker.flushTelemetry();
      return telemetry.find(({ name }) => name === 'kernel.mesh')?.detail;
    } finally {
      await worker.cleanup();
    }
  };

  it('should set tessellation.effective attributes from the render report', async () => {
    const detail = await renderMeshSpan({
      triangles: 56_240,
      vertices: 28_122,
      elapsed: 4700,
      requested: 'medium',
      linearTolerance: 0.1,
      angularTolerance: 17,
    });

    expect(detail).toMatchObject({
      'tessellation.effective.form': 'preset',
      'tessellation.effective.preset': 'medium',
      'tessellation.effective.linearTolerance': 0.1,
      'tessellation.effective.angularTolerance': 17,
      'tessellation.effective.triangles': 56_240,
      'tessellation.effective.elapsed': 4700,
    });
  });

  it('should leave tessellation.effective attributes off a render without a report', async () => {
    const detail = await renderMeshSpan(undefined);

    expect(detail).toBeDefined();
    expect(Object.keys(detail ?? {}).filter((key) => key.startsWith('tessellation.'))).toEqual([]);
  });
});

describe('artifact digest', () => {
  const renderedArtifact = async (
    digest: unknown,
    transform?: (artifact: Artifact) => Artifact,
  ): Promise<Record<string, unknown>> => {
    const kernel = defineKernelV2({
      id: 'digest-render',
      extensions: ['circuit'] as const,
      name: 'Digest render kernel',
      version: '1.0.0',
      views: { model: { title: 'Model', mimeType: 'model/gltf-binary' } },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({ parameters });
      },
      async evaluate() {
        return { handle: {}, views: ['model'] as const, exports: [] as const };
      },
      async render() {
        // A kernel outside the type checker may return anything here.
        return { content: new Uint8Array([1, 2, 3]), digest: digest as string };
      },
    })();
    await seedTestFileSystem({ 'model.circuit': 'board' });
    const middleware = transform
      ? [
          defineMiddlewareV2({
            id: 'digest-middleware',
            name: 'Digest middleware',
            version: '1.0.0',
            async wrapRender(input, handler) {
              const result = await handler(input);
              return result.success ? { ...result, data: transform(result.data) } : result;
            },
          })(),
        ]
      : [];
    const worker = new KernelRuntimeWorker({
      runtime: defineRuntime({ kernels: [kernel], middleware }),
    });
    await initializeWorkerForTesting(worker);
    const rendered: Array<Parameters<NonNullable<KernelRuntimeWorker['onRendered']>>[0]> = [];
    worker.onRendered = (event) => {
      rendered.push(event);
    };
    try {
      worker.handleOpenDocument({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        intent: 0,
        file: createGeometryFile('model.circuit'),
        parameters: {},
        watch: false,
      });
      worker.handleOpenView({
        documentId: runtimeDocumentIdSchema.parse('doc'),
        subscriptionId: runtimeSubscriptionIdSchema.parse('view'),
        requestId: runtimeRequestIdSchema.parse('request'),
        view: 'model',
      });
      await vi.waitFor(() => {
        expect(rendered).toHaveLength(1);
      });
      const [event] = rendered;
      if (!event?.success) {
        throw new Error(JSON.stringify(event?.issues));
      }
      return { ...event.artifact };
    } finally {
      await worker.cleanup();
    }
  };

  it('should deliver the digest a kernel gave its content', async () => {
    expect(await renderedArtifact('board-1')).toMatchObject({
      digest: 'board-1',
    });
  });

  it.each([undefined, '', 'has space', 'x'.repeat(129), 7])('should treat %j as no digest', async (digest) => {
    expect(await renderedArtifact(digest)).not.toHaveProperty('digest');
  });

  it('should keep the digest through a middleware that leaves the content alone', async () => {
    const artifact = await renderedArtifact('board-1', (input) => ({
      ...input,
      units: { length: 'm' },
    }));
    expect(artifact).toMatchObject({ digest: 'board-1' });
  });

  it('should drop a digest that a middleware carried over to other content', async () => {
    const artifact = await renderedArtifact('board-1', (input) => ({
      ...input,
      content: new Uint8Array([9]),
    }));
    expect(artifact).toMatchObject({ content: new Uint8Array([9]) });
    expect(artifact).not.toHaveProperty('digest');
  });

  it('should keep a digest that a middleware gave its own content', async () => {
    const artifact = await renderedArtifact('board-1', (input) => ({
      ...input,
      content: new Uint8Array([9]),
      digest: 'other',
    }));
    expect(artifact).toMatchObject({ digest: 'other' });
  });
});
