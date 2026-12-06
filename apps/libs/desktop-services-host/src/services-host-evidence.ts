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
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, renameSync } from 'node:fs';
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
  /** The renderer's project id, which the API lists. */
  projectId: string;
  /**
   * The working copy this host serves, its project directory: two copies of one project are two hosts, each with its
   * own queue (project identity W7). Absent, the queue is named by the project id alone, as before working copies.
   */
  copy?: string;
  /** The signed-in account, read per report. */
  principal: () => string | undefined;
  /** The session's bearer, read per request: main refreshes it. */
  token: () => string | undefined;
  fetch?: typeof fetch;
}>;

/**
 * The queue file of one working copy of a project: the project id, which the API lists, then a digest of the copy's
 * directory, so two copies never share a file and one copy finds its own again on every open.
 *
 * @param of - The project id and the copy's project directory, as the observer's options name them.
 * @returns The file name.
 * @internal
 */
export const desktopQueueFile = (of: Readonly<Pick<DesktopEvidenceOptions, 'projectId'> & { copy: string }>): string =>
  `${encodeURIComponent(of.projectId)}~${createHash('sha256').update(of.copy).digest('hex').slice(0, 16)}.json`;

/*
 * A queue written before working copies is named by the project id alone. The first copy that opens takes it over, so
 * nothing queued is lost and no two copies read one file; a copy that opens later starts its own.
 */
const adoptLegacyQueue = (directory: string, legacy: string, own: string): void => {
  const from = join(directory, legacy);
  const to = join(directory, own);
  try {
    if (existsSync(from) && !existsSync(to)) {
      renameSync(from, to);
    }
  } catch {
    // A queue that cannot be moved stays where it is: the copy starts its own, and nothing is lost.
  }
};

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
    const legacyFile = `${encodeURIComponent(options.projectId)}.json`;
    const queueFile =
      options.copy === undefined ? legacyFile : desktopQueueFile({ projectId: options.projectId, copy: options.copy });
    if (queueFile !== legacyFile) {
      adoptLegacyQueue(options.directory, legacyFile, queueFile);
      adoptLegacyQueue(join(options.directory, 'feedback'), legacyFile, queueFile);
    }
    return createHostEvidence({
      apiBaseUrl: options.apiBaseUrl.replace(/\/+$/u, ''),
      principal: options.principal,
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
