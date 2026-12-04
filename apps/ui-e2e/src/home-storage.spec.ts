/* oxlint-disable tau-lint/no-direct-indexeddb -- These rows hold the handle database open from a second tab. */
import { describe, expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { readProjectStorageState } from '#support/project-storage-state.js';

const createHomeProject = async (name: string): Promise<void> => {
  await target.navigate('/projects/new');
  await target.expectVisible(selectors.getByRole('button', { name: 'Create in Home' }), 60_000);
  await target.fill(selectors.getByLabelText('Project Name *'), name);
  await target.click(selectors.getByRole('button', { name: /Create Project/u }));
  await target.expectUrl(/\/w\/home\/[^/]+$/u, 60_000);
};

describe('Home storage engine selection', () => {
  test('prefers and pins OPFS when sync access handles are available', async () => {
    await createHomeProject('OPFS Home Browser Test');

    const state = await readProjectStorageState();
    expect({ pin: state.pin, projectBackends: state.configs.map(({ backend }) => backend) }).toEqual({
      pin: 'opfs',
      projectBackends: ['opfs'],
    });
  });

  test('degrades and pins IndexedDB when the OPFS requirement probe is unavailable', async () => {
    await target.addInitScript(() => {
      Object.defineProperty(navigator.storage, 'getDirectory', { configurable: true, value: undefined });
    });
    await createHomeProject('IndexedDB Home Browser Test');

    const state = await readProjectStorageState();
    expect({ pin: state.pin, projectBackends: state.configs.map(({ backend }) => backend) }).toEqual({
      pin: 'indexeddb',
      projectBackends: ['indexeddb'],
    });
  });
});

const databasePanel = selectors.getByRole('alert', { name: "Tau's local database is unavailable" });

/**
 * In the second tab: hold the handle database open at `version` and never yield, as a tab running another build of
 * Tau does. A version below the current one is what an older build holds; recreating the database at it is the only
 * way a newer profile can be held there. A higher version leaves the page's own open with `VersionError`.
 *
 * Both tabs stand on a static file while the database is replaced: a live Tau page in either one reopens the database
 * at the current version the moment it is deleted, and the hold then fails or holds nothing.
 */
const holdHandleDatabase = async (version: number): Promise<void> => {
  await target.navigate('/robots.txt');
  await target.openSecondary('/robots.txt');
  await target.evaluate(
    async (heldVersion) => {
      const databases = await indexedDB.databases();
      const name = databases.find((database) => database.name?.endsWith('fs-handles'))?.name;
      if (name === undefined) {
        throw new Error('The handle database does not exist yet');
      }
      if (heldVersion < 4) {
        await new Promise<void>((resolve, reject) => {
          const deletion = indexedDB.deleteDatabase(name);
          deletion.addEventListener('success', () => {
            resolve();
          });
          deletion.addEventListener('error', () => {
            reject(deletion.error ?? new Error('delete failed'));
          });
        });
      }
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(name, heldVersion);
        request.addEventListener('upgradeneeded', () => {
          const keyPaths: Record<string, string | undefined> = {
            handles: undefined,
            configs: 'projectId',
            workspaces: 'workspaceId',
            meta: 'key',
          };
          for (const [store, keyPath] of Object.entries(keyPaths)) {
            if (!request.result.objectStoreNames.contains(store)) {
              request.result.createObjectStore(store, keyPath === undefined ? undefined : { keyPath });
            }
          }
        });
        request.addEventListener('success', () => {
          (globalThis as { heldDatabase?: IDBDatabase }).heldDatabase = request.result;
          resolve();
        });
        request.addEventListener('error', () => {
          reject(request.error ?? new Error('hold failed'));
        });
      });
    },
    version,
    'secondary',
  );
};

/**
 * In the second tab: start an upgrade of the handle database and never let it finish, as a tab of another build of Tau
 * stuck mid-upgrade does. The page's own open queues behind it and answers nothing, so it gives up at its deadline with
 * `DatabaseOpenTimeoutError`: a database that cannot be opened for a reason Tau cannot name, which is the failure the
 * panel offers a reset for (D3). Closing the second tab aborts the upgrade, and the database is left as it was.
 */
const stallHandleDatabaseUpgrade = async (): Promise<void> => {
  await target.navigate('/robots.txt');
  await target.openSecondary('/robots.txt');
  await target.evaluate(
    async () => {
      const databases = await indexedDB.databases();
      const database = databases.find((entry) => entry.name?.endsWith('fs-handles'));
      if (database?.name === undefined || database.version === undefined) {
        throw new Error('The handle database does not exist yet');
      }
      const { name, version } = database;
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(name, version + 1);
        request.addEventListener('upgradeneeded', () => {
          /* Keep the upgrade transaction busy for as long as this tab lives. */
          const store = request.transaction!.objectStore('meta');
          const spin = (): void => {
            store.get('stalled-upgrade').addEventListener('success', spin);
          };
          spin();
          resolve();
        });
        request.addEventListener('success', () => {
          reject(new Error('The stalled upgrade finished'));
        });
        request.addEventListener('error', () => {
          reject(request.error ?? new Error('stall failed'));
        });
      });
    },
    undefined,
    'secondary',
  );
};

/* T-B5.7 (B5). */
describe('Home storage when the handle database cannot be opened', () => {
  test('shows the blocked copy while another tab holds the database, and opens Home once it closes', async () => {
    await createHomeProject('Blocked Home Browser Test');
    await holdHandleDatabase(3);

    await target.navigate('/');
    await target.expectVisible(databasePanel, 30_000);
    await target.expectVisible(selectors.getByText(/close the other Tau window/iu));
    await target.closeSecondary();
    await target.click(databasePanel.getByRole('button', { name: 'Try again' }));
    await target.expectHidden(databasePanel, 30_000);
  });

  test('says Update Tau, and offers no reset, while a newer Tau holds the database (D3)', async () => {
    await createHomeProject('Newer Home Browser Test');
    await holdHandleDatabase(5);

    await target.navigate('/');
    await target.expectVisible(databasePanel, 30_000);
    await target.expectContainingText(databasePanel, 'A newer Tau opened the database this device keeps.');
    await target.expectVisible(databasePanel.getByRole('button', { name: 'Update Tau', exact: true }));
    /* The database is not damaged, only newer: a reset would only lose the folders, and trying again meets it again. */
    await target.expectCount(databasePanel.getByRole('button', { name: 'Reset folder list' }), 0);
    await target.expectCount(databasePanel.getByRole('button', { name: 'Try again' }), 0);
    await target.closeSecondary();
  });

  test("offers Reset folder list with Home's engine mirror, and the reset keeps Home on the same engine", async () => {
    await createHomeProject('Mirrored Home Browser Test');
    await stallHandleDatabaseUpgrade();

    await target.navigate('/');
    /* Each open of the database waits out its 5 s deadline (`database-open-deadline.ts`) before the start goes on with
     * Home alone, and the start reads it several times on the way: about 22 s locally. */
    await target.expectVisible(databasePanel, 60_000);
    await target.expectContainingText(databasePanel, "Tau couldn't open the database this device keeps.");
    await target.expectVisible(databasePanel.getByRole('button', { name: 'Try again' }));
    await target.closeSecondary();
    await target.click(databasePanel.getByRole('button', { name: 'Reset folder list' }));
    /* Every folder this browser connected is forgotten with the database, so the panel asks first. */
    await target.expectContainingText(databasePanel, 'Reset the folder list?');
    await target.click(databasePanel.getByRole('button', { name: 'Reset and reload' }));
    await target.expectHidden(databasePanel, 60_000);

    const state = await readProjectStorageState();
    expect(state.pin).toBe('opfs');
  });

  test("offers no reset without Home's engine mirror", async () => {
    await createHomeProject('Unmirrored Home Browser Test');
    await target.evaluate(() => {
      localStorage.removeItem('tau:home-backend');
    });
    await stallHandleDatabaseUpgrade();

    await target.navigate('/');
    /* The same failure that offers the reset above, without the mirror: Home's engine is not guessed (S37), so Home
     * does not open, and there is nothing to reset to. */
    const homeUnavailable = selectors.getByRole('alert', { name: "Couldn't open Home" });
    await target.expectVisible(homeUnavailable, 60_000);
    await target.expectVisible(homeUnavailable.getByRole('button', { name: 'Try again' }));
    await target.expectCount(databasePanel, 0);
    await target.expectCount(selectors.getByRole('button', { name: 'Reset folder list' }), 0);
    await target.closeSecondary();
  });
});
