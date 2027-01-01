// @vitest-environment node
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { createActor, waitFor } from 'xstate';
import { mock } from 'vitest-mock-extended';
import type { AnyRuntimeDefinition, Evaluation, Rendering, ViewSubscription, ViewUpdateOutcome } from '@taucad/runtime';
import { combineAnchors, applyOutputs, readFaceTable, readParametricArtifact } from '@taucad/brep-table-core';
import type * as BrepTableCore from '@taucad/brep-table-core';
import type { FaceTable, TracedArtifact } from '@taucad/brep-table-core';
import type {
  BrepTablePreviewOutcome,
  BrepTablePreviewStep,
} from '@taucad/viewer/graphics/three/materials/brep-table-preview-source';
import { applyDemotions, checkArrivedTable } from '@taucad/brep-lift-core/check';
import type { TableCheck } from '@taucad/brep-lift-core/check';
import { planPreview, scalarOpArity, scalarOps } from '@taucad/scalar-core';
import type * as ScalarCore from '@taucad/scalar-core';
import { createRuntimeClient, defineRuntime } from '@taucad/runtime';
import { createKernelSuccess, defineKernel } from '@taucad/runtime/kernel';
import { sha256BytesSync } from '@taucad/utils/hash';
import type { WatchEvent } from '@taucad/filesystem';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { runtimeDocumentIdSchema, runtimeEvaluationIdSchema, runtimeRequestIdSchema } from '@taucad/runtime/types';
import { z } from 'zod';
import { createMockRuntimeClient, createMockRuntimeDocument } from '@taucad/runtime-testing';
import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import {
  cadMachine,
  disposeCadRuntime,
  isKernelFreeSample,
  isSampleAwaitingProgram,
  isUncommittedPreview,
  selectCadHasAnchors,
  selectCadHasKernelFreeLane,
  selectCadIsTableLate,
  selectCadPanePreview,
  selectCadParameterLaneStep,
  selectCadParameterLevels,
  selectCadTablePreview,
  selectIsTableOwed,
} from '#machines/cad.machine.js';
import type { CadContext } from '#machines/cad.machine.js';
import { parametricTableLimit } from '#machines/parameter-lane.js';
import type { ParameterLane, ShownTable } from '#machines/parameter-lane.js';
import { watchReleaseChecks } from '#telemetry/release-check-watch.js';
import type { AppRuntimeClient, KernelOptionsFactory, LazyKernelOptionsFactory } from '#types/runtime-client.alias.js';
import { workbenchViewIdSchema } from '@taucad/workbench';

/** An L-bracket of 40 × 20 × 30 mm, 5 mm thick, with every parameter `exact`, and the kernel's own tables of it. */
const fixtures = new URL('../../../../packages/core/brep-lift/src/fixtures/check/', import.meta.url);
const unzip = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(gunzipSync(readFileSync(new URL(name, fixtures))));
const base = { w: 40, d: 20, h: 30, t: 5 };
const wide = { ...base, w: 45 };

const tracedArtifact = (): TracedArtifact => {
  const read = readParametricArtifact(unzip('l-bracket.tpa0.gz'));
  if (!read.ok || read.value.capability !== 'traced') {
    throw new Error('The bracket is a traced artifact.');
  }
  return read.value;
};
const wideTable = () => {
  const read = readFaceTable(unzip('l-bracket.0.tft1.gz'));
  if (!read.ok) {
    throw new Error('The wide bracket is a table.');
  }
  return read.value;
};
/** The wide bracket with the program of its own build. */
const wideArtifact = (): TracedArtifact => {
  const right = tracedArtifact();
  const slots = right.slots.map((slot) => (slot.pointer === '/w' ? { ...slot, base: 45 } : slot));
  const artifact = { ...right, table: wideTable(), slots };
  comparison.made.set(artifact.table.bytes, artifact);
  return artifact;
};
/** A program that says the bracket does not follow its width: right at the base and wrong everywhere else. */
const frozenWidth = (): TracedArtifact => {
  const artifact = tracedArtifact();
  const slot = artifact.slots.findIndex(({ pointer }) => pointer === '/w');
  const constants = Float64Array.from([...artifact.program.constants, artifact.slots[slot]!.base]);
  // Every read of the width's slot becomes a read of a constant: `slot n` and `const n` take one argument each.
  const { ops, args } = artifact.program;
  const nextOps = Uint8Array.from(ops);
  const nextArguments = new Uint32Array(args);
  let cursor = 0;
  for (const [index, code] of ops.entries()) {
    const op = scalarOps[code]!;
    if (op === 'slot' && args[cursor] === slot) {
      nextOps[index] = scalarOps.indexOf('const');
      nextArguments[cursor] = constants.length - 1;
    }
    cursor += scalarOpArity[op];
  }
  const wrong = { ...artifact, program: { ...artifact.program, ops: nextOps, args: nextArguments, constants } };
  comparison.made.set(artifact.table.bytes, wrong);
  return wrong;
};

/**
 * The comparison of the table worker, which a test can hold back or fail. It reads both contents from their bytes; an
 * artifact made here has no bytes of its own, and is compared as the object it is.
 */
const comparison = vi.hoisted(() => ({
  before: vi.fn(async (): Promise<void> => undefined),
  /** What the next comparison finds, for a table that stands in for another build's. */
  found: vi.fn((): TableCheck | undefined => undefined),
  /** The artifacts made here, by the content they are shown with. */
  made: new WeakMap<Uint8Array<ArrayBuffer>, unknown>(),
}));
vi.mock(import('@taucad/viewer/graphics/three/materials/brep-table-check'), async (importOriginal) => {
  const { checkArrivedBrepTable } = await importOriginal();
  return {
    async checkArrivedBrepTable(input) {
      await comparison.before();
      const found = comparison.found();
      if (found !== undefined) {
        return found;
      }
      const [previous, arrived] = [input.previous, input.arrived].map(
        (content) => comparison.made.get(content) as TracedArtifact | undefined,
      );
      if (previous === undefined) {
        return checkArrivedBrepTable(input);
      }
      const read = arrived === undefined ? readFaceTable(input.arrived) : undefined;
      const table = read?.ok ? read.value : arrived!.table;
      return checkArrivedTable(applyDemotions(previous, input.demotions), input.changed, table);
    },
  };
});

/** The real one, whose calls can be counted. */
vi.mock('@taucad/brep-table-core', async (importOriginal) => {
  const original = await importOriginal<typeof BrepTableCore>();
  return { ...original, combineAnchors: vi.fn(original.combineAnchors) };
});
vi.mock('@taucad/scalar-core', async (importOriginal) => {
  const original = await importOriginal<typeof ScalarCore>();
  return { ...original, planPreview: vi.fn(original.planPreview) };
});

// The suite's stand-in for a worker never answers; without one the comparison runs here.
vi.stubGlobal('Worker', undefined);

const kernelOptionsFactory: LazyKernelOptionsFactory = async () => () =>
  mock<ReturnType<KernelOptionsFactory>>({
    config: { tauApiUrl: 'https://api.test', tauWebSocketUrl: 'wss://api.test' },
  });

/** The record's bytes on disk; at its defaults the bracket has no record yet. */
// oxlint-disable-next-line typescript/no-restricted-types -- the parameter authority's own word for an absent file.
const recordBytesOf = (record: Record<string, unknown>): Uint8Array<ArrayBuffer> | null =>
  record === base ? null : new TextEncoder().encode(JSON.stringify(record));

type Successful = Extract<Rendering, { success: true }>;
/** What a build says of the files it read. */
type SourceFiles = NonNullable<Successful['sourceRevision']>['files'];
const digestOf = (bytes: Uint8Array<ArrayBuffer>): SourceFiles[string] =>
  // The runtime mints these digests; the app only compares them.
  `sha256:${sha256BytesSync(bytes)}` as SourceFiles[string];

/** A unit with one pane on the BRep view. `update` calls are the kernel runs; `asked` are the second requests. */
async function tableUnit({
  viewers = ['pane'],
  fileManagerRef,
}: Readonly<{ viewers?: readonly string[]; fileManagerRef?: CadContext['fileManagerRef'] }> = {}) {
  const client = createMockRuntimeClient();
  const runtime = createMockRuntimeDocument();
  vi.mocked(client.open).mockReturnValue(runtime.document);
  const asked: Array<
    Readonly<{ request: unknown; answer: (outcome: ViewUpdateOutcome) => void; close: ReturnType<typeof vi.fn> }>
  > = [];
  runtime.viewSpy.mockImplementation((id, request) => {
    if (id !== 'brep') {
      return runtime.view;
    }
    const { promise, resolve, reject } = Promise.withResolvers<ViewUpdateOutcome>();
    const close = vi.fn();
    asked.push({ request, answer: resolve, close });
    return mock<ViewSubscription>({
      rendering: vi.fn(async (options?: { signal?: AbortSignal }) => {
        options?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
        return promise;
      }),
      close,
    });
  });
  const actor = createActor(
    cadMachine.provide({
      actors: {
        connectKernelActor: fromSafeAsync(
          async (): Promise<{ type: 'kernelConnected'; client: AppRuntimeClient; cleanups: Array<() => void> }> => ({
            type: 'kernelConnected',
            client,
            cleanups: [],
          }),
        ),
      },
    }),
    {
      input: {
        shouldInitializeKernelOnStart: false,
        fileSystemRoot: '/projects/test',
        kernelOptionsFactory,
        ...(fileManagerRef === undefined ? {} : { fileManagerRef }),
      },
    },
  );
  actor.start();
  for (const viewerId of viewers) {
    actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse(viewerId), shown: true, isTable: true });
  }
  await waitFor(actor, (snapshot) => snapshot.value === 'idle');
  actor.send({ type: 'initializeModel', entryPath: 'main.ts' });
  await waitFor(actor, (snapshot) => snapshot.context.document === runtime.document);
  await waitFor(actor, (snapshot) => snapshot.value === 'idle');

  const evaluate = (id: string, transient = false, sources?: SourceFiles): void => {
    const evaluation: Evaluation = {
      success: true,
      id: runtimeEvaluationIdSchema.parse(id),
      transient,
      views: [
        { id: 'model', title: 'Model', mimeType: 'model/gltf-binary' },
        {
          id: 'brep',
          title: 'BRep',
          mimeType: 'model/vnd.tau.brep-table',
          options: {
            schema: { type: 'object', properties: { parametric: { type: 'boolean' } } },
            defaults: { parametric: false },
          },
        },
      ],
      exports: [],
      issues: [],
      ...(sources === undefined ? {} : { sourceRevision: { entry: 'main.ts', files: sources } }),
    };
    runtime.emitEvaluated(evaluation);
  };
  const renderingOf = (
    evaluationId: string,
    content: Uint8Array<ArrayBuffer>,
    {
      transient = false,
      built = base,
      sources = { 'main.ts': 'missing' },
    }: Readonly<{
      transient?: boolean;
      built?: Record<string, unknown>;
      sources?: SourceFiles;
    }> = {},
  ): Successful => ({
    success: true,
    requestId: runtimeRequestIdSchema.parse(`request-${evaluationId}`),
    evaluationId: runtimeEvaluationIdSchema.parse(evaluationId),
    transient,
    view: 'brep',
    hash: `table-${evaluationId}`,
    artifact: { mimeType: 'model/vnd.tau.brep-table', content },
    issues: [],
    // The parameter record is one of the files a build reads, and the first commit creates it.
    sourceRevision: {
      entry: 'main.ts',
      files: {
        ...sources,
        ...recordRevision(built),
      },
    },
  });
  function recordRevision(built: Record<string, unknown>): SourceFiles {
    const bytes = recordBytesOf(built);
    return bytes === null ? {} : { '.tau/parameters/main.ts.json': digestOf(bytes) };
  }
  /** What the pane's view makes of a step. */
  const view = {
    show: vi.fn((_step: BrepTablePreviewStep): BrepTablePreviewOutcome => 'drawn'),
    clear: vi.fn<() => void>(),
  };
  const show = (
    evaluationId: string,
    {
      table,
      artifact,
      record,
      built = record,
      documentId = 'mock-document',
      viewer = 'pane',
      preview = view,
      content = table.bytes,
      transient,
      sources,
      isAnchor,
    }: Readonly<
      Pick<ShownTable, 'table' | 'artifact' | 'isAnchor'> & {
        preview?: ShownTable['preview'];
        record: Record<string, unknown>;
        /** The record the build read, when the one on disk has changed since. */
        built?: Record<string, unknown>;
        documentId?: string;
        viewer?: string;
        content?: Uint8Array<ArrayBuffer>;
        transient?: boolean;
        /** The other files the build read. */
        sources?: SourceFiles;
      }
    >,
  ): void => {
    actor.send({
      type: 'tableShown',
      viewer,
      shown: {
        documentId: runtimeDocumentIdSchema.parse(documentId),
        rendering: renderingOf(evaluationId, content, {
          ...(transient === undefined ? {} : { transient }),
          ...(sources === undefined ? {} : { sources }),
          built,
        }),
        request: { view: 'brep' },
        content,
        table,
        record,
        recordBytes: recordBytesOf(record),
        preview,
        ...(artifact === undefined ? {} : { artifact }),
        ...(isAnchor === undefined ? {} : { isAnchor }),
      },
    });
  };
  /** The bracket at its base on screen with its program, as after both requests. */
  const settle = async (artifact = tracedArtifact()): Promise<TracedArtifact> => {
    evaluate('base');
    show('base', { table: artifact.table, record: base });
    await vi.waitFor(() => {
      expect(asked).toHaveLength(1);
    });
    asked[0]!.answer({ superseded: false, rendering: renderingOf('base', artifact.table.bytes) });
    await vi.waitFor(() => {
      expect(Object.values(actor.getSnapshot().context.parameterLane.answers)).toHaveLength(1);
    });
    show('base', { table: artifact.table, artifact, record: base });
    vi.mocked(runtime.document.update).mockClear();
    return artifact;
  };
  /** The lane once every table that came on screen has been compared. */
  const compared = async (): Promise<ParameterLane> => {
    const { context } = await waitFor(actor, (snapshot) => snapshot.context.parameterLane.comparisons.length === 0);
    return context.parameterLane;
  };
  return {
    actor,
    runtime,
    asked,
    compared,
    evaluate,
    show,
    settle,
    view,
    renderingOf,
    update: vi.mocked(runtime.document.update),
  };
}

/** A file manager with nothing but the content service a source watch uses. */
const fileManagerOf = (contentService: Readonly<Record<string, unknown>>) =>
  ({ getSnapshot: () => ({ context: { contentService } }) }) as unknown as NonNullable<CadContext['fileManagerRef']>;

/** The panes and requests a lane holds a table or an answer for. */
const heldTables = ({ shown, answers }: ParameterLane): string[] => [...Object.keys(shown), ...Object.keys(answers)];

const stage = { 'main.params.json': new Uint8Array([1]) };

describe('the program lane of a table view', () => {
  it('should ask for the program once the plain table is on screen, with no second kernel run', async () => {
    const unit = await tableUnit();
    unit.evaluate('base');
    expect(unit.asked).toHaveLength(0);
    const artifact = tracedArtifact();
    unit.show('base', { table: artifact.table, record: base });
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(1);
    });
    expect(unit.asked[0]!.request).toEqual({ options: { parametric: true } });
    const rendering = unit.renderingOf('base', artifact.table.bytes);
    unit.asked[0]!.answer({ superseded: false, rendering });
    await vi.waitFor(() => {
      expect(Object.values(unit.actor.getSnapshot().context.parameterLane.answers)).toEqual([
        { documentId: 'mock-document', evaluationId: 'base', rendering },
      ]);
    });
    expect(unit.asked[0]!.close).toHaveBeenCalledOnce();
    // Asked once for a build, and answered by the build that was there.
    unit.show('base', { table: artifact.table, record: base });
    await Promise.resolve();
    expect(unit.asked).toHaveLength(1);
    expect(unit.update).not.toHaveBeenCalled();
    unit.actor.stop();
  });

  it('should ask for the program of a release while its table is still on the way to the pane', async () => {
    const unit = await tableUnit();
    await unit.settle();
    unit.actor.send({ type: 'commitParameters', stage });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('wide');
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(2);
    });
    unit.asked[1]!.answer({ superseded: false, rendering: unit.renderingOf('wide', wideTable().bytes) });
    await vi.waitFor(() => {
      expect(Object.values(unit.actor.getSnapshot().context.parameterLane.answers)).toMatchObject([
        { evaluationId: 'wide' },
      ]);
    });
    // The table comes on screen with its program, and nothing is asked for it again.
    const artifact = wideArtifact();
    unit.show('wide', { table: artifact.table, artifact, record: wide });
    await unit.compared();
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { h: 33 }, record: wide })).toBe(true);
    expect(unit.asked).toHaveLength(2);
    unit.actor.stop();
  });

  it('should not ask for a table over the limit, one an edit has superseded or a drag’s past a guard', async () => {
    const unit = await tableUnit();
    const { table } = tracedArtifact();
    const settled = async () =>
      new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    unit.evaluate('large');
    unit.show('large', { table, record: base, content: new Uint8Array(parametricTableLimit + 1) });
    await settled();
    expect(unit.asked).toHaveLength(0);

    await unit.settle();
    unit.actor.send({ type: 'commitParameters', stage });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.show('older', { table, record: base });
    await settled();
    unit.show('base', { table, artifact: tracedArtifact(), record: base });
    unit.actor.send({ type: 'scrubParameters', parameters: { t: 45 } });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('drag', true);
    unit.show('drag', { table, record: base, transient: true });
    await settled();
    expect(unit.asked).toHaveLength(1);
    unit.actor.stop();
  });

  it('should stop the request when an edit arrives, and ask again for the edit’s own table', async () => {
    const unit = await tableUnit();
    unit.evaluate('base');
    unit.show('base', { table: tracedArtifact().table, record: base });
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(1);
    });
    unit.actor.send({ type: 'commitParameters', stage });
    await vi.waitFor(() => {
      expect(unit.asked[0]!.close).toHaveBeenCalledOnce();
    });
    expect(unit.actor.getSnapshot().context.parameterLane.answers).toEqual({});
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    // The old table is still on screen, and its program is no longer wanted.
    expect(unit.asked).toHaveLength(1);
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(2);
    });
    unit.actor.stop();
  });

  it('should answer every step of a drag inside the guards with no kernel run', async () => {
    const unit = await tableUnit();
    const artifact = await unit.settle();
    expect(selectCadHasKernelFreeLane(unit.actor.getSnapshot())).toBe(true);
    for (let w = 40.5; w <= 60; w += 0.5) {
      unit.actor.send({ type: 'scrubParameters', parameters: { w } });
      const preview = selectCadTablePreview(unit.actor.getSnapshot());
      expect(preview?.content).toBe(artifact.table.bytes);
      expect(preview?.plan.slots[artifact.slots.findIndex(({ pointer }) => pointer === '/w')]).toBe(w);
    }
    expect(unit.actor.getSnapshot().value).toBe('idle');
    expect(selectCadParameterLaneStep(unit.actor.getSnapshot())).toEqual({ lane: 'program' });
    expect(unit.update).not.toHaveBeenCalled();
    expect(unit.asked).toHaveLength(1);
    unit.actor.stop();
  });

  it('should render nothing when a drag returns to its start value', async () => {
    const unit = await tableUnit();
    await unit.settle();
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 47 } });
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 40 } });
    expect(selectCadTablePreview(unit.actor.getSnapshot())?.plan.moved).toEqual([]);
    unit.actor.send({ type: 'restoreParameters' });
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    expect(unit.actor.getSnapshot().value).toBe('idle');
    expect(unit.update).not.toHaveBeenCalled();
    unit.actor.stop();
  });

  it('should plan every parameter that differs from the table, not only the dragged one', async () => {
    const unit = await tableUnit();
    const { slots } = await unit.settle();
    // The record is ahead of the table on screen: its commit has not come back yet.
    unit.actor.send({ type: 'scrubParameters', parameters: { h: 36 }, record: wide });
    const plan = selectCadTablePreview(unit.actor.getSnapshot())?.plan;
    expect(Object.fromEntries(slots.map(({ pointer }, index) => [pointer, plan?.slots[index]]))).toMatchObject({
      '/w': 45,
      '/h': 36,
      '/t': 5,
    });
    unit.actor.stop();
  });

  it('should send the very step that fails a guard to the kernel, and keep the drag there', async () => {
    const unit = await tableUnit();
    await unit.settle();
    unit.actor.send({ type: 'scrubParameters', parameters: { t: 8 } });
    expect(unit.update).not.toHaveBeenCalled();
    unit.actor.send({ type: 'scrubParameters', parameters: { t: 45 } });
    // The transition that failed the guard is the one that asks for the render.
    expect(unit.actor.getSnapshot().value).toEqual({ rendering: 'submitting' });
    expect(selectCadParameterLaneStep(unit.actor.getSnapshot())).toMatchObject({
      lane: 'kernel',
      causes: expect.arrayContaining([expect.objectContaining({ cause: 'guard' })]) as unknown,
    });
    await vi.waitFor(() => {
      expect(unit.update).toHaveBeenCalledExactlyOnceWith({ parameters: { t: 45 }, transient: true });
    });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    // Its render may still be on its way to the pane, so a step back inside the guards does not jump the queue.
    unit.actor.send({ type: 'scrubParameters', parameters: { t: 8 } });
    await vi.waitFor(() => {
      expect(unit.update).toHaveBeenCalledTimes(2);
    });
    unit.actor.stop();
  });

  it.each([
    { by: 'a drag the program drew', source: 'drag', before: [{ w: 41 }], isCancelled: false, isCommitted: true },
    { by: 'a drag the kernel drew', source: 'drag', before: [{ t: 45 }], isCancelled: false, isCommitted: true },
    { by: 'a typed value', source: 'typed', before: [], isCancelled: false, isCommitted: true },
    {
      by: 'a value after a cancelled drag',
      source: 'typed',
      before: [{ w: 41 }],
      isCancelled: true,
      isCommitted: true,
    },
    {
      by: 'a value after a cancelled drag of the kernel',
      source: 'typed',
      before: [{ t: 45 }],
      isCancelled: true,
      isCommitted: true,
    },
    { by: 'an edit of the record elsewhere', source: 'typed', before: [], isCancelled: false, isCommitted: false },
  ])('should count a check of $by as $source', async ({ source, before, isCancelled, isCommitted }) => {
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
      callback();
    });
    const unit = await tableUnit();
    await unit.settle();
    const capture = vi.fn<(event: string, properties?: unknown) => void>();
    // Two panes watch the unit.
    const stops = [1, 2].map(() => watchReleaseChecks(unit.actor, { analytics: { capture }, isWanted: () => true }));
    for (const parameters of before) {
      unit.actor.send({ type: 'scrubParameters', parameters });
    }
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    if (isCancelled) {
      unit.actor.send({ type: 'restoreParameters' });
      await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    }
    if (isCommitted) {
      unit.actor.send({ type: 'commitParameters', stage });
      await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    }
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    await unit.compared();
    expect(capture).toHaveBeenCalledExactlyOnceWith(
      'parameter_release_check',
      expect.objectContaining({ outcome: 'agrees', source }),
    );
    for (const stop of stops) {
      stop();
    }
    unit.actor.stop();
    Reflect.deleteProperty(globalThis, 'requestIdleCallback');
  });

  it('should draw each step in the send that made it, once, and bring the committed words back at the end', async () => {
    const unit = await tableUnit();
    const { slots } = await unit.settle();
    const width = slots.findIndex(({ pointer }) => pointer === '/w');
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 41 } });
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 42 } });
    expect(unit.view.show.mock.calls.map(([{ plan }]) => plan.slots[width])).toEqual([41, 42]);
    expect(unit.view.clear).not.toHaveBeenCalled();
    // The release keeps the words on screen, and draws nothing.
    unit.actor.send({ type: 'commitParameters', stage });
    expect(unit.view.show).toHaveBeenCalledTimes(2);
    expect(unit.view.clear).not.toHaveBeenCalled();
    unit.actor.send({ type: 'restoreParameters' });
    expect(unit.view.clear).toHaveBeenCalledOnce();
    unit.actor.stop();
  });

  it.each(['refused', 'waiting'] as const)(
    'should send a %s step to the kernel in the same turn, unless it was only allowed without one',
    async (outcome) => {
      const unit = await tableUnit();
      await unit.settle();
      unit.view.show.mockReturnValue(outcome);
      unit.actor.send({ type: 'scrubParameters', parameters: { w: 47 }, isKernelFree: true });
      expect(unit.actor.getSnapshot().value).toBe('idle');
      expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
      expect(unit.view.clear).toHaveBeenCalledOnce();
      unit.actor.send({ type: 'scrubParameters', parameters: { w: 48 } });
      expect(unit.actor.getSnapshot().value).toEqual({ rendering: 'submitting' });
      expect(selectCadParameterLaneStep(unit.actor.getSnapshot())).toEqual({
        lane: 'kernel',
        causes: [],
        refused: true,
      });
      await vi.waitFor(() => {
        expect(unit.update).toHaveBeenCalledExactlyOnceWith({ parameters: { w: 48 }, transient: true });
      });
      unit.actor.stop();
    },
  );

  it('should draw the step in hand in a pane that comes to show the table during the drag', async () => {
    const unit = await tableUnit();
    const artifact = await unit.settle();
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 41 } });
    const second = { show: vi.fn((): BrepTablePreviewOutcome => 'drawn'), clear: vi.fn<() => void>() };
    unit.show('base', { table: artifact.table, artifact, record: base, viewer: 'second', preview: second });
    expect(second.show).toHaveBeenCalledExactlyOnceWith(selectCadTablePreview(unit.actor.getSnapshot()));
    expect(unit.view.show).toHaveBeenCalledOnce();
    unit.actor.send({ type: 'restoreParameters' });
    expect(second.clear).toHaveBeenCalledOnce();
    unit.actor.stop();
  });

  it('should end the preview and forget the table when its pane shows another view', async () => {
    const unit = await tableUnit();
    await unit.settle();
    expect(selectCadParameterLevels(unit.actor.getSnapshot(), undefined)).not.toEqual({});
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 41 } });
    unit.actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse('pane'), shown: true });
    expect(unit.view.clear).toHaveBeenCalledOnce();
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    expect(selectCadParameterLevels(unit.actor.getSnapshot(), undefined)).toEqual({});
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(false);
    unit.actor.stop();
  });

  it('should say of each parameter what a drag does now, and keep its level while a build has no program yet', async () => {
    const unit = await tableUnit();
    const artifact = await unit.settle();
    const says = (parameters: Record<string, unknown>, record: Record<string, unknown> = base) => {
      const snapshot = unit.actor.getSnapshot();
      const levels = selectCadParameterLevels(snapshot, record);
      // The rows compare by identity.
      expect(selectCadParameterLevels(snapshot, record)).toBe(levels);
      return [levels['/h'], isKernelFreeSample(snapshot, { parameters, record })];
    };
    const instant = { level: 'exact', reason: 'lifted' };
    const [before] = says({ h: 33 });
    expect(says({ h: 33 })).toEqual([instant, true]);

    unit.actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse('mesh'), shown: true });
    expect(says({ h: 33 })).toEqual([{ ...instant, blocked: 'other-view' }, false]);
    unit.actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse('mesh'), shown: undefined });
    expect(says({ h: 33 })).toEqual([instant, true]);
    expect(says({ h: 33 })[0]).toBe(before);

    // Past a guard the kernel has the drag, and keeps it until it ends.
    unit.actor.send({ type: 'scrubParameters', parameters: { t: 45 } });
    expect(says({ h: 33 })).toEqual([{ ...instant, blocked: 'no-program' }, false]);
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.actor.send({ type: 'restoreParameters' });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(says({ h: 33 })).toEqual([instant, true]);

    // A second pane on the table view, whose table is still on its way.
    unit.actor.send({
      type: 'setViewerEdges',
      viewerId: workbenchViewIdSchema.parse('second'),
      shown: true,
      isTable: true,
    });
    expect(says({ h: 33 })).toEqual([{ ...instant, blocked: 'no-program' }, false]);
    unit.actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse('second'), shown: undefined });

    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    expect(says({ h: 33 }, wide)).toEqual([{ ...instant, blocked: 'no-program' }, false]);

    // Another source, first with no table that can be drawn, then without its program, then with it.
    const sources = { 'main.ts': digestOf(new TextEncoder().encode('edited')) };
    unit.evaluate('edited');
    unit.actor.send({ type: 'tableUnavailable', viewer: 'pane' });
    expect(says({ h: 33 })).toEqual([{ ...instant, blocked: 'no-program' }, false]);
    unit.show('edited', { table: artifact.table, record: base, sources });
    expect(says({ h: 33 })).toEqual([{ ...instant, blocked: 'no-program' }, false]);
    unit.show('edited', { table: artifact.table, artifact, record: base, sources });
    expect(says({ h: 33 })).toEqual([instant, true]);
    unit.actor.stop();
  });

  it('should promise no preview while a committed value the program cannot draw has no table yet', async () => {
    const unit = await tableUnit();
    await unit.settle();
    const says = (record: Record<string, unknown>) => {
      const snapshot = unit.actor.getSnapshot();
      const levels = selectCadParameterLevels(snapshot, record);
      // The rows compare by identity.
      expect(selectCadParameterLevels(snapshot, record)).toBe(levels);
      return [levels['/h'], isKernelFreeSample(snapshot, { parameters: { h: 33 }, record })];
    };
    const instant = { level: 'exact', reason: 'lifted' };
    // The program draws a drag over a width committed inside the guards.
    expect(says(wide)).toEqual([instant, true]);

    const thick = { ...base, t: 45 };
    unit.actor.send({ type: 'commitParameters', stage });
    expect(says(thick)).toEqual([{ ...instant, blocked: 'no-program' }, false]);
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(says(thick)).toEqual([{ ...instant, blocked: 'no-program' }, false]);
    // Committed back inside them before that table came.
    expect(says({ ...base, t: 8 })).toEqual([instant, true]);
    unit.actor.stop();
  });

  it('should send the next drag to the kernel once the setting is switched off, and draw it again once it is on', async () => {
    const unit = await tableUnit();
    const artifact = await unit.settle();
    const viewerId = workbenchViewIdSchema.parse('pane');
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 41 } });
    unit.actor.send({ type: 'restoreParameters' });
    expect(unit.view.show).toHaveBeenCalledOnce();
    expect(unit.update).not.toHaveBeenCalled();

    // Off: the pane still shows the table, and no longer says so to its unit.
    unit.actor.send({ type: 'setViewerEdges', viewerId, shown: true });
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 47 } });
    await vi.waitFor(() => {
      expect(unit.update).toHaveBeenCalledExactlyOnceWith({ parameters: { w: 47 }, transient: true });
    });
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.actor.send({ type: 'restoreParameters' });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('restored');
    unit.update.mockClear();

    // On: the viewer tells of the table on its screen before the pane joins, as its effect runs first.
    unit.show('restored', { table: artifact.table, artifact, record: base });
    unit.actor.send({ type: 'setViewerEdges', viewerId, shown: true, isTable: true });
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 47 } });
    expect(unit.view.show).toHaveBeenCalledTimes(2);
    expect(selectCadTablePreview(unit.actor.getSnapshot())?.parameters).toEqual({ w: 47 });
    expect(selectCadParameterLaneStep(unit.actor.getSnapshot())).toEqual({ lane: 'program' });
    expect(unit.update).not.toHaveBeenCalled();
    unit.actor.stop();
  });

  it('should leave the drag to the kernel while another pane shows the mesh', async () => {
    const unit = await tableUnit({ viewers: ['pane', 'mesh'] });
    await unit.settle();
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(false);
    unit.actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse('mesh'), shown: undefined });
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(true);
    unit.actor.stop();
  });

  /** Two panes on the bracket with its program, dragged to a width of 45. */
  const draggedPanes = async () => {
    const unit = await tableUnit({ viewers: ['pane', 'second'] });
    const artifact = await unit.settle();
    const second = { show: vi.fn((): BrepTablePreviewOutcome => 'drawn'), clear: vi.fn<() => void>() };
    unit.show('base', { table: artifact.table, artifact, record: base, viewer: 'second', preview: second });
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 45 } });
    expect([unit.view.show, second.show].map(({ mock: { calls } }) => calls.length)).toEqual([1, 1]);
    const previewed = () =>
      ['pane', 'second'].filter((viewer) => selectCadPanePreview(unit.actor.getSnapshot(), viewer) !== undefined);
    return { ...unit, artifact, second, previewed };
  };

  it('should keep the preview in each pane until its own table is on screen', async () => {
    const unit = await draggedPanes();
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    expect(unit.previewed()).toEqual(['second']);
    expect(unit.second.clear).not.toHaveBeenCalled();
    // The pane that has the new table is sent no step of the old one.
    expect(unit.view.show).toHaveBeenCalledOnce();
    unit.show('wide', { table: wideTable(), record: wide, viewer: 'second', preview: unit.second });
    expect(unit.previewed()).toEqual([]);
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    expect(unit.second.clear).toHaveBeenCalledOnce();
    expect(unit.actor.getSnapshot().context.parameterLane.mismatches).toBe(0);
    unit.actor.stop();
  });

  it('should keep a released preview in the other pane when one has no table for the new build', async () => {
    const unit = await draggedPanes();
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.actor.send({ type: 'tableUnavailable', viewer: 'pane' });
    expect(unit.previewed()).toEqual(['second']);
    expect(unit.view.clear).toHaveBeenCalledOnce();
    expect(unit.second.clear).not.toHaveBeenCalled();
    unit.actor.stop();
  });

  it('should go on with a drag in the other pane when one closes, with no kernel run', async () => {
    const unit = await draggedPanes();
    unit.actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse('pane'), shown: undefined });
    expect(unit.previewed()).toEqual(['second']);
    expect(unit.view.clear).toHaveBeenCalledOnce();
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 46 } });
    expect(unit.second.show).toHaveBeenCalledTimes(2);
    expect(unit.view.show).toHaveBeenCalledOnce();
    expect(unit.second.clear).not.toHaveBeenCalled();
    expect(unit.update).not.toHaveBeenCalled();
    unit.actor.send({ type: 'restoreParameters' });
    expect(unit.second.clear).toHaveBeenCalledOnce();
    unit.actor.stop();
  });

  it('should close the request when a file of the build is edited, and not for an echo of the bytes it read', async () => {
    const source = { bytes: new TextEncoder().encode('built') };
    const digest = digestOf(source.bytes);
    const watches: Array<{ paths: readonly string[]; tell: () => Promise<void>; dispose: ReturnType<typeof vi.fn> }> =
      [];
    const contentService = {
      watchReady: vi.fn(({ paths }: { paths: string[] }, handler: (event: WatchEvent) => unknown) => {
        const dispose = vi.fn();
        watches.push({
          paths,
          tell: async () => {
            await handler({ type: 'change', path: 'main.ts' });
          },
          dispose,
        });
        // The second watch cannot be registered; its request goes on without it.
        const ready = watches.length === 1 ? Promise.resolve() : Promise.reject(new Error('No watch.'));
        return { ready, closed: Promise.withResolvers<unknown>().promise, dispose };
      }),
      rereadOutcome: vi.fn(async () => ({ kind: 'text', content: source.bytes })),
    };
    const unit = await tableUnit({
      fileManagerRef: fileManagerOf(contentService),
    });
    unit.evaluate('base', false, { 'main.ts': digest });
    unit.show('base', { table: tracedArtifact().table, record: base, sources: { 'main.ts': digest } });
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(1);
    });
    expect(watches.map(({ paths }) => paths)).toEqual([['main.ts']]);
    await watches[0]!.tell();
    expect(unit.asked[0]!.close).not.toHaveBeenCalled();

    source.bytes = new TextEncoder().encode('edited');
    await watches[0]!.tell();
    await vi.waitFor(() => {
      expect(unit.asked[0]!.close).toHaveBeenCalledOnce();
    });
    expect(watches[0]!.dispose).toHaveBeenCalledOnce();
    // The unit is still idle: the worker says nothing of the edit before the render it was in has stopped.
    expect(unit.actor.getSnapshot().value).toBe('idle');
    unit.show('base', { table: tracedArtifact().table, record: base, sources: { 'main.ts': digest } });
    expect(unit.asked).toHaveLength(1);
    unit.evaluate('edited');
    unit.show('edited', { table: tracedArtifact().table, record: base });
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(2);
    });
    unit.actor.stop();
  });

  it('should keep the request over a watch that lost its place while every file is as the build found it', async () => {
    const text = new TextEncoder().encode('built');
    const outcomes: Record<string, unknown> = {
      'main.ts': { kind: 'text', content: text },
      'optional.ts': { kind: 'orphaned' },
      'part.step': { kind: 'too-large', size: 9, limit: 1 },
    };
    const handlers: Array<(event: WatchEvent) => Promise<void>> = [];
    const unit = await tableUnit({
      fileManagerRef: fileManagerOf({
        watchReady: (_: unknown, handler: (event: WatchEvent) => Promise<void>) => {
          handlers.push(handler);
          return { ready: Promise.resolve(), closed: Promise.withResolvers<unknown>().promise, dispose: vi.fn() };
        },
        rereadOutcome: async (path: string) => outcomes[path],
      }),
    });
    const sources = { 'main.ts': digestOf(text), 'optional.ts': 'missing', 'part.step': digestOf(text) } as const;
    unit.evaluate('base', false, sources);
    unit.show('base', { table: tracedArtifact().table, record: base, sources });
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(1);
    });
    await handlers[0]!({ type: 'reset' });
    await handlers[0]!({ type: 'rename', oldPath: 'notes.md', newPath: 'read-me.md' });
    expect(unit.asked[0]!.close).not.toHaveBeenCalled();

    outcomes['optional.ts'] = { kind: 'text', content: text };
    await handlers[0]!({ type: 'reset' });
    await vi.waitFor(() => {
      expect(unit.asked[0]!.close).toHaveBeenCalledOnce();
    });
    unit.actor.stop();
  });

  it('should close the request when its watch cannot be started at all', async () => {
    const unit = await tableUnit({
      fileManagerRef: fileManagerOf({
        watchReady() {
          throw new Error('No watch.');
        },
      }),
    });
    unit.evaluate('base', false, { 'main.ts': 'missing' });
    unit.show('base', { table: tracedArtifact().table, record: base });
    await vi.waitFor(() => {
      expect(unit.asked[0]?.close).toHaveBeenCalledOnce();
    });
    unit.actor.stop();
  });

  it('should draw a drag from the program a table came with, and ask for no other', async () => {
    const unit = await tableUnit();
    const artifact = tracedArtifact();
    unit.evaluate('base');
    unit.show('base', { table: artifact.table, artifact, record: base });
    await vi.waitFor(() => {
      expect(selectCadHasKernelFreeLane(unit.actor.getSnapshot())).toBe(true);
    });
    expect(selectCadParameterLevels(unit.actor.getSnapshot(), undefined)['/h']).toEqual({
      level: 'exact',
      reason: 'lifted',
    });
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 45 }, record: base });
    expect(unit.view.show).toHaveBeenCalledOnce();
    expect(unit.asked).toHaveLength(0);
    expect(unit.update).not.toHaveBeenCalled();
    unit.actor.stop();
  });

  it('should render nothing when a drag ends of which the kernel had no part', async () => {
    const unit = await tableUnit();
    await unit.settle();
    // An earlier commit, whose build is on screen.
    unit.actor.send({ type: 'commitParameters', stage });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('again');
    const artifact = tracedArtifact();
    unit.show('again', { table: artifact.table, artifact, record: base });
    unit.update.mockClear();

    unit.view.show.mockReturnValue('refused');
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 45 }, record: base, isKernelFree: true });
    expect(unit.view.show).toHaveBeenCalledOnce();
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    unit.actor.send({ type: 'restoreParameters' });
    expect(unit.actor.getSnapshot().value).toBe('idle');
    expect(unit.update).not.toHaveBeenCalled();

    // The kernel took this one, so its last render has to go.
    unit.actor.send({ type: 'scrubParameters', parameters: { t: 45 }, record: base });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.actor.send({ type: 'restoreParameters' });
    await vi.waitFor(() => {
      expect(unit.update.mock.calls).toEqual([[{ parameters: { t: 45 }, transient: true }], [{}]]);
    });
    unit.actor.stop();
  });

  it('should say that no drag is followed after a failed build, until one succeeds', async () => {
    const unit = await tableUnit();
    const artifact = await unit.settle();
    const level = () => selectCadParameterLevels(unit.actor.getSnapshot(), undefined)['/h'];
    unit.actor.send({ type: 'commitParameters', stage });
    unit.runtime.emitEvaluated({
      success: false,
      id: runtimeEvaluationIdSchema.parse('broken'),
      transient: false,
      issues: [],
    });
    unit.runtime.emitDocumentStatus('error');
    expect(unit.actor.getSnapshot().value).toBe('error');
    expect(level()).toEqual({ level: 'exact', reason: 'lifted', blocked: 'failed-build' });
    unit.actor.send({ type: 'scrubParameters', parameters: { h: 31 }, record: base });
    expect(unit.view.show).not.toHaveBeenCalled();

    unit.evaluate('mended');
    unit.runtime.emitDocumentStatus('ready');
    unit.runtime.emitViewStatus('ready');
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.show('mended', { table: artifact.table, artifact, record: base });
    expect(level()).toEqual({ level: 'exact', reason: 'lifted' });
    unit.actor.stop();
  });

  it('should keep the preview on release until the committed table is on screen, and agree with it', async () => {
    const unit = await tableUnit();
    await unit.settle();
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 45 } });
    unit.actor.send({ type: 'commitParameters', stage });
    await vi.waitFor(() => {
      expect(unit.update).toHaveBeenCalledExactlyOnceWith({ stage });
    });
    unit.evaluate('wide');
    unit.runtime.emitRendered({ ...unit.runtime.rendering, evaluationId: 'wide' } as Rendering);
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeDefined();
    unit.show('wide', { table: wideTable(), record: wide });
    const { context } = unit.actor.getSnapshot();
    expect(context.preview).toBeUndefined();
    expect(await unit.compared()).toMatchObject({ check: { outcome: 'agrees' }, mismatches: 0 });
    // The old program never writes the new table.
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(false);
    unit.actor.stop();
  });

  it('should end the preview when the commit fails to build', async () => {
    const unit = await tableUnit();
    await unit.settle();
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 45 } });
    unit.actor.send({ type: 'commitParameters', stage });
    unit.runtime.emitEvaluated({
      success: false,
      id: runtimeEvaluationIdSchema.parse('broken'),
      transient: false,
      issues: [],
    });
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    unit.actor.stop();
  });

  /* A cached answer reaches the pane as a fresh one does: same bytes, another evaluation, no kernel work behind it.
   * The program comes back claiming `exact`, because demotions are never in an artifact's bytes. */
  it('should catch a wrong program at release, hold the demotion over a cached answer, and count it', async () => {
    const unit = await tableUnit();
    const wrong = await unit.settle(frozenWidth());
    expect(selectCadParameterLevels(unit.actor.getSnapshot(), undefined)['/w']).toEqual({
      level: 'exact',
      reason: 'lifted',
    });

    // On a fresh answer.
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    expect(await unit.compared()).toMatchObject({ check: { outcome: 'differs', demoted: ['/w'] }, mismatches: 1 });
    // The build's own program asks for no second comparison.
    const own = wideArtifact();
    unit.show('wide', { table: own.table, artifact: own, record: wide });
    expect(unit.actor.getSnapshot().context.parameterLane.comparisons).toEqual([]);

    // Back at the base, the cached artifact still says `exact`; the mask does not.
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('base-again');
    unit.show('base-again', { table: wrong.table, artifact: wrong, record: base });
    const lane = await unit.compared();
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(selectCadParameterLevels(unit.actor.getSnapshot(), undefined)['/w']).toMatchObject({
      level: 'first-order',
      reason: 'check-failed',
    });
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(false);
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { h: 33 } })).toBe(true);
    expect(lane.mismatches).toBe(1);
    unit.actor.stop();
  });

  it('should plan each step of a drag once, with its wait asked for first', async () => {
    const unit = await tableUnit();
    await unit.settle();
    const plans = vi.mocked(planPreview);
    for (const h of [33, 34, 35]) {
      const sample = { parameters: { h }, record: base };
      plans.mockClear();
      // As the pump does: it asks whether the sample is held, and sends one that is not.
      expect(isSampleAwaitingProgram(unit.actor.getSnapshot(), sample)).toBe(false);
      unit.actor.send({ type: 'scrubParameters', ...sample });
      expect(plans).toHaveBeenCalledOnce();
      expect(selectCadTablePreview(unit.actor.getSnapshot())?.plan).toBe(plans.mock.results[0]!.value);
    }
    expect(unit.update).not.toHaveBeenCalled();
    unit.actor.stop();
  });

  it('should catch a wrong program when the first answer to a release is a cached artifact with its own program', async () => {
    const unit = await tableUnit();
    await unit.settle(frozenWidth());
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('cached');
    const artifact = wideArtifact();
    const held = Promise.withResolvers<void>();
    comparison.before.mockReturnValueOnce(held.promise);
    unit.show('cached', { table: artifact.table, artifact, record: wide });
    // Nothing plans a drag before the comparison has answered, and the rows say so.
    const plans = (parameters: Record<string, unknown>) => isKernelFreeSample(unit.actor.getSnapshot(), { parameters });
    expect(plans({ h: 33 })).toBe(false);
    expect(selectCadParameterLevels(unit.actor.getSnapshot(), undefined)['/h']).toMatchObject({
      blocked: 'no-program',
    });
    // The comparison is all that `h` waits for; a value past a guard is the kernel's whatever it finds.
    const awaits = (parameters: Record<string, unknown>) =>
      isSampleAwaitingProgram(unit.actor.getSnapshot(), { parameters });
    expect(awaits({ h: 33 })).toBe(true);
    expect(awaits({ t: 45 })).toBe(false);
    held.resolve();
    expect(await unit.compared()).toMatchObject({ check: { outcome: 'differs', demoted: ['/w'] } });
    expect(plans({ h: 33 })).toBe(true);
    expect(awaits({ h: 33 })).toBe(false);
    expect(selectCadParameterLevels(unit.actor.getSnapshot(), undefined)['/w']).toMatchObject({
      reason: 'check-failed',
    });
    // The mask is the source's and the structure's, so it applies to the program that has just arrived too.
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(false);
    unit.actor.stop();
  });

  /** A release whose plain table is on screen, compared, and whose program has not come. */
  const releasedWide = async (options?: Parameters<typeof tableUnit>[0]) => {
    const unit = await tableUnit(options);
    await unit.settle();
    unit.actor.send({ type: 'commitParameters', stage });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    unit.update.mockClear();
    const awaits = (parameters: Record<string, unknown>) =>
      isSampleAwaitingProgram(unit.actor.getSnapshot(), { parameters, record: wide });
    /** The wait ran out: the sample goes to the kernel, whose build and plain table come back. */
    const answerByKernel = async (id: string, parameters: Record<string, unknown>): Promise<void> => {
      unit.actor.send({ type: 'scrubParameters', parameters, record: wide });
      await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
      unit.evaluate(id, true);
      unit.show(id, { table: wideTable(), record: wide, transient: true });
    };
    /** That build's own program comes on its table. */
    const showProgram = (id: string): void => {
      const artifact = wideArtifact();
      unit.show(id, { table: artifact.table, artifact, record: wide, transient: true });
    };
    return { ...unit, awaits, answerByKernel, showProgram };
  };

  it('should hold a drag begun before the program has come, and no value the program could not draw', async () => {
    const unit = await releasedWide();
    await unit.compared();
    expect(unit.awaits({ h: 33 })).toBe(true);
    expect(unit.awaits({ t: 45 })).toBe(false);
    const artifact = wideArtifact();
    unit.show('wide', { table: artifact.table, artifact, record: wide });
    expect(unit.awaits({ h: 33 })).toBe(false);
    unit.actor.send({ type: 'scrubParameters', parameters: { h: 33 }, record: wide });
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeDefined();
    expect(unit.update).not.toHaveBeenCalled();
    unit.actor.stop();
  });

  it('should hold no drag for a build that has no program, or beside a pane that shows another view', async () => {
    const unit = await releasedWide();
    await unit.compared();
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(2);
    });
    unit.asked[1]!.answer({ superseded: true });
    await vi.waitFor(() => {
      expect(unit.awaits({ h: 33 })).toBe(false);
    });
    unit.actor.stop();

    const beside = await releasedWide();
    await beside.compared();
    beside.actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse('mesh'), shown: true });
    expect(beside.awaits({ h: 33 })).toBe(false);
    beside.actor.stop();
  });

  it('should take a drag over from the kernel once the program of the drag’s own build is there', async () => {
    const unit = await releasedWide();
    await unit.compared();
    await unit.answerByKernel('first', { h: 30 });
    // The next sample waits for the program of the build on screen, which is asked for without another run.
    expect(unit.awaits({ h: 31 })).toBe(true);
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(3);
    });
    unit.asked[2]!.answer({ superseded: false, rendering: unit.renderingOf('first', wideTable().bytes) });
    unit.showProgram('first');
    expect(selectCadParameterLevels(unit.actor.getSnapshot(), wide)['/h']).toEqual({
      level: 'exact',
      reason: 'lifted',
    });
    unit.view.show.mockClear();
    for (const h of [31, 32, 33]) {
      unit.actor.send({ type: 'scrubParameters', parameters: { h }, record: wide });
      expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeDefined();
    }
    expect(unit.view.show).toHaveBeenCalledTimes(3);
    expect(selectCadParameterLaneStep(unit.actor.getSnapshot())).toEqual({ lane: 'program' });
    expect(unit.update).toHaveBeenCalledExactlyOnceWith({ parameters: { h: 30 }, transient: true });

    // The release commits and is compared with the program that drew the drag.
    unit.actor.send({ type: 'commitParameters', stage });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toMatchObject({ isReleased: true });
    unit.evaluate('base-again');
    unit.show('base-again', { table: tracedArtifact().table, record: base });
    expect(await unit.compared()).toMatchObject({ check: { outcome: 'agrees' }, mismatches: 0 });
    unit.actor.stop();
  });

  it('should send a drag it took over back to the kernel past a guard or on a refusal, and restore on a cancel', async () => {
    for (const isRefused of [false, true]) {
      // oxlint-disable-next-line no-await-in-loop -- one unit after the other.
      const unit = await releasedWide();
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await unit.compared();
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await unit.answerByKernel('first', { h: 30 });
      unit.showProgram('first');
      unit.view.show.mockReturnValue(isRefused ? 'refused' : 'drawn');
      const parameters = isRefused ? { h: 33 } : { t: 45 };
      unit.actor.send({ type: 'scrubParameters', parameters, record: wide });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await vi.waitFor(() => {
        expect(unit.update).toHaveBeenLastCalledWith({ parameters, transient: true });
      });
      // Its answer is one at these values over the record, whoever sent the sample.
      expect(unit.actor.getSnapshot().context.parameterRender).toEqual({ kind: 'scrub', parameters, record: wide });
      // It stays there, with no wait and no program asked for.
      const { length } = unit.asked;
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
      unit.evaluate('second', true);
      unit.show('second', { table: wideTable(), record: wide, transient: true });
      expect(unit.awaits({ h: 33 })).toBe(false);
      expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { h: 33 }, record: wide })).toBe(false);
      expect(unit.asked).toHaveLength(length);
      unit.actor.send({ type: 'restoreParameters' });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await vi.waitFor(() => {
        expect(unit.update).toHaveBeenLastCalledWith({});
      });
      unit.actor.stop();
    }
  });

  it('should leave a drag with the kernel when the programs of its own builds do not come in their waits either', async () => {
    const unit = await releasedWide();
    await unit.compared();
    await unit.answerByKernel('sample 0', { h: 30 });
    // Each build of the drag is one more chance, up to the third.
    for (const wait of [1, 2, 3]) {
      expect(unit.awaits({ h: 30 + wait })).toBe(true);
      // oxlint-disable-next-line no-await-in-loop -- the samples of one drag.
      await unit.answerByKernel(`sample ${wait}`, { h: 30 + wait });
    }
    expect(unit.awaits({ h: 34 })).toBe(false);
    // One that comes after all changes nothing.
    unit.showProgram('sample 3');
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { h: 34 }, record: wide })).toBe(false);
    // The next drag starts afresh.
    unit.actor.send({ type: 'commitParameters', stage });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('next');
    unit.show('next', { table: wideTable(), record: wide });
    await unit.compared();
    await unit.answerByKernel('next sample', { h: 31 });
    expect(unit.awaits({ h: 32 })).toBe(true);
    unit.actor.stop();
  });

  it('should ask for the program of a drag whose value only the committed record makes possible', async () => {
    const unit = await tableUnit();
    await unit.settle();
    const big = { ...base, w: 60, h: 60 };
    comparison.found.mockReturnValueOnce({
      outcome: 'agrees',
      relisted: false,
      structure: 'bracket',
      demoted: [],
      maxError: 0,
    });
    unit.actor.send({ type: 'commitParameters', stage });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('big');
    unit.show('big', { table: wideTable(), record: big });
    await unit.compared();
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(2);
    });
    // Thicker than the bracket the program on screen was built at, and not than the one just committed.
    unit.actor.send({ type: 'scrubParameters', parameters: { t: 35 }, record: big });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('first', true);
    unit.show('first', { table: wideTable(), record: big, transient: true });
    expect(isSampleAwaitingProgram(unit.actor.getSnapshot(), { parameters: { t: 36 }, record: big })).toBe(true);
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(3);
    });
    unit.actor.stop();
  });

  it('should draw the committed values at a cancel, not the kernel’s sample, until their own table is there', async () => {
    for (const outcome of ['drawn', 'refused'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one unit after the other.
      const unit = await releasedWide();
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await unit.compared();
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await unit.answerByKernel('first', { h: 33 });
      const own = wideArtifact();
      const height = own.slots.findIndex(({ pointer }) => pointer === '/h');
      const slots = own.slots.map((slot, index) => (index === height ? { ...slot, base: 33 } : slot));
      unit.show('first', { table: own.table, artifact: { ...own, slots }, record: wide, transient: true });
      unit.actor.send({ type: 'scrubParameters', parameters: { h: 36 }, record: wide });
      expect(unit.view.show.mock.lastCall?.[0].plan.slots[height]).toBe(36);
      unit.update.mockClear();
      unit.view.show.mockClear();
      unit.view.show.mockReturnValue(outcome);
      unit.actor.send({ type: 'restoreParameters' });
      expect(unit.view.show).toHaveBeenCalledOnce();
      expect(unit.view.show.mock.lastCall?.[0].plan.slots[height]).toBe(30);
      expect(selectCadTablePreview(unit.actor.getSnapshot())?.isReleased).toBe(outcome === 'drawn' ? true : undefined);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
      // A step the pane refuses asks for nothing more: the kernel's answer is on its way.
      expect(unit.update).toHaveBeenCalledExactlyOnceWith({});
      unit.evaluate('restored');
      unit.show('restored', { table: wideTable(), record: wide });
      expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
      unit.actor.stop();
    }
  });

  it('should leave no step of a cancelled drag in a pane that refuses the committed values, also when the kernel has the drag', async () => {
    const unit = await releasedWide();
    await unit.compared();
    await unit.answerByKernel('first', { h: 30 });
    unit.showProgram('first');
    unit.actor.send({ type: 'scrubParameters', parameters: { h: 33 }, record: wide });
    // Past a guard the kernel has the drag to its end, and the last step stays until its table comes.
    unit.actor.send({ type: 'scrubParameters', parameters: { t: 45 }, record: wide });
    expect(selectCadParameterLaneStep(unit.actor.getSnapshot())).toMatchObject({ lane: 'kernel' });
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeDefined();
    unit.view.show.mockReturnValue('refused');
    unit.actor.send({ type: 'restoreParameters' });
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    unit.actor.stop();
  });

  it('should ask for no build of a committed step that a pane refuses which came to the table after the release', async () => {
    const unit = await releasedWide({ viewers: ['pane', 'side'] });
    const refusing = { show: vi.fn((): BrepTablePreviewOutcome => 'refused'), clear: vi.fn<() => void>() };
    const artifact = wideArtifact();
    const showIn = (viewer: string, preview: ShownTable['preview']): void => {
      unit.show('wide', { table: artifact.table, artifact, record: wide, viewer, preview });
    };
    showIn('pane', unit.view);
    showIn('side', unit.view);
    await unit.compared();
    unit.actor.send({ type: 'scrubParameters', parameters: { h: 33 }, record: wide });
    unit.actor.send({ type: 'tableUnavailable', viewer: 'side' });
    unit.actor.send({ type: 'commitParameters', stage });
    showIn('side', refusing);
    expect(refusing.show).toHaveBeenCalledOnce();
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    // The commit's own build goes on: no drag's takes its place.
    expect(unit.actor.getSnapshot().context.parameterRender?.kind).toBe('commit');
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(unit.update).toHaveBeenCalledExactlyOnceWith(expect.not.objectContaining({ transient: true }));
    unit.actor.stop();
  });

  it('should call a sample’s table late only after the next answer, in a pane that draws a program’s step', async () => {
    const unit = await releasedWide();
    await unit.compared();
    await unit.answerByKernel('first', { h: 30 });
    const isLate = (evaluationId: string, transient = true, viewer = 'pane'): boolean =>
      selectCadIsTableLate(viewer, { evaluationId: runtimeEvaluationIdSchema.parse(evaluationId), transient })(
        unit.actor.getSnapshot(),
      );
    // Without a step the last sample's table is the best picture there is.
    expect(isLate('sample before')).toBe(false);
    unit.showProgram('first');
    unit.actor.send({ type: 'scrubParameters', parameters: { h: 33 }, record: wide });
    expect(isLate('sample before')).toBe(true);
    expect(isLate('sample before', true, 'another pane')).toBe(false);
    expect(isLate('first')).toBe(false);
    expect(isLate('committed', false)).toBe(false);
    unit.actor.stop();
  });

  it('should call no table late that is newer than the step, so a drag past a guard follows the kernel', async () => {
    const unit = await releasedWide();
    await unit.compared();
    await unit.answerByKernel('first', { h: 30 });
    unit.showProgram('first');
    unit.actor.send({ type: 'scrubParameters', parameters: { h: 33 }, record: wide });
    const isLate = (evaluationId: string): boolean =>
      selectCadIsTableLate('pane', { evaluationId: runtimeEvaluationIdSchema.parse(evaluationId), transient: true })(
        unit.actor.getSnapshot(),
      );
    // Past the guard each build is answered before the table of the one before it has loaded.
    for (const [index, t] of [45, 46, 47].entries()) {
      unit.actor.send({ type: 'scrubParameters', parameters: { t }, record: wide });
      // oxlint-disable-next-line no-await-in-loop -- the samples of one drag.
      await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
      unit.evaluate(`past ${index}`, true);
      expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeDefined();
      expect([0, 1, 2].slice(0, index + 1).map((build) => isLate(`past ${build}`))).not.toContain(true);
      expect(isLate('sample before')).toBe(true);
    }
    unit.actor.send({ type: 'commitParameters', stage });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('committed');
    expect(isLate('past 0')).toBe(false);
    expect(isLate('first')).toBe(true);
    unit.actor.stop();
  });

  it('should not pause a kernel drag for a slow check, and take it over once the check has answered', async () => {
    const held = Promise.withResolvers<void>();
    comparison.before.mockReturnValueOnce(held.promise);
    const unit = await releasedWide();
    expect(unit.awaits({ h: 33 })).toBe(true);
    await unit.answerByKernel('first', { h: 30 });
    expect(unit.awaits({ h: 31 })).toBe(false);
    const { length } = unit.asked;
    await unit.answerByKernel('second', { h: 31 });
    expect(unit.asked).toHaveLength(length);
    held.resolve();
    await unit.compared();
    expect(unit.awaits({ h: 32 })).toBe(true);
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(length + 1);
    });
    unit.actor.stop();
  });

  it('should leave a drag with the kernel when the check of its build cannot be made', async () => {
    comparison.before.mockRejectedValueOnce(new Error('No code.'));
    const unit = await releasedWide();
    await unit.compared();
    expect(unit.awaits({ h: 33 })).toBe(false);
    const { length } = unit.asked;
    await unit.answerByKernel('first', { h: 33 });
    unit.showProgram('first');
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { h: 34 }, record: wide })).toBe(false);
    expect(unit.asked).toHaveLength(length);
    unit.actor.stop();
  });

  it('should use no program of a source whose comparison could not be made, and the next build’s again', async () => {
    const unit = await tableUnit();
    const artifact = await unit.settle();
    const canPlan = () => isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { h: 33 } });
    expect(canPlan()).toBe(true);
    comparison.before.mockRejectedValueOnce(new Error('No code.'));
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    expect(await unit.compared()).toMatchObject({ program: undefined, check: undefined, demotions: {} });
    unit.evaluate('base-again');
    unit.show('base-again', { table: artifact.table, artifact, record: base });
    expect(canPlan()).toBe(true);
    unit.actor.stop();
  });

  it('should not take a build’s own program back once its comparison could not be made', async () => {
    const unit = await tableUnit({ viewers: ['pane', 'second'] });
    const wrong = await unit.settle(frozenWidth());
    unit.show('base', { table: wrong.table, artifact: wrong, record: base, viewer: 'second' });
    const canPlan = () => isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { h: 33 } });
    expect(canPlan()).toBe(true);
    const own = wideArtifact();
    const showOwn = (viewer: string, build = 'wide'): void => {
      unit.show(build, { table: own.table, artifact: own, record: wide, viewer });
    };

    // The build's plain table is compared, and its program comes after.
    comparison.before.mockRejectedValueOnce(new Error('No code.'));
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    await unit.compared();
    showOwn('pane');
    showOwn('second');
    expect(canPlan()).toBe(false);
    expect(unit.actor.getSnapshot().context.parameterLane.program).toBeUndefined();

    // The next build's program is used, and dropped with its comparison when that one fails too.
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('base-again');
    for (const viewer of ['pane', 'second']) {
      unit.show('base-again', { table: wrong.table, artifact: wrong, record: base, viewer });
    }
    expect(canPlan()).toBe(true);
    comparison.before.mockRejectedValueOnce(new Error('No code.'));
    unit.evaluate('wide-again');
    showOwn('pane', 'wide-again');
    await unit.compared();
    showOwn('second', 'wide-again');
    expect(canPlan()).toBe(false);
    unit.actor.stop();
  });

  it('should drop the program in hand for good when the comparison of an earlier build could not be made', async () => {
    const unit = await tableUnit();
    const artifact = await unit.settle();
    const held = Promise.withResolvers<void>();
    comparison.before.mockReturnValueOnce(held.promise);
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    unit.evaluate('base-again');
    const showLatest = (): void => {
      unit.show('base-again', { table: artifact.table, artifact, record: base });
    };
    showLatest();
    held.reject(new Error('No code.'));
    await unit.compared();
    showLatest();
    expect(unit.actor.getSnapshot().context.parameterLane.program).toBeUndefined();
    unit.actor.stop();
  });

  it('should not blame the program for a record written after its build', async () => {
    const unit = await tableUnit();
    const artifact = await unit.settle();
    // An agent writes the record; the table on screen, and one built meanwhile, still have the old values.
    unit.show('base', { table: artifact.table, artifact, record: wide, built: base });
    const { parameterLane } = unit.actor.getSnapshot().context;
    expect(parameterLane).toMatchObject({ check: undefined, mismatches: 0, demotions: {} });
    // The record's own build is compared as any other.
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    expect(await unit.compared()).toMatchObject({ check: { outcome: 'agrees' } });
    unit.actor.stop();
  });

  it('should end a released preview when the pane has no table for the new build, and leave later drags to the kernel', async () => {
    const unit = await tableUnit();
    await unit.settle();
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 45 } });
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.runtime.emitRendered({ ...unit.runtime.rendering, evaluationId: 'wide' } as Rendering);
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeDefined();
    // The default view succeeds, and the pane's own view of the same build fails.
    unit.actor.send({ type: 'tableUnavailable', viewer: 'pane' });
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    expect(unit.view.clear).toHaveBeenCalledOnce();
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { h: 33 }, record: wide })).toBe(false);
    unit.actor.stop();
  });

  it('should end a drag whose last value failed to build with its release, and ask for the next build’s program', async () => {
    const unit = await tableUnit();
    await unit.settle();
    unit.actor.send({ type: 'scrubParameters', parameters: { t: 45 } });
    await vi.waitFor(() => {
      expect(unit.update).toHaveBeenCalledOnce();
    });
    unit.runtime.emitEvaluated({
      success: false,
      id: runtimeEvaluationIdSchema.parse('broken'),
      transient: true,
      issues: [],
    });
    unit.runtime.emitDocumentStatus('error');
    expect(unit.actor.getSnapshot().value).toBe('error');
    unit.actor.send({ type: 'commitParameters', stage });
    // The document watches the record, and builds it.
    unit.evaluate('wide');
    unit.runtime.emitDocumentStatus('ready');
    unit.runtime.emitViewStatus('ready');
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.show('wide', { table: wideTable(), record: wide });
    await vi.waitFor(() => {
      expect(unit.asked).toHaveLength(2);
    });
    unit.actor.stop();
  });

  it('should end a released preview when the unit fails', async () => {
    const unit = await tableUnit();
    await unit.settle();
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 45 } });
    unit.actor.send({ type: 'commitParameters', stage });
    unit.runtime.emitDocumentStatus('error');
    expect(unit.actor.getSnapshot().value).toBe('error');
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    unit.actor.stop();
  });

  it('should hold nothing of its tables but the demotions once their document has closed', async () => {
    const unit = await tableUnit();
    const wrong = await unit.settle(frozenWidth());
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    const { demotions } = await unit.compared();
    expect(Object.keys(demotions)).toHaveLength(1);
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.actor.send({ type: 'scrubParameters', parameters: { h: 33 } });
    unit.actor.send({ type: 'parkRuntime' });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'parked');
    const { context } = unit.actor.getSnapshot();
    expect(context.preview).toBeUndefined();
    expect(heldTables(context.parameterLane)).toEqual([]);
    expect(context.parameterLane.program).toBeUndefined();
    expect(context.parameterLane.demotions).toBe(demotions);
    // The pane still draws the closed document's table; it reaches no build of the next one.
    unit.show('wide', { table: wrong.table, record: wide });
    expect(heldTables(unit.actor.getSnapshot().context.parameterLane)).toEqual([]);
    unit.actor.stop();
  });

  it('should keep what a comparison finds although its document has closed meanwhile', async () => {
    const unit = await tableUnit();
    await unit.settle(frozenWidth());
    const held = Promise.withResolvers<void>();
    comparison.before.mockReturnValueOnce(held.promise);
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    unit.actor.send({ type: 'parkRuntime' });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'parked');
    held.resolve();
    const { demotions } = await unit.compared();
    expect(Object.values(demotions)).toEqual([{ [tracedArtifact().structure]: ['/w'] }]);
    unit.actor.stop();
  });

  it('should not plan with a program traced at other values than the record has', async () => {
    const unit = await tableUnit();
    const artifact = tracedArtifact();
    unit.evaluate('base');
    unit.show('base', { table: artifact.table, artifact, record: wide });
    expect(selectCadHasKernelFreeLane(unit.actor.getSnapshot())).toBe(false);
    unit.actor.stop();
  });
});

/** A kernel whose BRep view answers with the bracket, plain or with its program, and that counts what it is asked. */
function bracketRuntime({ isRenewed = false }: Readonly<{ isRenewed?: boolean }> = {}) {
  const counts = { evaluations: 0, plain: 0, parametric: 0, stopped: 0 };
  const hold: { parametric: Promise<void> | undefined } = { parametric: undefined };
  const kernel = defineKernel({
    id: 'bracket',
    name: 'Bracket',
    version: '1.0.0',
    extensions: ['bracket'],
    views: {
      brep: {
        title: 'BRep',
        mimeType: 'model/vnd.tau.brep-table',
        optionsSchema: z.object({ parametric: z.boolean().default(false) }),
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
            $id: 'urn:taucad:test:bracket',
            $uses: ['JSONSchemaUnits'],
            name: 'BracketParameters',
            type: 'object',
            properties: Object.fromEntries(Object.keys(base).map((name) => [name, { type: 'double' }])),
          },
          defaults: base,
        },
      });
    },
    async evaluate() {
      counts.evaluations += 1;
      return { handle: {}, views: ['brep'] };
    },
    async render({ options }: { handle: Record<string, unknown>; options: { parametric: boolean } }, { signal }) {
      if (!options.parametric) {
        counts.plain += 1;
        return { content: new Uint8Array(tracedArtifact().table.bytes) };
      }
      counts.parametric += 1;
      if (hold.parametric !== undefined) {
        const { promise, resolve } = Promise.withResolvers<void>();
        signal.addEventListener('abort', () => {
          counts.stopped += 1;
          resolve();
        });
        await Promise.race([hold.parametric, promise]);
        signal.throwIfAborted();
      }
      return { content: unzip('l-bracket.tpa0.gz') };
    },
  })();
  const runtime: AnyRuntimeDefinition = defineRuntime({ kernels: [kernel] });
  const source = { text: '' };
  const connect = () =>
    createRuntimeClient({
      transport: inProcessTransport({ runtime, fileSystem: fromMemoryFs({ 'main.bracket': source.text }) }),
    });
  let client = connect();
  const actor = createActor(
    cadMachine.provide({
      actors: {
        connectKernelActor: fromSafeAsync(
          async (): Promise<{ type: 'kernelConnected'; client: AppRuntimeClient; cleanups: Array<() => void> }> => {
            // A parked unit comes back on another worker.
            client = isRenewed ? connect() : client;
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
  return { actor, counts, hold, source };
}

/** The kernel's table of the bracket at some values: its program stands in for the kernel. */
const builtAt = (values: Readonly<Record<string, number>>): FaceTable => {
  const { table, outputs, ...subject } = tracedArtifact();
  const changes = Object.fromEntries(Object.entries(values).map(([name, value]) => [`/${name}`, value]));
  const plan = planPreview({ outputs, ...subject }, changes);
  if (plan.lane !== 'program') {
    throw new Error('the bracket is outside its guards');
  }
  applyOutputs({ table, outputs, values: plan });
  return table;
};

describe('the picture between two kernel answers', () => {
  /** The bracket with a width no program can follow on screen in each pane, and the kernel's answers to a drag of it. */
  const anchoredUnit = async ({
    viewers = ['pane'],
    isAnchor = true,
    level = 'first-order' as 'first-order' | 'structural',
  } = {}) => {
    const unit = await tableUnit({ viewers });
    const traced = tracedArtifact();
    const slots = traced.slots.map((slot): TracedArtifact['slots'][number] =>
      slot.pointer === '/w' ? { ...slot, level, reason: 'no-rule' } : slot,
    );
    const artifact = { ...traced, slots };
    const views = new Map(
      viewers.map((viewer) => [
        viewer,
        {
          show: vi.fn((_step: BrepTablePreviewStep): BrepTablePreviewOutcome => 'drawn'),
          clear: vi.fn<() => void>(),
        },
      ]),
    );
    const showIn = (viewer: string, id: string, options: Omit<Parameters<typeof unit.show>[1], 'record'>): void => {
      unit.show(id, { record: base, viewer, preview: views.get(viewer)!, isAnchor, ...options });
    };
    unit.evaluate('base');
    for (const viewer of viewers) {
      showIn(viewer, 'base', { table: artifact.table, artifact });
    }
    await vi.waitFor(() => {
      expect(unit.actor.getSnapshot().context.parameterLane.engine).toBeDefined();
    });
    expect(selectCadParameterLevels(unit.actor.getSnapshot(), base)['/w']?.level).toBe(level);
    /** The pump sends a sample to the kernel, which evaluates it; its table is not on screen yet. */
    const runKernel = async (w: number): Promise<FaceTable> => {
      unit.actor.send({ type: 'scrubParameters', parameters: { w }, record: base });
      await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
      unit.evaluate(`w-${w}`, true);
      return builtAt({ w });
    };
    const answer = async (w: number): Promise<FaceTable> => {
      const table = await runKernel(w);
      for (const viewer of viewers) {
        showIn(viewer, `w-${w}`, { table, transient: true });
      }
      return table;
    };
    const point = (w: number): void => {
      unit.actor.send({ type: 'estimateParameters', sample: { parameters: { w }, record: base } });
    };
    const previewIn = (viewer = viewers[0]!) => selectCadPanePreview(unit.actor.getSnapshot(), viewer);
    return { ...unit, views, showIn, runKernel, answer, point, previewIn };
  };
  type Unit = Awaited<ReturnType<typeof anchoredUnit>>;
  const wordsAt = (w: number): Uint32Array => builtAt({ w }).surfaceBlock;
  /** The words a pane has on screen. */
  const drawnWords = (
    { actor, previewIn }: Pick<Unit, 'actor' | 'previewIn'>,
    viewer?: string,
  ): Uint32Array | undefined => {
    const preview = previewIn(viewer);
    if (preview?.outputs === undefined) {
      return undefined;
    }
    // A fresh copy of the table the pane shows, as its view keeps one of its own.
    const { table, ...rest } = actor.getSnapshot().context.parameterLane.shown[viewer ?? 'pane']!;
    expect(rest.content).toBe(preview.content);
    const block = Uint32Array.from(table.surfaceBlock);
    const copyOf = (view: Uint32Array | Float32Array): readonly [ArrayBuffer, number, number] => [
      block.buffer,
      view.byteOffset - table.surfaceBlock.byteOffset,
      view.length,
    ];
    const copy: FaceTable = {
      ...table,
      surfaceBlock: block,
      words: (part, section) => new Uint32Array(...copyOf(table.words(part, section))),
      floats: (part, section) => new Float32Array(...copyOf(table.floats(part, section))),
    };
    applyOutputs({ table: copy, outputs: preview.outputs, values: preview.plan });
    return block;
  };

  it('should follow the pointer from the second table on, and be sent no sample the kernel is not sent without it', async () => {
    const runs: unknown[][] = [];
    for (const isAnchor of [false, true]) {
      // oxlint-disable-next-line no-await-in-loop -- one unit after the other.
      const unit = await anchoredUnit({ isAnchor });
      expect(selectCadHasAnchors(unit.actor.getSnapshot())).toBe(isAnchor);
      unit.point(41);
      expect(unit.previewIn()).toBeUndefined();
      for (const w of [42, 45, 48]) {
        // oxlint-disable-next-line no-await-in-loop -- the kernel answers one sample at a time.
        await unit.answer(w);
        for (const ahead of [w + 0.5, w + 1]) {
          unit.point(ahead);
          expect(drawnWords(unit)).toEqual(isAnchor ? wordsAt(ahead) : undefined);
        }
      }
      runs.push(unit.update.mock.calls);
      unit.actor.stop();
    }
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[1]).toHaveLength(3);
  });

  it('should go on where the picture was when the next answer comes, which is of an earlier sample', async () => {
    const unit = await anchoredUnit();
    await unit.answer(42);
    unit.point(43);
    const table = await unit.runKernel(44);
    unit.point(47);
    unit.showIn('pane', 'w-44', { table, transient: true });
    expect(unit.previewIn()?.content).toBe(table.bytes);
    expect(drawnWords(unit)).toEqual(wordsAt(47));
    unit.actor.stop();
  });

  it('should be an estimate and no program step: never one to capture, nor one the pump keeps sending', async () => {
    const unit = await anchoredUnit();
    await unit.answer(42);
    unit.point(43);
    expect(unit.previewIn()).toBeDefined();
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 43 }, record: base })).toBe(false);
    expect(isUncommittedPreview(unit.previewIn())).toBe(true);
    unit.actor.send({ type: 'commitParameters', stage });
    expect(unit.previewIn()).toMatchObject({ isReleased: true });
    expect(isUncommittedPreview(unit.previewIn())).toBe(true);
    unit.actor.stop();
  });

  it('should keep the picture on release until the committed table is on screen, also when that is the last answer', async () => {
    for (const isSame of [false, true]) {
      // oxlint-disable-next-line no-await-in-loop -- one unit after the other.
      const unit = await anchoredUnit();
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const last = await unit.answer(42);
      unit.point(43);
      unit.actor.send({ type: 'commitParameters', stage });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
      const record = { ...base, w: isSame ? 42 : 43 };
      unit.evaluate('committed');
      expect(drawnWords(unit)).toEqual(wordsAt(43));
      const view = unit.views.get('pane')!;
      expect(view.clear).not.toHaveBeenCalled();
      unit.showIn('pane', 'committed', { table: isSame ? last : builtAt({ w: 43 }), record } as Parameters<
        Unit['showIn']
      >[2]);
      expect(unit.previewIn()).toBeUndefined();
      expect(view.clear).toHaveBeenCalledOnce();
      // The next drag begins from this table alone.
      expect(unit.actor.getSnapshot().context.parameterLane.anchors).toMatchObject({
        builds: [{ values: record }],
        samples: [],
        wanted: undefined,
      });
      unit.actor.stop();
    }
  });

  it('should show the committed values at a cancel until their own table is there, with the one run a cancel takes', async () => {
    const unit = await anchoredUnit();
    await unit.answer(42);
    await unit.answer(45);
    unit.point(47);
    unit.update.mockClear();
    unit.actor.send({ type: 'restoreParameters' });
    expect(drawnWords(unit)).toEqual(wordsAt(40));
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(unit.update.mock.calls).toEqual([[{}]]);
    unit.evaluate('restored');
    unit.showIn('pane', 'restored', { table: tracedArtifact().table });
    expect(unit.previewIn()).toBeUndefined();
    unit.actor.stop();
  });

  it('should not go on from a cancelled drag when a value is committed that no drag sent', async () => {
    const unit = await anchoredUnit();
    const table = await unit.runKernel(42);
    unit.actor.send({ type: 'restoreParameters' });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('cancelled');
    unit.actor.send({ type: 'commitParameters', stage: {} });
    // The cancelled sample's table is late, and what the cancel wanted is the record before the commit.
    unit.showIn('pane', 'w-42', { table, transient: true });
    expect(unit.previewIn()).toBeUndefined();
    unit.actor.stop();
  });

  it('should end with a drag that ends on the committed value, whose commit writes nothing', async () => {
    const unit = await anchoredUnit();
    await unit.answer(42);
    unit.point(41);
    unit.update.mockClear();
    unit.actor.send({ type: 'estimateParameters', sample: undefined });
    expect(unit.previewIn()).toBeUndefined();
    expect(unit.actor.getSnapshot().value).toBe('idle');
    expect(unit.update).not.toHaveBeenCalled();
    unit.actor.stop();
  });

  it('should blend no two structures, and draw nothing past a value where the kernel gave another one', async () => {
    const unit = await anchoredUnit();
    const broken = (w: number): FaceTable => {
      const table = builtAt({ w });
      return { ...table, header: { ...table.header, structure: 'sha256:another' } };
    };
    await unit.answer(42);
    unit.point(43);
    expect(drawnWords(unit)).toEqual(wordsAt(43));
    await unit.runKernel(50);
    unit.showIn('pane', 'w-50', { table: broken(50), transient: true });
    // One answer of the new structure is no pair: the pointer stands still with the kernel.
    expect(unit.previewIn()).toBeUndefined();
    unit.point(52);
    expect(unit.previewIn()).toBeUndefined();
    await unit.runKernel(54);
    unit.showIn('pane', 'w-54', { table: broken(54), transient: true });
    unit.point(56);
    expect(drawnWords(unit)).toEqual(wordsAt(56));
    unit.point(46);
    expect(drawnWords(unit)).toEqual(wordsAt(46));
    // The other structure was seen at 42.
    unit.point(41);
    expect(unit.previewIn()).toBeUndefined();
    // Back in the first structure, its answers from before the other one take no part.
    await unit.answer(45);
    unit.point(46);
    expect(unit.previewIn()).toBeUndefined();
    await unit.answer(47);
    unit.point(46);
    expect(drawnWords(unit)).toEqual(wordsAt(46));
    unit.actor.stop();
  });

  it('should draw in every pane, and in each until its own next table; and in none beside a pane that shows no table', async () => {
    const unit = await anchoredUnit({ viewers: ['pane', 'second'] });
    await unit.answer(42);
    unit.point(43);
    expect([drawnWords(unit), drawnWords(unit, 'second')]).toEqual([wordsAt(43), wordsAt(43)]);
    const table = await unit.runKernel(44);
    unit.showIn('pane', 'w-44', { table, transient: true });
    unit.point(45);
    // One has the answer itself; the other goes on until it has it too.
    expect(unit.previewIn()).toBeUndefined();
    expect(drawnWords(unit, 'second')).toEqual(wordsAt(44));
    expect(unit.views.get('second')!.clear).not.toHaveBeenCalled();
    unit.showIn('second', 'w-44', { table, transient: true });
    expect([drawnWords(unit), drawnWords(unit, 'second')]).toEqual([wordsAt(45), wordsAt(45)]);

    unit.actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse('mesh'), shown: true });
    unit.point(46);
    expect(unit.previewIn()).toBeUndefined();
    unit.actor.stop();
  });

  it('should stay with the last answer once a pane refuses an estimate, with no kernel run of its own', async () => {
    const unit = await anchoredUnit();
    await unit.answer(42);
    unit.update.mockClear();
    const view = unit.views.get('pane')!;
    view.show.mockReset().mockReturnValue('refused');
    unit.point(43);
    expect(unit.previewIn()).toBeUndefined();
    unit.point(44);
    expect(view.show).toHaveBeenCalledOnce();
    expect(unit.actor.getSnapshot().value).toBe('idle');
    expect(unit.update).not.toHaveBeenCalled();
    unit.actor.stop();
  });

  it('should not draw from the answers of an older source', async () => {
    const unit = await anchoredUnit();
    await unit.answer(42);
    unit.point(43);
    expect(unit.previewIn()).toBeDefined();
    const sources = { 'main.ts': digestOf(new Uint8Array([1])) };
    const table = await unit.runKernel(44);
    unit.showIn('pane', 'w-44', { table, transient: true, sources });
    expect(unit.previewIn()).toBeUndefined();
    unit.point(45);
    expect(unit.previewIn()).toBeUndefined();
    // Two of the new one make a picture again.
    const next = await unit.runKernel(46);
    unit.showIn('pane', 'w-46', { table: next, transient: true, sources });
    unit.point(47);
    expect(drawnWords(unit)).toEqual(wordsAt(47));
    unit.actor.stop();
  });

  it('should draw nothing from an answer whose value was text with a unit', async () => {
    const unit = await anchoredUnit();
    await unit.answer(42);
    unit.actor.send({ type: 'scrubParameters', parameters: { w: '4.4 cm' }, record: base });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.evaluate('text', true);
    unit.showIn('pane', 'text', { table: builtAt({ w: 44 }), transient: true });
    unit.point(45);
    expect(unit.previewIn()).toBeUndefined();
    unit.actor.stop();
  });

  it('should let the answers go with the last pane on a table view, and not before', async () => {
    const unit = await anchoredUnit({ viewers: ['pane', 'second'] });
    await unit.answer(42);
    await unit.answer(44);
    const held = (): number => unit.actor.getSnapshot().context.parameterLane.anchors.builds.length;
    const leave = (viewer: string): void => {
      unit.actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse(viewer), shown: undefined });
    };
    leave('second');
    expect(held()).toBe(3);
    unit.point(45);
    expect(drawnWords(unit)).toEqual(wordsAt(45));
    leave('pane');
    expect(held()).toBe(0);
    expect(unit.previewIn()).toBeUndefined();
    unit.actor.stop();
  });

  it('should estimate nothing for a structural parameter, or once another parameter has changed too', async () => {
    vi.mocked(combineAnchors).mockClear();
    const structural = await anchoredUnit({ level: 'structural' });
    await structural.answer(42);
    structural.point(43);
    expect(structural.previewIn()).toBeUndefined();
    // Nor does it spend the time to combine the answers.
    expect(combineAnchors).not.toHaveBeenCalled();
    structural.actor.stop();

    const unit = await anchoredUnit();
    await unit.answer(42);
    unit.actor.send({ type: 'estimateParameters', sample: { parameters: { w: 43 }, record: { ...base, h: 31 } } });
    expect(unit.previewIn()).toBeUndefined();
    unit.actor.stop();
  });
});

describe('the table a pane owes a drag', () => {
  it('should be owed from the answer to a sample until every pane that shows a table has it, and never for a mesh', async () => {
    const unit = await tableUnit({ viewers: ['one', 'two'] });
    const present = (viewer: string, evaluationId?: string): void => {
      unit.actor.send({
        type: 'setViewerEdges',
        viewerId: workbenchViewIdSchema.parse(viewer),
        shown: true,
        ...(evaluationId === undefined ? {} : { shownTable: runtimeEvaluationIdSchema.parse(evaluationId) }),
      });
    };
    const isOwed = (): boolean => selectIsTableOwed(unit.actor.getSnapshot());
    const answer = async (id: string): Promise<void> => {
      unit.actor.send({ type: 'scrubParameters', parameters: { w: 41 } });
      await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
      unit.evaluate(id, true);
    };
    unit.evaluate('base');
    // No pane has said that it shows a table.
    await answer('first');
    expect(isOwed()).toBe(false);

    present('one', 'first');
    present('two', 'first');
    expect(isOwed()).toBe(false);
    await answer('second');
    expect(isOwed()).toBe(true);
    present('one', 'second');
    expect(isOwed()).toBe(true);
    present('two', 'second');
    expect(isOwed()).toBe(false);

    // A pane that fails or changes view is waited for no more, nor one that closes or hides.
    await answer('third');
    present('one', 'third');
    expect(isOwed()).toBe(true);
    present('two');
    expect(isOwed()).toBe(false);
    present('two', 'second');
    expect(isOwed()).toBe(true);
    unit.actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse('two'), shown: undefined });
    expect(isOwed()).toBe(false);

    // The release goes to the kernel at once although a table is owed, and what it builds holds nothing back.
    await answer('fourth');
    expect(isOwed()).toBe(true);
    unit.update.mockClear();
    unit.actor.send({ type: 'commitParameters', stage });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(unit.update).toHaveBeenCalledOnce();
    unit.evaluate('committed');
    expect(isOwed()).toBe(false);
    unit.actor.stop();
  });
});

describe('the program lane over a real runtime', () => {
  /** Open the bracket as a pane does: its own view, whose table it reports once drawn. */
  const openPane = async (unit: ReturnType<typeof bracketRuntime>) => {
    const { actor } = unit;
    await waitFor(actor, (snapshot) => snapshot.value === 'idle');
    actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse('pane'), shown: false, isTable: true });
    actor.send({ type: 'initializeModel', entryPath: 'main.bracket' });
    const opened = await waitFor(
      actor,
      ({ value, context }) =>
        value === 'idle' && context.document !== undefined && context.evaluation?.success === true,
    );
    const view = opened.context.document!.view('brep', {});
    const outcome = await view.rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error('The bracket renders.');
    }
    const { rendering } = outcome;
    const documentId = opened.context.document!.id;
    const content = rendering.artifact.content as Uint8Array<ArrayBuffer>;
    const present = (bytes: Uint8Array<ArrayBuffer>, artifact?: TracedArtifact): void => {
      actor.send({
        type: 'tableShown',
        viewer: 'pane',
        shown: {
          documentId,
          rendering,
          request: { view: 'brep' },
          content: bytes,
          table: (artifact ?? tracedArtifact()).table,
          record: {},
          recordBytes: null,
          preview: { show: () => 'drawn', clear: vi.fn() },
          ...(artifact === undefined ? {} : { artifact }),
        },
      });
    };
    present(content);
    return { present, rendering, documentId };
  };

  it('should evaluate once for both requests, and never for a drag inside the guards', async () => {
    const unit = bracketRuntime();
    const { actor, counts } = unit;
    try {
      const { present } = await openPane(unit);
      const { context } = await waitFor(actor, (snapshot) =>
        Object.values(snapshot.context.parameterLane.answers).some(({ rendering }) => rendering !== undefined),
      );
      const [answer] = Object.values(context.parameterLane.answers);
      const content = answer!.rendering!.artifact.content as Uint8Array<ArrayBuffer>;
      const read = readParametricArtifact(content);
      present(content, read.ok && read.value.capability === 'traced' ? read.value : undefined);
      const settled = { ...counts };
      expect(settled).toMatchObject({ evaluations: 1, parametric: 1 });

      for (let w = 41; w <= 60; w += 1) {
        actor.send({ type: 'scrubParameters', parameters: { w } });
        expect(selectCadTablePreview(actor.getSnapshot())).toBeDefined();
      }
      actor.send({ type: 'restoreParameters' });
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      expect(counts).toEqual(settled);

      actor.send({ type: 'scrubParameters', parameters: { t: 45 } });
      await vi.waitFor(() => {
        expect(counts.evaluations).toBe(2);
      });
    } finally {
      disposeCadRuntime(actor.getSnapshot().context);
      actor.stop();
    }
  });

  it('should stop the render of the program in the kernel when an edit arrives', async () => {
    const unit = bracketRuntime();
    const { actor, counts, hold } = unit;
    hold.parametric = Promise.withResolvers<void>().promise;
    try {
      await openPane(unit);
      await vi.waitFor(() => {
        expect(counts.parametric).toBe(1);
      });
      actor.send({ type: 'scrubParameters', parameters: { w: 47 } });
      await vi.waitFor(() => {
        expect(counts).toMatchObject({ stopped: 1, evaluations: 2 });
      });
      expect(actor.getSnapshot().context.parameterLane.answers).toEqual({});
    } finally {
      disposeCadRuntime(actor.getSnapshot().context);
      actor.stop();
    }
  });

  it('should not take a closed document’s answer for the next one’s, whose worker starts its ids again', async () => {
    const unit = bracketRuntime({ isRenewed: true });
    const { actor, source } = unit;
    try {
      const { rendering, documentId, present } = await openPane(unit);
      await waitFor(actor, ({ context }) => Object.keys(context.parameterLane.answers).length === 1);
      actor.send({ type: 'parkRuntime' });
      await waitFor(actor, (snapshot) => snapshot.value === 'parked');
      const before = actor.getSnapshot().context.evaluation;
      source.text = 'edited while parked';
      actor.send({ type: 'resumeRuntime' });
      const { context } = await waitFor(
        actor,
        (snapshot) => snapshot.value === 'idle' && snapshot.context.evaluation !== before,
      );
      // The collision itself: another document, the same evaluation id.
      expect(context.document!.id).not.toBe(documentId);
      expect(context.evaluation!.id).toBe(rendering.evaluationId);
      expect(heldTables(context.parameterLane)).toEqual([]);
      present(rendering.artifact.content as Uint8Array<ArrayBuffer>);
      expect(heldTables(actor.getSnapshot().context.parameterLane)).toEqual([]);
    } finally {
      disposeCadRuntime(actor.getSnapshot().context);
      actor.stop();
    }
  });
});
