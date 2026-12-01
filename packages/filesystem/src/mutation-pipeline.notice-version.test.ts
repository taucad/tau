// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the provider registry.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as WriteSeam from '#write-seam.js';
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
 * root it named (rulings 8, 16 and 17). E1b-1's record leaves the committed version on each open scope; until it does,
 * the write seam is stubbed here to leave one for each marked root (or only the first, `onlyFirst`), so the setter is
 * tested against the shape it reads.
 */

const committedBy = vi.hoisted(() => ({ version: 9, onlyFirst: false }));

vi.mock('#write-seam.js', async (importOriginal) => {
  const actual = await importOriginal<typeof WriteSeam>();
  return {
    ...actual,
    withWriteScopes: async <Result>(
      scopes: Parameters<typeof actual.withWriteScopes>[0],
      write: (open: readonly OpenWriteScope[]) => Promise<Result>,
    ): Promise<Result> =>
      actual.withWriteScopes(scopes, async (opened) => {
        const result = await write(opened);
        for (const open of opened) {
          const ids = [...(open.marked?.named.values() ?? [])].flatMap(({ id }) => (id === undefined ? [] : [id]));
          (open as { committed?: ReadonlyMap<string, number> }).committed = new Map(
            (committedBy.onlyFirst ? ids.slice(0, 1) : ids).map((id) => [id, committedBy.version]),
          );
        }
        return result;
      }),
  };
});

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
  committedBy.onlyFirst = false;
});

describe('the committed version a notice carries', () => {
  it('is the one root’s version, and none when the changeset touched two roots, versioned or not', () => {
    expect(committedVersion([scope({ a: 'id-a' }, new Map([['id-a', 4]]))])).toBe(4);
    expect(committedVersion([scope({ a: 'id-a' }, new Map([['id-a', 4]])), scope({ a: 'id-a' })])).toBe(4);
    /* Ruling 17: A versioned, B touched with no committed version, so the notice spans roots. */
    expect(committedVersion([scope({ a: 'id-a', b: 'id-b' }, new Map([['id-a', 4]]))])).toBeUndefined();
    expect(committedVersion([scope({ a: 'id-a', b: undefined }, new Map([['id-a', 4]]))])).toBeUndefined();
    expect(committedVersion([scope({ a: 'id-a' }, new Map([['id-a', 4]])), scope({ b: 'id-b' })])).toBeUndefined();
    /* A scope that says nothing of its roots, or a root that committed nothing. */
    expect(committedVersion([scope({ a: 'id-a' }, new Map([['id-a', 4]])), scope(undefined)])).toBeUndefined();
    expect(committedVersion([scope({ a: 'id-a' })])).toBeUndefined();
    expect(committedVersion([scope({ a: undefined })])).toBeUndefined();
    expect(committedVersion([])).toBeUndefined();
  });

  it.each([
    ['every touched root committed', false],
    ['only the first touched root committed', true],
  ])(
    'rides on the notice of a changeset that touched one root, and not on one that spans two (%s)',
    async (_name, onlyFirst) => {
      committedBy.onlyFirst = onlyFirst;
      const storage = new MemoryProvider();
      const table = openTrustTable(`tau-notice-version-${String(onlyFirst)}`)!;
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
        providerRegistry: new ProviderRegistry({ databasePrefix: `tau-notice-version-${String(onlyFirst)}` }),
        resourceQueue: new ResourceQueue(),
        eventBus: new ChangeEventBus(),
        crossTabCoordinator: coordinator,
        mountTable,
      });
      try {
        const view = service.createRootedFileSystem('/');
        await view.apply!({ entries: [{ op: 'write', path: 'proj/a.ts', data: 'a' }] });
        expect(notify).toHaveBeenLastCalledWith([expect.objectContaining({ type: 'write', path: '/proj/a.ts' })], {
          version: committedBy.version,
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
    },
  );
});
