/**
 * The page's revision clients, bound to this app's services, and the hooks that read them.
 *
 * The client itself — the worker port, the desktop host's channel, the GitHub
 * credential leases and the command surface — is `@taucad/revisions-ui`'s. What
 * only this app can reach is handed in here, once: the API origin from
 * `window.ENV`, the GitHub connections API, the desktop agent host, error
 * reporting and the page's telemetry consent. The hooks stay beside it because
 * they read this app's project and file-manager providers and its cloud
 * projects listing.
 */

import { useMemo } from 'react';
import { desktopAgentHostId } from '@taucad/project-core/agent-host-id';
import { useSelector } from '@xstate/react';
import type { RevisionStatusProjection } from '@taucad/revisions';
import {
  createRevisionClients,
  useRevisionClientFacet as useClientFacet,
  useRevisionClientStatus as useClientStatus,
} from '@taucad/revisions-ui/hooks/use-revision-status';
import type { RevisionCommands } from '@taucad/revisions-ui/hooks/use-revision-status';
import { createRevisionToastReporter } from '@taucad/revisions-ui/lib/revision-failure-reporting';
import type { RevisionClient } from '@taucad/revisions-ui/types/revision-client.types';
import { requireClientEnvironmentUrl } from '#environment.config.js';
import { useFileManager } from '#hooks/use-file-manager.js';
import { useProject } from '#hooks/use-project.js';
import { useProjectAccessRole } from '#hooks/use-cloud-projects.js';
import type { ProjectAccessRole } from '#hooks/use-cloud-projects.js';
import { GithubRequestError, githubConnections, githubErrorMessage } from '#lib/github-connections.js';
import { localAgentHostId, openProjectAgentHostChannel } from '#lib/agent-host-placement.js';
import { reportUiError } from '#lib/error-reporting.js';
import { pageTelemetry } from '#telemetry/runtime-telemetry.js';
import { migratedWorkingCopyId } from '@taucad/project-core/project-id';
import { cloudProjectOf, knownWorkingCopy } from '@taucad/files-ui/filesystem/working-copy-row';
import { setWorkingCopyFacts } from '@taucad/files-ui/filesystem/handle-store';
import { createWorkingCopyFactsRecorder } from '#lib/working-copy-facts.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/* Every service is read when it is used, so a module mock or a stubbed `window.ENV` is seen as it stands then. */
/*
 * A native host serves the revision roots wherever the page's local agent host is one: Tau Desktop's launcher, and the
 * daemon that served the page, whose project is its folder on disk (served-folder TS-4). The page's worker serves
 * them everywhere else.
 */
/*
 * A client is keyed by its project route's key: the row's key, whose project id and byte-copy hold (`cloudHeld`) the row
 * this realm read holds (W7). Any other key is resolved as every route key is (`cloudProjectOf`, route-key cloud
 * identity D2): a migrated row's project id is its own key, and a minted key whose row is not read names nothing.
 */
const copyOf = (key: string): ReturnType<typeof knownWorkingCopy> => {
  const known = knownWorkingCopy(key);
  if (known !== undefined) {
    return known;
  }
  const projectId = cloudProjectOf(key);
  return projectId === undefined ? undefined : { workingCopyId: migratedWorkingCopyId(projectId), projectId };
};

/* Each copy's row keeps what its status says of its cloud remote and of changes the cloud has not taken (OQ5, OQ7). */
const recordWorkingCopyFacts = createWorkingCopyFactsRecorder(async (facts) => setWorkingCopyFacts(facts));

const revisionClients = createRevisionClients({
  hostServesRevisions: () => localAgentHostId() !== undefined,
  copyOf,
  onStatus: (key, status) => {
    const copy = copyOf(key);
    if (copy !== undefined) {
      recordWorkingCopyFacts(copy.workingCopyId, status);
    }
  },
  apiBaseUrl: () => requireClientEnvironmentUrl('TAU_API_URL'),
  github: {
    token: async (connectionId, input) => githubConnections.token(connectionId, input),
    connections: async () => githubConnections.list(),
    failureStatus: (error) => (error instanceof GithubRequestError ? error.status : undefined),
    errorMessage: (error) => githubErrorMessage(error),
  },
  openHostChannel: async (projectId) =>
    openProjectAgentHostChannel(localAgentHostId() ?? desktopAgentHostId, projectId),
  reportToast: createRevisionToastReporter(async (error, details) => reportUiError(error, details)),
  telemetry: () => pageTelemetry(),
});

/** Build the renderer half of a host-owned native revision root. @public */
export const { createHostRevisionClient } = revisionClients;

/**
 * Open (or reuse) this project's connection to the worker revision root.
 *
 * @public
 */
export const { getRevisionClient } = revisionClients;

/**
 * The commands one client accepts, outside any project's React subtree: the *Open* gesture's early connection
 * (STO-25 SP6) sends the same verbs `useRevisionCommands` does.
 *
 * @param client - The project's client.
 * @param projectId - Its project.
 * @returns The command surface.
 * @public
 */
export const revisionCommandsFor = (client: RevisionClient, projectId: WorkingCopyId): RevisionCommands =>
  revisionClients.revisionCommands(client, projectId);

/** Test-only access to the module's client table; not exported from a barrel. @internal */
export const { revisionClientTestApi } = revisionClients;

/**
 * What this account may do with the open project on Tau Cloud (D27).
 *
 * `GET /v1/projects` is the only place a client learns it, and the listing is
 * the one the library already reads — a role shown in the Sync region is the
 * same row the library labels, from one cache key.
 *
 * `undefined` is the honest answer for a project Tau Cloud does not list for
 * this account: signed out, offline, never backed up, or somebody else's. Every
 * surface it gates folds away rather than guessing, and the API refuses each of
 * them again on its own.
 *
 * @returns The role held, or `undefined`.
 * @public
 */
export const useProjectRole = (): ProjectAccessRole | undefined => {
  const { routeKey } = useProject();
  /* N3: only a Tau remote has a cloud project that can hold a role, so a
     GitHub-backed or unconnected project never makes the listing request.
     `connected`, because `kind` is assigned the moment *Connect* is pressed and
     the project is only registered on the way there. */
  const isTauConnected = useRevisionStatusFacet(
    (status) => status?.remote.kind === 'tau' && status.remote.phase === 'connected',
  );
  return useProjectAccessRole(routeKey, isTauConnected);
};

/**
 * This project's client, or `undefined` before the worker is connected.
 *
 * @returns The client, once the file-manager has a worker.
 * @public
 */
export const useRevisionClient = (): RevisionClient | undefined => {
  const { routeKey } = useProject();
  const { fileManagerRef } = useFileManager();
  const worker = useSelector(fileManagerRef, (state) => state.context.worker);
  return useMemo(
    () => (worker === undefined ? undefined : getRevisionClient({ projectId: routeKey, worker })),
    [routeKey, worker],
  );
};

/**
 * One client's revision projection, or `undefined` before its root has answered.
 *
 * @param client - The client, or `undefined` before the worker is connected.
 * @returns The projection.
 * @public
 */
export const useRevisionClientStatus = (client: RevisionClient | undefined): RevisionStatusProjection | undefined =>
  useClientStatus(client);

/** The current project's revision projection. @public */
export const useRevisionStatus = (): RevisionStatusProjection | undefined =>
  useRevisionClientStatus(useRevisionClient());

/**
 * One facet of the current project's revision projection (U2): the reader re-renders only when what `select` returns
 * changes identity, not on every frame. Frames share every unchanged facet with the one before, so `select` may return
 * a facet of the projection (`status?.remote`) or a value derived to a primitive; never a new object or array.
 *
 * @param select - Reads the facet from the projection, or from `undefined` before the root has answered.
 * @returns The facet.
 * @public
 */
export const useRevisionStatusFacet = <Facet>(select: (status: RevisionStatusProjection | undefined) => Facet): Facet =>
  useClientFacet(useRevisionClient(), select);

/**
 * The commands this project's revision root accepts.
 *
 * One hook rather than one per verb: they are the same machine's events, and a
 * caller that holds one holds them all.
 *
 * @returns The command surface; every verb is a no-op before the root connects.
 * @public
 */
export const useRevisionCommands = (): RevisionCommands => {
  const client = useRevisionClient();
  const { routeKey } = useProject();
  return useMemo(() => revisionClients.revisionCommands(client, routeKey), [client, routeKey]);
};
