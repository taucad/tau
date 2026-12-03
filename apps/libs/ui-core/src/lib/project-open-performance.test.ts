import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createProjectOpenPerformance,
  firstViewOf,
  foldProjectOpenMark,
  observeProjectOpenMarks,
  pageProjectOpenPerformance,
  readLocalProjectOpenPerformance,
  resetPageProjectOpenPerformance,
  setProjectOpenRouteClassReader,
} from '#lib/project-open-performance.js';
import type { ProjectOpenPerformanceConfig } from '#lib/project-open-performance.js';

const runId = '123e4567-e89b-42d3-a456-426614174000';
const journeyId = '123e4567-e89b-42d3-a456-426614174001';
const spanId = '123e4567-e89b-42d3-a456-426614174002';
const localConfig = (): ProjectOpenPerformanceConfig => ({
  enabled: true,
  origin: 'http://127.0.0.1:4518',
  runId,
  journeyId,
  buildId: 'cc200962038bb96efab158c77c821c8322a34740',
  fixtureId: 'root-10',
  routeTemplate: '/w/:workspace/:project',
  profile: 'desktop',
  cacheCohort: 'cold',
  realm: 'page',
});

const stubTiming = () => {
  const measure = vi.fn<(name: string, options: PerformanceMeasureOptions) => void>();
  let clock = 10;
  vi.stubGlobal('location', { origin: 'http://127.0.0.1:4518' });
  vi.stubGlobal('performance', { now: () => clock++, timeOrigin: 1000, measure });
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(spanId);
  return measure;
};

afterEach(() => {
  resetPageProjectOpenPerformance();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('local project-open performance recorder', () => {
  it('should be inert without explicit local harness injection', () => {
    const measure = stubTiming();

    expect(readLocalProjectOpenPerformance()).toBeUndefined();
    createProjectOpenPerformance().begin('tree.list').finish('ok', { directoryEntries: 10 });

    expect(measure).not.toHaveBeenCalled();
  });

  it('should reject a nonloopback origin and invalid identifiers', () => {
    const measure = stubTiming();
    vi.stubGlobal('location', { origin: 'https://example.com' });
    vi.stubGlobal('__TAU_LOCAL_PROJECT_OPEN_PERFORMANCE__', {
      ...localConfig(),
      origin: 'https://example.com',
    });
    expect(readLocalProjectOpenPerformance()).toBeUndefined();

    vi.stubGlobal('location', { origin: 'http://127.0.0.1:4518' });
    vi.stubGlobal('__TAU_LOCAL_PROJECT_OPEN_PERFORMANCE__', {
      ...localConfig(),
      fixtureId: '/private/project/source.ts',
    });
    expect(readLocalProjectOpenPerformance()).toBeUndefined();
    expect(measure).not.toHaveBeenCalled();
  });

  it('should snapshot admitted values and emit only bounded aggregate detail once', () => {
    const measure = stubTiming();
    const config = { ...localConfig() };
    vi.stubGlobal('__TAU_LOCAL_PROJECT_OPEN_PERFORMANCE__', config);
    const recorder = readLocalProjectOpenPerformance();
    expect(recorder).toBeDefined();

    const span = recorder?.begin('tree.list');
    Object.assign(config, { fixtureId: '/private/project/source.ts', buildId: 'secret' });
    const counters = { directoryEntries: 10, backendReads: -1, sourcePath: '/private/project/source.ts' };
    span?.finish('ok', counters);
    span?.finish('error');

    expect(measure).toHaveBeenCalledTimes(1);
    expect(measure.mock.calls[0]?.[0]).toBe('tau.load.tree.list');
    expect(measure.mock.calls[0]?.[1]?.detail).toMatchObject({
      schemaVersion: 2,
      buildId: 'cc200962038bb96efab158c77c821c8322a34740',
      fixtureId: 'root-10',
      runId,
      journeyId,
      spanId,
      parentSpanId: null,
      phase: 'tree.list',
      start: 10,
      duration: 1,
      outcome: 'ok',
      counters: { directoryEntries: 10 },
    });
    expect(JSON.stringify(measure.mock.calls)).not.toContain('/private/project/source.ts');
  });

  it('should never let a failed timing observer affect the owning operation', () => {
    const measure = stubTiming();
    measure.mockImplementation(() => {
      throw new Error('Timing observer failed');
    });

    const span = createProjectOpenPerformance(localConfig()).begin('authority.ready');
    expect(() => {
      span.finish('ok');
    }).not.toThrow();
    expect(measure).toHaveBeenCalledTimes(1);
  });

  it('should record a span its owner timed, with a closed source and no stray detail', () => {
    const measure = stubTiming();
    const recorder = createProjectOpenPerformance(localConfig());

    recorder.record('canvas.2d', { start: 40, end: 42.5, outcome: 'ok', source: 'gizmo.face' });
    recorder.record('frame.long', { start: 50, end: 120, outcome: 'ok', counters: { blocking: 20, scripts: 3 } });
    recorder.record('viewer.gizmo', {
      start: 60,
      end: 61,
      outcome: 'ok',
      source: '/private/project/source.ts' as 'gizmo.face',
    });
    recorder.record('viewer.mount', { start: Number.NaN, end: 1, outcome: 'ok' });

    expect(measure.mock.calls.map(([name]) => name)).toEqual([
      'tau.load.canvas.2d',
      'tau.load.frame.long',
      'tau.load.viewer.gizmo',
    ]);
    expect(measure.mock.calls[0]?.[1]).toMatchObject({
      start: 40,
      end: 42.5,
      detail: { phase: 'canvas.2d', start: 40, duration: 2.5, source: 'gizmo.face', parentSpanId: null },
    });
    expect(measure.mock.calls[1]?.[1]?.detail).toMatchObject({
      source: null,
      counters: { blocking: 20, scripts: 3 },
    });
    expect(JSON.stringify(measure.mock.calls)).not.toContain('/private/project/source.ts');
  });

  /* PL5: the deferred tier's starts, so a harness can place them against the useful mark. */
  it('should measure when the viewer chunk loads and when a kernel worker starts', () => {
    const measure = stubTiming();
    const recorder = createProjectOpenPerformance(localConfig());

    recorder.record('viewer.chunk', { start: 10, end: 30, outcome: 'ok' });
    recorder.record('kernel.worker', { start: 31, end: 31, outcome: 'ok' });

    expect(measure.mock.calls.map(([name]) => name)).toEqual(['tau.load.viewer.chunk', 'tau.load.kernel.worker']);
  });

  it('should give the page one recorder, inert outside a browser page without an injection', () => {
    const measure = stubTiming();

    const inert = pageProjectOpenPerformance();
    inert.begin('composer.mount').finish('ok');
    inert.record('editor.mount', { start: 1, end: 2, outcome: 'ok' });
    vi.stubGlobal('__TAU_LOCAL_PROJECT_OPEN_PERFORMANCE__', localConfig());

    expect(pageProjectOpenPerformance()).toBe(inert);
    expect(measure).not.toHaveBeenCalled();

    resetPageProjectOpenPerformance();
    pageProjectOpenPerformance().begin('composer.mount').finish('ok');
    expect(measure.mock.calls.map(([name]) => name)).toEqual(['tau.load.composer.mount']);
  });
});

describe('deployed project-open performance recorder', () => {
  const stubDeployedPage = () => {
    const measure = stubTiming();
    vi.stubGlobal('location', { origin: 'https://taucad.dev' });
    vi.stubGlobal('document', {});
    const fetch = vi.fn();
    const sendBeacon = vi.fn();
    const send = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('navigator', { sendBeacon });
    vi.stubGlobal(
      'XMLHttpRequest',
      class {
        public open = vi.fn();
        public send = send;
      },
    );
    return { measure, network: [fetch, sendBeacon, send] };
  };

  it('should create tau.load measures on a nonloopback page without a harness injection', () => {
    const { measure } = stubDeployedPage();

    const recorder = pageProjectOpenPerformance();
    const span = recorder.begin('composer.mount');
    recorder.begin('editor.runtime', span.spanId).finish('ok');
    span.finish('ok', { fileCount: 3 });
    recorder.record('viewer.firstFrame', { start: 40, end: 52, outcome: 'ok' });

    expect(measure.mock.calls.map(([name]) => name)).toEqual([
      'tau.load.editor.runtime',
      'tau.load.composer.mount',
      'tau.load.viewer.firstFrame',
    ]);
    expect(measure.mock.calls[1]?.[1]).toMatchObject({
      start: 10,
      detail: {
        schemaVersion: 2,
        environment: 'deployed',
        realm: 'page',
        phase: 'composer.mount',
        spanId,
        parentSpanId: null,
        runId: null,
        journeyId: null,
        buildId: null,
        fixtureId: null,
        routeTemplate: null,
        routeClass: null,
        outcome: 'ok',
        counters: { fileCount: 3 },
      },
    });
  });

  /* PL6: "first input accepted" is its own mark, from navigation start to the first frame a native input can take text. */
  it('should record the first input accepted as a span from navigation start', () => {
    const { measure } = stubDeployedPage();

    pageProjectOpenPerformance().record('input.accepted', { start: 0, end: 312, outcome: 'ok' });

    expect(measure.mock.calls.map(([name]) => name)).toEqual(['tau.load.input.accepted']);
    expect(measure.mock.calls[0]?.[1]).toMatchObject({
      start: 0,
      end: 312,
      detail: { phase: 'input.accepted', start: 0, duration: 312, outcome: 'ok' },
    });
  });

  it('should send nothing over the network', async () => {
    const { network } = stubDeployedPage();

    const recorder = pageProjectOpenPerformance();
    recorder.begin('editor.mount').finish('ok');
    recorder.record('canvas.2d', { start: 1, end: 2, outcome: 'ok', source: 'gizmo.face' });
    recorder.begin('composer.mount').finish('error');
    await Promise.resolve();

    for (const send of network) {
      expect(send).not.toHaveBeenCalled();
    }
  });

  // The Mac qualification of #2120 found a deployed tab stopped measuring at its 256th measure, the eighth in-app open;
  // the timeline stays bounded, and a later open in the same tab is still measured.
  it('should keep a bounded timeline per page and still measure a later open', () => {
    const { measure } = stubDeployedPage();
    const timeline: string[] = [];
    measure.mockImplementation((name) => {
      timeline.push(name);
    });
    const clearMeasures = vi.fn((name: string) => {
      timeline.splice(0, timeline.length, ...timeline.filter((entry) => entry !== name));
    });
    vi.stubGlobal('performance', { ...performance, clearMeasures });

    const recorder = pageProjectOpenPerformance();
    let largest = 0;
    for (let index = 0; index < 1000; index++) {
      recorder.record(index % 2 === 0 ? 'canvas.2d' : 'viewer.mount', { start: index, end: index + 1, outcome: 'ok' });
      largest = Math.max(largest, timeline.length);
    }
    recorder.begin('editor.mount').finish('ok');

    expect(measure).toHaveBeenCalledTimes(1001);
    expect(largest).toBe(256);
    expect(timeline.length).toBeLessThanOrEqual(256);
    expect(timeline.at(-1)).toBe('tau.load.editor.mount');
    expect(new Set(clearMeasures.mock.calls.map(([name]) => name))).toEqual(
      new Set(['tau.load.canvas.2d', 'tau.load.viewer.mount']),
    );
  });

  it('should stay inert outside a browser page, as in server rendering', () => {
    const measure = stubTiming();
    vi.stubGlobal('location', { origin: 'https://taucad.dev' });

    pageProjectOpenPerformance().begin('composer.mount').finish('ok');
    resetPageProjectOpenPerformance();
    vi.stubGlobal('location', undefined);
    vi.stubGlobal('document', {});
    pageProjectOpenPerformance().begin('composer.mount').finish('ok');

    expect(measure).not.toHaveBeenCalled();
  });

  it('should leave the harness-only reader and an explicit recorder unchanged on a deployed page', () => {
    const { measure } = stubDeployedPage();

    expect(readLocalProjectOpenPerformance()).toBeUndefined();
    createProjectOpenPerformance().begin('tree.list').finish('ok');

    expect(measure).not.toHaveBeenCalled();
  });
});

describe('route class (RR7)', () => {
  afterEach(() => {
    setProjectOpenRouteClassReader(undefined);
    resetPageProjectOpenPerformance();
    vi.unstubAllGlobals();
  });

  it('should tag each measure with the route class the page shows when it is written', () => {
    const measure = vi.fn<(name: string, options: PerformanceMeasureOptions) => void>();
    vi.stubGlobal('location', { origin: 'https://taucad.dev' });
    vi.stubGlobal('document', {});
    vi.stubGlobal('performance', { now: () => 1, timeOrigin: 1000, measure, clearMeasures: () => undefined });
    let routeClass: string | undefined = 'project';
    setProjectOpenRouteClassReader(() => routeClass);

    const recorder = pageProjectOpenPerformance();
    recorder.record('viewer.firstFrame', { start: 1, end: 2, outcome: 'ok' });
    routeClass = undefined;
    recorder.record('viewer.firstFrame', { start: 3, end: 4, outcome: 'ok' });

    expect(measure.mock.calls.map(([, options]) => (options.detail as { routeClass: unknown }).routeClass)).toEqual([
      'project',
      null,
    ]);
  });
});

describe('open marks (STO-25 E0)', () => {
  afterEach(() => {
    performance.clearMeasures();
    resetPageProjectOpenPerformance();
    vi.unstubAllGlobals();
  });

  const measured = (name: string, [start, end]: readonly [number, number], outcome = 'ok') => ({
    name,
    startTime: start,
    duration: end - start,
    detail: { outcome },
  });

  it('should define the first view as the later of composer usable and canvas, unknown until both are reached', () => {
    expect(firstViewOf({})).toBeUndefined();
    expect(firstViewOf({ composerUsable: 900 })).toBeUndefined();
    expect(firstViewOf({ canvas: 700 })).toBeUndefined();
    expect(firstViewOf({ composerUsable: 900, canvas: 700 })).toBe(900);
    expect(firstViewOf({ composerUsable: 900, canvas: 1300 })).toBe(1300);
  });

  it('should keep the first ok measure of each mark that ends at or after the open started', () => {
    let marks = {};
    marks = foldProjectOpenMark(marks, measured('tau.load.canvas.presented', [10, 50]), 100);
    marks = foldProjectOpenMark(marks, measured('tau.load.canvas.presented', [120, 400], 'cancelled'), 100);
    marks = foldProjectOpenMark(marks, measured('tau.load.composer.usable', [100, 600]), 100);
    marks = foldProjectOpenMark(marks, measured('tau.load.canvas.presented', [300, 800]), 100);
    marks = foldProjectOpenMark(marks, measured('tau.load.canvas.presented', [900, 1000]), 100);
    marks = foldProjectOpenMark(marks, measured('tau.load.composer.mount', [100, 200]), 100);
    marks = foldProjectOpenMark(marks, measured('tau.load.model.rendered', [100, 2100]), 100);

    expect(marks).toEqual({ composerUsable: 600, canvas: 800, modelRendered: 2100 });
  });

  /* A, then B before A's model draws: A's tree stays mounted under B's loader, and A's mesh draws after B's start. */
  it('should not take a model rendered measured from an earlier open start', () => {
    let marks = {};
    marks = foldProjectOpenMark(marks, measured('tau.load.model.rendered', [40, 2100]), 100);
    expect(marks).toEqual({});
    marks = foldProjectOpenMark(marks, measured('tau.load.model.rendered', [100, 2400]), 100);
    expect(marks).toEqual({ modelRendered: 2400 });
  });

  it('should report the first view and the model rendered once each, from the open start, and write first.view', async () => {
    vi.stubGlobal('location', { origin: 'https://taucad.dev' });
    vi.stubGlobal('document', {});
    /* A whole millisecond, so the measures' starts and ends subtract exactly. */
    const openStart = Math.floor(performance.now());
    const firstViews: number[] = [];
    const models: number[] = [];
    const reached = Promise.withResolvers<void>();
    const stop = observeProjectOpenMarks(openStart, {
      firstView: (milliseconds) => firstViews.push(milliseconds),
      modelRendered: (milliseconds) => {
        models.push(milliseconds);
        reached.resolve();
      },
    });
    const recorder = pageProjectOpenPerformance();
    recorder.record('composer.usable', { start: openStart, end: openStart + 40, outcome: 'ok' });
    recorder.record('canvas.presented', { start: openStart + 10, end: openStart + 70, outcome: 'ok' });
    recorder.record('composer.usable', { start: openStart, end: openStart + 90, outcome: 'ok' });
    recorder.record('model.rendered', { start: openStart, end: openStart + 120, outcome: 'ok' });
    await reached.promise;
    stop();

    expect(firstViews).toEqual([70]);
    expect(models).toEqual([120]);
    const [firstView] = performance.getEntriesByName('tau.load.first.view', 'measure');
    expect(firstView?.startTime).toBe(openStart);
    expect(firstView?.duration).toBe(70);
  });
});
