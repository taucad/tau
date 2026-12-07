/**
 * Agent-observability summaries and, under a content grant, content from the desktop services host (blueprint T11): the shared host composition over a
 * project host's own rows, the signed-in session's bearer, and an owner-only queue file per working copy under the
 * app's user data. It works the same whether or not a renderer is open. A project only reports when the server's current
 * answer for this account and project allows summaries; a signed-out desktop sends nothing and keeps nothing.
 *
 * Desktop parity (blueprint LW8): every fact names the build its app was packaged from (`TAU_DESKTOP_HOST_BUILD`), and
 * the account's ratings wait in a second owner-only queue per project, apart from the summaries, so a rating given
 * before a restart is still sent after it under the feedback grant.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { observeOwnTurns } from '@taucad/agent-host';
import type { OwnRowsRead } from '@taucad/agent-host';
import type { DesignReader } from '@taucad/agent-observability/host-content';
import { createHostEvidence } from '@taucad/agent-observability/host-evidence';
import type { HostEvidence } from '@taucad/agent-observability/host-evidence';
import { ownerOnlyFiles } from '@taucad/agent-observability/node-pending-files';
import { filePendingStore } from '@taucad/agent-observability/pending-stores';

/**
 * The commit this app was packaged from, which main reads from the record beside its bundles and passes as
 * `TAU_DESKTOP_HOST_BUILD`; an app packaged with none reports no build. The gateway transport sends the same id with
 * each model call (LW17), so the API's facts name the build the host's do.
 *
 * @returns The 12-hex build id, or `undefined`.
 * @internal
 */
export const desktopHostBuild = (): string | undefined => {
  const build = process.env['TAU_DESKTOP_HOST_BUILD'];
  return build !== undefined && /^[\da-f]{12}$/u.test(build) ? build : undefined;
};

/** What one project's observer is composed from. @internal */
export type DesktopEvidenceOptions = Readonly<{
  /** `<userData>/agent-evidence`: where each project's queue file lives. */
  directory: string;
  apiBaseUrl: string;
  /**
   * The project the evidence reports name, meant to be the id the API lists. Left for W8: the desktop frame carries the
   * working copy's route key in this field since W7, which is the project id only for a migrated copy, so a minted
   * copy's reports name its `wc_` key until W8 makes the frame carry the project id beside the route key.
   */
  projectId: string;
  /**
   * The route key of the working copy this host serves (project identity W7): two copies of one project are two hosts,
   * each with its own queue, and a copy keeps its queue when its folder is renamed or moved. A migrated copy's key is
   * its project id, so the queue written before working copies stays with it. Absent, the project id names the queue.
   */
  routeKey?: string;
  /** The signed-in account, read per report. */
  principal: () => string | undefined;
  /** The session's bearer, read per request: main refreshes it. */
  token: () => string | undefined;
  fetch?: typeof fetch;
}>;

/**
 * The queue file of one working copy: its route key, which no rename or move of its folder changes.
 *
 * @param routeKey - The working copy's route key.
 * @returns The file name.
 * @internal
 */
export const desktopQueueFile = (routeKey: string): string => `${encodeURIComponent(routeKey)}.json`;

/**
 * One desktop project host's chat observer, for `ProjectHostOptions.observeChats`.
 *
 * @param options - The queue directory, API, project, account and bearer.
 * @returns The observer factory the project host calls with its own-row read and its revision reads, which give the
 *   root content its design source at the run's final revision.
 * @internal
 */
export const desktopChatObserver =
  (
    options: DesktopEvidenceOptions,
  ): ((read: OwnRowsRead, sources?: Readonly<{ design: DesignReader }>) => HostEvidence) =>
  (read, sources) => {
    const baseFetch = options.fetch ?? fetch;
    const withBearer: typeof fetch = async (input, init) => {
      const token = options.token();
      const headers = new Headers(init?.headers);
      if (token !== undefined) {
        headers.set('authorization', `Bearer ${token}`);
      }
      return baseFetch(input, { ...init, headers });
    };
    const queueFile = desktopQueueFile(options.routeKey ?? options.projectId);
    return createHostEvidence({
      apiBaseUrl: options.apiBaseUrl.replace(/\/+$/u, ''),
      principal: options.principal,
      /* The frame's project id: a minted copy's route key until W8 (see `projectId`). */
      project: options.projectId,
      uploader: `desktop-${randomUUID()}`,
      hostBuild: desktopHostBuild(),
      host: 'desktop',
      design: sources?.design,
      fetch: withBearer,
      store: filePendingStore(join(options.directory, queueFile), ownerOnlyFiles),
      /* A directory of its own, so no project id can name the other queue's file. */
      feedbackStore: filePendingStore(join(options.directory, 'feedback', queueFile), ownerOnlyFiles),
      observe: async (chatId) => observeOwnTurns(read, chatId, { content: true }),
    });
  };
