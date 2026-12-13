/**
 * One pass's plan (project identity blueprint, Discovery classification; OQ18, OQ20): where byte-copy evidence is read,
 * and what a registration and a copy compared again are held by. A byte copy that syncs with no notice is the one
 * outcome OQ18 rules out, so every directory registered beside another copy is read, and one that could not be read
 * holds (index-contract review A1: unknown is never absent).
 */
import { describe, expect, it, vi } from 'vitest';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { projectToManifest } from '@taucad/types';
import type { ProjectLocator, ProjectProbeLocation } from '@taucad/filesystem';
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import { workingCopyLocatorKey } from '@taucad/files-ui/filesystem/working-copy-row';
import type { LibraryDiscoveryEntry, LibraryDiscoveryResult } from '#types/library-discovery.types.js';
import type { CopyEvidence } from '#runtime/working-copy-reconciliation.js';
import type { ProjectLibraryObjectStore } from '#types/project-library-io.types.js';
import type { DiscoveryUpsert as Upsert } from '#runtime/project-library-storage.js';

const holdsSet = vi.fn(async () => undefined);
const upgradeDropped = vi.fn(async (): Promise<WorkingCopyRow[]> => []);
const dropsSettled = vi.fn(async () => undefined);
const configChangesApplied = vi.fn(async (_changes: unknown) => undefined);
const storedRows = vi.fn(async (_keys: readonly string[]): Promise<ReadonlyMap<string, WorkingCopyRow>> => new Map());
vi.mock('@taucad/files-ui/filesystem/handle-store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listWorkspaces: async () => [],
  setWorkingCopyHolds: holdsSet,
  getUpgradeDroppedWorkingCopies: upgradeDropped,
  settleUpgradeDroppedWorkingCopies: dropsSettled,
  registerWorkingCopies: async () => [],
  applyProjectFileSystemConfigChanges: configChangesApplied,
  getWorkingCopyRows: storedRows,
}));

const { applyDiscovery, persistentStorageRootKey, planDiscovery } = await import('#runtime/project-library-storage.js');
type Ports = Parameters<typeof planDiscovery>[1];

const id = (letter: string): ProjectId => projectIdSchema.parse(`proj_${letter.repeat(21)}`);
const key = (letter: string): WorkingCopyId => workingCopyIdSchema.parse(`wc_${letter.repeat(21)}`);
const projectP = id('p');
const projectQ = id('q');
const manifest = projectToManifest({ name: 'Gearbox', description: '', tags: [], assets: {} });
const homeKey = persistentStorageRootKey({ backend: 'opfs' });
const d1 = '11111111-1111-4111-8111-111111111111';
const d2 = '22222222-2222-4222-8222-222222222222';

const at = (directory: string): ProjectLocator => ({
  backend: 'opfs',
  storageRootKey: homeKey,
  relativeDirectory: directory,
});

// oxlint-disable-next-line eslint/max-params -- a row reads as its key, project and place, then its facts.
const row = (
  workingCopyId: WorkingCopyId,
  projectId: ProjectId,
  directory: string,
  extra: Partial<Pick<WorkingCopyRow, 'origin' | 'recordDevices' | 'cloudHeld' | 'cloudRemote'>> = {},
): WorkingCopyRow => ({
  backend: 'opfs',
  providerBasePath: directory,
  workingCopyId,
  projectId,
  origin: 'discovered',
  ...extra,
});

const valid = (projectId: ProjectId, directory: string): LibraryDiscoveryEntry => ({
  status: 'valid',
  projectId,
  manifest,
  locator: at(directory),
});

const pass = (entries: readonly LibraryDiscoveryEntry[]): LibraryDiscoveryResult => ({
  roots: [{ status: 'complete', root: { backend: 'opfs' } }],
  entries,
});

const worker = {
  getProjectLibraryStates: async () => [],
  getPendingProjectOperations: async () => [],
} as unknown as ProjectLibraryObjectStore;

/** Ports whose probe reads every nominated place vacant and whose evidence is read from `found`, by directory. */
const ports = (found: Readonly<Record<string, CopyEvidence | undefined>>): Ports & { read: string[] } => {
  const read: string[] = [];
  return {
    read,
    readiedWorker: async () => worker,
    probe: async (_projectId, locators) => ({
      locations: locators.map((locator) => ({ locator, status: 'vacant' }) satisfies ProjectProbeLocation),
    }),
    readEvidence: async (_projectId, locator) => {
      read.push(locator.relativeDirectory);
      return found[locator.relativeDirectory];
    },
  };
};

const plan = async (
  rows: readonly WorkingCopyRow[],
  entries: readonly LibraryDiscoveryEntry[],
  given: Ports,
): Promise<readonly Upsert[]> => {
  const planned = await planDiscovery({ result: pass(entries), rows, quarantinedLocators: new Map() }, given);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the machine carries a plan's writes opaquely.
  return planned.writes.upserts as readonly Upsert[];
};

const registrationAt = (upserts: readonly Upsert[], directory: string) =>
  upserts.flatMap((upsert) =>
    upsert.kind === 'register' && upsert.registration.location.providerBasePath === directory
      ? [upsert.registration]
      : [],
  )[0];

const live = row(key('y'), projectP, 'gearbox', { origin: 'migrated', recordDevices: { current: [d1], retired: [] } });

describe('planDiscovery: byte-copy evidence (OQ18, OQ20)', () => {
  describe('a byte copy written over a stale row’s directory', () => {
    /* Row X still holds Q at `gear`; the disk there now holds a byte copy of P, beside P's live copy. */
    const stale = row(key('x'), projectQ, 'gear');
    const entries = [valid(projectP, 'gearbox'), valid(projectP, 'gear')];

    it('should read the new copy’s evidence and hold it by the device it shares', async () => {
      const given = ports({ gear: { devices: { current: [d1], retired: [] }, cloudRepository: true, held: false } });

      const upserts = await plan([stale, live], entries, given);

      expect(given.read).toContain('gear');
      expect(registrationAt(upserts, 'gear')).toMatchObject({ cloudHeld: { devices: [d1] } });
    });

    it('should hold it when its evidence could not be read, never reading it as absent', async () => {
      const given = ports({ gear: undefined });

      const upserts = await plan([stale, live], entries, given);

      expect(given.read).toContain('gear');
      expect(registrationAt(upserts, 'gear')).toMatchObject({ cloudHeld: { devices: [] } });
    });
  });

  describe('when evidence is read', () => {
    it('should read nothing for a lone new copy or for known copies whose rows hold their devices', async () => {
      const given = ports({});

      const upserts = await plan([live], [valid(projectP, 'gearbox'), valid(projectQ, 'lone')], given);

      expect(given.read).toEqual([]);
      expect(registrationAt(upserts, 'lone')?.cloudHeld).toBeUndefined();
    });

    it('should read a new copy beside another and a sibling whose row holds no devices yet, each once', async () => {
      const unopened = row(key('y'), projectP, 'gearbox', { origin: 'migrated' });
      const given = ports({
        gearbox: { devices: { current: [d1], retired: [] }, cloudRepository: true, held: false },
        copy: { devices: { current: [d1], retired: [] }, cloudRepository: true, held: false },
      });

      const upserts = await plan([unopened], [valid(projectP, 'gearbox'), valid(projectP, 'copy')], given);

      expect(given.read.toSorted()).toEqual(['copy', 'gearbox']);
      expect(registrationAt(upserts, 'copy')).toMatchObject({ cloudHeld: { devices: [d1] } });
    });
  });

  /* CodeRabbit on taucad/tau#3397: a row the pass re-points is a sibling at its new place, whose current devices are
   * what a byte copy taken since it moved shares. */
  describe('a sibling the pass re-points', () => {
    it('should compare a new copy with the devices read at the sibling’s new place', async () => {
      const d3 = '33333333-3333-4333-8333-333333333333';
      const moving = row(key('m'), projectP, 'old', { recordDevices: { current: [d1], retired: [] } });
      const given = ports({
        moved: { devices: { current: [d1, d3], retired: [] }, cloudRepository: false, held: false },
        copy: { devices: { current: [d3], retired: [] }, cloudRepository: false, held: false },
      });

      const upserts = await plan([moving], [valid(projectP, 'moved'), valid(projectP, 'copy')], given);

      expect(upserts).toContainEqual(expect.objectContaining({ kind: 'repoint' }));
      expect(registrationAt(upserts, 'copy')).toMatchObject({ cloudHeld: { devices: [d3] } });
    });
  });

  describe('a copy compared again at each pass until it opens', () => {
    const earlier = row(key('r'), projectP, 'copy');
    const entries = [valid(projectP, 'gearbox'), valid(projectP, 'copy')];

    it('should hold a registered copy that has never opened once a sibling’s devices show it is a byte copy', async () => {
      const given = ports({
        gearbox: { devices: { current: [d1], retired: [] }, cloudRepository: false, held: false },
        copy: { devices: { current: [d1], retired: [] }, cloudRepository: false, held: false },
      });

      const upserts = await plan([live, earlier], entries, given);

      expect(upserts).toContainEqual({
        kind: 'hold',
        workingCopyId: earlier.workingCopyId,
        cloudHeld: { devices: [d1] },
      });
      expect(upserts.filter((upsert) => upsert.kind === 'hold')).toHaveLength(1);
    });

    it('should leave a copy whose devices are its own, or one that has opened or is held already', async () => {
      const own = ports({ copy: { devices: { current: [d2], retired: [] }, cloudRepository: true, held: false } });
      const ownUpserts = await plan([live, earlier], entries, own);
      expect(ownUpserts.filter((upsert) => upsert.kind === 'hold')).toEqual([]);

      const opened = row(key('r'), projectP, 'copy', { recordDevices: { current: [d1], retired: [] } });
      const held = row(key('r'), projectP, 'copy', { cloudHeld: { devices: [d1] } });
      for (const copy of [opened, held]) {
        const given = ports({ copy: { devices: { current: [d1], retired: [] }, cloudRepository: true, held: false } });
        // oxlint-disable-next-line no-await-in-loop -- one plan per case.
        const upserts = await plan([live, copy], entries, given);
        expect(upserts.filter((upsert) => upsert.kind === 'hold')).toEqual([]);
      }
    });

    it('should not compare it with a held sibling, whose devices it rotated away from its source', async () => {
      const heldSibling = row(key('y'), projectP, 'gearbox', {
        recordDevices: { current: [d2], retired: [d1] },
      });
      const given = ports({
        gearbox: { devices: { current: [d2], retired: [d1] }, cloudRepository: false, held: true },
        copy: { devices: { current: [d1], retired: [] }, cloudRepository: true, held: false },
      });

      const upserts = await plan([heldSibling, earlier], entries, given);

      expect(upserts.filter((upsert) => upsert.kind === 'hold')).toEqual([]);
    });

    describe('when the source is the copy compared again', () => {
      /* A, the source, was registered with no hold; B, its byte copy, was held, released and opened, rotating the
       * device it shared with A into its retired set. */
      const source = row(key('a'), projectP, 'gearbox');
      const opened = row(key('b'), projectP, 'copy', { recordDevices: { current: [d2], retired: [d1] } });
      const sourceEvidence: CopyEvidence = {
        devices: { current: [d1], retired: [] },
        cloudRepository: false,
        held: false,
      };

      it('should not hold the source by the device its opened copy retired', async () => {
        const given = ports({
          gearbox: sourceEvidence,
          copy: { devices: { current: [d2], retired: [d1] }, cloudRepository: false, held: false },
        });

        const upserts = await plan([source, opened], entries, given);

        expect(upserts.filter((upsert) => upsert.kind === 'hold')).toEqual([]);
      });

      it('should not hold the source by a copy whose evidence could not be read, never reading it as unheld', async () => {
        const given = ports({ gearbox: sourceEvidence, copy: undefined });

        const upserts = await plan([source, opened], entries, given);

        expect(given.read).toContain('copy');
        expect(upserts.filter((upsert) => upsert.kind === 'hold')).toEqual([]);
      });
    });

    it('should hold it by the devices a sibling stored at its open when that sibling’s evidence could not be read', async () => {
      /* The sibling has opened, so its row stored its current devices; its folder could not be read this pass. Missing
       * evidence holds (OQ20): the stored devices stand in for it, never leaving the sibling out. */
      const openedSibling = row(key('y'), projectP, 'gearbox', {
        origin: 'migrated',
        recordDevices: { current: [d1], retired: [] },
      });
      const given = ports({
        gearbox: undefined,
        copy: { devices: { current: [d1], retired: [] }, cloudRepository: false, held: false },
      });

      const upserts = await plan([openedSibling, earlier], entries, given);

      expect(given.read).toEqual(expect.arrayContaining(['gearbox', 'copy']));
      expect(upserts).toContainEqual({
        kind: 'hold',
        workingCopyId: earlier.workingCopyId,
        cloudHeld: { devices: [d1] },
      });
    });

    it('should wait for a later pass when the copy’s own evidence could not be read, taking no hold with no devices', async () => {
      const given = ports({
        gearbox: { devices: { current: [d1], retired: [] }, cloudRepository: false, held: false },
        copy: undefined,
      });

      const upserts = await plan([live, earlier], entries, given);

      expect(given.read).toContain('copy');
      expect(upserts.filter((upsert) => upsert.kind === 'hold')).toEqual([]);
    });

    it('should apply a hold through the store, which only ever adds one', async () => {
      holdsSet.mockClear();
      const fileManager = { workspace: { syncProjectRoots: async () => undefined } } as unknown as Parameters<
        typeof applyDiscovery
      >[0];

      await applyDiscovery(fileManager, async () => worker, {
        writes: {
          upserts: [{ kind: 'hold', workingCopyId: earlier.workingCopyId, cloudHeld: { devices: [d1] } }],
          deletes: [],
        },
        stopped: () => false,
      });

      expect(holdsSet).toHaveBeenCalledExactlyOnceWith([
        { workingCopyId: earlier.workingCopyId, cloudHeld: { devices: [d1] } },
      ]);
    });
  });

  /*
   * W9: a pass reads its rows, then probes. A separation marks its row before its identity write, so a pass that read
   * the row unmarked and then probed the new identity as a vacancy finds the row marked when it applies its drop.
   */
  describe('a drop a separation overtook (W9, OQ22)', () => {
    const copy = row(key('a'), projectP, 'gearbox');
    const fileManager = { workspace: { syncProjectRoots: async () => undefined } } as unknown as Parameters<
      typeof applyDiscovery
    >[0];

    it('should plan a drop with the row as the pass read it', async () => {
      const upserts = await plan([copy], [valid(projectQ, 'gearbox')], ports({}));

      expect(upserts).toContainEqual({
        kind: 'drop-seen',
        rows: [{ workingCopyId: copy.workingCopyId, projectId: projectP, locator: workingCopyLocatorKey(copy) }],
      });
    });

    it.each([
      ['marked', { ...copy, separating: { projectId: projectQ } }],
      ['moved to its new project', { ...copy, projectId: projectQ }],
      ['gone, its remover releasing it', undefined],
    ])('should keep the device state of a row %s since the pass read it', async (_name, stored) => {
      configChangesApplied.mockClear();
      const released = vi.fn(async () => undefined);
      storedRows.mockResolvedValueOnce(new Map(stored === undefined ? [] : [[copy.workingCopyId, stored]]));

      const releasing = { ...worker, deleteProjectResources: released } as unknown as ProjectLibraryObjectStore;
      await applyDiscovery(fileManager, async () => releasing, {
        writes: {
          upserts: [
            {
              kind: 'drop-seen',
              rows: [{ workingCopyId: copy.workingCopyId, projectId: projectP, locator: workingCopyLocatorKey(copy) }],
            },
          ],
          deletes: [copy.workingCopyId],
        },
        stopped: () => false,
      });

      expect(released).not.toHaveBeenCalled();
      expect(configChangesApplied).not.toHaveBeenCalledWith(expect.objectContaining({ deletes: [copy.workingCopyId] }));
    });

    /* W9 review M3: a marked row whose directory is gone is dropped once the resume gives its separation up. */
    it('should drop a marked row whose directory is gone once its mark is cleared, and not before', async () => {
      const marked = { ...copy, separating: { projectId: projectQ } };
      const upserts = await plan([marked], [], ports({}));
      const seen = upserts.find((upsert) => upsert.kind === 'drop-seen');
      expect(seen).toEqual({
        kind: 'drop-seen',
        rows: [
          {
            workingCopyId: copy.workingCopyId,
            projectId: projectP,
            locator: workingCopyLocatorKey(copy),
          },
        ],
      });
      const writes = { upserts: [seen!], deletes: [copy.workingCopyId] };
      const released = vi.fn(async () => undefined);
      const releasing = {
        ...worker,
        deleteProjectResources: released,
      } as unknown as ProjectLibraryObjectStore;

      storedRows.mockResolvedValueOnce(new Map([[copy.workingCopyId, marked]]));
      await applyDiscovery(fileManager, async () => releasing, {
        writes,
        stopped: () => false,
      });
      expect(released).not.toHaveBeenCalled();

      /* The resume found the directory gone and cleared the mark: the row is the one the pass read. */
      const { separating: _mark, ...cleared } = marked;
      storedRows.mockResolvedValueOnce(new Map([[copy.workingCopyId, cleared]]));
      await applyDiscovery(fileManager, async () => releasing, {
        writes,
        stopped: () => false,
      });
      expect(released).toHaveBeenCalledExactlyOnceWith(copy.workingCopyId);
    });

    it('should apply a drop whose row is still the one the pass read', async () => {
      const released = vi.fn(async () => undefined);
      storedRows.mockResolvedValueOnce(new Map([[copy.workingCopyId, copy]]));

      const releasing = { ...worker, deleteProjectResources: released } as unknown as ProjectLibraryObjectStore;
      await applyDiscovery(fileManager, async () => releasing, {
        writes: {
          upserts: [
            {
              kind: 'drop-seen',
              rows: [{ workingCopyId: copy.workingCopyId, projectId: projectP, locator: workingCopyLocatorKey(copy) }],
            },
          ],
          deletes: [copy.workingCopyId],
        },
        stopped: () => false,
      });

      expect(released).toHaveBeenCalledExactlyOnceWith(copy.workingCopyId);
    });
  });

  describe('the key a registration takes back (OQ21)', () => {
    it('should register a directory an unfinished create journaled under the key that create will commit', async () => {
      const journaledKey = key('j');
      const pending = {
        ...ports({}),
        journaled: () =>
          [
            {
              kind: 'create',
              operationId: 'op-1',
              projectId: projectP,
              backend: 'opfs',
              providerBasePath: 'fresh',
              library: { workingCopyId: journaledKey, projectId: projectP, lastActivityAt: 1 },
            },
            {
              kind: 'create',
              operationId: 'op-2',
              projectId: projectQ,
              backend: 'opfs',
              providerBasePath: 'other',
              library: { workingCopyId: key('k'), projectId: projectQ, lastActivityAt: 1 },
            },
          ] as unknown as ReturnType<NonNullable<Ports['journaled']>>,
      };

      const upserts = await plan([], [valid(projectP, 'fresh'), valid(projectP, 'other')], pending);

      expect(registrationAt(upserts, 'fresh')?.recoveredKey).toBe(journaledKey);
      /* Another project's operation at a place names no key for this project's directory there. */
      expect(registrationAt(upserts, 'other')?.recoveredKey).toBeUndefined();
    });
  });

  describe('the key a registration takes back by its library-state row (OQ21)', () => {
    /* CodeRabbit on taucad/tau#3397: a migrated row's state, which has recorded no place yet, is matched by its key
     * only; the state last seen at the exact place is the copy's own, whatever order the states are read in. */
    it('should take back the key of the state last seen at the place before a placeless migrated key', async () => {
      const seen = key('s');
      const states = [
        { workingCopyId: migratedWorkingCopyId(projectP), projectId: projectP, lastActivityAt: 1 },
        {
          workingCopyId: seen,
          projectId: projectP,
          lastActivityAt: 1,
          locator: { storageRootKey: homeKey, relativeDirectory: 'fresh' },
        },
      ];
      const given = {
        ...ports({}),
        readiedWorker: async () =>
          ({ ...worker, getProjectLibraryStates: async () => states }) as unknown as ProjectLibraryObjectStore,
      };

      const upserts = await plan([], [valid(projectP, 'fresh')], given);

      expect(registrationAt(upserts, 'fresh')?.recoveredKey).toBe(seen);
    });
  });

  describe('a route row the store upgrade did not carry (OQ13)', () => {
    /* `shared` was named by two configs; P's was carried, Q's was dropped with its device state under key Q. */
    const carried = row(key('y'), projectP, 'shared', { origin: 'migrated' });
    const droppedQ: WorkingCopyRow = {
      ...row(key('q'), projectQ, 'shared'),
      workingCopyId: migratedWorkingCopyId(projectQ),
      origin: 'migrated',
    };

    const planned = async (entries: readonly LibraryDiscoveryEntry[], rows: readonly WorkingCopyRow[] = [carried]) => {
      upgradeDropped.mockResolvedValueOnce([droppedQ]);
      return planDiscovery({ result: pass(entries), rows, quarantinedLocators: new Map() }, ports({}));
    };

    it('should sweep its device state once its directory is read whole holding another project', async () => {
      const { writes } = await planned([valid(projectP, 'shared')]);

      expect(writes.deletes).toEqual([droppedQ.workingCopyId]);
      expect(writes.upserts).toContainEqual({ kind: 'settle-dropped', workingCopyIds: [droppedQ.workingCopyId] });
    });

    it('should keep it for the directory that holds its project and takes its key back', async () => {
      upgradeDropped.mockResolvedValueOnce([droppedQ]);
      const recovering = {
        ...ports({}),
        readiedWorker: async () =>
          ({
            ...worker,
            getProjectLibraryStates: async () => [
              { workingCopyId: droppedQ.workingCopyId, projectId: projectQ, lastActivityAt: 1 },
            ],
          }) as unknown as ProjectLibraryObjectStore,
      };
      const { writes } = await planDiscovery(
        { result: pass([valid(projectQ, 'shared')]), rows: [carried], quarantinedLocators: new Map() },
        recovering,
      );

      expect(writes.deletes).not.toContain(droppedQ.workingCopyId);
      expect(registrationAt(writes.upserts as readonly Upsert[], 'shared')).toMatchObject({
        location: { projectId: projectQ },
        recoveredKey: droppedQ.workingCopyId,
      });
      expect(writes.upserts).toContainEqual({ kind: 'settle-dropped', workingCopyIds: [droppedQ.workingCopyId] });
    });

    it('should sweep it once its project is held at its place under another key, which nothing can take back', async () => {
      /* No library-state row recovers key Q, so this pass registers Q's directory under a minted key. */
      const registering = await planned([valid(projectQ, 'shared')]);
      expect(registrationAt(registering.writes.upserts as readonly Upsert[], 'shared')?.recoveredKey).toBeUndefined();
      expect(registering.writes.deletes).toContain(droppedQ.workingCopyId);
      expect(registering.writes.upserts).toContainEqual({
        kind: 'settle-dropped',
        workingCopyIds: [droppedQ.workingCopyId],
      });

      /* A later pass that finds the minted row there settles a record the earlier pass did not. */
      const minted = row(key('m'), projectQ, 'shared');
      const later = await planned([valid(projectQ, 'shared')], [minted]);
      expect(later.writes.deletes).toEqual([droppedQ.workingCopyId]);
    });

    it('should wait while its directory is unreadable or awaits adoption, never reading it as absent', async () => {
      const unreadable: LibraryDiscoveryEntry = {
        status: 'invalid',
        locator: at('shared'),
        issue: { code: 'identity-unavailable', message: 'busy' },
      };
      const adoption: LibraryDiscoveryEntry = {
        status: 'adoption-required',
        manifest,
        locator: at('shared'),
        issue: { code: 'manifest-invalid-json', message: 'bad' },
      };
      for (const entry of [unreadable, adoption]) {
        // oxlint-disable-next-line no-await-in-loop -- one plan per case.
        const { writes } = await planned([entry]);
        expect(writes.deletes).toEqual([]);
        expect(writes.upserts).toEqual([]);
      }
    });

    it('should wait while an unfinished operation claims its place', async () => {
      upgradeDropped.mockResolvedValueOnce([droppedQ]);
      const { writes } = await planDiscovery(
        {
          result: pass([valid(projectP, 'shared')]),
          rows: [carried],
          quarantinedLocators: new Map([[`${homeKey}\u0000shared`, projectQ]]),
        },
        ports({}),
      );

      expect(writes.deletes).toEqual([]);
      expect(writes.upserts).toEqual([]);
    });

    it('should sweep a place the pass read empty only once a probe reads its project vacant there', async () => {
      const probing = (status: ProjectProbeLocation['status'] | 'fails'): Ports & { probed: ProjectId[] } => {
        const probed: ProjectId[] = [];
        return {
          ...ports({}),
          probed,
          probe: async (projectId, locators) => {
            probed.push(projectId);
            if (status === 'fails') {
              throw new Error('busy');
            }
            return { locations: locators.map((locator) => ({ locator, status })) };
          },
        };
      };
      for (const status of ['held', 'unknown', 'fails'] as const) {
        upgradeDropped.mockResolvedValueOnce([droppedQ]);
        const given = probing(status);
        // oxlint-disable-next-line no-await-in-loop -- one plan per case.
        const { writes } = await planDiscovery({ result: pass([]), rows: [], quarantinedLocators: new Map() }, given);
        expect(given.probed).toEqual([projectQ]);
        expect(writes.deletes).toEqual([]);
        expect(writes.upserts).toEqual([]);
      }

      upgradeDropped.mockResolvedValueOnce([droppedQ]);
      const { writes } = await planDiscovery(
        { result: pass([]), rows: [], quarantinedLocators: new Map() },
        probing('vacant'),
      );
      expect(writes.deletes).toEqual([droppedQ.workingCopyId]);
    });

    it('should wait while its directory cannot be read whole', async () => {
      upgradeDropped.mockResolvedValueOnce([droppedQ]);
      const { writes } = await planDiscovery(
        {
          result: { roots: [{ status: 'inaccessible', root: { backend: 'opfs' }, reason: 'busy' }], entries: [] },
          rows: [carried],
          quarantinedLocators: new Map(),
        },
        ports({}),
      );

      expect(writes.deletes).toEqual([]);
      expect(writes.upserts).toEqual([]);
    });

    it('should settle the record once applied', async () => {
      dropsSettled.mockClear();
      const fileManager = { workspace: { syncProjectRoots: async () => undefined } } as unknown as Parameters<
        typeof applyDiscovery
      >[0];

      await applyDiscovery(fileManager, async () => worker, {
        writes: { upserts: [{ kind: 'settle-dropped', workingCopyIds: [droppedQ.workingCopyId] }], deletes: [] },
        stopped: () => false,
      });

      expect(dropsSettled).toHaveBeenCalledExactlyOnceWith([droppedQ.workingCopyId]);
    });
  });
});

/* OQ7: a row's cloud mark is its copy's own connection, so every pass that read a copy's git config stores what it read,
 * and only where it changed. */
describe('planDiscovery: a copy’s cloud remote (OQ7)', () => {
  const evidence = (cloudRepository: boolean): CopyEvidence => ({
    devices: { current: [d1], retired: [] },
    cloudRepository,
    held: false,
  });

  it('should register a copy with the cloud remote its evidence read', async () => {
    const upserts = await plan(
      [live],
      [valid(projectP, 'gearbox'), valid(projectP, 'copy')],
      ports({ copy: evidence(true) }),
    );

    expect(registrationAt(upserts, 'copy')).toMatchObject({ cloudRemote: true });
  });

  it('should store a known copy’s cloud remote where the read changed it, and nothing where it did not', async () => {
    const changed = row(key('c'), projectP, 'changed', { cloudRemote: true });
    const unchanged = row(key('u'), projectP, 'unchanged', { cloudRemote: false });
    const unknown = row(key('n'), projectP, 'unknown');
    const entries = [valid(projectP, 'changed'), valid(projectP, 'unchanged'), valid(projectP, 'unknown')];
    const given = ports({ changed: evidence(false), unchanged: evidence(false), unknown: evidence(true) });

    const upserts = await plan([changed, unchanged, unknown], entries, given);

    expect(
      upserts
        .filter((upsert) => upsert.kind === 'facts')
        .toSorted((a, b) => a.workingCopyId.localeCompare(b.workingCopyId)),
    ).toEqual([
      {
        kind: 'facts',
        workingCopyId: changed.workingCopyId,
        cloudRemote: false,
        seen: { locator: workingCopyLocatorKey(changed), cloudRemote: true },
      },
      {
        kind: 'facts',
        workingCopyId: unknown.workingCopyId,
        cloudRemote: true,
        seen: { locator: workingCopyLocatorKey(unknown), cloudRemote: undefined },
      },
    ]);
  });

  /* A fact is written only over the row the pass saw: a re-pointed row is seen at the place the pass moves it to. */
  it('should name a re-pointed copy’s fact by the row at its new place', async () => {
    const moving = row(key('m'), projectQ, 'old', { cloudRemote: false });

    const upserts = await plan([moving], [valid(projectQ, 'moved')], ports({ moved: evidence(true) }));

    expect(upserts.filter((upsert) => upsert.kind === 'facts')).toEqual([
      {
        kind: 'facts',
        workingCopyId: moving.workingCopyId,
        cloudRemote: true,
        seen: { locator: workingCopyLocatorKey({ ...moving, providerBasePath: 'moved' }), cloudRemote: false },
      },
    ]);
  });

  it('should store nothing for a copy whose evidence it did not read', async () => {
    const lone = row(key('l'), projectQ, 'lone', { cloudRemote: true });

    const upserts = await plan([lone], [valid(projectQ, 'lone')], ports({}));

    expect(upserts).toEqual([]);
  });

  it('should write the facts in the moves’ write, and sync no roots for facts alone', async () => {
    configChangesApplied.mockClear();
    const syncProjectRoots = vi.fn(async () => undefined);
    const fileManager = { workspace: { syncProjectRoots } } as unknown as Parameters<typeof applyDiscovery>[0];

    await applyDiscovery(fileManager, async () => worker, {
      writes: {
        upserts: [
          { kind: 'facts', workingCopyId: key('c'), cloudRemote: false, seen: { locator: 'l', cloudRemote: true } },
        ],
        deletes: [],
      },
      stopped: () => false,
    });

    expect(configChangesApplied).toHaveBeenCalledExactlyOnceWith({
      upserts: [],
      deletes: [],
      facts: [{ workingCopyId: key('c'), cloudRemote: false, seen: { locator: 'l', cloudRemote: true } }],
    });
    expect(syncProjectRoots).not.toHaveBeenCalled();
  });
});
