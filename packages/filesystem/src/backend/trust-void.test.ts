// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { openTrustTable } from '#backend/trust-table.js';
import type { AnsweredRow, RowChange, RowIds, TrustTable } from '#backend/trust-table.js';
import { resetEpoch } from '#backend/canary.js';
import type { Changeset } from '#changeset.js';
import { entryIdsKey } from '#entry-ids.js';
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import {
  bindRealm,
  idsOf,
  newSeededTable,
  projRootId,
  seedTrustReader,
  trustStorageRootKey,
} from '#testing/trust-rows.js';
import { ChangeEventBus } from '#change-event-bus.js';
import { MountTable } from '#mount-table.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { WorkspaceFileService } from '#workspace-file-service.js';
import type { RootedFileSystem } from '#rooted-views.js';

/*
 * STO-25 E1b-VI (rulings 22, 25, 27 and 28): the ids a changeset carries reach its rows held, and become the rows' own
 * only once the writer read the bytes back (`confirmIds`); a write that could not verify them strips them durably
 * (`voidIds`). Neither a fresh session, another tab, nor a reader between the record and the confirm ever trusts ids no
 * write verified and no measure read.
 */

const encoder = new TextEncoder();
const blobOid = 'b'.repeat(40);
const sha256 = 'c'.repeat(64);
const restores: Array<() => void> = [];
const closes: Array<() => void> = [];

afterEach(() => {
  for (const close of closes.splice(0)) {
    close();
  }
  for (const restore of restores.splice(0)) {
    restore();
  }
  vi.restoreAllMocks();
});

/** One record of `rows` on root `r` by `realm`, through its own mark, as the seam makes it. */
const recordRows = async (table: TrustTable, rows: ReadonlyArray<Omit<RowChange, 'root'>>, realm = 'realm-a') => {
  const own = await table.mark({
    realm,
    requests: [{ root: 'r', paths: rows.map(({ path }) => path), prefixes: [] }],
    origin: 'edit',
  });
  return table.record({ own, rows: rows.map((row) => ({ root: 'r', ...row })), prefixes: [] });
};

const versionOf = async (table: TrustTable, root = 'r'): Promise<number> => {
  const snapshot = await table.snapshot(root);
  return snapshot.version;
};

/** A row's ids, or `undefined` with none. */
const idsAt = async (table: TrustTable, path: string): Promise<RowIds | undefined> => {
  const row = await table.row('r', path);
  return row?.ids;
};

const answered: AnsweredRow = {
  checkoutId: checkoutIdSchema.parse('live'),
  treeId: treeIdSchema.parse('a'.repeat(40)),
  epoch: 0,
  version: 0,
  head: undefined,
  rules: 'rules',
  ignores: '',
  entries: 'digest',
};

describe('E1b-VI: held ids in the table', () => {
  it('keeps a writer’s held ids out of the row’s ids until confirmIds, which leaves the root version as it is', async () => {
    const { table } = await newSeededTable();
    await recordRows(table, [
      { path: 'a.ts', stat: { size: 1, mtimeMs: 1 }, heldIds: { blobOid } },
      { path: 'b.ts', stat: { size: 1, mtimeMs: 1 }, ids: { sha256 } },
      { path: 'gone.ts', heldIds: { blobOid } },
    ]);
    const before = await versionOf(table);
    const held = await table.row('r', 'a.ts');
    expect(held).toMatchObject({ heldIds: { blobOid } });
    expect(held?.ids).toBeUndefined();
    /* A tombstone never keeps ids, held or not. */
    expect(await table.row('r', 'gone.ts')).not.toHaveProperty('heldIds');

    await expect(table.confirmIds!({ root: 'r', paths: ['a.ts', 'b.ts', 'gone.ts', 'none.ts'] })).resolves.toEqual([
      true,
      false,
      false,
      false,
    ]);

    const confirmed = await table.row('r', 'a.ts');
    expect(confirmed).toMatchObject({ ids: { blobOid }, version: held!.version, size: 1, mtimeMs: 1 });
    expect(confirmed).not.toHaveProperty('heldIds');
    expect(await table.row('r', 'b.ts')).toMatchObject({ ids: { sha256 } });
    expect(await versionOf(table)).toBe(before);
  });

  it('confirms nothing a later record, a flag or an open mark owns now', async () => {
    const { table } = await newSeededTable();
    await recordRows(
      table,
      ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map((path) => ({
        path,
        stat: { size: 1, mtimeMs: 1 },
        heldIds: { blobOid },
      })),
    );
    /* A later save replaces a.ts's row; recovery flags b.ts; another writer is at c.ts now. */
    await recordRows(table, [{ path: 'a.ts', stat: { size: 2, mtimeMs: 2 } }], 'realm-b');
    const flaggedMark = await table.mark({
      realm: 'realm-dead',
      requests: [{ root: 'r', paths: ['b.ts'], prefixes: [] }],
      origin: 'edit',
    });
    await table.recover({
      mark: flaggedMark[0]!,
      rows: [{ root: 'r', path: 'b.ts', stat: { size: 1, mtimeMs: 1 }, flag: { reason: 'possibly-incomplete' } }],
      prefixes: [],
      settled: ['b.ts'],
    });
    await table.mark({ realm: 'realm-c', requests: [{ root: 'r', paths: ['c.ts'], prefixes: [] }], origin: 'edit' });

    await expect(table.confirmIds!({ root: 'r', paths: ['a.ts', 'b.ts', 'c.ts', 'd.ts'] })).resolves.toEqual([
      false,
      false,
      false,
      true,
    ]);
    await expect(idsAt(table, 'a.ts')).resolves.toBeUndefined();
    await expect(idsAt(table, 'b.ts')).resolves.toBeUndefined();
    await expect(idsAt(table, 'c.ts')).resolves.toBeUndefined();
    await expect(idsAt(table, 'd.ts')).resolves.toEqual({ blobOid });
  });

  it('voids ids, held or not, keeping each row’s stat, version and flag, and raises the root version once', async () => {
    const { table } = await newSeededTable();
    await recordRows(table, [
      { path: 'a.ts', stat: { size: 1, mtimeMs: 1 }, ids: { blobOid } },
      { path: 'b.ts', stat: { size: 2, mtimeMs: 2 }, heldIds: { sha256 } },
      { path: 'c.ts', stat: { size: 3, mtimeMs: 3 }, ids: { blobOid } },
      { path: 'plain.ts', stat: { size: 4, mtimeMs: 4 } },
    ]);
    const before = await versionOf(table);
    const rowA = await table.row('r', 'a.ts');

    await expect(table.voidIds!({ root: 'r', paths: ['a.ts', 'b.ts', 'plain.ts', 'none.ts'] })).resolves.toBe(
      before + 1,
    );

    const voided = await table.row('r', 'a.ts');
    const { ids: _stripped, ...kept } = rowA!;
    expect(voided).toEqual(kept);
    expect(await table.row('r', 'b.ts')).not.toHaveProperty('heldIds');
    expect(await table.row('r', 'b.ts')).toMatchObject({ size: 2, mtimeMs: 2, version: rowA!.version });
    /* A path the void does not name keeps its ids. */
    await expect(idsAt(table, 'c.ts')).resolves.toEqual({ blobOid });
    expect(await versionOf(table)).toBe(before + 1);

    /* Nothing left to void: no version raised. */
    await expect(table.voidIds!({ root: 'r', paths: ['a.ts', 'plain.ts'] })).resolves.toBeUndefined();
    expect(await versionOf(table)).toBe(before + 1);
  });

  it('refuses, after a void, the keep of an answered row computed before it, and keeps the old answer stale', async () => {
    const { table } = await newSeededTable();
    await recordRows(table, [{ path: 'a.ts', stat: { size: 1, mtimeMs: 1 }, ids: { blobOid } }]);
    const at = await versionOf(table);
    await expect(table.keepAnswered!({ root: 'r', row: { ...answered, version: at } })).resolves.toBe(true);
    /* Another tab answered from the same rows and has not kept its answer yet. */
    const late = { ...answered, version: at, treeId: treeIdSchema.parse('d'.repeat(40)) };

    await table.voidIds!({ root: 'r', paths: ['a.ts'] });

    await expect(table.keepAnswered!({ root: 'r', row: late })).resolves.toBe(false);
    /* The kept row is still stored, but at a version the root has left: `answeredHolds` refuses it (ruling 25). */
    const kept = await table.answered!('r', answered.checkoutId);
    expect(kept?.version).toBeLessThan(await versionOf(table));
  });

  it('keeps the flag recovery needs: a dead writer’s mark opened before the void is still recovered over the row', async () => {
    const { table } = await newSeededTable();
    await recordRows(table, [{ path: 'a.ts', stat: { size: 1, mtimeMs: 1 }, ids: { blobOid } }]);
    const [dead] = await table.mark({
      realm: 'realm-dead',
      requests: [{ root: 'r', paths: ['a.ts'], prefixes: [] }],
      origin: 'edit',
    });
    await table.voidIds!({ root: 'r', paths: ['a.ts'] });

    await table.recover({
      mark: dead!,
      rows: [{ root: 'r', path: 'a.ts', stat: { size: 1, mtimeMs: 1 }, flag: { reason: 'possibly-incomplete' } }],
      prefixes: [],
      settled: ['a.ts'],
    });

    await expect(table.row('r', 'a.ts')).resolves.toMatchObject({ flag: { reason: 'possibly-incomplete' } });
  });
});

/** A project at `/proj` of one memory storage, each session a realm of its own bound to one real table, trust on. */
const trustedProject = async () => {
  restores.push(seedTrustReader());
  const storage = new MemoryProvider();
  const { table, name } = await newSeededTable();
  await resetEpoch({ table, store: storage });
  let realms = 0;
  /* A session: a reload or another tab, with its own connection to the table unless one is given. */
  const session = (bound: TrustTable | undefined = openTrustTable(name)): RootedFileSystem => {
    const realm = bindRealm({ storage, policy: tauPathPolicy }, `realm-${String(realms++)}`, { table: bound });
    const mountTable = new MountTable();
    mountTable.mount('/proj', realm, {
      class: 'authored',
      backend: 'memory',
      storageRootKey: trustStorageRootKey,
      providerBasePath: 'proj',
    });
    const service = new WorkspaceFileService({
      providerRegistry: new ProviderRegistry({ databasePrefix: `tau-e1b-vi-${String(Math.random()).slice(2)}` }),
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
      mountTable,
      policy: tauPathPolicy,
      trust: 'on',
    });
    closes.push(() => {
      service.dispose();
    });
    return service.createRootedFileSystem('/proj');
  };
  return { storage, table, name, session };
};

/** A changeset writing `files`, carrying each file's blob id as apply-tree does. */
const treeWrite = async (files: Readonly<Record<string, string>>): Promise<Changeset> => {
  const ids: Record<string, RowIds> = {};
  for (const [path, text] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- a few files, in order.
    const both = await idsOf(encoder.encode(text));
    ids[path] = { blobOid: both.blobOid };
  }
  const changeset: Changeset & { [entryIdsKey]: Record<string, RowIds> } = {
    entries: Object.entries(files).map(([path, data]) => ({ op: 'write', path, data })),
    [entryIdsKey]: ids,
  };
  return changeset;
};

const untrustedReason = async (view: RootedFileSystem, path: string): Promise<string | undefined> => {
  const answer = await view.trustedEntries!();
  return answer.untrusted.find((entry) => entry.path === path)?.reason;
};

describe('E1b-VI: held ids through the rule, across sessions', () => {
  it('trusts a written path’s ids in no session until its writer confirms them, then in every session', async () => {
    const { session } = await trustedProject();
    const writer = session();
    await writer.apply!(await treeWrite({ 'main.ts': 'one\n' }));
    const other = session();

    await expect(untrustedReason(writer, 'main.ts')).resolves.toBe('no-ids');
    await expect(untrustedReason(other, 'main.ts')).resolves.toBe('no-ids');

    await expect(writer.confirmIds!(['main.ts'])).resolves.toEqual(['main.ts']);

    const { blobOid: blob } = await idsOf(encoder.encode('one\n'));
    for (const view of [writer, other, session()]) {
      // oxlint-disable-next-line no-await-in-loop -- one session after another.
      const answer = await view.trustedEntries!();
      expect(answer.trusted.find(({ path }) => path === 'main.ts')?.ids).toEqual({ blobOid: blob });
    }
  });

  it('voids a confirmed path’s ids for every session, and the row then reads as must-measure', async () => {
    const { session } = await trustedProject();
    const writer = session();
    await writer.apply!(await treeWrite({ 'main.ts': 'one\n', 'other.ts': 'two\n' }));
    await writer.confirmIds!(['main.ts', 'other.ts']);
    const { version: before } = await writer.trustedEntries!();

    await expect(writer.voidIds!(['main.ts'])).resolves.toBe(before + 1);

    for (const view of [writer, session()]) {
      // oxlint-disable-next-line no-await-in-loop -- one session after another.
      const answer = await view.trustedEntries!();
      expect(answer.untrusted).toContainEqual({ path: 'main.ts', reason: 'no-ids' });
      expect(answer.trusted.map(({ path }) => path)).toContain('other.ts');
      expect(answer.version).toBe(before + 1);
    }
    /* A measure records what the file holds, and it is trusted again. */
    const fresh = session();
    await expect(fresh.measure!(['main.ts'])).resolves.toMatchObject([{ path: 'main.ts', recorded: true }]);
    const remeasured = await fresh.trustedEntries!();
    expect(remeasured.trusted.map(({ path }) => path)).toContain('main.ts');
  });

  it('never lets a reader see the ids between the record’s commit and the confirm, nor after a writer that died there', async () => {
    const { storage, table, name, session } = await trustedProject();
    const seen: Array<string | undefined> = [];
    const reader = session();
    /* The writer's table: the moment its record commits, another session reads the rule, before the write returns. */
    const observed: TrustTable = {
      ...table,
      record: async (input) => {
        const committed = await table.record(input);
        seen.push(await untrustedReason(reader, 'main.ts'));
        return committed;
      },
    };
    const writer = session(observed);

    await writer.apply!(await treeWrite({ 'main.ts': 'one\n' }));
    /* The writer dies here: it never confirms and never voids. A fresh session after it, on its own connection. */
    const restarted = session(openTrustTable(name));

    expect(seen).toContain('no-ids');
    expect(seen.every((reason) => reason !== undefined)).toBe(true);
    await expect(untrustedReason(restarted, 'main.ts')).resolves.toBe('no-ids');
    const root = await projRootId(storage);
    await expect(table.row(root, 'proj/main.ts')).resolves.toHaveProperty('heldIds');
  });
});
