/**
 * The folder a daemon serves, as its own page names it.
 *
 * The page's storage model has no project at a storage root: a project is an immediate, non-dot child of its
 * root. So the daemon admits the served folder's parent as the page's root and confines it to the folder's
 * name. Two folders cannot be spelled that way, and the daemon serves neither to a page: a filesystem root has
 * no parent, and a dot-named directory is never discovered as a project.
 */

import { basename, dirname } from 'node:path';

/** Why a folder cannot be served to a page. @public */
export type ServedFolderRefusal = 'filesystem-root' | 'dot-named';

/** A served folder split into the page's root and its one directory under it. @public */
export type ServedFolder = {
  /** The folder's parent: the storage root the page names. */
  readonly root: string;
  /** The folder's own name: the project directory under `root`. */
  readonly directory: string;
};

/**
 * Split a folder into the root and directory its page names it by, or say why it has no such spelling.
 *
 * @param folder - The absolute folder. Pass the canonical path when the split feeds a confinement, which
 * compares real paths.
 * @returns The split, or the refusal.
 * @public
 *
 * @example <caption>Split a served folder</caption>
 * ```typescript
 * import { servedFolderOf } from '@taucad/host';
 *
 * servedFolderOf('/home/ada/bracket'); // { root: '/home/ada', directory: 'bracket' }
 * servedFolderOf('/'); // { refused: 'filesystem-root' }
 * servedFolderOf('/home/ada/.cache'); // { refused: 'dot-named' }
 * ```
 */
export const servedFolderOf = (folder: string): ServedFolder | { readonly refused: ServedFolderRefusal } => {
  const root = dirname(folder);
  const directory = basename(folder);
  if (root === folder || directory === '') {
    return { refused: 'filesystem-root' };
  }
  if (directory.startsWith('.')) {
    return { refused: 'dot-named' };
  }
  return { root, directory };
};
