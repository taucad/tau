/**
 * W11 on a deployed origin: the working-copies migration check of `working-copies-migration.spec.ts`, run against
 * taucad.dev (project identity blueprint OQ13: the store upgrade reaches production only after it has run on
 * taucad.dev with W11's migration test passing).
 *
 * A fresh Chromium profile opens the deployed app once, so its databases exist at the versions that build creates; a
 * pre-W7 profile in the operator diagnostic's shape is then seeded on the origin's `robots.txt`, where no app runs
 * (`./support/working-copies-migration.ts`), and the app's library is opened: the deployed build upgrades the store and
 * runs its first pass, and the same expectations as the CI suite are read back. Then every copy of a pair is opened.
 * Nothing leaves the browser profile, which is discarded: no account is signed in and no real project is touched, and
 * the app's error reports and analytics are blocked at the browser context.
 *
 * `TAU_E2E_MIGRATION_ORIGIN` names another origin (a preview deploy, or a local `nx serve ui`); `taucad.dev` by
 * default. `TAU_E2E_CHROMIUM_EXECUTABLE` points at a Chromium other than Playwright's pinned revision.
 */
// @vitest-environment node
import process from 'node:process';
import { chromium } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// oxlint-disable no-restricted-imports -- The Node-only target runs without browser aliases.
import { stagingOrigin } from './support/observability-staging.ts';
import {
  appDatabasesExist,
  migrationCopies,
  migrationFailures,
  migrationProfile,
  readMigratedState,
  seedPreWorkingCopiesProfile,
} from './support/working-copies-migration.ts';
import type { MigratedState } from './support/working-copies-migration.ts';
// oxlint-enable no-restricted-imports

const origin = process.env['TAU_E2E_MIGRATION_ORIGIN'] ?? stagingOrigin;
const profile = migrationProfile;
const copies = migrationCopies(profile);

const readState = async (page: Page): Promise<MigratedState> => page.evaluate(readMigratedState, profile);
/** History's trigger once the copy's revisions have answered: any place and status but loading. */
const settledHistory = /^Open History\.(?!.*Loading history)/u;

/**
 * Whether a request is error reporting or product analytics: the deployed app's Sentry tunnel (`/api/monitoring`) and
 * PostHog proxy (`/api/ph/`) on its own origin, and Sentry's and PostHog's own hosts. This check's synthetic profile is
 * not product use, so none of it is sent.
 */
const isTelemetry = (address: URL): boolean =>
  (address.origin === new URL(origin).origin &&
    (address.pathname === '/api/monitoring' || address.pathname.startsWith('/api/ph/'))) ||
  /(?:^|\.)(?:sentry\.io|posthog\.com)$/u.test(address.hostname);

describe(`the working-copies migration on ${origin} (W11, OQ13)`, () => {
  let browser: Browser | undefined;

  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'] });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  it('should upgrade an operator-shaped pre-W7 profile to one row per directory and open every copy', async () => {
    if (browser === undefined) {
      expect.fail('the browser did not start');
    }
    /* No service worker: what is checked is the deployed build's upgrade, not which build a worker answers with. */
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
    await context.route(isTelemetry, async (route) => route.abort('blockedbyclient'));
    try {
      const page = await context.newPage();
      await page.goto(`${origin}/projects`);
      await expect.poll(async () => page.evaluate(appDatabasesExist), { timeout: 120_000 }).toBe(true);

      await page.goto(`${origin}/robots.txt`);
      await page.evaluate(seedPreWorkingCopiesProfile, profile);
      const before = await readState(page);
      expect(before.version).toBe(4);

      await page.goto(`${origin}/projects`);
      for (const copy of copies.filter((candidate) => candidate.inTrash !== true)) {
        // oxlint-disable-next-line no-await-in-loop -- each row is awaited in turn; the first wait covers the pass.
        await page
          .getByRole('link', { name: `Open ${copy.name}`, exact: true })
          .first()
          .waitFor({ timeout: 120_000 });
      }
      expect(await page.getByRole('group', { name: 'Project conflicts' }).count()).toBe(0);
      expect(await page.getByText('Use this folder').count()).toBe(0);
      await expect
        .poll(
          async () => {
            const state = await readState(page);
            return state.rows.length;
          },
          { timeout: 60_000 },
        )
        .toBe(copies.length);
      const after = await readState(page);
      expect(migrationFailures(profile, before, after)).toEqual([]);

      for (const copy of copies.filter((candidate) => candidate.inTrash === true)) {
        // oxlint-disable-next-line no-await-in-loop -- one Trash page per copy.
        await page.goto(`${origin}/projects?trash=1`);
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await page.getByRole('button', { name: `Actions for ${copy.name}` }).waitFor({ timeout: 120_000 });
      }

      await page.goto(`${origin}/projects`);
      await page
        .getByRole('link', { name: `Open ${copies[0]!.name}`, exact: true })
        .first()
        .waitFor({ timeout: 120_000 });
      const again = await readState(page);
      expect(again.rows).toEqual(after.rows);

      for (const project of profile.projects.filter((candidate) => candidate.copies.length > 1)) {
        for (const copy of project.copies.filter((candidate) => candidate.inTrash !== true)) {
          // oxlint-disable-next-line no-await-in-loop -- one project open at a time.
          await page.goto(`${origin}/projects`);
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await page
            .getByRole('link', { name: `Open ${copy.name}`, exact: true })
            .first()
            .click({ timeout: 120_000 });
          const workspace = copy.root === 'home' ? 'home' : profile.folderName;
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await page.waitForURL(new RegExp(`/w/${workspace}/${copy.directory}\\?chat=${copy.chatId}$`, 'u'), {
            timeout: 120_000,
          });
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await page.getByText(`Chat of ${copy.name}`, { exact: true }).first().waitFor({ timeout: 120_000 });
          // oxlint-disable-next-line no-await-in-loop -- as above.
          expect(await page.getByText(/doesn't exist|may have been deleted|project not found/iu).count()).toBe(0);
          const held = copy !== project.copies[0] && project.expectedHold !== undefined;
          /* Whether the copy is held is known once History stops loading: a count of 0 after that is not one read
           * while the copy is still opening. */
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await page.getByRole('button', { name: settledHistory }).first().waitFor({ timeout: 120_000 });
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await expect
            .poll(async () => page.getByText(/^Keep in sync with /u).count(), { timeout: 60_000 })
            .toBe(held ? 1 : 0);
        }
      }
    } finally {
      await context.close();
    }
  }, 900_000);
});
