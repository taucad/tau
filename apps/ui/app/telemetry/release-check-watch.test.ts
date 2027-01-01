import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import type { TracedArtifact } from '@taucad/brep-table-core';
import type { Evaluation } from '@taucad/runtime';
import type { TableCheck } from '@taucad/brep-lift-core/check';
import type { cadMachine } from '#machines/cad.machine.js';
import { answerComparison, emptyParameterLane, withoutTables } from '#machines/parameter-lane.js';
import type { ParameterLane, ShownTable, TableComparison } from '#machines/parameter-lane.js';
import { useReleaseCheckCount } from '#hooks/use-release-check-count.js';
import type { recordReleaseCheck, ReleaseCheckRecord } from '#telemetry/release-check-telemetry.js';
import { timeProgramStep, watchReleaseChecks } from '#telemetry/release-check-watch.js';

const record = vi.hoisted(() => vi.fn<typeof recordReleaseCheck>());
vi.mock(import('#telemetry/release-check-telemetry.js'), () => ({ recordReleaseCheck: record }));

const idle: Array<() => void> = [];
const runIdle = (): void => {
  for (const callback of idle.splice(0)) {
    callback();
  }
};
const analytics = { capture: vi.fn<(event: string) => void>() };
let isWanted = true;
const sink = { analytics, isWanted: () => isWanted };
/** What was recorded, without the client it went to. */
const recorded = (): ReleaseCheckRecord[] => record.mock.calls.map(([, sent]) => sent);

type Program = NonNullable<ParameterLane['program']>;

const programOf = (source = 'source'): Program => ({
  content: new Uint8Array([1]),
  artifact: mock<TracedArtifact>(),
  values: {},
  source,
  build: 'build',
});
const comparisonOf = ({ content, source }: Program): TableComparison => ({
  previous: content,
  arrived: new Uint8Array([2]),
  changed: {},
  source,
  build: 'next',
});
const checkOf = (outcome: TableCheck['outcome']): TableCheck => ({
  outcome,
  relisted: false,
  structure: 'structure',
  demoted: [],
  maxError: 0,
});

type Context = SnapshotFrom<typeof cadMachine>['context'];
/** What the count reads of a unit beside its lane. */
type Build = Pick<Context, 'parameterRender' | 'preview' | 'evaluation'>;

/** A unit whose lane the test moves with the lane's own functions. */
function createUnit(initial: Partial<ParameterLane> = {}) {
  let lane: ParameterLane = { ...emptyParameterLane, ...initial };
  let build: Build = { parameterRender: undefined, preview: undefined, evaluation: undefined };
  const listeners = new Set<(snapshot: SnapshotFrom<typeof cadMachine>) => void>();
  const snapshot = (): SnapshotFrom<typeof cadMachine> => {
    const current = mock<SnapshotFrom<typeof cadMachine>>();
    current.context = Object.assign(mock<Context>(), build, { parameterLane: lane });
    return current;
  };
  const unit = mock<ActorRefFrom<typeof cadMachine>>();
  unit.getSnapshot.mockImplementation(snapshot);
  unit.subscribe.mockImplementation((listener) => {
    const notify = listener as (snapshot: SnapshotFrom<typeof cadMachine>) => void;
    listeners.add(notify);
    return { unsubscribe: () => listeners.delete(notify) };
  });
  const move = (change: (current: ParameterLane) => ParameterLane): void => {
    lane = change(lane);
    for (const listener of listeners) {
      listener(snapshot());
    }
  };
  /** The commit of a value, which finds a drag still drawn or not, and the build it leads to. */
  const commit = (source: 'drag' | 'typed'): void => {
    const steps: Array<Partial<Build>> = [
      { parameterRender: source === 'drag' ? { kind: 'scrub', parameters: {} } : undefined },
      { parameterRender: { kind: 'commit', stage: {} } },
      { evaluation: mock<Evaluation>({ id: crypto.randomUUID() as Evaluation['id'], transient: false }) },
    ];
    for (const step of steps) {
      build = { ...build, ...step };
      move((current) => ({ ...current }));
    }
  };
  return { unit, move, commit, listeners };
}

describe('watchReleaseChecks', () => {
  beforeEach(() => {
    record.mockClear();
    isWanted = true;
    idle.length = 0;
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => idle.push(callback));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('should count each comparison once, with the program it was of, for any number of panes and only when idle', () => {
    const program = programOf();
    const { unit, move } = createUnit({ program });
    watchReleaseChecks(unit, sink);
    watchReleaseChecks(unit, sink);
    const comparison = comparisonOf(program);
    // The next build's own program is in hand before the comparison has ended.
    move((lane) => ({ ...lane, program: programOf(), comparisons: [comparison] }));
    const check = checkOf('agrees');
    move((lane) => answerComparison(lane, comparison, check));
    expect(record).not.toHaveBeenCalled();
    runIdle();
    expect(record).toHaveBeenCalledExactlyOnceWith(analytics, {
      source: 'typed',
      check,
      hasOtherFaces: false,
      program: program.artifact,
    });
  });

  it('should say of a comparison that could not be made that it has no check, not the check before it', () => {
    const program = programOf();
    const comparisons = [comparisonOf(program), comparisonOf(program)] as const;
    const { unit, move } = createUnit({ program, comparisons });
    watchReleaseChecks(unit, sink);
    const check = checkOf('differs');
    move((lane) => answerComparison(lane, comparisons[0], check));
    move((lane) => answerComparison(lane, comparisons[1], undefined));
    runIdle();
    expect(recorded()).toEqual([
      { source: 'typed', check, hasOtherFaces: false, program: program.artifact },
      { source: 'typed', program: program.artifact },
    ]);
  });

  it('should count no comparison that a closed document leaves behind until it has ended', () => {
    const program = programOf();
    const comparison = comparisonOf(program);
    const { unit, move } = createUnit({ program, check: checkOf('agrees'), comparisons: [comparison] });
    watchReleaseChecks(unit, sink);
    move(withoutTables);
    runIdle();
    expect(record).not.toHaveBeenCalled();
    const check = checkOf('no-claim');
    move((lane) => answerComparison(lane, comparison, check));
    runIdle();
    expect(record).toHaveBeenCalledExactlyOnceWith(analytics, {
      source: 'typed',
      check,
      hasOtherFaces: false,
      program: program.artifact,
    });
  });

  /** A unit with a program on screen, whose steps take as long as the test says. */
  const createTimedUnit = () => {
    const program = programOf();
    const counted = createUnit({ program, step: { lane: 'program' } });
    vi.useFakeTimers({ toFake: ['performance'] });
    const step = (milliseconds: number): void => {
      const send = vi.fn(() => {
        vi.advanceTimersByTime(milliseconds);
      });
      timeProgramStep(counted.unit, send);
      expect(send).toHaveBeenCalledOnce();
    };
    /** A commit, its table, and what its comparison found. */
    const release = (source: 'drag' | 'typed'): void => {
      counted.commit(source);
      const comparison = comparisonOf(program);
      counted.move((lane) => ({ ...lane, comparisons: [comparison] }));
      counted.move((lane) => answerComparison(lane, comparison, checkOf('agrees')));
      runIdle();
    };
    return { ...counted, step, release };
  };

  it('should give a drag the slowest step a program drew since the one before, and a typed value none', () => {
    const { unit, move, step, release } = createTimedUnit();
    step(99);
    watchReleaseChecks(unit, sink);
    // The second pane is told of the same builds, and takes none of them for another.
    watchReleaseChecks(unit, sink);
    for (const milliseconds of [3, 7, 2]) {
      step(milliseconds);
    }
    move((lane) => ({ ...lane, step: { lane: 'kernel', causes: [] } }));
    step(50);
    // The drag was cancelled; its steps are the next drag's, not the typed value's.
    release('typed');
    release('drag');
    release('drag');
    expect(recorded()).toMatchObject([{ source: 'typed' }, { source: 'drag', slowestStep: 7 }, { source: 'drag' }]);
    expect(recorded().map((sent) => 'slowestStep' in sent)).toEqual([false, true, false]);
    expect(recorded().some((sent) => 'slowestWarmStep' in sent)).toBe(false);
  });

  it('should tell the slowest step after the first 30 of a model from the slowest of all', () => {
    const { unit, step, release } = createTimedUnit();
    watchReleaseChecks(unit, sink);
    step(40);
    for (let index = 1; index < 30; index++) {
      step(5);
    }
    release('drag');
    step(9);
    step(6);
    release('drag');
    expect(recorded()).toMatchObject([{ slowestStep: 40 }, { slowestStep: 9, slowestWarmStep: 9 }]);
    expect(recorded()[0]).not.toHaveProperty('slowestWarmStep');
  });

  it('should tell a table with other faces from one of the same structure', () => {
    const program = programOf();
    const { unit, move } = createUnit({ program });
    watchReleaseChecks(unit, sink);
    for (const structure of ['structure', 'another']) {
      const comparison = comparisonOf(program);
      const table = mock<ShownTable['table']>({ header: { structure } });
      const shown = Object.assign(mock<ShownTable>(), { content: comparison.arrived, table });
      move((lane) => ({
        ...lane,
        shown: { pane: shown },
        comparisons: [comparison],
      }));
      move((lane) => answerComparison(lane, comparison, checkOf('differs')));
    }
    runIdle();
    expect(recorded()).toMatchObject([{ hasOtherFaces: false }, { hasOtherFaces: true }]);
  });

  it('should send nothing of a comparison once the flag is off, also one that ended before', () => {
    const program = programOf();
    const comparison = comparisonOf(program);
    const { unit, move } = createUnit({ program, comparisons: [comparison] });
    watchReleaseChecks(unit, sink);
    move((lane) => answerComparison(lane, comparison, checkOf('differs')));
    isWanted = false;
    runIdle();
    expect(record).not.toHaveBeenCalled();
  });
});

describe('useReleaseCheckCount', () => {
  it('should observe no unit while the flag is off, and none once the pane has closed', async () => {
    const { unit, listeners } = createUnit();
    const pane = renderHook(
      ({ isOn }) => {
        useReleaseCheckCount(isOn ? unit : undefined);
      },
      { initialProps: { isOn: false } },
    );
    expect(unit.subscribe).not.toHaveBeenCalled();
    pane.rerender({ isOn: true });
    await waitFor(() => {
      expect(listeners.size).toBe(1);
    });
    pane.unmount();
    expect(listeners.size).toBe(0);
  });
});
