// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPFSProvider } from '#backend/opfs-provider.js';
import { realmOwnerId } from '#backend/uncommitted-changesets.js';
import { exactPathKey, openTrustTable, readRootId } from '#backend/trust-table.js';
import type { MarkNote, TrustTable } from '#backend/trust-table.js';
import { tauPathPolicy } from '#path-registry.js';
import { createMockRootHandle } from '#testing/mock-handle-factory.js';
import { applyChangesetToProvider } from '#changeset-provider.js';
import { bindTrust, recoverOwner, withWriteScope } from '#write-seam.js';

/*
 * STO-25 E1a, the append rule (P28): an append writes in place, so before its bytes change its mark notes the length
 * the file held and the length it will hold. Recovery by owner lock cuts an append a kill left part way back to its
 * prior length and keeps one that finished, whatever its writer acknowledged. In a file of its own: an initialised
 * OPFS realm holds its owner lock for its life.
 */

type Root = ReturnType<typeof createMockRootHandle>;
type FileHandle = Awaited<ReturnType<Root['getFileHandle']>>;
type SyncHandle = Awaited<ReturnType<NonNullable<FileHandle['createSyncAccessHandle']>>>;

const fill = (length: number, value: number): Uint8Array<ArrayBuffer> => new Uint8Array(length).fill(value);
const before = fill(4096, 1);
const appended = fill(2048, 2);
const after = new Uint8Array([...before, ...appended]);

const directoryProto = Object.getPrototypeOf(createMockRootHandle()) as Root;
const originalGetFileHandle = directoryProto.getFileHandle;

let databaseSequence = 0;

/** A provider bound to a fresh trust table as this realm, its paths falling into project directories. */
const mountBound = async (): Promise<{ root: Root; provider: OPFSProvider; table: TrustTable }> => {
  const root = createMockRootHandle({ nativeMove: true });
  vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn().mockResolvedValue(root) } });
  const table = openTrustTable(`tau-fs-trust-append-${databaseSequence++}`)!;
  await table.chooseKey(exactPathKey);
  const provider = new OPFSProvider({ uncommitted: false });
  bindTrust(provider, {
    table,
    realm: realmOwnerId,
    key: exactPathKey,
    layout: 'project-directories',
    policy: tauPathPolicy,
    storageRootKey: 'opfs:origin',
  });
  await provider.initialize();
  return { root, provider, table };
};

const scopedWrite = async (provider: OPFSProvider, path: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> =>
  withWriteScope(provider, { paths: [path] }, async () => provider.writeFile(path, bytes));

const scopedAppend = async (provider: OPFSProvider, path: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> =>
  withWriteScope(provider, { paths: [path] }, async () => provider.appendFile(path, bytes));

const rootIdOf = async (provider: OPFSProvider): Promise<string> =>
  (await readRootId({ provider, lockName: 'tau-fs-root-id:test', root: 'proj', create: false }))!;

const read = async (root: Root): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  try {
    const project = await root.getDirectoryHandle('proj');
    const handle = await originalGetFileHandle.call(project, 'doc.bin');
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return undefined;
  }
};

const write = async (root: Root, bytes: Uint8Array<ArrayBuffer>): Promise<void> => {
  const project = await root.getDirectoryHandle('proj', { create: true });
  const handle = await originalGetFileHandle.call(project, 'doc.bin', { create: true });
  const sync = await handle.createSyncAccessHandle!();
  sync.truncate(0);
  sync.write(bytes, { at: 0 });
  sync.close();
};

const equal = (left: Uint8Array<ArrayBuffer> | undefined, right: Uint8Array<ArrayBuffer>): boolean =>
  left !== undefined && left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

/** Open a mark on `proj/doc.bin` for a writer realm that then died, noting `note`, as the sweep finds it. */
const deadMark = async (table: TrustTable, provider: OPFSProvider, note: MarkNote): Promise<string> => {
  const id = (await readRootId({ provider, lockName: 'tau-fs-root-id:test', root: 'proj', create: true }))!;
  const [mark] = await table.mark({
    realm: 'dead-realm',
    requests: [{ root: id, paths: ['proj/doc.bin'], prefixes: [] }],
    origin: 'edit',
  });
  await table.note({ mark: mark!, path: 'proj/doc.bin', note });
  return id;
};

/** Where an append is stopped: inside its table transactions, or at the target's sync handle. */
const steps = ['note', 'open', 'write', 'flush', 'record'] as const;
type Step = (typeof steps)[number];

/**
 * Kill the writer at `step`. A kill models a dead process: the browser call or transaction it stops at never settles,
 * and every later browser call of the writer never settles either. Killed at `write`, half the appended bytes are on
 * disk (a torn tail); at `flush`, all of them.
 */
const killAt = (step: Step, table: TrustTable): { fired: () => boolean } => {
  let fired = false;
  const never = async (): Promise<never> =>
    new Promise<never>(() => {
      // A dead process: never settles.
    });
  if (step === 'note' || step === 'record') {
    vi.spyOn(table, step).mockImplementation(async () => {
      fired = true;
      return never();
    });
    return { fired: () => fired };
  }
  vi.spyOn(directoryProto, 'getFileHandle').mockImplementation(async function (
    this: Root,
    name: string,
    open?: { create?: boolean },
  ) {
    if (fired) {
      return never();
    }
    const handle = await originalGetFileHandle.call(this, name, open);
    if (this.name !== 'proj' || name !== 'doc.bin') {
      return handle;
    }
    const acquire = handle.createSyncAccessHandle!;
    handle.createSyncAccessHandle = async (): Promise<SyncHandle> => {
      if (step === 'open') {
        fired = true;
        return never();
      }
      const sync = await acquire();
      const store = sync.write.bind(sync);
      Object.defineProperty(sync, 'write', {
        value: (bytes: Uint8Array<ArrayBuffer>, options?: { at?: number }): number => {
          if (step === 'write') {
            store(bytes.subarray(0, bytes.byteLength / 2), options);
            fired = true;
            throw new Error('killed');
          }
          return store(bytes, options);
        },
      });
      Object.defineProperty(sync, 'flush', {
        value: (): void => {
          fired = true;
          throw new Error('killed');
        },
      });
      return sync;
    };
    return handle;
  });
  return { fired: () => fired };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('an append killed at each step, recovered by owner lock (P28)', () => {
  it.each(steps)(
    'leaves the file at its prior length or whole, its row equal to the disk, unflagged, no mark open: killed at %s',
    async (step) => {
      const { root, provider, table } = await mountBound();
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      const kill = killAt(step, table);

      const writer = async (): Promise<void> => {
        try {
          await scopedAppend(provider, 'proj/doc.bin', appended);
        } catch {
          // Killed.
        }
      };
      // async-iife: bootstrap -- the writer is killed: it never settles, as a dead process's write would not.
      void writer();
      await vi.waitFor(() => {
        expect(kill.fired()).toBe(true);
      });
      vi.restoreAllMocks();

      /* This file's realm holds its own owner lock for life, so the test asks recovery directly, as the sweep does. */
      await recoverOwner(provider, realmOwnerId, new Set());

      const target = await read(root);
      expect(equal(target, before) || equal(target, after)).toBe(true);
      if (step === 'write') {
        /* The torn tail is cut back, not recorded. */
        expect(equal(target, before)).toBe(true);
      }
      const stat = await provider.stat('proj/doc.bin');
      const rows = await table.rows(id);
      expect(rows).toEqual([expect.objectContaining({ path: 'proj/doc.bin', size: stat.size, mtimeMs: stat.mtimeMs })]);
      expect(rows[0]!.flag).toBeUndefined();
      expect(await table.marks(id)).toEqual([]);
    },
  );
});

describe('the append rule (P28)', () => {
  it('notes the prior and full length on its mark before the bytes change', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    let onDisk: Uint8Array<ArrayBuffer> | undefined;
    const note = table.note.bind(table);
    const noted = vi.spyOn(table, 'note').mockImplementation(async (input) => {
      onDisk = await read(root);
      return note(input);
    });

    await scopedAppend(provider, 'proj/doc.bin', appended);

    expect(noted.mock.calls.map(([{ path, note: value }]) => [path, value])).toEqual([
      ['proj/doc.bin', { size: before.byteLength + appended.byteLength, prior: before.byteLength }],
    ]);
    expect(equal(onDisk, before)).toBe(true);
    expect(equal(await read(root), after)).toBe(true);
  });

  it('keeps an acknowledged append whose record failed once its tab is gone', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await scopedAppend(provider, 'proj/doc.bin', appended);
    expect(await table.marks(id)).toHaveLength(1);
    await recoverOwner(provider, realmOwnerId, new Set());

    expect(equal(await read(root), after)).toBe(true);
    const rows = await table.rows(id);
    expect(rows).toEqual([expect.objectContaining({ path: 'proj/doc.bin', size: after.byteLength })]);
    expect(rows[0]!.flag).toBeUndefined();
    expect(await table.marks(id)).toEqual([]);
  });

  it('B1: never cuts back a later acknowledged replace when its records and the append’s all failed', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    vi.spyOn(table, 'record').mockRejectedValue(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const replaced = fill(6000, 7);

    await scopedAppend(provider, 'proj/doc.bin', appended);
    await scopedWrite(provider, 'proj/doc.bin', replaced);
    vi.restoreAllMocks();
    await recoverOwner(provider, realmOwnerId, new Set());

    expect(equal(await read(root), replaced)).toBe(true);
    const rows = await table.rows(id);
    expect(rows).toEqual([expect.objectContaining({ path: 'proj/doc.bin', size: replaced.byteLength })]);
    expect(await table.marks(id)).toEqual([]);
  });

  it('B1: never cuts back bytes another realm wrote, acknowledged and unrecorded, over a dead append', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await deadMark(table, provider, { prior: before.byteLength, size: after.byteLength });
    vi.spyOn(table, 'record').mockRejectedValue(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const written = after.subarray(0, 5000);

    await scopedWrite(provider, 'proj/doc.bin', written);
    vi.restoreAllMocks();
    await recoverOwner(provider, 'dead-realm', new Set());

    expect(equal(await read(root), written)).toBe(true);
    const rows = await table.rows(id);
    expect(rows).toEqual([
      expect.objectContaining({ path: 'proj/doc.bin', size: 5000, flag: { reason: 'possibly-incomplete' } }),
    ]);
  });

  it('B1: never records as whole the torn tail of a later append over an earlier one', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    vi.spyOn(table, 'record').mockRejectedValue(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await scopedAppend(provider, 'proj/doc.bin', appended);
    await scopedAppend(provider, 'proj/doc.bin', appended);
    vi.restoreAllMocks();
    /* The second append was torn: half its bytes are on disk. */
    await write(root, new Uint8Array([...after, ...appended.subarray(0, 1024)]));

    await recoverOwner(provider, realmOwnerId, new Set());

    /* The torn tail is cut back to where the first, finished append left the file, or else flagged. */
    const target = await read(root);
    const [row] = await table.rows(id);
    expect(row?.size).toBe(target?.byteLength);
    expect(equal(target, after) || row?.flag !== undefined).toBe(true);
    expect(await table.marks(id)).toEqual([]);
  });

  it('flags a dead append, cutting nothing, while another realm’s open mark names the path', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await deadMark(table, provider, { prior: before.byteLength, size: after.byteLength });
    await table.mark({
      realm: 'live-realm',
      requests: [{ root: id, paths: ['proj/doc.bin'], prefixes: [] }],
      origin: 'edit',
    });
    await write(root, after.subarray(0, 5000));

    await recoverOwner(provider, 'dead-realm', new Set());

    const target = await read(root);
    expect(target?.byteLength).toBe(5000);
    expect(await table.rows(id)).toEqual([
      expect.objectContaining({ path: 'proj/doc.bin', size: 5000, flag: { reason: 'possibly-incomplete' } }),
    ]);
  });

  it('B2: never cuts back a write the table could not see once a reset raised the epoch since the append’s note', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    vi.spyOn(table, 'record').mockRejectedValue(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await scopedAppend(provider, 'proj/doc.bin', appended);
    vi.restoreAllMocks();
    /* An unmarked writer (an older tab) leaves the file between the prior and the noted length; a reset follows. */
    const unmarked = fill(5000, 9);
    await write(root, unmarked);
    await table.raiseEpoch(await table.epoch(), 'nonce-after-unmarked');

    await recoverOwner(provider, realmOwnerId, new Set());

    expect(equal(await read(root), unmarked)).toBe(true);
    expect(await table.rows(id)).toEqual([
      expect.objectContaining({ path: 'proj/doc.bin', size: 5000, flag: { reason: 'possibly-incomplete' } }),
    ]);
    expect(await table.marks(id)).toEqual([]);
  });

  it('never cuts back appends a live writer made after its record failed (P6)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    for (let index = 0; index < 50; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each append in order.
      await scopedAppend(provider, 'proj/doc.bin', appended);
    }

    const target = await read(root);
    expect(target?.byteLength).toBe(before.byteLength + 50 * appended.byteLength);
    expect(await table.marks(id)).toEqual([]);
  });

  it('clears 49 append debts newest first at its next record of another file, the file whole and unflagged (P6)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    const { record } = table;
    const failing = vi.spyOn(table, 'record').mockRejectedValue(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    for (let index = 0; index < 49; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each append in order, each record failing.
      await scopedAppend(provider, 'proj/doc.bin', appended);
    }
    expect(await table.marks(id)).toHaveLength(49);
    /* The next successful record, of another file, clears the realm's debts as a reader would. */
    failing.mockImplementation(record);
    await scopedWrite(provider, 'proj/other.bin', appended);

    const target = await read(root);
    expect(target?.byteLength).toBe(before.byteLength + 49 * appended.byteLength);
    const row = await table.row(id, 'proj/doc.bin');
    expect(row).toEqual(expect.objectContaining({ path: 'proj/doc.bin', size: target?.byteLength }));
    expect(row?.flag).toBeUndefined();
    expect(await table.marks(id)).toEqual([]);
  });

  it('writes the append as a whole-file replace when its mark cannot take the note', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    vi.spyOn(table, 'note').mockRejectedValue(new Error('The table refused the note.'));
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const rewrite = vi.spyOn(provider, 'writeFile');

    await scopedAppend(provider, 'proj/doc.bin', appended);

    expect(equal(await read(root), after)).toBe(true);
    expect(rewrite).toHaveBeenCalledWith('proj/doc.bin', after);
    expect(warned.mock.calls.some(([message]) => String(message).includes('whole-file replace'))).toBe(true);
  });

  it('flags a file shorter than its prior length, which it cannot cut back to', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await deadMark(table, provider, { prior: before.byteLength, size: after.byteLength });
    await write(root, fill(1024, 3));

    await recoverOwner(provider, 'dead-realm', new Set());

    const target = await read(root);
    expect(target?.byteLength).toBe(1024);
    expect(await table.rows(id)).toEqual([
      expect.objectContaining({ path: 'proj/doc.bin', size: 1024, flag: { reason: 'possibly-incomplete' } }),
    ]);
    expect(await table.marks(id)).toEqual([]);
  });

  it('refuses, typed, to cut back an append no open mark notes, cutting nothing', async () => {
    const { root, provider } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    await write(root, after.subarray(0, 5000));

    await expect(
      provider.truncateUnfinishedAppend({
        owner: 'dead-realm',
        path: 'proj/doc.bin',
        prior: before.byteLength,
        size: after.byteLength,
      }),
    ).rejects.toMatchObject({ code: 'EREPLACE' });
    const target = await read(root);
    expect(target?.byteLength).toBe(5000);
  });

  it('refuses to cut back once a row newer than the mark records the path', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    await deadMark(table, provider, { prior: before.byteLength, size: after.byteLength });
    await scopedWrite(provider, 'proj/doc.bin', after.subarray(0, 5000));

    await expect(
      provider.truncateUnfinishedAppend({
        owner: 'dead-realm',
        path: 'proj/doc.bin',
        prior: before.byteLength,
        size: after.byteLength,
      }),
    ).rejects.toMatchObject({ code: 'EREPLACE' });
    await recoverOwner(provider, 'dead-realm', new Set());
    const target = await read(root);
    expect(target?.byteLength).toBe(5000);
  });
});

/*
 * Fix round 3 (I1, P30): a changeset append whose write fails part way. The batch turns the error into a receipt and
 * never rejects, so the scope's write resolves: the append cuts its own torn tail back, and the seam records no path
 * whose entry did not apply, leaving it as unresolved debt.
 */
describe('a changeset append that fails part way', () => {
  /**
   * The target's sync handle stores half of its first write, then throws as a full disk does; with `cutFails`, the
   * append's own cut back throws once too.
   */
  const failHalfway = (cutFails = false): void => {
    let failed = false;
    let cutFailed = !cutFails;
    vi.spyOn(directoryProto, 'getFileHandle').mockImplementation(async function (
      this: Root,
      name: string,
      open?: { create?: boolean },
    ) {
      const handle = await originalGetFileHandle.call(this, name, open);
      if (this.name !== 'proj' || name !== 'doc.bin') {
        return handle;
      }
      const acquire = handle.createSyncAccessHandle!;
      handle.createSyncAccessHandle = async (): Promise<SyncHandle> => {
        const sync = await acquire();
        const store = sync.write.bind(sync);
        const truncate = sync.truncate.bind(sync);
        Object.defineProperty(sync, 'write', {
          value: (bytes: Uint8Array<ArrayBuffer>, options?: { at?: number }): number => {
            if (failed) {
              return store(bytes, options);
            }
            failed = true;
            store(bytes.subarray(0, bytes.byteLength / 2), options);
            throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
          },
        });
        Object.defineProperty(sync, 'truncate', {
          value: (size: number): void => {
            if (!cutFailed) {
              cutFailed = true;
              throw new Error('The disk refused the cut.');
            }
            truncate(size);
          },
        });
        return sync;
      };
      return handle;
    });
  };

  it('cuts its own torn tail back, so the file is as it was and no row records the torn state (a)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    /* Recovery may not cut here, so only the append's own cut back can leave the file as it was. */
    vi.spyOn(provider, 'truncateUnfinishedAppend').mockResolvedValue(undefined);
    failHalfway();

    const receipt = await applyChangesetToProvider(provider, {
      entries: [{ op: 'append', path: 'proj/doc.bin', data: appended }],
    });
    vi.mocked(directoryProto.getFileHandle).mockRestore();

    expect(receipt.entries[0]?.outcome).not.toBe('applied');
    expect(equal(await read(root), before)).toBe(true);
    const row = await table.row(id, 'proj/doc.bin');
    expect(row).toEqual(expect.objectContaining({ size: before.byteLength }));
    expect(row?.flag).toBeUndefined();
  });

  it('records the applied entry of a batch and leaves the failed one to recovery, never recording it torn (b)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    /* The cut back fails too, so the torn tail is still there when the scope settles. */
    failHalfway(true);

    const receipt = await applyChangesetToProvider(provider, {
      entries: [
        { op: 'write', path: 'proj/other.bin', data: appended },
        { op: 'append', path: 'proj/doc.bin', data: appended },
      ],
    });
    vi.mocked(directoryProto.getFileHandle).mockRestore();

    expect(receipt.entries.map(({ outcome }) => outcome)).toEqual(['applied', expect.not.stringMatching(/^applied$/u)]);
    expect(await table.row(id, 'proj/other.bin')).toEqual(expect.objectContaining({ size: appended.byteLength }));
    /* Left as unresolved debt, it was recovered by that same record, as a reader would: the torn tail cut back. */
    expect(equal(await read(root), before)).toBe(true);
    const row = await table.row(id, 'proj/doc.bin');
    expect(row).toEqual(expect.objectContaining({ size: before.byteLength }));
    expect(row?.flag).toBeUndefined();
    expect(await table.marks(id)).toEqual([]);
  });
});
