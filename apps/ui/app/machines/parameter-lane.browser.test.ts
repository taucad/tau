import { commands } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActor, waitFor } from 'xstate';
import { mock } from 'vitest-mock-extended';
import { readFaceTable, readParametricArtifact, writeParametricArtifact } from '@taucad/brep-table-core';
import type { TracedArtifact } from '@taucad/brep-table-core';
import type { Evaluation, Rendering, ViewSubscription } from '@taucad/runtime';
import { runtimeDocumentIdSchema, runtimeEvaluationIdSchema, runtimeRequestIdSchema } from '@taucad/runtime/types';
import { createMockRuntimeClient, createMockRuntimeDocument } from '@taucad/runtime-testing';
import { scalarOpArity, scalarOps } from '@taucad/scalar-core';
import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import {
  cadMachine,
  isKernelFreeSample,
  isSampleAwaitingProgram,
  selectCadParameterLevels,
  selectCadTablePreview,
} from '#machines/cad.machine.js';
import type { ParameterLane, ShownTable } from '#machines/parameter-lane.js';
import type { AppRuntimeClient, KernelOptionsFactory } from '#types/runtime-client.alias.js';
import { workbenchViewIdSchema } from '@taucad/workbench';

type Bytes = Uint8Array<ArrayBuffer>;
type Parameters = Readonly<Record<string, number>>;
type Successful = Extract<Rendering, { success: true }>;
type Content = Readonly<{ content: Bytes } & Pick<ShownTable, 'table' | 'artifact'>>;

const bracketFixtures = '../../packages/core/brep-lift/src/fixtures/check/';
const exampleFixtures = '../../packages/viewer/src/graphics/three/materials/brep-table-fixtures/';

const readFixture = async (path: string): Promise<Bytes> => {
  const hex = await commands.readFile(path, 'hex');
  const zipped = Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  );
  const stream = new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

const asTable = (content: Bytes): Content => {
  const read = readFaceTable(content);
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  return { content, table: read.value };
};

const asArtifact = (content: Bytes): Content & Readonly<{ artifact: TracedArtifact }> => {
  const read = readParametricArtifact(content);
  if (!read.ok || read.value.capability !== 'traced') {
    throw new Error('The fixture is a traced artifact.');
  }
  return { content, table: read.value.table, artifact: read.value };
};

/** The bracket's program with its width taken from its depth: it reads, and it is wrong about the width alone. */
const withWidthFromDepth = (content: Bytes): Bytes => {
  const { artifact } = asArtifact(content);
  const { program, slots, table } = artifact;
  const slotOf = (pointer: string): number => slots.findIndex((slot) => slot.pointer === pointer);
  const section = table.header.sections.find(({ name }) => name === 'programArgs')!;
  const wrong = new Uint8Array(content);
  const view = new DataView(wrong.buffer);
  let cursor = 0;
  for (const code of program.ops) {
    const op = scalarOps[code]!;
    if (op === 'slot' && program.args[cursor] === slotOf('/w')) {
      view.setUint32(table.bodyOffset + section.offset + cursor * 4, slotOf('/d'), true);
    }
    cursor += scalarOpArity[op];
  }
  return wrong;
};

/** The table of the bracket at another width with the program of its own build, as the kernel's cache gives it. */
const withOwnProgram = (program: Bytes, { table }: Content, w: number): Content => {
  const { artifact } = asArtifact(program);
  const slots = artifact.slots.map((slot) => (slot.pointer === '/w' ? { ...slot, base: w } : slot));
  const written = writeParametricArtifact({ ...artifact, table, slots });
  if (!written.ok) {
    throw new Error(written.issues[0].message);
  }
  return asArtifact(written.value);
};

/** What the table worker said, by message type. A check made on the page would leave no `checked`. */
const workerWords: string[] = [];
const nativeWorker = globalThis.Worker;

beforeEach(() => {
  workerWords.length = 0;
  vi.stubGlobal(
    'Worker',
    class extends nativeWorker {
      public constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener('message', ({ data }: MessageEvent<Readonly<{ type?: string }>>) => {
          workerWords.push(data.type ?? '');
        });
      }
    },
  );
});

let stopUnit: (() => void) | undefined;
afterEach(() => {
  stopUnit?.();
  stopUnit = undefined;
  vi.unstubAllGlobals();
});

const bracket = { w: 40, d: 20, h: 30, t: 5 };

/** A unit with one pane on the table view and a kernel that only counts: `kernelRuns` are the edits it was sent. */
async function tableUnit() {
  const client = createMockRuntimeClient();
  const runtime = createMockRuntimeDocument();
  vi.mocked(client.open).mockReturnValue(runtime.document);
  const asked: Array<(rendering: Successful) => void> = [];
  runtime.viewSpy.mockImplementation((id) => {
    if (id !== 'brep') {
      return runtime.view;
    }
    const { promise, resolve } = Promise.withResolvers<Successful>();
    asked.push(resolve);
    return mock<ViewSubscription>({
      rendering: async () => ({ superseded: false, rendering: await promise }),
      close: vi.fn<() => void>(),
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
        kernelOptionsFactory: async () => () =>
          mock<ReturnType<KernelOptionsFactory>>({
            config: { tauApiUrl: 'https://api.test', tauWebSocketUrl: 'wss://api.test' },
          }),
      },
    },
  );
  actor.start();
  stopUnit = () => {
    actor.stop();
  };
  actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse('pane'), shown: true, isTable: true });
  await waitFor(actor, (snapshot) => snapshot.value === 'idle');
  actor.send({ type: 'initializeModel', entryPath: 'main.ts' });
  await waitFor(actor, (snapshot) => snapshot.context.document === runtime.document && snapshot.value === 'idle');

  const evaluate = (id: string, transient = false): void => {
    const evaluation: Evaluation = {
      success: true,
      id: runtimeEvaluationIdSchema.parse(id),
      transient,
      views: [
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
  const renderingOf = (evaluationId: string, content: Bytes, transient = false): Successful => ({
    success: true,
    requestId: runtimeRequestIdSchema.parse(`request-${evaluationId}`),
    evaluationId: runtimeEvaluationIdSchema.parse(evaluationId),
    transient,
    view: 'brep',
    hash: `table-${evaluationId}`,
    artifact: { mimeType: 'model/vnd.tau.brep-table', content },
    issues: [],
    sourceRevision: { entry: 'main.ts', files: { 'main.ts': 'missing' } },
  });
  const drawn: number[] = [];
  const preview = {
    show(): 'drawn' {
      drawn.push(performance.now());
      return 'drawn';
    },
    clear: vi.fn<() => void>(),
  };
  /** The pane shows what a build answered. */
  const show = (evaluationId: string, { content, ...read }: Content, record: Parameters): void => {
    const transient = actor.getSnapshot().context.evaluation?.transient === true;
    actor.send({
      type: 'tableShown',
      viewer: 'pane',
      shown: {
        documentId: runtimeDocumentIdSchema.parse('mock-document'),
        rendering: renderingOf(evaluationId, content, transient),
        request: { view: 'brep' },
        content,
        ...read,
        record,
        // oxlint-disable-next-line typescript/no-restricted-types -- the parameter authority's own word for an absent file.
        recordBytes: null,
        preview,
      },
    });
  };
  const levelOf = (pointer: string): unknown => selectCadParameterLevels(actor.getSnapshot(), undefined)[pointer];
  /** The base build on screen with its program, as after both requests. */
  const settle = async (program: Bytes, record: Parameters): Promise<void> => {
    const base = asArtifact(program);
    evaluate('base');
    show('base', { content: base.content, table: base.table }, record);
    await vi.waitFor(() => {
      expect(asked).toHaveLength(1);
    });
    asked[0]!(renderingOf('base', program));
    // The arithmetic, whose module loads with the first program, plans from here on.
    await waitFor(actor, ({ context }) => context.parameterLane.engine !== undefined);
    show('base', base, record);
    vi.mocked(runtime.document.update).mockClear();
  };
  /** Forty steps of one drag, and what they cost. */
  const drag = (name: string, from: number, to: number): Readonly<{ steps: number; kernelRuns: number }> => {
    const before = drawn.length;
    const runs = vi.mocked(runtime.document.update).mock.calls.length;
    for (let step = 1; step <= 40; step++) {
      actor.send({ type: 'scrubParameters', parameters: { [name]: from + ((to - from) * step) / 40 } });
    }
    return {
      steps: drawn.length - before,
      kernelRuns: vi.mocked(runtime.document.update).mock.calls.length - runs,
    };
  };
  /** The release: the kernel builds the values, and its answer comes on screen and is compared. */
  const release = async (evaluationId: string, answer: Content, record: Parameters): Promise<ParameterLane> => {
    actor.send({ type: 'commitParameters', stage: { 'main.params.json': new Uint8Array([1]) } });
    evaluate(evaluationId);
    show(evaluationId, answer, record);
    const { context } = await waitFor(actor, (snapshot) => snapshot.context.parameterLane.comparisons.length === 0);
    return context.parameterLane;
  };
  /** The kernel answers one sample of a drag: its build's plain table, and then the program the unit asks for. */
  const answerSample = async (evaluationId: string, plain: Content, own: Content): Promise<void> => {
    await waitFor(actor, (snapshot) => snapshot.value === 'idle');
    const { length } = asked;
    evaluate(evaluationId, true);
    show(evaluationId, plain, bracket);
    await vi.waitFor(() => {
      expect(asked).toHaveLength(length + 1);
    });
    asked[length]!(renderingOf(evaluationId, own.content, true));
    show(evaluationId, own, bracket);
  };
  return { actor, settle, show, drag, release, levelOf, answerSample };
}

describe('the program lane with the real table worker', () => {
  it.each([
    { model: 'hollow-box', name: 'width', from: 100, to: 180 },
    { model: 'ibeam', name: 'beamHeight', from: 200, to: 380 },
    { model: 'drinking-glass', name: 'height', from: 140, to: 260 },
  ])(
    'should drag $model with no kernel run and agree with the kernel at release',
    async ({ model, name, from, to }) => {
      const manifest = JSON.parse(await commands.readFile(`${exampleFixtures}manifest.json`)) as Readonly<
        Record<string, ReadonlyArray<Readonly<{ file: string; values: Parameters }>>>
      >;
      const program = await readFixture(`${exampleFixtures}${model}.tpa0.gz`);
      const [built] = manifest[model]!;
      const unit = await tableUnit();
      await unit.settle(program, {});

      expect(unit.drag(name, from, to)).toEqual({ steps: 40, kernelRuns: 0 });
      expect(selectCadTablePreview(unit.actor.getSnapshot())).toBeDefined();

      const answer = asTable(await readFixture(`${exampleFixtures}${built!.file}`));
      expect(await unit.release('built', answer, built!.values)).toMatchObject({
        check: { outcome: 'agrees', demoted: [] },
        mismatches: 0,
      });
      expect(workerWords).toContain('checked');
    },
  );

  it('should take a drag over from the kernel once its program has come, and agree with the kernel at release', async () => {
    const program = await readFixture(`${bracketFixtures}l-bracket.tpa0.gz`);
    const wide = asTable(await readFixture(`${bracketFixtures}l-bracket.0.tft1.gz`));
    const plain: Content = { content: new Uint8Array(program), table: asArtifact(program).table };
    const unit = await tableUnit();
    await unit.settle(program, bracket);
    // A release whose table is on screen and checked, and whose program is still on its way.
    await unit.release('base-again', plain, bracket);
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    const sample = { parameters: { w: 45 } };
    expect(isSampleAwaitingProgram(unit.actor.getSnapshot(), sample)).toBe(true);

    // The wait runs out, and the kernel answers one sample.
    unit.actor.send({ type: 'scrubParameters', ...sample });
    await unit.answerSample('first', wide, withOwnProgram(program, wide, 45));
    expect(unit.drag('w', 45, 41)).toEqual({ steps: 40, kernelRuns: 0 });
    expect(unit.drag('w', 41, 45)).toEqual({ steps: 40, kernelRuns: 0 });

    const lane = await unit.release('wide', plain, bracket);
    expect(lane).toMatchObject({ check: { outcome: 'agrees', demoted: [] }, mismatches: 0 });
    expect(workerWords).toContain('checked');
  });

  it('should use no program of a build whose check failed, when it comes later, and the next build’s again', async () => {
    const program = await readFixture(`${bracketFixtures}l-bracket.tpa0.gz`);
    const wide = asTable(await readFixture(`${bracketFixtures}l-bracket.0.tft1.gz`));
    const own = withOwnProgram(program, wide, 45);
    const unit = await tableUnit();
    await unit.settle(program, bracket);
    expect(unit.drag('h', 30, 33)).toEqual({ steps: 40, kernelRuns: 0 });

    // The worker cannot read the bytes that arrived, so nothing says whether the program was right.
    const unreadable = { ...wide, content: wide.content.slice(0, 64) };
    const failed = await unit.release('wide', unreadable, { ...bracket, w: 45 });
    expect(workerWords).toContain('failed');
    expect(workerWords).not.toContain('checked');
    expect(failed).toMatchObject({ program: undefined, check: undefined, demotions: {}, mismatches: 0 });

    // The build's own program comes after that: it is on screen, and draws no step and holds none back.
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    unit.show('wide', own, { ...bracket, w: 45 });
    const { program: late, comparisons } = unit.actor.getSnapshot().context.parameterLane;
    expect({ late, comparisons }).toEqual({ late: undefined, comparisons: [] });
    const sample = { parameters: { h: 33 }, record: { ...bracket, w: 45 } };
    expect(isKernelFreeSample(unit.actor.getSnapshot(), sample)).toBe(false);
    expect(isSampleAwaitingProgram(unit.actor.getSnapshot(), sample)).toBe(false);
    expect(unit.drag('h', 30, 33).steps).toBe(0);

    // The next build has nothing against it.
    await unit.release('base-again', asArtifact(new Uint8Array(program)), bracket);
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(unit.drag('h', 30, 33)).toEqual({ steps: 40, kernelRuns: 0 });
  });

  it.each([
    { answered: 'a fresh table', isCached: false },
    { answered: 'a cached table that comes with its own program', isCached: true },
  ])('should catch a wrong program against $answered, demote its parameter and count it', async ({ isCached }) => {
    const program = await readFixture(`${bracketFixtures}l-bracket.tpa0.gz`);
    const wrong = withWidthFromDepth(program);
    const wide = asTable(await readFixture(`${bracketFixtures}l-bracket.0.tft1.gz`));
    const unit = await tableUnit();
    await unit.settle(wrong, bracket);
    expect(unit.levelOf('/w')).toEqual({ level: 'exact', reason: 'lifted' });
    expect(unit.drag('w', 40, 45)).toEqual({ steps: 40, kernelRuns: 0 });

    const answer = isCached ? withOwnProgram(program, wide, 45) : wide;
    const lane = await unit.release('wide', answer, { ...bracket, w: 45 });
    expect(lane).toMatchObject({ check: { outcome: 'differs', demoted: ['/w'] }, mismatches: 1 });
    expect(workerWords).toContain('checked');
    expect(unit.levelOf('/w')).toMatchObject({ level: 'first-order', reason: 'check-failed' });

    // Back at the base, whose program says `exact` again: the width stays with the kernel, the height does not.
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    await unit.release('base-again', asArtifact(wrong), bracket);
    await waitFor(unit.actor, (snapshot) => snapshot.value === 'idle');
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { w: 47 } })).toBe(false);
    expect(isKernelFreeSample(unit.actor.getSnapshot(), { parameters: { h: 33 } })).toBe(true);
    expect(unit.actor.getSnapshot().context.parameterLane.mismatches).toBe(1);
  });
});
