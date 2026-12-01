/**
 * What `/`, `/projects` and `/projects/new` show on a page a `tau serve` daemon served: the served project, opened
 * (operator ruling Q1, option A, of the served-folder work; work package TS-3).
 *
 * The daemon names its folder at `/.well-known/tau-host/workspace`; the catalog adopts the folder's parent as the
 * page's node root (`getProjectRootConfigs`), and discovery lists the folder as an ordinary project directory under it.
 * This surface waits for that listing and replaces the address with the project's own. A folder the daemon gave an
 * identity but no manifest (an empty folder: `.tau/project.json` and no `tau.json`) is listed as needing adoption, and
 * is adopted here through the same command the library's *Adopt* button sends, so the manifest's defaults keep one
 * owner.
 */
import { useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@taucad/ui/components/button';
import { Spinner } from '@taucad/ui-kit/components/spinner';
import { servedWorkspace } from '@taucad/files-ui/filesystem/node-host';
import type { ServedWorkspace } from '@taucad/files-ui/filesystem/node-host';
import { projectUrl } from '@taucad/files-ui/utils/project-url.utils';
import type { ProjectSlugs } from '@taucad/files-ui/utils/project-url.utils';
import type { ProjectLocator } from '@taucad/filesystem';
import { useProjects } from '#hooks/use-projects.js';

/** Whether discovery placed this directory in the served folder. */
const isServedDirectory = (locator: ProjectLocator, workspace: ServedWorkspace): boolean =>
  /* The page's one node root is the folder's parent (`nodeHost()`), so the directory names the folder. */
  locator.backend === 'node' && locator.relativeDirectory === workspace.directory;

/** Where the served project stands, as this page has read it. @public */
export type ServedProjectState =
  | { readonly status: 'opening' }
  | { readonly status: 'open'; readonly slugs: ProjectSlugs }
  | { readonly status: 'adopt'; readonly locator: ProjectLocator }
  | { readonly status: 'failed'; readonly reason: string };

/**
 * Read where the served project stands from the daemon's answer and the listing.
 *
 * @param input - The served folder (absent while asked), the listing, and an error from either.
 * @returns The state this surface renders.
 * @public
 */
export const servedProjectState = (input: {
  readonly workspace: ServedWorkspace | undefined;
  readonly projects: ReadonlyArray<{
    /* The daemon names a project, so a row is matched by its project id, never by its working-copy key. */
    readonly projectId: ServedWorkspace['projectId'];
    readonly locator: ProjectLocator;
    readonly slugs?: ProjectSlugs | undefined;
  }>;
  readonly conflicts: ReadonlyArray<{ readonly status: string; readonly locator: ProjectLocator }>;
  readonly error: Error | undefined;
}): ServedProjectState => {
  const { workspace, projects, conflicts, error } = input;
  if (workspace === undefined) {
    return error === undefined ? { status: 'opening' } : { status: 'failed', reason: error.message };
  }
  const project = projects.find(
    (candidate) => candidate.projectId === workspace.projectId || isServedDirectory(candidate.locator, workspace),
  );
  if (project?.slugs !== undefined) {
    return { status: 'open', slugs: project.slugs };
  }
  const conflict = conflicts.find((candidate) => isServedDirectory(candidate.locator, workspace));
  if (conflict?.status === 'adoption-required') {
    return { status: 'adopt', locator: conflict.locator };
  }
  if (conflict !== undefined) {
    return {
      status: 'failed',
      reason: `Tau found ${workspace.directory} but couldn’t open it as a project (${conflict.status}). Check its tau.json and .tau folder, then try again.`,
    };
  }
  if (error !== undefined) {
    return { status: 'failed', reason: error.message };
  }
  /* A listing without the folder has not seen the root yet: the root's row arrives with the daemon's answer, and the
   * listing is refreshed by the root change that adoption publishes. */
  return { status: 'opening' };
};

/**
 * Open the served project.
 *
 * @returns The redirect into the project, or the state of opening it.
 * @public
 */
export function ServedProjectLanding(): React.JSX.Element {
  const workspaceQuery = useQuery({
    queryKey: ['served-workspace'],
    queryFn: async () => (await servedWorkspace()) ?? null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: 2,
  });
  const { projects, conflicts, error, retry, adoptProject } = useProjects({ scope: 'all' });
  const [adoptError, setAdoptError] = useState<Error | undefined>();
  const adopting = useRef<string | undefined>(undefined);
  const workspace = workspaceQuery.data ?? undefined;
  const state = servedProjectState({
    workspace,
    projects,
    conflicts,
    error: adoptError ?? error ?? (workspaceQuery.error instanceof Error ? workspaceQuery.error : undefined),
  });
  const adoptLocator = state.status === 'adopt' ? state.locator : undefined;

  useEffect(() => {
    if (adoptLocator === undefined) {
      return;
    }
    const key = `${adoptLocator.storageRootKey}:${adoptLocator.relativeDirectory}`;
    if (adopting.current === key) {
      return;
    }
    adopting.current = key;
    // async-iife: bootstrap -- an effect cannot be async; the listing refreshes when the manifest lands.
    void (async () => {
      try {
        await adoptProject(adoptLocator);
      } catch (error) {
        adopting.current = undefined;
        setAdoptError(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  }, [adoptLocator, adoptProject]);

  if (state.status === 'open') {
    return <Navigate replace to={projectUrl(state.slugs)} />;
  }
  const folder = workspace?.directory ?? 'the served folder';
  return (
    <div className='flex min-h-[50dvh] flex-col items-center justify-center gap-3 p-4 text-center' role='status'>
      {state.status === 'failed' ? (
        <>
          <p className='max-w-prose text-sm text-muted-foreground'>{state.reason}</p>
          <Button
            variant='outline'
            size='sm'
            onClick={() => {
              setAdoptError(undefined);
              void workspaceQuery.refetch();
              void retry();
            }}
          >
            Try again
          </Button>
        </>
      ) : (
        <>
          <Spinner className='size-5' />
          <p className='text-sm text-muted-foreground'>Opening {folder}…</p>
        </>
      )}
    </div>
  );
}
