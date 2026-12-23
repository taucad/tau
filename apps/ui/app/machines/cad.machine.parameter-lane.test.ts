// @vitest-environment node
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { createActor, waitFor } from 'xstate';
import { mock } from 'vitest-mock-extended';
import type { AnyRuntimeDefinition, Evaluation, Rendering, ViewSubscription, ViewUpdateOutcome } from '@taucad/runtime';
import { readFaceTable, readParametricArtifact } from '@taucad/brep-table-core';
import type { TracedArtifact } from '@taucad/brep-table-core';
import type {
  BrepTablePreviewOutcome,
  BrepTablePreviewStep,
} from '@taucad/viewer/graphics/three/materials/brep-table-preview-source';
import { scalarOpArity, scalarOps } from '@taucad/scalar-core';
import { createRuntimeClient, defineRuntime } from '@taucad/runtime';
import { createKernelSuccess, defineKernel } from '@taucad/runtime/kernel';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { z } from 'zod';
import { createMockRuntimeClient, createMockRuntimeDocument } from '@taucad/runtime-testing';
import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import {
  cadMachine,
  disposeCadRuntime,
  isKernelFreeSample,
  selectCadHasKernelFreeLane,
  selectCadParameterLaneStep,
  selectCadParameterLevels,
  selectCadTablePreview,
} from '#machines/cad.machine.js';
import { parametricTableLimit } from '#machines/parameter-lane.js';
import type { ShownTable } from '#machines/parameter-lane.js';
import type { AppRuntimeClient, KernelOptionsFactory, LazyKernelOptionsFactory } from '#types/runtime-client.alias.js';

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
  return { ...artifact, program: { ...artifact.program, ops: nextOps, args: nextArguments, constants } };
};

const kernelOptionsFactory: LazyKernelOptionsFactory = async () => () =>
  mock<ReturnType<KernelOptionsFactory>>({
    config: { tauApiUrl: 'https://api.test', tauWebSocketUrl: 'wss://api.test' },
  });

type Successful = Extract<Rendering, { success: true }>;

/** A unit with one pane on the BRep view. `update` calls are the kernel runs; `asked` are the second requests. */
async function tableUnit({ viewers = ['pane'] }: Readonly<{ viewers?: readonly string[] }> = {}) {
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
    { input: { shouldInitializeKernelOnStart: false, fileSystemRoot: '/projects/test', kernelOptionsFactory } },
  );
  actor.start();
  for (const viewerId of viewers) {
    actor.send({ type: 'setViewerEdges', viewerId, shown: true, isTable: true });
  }
  await waitFor(actor, (snapshot) => snapshot.value === 'idle');
  actor.send({ type: 'initializeModel', entryPath: 'main.ts' });
  await waitFor(actor, (snapshot) => snapshot.context.document === runtime.document);
  await waitFor(actor, (snapshot) => snapshot.value === 'idle');

  const evaluate = (id: string, transient = false): void => {
    const evaluation: Evaluation = {
      success: true,
      id,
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
    };
    runtime.emitEvaluated(evaluation);
  };
  const renderingOf = (evaluationId: string, content: Uint8Array<ArrayBuffer>, transient = false): Successful => ({
    success: true,
    requestId: `request-${evaluationId}`,
    evaluationId,
    transient,
    view: 'brep',
    hash: `table-${evaluationId}`,
    artifact: { mimeType: 'model/vnd.tau.brep-table', content },
    issues: [],
    // The parameter record is one of the files a build reads, and the first commit creates it.
    sourceRevision: {
      entry: 'main.ts',
      files: {
        'main.ts': 'missing',
        ...(evaluationId === 'base' ? {} : { '.tau/parameters/main.ts.json': 'missing' }),
      },
    },
  });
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
      viewer = 'pane',
      preview = view,
      content = table.bytes,
      transient,
    }: Readonly<
      Pick<ShownTable, 'table' | 'artifact'> & {
        preview?: ShownTable['preview'];
        record: Record<string, unknown>;
        viewer?: string;
        content?: Uint8Array<ArrayBuffer>;
        transient?: boolean;
      }
    >,
  ): void => {
    actor.send({
      type: 'tableShown',
      viewer,
      shown: {
        rendering: renderingOf(evaluationId, content, transient),
        request: { view: 'brep' },
        content,
        table,
        record,
        preview,
        ...(artifact === undefined ? {} : { artifact }),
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
  return {
    actor,
    runtime,
    asked,
    evaluate,
    show,
    settle,
    view,
    renderingOf,
    update: vi.mocked(runtime.document.update),
  };
}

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
        { evaluationId: 'base', rendering },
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

  it('should not ask for a drag’s table, a table over the limit or one an edit has superseded', async () => {
    const unit = await tableUnit();
    const { table } = tracedArtifact();
    unit.evaluate('drag', true);
    unit.show('drag', { table, record: base, transient: true });
    unit.evaluate('large');
    unit.show('large', { table, record: base, content: new Uint8Array(parametricTableLimit + 1) });
    unit.show('older', { table, record: base });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(unit.asked).toHaveLength(0);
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
    expect(selectCadParameterLevels(unit.actor.getSnapshot())).not.toEqual({});
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 41 } });
    unit.actor.send({ type: 'setViewerEdges', viewerId: 'pane', shown: true });
    expect(unit.view.clear).toHaveBeenCalledOnce();
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    expect(selectCadParameterLevels(unit.actor.getSnapshot())).toEqual({});
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(false);
    unit.actor.stop();
  });

  it('should leave the drag to the kernel while another pane shows the mesh', async () => {
    const unit = await tableUnit({ viewers: ['pane', 'mesh'] });
    await unit.settle();
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(false);
    unit.actor.send({ type: 'setViewerEdges', viewerId: 'mesh', shown: undefined });
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(true);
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
    expect(context.parameterLane.check?.outcome).toBe('agrees');
    expect(context.parameterLane.mismatches).toBe(0);
    // The old program never writes the new table.
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(false);
    unit.actor.stop();
  });

  it('should end the preview when the commit fails to build', async () => {
    const unit = await tableUnit();
    await unit.settle();
    unit.actor.send({ type: 'scrubParameters', parameters: { w: 45 } });
    unit.actor.send({ type: 'commitParameters', stage });
    unit.runtime.emitEvaluated({ success: false, id: 'broken', transient: false, issues: [] });
    expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeUndefined();
    unit.actor.stop();
  });

  /* A cached answer reaches the pane as a fresh one does: same bytes, another evaluation, no kernel work behind it.
   * The program comes back claiming `exact`, because demotions are never in an artifact's bytes. */
  it('should catch a wrong program at release, hold the demotion over a cached answer, and count it', async () => {
    const unit = await tableUnit();
    const wrong = await unit.settle(frozenWidth());
    expect(selectCadParameterLevels(unit.actor.getSnapshot())['/w']).toEqual({ level: 'exact', reason: 'lifted' });

    // On a fresh answer.
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('wide');
    unit.show('wide', { table: wideTable(), record: wide });
    let { parameterLane } = unit.actor.getSnapshot().context;
    expect(parameterLane.check).toMatchObject({ outcome: 'differs', demoted: ['/w'] });
    expect(parameterLane.mismatches).toBe(1);

    // Back at the base, the cached artifact still says `exact`; the mask does not.
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('base-again');
    unit.show('base-again', { table: wrong.table, artifact: wrong, record: base });
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(selectCadParameterLevels(unit.actor.getSnapshot())['/w']).toMatchObject({
      level: 'first-order',
      reason: 'check-failed',
    });
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(false);
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { h: 33 } })).toBe(true);
    ({ parameterLane } = unit.actor.getSnapshot().context);
    expect(parameterLane.mismatches).toBe(1);
    unit.actor.stop();
  });

  it('should catch a wrong program when the first answer to a release is a cached artifact with its own program', async () => {
    const unit = await tableUnit();
    await unit.settle(frozenWidth());
    unit.actor.send({ type: 'commitParameters', stage });
    unit.evaluate('cached');
    const table = wideTable();
    const right = tracedArtifact();
    const slots = right.slots.map((slot) => (slot.pointer === '/w' ? { ...slot, base: 45 } : slot));
    unit.show('cached', { table, artifact: { ...right, table, slots }, record: wide });
    expect(unit.actor.getSnapshot().context.parameterLane.check).toMatchObject({
      outcome: 'differs',
      demoted: ['/w'],
    });
    // The mask is the source's and the structure's, so it applies to the program that has just arrived too.
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(false);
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
function bracketRuntime() {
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
  const client = createRuntimeClient({
    transport: inProcessTransport({ runtime, fileSystem: fromMemoryFs({ 'main.bracket': '' }) }),
  });
  const actor = createActor(
    cadMachine.provide({
      actors: {
        connectKernelActor: fromSafeAsync(
          async (): Promise<{ type: 'kernelConnected'; client: AppRuntimeClient; cleanups: Array<() => void> }> => {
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
  return { actor, counts, hold };
}

describe('the program lane over a real runtime', () => {
  /** Open the bracket as a pane does: its own view, whose table it reports once drawn. */
  const openPane = async (unit: ReturnType<typeof bracketRuntime>) => {
    const { actor } = unit;
    await waitFor(actor, (snapshot) => snapshot.value === 'idle');
    actor.send({ type: 'setViewerEdges', viewerId: 'pane', shown: false, isTable: true });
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
    const content = rendering.artifact.content as Uint8Array<ArrayBuffer>;
    const present = (bytes: Uint8Array<ArrayBuffer>, artifact?: TracedArtifact): void => {
      actor.send({
        type: 'tableShown',
        viewer: 'pane',
        shown: {
          rendering,
          request: { view: 'brep' },
          content: bytes,
          table: (artifact ?? tracedArtifact()).table,
          record: {},
          preview: { show: () => 'drawn', clear: vi.fn() },
          ...(artifact === undefined ? {} : { artifact }),
        },
      });
    };
    present(content);
    return { present };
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
});
