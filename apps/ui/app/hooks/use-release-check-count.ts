import { useEffect } from 'react';
import type { ActorRefFrom } from 'xstate';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { isFeatureEnabled } from '#flags/feature-flags.js';
import { useAnalytics } from '#hooks/use-analytics.js';
import type { cadMachine } from '#machines/cad.machine.js';

/**
 * Count the release checks of a pane's unit while the pane is open. The counting code loads with the first unit.
 *
 * @param unit - The unit, or `undefined` to count nothing: the `parameterLane` flag is off, or the unit is closed.
 */
export function useReleaseCheckCount(unit: ActorRefFrom<typeof cadMachine> | undefined): void {
  const analytics = useAnalytics();
  useEffect(() => {
    if (unit === undefined) {
      return undefined;
    }
    let isOpen = true;
    let stop: (() => void) | undefined;
    const start = async (): Promise<void> => {
      try {
        const { watchReleaseChecks } = await loadCode(async () => import('#telemetry/release-check-watch.js'), {
          optional: true,
        });
        if (isOpen) {
          // The flag may be turned off between a check and its event.
          stop = watchReleaseChecks(unit, { analytics, isWanted: () => isFeatureEnabled('parameterLane') });
        }
      } catch {
        // Optional analytics never break a view.
      }
    };
    // async-iife: bootstrap — React effects cannot await the import; `isOpen` owns its lifecycle.
    void start();
    return () => {
      isOpen = false;
      stop?.();
    };
  }, [analytics, unit]);
}
