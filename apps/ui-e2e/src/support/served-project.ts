/**
 * Open the project a `tau serve` fixture daemon serves, as a person does: by loading the page the daemon served.
 *
 * A served page is a window on the daemon's folder (served-folder ruling Q1): `/`, `/projects` and `/projects/new`
 * all open that folder as the project, so there is nothing to create and no placement to choose. The fixture's folder
 * is a fresh `tau-av4-ws-*` directory (`tau-serve-fixture.ts`), and the project's slug is the directory's name.
 */

import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';

const composer = '[aria-label="Ask Tau to build anything..."]';

/** The served project's address: the folder's parent names the workspace, the folder's own name the project. */
export const servedProjectUrl = /\/w\/[^/]+\/tau-av4-ws-[^/?]+(?:\?.*)?$/u;

/** Open the chat lane when the project route opened with it closed. */
export const ensureServedChatOpen = async (): Promise<void> => {
  try {
    await target.expectVisible(selectors.getByCss(composer), 10_000);
    return;
  } catch {
    // Lane genuinely closed — open it.
  }
  await target.expectVisible(selectors.getByCss('[aria-label="Toggle Chat lane"]'), 60_000);
  await target.click(selectors.getByCss('[aria-label="Toggle Chat lane"]'));
  await target.expectVisible(selectors.getByCss(composer), 60_000);
};

/**
 * Load `path` on the daemon's origin and wait for the served project's route and its chat.
 *
 * @param origin - The fixture daemon's origin.
 * @param path - The path to load; whatever it names, a served page opens the served project.
 */
export const openServedProject = async (origin: string, path = '/'): Promise<void> => {
  await target.navigate(`${origin}${path}`);
  try {
    await target.expectUrl(servedProjectUrl, 90_000);
  } catch (error) {
    const { consoleMessages, pageErrors } = await target.events();
    // eslint-disable-next-line no-console -- the failure is only diagnosable from the page's own log.
    console.error(
      '[served-project] page errors:',
      pageErrors,
      '\n[served-project] console tail:',
      consoleMessages
        .map(({ type, text }) => `${type}: ${text.slice(0, 300)}`)
        .filter((line) => !line.includes('get-session') && !line.includes('ERR_FAILED'))
        .slice(-30),
    );
    throw error;
  }
  await ensureServedChatOpen();
  await target.click(selectors.getByRole('button', { name: /^decline$/iu }), { timeout: 5000 }).catch(() => undefined);
};
