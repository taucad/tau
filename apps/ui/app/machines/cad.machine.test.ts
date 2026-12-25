// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mock } from 'vitest-mock-extended';
import { createActor, setup, waitFor } from 'xstate';
import type { AnyActorRef } from 'xstate';
import type { AnyRuntimeDefinition, Evaluation, KernelIssue, Rendering, RuntimeContentInput } from '@taucad/runtime';
import { createRuntimeClient, defineRuntime } from '@taucad/runtime';
import { createFieldRender } from '@taucad/field-core';
import { defineKernel, createKernelSuccess } from '@taucad/runtime/kernel';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { gltfEdgeDetection } from '@taucad/middleware';
import { writeGlb } from '@taucad/geometry-core';
import { z } from 'zod';
import { createMockRuntimeClient, createMockRuntimeDocument } from '@taucad/runtime-testing';
import { defaultOperationTimeout } from '@taucad/ui-core/constants/editor.constants';
import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import { WorkerCodeLoadError } from '@taucad/ui-core/lib/worker-factory';
import { noteWorkerCodeLoadFailure, resetWorkerRealmRecovery } from '#lib/worker-realm-recovery.js';
import {
  cadMachine,
  disposeCadRuntime,
  isKernelFreeSample,
  selectCadBuildStep,
  selectCadEvaluateOptions,
  selectCadFailureIssues,
  selectCadFieldPreview,
} from '#machines/cad.machine.js';
import type { CadContext } from '#machines/cad.machine.js';
import type { AppRuntimeClient, KernelOptionsFactory, LazyKernelOptionsFactory } from '#types/runtime-client.alias.js';
import type { StaleBuildOutcome } from '#lib/stale-build-recovery.js';
import { runtimeEvaluationIdSchema, runtimeRequestIdSchema } from '@taucad/runtime/types';
import { exampleId } from '@taucad/ids/testing';
import { workbenchViewIdSchema } from '@taucad/workbench';

const viewPane2 = exampleId(workbenchViewIdSchema, 'pane-2');

const recoverFromStaleBuild = vi.hoisted(() => vi.fn(async (): Promise<StaleBuildOutcome> => 'transient'));
vi.mock(import('#lib/stale-build-recovery.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  recoverFromStaleBuild,
}));

const kernelOptionsFactory: LazyKernelOptionsFactory = async () => () =>
  mock<ReturnType<KernelOptionsFactory>>({
    config: { tauApiUrl: 'https://api.test', tauWebSocketUrl: 'wss://api.test' },
  });

function fixture(input: Readonly<{ recycleHeapBytes?: number }> = {}) {
  const client = createMockRuntimeClient();
  const runtime = createMockRuntimeDocument();
  vi.mocked(client.open).mockReturnValue(runtime.document);
  const cleanup = vi.fn();
  const connectWork = async (): Promise<{
    type: 'kernelConnected';
    client: AppRuntimeClient;
    cleanups: Array<() => void>;
  }> => ({ type: 'kernelConnected', client, cleanups: [cleanup] });
  const actor = createActor(
    cadMachine.provide({
      actors: {
        connectKernelActor: fromSafeAsync(connectWork),
      },
    }),
    {
      input: { shouldInitializeKernelOnStart: false, fileSystemRoot: '/projects/test', kernelOptionsFactory, ...input },
    },
  );
  actor.start();
  return { client, runtime, cleanup, actor };
}

async function connected(f: ReturnType<typeof fixture>) {
  await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
  return f;
}

async function opened(f: ReturnType<typeof fixture>, entryPath = 'main.ts') {
  await connected(f);
  f.actor.send({ type: 'initializeModel', entryPath });
  await vi.waitFor(() => {
    expect(f.client.open).toHaveBeenCalledOnce();
  });
  await waitFor(f.actor, (snapshot) => snapshot.context.document === f.runtime.document);
  return f;
}

const failure: Rendering = {
  success: false,
  requestId: runtimeRequestIdSchema.parse('failed-view'),
  evaluationId: runtimeEvaluationIdSchema.parse('eval-2'),
  transient: false,
  view: 'model',
  issues: [{ code: 'RUNTIME', type: 'runtime', severity: 'error', message: 'projection failed' }],
};

const noViews: Evaluation = {
  success: true,
  id: runtimeEvaluationIdSchema.parse('empty-evaluation'),
  transient: false,
  views: [],
  exports: [],
  issues: [],
};

/** A CAD unit on an in-process runtime whose GLB view supports edges natively or through middleware. */
function edgeRuntimeActor(provider: 'native' | 'middleware') {
  const renders: Array<RuntimeContentInput | undefined> = [];
  const kernel = defineKernel({
    id: 'interactive-edges',
    name: 'Interactive edges',
    version: '1.0.0',
    extensions: ['edges'],
    views: {
      model: {
        title: 'Model',
        mimeType: 'model/gltf-binary',
        ...(provider === 'native' ? { content: ['includeEdges'] as const } : {}),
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
      return createKernelSuccess({
        parameters: {
          schema: {
            $schema: 'https://json-structure.org/meta/extended/v0/#',
            $id: 'urn:taucad:test:interactive-edges',
            $uses: ['JSONSchemaUnits'],
            name: 'InteractiveEdgesParameters',
            type: 'object',
          },
          defaults: {},
        },
      });
    },
    async evaluate() {
      return { handle: {}, views: ['model'] };
    },
    async render({ content }: { handle: Record<string, unknown>; content?: RuntimeContentInput }) {
      renders.push(content);
      return {
        content: writeGlb({
          nodes: [
            {
              primitives: [
                {
                  mode: 4,
                  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
                  material: {},
                },
                ...(content?.includeEdges
                  ? [
                      {
                        mode: 1,
                        positions: new Float32Array([0, 0, 0, 1, 0, 0]),
                        material: {},
                      },
                    ]
                  : []),
              ],
            },
          ],
        }),
      };
    },
  })();
  const runtime: AnyRuntimeDefinition = defineRuntime({
    kernels: [kernel],
    middleware: provider === 'middleware' ? [gltfEdgeDetection()] : [],
  });
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime,
      fileSystem: fromMemoryFs({ 'main.edges': '' }),
    }),
  });
  const actor = createActor(
    cadMachine.provide({
      actors: {
        connectKernelActor: fromSafeAsync(
          async (): Promise<{
            type: 'kernelConnected';
            client: AppRuntimeClient;
            cleanups: Array<() => void>;
          }> => {
            await client.connect();
            return { type: 'kernelConnected', client, cleanups: [] };
          },
        ),
      },
    }),
    {
      input: {
        shouldInitializeKernelOnStart: false,
        fileSystemRoot: '',
        kernelOptionsFactory,
        operationTimeout: 0,
      },
    },
  );
  actor.start();
  return { actor, renders };
}

/** Whether a successful GLB rendering carries any LINES primitive. */
function hasLinePrimitives(rendering: Rendering | undefined): boolean {
  if (!rendering?.success || rendering.artifact.mimeType !== 'model/gltf-binary') {
    throw new Error('Expected a GLB rendering');
  }
  const bytes = rendering.artifact.content;
  if (typeof bytes === 'string') {
    throw new TypeError('Expected binary GLB');
  }
  const jsonLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true);
  const json = z
    .object({ meshes: z.array(z.object({ primitives: z.array(z.object({ mode: z.number().optional() })) })) })
    .parse(JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))));
  return json.meshes.some((mesh) => mesh.primitives.some((primitive) => primitive.mode === 1));
}

describe('cadMachine watched document', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens one watched source and subscribes the default view', async () => {
    const f = await opened(fixture());
    expect(f.client.open).toHaveBeenCalledWith({
      source: { path: 'main.ts' },
      watch: true,
    });
    expect(f.runtime.viewSpy).toHaveBeenLastCalledWith('model', {});
    expect(f.actor.getSnapshot().context.defaultView).toBe(f.runtime.view);
    f.actor.stop();
  });

  it('follows changing default offers and closes an export-only projection', async () => {
    const f = await opened(fixture());
    const initialCalls = f.runtime.viewSpy.mock.calls.length;
    f.runtime.emitEvaluated({
      ...f.runtime.evaluation,
      id: runtimeEvaluationIdSchema.parse('same-offer-next-evaluation'),
    });
    expect(f.runtime.viewSpy).toHaveBeenCalledTimes(initialCalls);
    f.runtime.emitEvaluated({
      ...noViews,
      views: [{ id: 'drawing', title: 'Drawing', mimeType: 'image/svg+xml' }],
    });
    expect(f.runtime.viewSpy).toHaveBeenLastCalledWith('drawing', {});
    f.runtime.emitEvaluated(noViews);
    expect(f.actor.getSnapshot().context.defaultView).toBeUndefined();
    f.runtime.emitEvaluated(f.runtime.evaluation);
    expect(f.runtime.viewSpy).toHaveBeenLastCalledWith('model', {});
    expect(f.actor.getSnapshot().context.defaultView).toBe(f.runtime.view);
    f.actor.stop();
  });

  it.each(['native', 'middleware'] as const)(
    'requests %s GLB edges through the actual CAD subscription',
    async (provider) => {
      const { actor } = edgeRuntimeActor(provider);
      try {
        await waitFor(actor, (snapshot) => snapshot.value === 'idle');
        actor.send({ type: 'initializeModel', entryPath: 'main.edges' });
        const snapshot = await waitFor(
          actor,
          (state) =>
            state.context.rendering?.success === true &&
            state.context.defaultView?.request.content?.includeEdges === true,
        );
        expect(hasLinePrimitives(snapshot.context.rendering)).toBe(true);
      } finally {
        disposeCadRuntime(actor.getSnapshot().context);
        actor.stop();
      }
    },
  );

  it.each(['native', 'middleware'] as const)(
    'computes %s GLB edges only while a viewer shows them, and again when shown',
    async (provider) => {
      const { actor, renders } = edgeRuntimeActor(provider);
      try {
        await waitFor(actor, (snapshot) => snapshot.value === 'idle');
        actor.send({ type: 'setViewerEdges', viewerId: exampleId(workbenchViewIdSchema, 'pane-1'), shown: false });
        actor.send({ type: 'initializeModel', entryPath: 'main.edges' });
        const hidden = await waitFor(actor, (state) => state.context.rendering?.success === true);
        expect(hidden.context.defaultView?.request.content).toEqual({ includeEdges: false });
        expect(hasLinePrimitives(hidden.context.rendering)).toBe(false);
        expect(renders.map((content) => content?.includeEdges === true)).toEqual([false]);

        // A second viewer that shows lines asks for them for the shared default view.
        actor.send({ type: 'setViewerEdges', viewerId: viewPane2, shown: true });
        const shown = await waitFor(actor, (state) => hasLinePrimitives(state.context.rendering));
        expect(shown.context.defaultView?.request.content).toEqual({ includeEdges: true });
        expect(renders).toHaveLength(2);

        // Once no viewer shows lines the view stops asking for them.
        actor.send({ type: 'setViewerEdges', viewerId: viewPane2, shown: undefined });
        const dropped = await waitFor(
          actor,
          (state) => state.context.rendering?.success === true && !hasLinePrimitives(state.context.rendering),
        );
        expect(dropped.context.defaultView?.request.content).toEqual({ includeEdges: false });
      } finally {
        disposeCadRuntime(actor.getSnapshot().context);
        actor.stop();
      }
    },
  );

  it('commits preview parameters on the existing document', async () => {
    const f = await opened(fixture());
    f.actor.send({ type: 'setPreviewParameters', parameters: { width: 42 } });
    await vi.waitFor(() => {
      expect(f.runtime.document.update).toHaveBeenCalledWith({
        parameters: { width: 42 },
      });
    });
    expect(f.client.open).toHaveBeenCalledOnce();
    f.actor.stop();
  });

  it('sends drag parameters transiently and keeps staged commit bytes separate', async () => {
    const f = await opened(fixture());
    f.actor.send({ type: 'scrubParameters', parameters: { width: 20 } });
    await vi.waitFor(() => {
      expect(f.runtime.document.update).toHaveBeenCalledWith({ parameters: { width: 20 }, transient: true });
    });
    const stage = { 'main.params.json': new Uint8Array([1]) };
    f.actor.send({ type: 'commitParameters', stage });
    await vi.waitFor(() => {
      expect(f.runtime.document.update).toHaveBeenCalledWith({ stage });
    });
    expect(f.client.open).toHaveBeenCalledOnce();
    f.actor.stop();
  });

  it('keeps the last successful rendering and its source revision after a failed view', async () => {
    const f = await opened(fixture());
    const sourceRevision: NonNullable<Rendering['sourceRevision']> = {
      entry: 'main.ts',
      files: { 'main.ts': 'missing' },
    };
    const good: Rendering = { ...f.runtime.rendering, sourceRevision };
    f.runtime.emitRendered(good);
    expect(f.actor.getSnapshot().context.rendering).toBe(good);
    f.runtime.emitRendered(failure);
    expect(f.actor.getSnapshot().context.rendering).toBe(good);
    expect(selectCadFailureIssues(f.actor.getSnapshot())?.[0]?.message).toBe('projection failed');
    f.actor.stop();
  });

  it('clears a retained image only after a successful empty evaluation', async () => {
    const f = await opened(fixture());
    f.runtime.emitRendered(f.runtime.rendering);
    f.runtime.emitEvaluated({ ...noViews, success: false, issues: failure.issues });
    expect(f.actor.getSnapshot().context.rendering).toBe(f.runtime.rendering);
    f.runtime.emitEvaluated(noViews);
    expect(f.actor.getSnapshot().context.rendering).toBeUndefined();
    expect(f.actor.getSnapshot().context.evaluation).toBe(noViews);
    f.actor.stop();
  });

  it('keeps an export-only success after the automatic default reports VIEW_UNAVAILABLE', async () => {
    const f = await opened(fixture());
    f.runtime.emitRendered(f.runtime.rendering);
    f.runtime.emitEvaluated(noViews);
    f.runtime.emitRendered({
      ...failure,
      evaluationId: noViews.id,
      issues: [{ code: 'VIEW_UNAVAILABLE', type: 'runtime', severity: 'error', message: 'No default view is offered' }],
    });
    f.runtime.emitViewStatus('error');

    const snapshot = f.actor.getSnapshot();
    expect(snapshot.matches('error')).toBe(false);
    expect(snapshot.context.evaluation).toBe(noViews);
    expect(snapshot.context.rendering).toBeUndefined();
    expect(snapshot.context.latestRenderingOutcome).toBe('success');
    expect(snapshot.context.kernelIssues.get('main.ts')).toBeUndefined();
    f.actor.stop();
  });

  it('records evaluated diagnostics with no visible projection', async () => {
    const f = await opened(fixture());
    const diagnostic: Evaluation = {
      ...noViews,
      issues: [{ code: 'RUNTIME', type: 'runtime', severity: 'warning', message: 'source warning' }],
    };
    f.runtime.emitEvaluated(diagnostic);
    expect(f.actor.getSnapshot().context.evaluation).toBe(diagnostic);
    expect(f.actor.getSnapshot().context.kernelIssues.get('main.ts')?.[0]?.message).toBe('source warning');
    f.actor.stop();
  });

  it('keeps evaluation diagnostics after a successful default rendering', async () => {
    const f = await opened(fixture());
    const diagnostic: KernelIssue = {
      code: 'RUNTIME',
      type: 'runtime',
      severity: 'warning',
      message: 'source warning',
    };
    const { evaluation, rendering } = f.runtime;
    if (!evaluation.success || !rendering.success) {
      throw new Error('Expected successful runtime fixtures');
    }
    f.runtime.emitEvaluated({ ...evaluation, issues: [diagnostic] });
    f.runtime.emitRendered({ ...rendering, issues: [] });

    expect(f.actor.getSnapshot().context.kernelIssues.get('main.ts')).toEqual([diagnostic]);
    f.actor.stop();
  });

  it('replaces source documents and closes the old view', async () => {
    const f = await opened(fixture());
    const replacement = createMockRuntimeDocument();
    vi.mocked(f.client.open).mockReturnValue(replacement.document);
    f.actor.send({ type: 'setEntryPath', entryPath: 'other.ts' });
    await vi.waitFor(() => {
      expect(f.client.open).toHaveBeenCalledTimes(2);
    });
    expect(f.runtime.view.close).toHaveBeenCalledOnce();
    expect(f.runtime.document.close).toHaveBeenCalledOnce();
    expect(f.client.open).toHaveBeenLastCalledWith({ source: { path: 'other.ts' }, watch: true });
    f.actor.stop();
  });

  it('ignores late events from a replaced source', async () => {
    const f = await opened(fixture());
    const replacement = createMockRuntimeDocument();
    vi.mocked(f.client.open).mockReturnValue(replacement.document);
    f.actor.send({ type: 'setEntryPath', entryPath: 'other.ts' });
    await waitFor(f.actor, (snapshot) => snapshot.context.document === replacement.document);
    f.runtime.emitRendered(f.runtime.rendering);
    f.runtime.emitEvaluated(noViews);
    expect(f.actor.getSnapshot().context.rendering).toBeUndefined();
    expect(f.actor.getSnapshot().context.evaluation).toBeUndefined();
    replacement.emitRendered(replacement.rendering);
    expect(f.actor.getSnapshot().context.rendering).toBe(replacement.rendering);
    f.actor.stop();
  });

  it('releases a document on filesystem binding replacement before reconnecting', async () => {
    const f = await opened(fixture());
    f.actor.send({ type: 'filesystemBindingChanged' });
    await vi.waitFor(() => {
      expect(f.client.terminate).toHaveBeenCalledOnce();
    });
    expect(f.runtime.document.close).toHaveBeenCalledOnce();
    expect(f.runtime.view.close).toHaveBeenCalledOnce();
    expect(f.cleanup).toHaveBeenCalledOnce();
    f.actor.stop();
  });

  it('parks the watched document and client while retaining the last frame', async () => {
    const f = await opened(fixture());
    f.runtime.emitRendered(f.runtime.rendering);
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
    f.actor.send({ type: 'parkRuntime' });
    await waitFor(f.actor, (snapshot) => snapshot.value === 'parked');
    expect(f.runtime.view.close).toHaveBeenCalledOnce();
    expect(f.runtime.document.close).toHaveBeenCalledOnce();
    expect(f.client.terminate).toHaveBeenCalledOnce();
    expect(f.actor.getSnapshot().context.rendering).toBe(f.runtime.rendering);
    f.actor.stop();
  });

  it('reopens a watched document on reveal while keeping the parked frame until replacement', async () => {
    const f = await opened(fixture());
    f.runtime.emitRendered(f.runtime.rendering);
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
    f.actor.send({ type: 'parkRuntime' });
    await waitFor(f.actor, (snapshot) => snapshot.value === 'parked');
    const revealed = createMockRuntimeDocument();
    vi.mocked(f.client.open).mockReturnValue(revealed.document);
    f.actor.send({ type: 'resumeRuntime' });
    await vi.waitFor(() => {
      expect(f.client.open).toHaveBeenCalledTimes(2);
    });
    expect(f.actor.getSnapshot().context.rendering).toBe(f.runtime.rendering);
    revealed.emitRendered(revealed.rendering);
    expect(f.actor.getSnapshot().context.rendering).toBe(revealed.rendering);
    f.actor.stop();
  });

  it('reports a failed default view without discarding its prior frame', async () => {
    const f = await opened(fixture());
    f.runtime.emitRendered(f.runtime.rendering);
    f.runtime.emitViewStatus('error');
    expect(f.actor.getSnapshot().value).toBe('error');
    expect(f.actor.getSnapshot().context.rendering).toBe(f.runtime.rendering);
    f.runtime.emitRendered(failure);
    expect(selectCadFailureIssues(f.actor.getSnapshot())?.[0]?.message).toBe('projection failed');
    f.actor.stop();
  });

  it('applies operation timeout before opening and updates a live client', async () => {
    const f = await connected(fixture());
    expect(f.client.setOperationTimeout).toHaveBeenCalledWith(defaultOperationTimeout);
    f.actor.send({ type: 'setOperationTimeout', operationTimeout: 12_000 });
    expect(f.client.setOperationTimeout).toHaveBeenCalledWith(12_000);
    f.actor.stop();
  });

  it('re-evaluates the open document with new evaluate options and reopens with them', async () => {
    const f = await opened(fixture());
    f.actor.send({ type: 'setEvaluateOptions', evaluateOptions: { meshAdaptivity: 0 } });
    expect(f.runtime.document.update).toHaveBeenCalledWith({ evaluateOptions: { meshAdaptivity: 0 } });
    expect(selectCadEvaluateOptions(f.actor.getSnapshot())).toEqual({ meshAdaptivity: 0 });
    f.runtime.emitRendered(f.runtime.rendering);
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
    f.actor.send({ type: 'parkRuntime' });
    await waitFor(f.actor, (snapshot) => snapshot.value === 'parked');
    vi.mocked(f.client.open).mockReturnValue(createMockRuntimeDocument().document);
    f.actor.send({ type: 'resumeRuntime' });
    await vi.waitFor(() => {
      expect(f.client.open).toHaveBeenLastCalledWith(
        expect.objectContaining({ evaluateOptions: { meshAdaptivity: 0 } }),
      );
    });
    f.actor.stop();
  });

  it('uses one shared cleanup for document and client at the React boundary', async () => {
    const f = await opened(fixture());
    const context: CadContext = f.actor.getSnapshot().context;
    disposeCadRuntime(context);
    expect(f.runtime.view.close).toHaveBeenCalledOnce();
    expect(f.runtime.document.close).toHaveBeenCalledOnce();
    expect(f.client.terminate).toHaveBeenCalledOnce();
    expect(f.cleanup).toHaveBeenCalledOnce();
    f.actor.stop();
  });
  it.each(['first', 'both'] as const)('should retain only refused real view subscriptions: %s', async (mode) => {
    const f = fixture();
    const firstError = new Error('rendered subscription refused');
    const secondError = new Error('status subscription refused');
    const first = vi.fn<() => void>(() => {
      throw firstError;
    });
    const second = vi.fn<() => void>(() => {
      if (mode === 'both') {
        throw secondError;
      }
    });
    vi.mocked(f.runtime.view.on).mockReturnValueOnce(first).mockReturnValueOnce(second);
    await opened(f);
    try {
      f.actor.send({ type: 'closeRuntime' });
      await waitFor(f.actor, (state) => state.matches('runtimeCloseFailed'));
      expect(first).toHaveBeenCalledOnce();
      expect(second).toHaveBeenCalledOnce();
      expect(f.actor.getSnapshot().matches('runtimeClosed')).toBe(false);
      const error = f.actor.getSnapshot().context.runtimeCloseError;
      if (mode === 'both') {
        expect(error).toBeInstanceOf(AggregateError);
        if (!(error instanceof AggregateError)) {
          throw new Error('Expected both subscription failures');
        }
        expect(error.errors).toEqual([firstError, secondError]);
      } else {
        expect(error).toBe(firstError);
      }
      first.mockImplementation(() => undefined);
      second.mockImplementation(() => undefined);
      f.actor.send({ type: 'closeRuntime' });
      await waitFor(f.actor, (state) => state.matches('runtimeClosed'));
      expect(first).toHaveBeenCalledTimes(2);
      expect(second).toHaveBeenCalledTimes(mode === 'both' ? 2 : 1);
      expect(f.client.shutdown).toHaveBeenCalledOnce();
    } finally {
      f.actor.stop();
    }
  });

  it('should not leave closing on late document, view or worker status', async () => {
    const f = await opened(fixture());
    const release = Promise.withResolvers<void>();
    vi.mocked(f.client.shutdown).mockImplementation(async () => release.promise);
    try {
      f.actor.send({ type: 'closeRuntime' });
      await vi.waitFor(() => {
        expect(f.client.shutdown).toHaveBeenCalledOnce();
      });
      for (const event of [
        { type: 'documentStatusChanged', status: 'ready' },
        { type: 'defaultViewStatusChanged', status: 'rendering' },
        { type: 'stateChanged', state: 'error' },
      ] as const) {
        f.actor.send(event);
        expect(f.actor.getSnapshot().matches('runtimeClosing')).toBe(true);
      }
    } finally {
      release.resolve();
      f.actor.stop();
    }
  });

  it('should attempt document, view and all subscriptions and retry only failed owners', async () => {
    const f = await opened(fixture());
    const refusal = new Error('document listener refused');
    const failed = vi.fn<() => void>(() => {
      throw refusal;
    });
    const successful = vi.fn();
    f.actor.send({
      type: 'documentOpened',
      document: f.runtime.document,
      defaultView: f.runtime.view,
      cleanups: [failed, successful],
      requestId: f.actor.getSnapshot().context.openAttempt,
    });
    try {
      f.actor.send({ type: 'closeRuntime' });
      await waitFor(f.actor, (state) => state.matches('runtimeCloseFailed'));
      expect(f.actor.getSnapshot().context.runtimeCloseError).toBe(refusal);
      expect(f.actor.getSnapshot().context.documentCleanups).toEqual([failed]);
      expect(successful).toHaveBeenCalledOnce();
      expect(f.runtime.document.close).toHaveBeenCalledOnce();
      expect(f.runtime.view.close).toHaveBeenCalledOnce();
      expect(f.cleanup).toHaveBeenCalledOnce();
      failed.mockImplementation(() => undefined);
      f.actor.send({ type: 'closeRuntime' });
      await waitFor(f.actor, (state) => state.matches('runtimeClosed'));
      expect(failed).toHaveBeenCalledTimes(2);
      expect(successful).toHaveBeenCalledOnce();
      expect(f.client.shutdown).toHaveBeenCalledOnce();
      expect(f.runtime.document.close).toHaveBeenCalledOnce();
      expect(f.runtime.view.close).toHaveBeenCalledOnce();
    } finally {
      f.actor.stop();
    }
  });

  it('should drain late document ownership without replacing the closing document', async () => {
    const f = await opened(fixture());
    const release = Promise.withResolvers<void>();
    vi.mocked(f.client.shutdown).mockImplementation(async () => release.promise);
    const late = createMockRuntimeDocument();
    const refusal = new Error('late listener refused');
    const failed = vi.fn<() => void>(() => {
      throw refusal;
    });
    const successful = vi.fn();
    try {
      f.actor.send({ type: 'closeRuntime' });
      await vi.waitFor(() => {
        expect(f.client.shutdown).toHaveBeenCalledOnce();
      });
      f.actor.send({
        type: 'documentOpened',
        document: late.document,
        defaultView: late.view,
        cleanups: [failed, successful],
        requestId: f.actor.getSnapshot().context.openAttempt,
      });
      expect(f.actor.getSnapshot().context.document).toBe(f.runtime.document);
      release.resolve();
      await waitFor(f.actor, (state) => state.matches('runtimeCloseFailed'));
      expect(f.actor.getSnapshot().context.runtimeCloseError).toBe(refusal);
      expect(f.actor.getSnapshot().context.documentCleanups).toEqual([failed]);
      expect(successful).toHaveBeenCalledOnce();
      expect(late.view.close).toHaveBeenCalledOnce();
      expect(late.document.close).toHaveBeenCalledOnce();
      failed.mockImplementation(() => undefined);
      f.actor.send({ type: 'closeRuntime' });
      await waitFor(f.actor, (state) => state.matches('runtimeClosed'));
      expect(f.client.shutdown).toHaveBeenCalledOnce();
      expect(failed).toHaveBeenCalledTimes(2);
      expect(successful).toHaveBeenCalledOnce();
    } finally {
      release.resolve();
      f.actor.stop();
    }
  });

  it.each(['connected', 'parked', 'refused'] as const)(
    'should acknowledge repeated close of a %s owner without projection success',
    async (mode) => {
      const f =
        mode === 'refused'
          ? (() => {
              const actor = createActor(
                cadMachine.provide({
                  actors: {
                    connectKernelActor: fromSafeAsync(async () => {
                      throw new Error('initialization refused');
                    }),
                  },
                }),
                { input: { shouldInitializeKernelOnStart: false, fileSystemRoot: '', kernelOptionsFactory } },
              ).start();
              return { actor, client: createMockRuntimeClient() };
            })()
          : await connected(fixture());
      try {
        if (mode === 'refused') {
          await waitFor(f.actor, (state) => state.matches('error'));
        }
        if (mode === 'parked') {
          f.actor.send({ type: 'parkRuntime' });
        }
        f.actor.send({ type: 'closeRuntime' });
        await waitFor(f.actor, (state) => state.matches('runtimeClosed'));
        f.actor.send({ type: 'closeRuntime' });
        expect(f.actor.getSnapshot().matches('runtimeClosed')).toBe(true);
        expect(f.client.shutdown).toHaveBeenCalledTimes(mode === 'connected' ? 1 : 0);
        expect(f.actor.getSnapshot().context.kernelClient).toBeUndefined();
      } finally {
        f.actor.stop();
      }
    },
  );

  it('should await the privately connecting client and fence binding and restore intents', async () => {
    const runtime = await import('@taucad/runtime/client');
    // The connection loads these before it connects. Loaded here, a slow first load is not part of the wait below.
    await Promise.all([import('@taucad/runtime/filesystem'), import('#telemetry/runtime-telemetry.js')]);
    const client = createMockRuntimeClient();
    const ready = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    vi.mocked(client.connect).mockImplementation(async () => ready.promise);
    vi.mocked(client.shutdown).mockImplementation(async () => closed.promise);
    vi.spyOn(runtime, 'createRuntimeClient').mockReturnValue(client);
    const fileManager = createActor(
      setup({}).createMachine({
        initial: 'ready',
        context: {
          contentService: { id: 'original' },
          openFileSystemBridge: () => ({ port: new MessageChannel().port1, dispose: () => undefined }),
        },
        on: { replace: { context: { contentService: { id: 'replacement' } } } },
        states: { ready: {} },
      }),
    ).start();
    const actor = createActor(cadMachine, {
      input: {
        shouldInitializeKernelOnStart: false,
        // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- real ready actor supplies the connection owner's read-only filesystem seam
        fileManagerRef: fileManager as unknown as NonNullable<CadContext['fileManagerRef']>,
        kernelOptionsFactory,
        fileSystemRoot: '/projects/test',
      },
    }).start();
    try {
      await vi.waitFor(() => {
        expect(client.connect).toHaveBeenCalledOnce();
      });
      expect(actor.getSnapshot().context.kernelClient).toBeUndefined();
      actor.send({ type: 'closeRuntime' });
      await vi.waitFor(() => {
        expect(client.shutdown).toHaveBeenCalledOnce();
      });
      fileManager.send({ type: 'replace' });
      actor.send({ type: 'restoreParameters' });
      expect(actor.getSnapshot().matches('runtimeClosed')).toBe(false);
      expect(client.terminate).not.toHaveBeenCalled();
      expect(client.open).not.toHaveBeenCalled();
      closed.resolve();
      await waitFor(actor, (state) => state.matches('runtimeClosed'));
      ready.resolve();
      await Promise.resolve();
      expect(actor.getSnapshot().context.kernelClient).toBeUndefined();
      actor.send({ type: 'filesystemBindingChanged' });
      expect(actor.getSnapshot().matches('runtimeClosed')).toBe(true);
      expect(runtime.createRuntimeClient).toHaveBeenCalledOnce();
    } finally {
      closed.resolve();
      ready.resolve();
      actor.stop();
      fileManager.stop();
    }
  });

  it.each(['client', 'subscription', 'both'] as const)(
    'should retain exact %s failures and retry only failed cleanup ownership',
    async (owner) => {
      const f = await connected(fixture());
      const clientFailure = new Error('shutdown refused');
      const callbackFailure = new Error('subscription refused');
      const failed = vi.fn(() => undefined);
      const successful = vi.fn();
      if (owner !== 'subscription') {
        vi.mocked(f.client.shutdown).mockRejectedValue(clientFailure);
      }
      if (owner !== 'client') {
        failed.mockImplementation(() => {
          throw callbackFailure;
        });
      }
      f.actor.send({ type: 'kernelAllocated', client: f.client, cleanups: [failed, successful] });
      try {
        f.actor.send({ type: 'closeRuntime' });
        await waitFor(f.actor, (state) => state.matches('runtimeCloseFailed'));
        const error = f.actor.getSnapshot().context.runtimeCloseError;
        if (owner === 'both') {
          expect(error).toBeInstanceOf(AggregateError);
          if (!(error instanceof AggregateError)) {
            throw new Error('Expected both failures');
          }
          expect(error.errors).toEqual([clientFailure, callbackFailure]);
        } else {
          expect(error).toBe(owner === 'client' ? clientFailure : callbackFailure);
        }
        expect(successful).toHaveBeenCalledOnce();
        expect(f.actor.getSnapshot().context.eventCleanups).toEqual(owner === 'client' ? [] : [failed]);
        vi.mocked(f.client.shutdown).mockResolvedValue(undefined);
        failed.mockImplementation(() => undefined);
        f.actor.send({ type: 'closeRuntime' });
        await waitFor(f.actor, (state) => state.matches('runtimeClosed'));
        expect(successful).toHaveBeenCalledOnce();
        expect(f.client.shutdown).toHaveBeenCalledTimes(owner === 'subscription' ? 1 : 2);
        expect(failed).toHaveBeenCalledTimes(owner === 'client' ? 1 : 2);
      } finally {
        f.actor.stop();
      }
    },
  );
});

// D-RT-03: WebAssembly memory never shrinks, so a runtime worker kept the session's largest heap until the tab died.
describe('cadMachine heap recycle', () => {
  const mebibyte = 2 ** 20;
  const recycleHeapBytes = 512 * mebibyte;

  const renderedAt = (f: ReturnType<typeof fixture>, heapBytes: number, requestId: string): Rendering => {
    const { rendering: base } = f.runtime;
    if (!base.success) {
      throw new Error('The mock document renders successfully.');
    }
    const rendering: Rendering = { ...base, requestId: runtimeRequestIdSchema.parse(requestId), heapBytes };
    f.runtime.emitRendered(rendering);
    return rendering;
  };

  it('recycles the runtime once its heap grows past the threshold and its first render, keeping the frame', async () => {
    const f = await opened(fixture({ recycleHeapBytes }));
    renderedAt(f, 600 * mebibyte, 'first');
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
    renderedAt(f, 650 * mebibyte, 'second');
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
    expect(f.client.terminate).not.toHaveBeenCalled();

    const grown = renderedAt(f, 800 * mebibyte, 'third');
    await vi.waitFor(() => {
      expect(f.client.terminate).toHaveBeenCalledOnce();
    });
    await vi.waitFor(() => {
      expect(f.client.open).toHaveBeenCalledTimes(2);
    });
    expect(f.runtime.document.close).toHaveBeenCalledOnce();
    expect(f.actor.getSnapshot().context.rendering).toBe(grown);
    f.actor.stop();
  });

  it('reopens a recycled runtime with the parameters being previewed', async () => {
    const f = await opened(fixture({ recycleHeapBytes }));
    renderedAt(f, 600 * mebibyte, 'first');
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
    f.actor.send({ type: 'setPreviewParameters', parameters: { width: 42 } });
    await vi.waitFor(() => {
      expect(f.runtime.document.update).toHaveBeenCalledWith({ parameters: { width: 42 } });
    });
    renderedAt(f, 800 * mebibyte, 'previewed');
    await vi.waitFor(() => {
      expect(f.client.open).toHaveBeenCalledTimes(2);
    });
    expect(f.client.open).toHaveBeenLastCalledWith({
      source: { path: 'main.ts' },
      parameters: { width: 42 },
      watch: true,
    });
    f.actor.stop();
  });

  it('never recycles on the first render of a fresh runtime, however large', async () => {
    const f = await opened(fixture({ recycleHeapBytes }));
    renderedAt(f, 2048 * mebibyte, 'first');
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
    expect(f.client.terminate).not.toHaveBeenCalled();
    f.actor.stop();
  });

  it('never recycles without a threshold', async () => {
    const f = await opened(fixture());
    renderedAt(f, 100 * mebibyte, 'first');
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
    renderedAt(f, 4096 * mebibyte, 'second');
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
    expect(f.client.terminate).not.toHaveBeenCalled();
    f.actor.stop();
  });
});

describe('cadMachine after a refused engine delivery', () => {
  it('renders on the next initializeModel once the engine host answers, with no reload', async () => {
    /* The host is down for the first evaluation and back for the next, as a kernel that fetches its engine
     * on demand (cadmpeg) sees it; the refusal carries its issue the way `CadmpegEngineError` does. */
    let hostReachable = false;
    const evaluations = vi.fn();
    const refusal: KernelIssue = {
      message: 'cadmpeg could not load the sldprt engine from dependencies.taucad.dev: the host could not be reached.',
      code: 'KERNEL_BINDING_FAILED',
      type: 'kernel',
      severity: 'error',
      details: { producer: 'cadmpeg', engineFailure: 'unreachable', format: 'sldprt', host: 'dependencies.taucad.dev' },
    };
    const kernel = defineKernel({
      id: 'engine-on-demand',
      name: 'Engine on demand',
      version: '1.0.0',
      extensions: ['sldprt'],
      views: { model: { title: 'Model', mimeType: 'model/gltf-binary' } },
      exports: {},
      async initialize() {
        return {};
      },
      async resolve({ entryPath }) {
        return { resolved: [entryPath], unresolved: [] };
      },
      async describe() {
        return createKernelSuccess({
          parameters: {
            schema: {
              $schema: 'https://json-structure.org/meta/extended/v0/#',
              $id: 'urn:taucad:test:engine-on-demand',
              $uses: ['JSONSchemaUnits'],
              name: 'EngineOnDemandParameters',
              type: 'object',
            },
            defaults: {},
          },
        });
      },
      async evaluate() {
        evaluations();
        if (!hostReachable) {
          throw Object.assign(new Error(refusal.message), { issues: [refusal] });
        }
        return { handle: {} };
      },
      async render() {
        return {
          content: writeGlb({
            nodes: [
              { primitives: [{ mode: 4, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), material: {} }] },
            ],
          }),
        };
      },
    })();
    const runtime: AnyRuntimeDefinition = defineRuntime({ kernels: [kernel] });
    const clients: AppRuntimeClient[] = [];
    const actor = createActor(
      cadMachine.provide({
        actors: {
          // Each connect is a fresh client, as a reconnect is a fresh worker in the app.
          connectKernelActor: fromSafeAsync(
            async (): Promise<{ type: 'kernelConnected'; client: AppRuntimeClient; cleanups: Array<() => void> }> => {
              const client = createRuntimeClient({
                transport: inProcessTransport({ runtime, fileSystem: fromMemoryFs({ 'part.sldprt': 'native' }) }),
              });
              clients.push(client);
              await client.connect();
              return { type: 'kernelConnected', client, cleanups: [] };
            },
          ),
        },
      }),
      {
        input: { shouldInitializeKernelOnStart: false, fileSystemRoot: '', kernelOptionsFactory, operationTimeout: 0 },
      },
    );
    actor.start();
    try {
      await waitFor(actor, (snapshot) => snapshot.value === 'idle');
      actor.send({ type: 'initializeModel', entryPath: 'part.sldprt' });
      const failed = await waitFor(actor, (snapshot) => snapshot.value === 'error');
      expect(selectCadFailureIssues(failed)).toEqual([expect.objectContaining({ details: refusal.details })]);
      expect(evaluations).toHaveBeenCalledOnce();

      hostReachable = true;
      actor.send({ type: 'initializeModel', entryPath: 'part.sldprt' });
      const recovered = await waitFor(
        actor,
        (snapshot) => snapshot.value === 'idle' && snapshot.context.latestRenderingOutcome === 'success',
      );
      expect(recovered.context.rendering?.success).toBe(true);
      expect(selectCadFailureIssues(recovered)).toBeUndefined();
      expect(evaluations).toHaveBeenCalledTimes(2);
      expect(clients).toHaveLength(2);
    } finally {
      actor.stop();
    }
  });
});

/*
 * PL7 staging verification 2026-11-21 (row 5): the kernel's runtime worker failed to load its script, or replicad, its
 * static import. The worker factory heard it, but the CAD unit, the worker's owner, met only a closed channel ("Channel
 * closed") and started no new worker. A worker is its own realm, so only a new one can load the code (FP10).
 */
describe('cadMachine after its runtime worker’s code failed to load', () => {
  afterEach(() => {
    resetWorkerRealmRecovery();
    recoverFromStaleBuild.mockClear();
  });

  const loadFailure = (): WorkerCodeLoadError =>
    new WorkerCodeLoadError('runtime', new TypeError('Importing a module script failed.'));

  /**
   * Connects whose worker's code fails to load on the first `failing` attempts: the page hears it first (the factory's
   * page handler), then the owner (the event), then the transport closes its channel.
   */
  function failingConnects(failing: number) {
    const clients: AppRuntimeClient[] = [];
    const actor = createActor(
      cadMachine.provide({
        actors: {
          connectKernelActor: fromSafeAsync(
            async ({
              input,
            }: {
              readonly input: { readonly machineRef: AnyActorRef };
            }): Promise<{ type: 'kernelConnected'; client: AppRuntimeClient; cleanups: Array<() => void> }> => {
              const client: AppRuntimeClient = createMockRuntimeClient();
              clients.push(client);
              input.machineRef.send({ type: 'kernelAllocated', client, cleanups: [] });
              if (clients.length <= failing) {
                const failure = loadFailure();
                noteWorkerCodeLoadFailure(failure);
                input.machineRef.send({ type: 'kernelWorkerCodeLoadFailed', client, failure });
                throw new Error('Channel closed');
              }
              return { type: 'kernelConnected', client, cleanups: [] };
            },
          ),
        },
      }),
      { input: { shouldInitializeKernelOnStart: false, fileSystemRoot: '/projects/test', kernelOptionsFactory } },
    );
    actor.start();
    return { actor, clients };
  }

  it('replaces the worker at once, with no reload, and connects on the new one', async () => {
    const { actor, clients } = failingConnects(1);
    try {
      await waitFor(actor, (snapshot) => snapshot.value === 'idle', { timeout: 5000 });

      expect(clients).toHaveLength(2);
      expect(selectCadFailureIssues(actor.getSnapshot())).toBeUndefined();
      expect(recoverFromStaleBuild).not.toHaveBeenCalled();
    } finally {
      actor.stop();
    }
  });

  it('replaces it again after the backoff when the new worker fails too', async () => {
    const { actor, clients } = failingConnects(2);
    try {
      await waitFor(actor, (snapshot) => snapshot.value === 'idle', { timeout: 5000 });

      expect(clients).toHaveLength(3);
    } finally {
      actor.stop();
    }
  });

  it('stops at the bound and shows the load failure, never only a closed channel, for the page to offer Reload', async () => {
    const { actor, clients } = failingConnects(Number.POSITIVE_INFINITY);
    try {
      const failed = await waitFor(actor, (snapshot) => snapshot.value === 'error', { timeout: 5000 });
      await new Promise((resolve) => {
        setTimeout(resolve, 1500);
      });

      expect(clients).toHaveLength(3);
      expect(actor.getSnapshot().value).toBe('error');
      const issues = selectCadFailureIssues(failed);
      expect(issues).toHaveLength(1);
      expect(issues?.[0]?.message).toMatch(/Importing a module script failed/u);
      expect(recoverFromStaleBuild).toHaveBeenCalledExactlyOnceWith(expect.any(WorkerCodeLoadError), 'loader');
    } finally {
      actor.stop();
    }
  });

  it('replaces a worker whose code failed after it connected, as a later import inside it can', async () => {
    const f = fixture();
    await connected(f);

    f.actor.send({ type: 'kernelWorkerCodeLoadFailed', client: f.client, failure: loadFailure() });

    await waitFor(f.actor, (snapshot) => snapshot.value === 'connecting' || snapshot.value === 'replacingWorker');
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
    expect(f.client.terminate).toHaveBeenCalled();
    f.actor.stop();
  });

  it('ignores a failure from a worker it has already let go', async () => {
    const f = fixture();
    await connected(f);

    f.actor.send({ type: 'kernelWorkerCodeLoadFailed', client: createMockRuntimeClient(), failure: loadFailure() });

    expect(f.actor.getSnapshot().value).toBe('idle');
    expect(f.client.terminate).not.toHaveBeenCalled();
    f.actor.stop();
  });
});

describe('cadMachine uniform preview of a field (parameter-record policy rule 6)', () => {
  /** The sphere field's one slot, a WGSL name. */
  const radiusSlot = 'm_radius';
  const sphere = (radius: number) =>
    createFieldRender({
      code: 'var<private> m_radius: f32;\nfn m_field(p: vec3f) -> f32 { return length(p) - m_radius; }',
      entries: { field: 'm_field' },
      uniforms: [{ name: 'm_radius', type: 'f32', pointer: '/radius', value: radius }],
      bounds: { min: [-20, -20, -20], max: [20, 20, 20] },
      part: { id: 'sphere', name: 'Sphere' },
    }).content;

  /** The mock document's rendering, drawn as a sphere field of `radius`. */
  const sphereRendering = (f: ReturnType<typeof fixture>, radius: number): Rendering => {
    const { rendering: base } = f.runtime;
    if (!base.success) {
      throw new Error('The mock document renders successfully.');
    }
    return {
      ...base,
      hash: `sphere-${radius}`,
      artifact: { mimeType: 'model/vnd.tau.field+json', content: sphere(radius) },
    };
  };

  /** A unit whose committed rendering is a sphere field of `radius`, settled and idle. */
  const onField = async (radius = 10) => {
    const f = await opened(fixture());
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');
    const committed = sphereRendering(f, radius);
    f.runtime.emitRendered(committed);
    expect(f.actor.getSnapshot().context.rendering).toBe(committed);
    vi.mocked(f.runtime.document.update).mockClear();
    return f;
  };

  it('should write a drag sample to the field’s uniforms with no kernel run, until the commit’s rendering', async () => {
    const f = await onField();
    f.actor.send({ type: 'scrubParameters', parameters: { radius: 12 } });
    expect(selectCadFieldPreview(f.actor.getSnapshot())).toEqual({ hash: 'sphere-10', values: { [radiusSlot]: 12 } });
    f.actor.send({ type: 'scrubParameters', parameters: { radius: 14 } });
    expect(selectCadFieldPreview(f.actor.getSnapshot())?.values).toEqual({ [radiusSlot]: 14 });
    expect(f.actor.getSnapshot().value).toBe('idle');
    expect(f.runtime.document.update).not.toHaveBeenCalled();

    // The release commits through the ordinary staged write; the preview stays on screen until its rendering lands.
    const stage = { 'main.params.json': new Uint8Array([1]) };
    f.actor.send({ type: 'commitParameters', stage });
    await vi.waitFor(() => {
      expect(f.runtime.document.update).toHaveBeenCalledWith({ stage });
    });
    expect(selectCadFieldPreview(f.actor.getSnapshot())).toBeDefined();
    f.runtime.emitRendered(sphereRendering(f, 14));
    expect(selectCadFieldPreview(f.actor.getSnapshot())).toBeUndefined();
    f.actor.stop();
  });

  it('should keep a field’s preview over a failed build and a change of entry, until a rendering ends it', async () => {
    const f = await onField();
    f.actor.send({ type: 'scrubParameters', parameters: { radius: 12 } });
    const preview = selectCadFieldPreview(f.actor.getSnapshot());
    expect(preview).toBeDefined();
    f.runtime.emitEvaluated({
      success: false,
      id: runtimeEvaluationIdSchema.parse('broken'),
      transient: false,
      issues: [],
    });
    expect(selectCadFieldPreview(f.actor.getSnapshot())).toBe(preview);
    f.actor.send({ type: 'setEntryPath', entryPath: 'other.ts' });
    expect(selectCadFieldPreview(f.actor.getSnapshot())).toBe(preview);
    f.actor.stop();
  });

  it('should keep the GPU’s issues for the field on screen until another kind of rendering', async () => {
    const f = await onField();
    const issue = { message: 'too slow', code: 'RESOURCE_LIMIT', severity: 'warning' } as const;
    f.actor.send({ type: 'gpuIssuesReported', issues: [issue] });
    expect(f.actor.getSnapshot().context.gpuIssues).toEqual([issue]);
    f.runtime.emitRendered(sphereRendering(f, 11));
    expect(f.actor.getSnapshot().context.gpuIssues).toEqual([issue]);
    f.runtime.emitRendered(f.runtime.rendering);
    expect(f.actor.getSnapshot().context.gpuIssues).toEqual([]);
    f.actor.stop();
  });

  it('should clear the field’s GPU issues when another GPU-presented kind replaces it', async () => {
    const f = await onField();
    const issue = { message: 'too slow', code: 'RESOURCE_LIMIT', severity: 'warning' } as const;
    f.actor.send({ type: 'gpuIssuesReported', issues: [issue] });
    const field = sphereRendering(f, 11);
    if (!field.success) {
      throw new Error('The sphere rendering succeeds.');
    }
    f.runtime.emitRendered({
      ...field,
      hash: 'table-1',
      artifact: {
        mimeType: 'model/vnd.tau.brep-table',
        content: new Uint8Array([0x54, 0x46, 0x54, 0x31, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      },
    });
    expect(f.actor.getSnapshot().context.gpuIssues).toEqual([]);
    // A table never takes the field's uniform lane.
    expect(isKernelFreeSample(f.actor.getSnapshot(), { parameters: { radius: 12 } })).toBe(false);
    f.actor.stop();
  });

  it('should end a drag that was not committed without rendering the committed values again', async () => {
    const f = await onField();
    f.actor.send({ type: 'scrubParameters', parameters: { radius: 12 } });
    f.actor.send({ type: 'restoreParameters' });
    expect(selectCadFieldPreview(f.actor.getSnapshot())).toBeUndefined();
    expect(f.actor.getSnapshot().value).toBe('idle');
    expect(f.runtime.document.update).not.toHaveBeenCalled();
    f.actor.stop();
  });

  it('should send a parameter with no slot, or unit-bearing text, down the transient lane', async () => {
    const f = await onField();
    f.actor.send({ type: 'scrubParameters', parameters: { segments: 3 } });
    await vi.waitFor(() => {
      expect(f.runtime.document.update).toHaveBeenCalledWith({ parameters: { segments: 3 }, transient: true });
    });
    expect(selectCadFieldPreview(f.actor.getSnapshot())).toBeUndefined();
    await waitFor(f.actor, (snapshot) => snapshot.value === 'idle');

    vi.mocked(f.runtime.document.update).mockClear();
    f.actor.send({ type: 'scrubParameters', parameters: { radius: '20 in' } });
    await vi.waitFor(() => {
      expect(f.runtime.document.update).toHaveBeenCalledWith({ parameters: { radius: '20 in' }, transient: true });
    });
    expect(selectCadFieldPreview(f.actor.getSnapshot())).toBeUndefined();
    f.actor.stop();
  });
});

describe('one build, from its request to its default view', () => {
  const evaluated = (f: ReturnType<typeof fixture>, id: string): Evaluation =>
    ({ ...f.runtime.evaluation, id, success: true, views: [{ id: 'model' }] }) as unknown as Evaluation;
  const rendered = (evaluationId: string): Rendering =>
    ({
      success: true,
      view: 'model',
      artifact: { mimeType: 'model/gltf-binary', content: new Uint8Array() },
      hash: evaluationId,
      requestId: runtimeRequestIdSchema.parse(evaluationId),
      evaluationId: runtimeEvaluationIdSchema.parse(evaluationId),
      transient: false,
      issues: [],
    }) satisfies Rendering;

  it('should keep building between an evaluation and the default view that answers for it', async () => {
    const f = await opened(fixture());
    const steps: Array<ReturnType<typeof selectCadBuildStep>> = [];
    const subscription = f.actor.subscribe((snapshot) => {
      steps.push(selectCadBuildStep(snapshot));
    });
    try {
      f.actor.send({ type: 'documentStatusChanged', status: 'evaluating' });
      f.actor.send({ type: 'kernelProgress', phase: 'bundling' });
      f.actor.send({ type: 'kernelProgress', phase: 'evaluate' });
      f.actor.send({ type: 'documentEvaluated', evaluation: evaluated(f, 'evaluation-2') });
      f.actor.send({ type: 'documentStatusChanged', status: 'ready' });
      expect(f.actor.getSnapshot().hasTag('cad-loading')).toBe(true);
      f.actor.send({ type: 'defaultViewStatusChanged', status: 'rendering' });
      expect(steps.filter((step, index) => index === 0 || step !== steps[index - 1])).toEqual([
        'bundling',
        'evaluating',
        'viewing',
      ]);

      f.actor.send({ type: 'defaultRendered', rendering: rendered('evaluation-2') });
      expect(f.actor.getSnapshot().hasTag('cad-loading')).toBe(true);
      f.actor.send({ type: 'defaultViewStatusChanged', status: 'ready' });
      expect(f.actor.getSnapshot().matches('idle')).toBe(true);
      expect(steps.at(-1)).toBeUndefined();
    } finally {
      subscription.unsubscribe();
      f.actor.stop();
    }
  });

  it('should be idle once a document that offers no view is evaluated', async () => {
    const f = await opened(fixture());
    try {
      f.actor.send({ type: 'documentStatusChanged', status: 'evaluating' });
      f.actor.send({
        type: 'documentEvaluated',
        evaluation: { ...evaluated(f, 'evaluation-2'), views: [] } as unknown as Evaluation,
      });
      f.actor.send({ type: 'documentStatusChanged', status: 'ready' });

      expect(f.actor.getSnapshot().matches('idle')).toBe(true);
      expect(selectCadBuildStep(f.actor.getSnapshot())).toBeUndefined();
    } finally {
      f.actor.stop();
    }
  });
});
