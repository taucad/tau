/**
 * Counts the release checks of the units whose panes ask for it, by watching their lanes from outside. Its code loads
 * only while the `parameterLane` flag is on, so a page without the flag fetches none of it.
 *
 * @module
 */
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import type { TracedArtifact } from '@taucad/brep-table-core';
import type { cadMachine } from '#machines/cad.machine.js';
import type { ParameterLane, TableComparison } from '#machines/parameter-lane.js';
import type { Analytics } from '#hooks/use-analytics.js';
import { recordReleaseCheck } from '#telemetry/release-check-telemetry.js';
import type { ReleaseCheckSource } from '#telemetry/release-check-telemetry.js';

type Unit = ActorRefFrom<typeof cadMachine>;

type Context = SnapshotFrom<typeof cadMachine>['context'];

/** How many steps of a model are not held against it: the browser still compiles the code that draws them. */
const warmUpSteps = 30;

/** What is kept of a unit's state to know a commit and a build by. Not its tables, which are large. */
type Seen = Readonly<{
  render: Context['parameterRender'];
  evaluationId: string | undefined;
  /** Whether it draws a drag that has not been released, by the kernel or by the program. */
  isDragged: boolean;
}>;

/** What is known of a counted unit, for all of its panes. */
type UnitCount = {
  /** The unit as its panes last saw it: each of them is told of every change. */
  seen: Seen;
  /** How many steps its programs have drawn. */
  steps: number;
  /**
   * The slowest step since the last drag counted, in milliseconds, and the slowest that was no warm-up. A step of a drag
   * that was then cancelled counts for the next one: it was as slow, and has no comparison of its own.
   */
  slowest: number | undefined;
  slowestWarm: number | undefined;
  /** What the commit was whose build has yet to come. */
  committed: ReleaseCheckSource | undefined;
  /** What led to the build in hand. */
  source: ReleaseCheckSource;
};
const counts = new WeakMap<Unit, UnitCount>();
/** What led to each comparison's build, and the structure of its table, kept from when the lane first held it. */
const origins = new WeakMap<TableComparison, Readonly<{ source: ReleaseCheckSource; structure: string | undefined }>>();
/** Comparisons already counted: every pane of a unit sees each of them end. */
const counted = new WeakSet<TableComparison>();
/** The programs seen on screen, by their content. A comparison names its program so, and the next one is in hand by then. */
const programs = new WeakMap<Uint8Array<ArrayBuffer>, TracedArtifact>();

/**
 * Send a drag sample, and keep how long the slowest step that a program drew took: from the sample to the words in every
 * pane, which are written within the send. It costs two readings of the clock, and none for a unit that is not counted. A
 * step that is the kernel's or an estimate is not kept.
 *
 * @param unit - The unit.
 * @param send - Sends the sample.
 */
export const timeProgramStep = (unit: Unit, send: () => void): void => {
  const count = counts.get(unit);
  if (count === undefined) {
    send();
    return;
  }
  const started = performance.now();
  send();
  const milliseconds = performance.now() - started;
  if (unit.getSnapshot().context.parameterLane.step?.lane === 'program') {
    count.steps += 1;
    count.slowest = Math.max(count.slowest ?? 0, milliseconds);
    if (count.steps > warmUpSteps) {
      count.slowestWarm = Math.max(count.slowestWarm ?? 0, milliseconds);
    }
  }
};

/** Where the count goes, and whether it is still wanted when the page comes to send it. */
export type ReleaseCheckSink = Readonly<{ analytics: Analytics; isWanted: () => boolean }>;

/** Run the callback once the page is idle, and within ten seconds in any case. */
const whenIdle = (callback: () => void): void => {
  if ('requestIdleCallback' in globalThis) {
    requestIdleCallback(callback, { timeout: 10_000 });
  } else {
    // Safari before 18.4: long enough after a release for the drag to be over.
    setTimeout(callback, 2000);
  }
};

const seenOf = ({ parameterRender, evaluation, preview }: Context): Seen => ({
  render: parameterRender,
  evaluationId: evaluation?.id,
  isDragged:
    parameterRender?.kind === 'scrub' || (preview !== undefined && 'content' in preview && preview.isReleased !== true),
});

/**
 * Keep what led to the build in hand. A commit that ends a drag finds the drag still drawn; the next build that is no
 * drag sample's is the commit's. A build without a commit, as after another tab's edit, is no drag's.
 */
const followBuild = (count: UnitCount, context: Context): void => {
  const before = count.seen;
  count.seen = seenOf(context);
  if (count.seen.render !== before.render && count.seen.render?.kind === 'commit') {
    count.committed = before.isDragged ? 'drag' : 'typed';
  }
  if (context.evaluation?.transient === false && count.seen.evaluationId !== before.evaluationId) {
    count.source = count.committed ?? 'typed';
    count.committed = undefined;
  }
};

/** Keep what led to the comparisons the lane now holds, and the structure of the tables, which are on screen. */
const keepOrigins = ({ comparisons, shown }: ParameterLane, source: ReleaseCheckSource): void => {
  for (const comparison of comparisons) {
    if (!origins.has(comparison)) {
      const arrived = Object.values(shown).find(({ content }) => content === comparison.arrived);
      origins.set(comparison, { source, structure: arrived?.table.header.structure });
    }
  }
};

/**
 * Count a unit's release checks. It only looks at the lane: a comparison has ended when the lane holds it no more, and
 * what it found is then the lane's `check`, a new one each time. One that could not be made leaves the check before it.
 * The event itself waits for the page to be idle, so no frame of the next drag pays for it.
 *
 * @param unit - The unit.
 * @param sink - Where the count goes.
 * @returns Stops counting.
 */
export const watchReleaseChecks = (unit: Unit, { analytics, isWanted }: ReleaseCheckSink): (() => void) => {
  const count: UnitCount = counts.get(unit) ?? {
    seen: seenOf(unit.getSnapshot().context),
    steps: 0,
    slowest: undefined,
    slowestWarm: undefined,
    committed: undefined,
    source: 'typed',
  };
  counts.set(unit, count);
  let lane: ParameterLane | undefined;
  /** Send what was found of a comparison that has ended, once the page is idle. */
  const send = (comparison: TableComparison, check: ParameterLane['check']): void => {
    const program = programs.get(comparison.previous);
    const { source, structure } = origins.get(comparison) ?? { source: 'typed', structure: undefined };
    const { slowest, slowestWarm } = count;
    if (source === 'drag') {
      count.slowest = undefined;
      count.slowestWarm = undefined;
    }
    whenIdle(() => {
      if (!isWanted()) {
        return;
      }
      recordReleaseCheck(analytics, {
        source,
        ...(check === undefined
          ? {}
          : { check, hasOtherFaces: structure !== undefined && structure !== check.structure }),
        ...(program === undefined ? {} : { program }),
        ...(source === 'typed' || slowest === undefined ? {} : { slowestStep: slowest }),
        ...(source === 'typed' || slowestWarm === undefined ? {} : { slowestWarmStep: slowestWarm }),
      });
    });
  };
  const look = ({ context }: Readonly<{ context: Context }>): void => {
    const before = lane;
    lane = context.parameterLane;
    followBuild(count, context);
    // A drag step changes neither, so it ends here.
    if (lane.program !== undefined && lane.program !== before?.program) {
      programs.set(lane.program.content, lane.program.artifact);
    }
    if (lane.comparisons === before?.comparisons) {
      return;
    }
    keepOrigins(lane, count.source);
    for (const comparison of before?.comparisons ?? []) {
      if (!lane.comparisons.includes(comparison) && !counted.has(comparison)) {
        counted.add(comparison);
        send(comparison, lane.check === before?.check ? undefined : lane.check);
      }
    }
  };
  look(unit.getSnapshot());
  const subscription = unit.subscribe(look);
  return () => {
    subscription.unsubscribe();
  };
};
