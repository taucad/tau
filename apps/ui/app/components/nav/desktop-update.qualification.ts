/**
 * The update notice as route qualification drives it on installed candidates: its words and steps, in one place.
 *
 * `apps/desktop-e2e/scripts/qualification-renderer.mts` runs these steps over CDP with Playwright, from main's checkout,
 * against signed candidates, and `desktop-update.qualification.test.tsx` runs the same steps against the shipping
 * `DesktopUpdateControl`. A rename of the notice therefore fails that test in CI instead of failing qualification after
 * ten minutes (run 47058571987 waited for "Update interrupted", which #2557 renamed). The words are literals, not
 * imports of the notice's tables: changing them here also means every candidate qualified afterwards must carry them.
 * The module imports nothing, so the harness loads it without the UI's build.
 */

/** The notice's words in the states qualification proves. */
export const qualificationUpdateCard = {
  /** The header of a failed check or download: the mirror refused the descriptor, so main published `error`. */
  failedTitle: 'Couldn’t update',
  /** The details group the header discloses. */
  detailsLabel: 'Tau update',
  /** The failed notice's retry. It asks main for a fresh check, which downloads the update again. */
  retryLabel: 'Try again',
  /** The header once the update has downloaded and waits for a restart or an ordinary quit. */
  readyTitle: 'Update ready',
} as const;

/** The part of Playwright's `Page` and `Locator` these steps use, so the same steps run against a rendered notice. */
export type UpdateCardScope = {
  getByRole(role: 'button' | 'group', options: { name: string; exact: true }): UpdateCardLocator;
};

export type UpdateCardLocator = UpdateCardScope & {
  /* oxlint-disable-next-line tau-lint/no-bare-time-identifier -- Playwright's option name, in milliseconds. */
  waitFor(options: { state: 'visible'; timeout?: number }): Promise<void>;
  click(): Promise<void>;
  /** Playwright answers `null` for an absent attribute; only the string `'true'` is read. */
  getAttribute(name: string): Promise<unknown>;
};

/** `offline` sees the failure; `retry` also asks again; `check` also waits for the downloaded update. */
export type UpdateCardAction = 'offline' | 'retry' | 'check';

/** Wait up to `cardTimeout` milliseconds for the downloaded update's notice. */
export const waitForUpdateReady = async (page: UpdateCardScope, cardTimeout: number): Promise<void> => {
  await page
    .getByRole('button', { name: qualificationUpdateCard.readyTitle, exact: true })
    .waitFor({ state: 'visible', timeout: cardTimeout });
};

/**
 * See the notice report the failed update, and for `retry` and `check` ask again from its details. Each wait for a
 * notice takes up to `cardTimeout` milliseconds.
 *
 * The header toggles its details, and main may already have opened them (a request it reveals), so it is clicked only
 * while collapsed; a click on an open notice would close it and hide the retry.
 */
export const driveFailedUpdateCard = async (
  page: UpdateCardScope,
  action: UpdateCardAction,
  cardTimeout: number,
): Promise<void> => {
  const failed = page.getByRole('button', { name: qualificationUpdateCard.failedTitle, exact: true });
  await failed.waitFor({ state: 'visible', timeout: cardTimeout });
  if (action === 'offline') {
    return;
  }
  if ((await failed.getAttribute('aria-expanded')) !== 'true') {
    await failed.click();
  }
  await page
    .getByRole('group', { name: qualificationUpdateCard.detailsLabel, exact: true })
    .getByRole('button', { name: qualificationUpdateCard.retryLabel, exact: true })
    .click();
  if (action === 'check') {
    await waitForUpdateReady(page, cardTimeout);
  }
};
