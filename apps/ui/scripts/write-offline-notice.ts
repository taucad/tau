/**
 * Writes Tau's own offline notice (offline-first course review Q4 A, `app/offline/offline-notice.ts`) into the client
 * output, at the file the service worker answers it from (`offlineNoticeFile`).
 *
 * Called from `react-router.config.ts`'s `buildEnd` after the Home shell is in place and before the worker is built, so
 * the notice joins the precache. Its head is the Home shell's: the stylesheets it links and the theme script
 * (`clientFactsScript`, found by its listed CSP hash), so the notice draws in the person's theme and adds no unlisted
 * inline script. Nothing else of the shell is taken: the notice runs no app code.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
/* oxlint-disable no-restricted-imports -- Called from react-router.config.ts before app aliases exist. */
import { appStartUrl, edgeShellClasses, offlineNoticeFile, shellDocumentFile } from '../app/lib/route-classes.ts';
import { tauInlineScriptHashes } from '../app/lib/inline-script-hashes.ts';
import { renderOfflineNotice } from '../app/offline/offline-notice.ts';
/* oxlint-enable no-restricted-imports */

/**
 * Write the notice.
 *
 * @param clientDirectory - The client build output (`build/client`), with the Home shell already placed.
 * @returns The notice's file, relative to the client output.
 * @throws When the Home shell links no stylesheet or carries no theme script.
 */
export const writeOfflineNotice = (clientDirectory: string): string => {
  const home = edgeShellClasses.find((routeClass) => routeClass.id === 'home');
  if (home === undefined) {
    throw new Error('offline notice: the registry has no Home shell to take its head from');
  }
  const html = readFileSync(join(clientDirectory, shellDocumentFile(home)), 'utf8');
  const stylesheets = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/giu)].flatMap(
    (tag) => /\bhref="([^"]+)"/iu.exec(tag[0])?.[1] ?? [],
  );
  if (stylesheets.length === 0) {
    throw new Error('offline notice: the Home shell links no stylesheet');
  }
  const clientFactsScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)]
    .map((match) => match[1] ?? '')
    .find(
      (source) =>
        `'sha256-${createHash('sha256').update(source).digest('base64')}'` === tauInlineScriptHashes.clientFacts,
    );
  if (clientFactsScript === undefined) {
    throw new Error('offline notice: the Home shell carries no theme script (clientFactsScript)');
  }
  const file = join(clientDirectory, offlineNoticeFile);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, renderOfflineNotice({ stylesheets, clientFactsScript, homeHref: appStartUrl }));
  return offlineNoticeFile;
};
