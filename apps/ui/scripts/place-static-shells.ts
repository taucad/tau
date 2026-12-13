/**
 * Moves each edge shell (progressive loading PL4, `app/lib/route-classes.ts`) from where React Router prerendered it to
 * the file the marketing edge function rewrites to.
 *
 * Called from `react-router.config.ts`'s `buildEnd`, the only hook that runs after prerendering. The Home shell is
 * prerendered at `/`, which writes `index.html` and the root data file at the root of the client output (`_.data` with
 * trailing-slash-aware data requests, `_root.data` without them). Netlify's React Router function is registered with
 * `preferStatic`, so left there those files would answer every `/` and root data request the edge function passes on
 * (no preference, `?app`, `?code=…`, a client navigation's data request) in place of the function. The document moves
 * to `__shell/<id>/index.html`; the data file goes, since a shell hydrates from the data it embeds and client
 * navigations ask the function.
 *
 * Each loader-less app page's offline document (offline-first course review Q4 A, `offlineDocumentPaths`) moves the same
 * way, to `__shell/offline/<path>/index.html`, and its data file goes: online every app page is the function's document.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
/* oxlint-disable no-restricted-imports -- Called from react-router.config.ts before app aliases exist. */
import {
  edgeShellClasses,
  offlineDocumentFile,
  offlineDocumentPaths,
  prerenderedFiles,
  shellDocumentFile,
} from '../app/lib/route-classes.ts';
/* oxlint-enable no-restricted-imports */

/** One shell moved into place, relative to the client output directory. */
export type PlacedShell = Readonly<{ from: string; to: string; removed: readonly string[] }>;

/**
 * Remove a moved document's emptied folders, deepest first, up to the client output: a static server answers a page's
 * URL for a folder of that name with a redirect to its trailing-slash form (`express.static`), so none may remain.
 */
const removeEmptiedFolders = (clientDirectory: string, folder: string): void => {
  const root = resolve(clientDirectory);
  for (let current = resolve(folder); current !== root && current.startsWith(root); current = dirname(current)) {
    if (readdirSync(current).length > 0) {
      return;
    }
    rmdirSync(current);
  }
};

/** Move one path's prerendered document to `to`, remove its data files and the folders that held only them. */
const place = (
  clientDirectory: string,
  { label, path, to }: Readonly<{ label: string; path: string; to: string }>,
): PlacedShell => {
  const { document, data } = prerenderedFiles(path);
  const from = join(clientDirectory, document);
  if (!existsSync(from)) {
    throw new Error(`${label}: the prerender wrote no ${document} for ${path}`);
  }
  mkdirSync(dirname(join(clientDirectory, to)), { recursive: true });
  renameSync(from, join(clientDirectory, to));
  const removed = data.filter((file) => existsSync(join(clientDirectory, file)));
  for (const file of removed) {
    rmSync(join(clientDirectory, file));
  }
  removeEmptiedFolders(clientDirectory, dirname(from));
  return { from: document, to, removed };
};

/**
 * Move every edge shell into place.
 *
 * @param clientDirectory - The client build output (`build/client`).
 * @returns What moved and what was removed, per shell.
 * @throws When the prerender wrote no document for a shell, so a deploy cannot ship without its Home shell.
 */
export const placeEdgeShells = (clientDirectory: string): PlacedShell[] =>
  edgeShellClasses.map((routeClass) =>
    place(clientDirectory, { label: routeClass.label, path: routeClass.shellPath, to: shellDocumentFile(routeClass) }),
  );

/**
 * Move every page's offline document into place.
 *
 * @param clientDirectory - The client build output (`build/client`).
 * @returns What moved and what was removed, per page.
 * @throws When the prerender wrote no document for a page.
 */
export const placeOfflineDocuments = (clientDirectory: string): PlacedShell[] =>
  offlineDocumentPaths.map((path) => place(clientDirectory, { label: path, path, to: offlineDocumentFile(path) }));
