import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import type { TracedArtifact } from '@taucad/brep-table-core';
import type { TableCheck } from '@taucad/brep-lift-core/check';
import type { cadMachine } from '#machines/cad.machine.js';
import { answerComparison, emptyParameterLane, withoutTables } from '#machines/parameter-lane.js';
import type { ParameterLane, TableComparison } from '#machines/parameter-lane.js';
import { timeProgramStep, useReleaseCheckCount } from '#hooks/use-release-check-count.js';

const record = vi.hoisted(() => vi.fn<(record: unknown) => void>());
vi.mock(import('#telemetry/release-check-telemetry.js'), () => ({ recordReleaseCheck: record }));
const flags = vi.hoisted(() => ({ isOn: true }));
vi.mock(import('#flags/feature-flags.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  isFeatureEnabled: () => flags.isOn,
}));
const idle = vi.hoisted((): { callbacks: Array<() => void> } => ({ callbacks: [] }));
vi.mock(import('#offline/page-idle.js'), () => ({
  whenPageIdle(callback) {
    idle.callbacks.push(callback);
    return () => undefined;
  },
}));

const runIdle = (): void => {
  for (const callback of idle.callbacks.splice(0)) {
    callback();
  }
};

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

/** A unit whose lane the test moves with the lane's own functions. */
function createUnit(initial: Partial<ParameterLane> = {}) {
  let lane: ParameterLane = { ...emptyParameterLane, ...initial };
  const listeners = new Set<(snapshot: SnapshotFrom<typeof cadMachine>) => void>();
  const snapshot = (): SnapshotFrom<typeof cadMachine> => {
    const current = mock<SnapshotFrom<typeof cadMachine>>();
    current.context = mock<typeof current.context>();
    current.context.parameterLane = lane;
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
  return { unit, move, listeners };
}

describe('useReleaseCheckCount', () => {
  beforeEach(() => {
    record.mockClear();
    flags.isOn = true;
    idle.callbacks.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should count each comparison once, with the program it was of, for any number of panes and only when idle', () => {
    const program = programOf();
    const { unit, move } = createUnit({ program });
    renderHook(() => {
      useReleaseCheckCount(unit);
    });
    renderHook(() => {
      useReleaseCheckCount(unit);
    });
    const comparison = comparisonOf(program);
    // The next build's own program is in hand before the comparison has ended.
    move((lane) => ({ ...lane, program: programOf(), comparisons: [comparison] }));
    const check = checkOf('agrees');
    move((lane) => answerComparison(lane, comparison, check));
    expect(record).not.toHaveBeenCalled();
    runIdle();
    expect(record).toHaveBeenCalledExactlyOnceWith({ check, program: program.artifact });
  });

  it('should say of a comparison that could not be made that it has no check, not the check before it', () => {
    const program = programOf();
    const comparisons = [comparisonOf(program), comparisonOf(program)] as const;
    const { unit, move } = createUnit({ program, comparisons });
    renderHook(() => {
      useReleaseCheckCount(unit);
    });
    const check = checkOf('differs');
    move((lane) => answerComparison(lane, comparisons[0], check));
    move((lane) => answerComparison(lane, comparisons[1], undefined));
    runIdle();
    expect(record.mock.calls).toEqual([[{ check, program: program.artifact }], [{ program: program.artifact }]]);
  });

  it('should count no comparison that a closed document leaves behind until it has ended', () => {
    const program = programOf();
    const comparison = comparisonOf(program);
    const { unit, move } = createUnit({ program, check: checkOf('agrees'), comparisons: [comparison] });
    renderHook(() => {
      useReleaseCheckCount(unit);
    });
    move(withoutTables);
    runIdle();
    expect(record).not.toHaveBeenCalled();
    const check = checkOf('no-claim');
    move((lane) => answerComparison(lane, comparison, check));
    runIdle();
    expect(record).toHaveBeenCalledExactlyOnceWith({ check, program: program.artifact });
  });

  it('should give a comparison the slowest step a program drew since the one before', () => {
    const program = programOf();
    const comparisons = [comparisonOf(program), comparisonOf(program)] as const;
    const { unit, move } = createUnit({ program, comparisons, step: { lane: 'program' } });
    vi.useFakeTimers({ toFake: ['performance'] });
    const step = (milliseconds: number): void => {
      const send = vi.fn(() => {
        vi.advanceTimersByTime(milliseconds);
      });
      timeProgramStep(unit, send);
      expect(send).toHaveBeenCalledOnce();
    };
    step(99);
    renderHook(() => {
      useReleaseCheckCount(unit);
    });
    for (const milliseconds of [3, 7, 2]) {
      step(milliseconds);
    }
    move((lane) => ({ ...lane, step: { lane: 'kernel', causes: [] } }));
    step(50);
    move((lane) => answerComparison(lane, comparisons[0], checkOf('agrees')));
    move((lane) => answerComparison(lane, comparisons[1], checkOf('agrees')));
    runIdle();
    expect(record.mock.calls.map(([sent]) => (sent as { slowestStep?: number }).slowestStep)).toEqual([7, undefined]);
  });

  it('should send nothing of a comparison once the flag is off, also one that ended before', () => {
    const program = programOf();
    const comparison = comparisonOf(program);
    const { unit, move } = createUnit({ program, comparisons: [comparison] });
    renderHook(() => {
      useReleaseCheckCount(unit);
    });
    move((lane) => answerComparison(lane, comparison, checkOf('differs')));
    flags.isOn = false;
    runIdle();
    expect(record).not.toHaveBeenCalled();
  });

  it('should observe no unit while the flag is off, and none once the pane has closed', () => {
    const { unit, listeners } = createUnit();
    const pane = renderHook(
      ({ isOn }) => {
        useReleaseCheckCount(isOn ? unit : undefined);
      },
      { initialProps: { isOn: false } },
    );
    expect(unit.subscribe).not.toHaveBeenCalled();
    pane.rerender({ isOn: true });
    expect(listeners.size).toBe(1);
    pane.unmount();
    expect(listeners.size).toBe(0);
  });
});
