import { useSelector } from '@xstate/react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { isCodeLoadFailure, readCodeLoadFailureOutcome } from '@taucad/ui-core/lib/code-loading';
import { codeNotOnDeviceCopy, offlineRetryLabel } from '#lib/offline-copy.js';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';
import { useProject } from '#hooks/use-project.js';
import { useCad, useCadSelector } from '#hooks/use-cad.js';
import { ZooUpgradeBanner } from '#cloud/zoo-upgrade-banner.js';
import { selectCadFailureIssues, selectCadLoadingPhase } from '#machines/cad.machine.js';

/**
 * What a settled build leaves in `ViewerStage`'s status slot, beside the running wait's pill (`ViewerWaitStatus`):
 * Reload when the runtime's own code did not load, or the Zoo upgrade banner when the failure calls for it. "Build
 * failed" and the issue counts stay in the bar's status segment. Nothing while a build runs, or when the project itself
 * could not load.
 */
export function ChatViewerStatus(): React.ReactNode {
  const { projectRef } = useProject();
  const isBuilding = useCadSelector(selectCadLoadingPhase, undefined) !== undefined;
  const isProjectFailed = useSelector(projectRef, (state) => state.value === 'error');
  const failureIssues = useCadSelector(selectCadFailureIssues, undefined);
  if (isProjectFailed || isBuilding) {
    return null;
  }
  return <ViewerBuildOutcome failureMessage={failureIssues?.find((issue) => issue.severity === 'error')?.message} />;
}

/**
 * What the slot shows once the build settles: Reload when the runtime's own code did not load, else the Zoo upgrade
 * banner when the failure calls for it.
 */
function ViewerBuildOutcome({ failureMessage }: { readonly failureMessage: string | undefined }): React.ReactNode {
  const cadRef = useCad();
  const isOnline = useNetworkConnectivity();
  /* FP10 (PL7 staging verification 2026-11-21, row 5): the runtime's own code did not load and the unit has replaced
   * its worker as often as the page allows. This page can never load that code again, so the slot offers Reload, in
   * every viewer profile, never a retry in place and never only the closed channel the transport saw. */
  if (failureMessage !== undefined && isCodeLoadFailure(new Error(failureMessage))) {
    // Offline a reload fetches nothing new: say so, and Try again waits for the network (WP4; decided at render, O4).
    const isOffline = readCodeLoadFailureOutcome(new Error(failureMessage), isOnline) === 'offline';
    return (
      <section
        aria-label='Model viewer unavailable'
        className='m-auto flex max-w-xl flex-wrap items-center gap-2 rounded-md border bg-background/90 p-2 text-sm shadow-sm backdrop-blur-sm'
      >
        <p className='min-w-48 flex-1 text-muted-foreground'>
          {isOffline
            ? codeNotOnDeviceCopy.join('. ')
            : 'Part of Tau did not finish loading, so the model cannot render. Reload the page to continue.'}
        </p>
        <Button
          size='sm'
          glyph='sm'
          variant='outline'
          disabled={isOffline}
          onClick={() => {
            globalThis.location.reload();
          }}
        >
          <RefreshCw aria-hidden />
          {isOffline ? offlineRetryLabel : 'Reload'}
        </Button>
      </section>
    );
  }
  return (
    <ZooUpgradeBanner
      message={failureMessage}
      onRetry={() => {
        cadRef?.send({ type: 'filesystemBindingChanged' });
      }}
    />
  );
}
