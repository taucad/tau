// oxlint-disable-next-line import/no-unassigned-import -- side-effect import polyfills IndexedDB for tests
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { idPrefix } from '@taucad/types/constants';

import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { appMetaConfig } from '@taucad/ui-core/constants/meta.constants';
import type * as HandleStore from '#filesystem/handle-store.js';
import type * as HeldCopyRows from '#filesystem/held-copy-rows.js';
import type * as WorkingCopyRowModule from '#filesystem/working-copy-row.js';
import { workingCopyLocatorKey } from '#filesystem/working-copy-row.js';
import { testWorkspaceId } from '#testing/workspace-id.fixture.js';
import { exampleId } from '@taucad/ids/testing';

vi.mock('@taucad/ui-core/lib/build-target', () => ({ isDesktopTarget: false }));

/** A fixed id of a prefix, as `@taucad/ids/testing` spells one: the prefix and 21 copies of one letter. */
const examplePrefixedId = (prefix: string, letter: string): string => `${prefix}_${letter.repeat(21)}`;

const dbName = `${appMetaConfig.databasePrefix}fs-handles`;
const projectA = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'a'));
const projectB = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'b'));
const mintedKey = workingCopyIdSchema.parse(examplePrefixedId(idPrefix.workingCopy, 'k'));

type V4Config = Readonly<Record<string, unknown>>;

const requestDone = async <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('request failed'));
    });
  });

const open = async (version?: number, upgrade?: (db: IDBDatabase) => void): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = version === undefined ? indexedDB.open(dbName) : indexedDB.open(dbName, version);
    request.addEventListener('upgradeneeded', () => upgrade?.(request.result));
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('open failed'));
    });
  });

const writeAll = async (db: IDBDatabase, store: string, values: readonly unknown[]): Promise<void> => {
  const tx = db.transaction(store, 'readwrite');
  for (const value of values) {
    tx.objectStore(store).put(value);
  }
  await new Promise<void>((resolve, reject) => {
    tx.addEventListener('complete', () => {
      resolve();
    });
    tx.addEventListener('error', () => {
      reject(tx.error ?? new Error('write failed'));
    });
  });
};

/** A fresh profile; with `v4`, one an older build left at version 4 holding these route rows. */
const loadStore = async (
  v4?: readonly V4Config[],
): Promise<typeof HandleStore & typeof HeldCopyRows & Pick<typeof WorkingCopyRowModule, 'knownWorkingCopy'>> => {
  globalThis.indexedDB = new IDBFactory();
  if (v4 !== undefined) {
    const db = await open(4, (created) => {
      created.createObjectStore('handles');
      created.createObjectStore('configs', { keyPath: 'projectId' });
      created.createObjectStore('workspaces', { keyPath: 'workspaceId' });
      created.createObjectStore('meta', { keyPath: 'key' });
    });
    await writeAll(db, 'configs', v4);
    db.close();
  }
  vi.resetModules();
  const store = await import('#filesystem/handle-store.js');
  /* The held copy's row writes (W9) live beside the store and write its database. */
  const heldCopyRows = await import('#filesystem/held-copy-rows.js');
  const { knownWorkingCopy } = await import('#filesystem/working-copy-row.js');
  await store.pinHomeStorageBackend('indexeddb');
  return { ...store, ...heldCopyRows, knownWorkingCopy };
};

type Store = Awaited<ReturnType<typeof loadStore>>;

/** Each registration's row, or `undefined` for one skipped. */
const register = async (
  store: Pick<Store, 'registerWorkingCopies'>,
  registrations: Parameters<Store['registerWorkingCopies']>[0],
): Promise<Array<WorkingCopyRowModule.WorkingCopyRow | undefined>> => {
  const outcomes = await store.registerWorkingCopies(registrations);
  return outcomes.map((outcome) => ('row' in outcome ? outcome.row : undefined));
};

/** A row's hold, read back. */
const holdOf = async (store: Pick<Store, 'getProjectFileSystemConfig'>, key: string) => {
  const row = await store.getProjectFileSystemConfig(key);
  return row?.cloudHeld;
};

const rawAll = async (store: string): Promise<unknown[]> => {
  const db = await open();
  try {
    const rows: unknown[] = await requestDone(db.transaction(store, 'readonly').objectStore(store).getAll());
    return rows;
  } finally {
    db.close();
  }
};

const rawPut = async (value: unknown): Promise<void> => {
  const db = await open();
  try {
    await writeAll(db, 'workingCopies', [value]);
  } finally {
    db.close();
  }
};

const home = (projectId: string, providerBasePath: string): HandleStore.ProjectFileSystemConfig => ({
  projectId: exampleId(projectIdSchema, projectId),
  backend: 'indexeddb',
  providerBasePath,
});

describe('fs-handles v5: the working-copies store', () => {
  describe('the upgrade from v4 (OQ13)', () => {
    it('should copy each route row as a migrated row keyed by its project id and leave configs in place', async () => {
      const v4 = [home(projectA, 'alpha'), home(projectB, '/beta')];
      const store = await loadStore(v4);

      const rows = await store.getAllProjectFileSystemConfigs();

      expect(rows.toSorted((left, right) => left.projectId.localeCompare(right.projectId))).toEqual([
        {
          backend: 'indexeddb',
          providerBasePath: 'alpha',
          projectId: projectA,
          workingCopyId: projectA,
          origin: 'migrated',
        },
        {
          backend: 'indexeddb',
          providerBasePath: 'beta',
          projectId: projectB,
          workingCopyId: projectB,
          origin: 'migrated',
        },
      ]);
      /* The route of a migrated row is exactly the directory the old route bound (Route resolution). */
      const { projects } = await store.getProjectRootConfigs();
      expect(projects.map(({ routeId, projectId }) => [routeId, projectId])).toEqual(
        expect.arrayContaining([
          [projectA, projectA],
          [projectB, projectB],
        ]),
      );
      /* `configs` is kept, as written, for one release: the source to repair from. */
      expect(await rawAll('configs')).toEqual(expect.arrayContaining(v4));
    });

    it('should keep the first of two route rows naming one directory, never aborting the upgrade', async () => {
      const store = await loadStore([home(projectA, 'shared'), home(projectB, 'shared')]);

      const rows = await store.getAllProjectFileSystemConfigs();

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ providerBasePath: 'shared', origin: 'migrated' });
    });

    it('should record the route row it did not carry, so a pass can sweep its device state, until settled', async () => {
      const store = await loadStore([home(projectA, 'shared'), home(projectB, 'shared')]);
      const [kept] = await store.getAllProjectFileSystemConfigs();
      const droppedId = kept!.projectId === projectA ? projectB : projectA;

      const dropped = await store.getUpgradeDroppedWorkingCopies();

      expect(dropped).toEqual([{ ...home(droppedId, 'shared'), workingCopyId: droppedId, origin: 'migrated' }]);
      await store.settleUpgradeDroppedWorkingCopies(dropped.map(({ workingCopyId }) => workingCopyId));
      expect(await store.getUpgradeDroppedWorkingCopies()).toEqual([]);
    });

    it('should carry a webaccess route row whose workspace id does not parse, as written (OQ-B6)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const loose = { projectId: projectA, backend: 'webaccess', workspaceId: 'wsp_loose', providerBasePath: 'alpha' };
      const store = await loadStore([loose, home(projectB, 'beta')]);

      /* The row is set aside by the readers, alone: the other row still lists. */
      const rows = await store.getAllProjectFileSystemConfigs();
      expect(rows.map(({ projectId }) => projectId)).toEqual([projectB]);
      expect(await rawAll('workingCopies')).toEqual(
        expect.arrayContaining([
          {
            ...loose,
            workingCopyId: projectA,
            origin: 'migrated',
            locator: 'webaccess\u0000wsp_loose\u0000alpha',
          },
        ]),
      );
      warn.mockRestore();
    });

    it('should carry no route row whose project id does not parse', async () => {
      const store = await loadStore([{ projectId: 'not-a-project', backend: 'indexeddb', providerBasePath: 'x' }]);

      expect(await store.getAllProjectFileSystemConfigs()).toEqual([]);
    });
  });

  describe('the two indexes (I2)', () => {
    it('should hold any number of rows for one project and refuse a second row for one directory', async () => {
      const store = await loadStore();
      const [first] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);
      const [second] = await register(store, [{ location: home(projectA, 'two'), origin: 'discovered' }]);

      const copies = await store.getWorkingCopiesOfProject(projectA);
      expect(copies.map(({ workingCopyId }) => workingCopyId).toSorted()).toEqual(
        [first!.workingCopyId, second!.workingCopyId].toSorted(),
      );
      await expect(
        store.setProjectFileSystemConfig({ ...second!, workingCopyId: mintedKey, providerBasePath: 'one' }),
      ).rejects.toThrow();
      expect(await store.getAllProjectFileSystemConfigs()).toHaveLength(2);
    });
  });

  describe('reading a row', () => {
    it('should ignore a field it does not know and never reject a row for it (FW7 review R1)', async () => {
      const store = await loadStore();
      await rawPut({
        ...home(projectA, 'alpha'),
        workingCopyId: mintedKey,
        origin: 'discovered',
        locator: 'indexeddb\u0000\u0000alpha',
        identityHead: { size: 3, mtimeMs: 4 },
      });

      const row = await store.getProjectFileSystemConfig(mintedKey);

      expect(row).toEqual({ ...home(projectA, 'alpha'), workingCopyId: mintedKey, origin: 'discovered' });
      /* A write that is not a re-point keeps it: the stored value is spread. */
      await store.recordWorkingCopyOpened(mintedKey, { recordDevices: { current: ['d1'], retired: [] } });
      expect(await rawAll('workingCopies')).toEqual([
        expect.objectContaining({ identityHead: { size: 3, mtimeMs: 4 } }),
      ]);
    });

    it('should read a key shaped like a project id only on a migrated row (OQ3, I15)', async () => {
      const store = await loadStore();
      await rawPut({ ...home(projectA, 'a'), workingCopyId: projectA, origin: 'discovered', locator: 'x' });
      expect(await store.getAllProjectFileSystemConfigs()).toEqual([]);

      await rawPut({ ...home(projectB, 'b'), workingCopyId: projectA, origin: 'migrated', locator: 'y' });
      expect(await store.getAllProjectFileSystemConfigs()).toEqual([]);
    });

    it('should set aside a row whose workspace id does not parse, warning once per key and keeping it', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const store = await loadStore();
      const loose = {
        projectId: projectA,
        backend: 'webaccess',
        workspaceId: 'not-a-workspace',
        providerBasePath: 'a',
        workingCopyId: mintedKey,
        origin: 'discovered',
        locator: 'webaccess\u0000not-a-workspace\u0000a',
      };
      await rawPut(loose);
      const [kept] = await register(store, [{ location: home(projectB, 'b'), origin: 'discovered' }]);

      expect(await store.getAllProjectFileSystemConfigs()).toEqual([kept]);
      expect(await store.getProjectFileSystemConfig(mintedKey)).toBeUndefined();

      const setAside = warn.mock.calls.filter(([message]) => String(message).includes('workspace id is not'));
      expect(setAside).toEqual([[expect.any(String), mintedKey]]);
      expect(await rawAll('workingCopies')).toEqual(expect.arrayContaining([loose]));
      warn.mockRestore();
    });

    it('should remember the keys of every row it read, for a surface that holds only a route key', async () => {
      const store = await loadStore();
      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);
      vi.resetModules();

      await store.getAllProjectFileSystemConfigs();

      expect(store.knownWorkingCopy(row!.workingCopyId)).toEqual({
        workingCopyId: row!.workingCopyId,
        projectId: projectA,
      });
    });
  });

  describe('registration (OQ3, OQ21, OQ23)', () => {
    it('should mint a key with its own prefix for a new directory', async () => {
      const store = await loadStore();

      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);

      expect(workingCopyIdSchema.safeParse(row!.workingCopyId).success).toBe(true);
      expect(row).toMatchObject({ projectId: projectA, origin: 'discovered', providerBasePath: 'one' });
    });

    it('should read by locator and add in one transaction, so two tabs agree on one key', async () => {
      const store = await loadStore();
      /* A second tab: its own module, so its own database connection and its own in-page write chain; only the store's
       * one transaction orders the two registrations. */
      vi.resetModules();
      const otherTab = await import('#filesystem/handle-store.js');
      const registration = { location: home(projectA, 'one'), origin: 'discovered' } as const;

      const [[first], [second]] = await Promise.all([
        register(store, [registration]),
        register(otherTab, [registration]),
      ]);

      expect(second!.workingCopyId).toBe(first!.workingCopyId);
      expect(await store.getAllProjectFileSystemConfigs()).toHaveLength(1);
      expect(await otherTab.getAllProjectFileSystemConfigs()).toHaveLength(1);
    });

    it('should add a hold to a row already there that has never opened, and leave an opened one', async () => {
      const store = await loadStore();
      const [fresh, opened] = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered' },
        { location: home(projectA, 'two'), origin: 'discovered', cloudHeld: { devices: ['d0'] } },
      ]);
      await store.recordWorkingCopyOpened(opened!.workingCopyId, { recordDevices: { current: ['d1'], retired: [] } });

      const outcomes = await store.registerWorkingCopies([
        { location: home(projectA, 'one'), origin: 'discovered', cloudHeld: { devices: ['d1'] } },
        { location: home(projectA, 'two'), origin: 'discovered', cloudHeld: { devices: ['d1'] } },
      ]);

      expect(outcomes.map(({ status }) => status)).toEqual(['existing', 'existing']);
      expect(await holdOf(store, fresh!.workingCopyId)).toEqual({ devices: ['d1'] });
      expect(await holdOf(store, opened!.workingCopyId)).toBeUndefined();
      /* Holds only add: a registration with none leaves the one there. */
      await store.registerWorkingCopies([{ location: home(projectA, 'one'), origin: 'discovered' }]);
      expect(await holdOf(store, fresh!.workingCopyId)).toEqual({ devices: ['d1'] });
    });

    it('should skip a directory another project’s row names, and let only a create replace that row', async () => {
      const store = await loadStore();
      const [stale] = await register(store, [{ location: home(projectB, 'one'), origin: 'discovered' }]);

      const [discovered] = await store.registerWorkingCopies([
        { location: home(projectA, 'one'), origin: 'discovered' },
      ]);
      expect(discovered).toEqual({ status: 'skipped', occupant: stale });
      expect(await store.getAllProjectFileSystemConfigs()).toEqual([stale]);

      const [created] = await store.registerWorkingCopies([
        { location: home(projectA, 'one'), origin: 'created', recoveredKey: mintedKey },
      ]);
      expect(created).toMatchObject({
        status: 'registered',
        row: { workingCopyId: mintedKey, projectId: projectA },
        replaced: stale!.workingCopyId,
      });
      const rows = await store.getAllProjectFileSystemConfigs();
      expect(rows.map(({ workingCopyId }) => workingCopyId)).toEqual([mintedKey]);
      expect(store.knownWorkingCopy(stale!.workingCopyId)).toBeUndefined();
      /* Recorded in the same transaction, marked replaced, so a release that fails after it commits is reached by a
       * retry; and while no row holds its key. */
      expect(await store.getUpgradeDroppedWorkingCopies()).toEqual([{ ...stale, reason: 'replaced' }]);
      expect(await store.getHeldWorkingCopyKeys([stale!.workingCopyId, mintedKey])).toEqual(new Set([mintedKey]));
    });

    it('should never give a create a directory another tab registered first under a minted key', async () => {
      const store = await loadStore();
      /* A second tab: its own module, so its own connection. Its pass found the create's committed directory before
       * the create's commit registered it, and registered it under a minted key. Its open is stored on the row only
       * after the open, so a row with no devices may still be open there: the commit is refused the directory. */
      vi.resetModules();
      const otherTab = await import('#filesystem/handle-store.js');
      const [minted] = await register(otherTab, [
        { location: home(projectA, 'one'), origin: 'discovered', cloudHeld: { devices: ['d0'] } },
      ]);
      expect(minted!.workingCopyId).not.toBe(mintedKey);

      const [committed] = await store.registerWorkingCopies([
        { location: home(projectA, 'one'), origin: 'created', recoveredKey: mintedKey },
      ]);

      expect(committed).toEqual({ status: 'existing', row: minted });
      expect(await otherTab.getAllProjectFileSystemConfigs()).toEqual([minted]);
      expect(await store.getUpgradeDroppedWorkingCopies()).toEqual([]);
    });

    it('should keep a row another tab registered at a create’s directory, opened or created', async () => {
      const store = await loadStore();
      vi.resetModules();
      const otherTab = await import('#filesystem/handle-store.js');
      const [opened, created] = await register(otherTab, [
        { location: home(projectA, 'one'), origin: 'discovered' },
        { location: home(projectA, 'two'), origin: 'created' },
      ]);
      await otherTab.recordWorkingCopyOpened(opened!.workingCopyId, {
        recordDevices: { current: ['d1'], retired: [] },
      });

      const outcomes = await store.registerWorkingCopies([
        { location: home(projectA, 'one'), origin: 'created', recoveredKey: mintedKey },
        { location: home(projectA, 'two'), origin: 'created', recoveredKey: mintedKey },
      ]);

      expect(outcomes).toMatchObject([
        { status: 'existing', row: { workingCopyId: opened!.workingCopyId } },
        { status: 'existing', row: { workingCopyId: created!.workingCopyId } },
      ]);
    });

    it('should skip a directory whose stored row it cannot read and register the rest of the batch', async () => {
      const store = await loadStore();
      const unreadable = {
        ...home(projectA, 'one'),
        workingCopyId: mintedKey,
        origin: 'a later origin',
        locator: 'indexeddb\u0000\u0000one',
      };
      await rawPut(unreadable);

      const outcomes = await store.registerWorkingCopies([
        { location: home(projectA, 'one'), origin: 'discovered' },
        { location: home(projectA, 'two'), origin: 'discovered' },
      ]);

      expect(outcomes.map(({ status }) => status)).toEqual(['skipped', 'registered']);
      expect(await rawAll('workingCopies')).toContainEqual(unreadable);
      expect(await rawAll('workingCopies')).toHaveLength(2);
    });

    it('should take back a key the library-state row still holds, and mint when a live row holds it', async () => {
      const store = await loadStore();
      const [recovered] = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered', recoveredKey: mintedKey },
      ]);
      const [minted] = await register(store, [
        { location: home(projectA, 'two'), origin: 'discovered', recoveredKey: mintedKey },
      ]);

      expect(recovered!.workingCopyId).toBe(mintedKey);
      expect(minted!.workingCopyId).not.toBe(mintedKey);
    });

    it("should bring a recovered project-id key back as a migrated row's (OQ21)", async () => {
      const store = await loadStore();
      const recoveredKey = store.migratedWorkingCopyRow(home(projectA, 'one')).workingCopyId;

      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered', recoveredKey }]);

      expect(row).toMatchObject({ workingCopyId: projectA, origin: 'migrated' });
    });
  });

  describe('byte-copy evidence on the row (OQ19, OQ20)', () => {
    it('should store own record devices at an open and drop the hold the open has settled', async () => {
      const store = await loadStore();
      const [row] = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered', cloudHeld: { devices: ['d0'] } },
      ]);

      await store.recordWorkingCopyOpened(row!.workingCopyId, { recordDevices: { current: ['d1'], retired: ['d0'] } });

      const read = await store.getProjectFileSystemConfig(row!.workingCopyId);
      expect(read?.recordDevices).toEqual({ current: ['d1'], retired: ['d0'] });
      expect(read?.cloudHeld).toBeUndefined();
    });

    /* W9, OQ22, I15: Make a separate project marks the row first, then changes its project id in place. */
    it('should give a separated copy its new project id under the same minted key, and forget its cloud facts', async () => {
      const store = await loadStore();
      const [row] = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered', cloudHeld: { devices: ['d0'] }, cloudRemote: true },
      ]);

      const marked = await store.markWorkingCopySeparating(row!.workingCopyId, projectB);
      expect(marked).toMatchObject({ projectId: projectA, separating: { projectId: projectB } });
      expect(marked?.separating?.workingCopyId).toBeUndefined();
      const separated = await store.separateWorkingCopy(row!.workingCopyId, marked!.separating!);

      expect(separated).toMatchObject({ workingCopyId: row!.workingCopyId, projectId: projectB, cloudRemote: false });
      expect(separated?.cloudHeld).toBeUndefined();
      expect(separated?.separating).toBeUndefined();
      const read = await store.getProjectFileSystemConfig(row!.workingCopyId);
      expect(read).toMatchObject({ projectId: projectB, providerBasePath: 'one', origin: 'discovered' });
      expect(await store.getWorkingCopiesOfProject(projectA)).toEqual([]);
      /* A key that did not move leaves nothing to release. */
      expect(await store.getUpgradeDroppedWorkingCopies()).toEqual([]);
    });

    it('should move a migrated row to the key its mark gave it, a discovered row, and record its old key (I15)', async () => {
      const store = await loadStore([home(projectA, 'one')]);

      const marked = await store.markWorkingCopySeparating(migratedWorkingCopyId(projectA), projectB);
      const successor = marked?.separating?.workingCopyId;
      expect(successor?.startsWith(`${idPrefix.workingCopy}_`)).toBe(true);
      /* A retried mark keeps the key it gave, so a retry moves the row to one key. */
      await expect(store.markWorkingCopySeparating(migratedWorkingCopyId(projectA), projectB)).resolves.toMatchObject({
        separating: { projectId: projectB, workingCopyId: successor },
      });
      const separated = await store.separateWorkingCopy(migratedWorkingCopyId(projectA), marked!.separating!);

      expect(separated).toMatchObject({
        workingCopyId: successor,
        projectId: projectB,
        origin: 'discovered',
        providerBasePath: 'one',
      });
      expect(await store.getProjectFileSystemConfig(projectA)).toBeUndefined();
      const rows = await rawAll('workingCopies');
      expect(rows.map((value) => (value as { workingCopyId: string }).workingCopyId)).toEqual([successor]);
      /* What the old key still holds is the library's to release, reachable after a crash. */
      expect(await store.getUpgradeDroppedWorkingCopies()).toEqual([
        expect.objectContaining({ workingCopyId: projectA, projectId: projectA, reason: 'separated', successor }),
      ]);
      /* A retry after the move answers the moved row and records nothing twice. */
      await expect(
        store.separateWorkingCopy(migratedWorkingCopyId(projectA), marked!.separating!),
      ).resolves.toMatchObject({
        workingCopyId: successor,
      });
      expect(await store.getUpgradeDroppedWorkingCopies()).toHaveLength(1);
    });

    it('should keep a row’s mark through a pass’s rewrite of its facts', async () => {
      const store = await loadStore();
      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);
      await store.markWorkingCopySeparating(row!.workingCopyId, projectB);

      await store.setWorkingCopyHolds([{ workingCopyId: row!.workingCopyId, cloudHeld: { devices: ['d1'] } }]);

      await expect(store.getProjectFileSystemConfig(row!.workingCopyId)).resolves.toMatchObject({
        separating: { projectId: projectB },
      });
    });

    /* W10 review: an undo is recorded only while no other separation owns the row, and kept until it is settled. */
    it('should record an undo only on a row with no mark that still holds its project, and drop it when settled', async () => {
      const store = await loadStore();
      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);
      const key = row!.workingCopyId;

      await store.markWorkingCopySeparating(key, projectB);
      await expect(
        store.markWorkingCopyRollingBack(key, { projectId: projectB }, { from: projectA, expected: 'fresh' }),
      ).resolves.toBeUndefined();
      await store.abandonWorkingCopySeparation(key, projectB);
      await expect(
        store.markWorkingCopyRollingBack(key, { projectId: projectB }, { from: projectB, expected: 'fresh' }),
      ).resolves.toBeUndefined();

      await store.markWorkingCopyRollingBack(key, { projectId: projectB }, { from: projectA, expected: 'fresh' });
      await expect(store.getProjectFileSystemConfig(key)).resolves.toMatchObject({
        projectId: projectA,
        rollingBack: { projectId: projectB },
      });
      await expect(store.settleWorkingCopyRollback(key, projectA)).resolves.toBeUndefined();
      await store.settleWorkingCopyRollback(key, projectB);
      const settled = await store.getProjectFileSystemConfig(key);
      expect(settled?.rollingBack).toBeUndefined();
    });

    /* W10 review: a start's stale snapshot never records an undo finished meanwhile, and a fresh undo never overwrites
     * a different, earlier one. */
    it('should record an undo only as the caller read the row’s record', async () => {
      const store = await loadStore();
      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);
      const key = row!.workingCopyId;
      const projectC = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'c'));

      /* Resumed from a snapshot whose undo has finished since: nothing is recorded again. */
      await expect(
        store.markWorkingCopyRollingBack(key, { projectId: projectB }, { from: projectA, expected: 'recorded' }),
      ).resolves.toBeUndefined();
      const unrecorded = await store.getProjectFileSystemConfig(key);
      expect(unrecorded?.rollingBack).toBeUndefined();

      await store.markWorkingCopyRollingBack(key, { projectId: projectB }, { from: projectA, expected: 'fresh' });
      await expect(
        store.markWorkingCopyRollingBack(key, { projectId: projectB }, { from: projectA, expected: 'recorded' }),
      ).resolves.toMatchObject({ rollingBack: { projectId: projectB } });
      /* A fresh undo of this separation finds it recorded (Keep in sync recorded it) and runs it. */
      await expect(
        store.markWorkingCopyRollingBack(key, { projectId: projectB }, { from: projectA, expected: 'fresh' }),
      ).resolves.toMatchObject({ rollingBack: { projectId: projectB } });
      /* Another undo, fresh or resumed from a stale snapshot, never overwrites it. */
      for (const expected of ['fresh', 'recorded'] as const) {
        // oxlint-disable-next-line no-await-in-loop -- each expectation against the same row.
        await expect(
          store.markWorkingCopyRollingBack(key, { projectId: projectC }, { from: projectA, expected }),
        ).resolves.toBeUndefined();
      }
      const kept = await store.getProjectFileSystemConfig(key);
      expect(kept?.rollingBack).toEqual({ projectId: projectB });
    });

    /* W10 review: a new separation never interleaves with the reverse writes of an undo still recorded. */
    it('should never mark a row that records an undo', async () => {
      const store = await loadStore();
      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);
      const key = row!.workingCopyId;
      await store.markWorkingCopyRollingBack(key, { projectId: projectB }, { from: projectA, expected: 'fresh' });

      const refused = await store.markWorkingCopySeparating(key, projectB);

      expect(refused).toMatchObject({ workingCopyId: key, rollingBack: { projectId: projectB } });
      expect(refused?.separating).toBeUndefined();
      const stored = await store.getProjectFileSystemConfig(key);
      expect(stored?.separating).toBeUndefined();
      await store.settleWorkingCopyRollback(key, projectB);
      await expect(store.markWorkingCopySeparating(key, projectB)).resolves.toMatchObject({
        separating: { projectId: projectB },
      });
    });

    it('should drop an undo’s record when a separation of the row finishes', async () => {
      const store = await loadStore();
      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);
      const key = row!.workingCopyId;
      /* A row stored with both (an earlier build): the separation owns the copy, and the undo no longer applies. */
      const stored = ((await rawAll('workingCopies')) as Array<Record<string, unknown>>).find(
        (value) => value['workingCopyId'] === key,
      );
      await rawPut({ ...stored, separating: { projectId: projectB }, rollingBack: { projectId: projectB } });

      const separated = await store.separateWorkingCopy(key, { projectId: projectB });

      expect(separated).toMatchObject({ projectId: projectB });
      expect(separated?.rollingBack).toBeUndefined();
    });

    it('should separate nothing for a key with no row', async () => {
      const store = await loadStore();
      await expect(store.markWorkingCopySeparating(mintedKey, projectB)).resolves.toBeUndefined();
      await expect(store.separateWorkingCopy(mintedKey, { projectId: projectB })).resolves.toBeUndefined();
    });

    it('should add a hold only on a copy that has never opened here, and never clear one', async () => {
      const store = await loadStore();
      const [fresh, opened] = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered', cloudHeld: { devices: ['d0'] } },
        { location: home(projectA, 'two'), origin: 'discovered' },
      ]);
      await store.recordWorkingCopyOpened(opened!.workingCopyId, { recordDevices: { current: ['d1'], retired: [] } });

      await store.setWorkingCopyHolds([
        { workingCopyId: fresh!.workingCopyId, cloudHeld: { devices: ['d1'] } },
        { workingCopyId: opened!.workingCopyId, cloudHeld: { devices: ['d1'] } },
      ]);

      const heldRow = await store.getProjectFileSystemConfig(fresh!.workingCopyId);
      const openedRow = await store.getProjectFileSystemConfig(opened!.workingCopyId);
      expect(heldRow?.cloudHeld).toEqual({ devices: ['d0', 'd1'] });
      expect(openedRow?.cloudHeld).toBeUndefined();
    });

    /* W10 review: two holds merged keep either's unreadable mark, since an unreadable hold owes its step whatever is
     * current. */
    it.each([
      { name: 'the stored hold', stored: { devices: [], unreadable: true } as const, added: { devices: ['d1'] } },
      { name: 'the added hold', stored: { devices: ['d0'] }, added: { devices: ['d1'], unreadable: true } as const },
    ])('should keep a hold unreadable when $name of two merged is', async ({ stored, added }) => {
      const store = await loadStore();
      const [fresh] = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered', cloudHeld: stored },
      ]);

      await store.setWorkingCopyHolds([{ workingCopyId: fresh!.workingCopyId, cloudHeld: added }]);

      const row = await store.getProjectFileSystemConfig(fresh!.workingCopyId);
      expect(row?.cloudHeld).toEqual({
        devices: [...new Set([...stored.devices, ...added.devices])],
        unreadable: true,
      });
    });

    /* W7 review: an unreadable hold is marked so, never read as an empty device list, which owes its step only while no
     * device is current. */
    it('should read a stored hold it cannot parse as an unreadable hold with no devices', async () => {
      const store = await loadStore();
      await rawPut({
        ...home(projectA, 'a'),
        workingCopyId: mintedKey,
        origin: 'discovered',
        locator: 'x',
        cloudHeld: 7,
      });

      const row = await store.getProjectFileSystemConfig(mintedKey);
      expect(row?.cloudHeld).toEqual({ devices: [], unreadable: true });
    });

    it('should keep a hold unreadable once a write stored it so', async () => {
      const store = await loadStore();
      await rawPut({
        ...home(projectA, 'a'),
        workingCopyId: mintedKey,
        origin: 'discovered',
        locator: 'x',
        cloudHeld: { devices: [], unreadable: true },
      });

      const row = await store.getProjectFileSystemConfig(mintedKey);
      expect(row?.cloudHeld).toEqual({ devices: [], unreadable: true });
    });
  });

  /* What the device learns about a copy's cloud connection (OQ7) and its last session (OQ5), stored on its row only when
   * it changed. */
  describe('the cloud facts on the row (OQ5, OQ7)', () => {
    it('should register a directory with the cloud remote its evidence read', async () => {
      const store = await loadStore();
      const [row] = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered', cloudRemote: true },
      ]);

      const read = await store.getProjectFileSystemConfig(row!.workingCopyId);
      expect(read?.cloudRemote).toBe(true);
    });

    it('should write a changed fact in the same write as the moves, and keep a field this build does not know', async () => {
      const store = await loadStore();
      const [moved, known] = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered' },
        { location: home(projectA, 'two'), origin: 'discovered', cloudRemote: true },
      ]);
      const values = await rawAll('workingCopies');
      const stored = values.find(
        (value) => (value as { workingCopyId: string }).workingCopyId === known!.workingCopyId,
      );
      await rawPut({ ...(stored as Record<string, unknown>), identityHead: { size: 3 } });
      const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction');

      await store.applyProjectFileSystemConfigChanges({
        upserts: [{ ...moved!, providerBasePath: 'three' }],
        deletes: [],
        facts: [
          { workingCopyId: moved!.workingCopyId, cloudRemote: true },
          { workingCopyId: known!.workingCopyId, cloudRemote: false },
        ],
      });

      expect(transaction.mock.calls.filter(([, mode]) => mode === 'readwrite')).toHaveLength(1);
      transaction.mockRestore();
      expect(await store.getProjectFileSystemConfig(moved!.workingCopyId)).toMatchObject({
        providerBasePath: 'three',
        cloudRemote: true,
      });
      expect(await store.getProjectFileSystemConfig(known!.workingCopyId)).toMatchObject({ cloudRemote: false });
      const after = await rawAll('workingCopies');
      const raw = after.find((value) => (value as { workingCopyId: string }).workingCopyId === known!.workingCopyId);
      expect(raw).toMatchObject({ identityHead: { size: 3 } });
    });

    /* A pass read the copy's git config before the copy's own session, or another tab, stored a newer fact: the pass's
     * write carries the row as it saw it and applies only while the stored row still matches. */
    it('should not let a pass’s fact overwrite a row that changed since the pass saw it', async () => {
      const store = await loadStore();
      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);
      const seen = { locator: workingCopyLocatorKey(row!), cloudRemote: undefined };
      /* The copy's session learned it has a cloud remote after the pass read none. */
      await store.setWorkingCopyFacts([{ workingCopyId: row!.workingCopyId, cloudRemote: true }]);

      await store.applyProjectFileSystemConfigChanges({
        upserts: [],
        deletes: [],
        facts: [{ workingCopyId: row!.workingCopyId, cloudRemote: false, seen }],
      });

      expect(await store.getProjectFileSystemConfig(row!.workingCopyId)).toMatchObject({ cloudRemote: true });
    });

    it('should not let a pass’s fact land on a row that moved since the pass saw it', async () => {
      const store = await loadStore();
      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);
      const seen = { locator: workingCopyLocatorKey(row!), cloudRemote: undefined };
      await store.applyProjectFileSystemConfigChanges({
        upserts: [{ ...row!, providerBasePath: 'elsewhere' }],
        deletes: [],
      });

      await store.setWorkingCopyFacts([{ workingCopyId: row!.workingCopyId, cloudRemote: true, seen }]);

      const unchanged = await store.getProjectFileSystemConfig(row!.workingCopyId);
      expect(unchanged?.cloudRemote).toBeUndefined();

      await store.setWorkingCopyFacts([
        {
          workingCopyId: row!.workingCopyId,
          cloudRemote: true,
          seen: { locator: workingCopyLocatorKey({ ...row!, providerBasePath: 'elsewhere' }), cloudRemote: undefined },
        },
      ]);
      expect(await store.getProjectFileSystemConfig(row!.workingCopyId)).toMatchObject({ cloudRemote: true });
    });

    /* Another tab registered the directory first and the copy's session has stored its own fact since: the later
     * registration read the directory when no row named it, so it fills only an unknown cloud remote. */
    it('should not let a registration’s cloud remote overwrite a row already at the directory', async () => {
      const store = await loadStore();
      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);
      await store.setWorkingCopyFacts([{ workingCopyId: row!.workingCopyId, cloudRemote: true }]);

      await register(store, [{ location: home(projectA, 'one'), origin: 'discovered', cloudRemote: false }]);

      expect(await store.getProjectFileSystemConfig(row!.workingCopyId)).toMatchObject({ cloudRemote: true });
    });

    it('should fill an unknown cloud remote from a registration over a row already at the directory', async () => {
      const store = await loadStore();
      const [row] = await register(store, [{ location: home(projectA, 'one'), origin: 'discovered' }]);

      await register(store, [{ location: home(projectA, 'one'), origin: 'discovered', cloudRemote: false }]);

      expect(await store.getProjectFileSystemConfig(row!.workingCopyId)).toMatchObject({ cloudRemote: false });
    });

    it('should write a fact only when it changed, and skip a row that is not there', async () => {
      const store = await loadStore();
      const [row] = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered', cloudRemote: true },
      ]);
      const put = vi.spyOn(IDBObjectStore.prototype, 'put');

      await store.setWorkingCopyFacts([
        { workingCopyId: row!.workingCopyId, cloudRemote: true },
        { workingCopyId: mintedKey, unsyncedAtClose: true },
      ]);
      expect(put).not.toHaveBeenCalled();

      await store.setWorkingCopyFacts([{ workingCopyId: row!.workingCopyId, unsyncedAtClose: true }]);
      expect(put).toHaveBeenCalledOnce();
      put.mockRestore();
      expect(await store.getProjectFileSystemConfig(row!.workingCopyId)).toMatchObject({
        cloudRemote: true,
        unsyncedAtClose: true,
      });
      expect(await store.getProjectFileSystemConfig(mintedKey)).toBeUndefined();
    });
  });

  /* A re-point (a pass's move, a reconnect's swap, Locate) writes a row it read earlier: it moves the row and keeps what
   * the copy's own events recorded on it since (CodeRabbit on taucad/tau#3397). */
  describe('moving a row', () => {
    it('should keep a hold written after the mover read the row, and not restore one an open cleared', async () => {
      const store = await loadStore();
      const [held, opened] = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered' },
        { location: home(projectA, 'two'), origin: 'discovered', cloudHeld: { devices: ['d0'] } },
      ]);
      const readHeld = await store.getProjectFileSystemConfig(held!.workingCopyId);
      const readOpened = await store.getProjectFileSystemConfig(opened!.workingCopyId);
      /* Another tab, meanwhile: a pass holds the first copy, and the second opens. */
      await store.setWorkingCopyHolds([{ workingCopyId: held!.workingCopyId, cloudHeld: { devices: ['d1'] } }]);
      await store.recordWorkingCopyOpened(opened!.workingCopyId, { recordDevices: { current: ['d2'], retired: [] } });

      await store.applyProjectFileSystemConfigChanges({
        upserts: [
          { ...readHeld!, providerBasePath: 'one-moved' },
          { ...readOpened!, providerBasePath: 'two-moved' },
        ],
        deletes: [],
      });

      const movedHeld = await store.getProjectFileSystemConfig(held!.workingCopyId);
      const movedOpened = await store.getProjectFileSystemConfig(opened!.workingCopyId);
      expect(movedHeld).toMatchObject({ providerBasePath: 'one-moved', cloudHeld: { devices: ['d1'] } });
      expect(movedOpened).toMatchObject({ providerBasePath: 'two-moved', recordDevices: { current: ['d2'] } });
      expect(movedOpened?.cloudHeld).toBeUndefined();
    });

    /* The remembered keys feed a surface that reads a copy's hold without the store (`revisionsConnect`'s `cloudHeld`),
     * so they are the rows the move stored, not the rows the mover read. */
    it('should remember the hold the moved row kept, not the hold the mover read', async () => {
      const store = await loadStore();
      const [held, opened] = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered' },
        { location: home(projectA, 'two'), origin: 'discovered', cloudHeld: { devices: ['d0'] } },
      ]);
      const readHeld = await store.getProjectFileSystemConfig(held!.workingCopyId);
      const readOpened = await store.getProjectFileSystemConfig(opened!.workingCopyId);
      await store.setWorkingCopyHolds([{ workingCopyId: held!.workingCopyId, cloudHeld: { devices: ['d1'] } }]);
      await store.recordWorkingCopyOpened(opened!.workingCopyId, { recordDevices: { current: ['d2'], retired: [] } });

      await store.applyProjectFileSystemConfigChanges({
        upserts: [
          { ...readHeld!, providerBasePath: 'one-moved' },
          { ...readOpened!, providerBasePath: 'two-moved' },
        ],
        deletes: [],
      });

      expect(store.knownWorkingCopy(held!.workingCopyId)?.cloudHeld).toEqual({ devices: ['d1'] });
      expect(store.knownWorkingCopy(opened!.workingCopyId)).toBeDefined();
      expect(store.knownWorkingCopy(opened!.workingCopyId)?.cloudHeld).toBeUndefined();
    });

    it('should keep a stored field this build does not know, and its locator, on the moved row', async () => {
      const store = await loadStore();
      await rawPut({
        ...home(projectA, 'a'),
        workingCopyId: mintedKey,
        origin: 'discovered',
        locator: 'indexeddb\u0000\u0000a',
        identityHead: 'h1',
      });
      const read = await store.getProjectFileSystemConfig(mintedKey);

      await store.setProjectFileSystemConfig({ ...read!, providerBasePath: 'b' });

      expect(await rawAll('workingCopies')).toEqual([
        expect.objectContaining({ providerBasePath: 'b', locator: 'indexeddb\u0000\u0000b', identityHead: 'h1' }),
      ]);
    });

    it('should move two rows that exchange directories in one write', async () => {
      const store = await loadStore();
      const [first, second] = await register(store, [
        { location: home(projectA, 'alpha'), origin: 'discovered' },
        { location: home(projectB, 'beta'), origin: 'discovered' },
      ]);

      await store.applyProjectFileSystemConfigChanges({
        upserts: [
          { ...first!, providerBasePath: 'beta' },
          { ...second!, providerBasePath: 'alpha' },
        ],
        deletes: [],
      });

      const movedFirst = await store.getProjectFileSystemConfig(first!.workingCopyId);
      const movedSecond = await store.getProjectFileSystemConfig(second!.workingCopyId);
      expect(movedFirst?.providerBasePath).toBe('beta');
      expect(movedSecond?.providerBasePath).toBe('alpha');
    });
  });

  /* W9, OQ1 option B: one choice for a whole copied folder, recorded on each held copy and applied at its next open. */
  describe('the choice recorded for a copied folder', () => {
    const projectC = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'c'));
    const projectD = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'd'));
    const opened = { current: ['d1'], retired: ['d0'] };

    /** A row's recorded choice, read back. */
    const choiceOf = async (store: Pick<Store, 'getProjectFileSystemConfig'>, key: string) => {
      const row = await store.getProjectFileSystemConfig(key);
      return row?.heldChoice;
    };

    /** Three held copies in one folder and one row outside the choice; every row carries a field this build lacks. */
    const threeHeld = async () => {
      const store = await loadStore();
      const rows = await register(store, [
        {
          location: home(projectA, 'copied-a'),
          origin: 'discovered',
          cloudHeld: { devices: ['d0'] },
        },
        {
          location: home(projectB, 'copied-b'),
          origin: 'discovered',
          cloudHeld: { devices: ['d0'] },
        },
        {
          location: home(projectC, 'copied-c'),
          origin: 'discovered',
          cloudHeld: { devices: ['d0'] },
        },
        { location: home(projectA, 'elsewhere'), origin: 'discovered' },
      ]);
      const [a, b, c, outside] = rows.map((row) => row!.workingCopyId);
      for (const value of await rawAll('workingCopies')) {
        // oxlint-disable-next-line no-await-in-loop -- one row after another, as a later build would have written them.
        await rawPut({
          ...(value as Record<string, unknown>),
          identityHead: 'h1',
        });
      }
      return { store, a: a!, b: b!, c: c!, outside: outside! };
    };

    it('should record one choice on three held copies in one write, keeping fields it does not know', async () => {
      const { store, a, b, c, outside } = await threeHeld();

      await expect(store.recordHeldChoices([a, b, c], 'separate')).resolves.toEqual([a, b, c]);

      for (const key of [a, b, c]) {
        // oxlint-disable-next-line no-await-in-loop -- each row read back.
        await expect(store.getProjectFileSystemConfig(key)).resolves.toMatchObject({ heldChoice: 'separate' });
      }
      /* A copy outside the choice is unaffected. */
      expect(await choiceOf(store, outside)).toBeUndefined();
      expect(await rawAll('workingCopies')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            identityHead: 'h1',
            heldChoice: 'separate',
          }),
        ]),
      );
      const stored = await rawAll('workingCopies');
      expect(stored.every((value) => (value as { identityHead?: unknown }).identityHead === 'h1')).toBe(true);
    });

    /* W9 review: a choice offered while a copy was held is never recorded on it once that hold ended. */
    it('should skip a copy whose hold ended after the choice was offered, by Keep in sync or an open not held', async () => {
      const { store, a, b, c } = await threeHeld();
      const tokens = async (): Promise<Record<string, number>> => {
        const rows = await store.getAllProjectFileSystemConfigs();
        return Object.fromEntries(rows.map((row) => [row.workingCopyId, row.holdsEnded ?? 0]));
      };
      const observed = await tokens();
      /* Copy b's Keep in sync and copy c's open that found it not held both finish before the person records the choice. */
      await store.keepWorkingCopyInSync(b);
      await store.recordWorkingCopyOpened(c, { recordDevices: opened, held: false });

      await expect(store.recordHeldChoices([a, b, c], 'separate', observed)).resolves.toEqual([a]);

      expect(await choiceOf(store, a)).toBe('separate');
      expect(await choiceOf(store, b)).toBeUndefined();
      expect(await choiceOf(store, c)).toBeUndefined();
      /* Offered again with the tokens as they are now, each is recorded. */
      await expect(store.recordHeldChoices([a, b, c], 'keep', await tokens())).resolves.toEqual([a, b, c]);
    });

    it('should skip a key with no row and a row a separation is under way on', async () => {
      const { store, a, b } = await threeHeld();
      await store.markWorkingCopySeparating(b, projectC);

      await expect(store.recordHeldChoices([a, b, mintedKey], 'keep')).resolves.toEqual([a]);
      expect(await choiceOf(store, b)).toBeUndefined();
    });

    it('should keep the choice through the first open of a copy found held, and clear it once applied', async () => {
      const { store, a } = await threeHeld();
      await store.recordHeldChoices([a], 'keep');

      await store.recordWorkingCopyOpened(a, {
        recordDevices: opened,
        held: true,
      });
      const read = await store.getProjectFileSystemConfig(a);
      expect(read).toMatchObject({ heldChoice: 'keep', recordDevices: opened });
      expect(read?.cloudHeld).toBeUndefined();

      /* Keep in sync applied: the choice is cleared. */
      await store.keepWorkingCopyInSync(a);
      expect(await choiceOf(store, a)).toBeUndefined();
      expect(await rawAll('workingCopies')).toEqual(
        expect.arrayContaining([expect.objectContaining({ workingCopyId: a, identityHead: 'h1' })]),
      );
    });

    it('should clear the choice of a copy an open found not held, so it never applies to a later hold', async () => {
      const { store, a, b } = await threeHeld();
      await store.recordHeldChoices([a, b], 'keep');

      await store.recordWorkingCopyOpened(a, {
        recordDevices: opened,
        held: false,
      });
      /* An older worker says nothing about the hold, so nothing is cleared on its word. */
      await store.recordWorkingCopyOpened(b, { recordDevices: opened });

      expect(await choiceOf(store, a)).toBeUndefined();
      expect(await choiceOf(store, b)).toBe('keep');
    });

    it('should converge after a crash mid-apply: an applied Keep in sync is cleared at the next open', async () => {
      const { store, a, b, c } = await threeHeld();
      await store.recordHeldChoices([a, b, c], 'keep');
      /* Copy a opened held and its Keep in sync ran; the tab crashed before the choice was cleared. */
      await store.recordWorkingCopyOpened(a, {
        recordDevices: opened,
        held: true,
      });

      /* Its next open finds the hold gone: the choice is cleared and nothing applies twice. */
      await store.recordWorkingCopyOpened(a, {
        recordDevices: opened,
        held: false,
      });

      expect(await choiceOf(store, a)).toBeUndefined();
      expect(await choiceOf(store, b)).toBe('keep');
      expect(await choiceOf(store, c)).toBe('keep');
    });

    it('should converge after a crash mid-apply: a separation finished after its mark leaves no choice', async () => {
      const { store, a } = await threeHeld();
      await store.recordHeldChoices([a], 'separate');
      const marked = await store.markWorkingCopySeparating(a, projectC);
      /* The mark is the choice now: the recorded one is dropped with it (W9 review M1). */
      expect(marked?.heldChoice).toBeUndefined();

      /* The library's next start finishes the separation from its mark. */
      const separated = await store.separateWorkingCopy(a, marked!.separating!);

      expect(separated).toMatchObject({
        workingCopyId: a,
        projectId: projectC,
      });
      expect(separated?.heldChoice).toBeUndefined();
    });

    it('should carry whether an open found the copy held from the worker to the page that keeps the rows', async () => {
      const { readWorkingCopyOpenedMessage, workingCopyOpenedMessageType: type } =
        await import('#filesystem/working-copy-row.js');
      const devices = { current: [], retired: [] };

      expect(
        readWorkingCopyOpenedMessage({
          type,
          key: 'k',
          recordDevices: devices,
          held: false,
        }),
      ).toEqual({
        type,
        key: 'k',
        recordDevices: devices,
        held: false,
      });
      expect(
        readWorkingCopyOpenedMessage({
          type,
          key: 'k',
          recordDevices: devices,
          held: 'no',
        }),
      ).toEqual({
        type,
        key: 'k',
        recordDevices: devices,
      });
    });

    it('should drop a recorded Keep in sync when the row is marked, so it never applies under a separation (M1)', async () => {
      const { store, a } = await threeHeld();
      await store.recordHeldChoices([a], 'keep');

      const marked = await store.markWorkingCopySeparating(a, projectC);

      expect(marked?.separating).toEqual({ projectId: projectC });
      expect(marked?.heldChoice).toBeUndefined();
      expect(await choiceOf(store, a)).toBeUndefined();
      expect(await rawAll('workingCopies')).toEqual(
        expect.arrayContaining([expect.objectContaining({ workingCopyId: a, identityHead: 'h1' })]),
      );
    });

    it('should drop the separation mark and any choice when Keep in sync is applied (H1)', async () => {
      const { store, a, b } = await threeHeld();
      await store.markWorkingCopySeparating(a, projectC);
      await store.recordHeldChoices([b], 'separate');

      await expect(store.keepWorkingCopyInSync(a)).resolves.toMatchObject({
        workingCopyId: a,
        projectId: projectA,
      });
      await store.keepWorkingCopyInSync(b);

      for (const key of [a, b]) {
        // oxlint-disable-next-line no-await-in-loop -- each row read back.
        const row = await store.getProjectFileSystemConfig(key);
        expect(row?.separating).toBeUndefined();
        expect(row?.heldChoice).toBeUndefined();
      }
      /* W10 review: the dropped mark is recorded as an undo in the same write, so a crash of the separating tab before
       * its own undo still leaves one for the next start; a row with no mark records none. */
      const [undoing, plain] = await Promise.all([
        store.getProjectFileSystemConfig(a),
        store.getProjectFileSystemConfig(b),
      ]);
      expect(undoing?.rollingBack).toEqual({ projectId: projectC });
      expect(plain?.rollingBack).toBeUndefined();
      /* The row keeps its project, its key and the fields this build does not know. */
      expect(await rawAll('workingCopies')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            workingCopyId: a,
            projectId: projectA,
            identityHead: 'h1',
          }),
        ]),
      );
    });

    it('should give up only the separation the mark names, keeping the row’s key and project', async () => {
      const { store, a } = await threeHeld();
      await store.markWorkingCopySeparating(a, projectC);

      await expect(store.abandonWorkingCopySeparation(a, projectB)).resolves.toBeUndefined();
      const kept = await store.getProjectFileSystemConfig(a);
      expect(kept?.separating).toEqual({ projectId: projectC });

      await store.abandonWorkingCopySeparation(a, projectC);
      const given = await store.getProjectFileSystemConfig(a);
      expect(given).toMatchObject({ workingCopyId: a, projectId: projectA });
      expect(given?.separating).toBeUndefined();
    });

    it('should drop a choice when a pass re-points the row into another folder (M2)', async () => {
      const store = await loadStore();
      const [copy] = await register(store, [
        {
          location: {
            projectId: projectA,
            backend: 'webaccess',
            workspaceId: testWorkspaceId('copy'),
            providerBasePath: 'pa',
          },
          origin: 'discovered',
          cloudHeld: { devices: ['d0'] },
        },
      ]);
      const key = copy!.workingCopyId;
      const before = await store.getProjectFileSystemConfig(key);
      await store.recordHeldChoices([key], 'keep');

      await store.applyProjectFileSystemConfigChanges({
        upserts: [{ ...before!, providerBasePath: 'pa-renamed' }],
        deletes: [],
      });
      expect(await choiceOf(store, key)).toBe('keep');

      const elsewhere: WorkingCopyRowModule.WorkingCopyRow = {
        ...before!,
        backend: 'webaccess',
        workspaceId: testWorkspaceId('other'),
        providerBasePath: 'pa',
      };
      await store.applyProjectFileSystemConfigChanges({
        upserts: [elsewhere],
        deletes: [],
      });
      expect(await store.getProjectFileSystemConfig(key)).toMatchObject({
        workspaceId: testWorkspaceId('other'),
      });
      expect(await choiceOf(store, key)).toBeUndefined();
    });

    /* W9 review: the line read the folder's copies; one moved to another folder before the person chose. */
    it('should record a folder choice only on copies still in the open copy’s folder', async () => {
      const store = await loadStore();
      const inFolder = (
        projectId: string,
        providerBasePath: string,
      ): Parameters<Store['registerWorkingCopies']>[0][number] => ({
        location: {
          projectId: exampleId(projectIdSchema, projectId),
          backend: 'webaccess',
          workspaceId: testWorkspaceId('copy'),
          providerBasePath,
        },
        origin: 'discovered',
        cloudHeld: { devices: ['d0'] },
      });
      const rows = await register(store, [inFolder(projectA, 'pa'), inFolder(projectB, 'pb')]);
      const [a, b] = rows.map((row) => row!.workingCopyId);
      const offered = await store.getProjectFileSystemConfig(b!);
      await store.applyProjectFileSystemConfigChanges({
        upserts: [{ ...offered!, backend: 'webaccess', workspaceId: testWorkspaceId('other'), providerBasePath: 'pb' }],
        deletes: [],
      });

      await expect(store.recordHeldChoices([a!, b!], 'separate')).resolves.toEqual([a]);

      expect(await choiceOf(store, b!)).toBeUndefined();
    });

    /* W9 review: two tabs capture one rename; one applies it and separates the copy, the other applies it late. */
    it('should keep a separated row as stored when a repoint read before the separation lands', async () => {
      const store = await loadStore();
      const [copy] = await register(store, [{ location: home(projectA, 'copy'), origin: 'discovered' }]);
      const key = copy!.workingCopyId;
      const captured = await store.getProjectFileSystemConfig(key);
      await store.markWorkingCopySeparating(key, projectC);
      const separating = await store.getProjectFileSystemConfig(key);
      await store.separateWorkingCopy(key, separating!.separating!);

      await store.applyProjectFileSystemConfigChanges({
        upserts: [{ ...captured!, providerBasePath: 'copy-renamed' }],
        deletes: [],
      });

      expect(await store.getProjectFileSystemConfig(key)).toMatchObject({
        workingCopyId: key,
        projectId: projectC,
        providerBasePath: 'copy',
      });
      /* A rename of the row as it is now still applies. */
      const now = await store.getProjectFileSystemConfig(key);
      await store.applyProjectFileSystemConfigChanges({
        upserts: [{ ...now!, providerBasePath: 'copy-renamed' }],
        deletes: [],
      });
      expect(await store.getProjectFileSystemConfig(key)).toMatchObject({
        projectId: projectC,
        providerBasePath: 'copy-renamed',
      });
    });

    /* W9 review: the stale repoint keeps its row in its directory, and the same batch moves another row into it. */
    it('should leave out a row the batch moves into a directory a stale repoint keeps, and write the rest', async () => {
      const store = await loadStore();
      const rows = await register(store, [
        { location: home(projectA, 'one'), origin: 'discovered' },
        { location: home(projectB, 'two'), origin: 'discovered' },
        { location: home(projectC, 'three'), origin: 'discovered' },
      ]);
      const [one, two, three] = rows.map((row) => row!.workingCopyId);
      const captured = await store.getProjectFileSystemConfig(one!);
      await store.markWorkingCopySeparating(one!, projectD);
      const separating = await store.getProjectFileSystemConfig(one!);
      await store.separateWorkingCopy(one!, separating!.separating!);
      const [second, third] = await Promise.all([
        store.getProjectFileSystemConfig(two!),
        store.getProjectFileSystemConfig(three!),
      ]);

      /* The two exchange directories, read before the separation; an unrelated rename rides in the same batch. */
      await store.applyProjectFileSystemConfigChanges({
        upserts: [
          { ...captured!, providerBasePath: 'two' },
          { ...second!, providerBasePath: 'one' },
          { ...third!, providerBasePath: 'three-renamed' },
        ],
        deletes: [],
      });

      expect(await store.getProjectFileSystemConfig(one!)).toMatchObject({
        projectId: projectD,
        providerBasePath: 'one',
      });
      expect(await store.getProjectFileSystemConfig(two!)).toMatchObject({
        projectId: projectB,
        providerBasePath: 'two',
      });
      expect(await store.getProjectFileSystemConfig(three!)).toMatchObject({
        projectId: projectC,
        providerBasePath: 'three-renamed',
      });
    });

    it('should keep a choice as stored when a pass moves the row', async () => {
      const { store, a } = await threeHeld();
      const before = await store.getProjectFileSystemConfig(a);
      await store.recordHeldChoices([a], 'keep');

      await store.applyProjectFileSystemConfigChanges({
        upserts: [{ ...before!, providerBasePath: 'moved-a' }],
        deletes: [],
      });

      expect(await store.getProjectFileSystemConfig(a)).toMatchObject({
        providerBasePath: 'moved-a',
        heldChoice: 'keep',
      });
    });
  });
});
