/**
 * `/w/{workspaceSlug}/{projectSlug}` — the canonical project URL (blueprint
 * D4). Slugs resolve to the `proj_` id, and everything downstream keeps
 * receiving that id (D6).
 *
 * Never add a static segment under `/w/`: it would shadow a workspace slug
 * (F13).
 */
import { useEffect, useState } from 'react';
import { Button } from '@taucad/ui/components/button';
import { recoverFromCaughtError } from '#lib/stale-build-recovery.js';
import { WorkspaceOpening } from '#routes/w.$workspace.$project/workspace-frame.js';
import { useProjectRouteState } from '#routes/w.$workspace.$project/project-route-state.js';
import { ProjectRouteNotice } from '#routes/w.$workspace.$project/project-route-notices.js';
import type { Handle } from '#types/matches.types.js';
import { ProjectRouteProviders, projectRouteHandle } from '#routes/w.$workspace.$project/project-route.js';
import type { ProjectChatRoute } from '#routes/w.$workspace.$project/project-live-sessions.js';
import { loadCode, readCodeLoadFailureOutcome } from '@taucad/ui-core/lib/code-loading';
import { codeNotOnDeviceCopy, offlineRetryLabel } from '#lib/offline-copy.js';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';

// Module-level for a stable component identity across HMR.
function RouteProvider({ children }: { readonly children?: React.ReactNode }): React.JSX.Element {
  return <ProjectRouteProviders>{children}</ProjectRouteProviders>;
}

export const handle: Handle = {
  ...projectRouteHandle,
  providers: () => RouteProvider,
  // The workbench owns its panes' scrollers (D4.2, reviewed contained list).
  scroll: 'contained',
};

type EditorState =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly failure: unknown }
  | { readonly status: 'ready'; readonly Content: typeof ProjectChatRoute };

const loadProjectChatRoute = async (): Promise<{ ProjectChatRoute: typeof ProjectChatRoute }> =>
  loadCode(async () => import('#routes/w.$workspace.$project/project-live-sessions.js'));

function DeferredProjectChatRoute(): React.JSX.Element {
  const [state, setState] = useState<EditorState>({ status: 'loading' });
  const isOnline = useNetworkConnectivity();
  useEffect(() => {
    const controller = new AbortController();
    // async-iife: bootstrap -- the mounted destination owns completion and offers Reload on failure.
    void (async (): Promise<void> => {
      try {
        const { ProjectChatRoute: Content } = await loadProjectChatRoute();
        if (!controller.signal.aborted) {
          setState({ status: 'ready', Content });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          recoverFromCaughtError(error);
          setState({ status: 'failed', failure: error });
        }
      }
    })();
    return () => {
      controller.abort();
    };
  }, []);

  if (state.status === 'ready') {
    return <state.Content />;
  }
  if (state.status === 'failed') {
    // The owner decides at render with the network read now, so the words, label and state follow it both ways (O4).
    const isOffline = readCodeLoadFailureOutcome(state.failure, isOnline) === 'offline';
    return (
      // This page keeps a module that failed to load failed, so only a reload can load it (FP9): no in-place retry.
      <div role='alert' aria-label='Workspace unavailable' className='flex flex-col items-start gap-3 p-6'>
        {isOffline ? (
          // Offline the code is not on this device, so a reload fetches nothing new: say so (WP4).
          <>
            <p className='font-medium'>{codeNotOnDeviceCopy[0]}</p>
            <p>{codeNotOnDeviceCopy[1]}</p>
          </>
        ) : (
          <p>The workspace did not finish loading. Reload to continue.</p>
        )}
        <Button
          variant='outline'
          // Offline a new realm would load nothing new, so Try again waits for the network.
          disabled={isOffline}
          onClick={() => {
            globalThis.location.reload();
          }}
        >
          {isOffline ? offlineRetryLabel : 'Reload'}
        </Button>
      </div>
    );
  }
  return <WorkspaceOpening />;
}

export default function WorkspaceProjectRoute(): React.JSX.Element {
  const state = useProjectRouteState();
  return state === undefined || state.kind === 'editor' ? (
    <DeferredProjectChatRoute />
  ) : (
    <ProjectRouteNotice state={state} />
  );
}
