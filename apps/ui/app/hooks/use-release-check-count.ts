import { useEffect } from 'react';
import type { ActorRefFrom } from 'xstate';
import type { TracedArtifact } from '@taucad/brep-table-core';
import type { cadMachine } from '#machines/cad.machine.js';
import type { ParameterLane, TableComparison } from '#machines/parameter-lane.js';
import { isFeatureEnabled } from '#flags/feature-flags.js';
import { whenPageIdle } from '#offline/page-idle.js';
import { recordReleaseCheck } from '#telemetry/release-check-telemetry.js';

type Unit = ActorRefFrom<typeof cadMachine>;

/**
 * The slowest step each counted unit has drawn since its last comparison, in milliseconds. A step of a drag that was
 * then cancelled counts too: it was as slow, and has no comparison of its own.
 */
const slowestSteps = new WeakMap<Unit, { slowest: number | undefined }>();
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
  const steps = slowestSteps.get(unit);
  if (steps === undefined) {
    send();
    return;
  }
  const started = performance.now();
  send();
  const milliseconds = performance.now() - started;
  if (unit.getSnapshot().context.parameterLane.step?.lane === 'program') {
    steps.slowest = Math.max(steps.slowest ?? 0, milliseconds);
  }
};

/**
 * Count a unit's release checks. It only looks at the lane: a comparison has ended when the lane holds it no more, and
 * what it found is then the lane's `check`, a new one each time. One that could not be made leaves the check before it.
 * The event itself waits for the page to be idle, so no frame of the next drag pays for it.
 *
 * @param unit - The unit.
 * @returns Stops counting.
 */
export const watchReleaseChecks = (unit: Unit): (() => void) => {
  let lane: ParameterLane | undefined;
  const look = ({ context }: Readonly<{ context: Readonly<{ parameterLane: ParameterLane }> }>): void => {
    const before = lane;
    lane = context.parameterLane;
    // A drag step changes neither, so it ends here.
    if (lane.program !== undefined && lane.program !== before?.program) {
      programs.set(lane.program.content, lane.program.artifact);
    }
    if (before === undefined || lane.comparisons === before.comparisons) {
      return;
    }
    for (const comparison of before.comparisons) {
      if (lane.comparisons.includes(comparison) || counted.has(comparison)) {
        continue;
      }
      counted.add(comparison);
      const check = lane.check === before.check ? undefined : lane.check;
      const program = programs.get(comparison.previous);
      const steps = slowestSteps.get(unit);
      const slowestStep = steps?.slowest;
      if (steps !== undefined) {
        steps.slowest = undefined;
      }
      whenPageIdle(() => {
        // The flag may have been turned off since.
        if (!isFeatureEnabled('parameterLane')) {
          return;
        }
        recordReleaseCheck({
          ...(check === undefined ? {} : { check }),
          ...(program === undefined ? {} : { program }),
          ...(slowestStep === undefined ? {} : { slowestStep }),
        });
      });
    }
  };
  if (!slowestSteps.has(unit)) {
    slowestSteps.set(unit, { slowest: undefined });
  }
  look(unit.getSnapshot());
  const subscription = unit.subscribe(look);
  return () => {
    subscription.unsubscribe();
  };
};

/**
 * Count the release checks of a pane's unit while the pane is open.
 *
 * @param unit - The unit, or `undefined` to count nothing: the `parameterLane` flag is off, or the unit is closed.
 */
export function useReleaseCheckCount(unit: Unit | undefined): void {
  useEffect(() => (unit === undefined ? undefined : watchReleaseChecks(unit)), [unit]);
}
