/**
 * The node host's real path of folders, for desktop admission (project identity OQ10, review M2 b).
 *
 * A folder the desktop dialog returns is spelled as the person reached it: through a link, or as `/tmp` where the disk
 * has `/private/tmp`. Two spellings of one folder must be the same workspace again, and a folder inside another
 * through a link must be refused as an overlap, so admission compares the host's real paths. The page cannot read the
 * disk itself: it asks the node host over a fresh node filesystem port, with the `realPath` request discovery uses.
 * The workspace store loads this module only for a desktop admission, so the node client stays out of the page's eager
 * graph.
 *
 * @module
 */

import { NodeFsChannel, NodeFsProviderClient } from '@taucad/filesystem/backend';
import { watchNodeHostGone } from '#filesystem/node-host-port.js';

/** How long admission waits for the host's answers before it compares the folders as spelled, as it did before. */
export const hostRealPathDeadlineMilliseconds = 2000;

/**
 * The host's real path of each folder it can answer for, over one connection.
 *
 * A folder the host refuses (one it has not admitted, or that is gone) is left out, and so is every folder when the
 * host cannot be reached or does not answer by the deadline: the caller then compares that folder as spelled.
 *
 * @param connect - Opens a fresh port to the node host.
 * @param paths - Absolute host folders.
 * @param deadlineMilliseconds - How long to wait for the answers.
 * @returns Each answered folder's real path, keyed by the folder as given.
 * @public
 */
export async function resolveHostRealPaths(
  connect: () => Promise<MessagePort>,
  paths: readonly string[],
  deadlineMilliseconds = hostRealPathDeadlineMilliseconds,
): Promise<ReadonlyMap<string, string>> {
  const unique = [...new Set(paths)];
  if (unique.length === 0) {
    return new Map();
  }
  let close: (() => void) | undefined;
  /* Set once the caller has its answer: a port that opens later is closed at once, never left open (review m-a). */
  const abandoned = new AbortController();
  const answered = (async (): Promise<ReadonlyMap<string, string>> => {
    const port = await connect();
    const channel = new NodeFsChannel(watchNodeHostGone(port));
    close = () => {
      channel.close();
    };
    if (abandoned.signal.aborted) {
      close();
      return new Map();
    }
    const answers = await Promise.allSettled(
      unique.map(async (path) => new NodeFsProviderClient(channel, path).realPath('')),
    );
    return new Map(
      unique.flatMap((path, index): Array<[string, string]> => {
        const answer = answers[index];
        return answer?.status === 'fulfilled' ? [[path, answer.value]] : [];
      }),
    );
  })();
  /* The connection closes once the answers settle, however late; a deadline that passes first closes it at once. */
  const settled = (async (): Promise<ReadonlyMap<string, string>> => {
    try {
      return await answered;
    } catch {
      return new Map();
    } finally {
      close?.();
    }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<ReadonlyMap<string, string>>((resolve) => {
    timer = setTimeout(() => {
      resolve(new Map());
    }, deadlineMilliseconds);
  });
  try {
    return await Promise.race([settled, deadline]);
  } finally {
    abandoned.abort();
    clearTimeout(timer);
    close?.();
  }
}
