/**
 * W11, the working-copies migration in the built app (project identity blueprint, Migration of existing profiles; I7,
 * I8; OQ13). The same check runs against taucad.dev from `working-copies-migration.staging.test.ts`.
 *
 * The app starts once on a fresh origin, so its databases exist at their current versions. On a static file of the
 * origin, where no app runs, a pre-W7 profile in the operator diagnostic's shape is seeded (`#support/
 * working-copies-migration.js`): the route store back at version 4 with one `configs` row per project, the five pairs'
 * Home copies bound, and the library rows, layouts, drafts and cloud intents keyed by project id. Then the app opens
 * the library, which upgrades the store and runs its first discovery pass.
 */
import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';
import {
  appDatabasesExist,
  migrationCopies,
  migrationFailures,
  migrationProfile,
  readMigratedState,
  seedPreWorkingCopiesProfile,
} from '#support/working-copies-migration.js';
import type { MigratedState } from '#support/working-copies-migration.js';

const profile = migrationProfile;
const copies = migrationCopies(profile);
const linkTo = (name: string) => selectors.getByRole('link', { name: `Open ${name}`, exact: true }).first();

const readState = async (): Promise<MigratedState> => target.evaluate(readMigratedState, profile);
/** History's trigger once the copy's revisions have answered: any place and status but loading. */
const settledHistory = /^Open History\.(?!.*Loading history)/u;

test('upgrades an operator-shaped pre-W7 profile to one row per directory, holds by evidence and opens every copy', async () => {
  await target.setViewport({ width: 1440, height: 900 });
  /* The app's first start on this origin creates its databases. */
  await target.navigate('/projects');
  await expect.poll(async () => target.evaluate(appDatabasesExist), { timeout: 60_000 }).toBe(true);

  /* Seed the older build's profile where no app runs. */
  await target.navigate('/robots.txt');
  await target.evaluate(seedPreWorkingCopiesProfile, profile);
  const before = await readState();
  expect(before.version).toBe(4);
  expect(before.rows).toEqual([]);

  /* The upgrade and the first pass: every directory lists as its own row, with no conflict card. */
  await target.navigate('/projects');
  for (const copy of copies.filter((candidate) => candidate.inTrash !== true)) {
    // oxlint-disable-next-line no-await-in-loop -- each row is awaited in turn; the first wait covers the pass.
    await target.expectVisible(linkTo(copy.name), 60_000);
  }
  await target.expectCount(selectors.getByRole('group', { name: 'Project conflicts' }), 0);
  await target.expectCount(selectors.getByText('Use this folder'), 0);
  await expect
    .poll(
      async () => {
        const state = await readState();
        return state.rows.length;
      },
      { timeout: 30_000 },
    )
    .toBe(copies.length);
  const after = await readState();
  expect(migrationFailures(profile, before, after)).toEqual([]);

  /* A twin another client moved to Trash lists in Trash, by its own directory's mirror. */
  for (const copy of copies.filter((candidate) => candidate.inTrash === true)) {
    // oxlint-disable-next-line no-await-in-loop -- one Trash page per copy.
    await target.navigate('/projects?trash=1');
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await target.expectVisible(selectors.getByRole('button', { name: `Actions for ${copy.name}` }), 60_000);
  }

  /* A second start changes nothing. */
  await target.reload();
  await target.navigate('/projects');
  await target.expectVisible(linkTo(copies[0]!.name), 60_000);
  const again = await readState();
  expect(again.rows).toEqual(after.rows);
  expect(migrationFailures(profile, before, again)).toEqual([]);

  /* Every copy of a pair opens by its own key, at its own URL, with its own chat; the migrated copy with the layout it
   * kept (its focused chat), and a held twin with the choice OQ1 rules (I7, I8). */
  for (const project of profile.projects.filter((candidate) => candidate.copies.length > 1)) {
    for (const copy of project.copies.filter((candidate) => candidate.inTrash !== true)) {
      // oxlint-disable-next-line no-await-in-loop -- one project open at a time.
      await target.navigate('/projects');
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await target.click(linkTo(copy.name));
      const workspace = copy.root === 'home' ? 'home' : profile.folderName;
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await target.expectUrl(new RegExp(`/w/${workspace}/${copy.directory}\\?chat=${copy.chatId}$`, 'u'), 60_000);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await target.expectVisible(selectors.getByText(`Chat of ${copy.name}`, { exact: true }).first(), 60_000);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await target.expectCount(selectors.getByText(/doesn't exist|may have been deleted|project not found/iu), 0);
      const held = copy !== project.copies[0] && project.expectedHold !== undefined;
      /* The copy's revisions have answered once History stops loading: whether it is held is known from then on, so a
       * copy with no choice line is one the open did not hold, not one still opening. */
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await target.expectVisible(selectors.getByRole('button', { name: settledHistory }).first(), 120_000);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await target.expectCount(selectors.getByText(/^Keep in sync with /u), held ? 1 : 0, 30_000);
    }
  }
}, 900_000);
