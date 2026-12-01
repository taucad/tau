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

/*
 * STO-25 E1b-2: a changeset's notice carries the root version its record committed, only when it touched exactly one
 * root (rulings 8, 16 and 17). E1b-1's record leaves the committed version on each open scope; until it does, the
 * write seam is stubbed here to leave one per root its scope names, so the setter is tested against the shape it reads.
 */

const committedBy = vi.hoisted(() => ({ version: 9 }));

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
          const roots = [...open.scope.paths, ...(open.scope.prefixes ?? [])].map((path) => path.split('/', 1)[0]!);
          (open as { committed?: ReadonlyMap<string, number> }).committed = new Map(
            roots.map((root) => [`id-${root}`, committedBy.version]),
          );
        }
        return result;
      }),
  };
});

const scope = (committed?: ReadonlyMap<string, number>): OpenWriteScope => {
  const open: OpenWriteScope & { committed?: ReadonlyMap<string, number> } = {
    provider: new MemoryProvider(),
    scope: { paths: [] },
    ...(committed === undefined ? {} : { committed }),
  };
  return open;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the committed version a notice carries', () => {
  it('is the one root’s version, and none when the scopes span roots or one says nothing', () => {
    expect(committedVersion([scope(new Map([['root-a', 4]]))])).toBe(4);
    expect(committedVersion([scope(new Map([['root-a', 4]])), scope(new Map([['root-a', 4]]))])).toBe(4);
    expect(committedVersion([scope(new Map([['root-a', 4]])), scope(new Map([['root-b', 2]]))])).toBeUndefined();
    expect(
      committedVersion([
        scope(
          new Map([
            ['root-a', 4],
            ['root-b', 2],
          ]),
        ),
      ]),
    ).toBeUndefined();
    expect(committedVersion([scope(new Map([['root-a', 4]])), scope()])).toBeUndefined();
    expect(committedVersion([scope(new Map())])).toBeUndefined();
    expect(committedVersion([])).toBeUndefined();
  });

  it('rides on the notice of a changeset that touched one root, and not on one that spans two', async () => {
    const storage = new MemoryProvider();
    const coordinator = new CrossTabCoordinator();
    const notify = vi.spyOn(coordinator, 'notifyChanges');
    const mountTable = new MountTable();
    mountTable.mount('/', storage, {
      class: 'authored',
      backend: 'memory',
      storageRootKey: 'memory:notice',
    });
    const service = new WorkspaceFileService({
      providerRegistry: new ProviderRegistry({
        databasePrefix: 'tau-notice-version',
      }),
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
      crossTabCoordinator: coordinator,
      mountTable,
    });
    try {
      const view = service.createRootedFileSystem('/');
      await view.apply!({
        entries: [{ op: 'write', path: 'proj/a.ts', data: 'a' }],
      });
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
  });
});
