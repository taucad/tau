import { useContext, useLayoutEffect, useRef } from 'react';
import { pageProjectOpenPerformance } from '@taucad/ui-core/lib/project-open-performance';
import { openWaitContext } from '#hooks/use-wait-start.js';

/**
 * Measure an open mark (STO-25 E0, `projectOpenMarkPhases`) once per project open, at the commit in which its fact
 * first holds: `tau.load.<phase>` from the open's start (the click, or navigation start) to that commit. A fact that
 * holds outside a project open (no workspace frame above) measures nothing. No timer: the mark is the fact's commit.
 *
 * @param phase - The mark the fact makes.
 * @param isReached - Whether the fact holds in this render.
 * @public
 */
export function useProjectOpenMark(phase: 'composer.usable' | 'model.rendered', isReached: boolean): void {
  const startedAt = useContext(openWaitContext)?.startedAt;
  /* The open this mount measured, so a later open in the same mount is measured again. */
  const measuredOpen = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!isReached || startedAt === undefined || measuredOpen.current === startedAt) {
      return;
    }
    measuredOpen.current = startedAt;
    pageProjectOpenPerformance().record(phase, { start: startedAt, end: performance.now(), outcome: 'ok' });
  }, [isReached, phase, startedAt]);
}
