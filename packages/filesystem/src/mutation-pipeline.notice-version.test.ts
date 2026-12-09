// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the provider registry.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenWriteScope } from '#write-seam.js';
import { committedVersion } from '#mutation-pipeline.js';
import { CrossTabCoordinator } from '#cross-tab-coordinator.js';
import { MemoryProvider } from '#backend/memory-provider.js';
import { ChangeEventBus } from '#change-event-bus.js';
import { MountTable } from '#mount-table.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { WorkspaceFileService } from '#workspace-file-service.js';
import { tauPathPolicy } from '#path-registry.js';
import { exactPathKey, openTrustTable } from '#backend/trust-table.js';
import { bindTrust } from '#write-seam.js';

/*
 * STO-25 E1b-2: a changeset's notice carries the root version its record committed, only when it touched exactly one
 * root it named (rulings 8, 16 and 17), read from the version each open scope's record committed (`committed`).
 */

/** An open scope that named `roots` (provider path to root id) and committed `committed` (root id to version). */
const scope = (
  roots: Readonly<Record<string, string | undefined>> | undefined,
  committed?: ReadonlyMap<string, number>,
): OpenWriteScope => {
  const open: OpenWriteScope & { committed?: ReadonlyMap<string, number> } = {
    provider: new MemoryProvider(),
    scope: { paths: roots === undefined ? ['x/a.ts'] : Object.keys(roots).map((root) => `${root}/a.ts`) },
    ...(roots === undefined
      ? {}
      : {
          marked: {
            marks: [],
            covered: new Set(Object.keys(roots)),
            named: new Map(
              Object.entries(roots).map(([root, id]) => [
                root,
                { ...(id === undefined ? {} : { id }), paths: [`${root}/a.ts`], prefixes: [] },
              ]),
            ),
          },
        }),
    ...(committed === undefined ? {} : { committed }),
  };
  return open;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the committed version a notice carries', () => {
  it('is the one root’s version, and none when the changeset touched two roots, versioned or not', () => {
    expect(committedVersion([scope({ a: 'id-a' }, new Map([['id-a', 4]]))])).toBe(4);
    expect(committedVersion([scope({ a: 'id-a' }, new Map([['id-a', 4]])), scope({ a: 'id-a' })])).toBe(4);
    /* Ruling 17: A versioned, B touched with no committed version, so the notice spans roots. */
    expect(committedVersion([scope({ a: 'id-a', b: 'id-b' }, new Map([['id-a', 4]]))])).toBeUndefined();
    expect(committedVersion([scope({ a: 'id-a', b: undefined }, new Map([['id-a', 4]]))])).toBeUndefined();
    expect(committedVersion([scope({ a: 'id-a' }, new Map([['id-a', 4]])), scope({ b: 'id-b' })])).toBeUndefined();
    /* Two providers that both name their root `proj`: two root ids, two roots. */
    expect(
      committedVersion([
        scope({ proj: 'id-a' }, new Map([['id-a', 4]])),
        scope({ proj: 'id-b' }, new Map([['id-b', 5]])),
      ]),
    ).toBeUndefined();
    /* A scope that says nothing of its roots, or a root that committed nothing. */
    expect(committedVersion([scope({ a: 'id-a' }, new Map([['id-a', 4]])), scope(undefined)])).toBeUndefined();
    expect(committedVersion([scope({ a: 'id-a' })])).toBeUndefined();
    expect(committedVersion([scope({ a: undefined })])).toBeUndefined();
    expect(committedVersion([])).toBeUndefined();
  });

  it('rides on the notice of a changeset that touched one root, and not on one that spans two', async () => {
    const storage = new MemoryProvider();
    const table = openTrustTable('tau-notice-version')!;
    await table.chooseKey(exactPathKey);
    bindTrust(storage, {
      table,
      realm: 'realm-notice',
      key: exactPathKey,
      layout: 'project-directories',
      policy: tauPathPolicy,
      storageRootKey: 'memory:notice',
    });
    const coordinator = new CrossTabCoordinator();
    const notify = vi.spyOn(coordinator, 'notifyChanges');
    const mountTable = new MountTable();
    mountTable.mount('/', storage, { class: 'authored', backend: 'memory', storageRootKey: 'memory:notice' });
    const service = new WorkspaceFileService({
      providerRegistry: new ProviderRegistry({ databasePrefix: 'tau-notice-version' }),
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
      crossTabCoordinator: coordinator,
      mountTable,
    });
    try {
      const view = service.createRootedFileSystem('/');
      await view.apply!({ entries: [{ op: 'write', path: 'proj/a.ts', data: 'a' }] });
      const id = await storage.readFile('proj/.tau/index/root-id', 'utf8');
      /* The record stamps its rows at the root version it raised. */
      const rows = await table.rows(id.trim());
      const version = Math.max(...rows.map((row) => row.version));
      expect(version).toBeGreaterThan(0);
      expect(notify).toHaveBeenLastCalledWith([expect.objectContaining({ type: 'write', path: '/proj/a.ts' })], {
        version,
      });

      await view.apply!({
        entries: [
          { op: 'write', path: 'proj/b.ts', data: 'b' },
          { op: 'write', path: 'other/c.ts', data: 'c' },
        ],
      });
      expect(notify.mock.lastCall?.[1]).toBeUndefined();
    } finally {
      service.dispose();
      coordinator.dispose();
    }
  });

  it('carries none on a changeset that wrote `proj` on two storage authorities: two roots, though one name', async () => {
    const table = openTrustTable('tau-notice-version-two-authorities')!;
    await table.chooseKey(exactPathKey);
    const mountTable = new MountTable();
    const storages = ['memory:notice-a', 'memory:notice-b'].map((storageRootKey, index) => {
      const storage = new MemoryProvider();
      bindTrust(storage, {
        table,
        realm: 'realm-notice',
        key: exactPathKey,
        layout: 'project-directories',
        policy: tauPathPolicy,
        storageRootKey,
      });
      mountTable.mount(index === 0 ? '/a' : '/b', storage, { class: 'authored', backend: 'memory', storageRootKey });
      return storage;
    });
    const coordinator = new CrossTabCoordinator();
    const notify = vi.spyOn(coordinator, 'notifyChanges');
    const service = new WorkspaceFileService({
      providerRegistry: new ProviderRegistry({ databasePrefix: 'tau-notice-version-two-authorities' }),
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
      crossTabCoordinator: coordinator,
      mountTable,
    });
    try {
      await service.writeFiles({ '/a/proj/x.ts': { content: 'x' }, '/b/proj/y.ts': { content: 'y' } });

      const ids = await Promise.all(
        storages.map(async (storage) => storage.readFile('proj/.tau/index/root-id', 'utf8')),
      );
      expect(new Set(ids).size).toBe(2);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify.mock.lastCall?.[1]).toBeUndefined();
    } finally {
      service.dispose();
      coordinator.dispose();
    }
  });
});
