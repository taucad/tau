/* oxlint-disable no-await-in-loop -- Every loop here drives one client, one `git` child or one directory after another on purpose. */
/* oxlint-disable tau-lint/no-direct-indexeddb -- The rows each client keeps are read from its route store itself. */
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { desktopE2EApiUrl } from '#support/config.js';
import type { DesktopSession } from '#support/desktop-app.js';
import { expectCount, expectVisible } from '#support/scenario.js';
import { revisionStatus } from '#support/revisions-pane.js';
import { deleteTauTestUser, seedTauTestUser, tauTestAccount } from '#support/tau-account.js';
import { searchLibrary } from '#support/two-client/browser-client.js';
import {
  basicAuthorization,
  commitAsTauSave,
  forgetSeededProjects,
  launchTauCloudDesktop,
  registerProjectOnRemote,
  runGit,
  seedProPlan,
  tauCloudOwnerIds,
} from '#support/two-client/tau-cloud.js';
import type { TauCloudOwnerIds } from '#support/two-client/tau-cloud.js';

/**
 * Two clients, one shared folder (project identity working-copies blueprint W11; P2 of the duplicate-id report).
 *
 * Two desktop clients of one account, each with a profile of its own, connect the same folder on disk. The folder
 * holds two backed-up projects and a file-manager copy of each, made after the copy's source was backed up and given
 * one more commit of its own, so a sync of the copy would reach the source's cloud repository. Each client lists every
 * directory under keys it minted itself; both hold each copy; neither syncs a held copy; **Keep in sync** chosen in one
 * client is honoured by the other; and **Make a separate project** chosen in one client converges in the other with no
 * second hold (W9, OQ19: the hold lives in the copy's own `.git`).
 */

const projectsUrl = 'app://tau/projects';
const gearName = 'W11 Shared gear';
const bracketName = 'W11 Shared bracket';
const source = 'cube([3, 4, 5]);\n';

/** A project id of the shape the identity record takes: `proj_` and 21 letters or digits. */
const sharedProjectId = (): string => `proj_${randomUUID().replaceAll('-', '').slice(0, 21)}`;

/** One directory of the shared folder, as the clients' rows name it. */
type Place = Readonly<{ directory: string; name: string; isCopy: boolean }>;

const gear: Place = { directory: 'gear', name: gearName, isCopy: false };
const gearCopy: Place = { directory: 'gear copy', name: gearName, isCopy: true };
const bracket: Place = { directory: 'bracket', name: bracketName, isCopy: false };
const bracketCopy: Place = { directory: 'bracket copy', name: bracketName, isCopy: true };
const places = [gear, gearCopy, bracket, bracketCopy] as const;

/** One row of a client's `workingCopies` store, as far as this suite reads it. */
type Row = Readonly<{
  workingCopyId: string;
  projectId: string;
  providerBasePath: string;
  held: boolean;
}>;

let account: ReturnType<typeof tauTestAccount> | undefined;
let bearer = '';
let owner: TauCloudOwnerIds | undefined;
let scratchRoot = '';
let shared = '';
let gearId = '';
let bracketId = '';
/** The commit each copy made on its own after the file-manager copy: it must never reach the source's cloud. */
let gearCopyCommit = '';
let bracketCopyCommit = '';
let first: DesktopSession | undefined;
let second: DesktopSession | undefined;

const required = <T>(value: T | undefined, message: string): T => {
  if (value === undefined) {
    throw new Error(message);
  }
  return value;
};

const cloudUrl = (projectId: string): string => `${desktopE2EApiUrl}/v1/git/${projectId}.git`;
const authorization = (): string => `http.extraHeader=Authorization: ${basicAuthorization(bearer)}`;

/** Run `git` in a directory of the shared folder and return its trimmed output, failing the row on an error. */
const git = async (directory: string, ...args: readonly string[]): Promise<string> => {
  const outcome = await runGit(args, directory);
  expect(outcome.code, `git ${args.join(' ')}: ${outcome.stderr}`).toBe(0);
  return outcome.stdout.trim();
};

/**
 * Seed one backed-up project in the shared folder: authored files, its identity record and a stock-git history
 * recorded as the owner's save, registered on Tau Cloud and pushed there under the reserved `tau` remote.
 */
const seedBackedUpProject = async (directory: string, name: string, projectId: string): Promise<void> => {
  const { userId } = required(owner, 'The account was not seeded.');
  await mkdir(join(directory, '.tau'), { recursive: true });
  await writeFile(
    join(directory, 'tau.json'),
    JSON.stringify({
      $schema: 'https://tau.new/schemas/tau-v1.json',
      name,
      description: 'Two clients on one shared folder',
      tags: [],
      assets: { main: { entryPath: 'main.scad' } },
    }),
  );
  await writeFile(join(directory, 'main.scad'), source);
  await writeFile(join(directory, '.tau/project.json'), `${JSON.stringify({ version: 1, projectId })}\n`);
  await git(directory, 'init', '--quiet', '--initial-branch=main', '.');
  await git(directory, 'add', 'tau.json', 'main.scad');
  const committed = await commitAsTauSave(async (...args) => runGit(args, directory), userId, `${name} seed`);
  expect(committed.code, committed.stderr).toBe(0);
  await git(directory, 'remote', 'add', 'tau', cloudUrl(projectId));
  await registerProjectOnRemote(required(owner, 'The account was not seeded.'), projectId, name);
  await git(directory, '-c', authorization(), 'push', '--quiet', 'tau', 'HEAD:refs/heads/main');
};

/** Copy a directory as a file manager does, `.git` and `.tau` included, and give the copy one commit of its own. */
const copyWithOwnCommit = async (from: string, to: string, title: string): Promise<string> => {
  await cp(from, to, { recursive: true, preserveTimestamps: true });
  await writeFile(join(to, 'main.scad'), `${source}// ${title}\n`);
  await git(to, 'add', 'main.scad');
  const committed = await commitAsTauSave(
    async (...args) => runGit(args, to),
    required(owner, 'The account was not seeded.').userId,
    title,
  );
  expect(committed.code, committed.stderr).toBe(0);
  return git(to, 'rev-parse', 'HEAD');
};

/**
 * Whether Tau Cloud's repository for a project holds a commit: a fresh bare mirror fetches every advertised ref, so
 * a commit is there only when a push made it reachable from one.
 */
const cloudHoldsCommit = async (projectId: string, commit: string): Promise<boolean> => {
  const mirror = await mkdtemp(join(scratchRoot, 'mirror-'));
  try {
    await git(mirror, 'init', '--quiet', '--bare');
    await git(mirror, '-c', authorization(), 'fetch', '--quiet', '--no-tags', cloudUrl(projectId), '+refs/*:refs/*');
    const found = await runGit(['cat-file', '-e', `${commit}^{commit}`], mirror);
    return found.code === 0;
  } finally {
    await rm(mirror, { recursive: true, force: true });
  }
};

/** The copy's hold record, or `undefined` when there is none. */
const holdRecord = async (place: Place): Promise<string | undefined> => {
  try {
    return await readFile(join(shared, place.directory, '.git/tau-cloud-hold.json'), 'utf8');
  } catch {
    return undefined;
  }
};

/** The address of the copy's reserved `tau` remote, or `undefined` when it has none. */
const tauRemoteUrl = async (place: Place): Promise<string | undefined> => {
  const outcome = await runGit(['config', '--get', 'remote.tau.url'], join(shared, place.directory));
  return outcome.code === 0 ? outcome.stdout.trim() : undefined;
};

/** The project id the directory's identity record names. */
const identityOf = async (place: Place): Promise<string | undefined> => {
  try {
    const record = JSON.parse(await readFile(join(shared, place.directory, '.tau/project.json'), 'utf8')) as {
      readonly projectId?: string;
    };
    return record.projectId;
  } catch {
    return undefined;
  }
};

/** Every file under a directory, for the check that no client wrote a working-copy key into the folder. */
const filesUnder = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
};

/** The client's `workingCopies` rows. Runs in its renderer, whose route store is the app's own. */
const readRows = async (page: Page): Promise<Row[]> =>
  page.evaluate(async () => {
    const databases = await indexedDB.databases();
    const name = databases.find((database) => database.name?.endsWith('fs-handles') === true)?.name;
    if (name === undefined) {
      return [];
    }
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.addEventListener('success', () => {
        resolve(request.result);
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('The route store did not open.'));
      });
    });
    try {
      if (!database.objectStoreNames.contains('workingCopies')) {
        return [];
      }
      const rows = await new Promise<unknown[]>((resolve, reject) => {
        const request = database.transaction('workingCopies').objectStore('workingCopies').getAll();
        request.addEventListener('success', () => {
          resolve(request.result as unknown[]);
        });
        request.addEventListener('error', () => {
          reject(request.error ?? new Error('The working-copy rows could not be read.'));
        });
      });
      return rows.map((row) => {
        const { workingCopyId, projectId, providerBasePath, cloudHeld } = row as Readonly<{
          workingCopyId: string;
          projectId: string;
          providerBasePath: string;
          cloudHeld?: unknown;
        }>;
        return { workingCopyId, projectId, providerBasePath, held: cloudHeld !== undefined };
      });
    } finally {
      database.close();
    }
  });

/** The row a client keeps for one directory of the shared folder. */
const rowAt = (rows: readonly Row[], place: Place): Row | undefined =>
  rows.find((row) => row.providerBasePath === place.directory || row.providerBasePath.endsWith(`/${place.directory}`));

/** What each client's rows say about the shared folder, place by place: project, and whether held. */
const rowFacts = async (
  page: Page,
): Promise<Record<string, Readonly<{ projectId: string; held: boolean }> | undefined>> => {
  const rows = await readRows(page);
  return Object.fromEntries(
    places.map((place) => {
      const row = rowAt(rows, place);
      return [place.directory, row === undefined ? undefined : { projectId: row.projectId, held: row.held }];
    }),
  );
};

/** What one client's row says about one directory. */
const factAt = async (
  page: Page,
  place: Place,
): Promise<Readonly<{ projectId: string; held: boolean }> | undefined> => {
  const facts = await rowFacts(page);
  return facts[place.directory];
};

/** Connect the shared folder in a client through the Files page's *Add workspace*, which the dialog stub answers. */
const connectSharedFolder = async (session: DesktopSession): Promise<void> => {
  const { page } = session;
  await page.goto('app://tau/files', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Add workspace' }).first().click();
  await expectVisible(page.getByText(shared).first(), 60_000);
};

/**
 * Open one directory's copy from the library. Both copies of a project carry its name, so the link is told apart by
 * its address: the copy's route ends in a slug made from `… copy`.
 */
const openPlace = async (session: DesktopSession, place: Place): Promise<void> => {
  const { page } = session;
  await searchLibrary(page, { projectsUrl, name: place.name });
  const links = page.getByRole('link', { name: `Open ${place.name}`, exact: true });
  await expectCount(links, 2, 120_000);
  const found = await links.all();
  const hrefs = await Promise.all(found.map(async (link) => (await link.getAttribute('href')) ?? ''));
  const index = hrefs.findIndex((href) => /copy/iu.test(href.split('/').at(-1) ?? '') === place.isCopy);
  expect(index, `${place.directory}: no library link among ${hrefs.join(', ')}`).toBeGreaterThanOrEqual(0);
  await links.nth(index).click();
  await page.waitForURL(/\/w\//u, { timeout: 120_000 });
  /* The workbench has answered once its History chip is there. */
  await expectVisible(page.getByRole('button', { name: /^Open History\./u }), 180_000);
};

/** The held line of an open copy. */
const heldLine = (page: Page, name: string) => page.getByText(`This folder is a copy of ${name}`, { exact: true });

/**
 * No held line shows on a copy that is not held. The copy's revisions have answered once History stops loading, and
 * whether the copy is held is known from then on, so the count is read after that and not after a fixed wait.
 */
const expectNotHeld = async (page: Page, name: string): Promise<void> => {
  await expectVisible(page.getByRole('button', { name: /^Open History\.(?!.*Loading history)/u }).first(), 180_000);
  await expectCount(heldLine(page, name), 0);
};

beforeAll(async () => {
  account = tauTestAccount('shared-folder');
  bearer = await seedTauTestUser(account);
  owner = await tauCloudOwnerIds(account.email);
  await seedProPlan(owner);
  scratchRoot = await mkdtemp(join(tmpdir(), 'tau-shared-folder-'));
  shared = join(scratchRoot, 'shared-folder');
  gearId = sharedProjectId();
  bracketId = sharedProjectId();
  await seedBackedUpProject(join(shared, gear.directory), gearName, gearId);
  await seedBackedUpProject(join(shared, bracket.directory), bracketName, bracketId);
  gearCopyCommit = await copyWithOwnCommit(join(shared, gear.directory), join(shared, gearCopy.directory), 'gear copy');
  bracketCopyCommit = await copyWithOwnCommit(
    join(shared, bracket.directory),
    join(shared, bracketCopy.directory),
    'bracket copy',
  );
  first = await launchTauCloudDesktop(bearer, { pickedDirectories: [shared] });
  second = await launchTauCloudDesktop(bearer, { pickedDirectories: [shared] });
  await connectSharedFolder(first);
  await connectSharedFolder(second);
}, 900_000);

afterAll(async () => {
  await first?.close();
  await second?.close();
  if (account && owner) {
    await forgetSeededProjects(owner);
    await deleteTauTestUser(account.email);
  }
  if (scratchRoot !== '') {
    await rm(scratchRoot, { recursive: true, force: true });
  }
}, 900_000);

afterEach(async ({ task }) => {
  if (task.result?.state === 'fail') {
    const label = task.name.replaceAll(/[^a-zA-Z0-9_-]+/gu, '-').replaceAll(/^-+|-+$/gu, '');
    await Promise.allSettled([first?.capture(`shared-folder-${label}-1`), second?.capture(`shared-folder-${label}-2`)]);
  }
}, 120_000);

describe('two clients on one shared folder', () => {
  it('should list every copy in both clients, each under keys of its own, and hold each byte copy in both', async () => {
    const clients = [
      required(first, 'The first client did not launch.'),
      required(second, 'The second client did not launch.'),
    ];
    const expected = {
      [gear.directory]: { projectId: gearId, held: false },
      [gearCopy.directory]: { projectId: gearId, held: true },
      [bracket.directory]: { projectId: bracketId, held: false },
      [bracketCopy.directory]: { projectId: bracketId, held: true },
    };
    const keys: string[][] = [];
    for (const client of clients) {
      await searchLibrary(client.page, { projectsUrl, name: 'W11 Shared' });
      await expectCount(client.page.getByRole('link', { name: `Open ${gearName}`, exact: true }), 2, 120_000);
      await expectCount(client.page.getByRole('link', { name: `Open ${bracketName}`, exact: true }), 2, 120_000);
      await expect
        .poll(async () => rowFacts(client.page), { message: 'one row per directory, each copy held', timeout: 120_000 })
        .toEqual(expected);
      const rows = await readRows(client.page);
      const own = places.map((place) => required(rowAt(rows, place), `${place.directory} has no row`).workingCopyId);
      expect(new Set(own).size, 'every directory has a key of its own').toBe(places.length);
      keys.push(own);
    }
    /* Each client mints its own keys: none is the other's, and none is written into the folder. */
    const [firstKeys = [], secondKeys = []] = keys;
    expect(firstKeys.filter((key) => secondKeys.includes(key))).toEqual([]);
    for (const file of await filesUnder(shared)) {
      const text = await readFile(file, 'latin1');
      expect(
        [...firstKeys, ...secondKeys].filter((key) => text.includes(key)),
        file,
      ).toEqual([]);
    }
  }, 900_000);

  it('should hold the copy in both clients when each opens it, and sync it from neither', async () => {
    const one = required(first, 'The first client did not launch.');
    const two = required(second, 'The second client did not launch.');

    /* The source syncs as any project does, so a client that syncs the copy would be seen doing so. */
    await openPlace(one, gear);
    await expect
      .poll(async () => (await revisionStatus(one.page).textContent()) ?? '', { timeout: 180_000 })
      .toContain('Backed up');
    await expectCount(heldLine(one.page, gearName), 0);

    await openPlace(one, gearCopy);
    await expectVisible(heldLine(one.page, gearName), 120_000);
    /* The first open records the hold in the copy's own `.git` and removes its cloud remote (OQ19). */
    await expect.poll(async () => holdRecord(gearCopy), { timeout: 60_000 }).toBeDefined();
    await expect.poll(async () => tauRemoteUrl(gearCopy), { timeout: 60_000 }).toBeUndefined();

    await openPlace(two, gearCopy);
    await expectVisible(heldLine(two.page, gearName), 120_000);
    expect(await tauRemoteUrl(gearCopy)).toBeUndefined();

    /* Both clients have held the copy open for a while: its own commit never reached the source's cloud. */
    await delay(15_000);
    expect(await cloudHoldsCommit(gearId, gearCopyCommit)).toBe(false);
    expect(await holdRecord(gearCopy)).toBeDefined();
  }, 900_000);

  it('should honour Keep in sync chosen in one client in the other', async () => {
    const one = required(first, 'The first client did not launch.');
    const two = required(second, 'The second client did not launch.');

    await openPlace(one, bracketCopy);
    await expectVisible(heldLine(one.page, bracketName), 120_000);
    await expect.poll(async () => holdRecord(bracketCopy), { timeout: 60_000 }).toBeDefined();
    expect(await cloudHoldsCommit(bracketId, bracketCopyCommit)).toBe(false);

    await openPlace(two, bracketCopy);
    await expectVisible(heldLine(two.page, bracketName), 120_000);
    await two.page.getByRole('button', { name: `Keep in sync with ${bracketName}`, exact: true }).click();
    await expectCount(heldLine(two.page, bracketName), 0, 120_000);
    /* The record is gone and the copy's own cloud remote is back (W9). */
    await expect.poll(async () => holdRecord(bracketCopy), { timeout: 60_000 }).toBeUndefined();
    await expect.poll(async () => tauRemoteUrl(bracketCopy), { timeout: 60_000 }).toBe(cloudUrl(bracketId));

    /* The other client, which held the copy, opens it again: not held, and its row no longer holds it. */
    await openPlace(one, bracketCopy);
    await expectNotHeld(one.page, bracketName);
    await searchLibrary(one.page, { projectsUrl, name: bracketName });
    await expect
      .poll(async () => factAt(one.page, bracketCopy), { timeout: 120_000 })
      .toEqual({ projectId: bracketId, held: false });
    expect(await holdRecord(bracketCopy)).toBeUndefined();
  }, 900_000);

  it('should converge Make a separate project chosen in one client in the other, with no second hold', async () => {
    const one = required(first, 'The first client did not launch.');
    const two = required(second, 'The second client did not launch.');

    await openPlace(one, gearCopy);
    await expectVisible(heldLine(one.page, gearName), 120_000);
    await one.page.getByRole('button', { name: 'Make a separate project', exact: true }).click();
    await expectCount(heldLine(one.page, gearName), 0, 120_000);
    /* The copy takes a project id of its own, and its first open under it deletes the record. */
    await expect.poll(async () => identityOf(gearCopy), { timeout: 120_000 }).not.toBe(gearId);
    const separatedId = required(await identityOf(gearCopy), 'The separated copy has no identity record.');
    expect(separatedId).toMatch(/^proj_[a-zA-Z0-9]{21}$/u);
    await expect.poll(async () => holdRecord(gearCopy), { timeout: 120_000 }).toBeUndefined();

    /* The other client reads the copy as the project it became, holds it no longer, and does not hold it again. Only
     * the gear places are read: the bracket copy's state belongs to the Keep in sync case, so this case passes alone. */
    await searchLibrary(two.page, { projectsUrl, name: gearName });
    await expect
      .poll(
        async () => {
          const facts = await rowFacts(two.page);
          return { [gear.directory]: facts[gear.directory], [gearCopy.directory]: facts[gearCopy.directory] };
        },
        { timeout: 120_000 },
      )
      .toEqual({
        [gear.directory]: { projectId: gearId, held: false },
        [gearCopy.directory]: { projectId: separatedId, held: false },
      });
    await openPlace(two, gearCopy);
    await expectNotHeld(two.page, gearName);
    expect(await holdRecord(gearCopy)).toBeUndefined();
    expect(await identityOf(gearCopy)).toBe(separatedId);

    /* The source is untouched in both clients, and the copy's commit still never reached the source's cloud. */
    for (const client of [one, two]) {
      await searchLibrary(client.page, { projectsUrl, name: gearName });
      await expect
        .poll(async () => factAt(client.page, gear), { timeout: 120_000 })
        .toEqual({ projectId: gearId, held: false });
    }
    expect(await identityOf(gear)).toBe(gearId);
    expect(await tauRemoteUrl(gear)).toBe(cloudUrl(gearId));
    expect(await cloudHoldsCommit(gearId, gearCopyCommit)).toBe(false);
  }, 900_000);
});
