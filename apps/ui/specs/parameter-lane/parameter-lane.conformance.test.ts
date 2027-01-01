// @vitest-environment node
/*
 * Conformance of the parameter lane of `cadMachine` to `ParameterLane.tla` (ruling PA-10 d): forward replay of the
 * graphs TLC exports, on the real machine, its lane and its arithmetic. The drift manifest is
 * `parameter-lane.drift.test.ts`.
 *
 * The harness is the environment: the person, the pump's sends, the kernel (it holds each `update` until the model
 * answers it), the second request, the comparison of tables and the panes. Each spec step is one thing it does.
 * A parameter's value 1, 2 or 3 is a width of 40, 42 or 44 mm (`first`, whose slot is made `first-order`) or a thickness
 * of 5, 6 or 45 mm (`exact`, whose guard refuses the last) of the L-bracket. The values a preview stands for are read
 * from the words it draws, not from what it says of itself.
 *
 * The replay takes the covering suite, which passes every kind of edge, and shortest paths to further states.
 */
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { createActor, waitFor } from 'xstate';
import { mock } from 'vitest-mock-extended';
import type { Evaluation, Rendering, UpdateOutcome, ViewSubscription, ViewUpdateOutcome } from '@taucad/runtime';
import { runtimeDocumentIdSchema, runtimeEvaluationIdSchema, runtimeRequestIdSchema } from '@taucad/runtime/types';
import { createMockRuntimeClient, createMockRuntimeDocument } from '@taucad/runtime-testing';
import { applyOutputs, readParametricArtifact } from '@taucad/brep-table-core';
import type { FaceTable, TracedArtifact } from '@taucad/brep-table-core';
import type { TableCheck } from '@taucad/brep-lift-core/check';
import { planPreview } from '@taucad/scalar-core';
import { readSpecGraph, suiteBehaviours } from '@taucad/formal/graph';
import type { CoveringSuite, SpecGraph, SpecView } from '@taucad/formal/graph';
import { replaySuite } from '@taucad/formal/replay';
import type { Divergence } from '@taucad/formal/replay';
import { fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import { sha256BytesSync } from '@taucad/utils/hash';
import { workbenchViewIdSchema } from '@taucad/workbench';
import {
  cadMachine,
  isUncommittedPreview,
  selectCadHasAnchors,
  selectCadIsTableLate,
  selectCadPanePreview,
  selectCadTablePreview,
} from '#machines/cad.machine.js';
import type { ShownTable, TablePreview, TableSample } from '#machines/parameter-lane.js';
import type { AppRuntimeClient, KernelOptionsFactory, LazyKernelOptionsFactory } from '#types/runtime-client.alias.js';

const specs = import.meta.dirname;

type Successful = Extract<Rendering, { success: true }>;
type SourceFiles = NonNullable<Successful['sourceRevision']>['files'];
/** The model's values: a function from the parameters of its configuration to 1, 2 or 3. */
type ModelValues = Readonly<Record<string, number>>;
type ModelSample = Readonly<{ par: string; v: number; rec: ModelValues }>;
type Content = Readonly<{ b: number; t: boolean }>;
/** The model's state, as far as the test reads it. */
type SpecState = Readonly<{
  act: readonly [string, ...unknown[]];
  rec: ModelValues;
  rend: Readonly<{ k: string; s: ModelSample }>;
  run: Readonly<{ on: boolean; value: ModelValues; tr: boolean }>;
  evals: ReadonlyArray<Readonly<{ tr: boolean; ok: boolean }>>;
  ev: number;
  sup: number;
  st: string;
  preview: Readonly<{
    k: string;
    c: Content;
    value: ModelValues;
    released: boolean;
    free: boolean;
    asked: number;
  }>;
  shown: Readonly<Record<string, Readonly<{ b: number; c: Content }>>>;
  prog: Readonly<{ b: number; c: Content }>;
  ans: Readonly<{ b: number }>;
  known: boolean;
  step: string;
  vain: number;
  checks: readonly number[];
  unchecked: readonly number[];
  anchors: Readonly<{
    builds: ReadonlyArray<Readonly<{ b: number; c: Content; value: ModelValues }>>;
    samples: ReadonlyArray<Readonly<{ b: number; s: ModelSample }>>;
    wants: boolean;
    wanted: ModelSample;
    refused: boolean;
  }>;
}>;

const nameOf: Readonly<Record<string, 'w' | 't'>> = { first: 'w', exact: 't' };
const numbers: Readonly<Record<string, readonly number[]>> = { first: [40, 42, 44], exact: [5, 6, 45] };
const base = { w: 40, d: 20, h: 30, t: 5 };
type Bracket = typeof base;

const realValue = (parameter: string, value: number): number => numbers[parameter]![value - 1]!;
const bracketOf = (values: ModelValues): Bracket => ({
  ...base,
  ...Object.fromEntries(Object.entries(values).map(([name, value]) => [nameOf[name]!, realValue(name, value)])),
});
const modelOf = (parameters: readonly string[], bracket: Readonly<Record<string, unknown>>): ModelValues =>
  Object.fromEntries(
    parameters.map((name) => [name, numbers[name]!.indexOf(bracket[nameOf[name]!] as number) + 1] as const),
  );

const fixture = new Uint8Array(
  gunzipSync(
    readFileSync(new URL('../../../../packages/core/brep-lift/src/fixtures/check/l-bracket.tpa0.gz', import.meta.url)),
  ),
);
/** The bracket with its program: the width `first-order`, everything else as it was traced. */
const tracedAt = (bracket: Bracket): TracedArtifact => {
  const read = readParametricArtifact(Uint8Array.from(fixture));
  if (!read.ok || read.value.capability !== 'traced') {
    throw new Error('The bracket is a traced artifact.');
  }
  const { value } = read;
  // The guards refuse the thickest; its table only has to be another one.
  const drawn = bracket.t === 45 ? { ...bracket, t: 7 } : bracket;
  const plan = planPreview(value, Object.fromEntries(Object.entries(drawn).map(([key, entry]) => [`/${key}`, entry])));
  if (plan.lane !== 'program') {
    throw new Error('The bracket is outside its guards.');
  }
  applyOutputs({ table: value.table, outputs: value.outputs, values: plan });
  return {
    ...value,
    slots: value.slots.map((slot): TracedArtifact['slots'][number] => ({
      ...slot,
      base: (bracket as Readonly<Record<string, number>>)[slot.pointer.slice(1)] ?? slot.base,
      ...(slot.pointer === '/w' ? { level: 'first-order', reason: 'no-rule' } : {}),
    })),
  };
};

const artifacts = new Map<string, TracedArtifact>();
/** One artifact for all behaviours, as making one is most of a replay's work. Nothing writes to it. */
const kept = (key: string, make: () => TracedArtifact): TracedArtifact => {
  const artifact = artifacts.get(key) ?? make();
  artifacts.set(key, artifact);
  return artifact;
};

/** The words of a table after a preview, in a copy: a pane keeps one of its own too. */
const wordsAfter = (
  table: FaceTable,
  outputs: Parameters<typeof applyOutputs>[0]['outputs'],
  plan: TablePreview['plan'],
): string => {
  const block = Uint32Array.from(table.surfaceBlock);
  const placeOf = (view: Uint32Array | Float32Array): readonly [ArrayBuffer, number, number] => [
    block.buffer,
    view.byteOffset - table.surfaceBlock.byteOffset,
    view.length,
  ];
  applyOutputs({
    table: {
      ...table,
      surfaceBlock: block,
      words: (part, section) => new Uint32Array(...placeOf(table.words(part, section))),
      floats: (part, section) => new Float32Array(...placeOf(table.floats(part, section))),
    },
    outputs,
    values: plan,
  });
  return block.join(',');
};
const drawable = [40, 42, 44].flatMap((w) => [5, 6].map((t) => ({ ...base, w, t })));
const bracketByWords = new Map(
  drawable.map((bracket) => [tracedAt(bracket).table.surfaceBlock.join(','), bracket] as const),
);

/** The comparison of the table worker, which the harness holds until the model has it answered. */
const comparison = vi.hoisted(() => ({
  held: undefined as { resolve: (check: unknown) => void; reject: (error: Error) => void } | undefined,
}));
vi.mock(import('@taucad/viewer/graphics/three/materials/brep-table-check'), async () => ({
  checkArrivedBrepTable: async () =>
    new Promise<TableCheck>((resolve, reject) => {
      comparison.held = { resolve: resolve as (check: unknown) => void, reject };
    }),
}));

const kernelOptionsFactory: LazyKernelOptionsFactory = async () => () =>
  mock<ReturnType<KernelOptionsFactory>>({
    config: { tauApiUrl: 'https://api.test', tauWebSocketUrl: 'wss://api.test' },
  });

const digestOf = (bytes: Uint8Array<ArrayBuffer>): SourceFiles[string] =>
  // The runtime mints these digests; the app only compares them.
  `sha256:${sha256BytesSync(bytes)}` as SourceFiles[string];
/** The record on disk; there is none at the defaults. */
// oxlint-disable-next-line typescript/no-restricted-types -- the parameter authority's own word for an absent file.
const recordBytesOf = (record: Bracket): Uint8Array<ArrayBuffer> | null =>
  JSON.stringify(record) === JSON.stringify(base) ? null : new TextEncoder().encode(JSON.stringify(record));

/** A build of the kernel's: what it was asked for, and its table without its program and with it. */
type Built = Readonly<{
  values: Bracket;
  record: Bracket;
  isTransient: boolean;
  plain: FaceTable;
  traced: TracedArtifact;
}>;
type Asked = Readonly<{ answer: (outcome: ViewUpdateOutcome) => void; fail: () => void }>;

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 12; turn++) {
    // oxlint-disable-next-line no-await-in-loop -- one turn of the microtask queue after the other.
    await Promise.resolve();
  }
};

/** A unit whose panes show the first build, with its program on screen when the model starts warm. */
const start = async (initial: SpecState) => {
  const parameters = Object.keys(initial.rec);
  const panes = Object.keys(initial.shown);
  comparison.held = undefined;
  const client = createMockRuntimeClient();
  const runtime = createMockRuntimeDocument();
  vi.mocked(client.open).mockReturnValue(runtime.document);
  const asked: { current: Asked | undefined } = { current: undefined };
  runtime.viewSpy.mockImplementation((id) => {
    if (id !== 'brep') {
      return runtime.view;
    }
    const { promise, resolve, reject } = Promise.withResolvers<ViewUpdateOutcome>();
    const own: Asked = {
      answer: resolve,
      fail() {
        reject(new Error('no program'));
      },
    };
    asked.current = own;
    return mock<ViewSubscription>({
      rendering: vi.fn(async (options?: { signal?: AbortSignal }) => {
        options?.signal?.addEventListener('abort', () => {
          asked.current = asked.current === own ? undefined : asked.current;
          reject(new Error('aborted'));
        });
        return promise;
      }),
      close: vi.fn(),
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
  for (const viewerId of panes) {
    actor.send({ type: 'setViewerEdges', viewerId: workbenchViewIdSchema.parse(viewerId), shown: true, isTable: true });
  }
  await waitFor(actor, (snapshot) => snapshot.value === 'idle');
  actor.send({ type: 'initializeModel', entryPath: 'main.ts' });
  await waitFor(actor, (snapshot) => snapshot.context.document === runtime.document && snapshot.value === 'idle');

  const held: { update: ((outcome: UpdateOutcome) => void) | undefined; requests: number } = {
    update: undefined,
    requests: 0,
  };
  const update = vi.mocked(runtime.document.update);
  update.mockClear();
  update.mockImplementation(
    async () =>
      new Promise<UpdateOutcome>((resolve) => {
        // A request that replaces one in hand takes its place, and the document says nothing more of that one.
        held.requests += held.update === undefined ? 1 : 0;
        held.update = resolve;
      }),
  );

  const contents = new WeakMap<Uint8Array<ArrayBuffer>, Content>();
  const builds: Array<Built | undefined> = [];
  const harness = {
    parameters,
    panes,
    actor,
    runtime,
    update,
    asked,
    held,
    contents,
    builds,
    record: bracketOf(initial.rec),
    /** Builds the document asked for itself, as it watches the record. */
    watched: 0,
    drag: undefined as { parameter: string; at: number; isSent: boolean } | undefined,
    /** Adds a build. A build at values that were built before brings the same bytes. */
    build(values: Bracket, options: Readonly<{ isTransient: boolean; isOk: boolean }>): void {
      if (!options.isOk) {
        builds.push(undefined);
        return;
      }
      const key = JSON.stringify(values);
      const plain = kept(`plain ${key}`, () => tracedAt(values)).table;
      const traced = kept(`${builds.length + 1} ${key}`, () => tracedAt(values));
      builds.push({ values, record: harness.record, isTransient: options.isTransient, plain, traced });
      if (!contents.has(plain.bytes)) {
        contents.set(plain.bytes, { b: builds.length, t: false });
      }
      contents.set(traced.table.bytes, { b: builds.length, t: true });
    },
  };
  harness.build(harness.record, { isTransient: false, isOk: true });
  runtime.emitEvaluated(evaluationOf(harness, 1));
  const isWarm = initial.prog.b === 1;
  for (const pane of panes) {
    show(harness, pane, { build: 1, isTraced: isWarm });
  }
  if (isWarm) {
    // A table that came with its program asks for the arithmetic alone.
    await vi.waitFor(
      () => {
        expect(actor.getSnapshot().context.parameterLane.program).toBeDefined();
      },
      { interval: 1 },
    );
  }
  return harness;
};
type Harness = Awaited<ReturnType<typeof start>>;

const idOf = (build: number): Evaluation['id'] => runtimeEvaluationIdSchema.parse(`b${build}`);
const buildOf = (id: string | undefined): number => (id === undefined ? 0 : Number(id.slice(1)));

function evaluationOf({ builds }: Pick<Harness, 'builds'>, build: number, isTransient = false): Evaluation {
  const shared = { id: idOf(build), exports: [], issues: [] };
  if (builds[build - 1] === undefined) {
    return mock<Evaluation>({ ...shared, success: false, transient: isTransient });
  }
  const evaluation: Evaluation = {
    ...shared,
    success: true,
    transient: isTransient,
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
  };
  return evaluation;
}

const renderingOf = ({ builds }: Pick<Harness, 'builds'>, build: number, isTraced: boolean): Successful => {
  const built = builds[build - 1]!;
  const bytes = recordBytesOf(built.record);
  return {
    success: true,
    requestId: runtimeRequestIdSchema.parse(`request-${build}`),
    evaluationId: idOf(build),
    transient: built.isTransient,
    view: 'brep',
    hash: `table-${build}`,
    artifact: {
      mimeType: 'model/vnd.tau.brep-table',
      content: (isTraced ? built.traced.table : built.plain).bytes,
    },
    issues: [],
    sourceRevision: {
      entry: 'main.ts',
      files: {
        'main.ts': 'missing',
        ...(bytes === null ? {} : { '.tau/parameters/main.ts.json': digestOf(bytes) }),
      },
    },
  };
};

function show(
  harness: Pick<Harness, 'actor' | 'builds' | 'record'>,
  viewer: string,
  { build, isTraced }: Readonly<{ build: number; isTraced: boolean }>,
): void {
  const { plain, traced } = harness.builds[build - 1]!;
  const table = isTraced ? traced.table : plain;
  const shown: ShownTable = {
    documentId: runtimeDocumentIdSchema.parse('mock-document'),
    rendering: renderingOf(harness, build, false),
    request: { view: 'brep' },
    content: table.bytes,
    table,
    record: harness.record,
    recordBytes: recordBytesOf(harness.record),
    preview: { show: () => 'drawn', clear: () => undefined },
    isAnchor: true,
    ...(isTraced ? { artifact: traced } : {}),
  };
  harness.actor.send({ type: 'tableShown', viewer, shown });
}

const sampleOf = ({ drag, record }: Harness): TableSample => ({
  parameters: { [nameOf[drag!.parameter]!]: realValue(drag!.parameter, drag!.at) },
  record,
});

/** What the kernel was last asked for, over the record. */
const lastRequest = ({ update, record }: Harness): Readonly<{ values: Bracket; isTransient: boolean }> => {
  const change = update.mock.lastCall?.[0] as { parameters?: Partial<Bracket>; transient?: boolean } | undefined;
  return { values: { ...record, ...change?.parameters }, isTransient: change?.transient === true };
};

const answerKernel = async (harness: Harness, isOk: boolean): Promise<void> => {
  const { actor, runtime, held, builds } = harness;
  const isWatched = held.update === undefined;
  const { values, isTransient } = isWatched ? { values: harness.record, isTransient: false } : lastRequest(harness);
  harness.build(values, { isTransient, isOk });
  runtime.emitEvaluated(evaluationOf(harness, builds.length, isTransient));
  if (!isOk) {
    runtime.emitDocumentStatus('error');
    held.update = undefined;
    return;
  }
  if (isWatched) {
    runtime.emitRendered({ ...runtime.rendering, evaluationId: idOf(builds.length) } as Rendering);
    runtime.emitDocumentStatus('ready');
  } else {
    held.update?.({ superseded: false, evaluation: runtime.evaluation });
    held.update = undefined;
  }
  await waitFor(actor, (snapshot) => snapshot.value === 'idle');
};

const apply = async (harness: Harness, [name, first, second, third]: SpecState['act']): Promise<void> => {
  const { actor, runtime } = harness;
  const isFailed = actor.getSnapshot().value === 'error';
  switch (name) {
    case 'Start': {
      harness.drag = { parameter: String(first), at: Number(second), isSent: false };
      break;
    }
    case 'Move': {
      harness.drag!.at = Number(first);
      break;
    }
    case 'Scrub': {
      harness.drag!.isSent = true;
      actor.send({ type: 'scrubParameters', ...sampleOf(harness) });
      break;
    }
    case 'EstimateAhead': {
      actor.send({ type: 'estimateParameters', sample: sampleOf(harness) });
      break;
    }
    case 'Commit': {
      harness.record = { ...harness.record, ...sampleOf(harness).parameters };
      harness.drag = undefined;
      actor.send({ type: 'commitParameters', stage: { 'main.params.json': new Uint8Array([1]) } });
      if (isFailed) {
        // The watched document builds the committed record itself.
        harness.watched += 1;
        runtime.emitDocumentStatus('evaluating');
      }
      break;
    }
    // What the pump's `stop` does, without a final value and with one that was in the record already.
    case 'Cancel':
    case 'ReleaseUnchanged': {
      const { isSent } = harness.drag!;
      harness.drag = undefined;
      const snapshot = actor.getSnapshot();
      if (isSent && (name === 'Cancel' || isUncommittedPreview(selectCadTablePreview(snapshot)))) {
        actor.send({ type: 'restoreParameters' });
      } else if (isSent && selectCadHasAnchors(snapshot)) {
        actor.send({ type: 'estimateParameters', sample: undefined });
      }
      break;
    }
    case 'KernelAnswers':
    case 'KernelFails': {
      await answerKernel(harness, name === 'KernelAnswers');
      break;
    }
    case 'ProgramAnswers': {
      await vi.waitFor(
        () => {
          expect(harness.asked.current, 'the second request').toBeDefined();
        },
        { interval: 1 },
      );
      const { answer, fail } = harness.asked.current!;
      const before = actor.getSnapshot().context.parameterLane.answers;
      harness.asked.current = undefined;
      if (first === 'yes') {
        answer({ superseded: false, rendering: renderingOf(harness, harness.builds.length, true) });
      } else {
        fail();
      }
      await waitFor(actor, ({ context }) => context.parameterLane.answers !== before);
      break;
    }
    case 'PaneShows': {
      show(harness, String(first), { build: Number(second), isTraced: third === 'program' });
      break;
    }
    case 'Compared': {
      await vi.waitFor(
        () => {
          expect(comparison.held, 'the comparison').toBeDefined();
        },
        { interval: 1 },
      );
      const { resolve, reject } = comparison.held!;
      const before = actor.getSnapshot().context.parameterLane.comparisons;
      comparison.held = undefined;
      if (first === 'yes') {
        resolve({ outcome: 'agrees', relisted: false, structure: 'same', demoted: [], maxError: 0 });
      } else {
        reject(new Error('not compared'));
      }
      await waitFor(actor, ({ context }) => context.parameterLane.comparisons !== before);
      break;
    }
    case 'Refuse': {
      actor.send({ type: 'previewRefused', preview: actor.getSnapshot().context.preview as TablePreview });
      break;
    }
    case 'PaneLeaves': {
      actor.send({ type: 'tableUnavailable', viewer: String(first) });
      break;
    }
    default: {
      throw new Error(`No harness step for the model's ${name}.`);
    }
  }
  await flush();
};

const none: Content = { b: 0, t: false };

/** The fields of the model the machine's state stands for (the refinement mapping). */
const view = (harness: Harness): SpecView => {
  const { actor, contents, parameters, panes, watched, held, builds } = harness;
  const snapshot = actor.getSnapshot();
  const { context } = snapshot;
  const { parameterLane: lane, parameterRender: render, evaluation } = context;
  const preview = context.preview as TablePreview | undefined;
  const contentOf = (content: Uint8Array<ArrayBuffer> | undefined): Content =>
    content === undefined ? none : (contents.get(content) ?? { b: -1, t: false });
  const buildIn = (key: string): number => buildOf((JSON.parse(key) as [string, string])[1]);
  const drawn = (): ModelValues | 'unknown' => {
    const shown = Object.values(lane.shown).find(({ content }) => content === preview!.content)!;
    const words = wordsAfter(shown.table, preview!.outputs ?? shown.artifact?.outputs ?? [], preview!.plan);
    const bracket = bracketByWords.get(words);
    return bracket === undefined ? 'unknown' : modelOf(parameters, bracket);
  };
  const isLoading = typeof snapshot.value === 'object';
  // In `error` the watched document builds the record on its own.
  const last = held.update === undefined ? { values: harness.record, isTransient: false } : lastRequest(harness);
  const { wanted } = lane.anchors;
  return {
    rec: modelOf(parameters, harness.record),
    render: render?.kind === 'scrub' ? modelOf(parameters, { ...render.record, ...render.parameters }) : render?.kind,
    st: isLoading ? 'loading' : snapshot.value,
    requests: held.requests + watched,
    request: isLoading ? { value: modelOf(parameters, last.values), tr: last.isTransient } : 'none',
    ev: buildOf(evaluation?.id),
    isCurrent: evaluation?.id !== context.supersededEvaluationId,
    preview:
      preview === undefined
        ? 'none'
        : {
            k: preview.outputs === undefined ? 'program' : 'estimate',
            c: contentOf(preview.content),
            value: drawn(),
            released: preview.isReleased === true,
            free: preview.isKernelFree,
          },
    // Which panes draw it, and where a capture is refused.
    drawn: panes.filter((pane) => selectCadPanePreview(snapshot, pane) !== undefined),
    refusesCapture: panes.filter((pane) => isUncommittedPreview(selectCadPanePreview(snapshot, pane))),
    shown: Object.fromEntries(panes.map((pane) => [pane, contentOf(lane.shown[pane]?.content)])),
    // The builds whose table no pane that draws a program's step puts on screen.
    late: panes.map((pane) =>
      builds.flatMap((built, index) =>
        built !== undefined && selectCadIsTableLate(pane, renderingOf(harness, index + 1, false))(snapshot)
          ? [index + 1]
          : [],
      ),
    ),
    prog: contentOf(lane.program?.content),
    ans: Math.max(0, ...Object.values(lane.answers).map(({ evaluationId }) => buildOf(evaluationId))),
    known: Object.keys(lane.levels).length > 0,
    step: lane.step?.lane ?? 'none',
    vain: lane.vainWaits,
    checks: lane.comparisons.map(({ build }) => buildIn(build)).toSorted((a, b) => a - b),
    unchecked: [...new Set(lane.unchecked.map(({ build }) => buildIn(build)))].toSorted((a, b) => a - b),
    anchors: {
      builds: lane.anchors.builds.map(({ build, content, values }) => ({
        b: buildIn(build),
        c: contentOf(content),
        value: modelOf(parameters, values),
      })),
      samples: lane.anchors.samples.map(({ build, sample }) => ({
        b: buildIn(build),
        value: modelOf(parameters, { ...sample.record, ...sample.parameters }),
      })),
      wanted: wanted === undefined ? 'none' : modelOf(parameters, { ...wanted.record, ...wanted.parameters }),
      refused: lane.anchors.isRefused,
    },
  };
};

const valuesOf = ({ par, v, rec }: ModelSample): ModelValues => (par === 'none' ? rec : { ...rec, [par]: v });
const isSame = (a: Content, b: Content): boolean => a.b === b.b && a.t === b.t;

/** The same facts of a model state. */
const project = (spec: SpecView): SpecView => {
  const state = spec as unknown as SpecState;
  const { preview, anchors, run, shown } = state;
  const drawnIn = Object.keys(shown).filter((pane) => preview.k !== 'none' && isSame(shown[pane]!.c, preview.c));
  return {
    rec: state.rec,
    render: state.rend.k === 'scrub' ? valuesOf(state.rend.s) : state.rend.k === 'none' ? undefined : state.rend.k,
    st: state.st,
    requests: state.evals.length - 1 + (run.on ? 1 : 0),
    request: run.on ? { value: run.value, tr: run.tr } : 'none',
    ev: state.ev,
    isCurrent: state.ev !== state.sup,
    preview:
      preview.k === 'none'
        ? 'none'
        : { k: preview.k, c: preview.c, value: preview.value, released: preview.released, free: preview.free },
    drawn: drawnIn,
    refusesCapture: preview.released && preview.k !== 'estimate' ? [] : drawnIn,
    shown: Object.fromEntries(Object.entries(shown).map(([pane, { c }]) => [pane, c])),
    late: Object.keys(shown).map((pane) =>
      preview.k === 'program' && drawnIn.includes(pane)
        ? state.evals.flatMap(({ ok, tr }, index) =>
            ok && tr && index + 1 !== state.ev && index + 1 <= preview.asked ? [index + 1] : [],
          )
        : [],
    ),
    prog: state.prog.c,
    ans: state.ans.b,
    known: state.known,
    step: state.step,
    vain: state.vain,
    checks: state.checks,
    unchecked: state.unchecked,
    anchors: {
      builds: anchors.builds,
      samples: anchors.samples.map(({ b, s }) => ({ b, value: valuesOf(s) })),
      wanted: anchors.wants ? valuesOf(anchors.wanted) : 'none',
      refused: anchors.refused,
    },
  };
};

/**
 * How many paths beside the suite a graph is replayed on, evenly spread, to keep the test inside its tier's time.
 * `PARAMETER_LANE_ALL=1` takes them all, which reaches every state.
 */
const extraPaths = process.env['PARAMETER_LANE_ALL'] === '1' ? Infinity : 400;

/** The suite's behaviours, and shortest paths to the states that are on none of them. */
const pathsThrough = (graph: SpecGraph, suite: CoveringSuite): SpecView[][] => {
  const successors = new Map<number, number[]>();
  for (const [from, to] of graph.edges) {
    successors.set(from, [...(successors.get(from) ?? []), to]);
  }
  const paths = new Map<number, readonly number[]>(graph.initial.map((state) => [state, [state]]));
  const queue = [...graph.initial];
  // `queue` grows while it is walked, which a for…of over an array does visit.
  for (const state of queue) {
    for (const next of successors.get(state) ?? []) {
      if (!paths.has(next)) {
        paths.set(next, [...paths.get(state)!, next]);
        queue.push(next);
      }
    }
  }
  const passed = new Set(suite.behaviours.flat());
  const chosen: Array<readonly number[]> = [];
  // The farthest first: a path passes the nearer states.
  for (const state of queue.toReversed()) {
    if (!passed.has(state)) {
      const found = paths.get(state)!;
      chosen.push(found);
      for (const each of found) {
        passed.add(each);
      }
    }
  }
  const stride = Math.max(1, Math.ceil(chosen.length / extraPaths));
  const spread = chosen.filter((_, index) => index % stride === 0);
  return [...suiteBehaviours(graph, suite), ...suiteBehaviours(graph, { phase: suite.phase, behaviours: spread })];
};

const load = (module: string): Readonly<{ graph: SpecGraph; suite: CoveringSuite }> => ({
  graph: readSpecGraph(path.join(specs, module, 'graph.json')),
  suite: JSON.parse(readFileSync(path.join(specs, module, 'suite.json'), 'utf8')) as CoveringSuite,
});

const replay = async (behaviours: readonly SpecView[][]): Promise<Divergence[]> => {
  const divergences: Divergence[] = [];
  for (const [index, behaviour] of behaviours.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- each behaviour replays on its own unit, in order.
    const harness = await start(behaviour[0] as unknown as SpecState);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const found = await replaySuite<Harness>(
      [behaviour],
      {
        start: () => harness,
        apply: async (unit, act) => apply(unit, act as SpecState['act']),
        view,
        project,
        stop(unit) {
          unit.actor.stop();
        },
      },
      (state) => state['act'] as readonly unknown[],
    );
    divergences.push(...found.map((divergence) => ({ ...divergence, behaviour: index })));
  }
  return divergences;
};

describe('the parameter lane of the CAD machine conforms to ParameterLane.tla', () => {
  it.each(['ParameterLane', 'ParameterLaneProgramGraph', 'ParameterLaneWaitsGraph', 'ParameterLaneGuardGraph'])(
    'should replay %s without divergence',
    async (module) => {
      const { graph, suite } = load(module);
      const behaviours = pathsThrough(graph, suite);
      const divergences = await replay(behaviours);
      expect(divergences.slice(0, 5)).toEqual([]);
    },
    60_000,
  );
});
