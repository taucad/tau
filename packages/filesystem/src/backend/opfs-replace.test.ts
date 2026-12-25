// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Bytes } from '@taucad/utils/hash';
import { OPFSProvider, opfsLargeWriteBytes, SiblingRefusedError } from '#backend/opfs-provider.js';
import { realmOwnerId, realmOwnerLockPrefix } from '#backend/uncommitted-changesets.js';
import { changesetIdSchema } from '#backend/changeset-id.js';
import type { UncommittedChangesetStore, UncommittedRecord } from '#backend/uncommitted-changesets.js';
import { exactPathKey, openTrustTable, readRootId } from '#backend/trust-table.js';
import type { MarkNote, TrustTable } from '#backend/trust-table.js';
import { tauPathPolicy } from '#path-registry.js';
import type { BatchEntry } from '#changeset.js';
import { createMockRootHandle } from '#testing/mock-handle-factory.js';
import { applyChangesetToProvider } from '#changeset-provider.js';
import { noteUnsettledEntries } from '#backend/batch.js';
import { batchWriteScope, bindTrust, recoverOwner, withWriteScope } from '#write-seam.js';
import { workerTimings } from '#worker-timings.js';

/** Node's Web Locks, kept before any test stubs `navigator`. */
const realLocks = navigator.locks;

/** Releases of the tokens a test holds: each is released after the test, whatever it asserted. */
const heldTokens: Array<() => void> = [];

/** A path's write token held as another writer would hold it, released by the returned function or after the test. */
const holdToken = async (path: string): Promise<() => void> => {
  const granted = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  void realLocks.request(`tau-fs-write:opfs:origin:${path}`, async () => {
    granted.resolve();
    await held.promise;
  });
  await granted.promise;
  heldTokens.push(held.resolve);
  return held.resolve;
};

/*
 * STO-25 E1a, the replace primitive: a whole-file replace stages through a sync handle and moves over the target on
 * every engine, falls back in place only for an edit that does not grow the file at a full disk, and a Firefox replace
 * a kill left part way is completed from its staged sibling. In a file of its own: an initialised OPFS realm holds its
 * owner lock for its life.
 */

type Root = ReturnType<typeof createMockRootHandle>;
type Directory = Root;
type FileHandle = Awaited<ReturnType<Root['getFileHandle']>>;
type SyncHandle = Awaited<ReturnType<NonNullable<FileHandle['createSyncAccessHandle']>>>;

/** Where a staged write is stopped: before each browser call it makes, or after its move. */
const steps = ['stage', 'open', 'write', 'flush', 'move', 'moved'] as const;
type Step = (typeof steps)[number];

/** How an engine's `move()` behaves when the process dies inside it (E0 item 1n). */
type Engine = Readonly<{ name: string; killInMove: 'atomic' | 'empty' | 'absent' }>;

const engines: readonly Engine[] = [
  { name: 'Chromium', killInMove: 'atomic' },
  { name: 'WebKit', killInMove: 'atomic' },
  { name: 'Firefox, target left empty', killInMove: 'empty' },
  { name: 'Firefox, target left absent', killInMove: 'absent' },
];

const fill = (length: number, value: number): Uint8Array<ArrayBuffer> => new Uint8Array(length).fill(value);
const before = fill(4096, 1);
const grown = fill(6144, 2);
const large = fill(opfsLargeWriteBytes, 6);
const shrunk = fill(1024, 3);

const directoryProto = Object.getPrototypeOf(createMockRootHandle()) as Directory;
const originalGetFileHandle = directoryProto.getFileHandle;
const originalRemoveEntry = directoryProto.removeEntry;

const mount = async (): Promise<{ root: Root; provider: OPFSProvider }> => {
  const root = createMockRootHandle({ nativeMove: true });
  vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn().mockResolvedValue(root) } });
  const provider = new OPFSProvider({ uncommitted: false });
  await provider.initialize();
  return { root, provider };
};

let databaseSequence = 0;

/**
 * Mount a provider bound to a fresh trust table as this realm, its paths falling into project directories as an OPFS
 * realm's do. With `locks`, the start's sweep runs.
 */
const mountBound = async (
  options: Readonly<{
    root?: Root;
    table?: TrustTable;
    locks?: Pick<LockManager, 'request' | 'query'>;
    uncommitted?: UncommittedChangesetStore;
  }> = {},
): Promise<{ root: Root; provider: OPFSProvider; table: TrustTable }> => {
  const root = options.root ?? createMockRootHandle({ nativeMove: true });
  vi.stubGlobal('navigator', {
    storage: { getDirectory: vi.fn().mockResolvedValue(root) },
    ...(options.locks === undefined ? {} : { locks: options.locks }),
  });
  let { table } = options;
  if (table === undefined) {
    table = openTrustTable(`tau-fs-trust-replace-${databaseSequence++}`)!;
    await table.chooseKey(exactPathKey);
  }
  const provider = new OPFSProvider({ uncommitted: options.uncommitted ?? false });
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

/** Write a file through the seam, so it is marked and recorded. */
const scopedWrite = async (provider: OPFSProvider, path: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> =>
  withWriteScope(provider, { paths: [path] }, async () => provider.writeFile(path, bytes));

/** Start a write through the seam that a test kills: it never settles, as a dead process's write would not. */
const startKilled = (provider: OPFSProvider, path: string, bytes: Uint8Array<ArrayBuffer>): void => {
  const writer = async (): Promise<void> => {
    try {
      await scopedWrite(provider, path, bytes);
    } catch {
      // Killed.
    }
  };
  // async-iife: bootstrap -- the writer is killed: it never settles, as a dead process's write would not.
  void writer();
};

/** A project directory's root id. */
const rootIdOf = async (provider: OPFSProvider, root = 'proj'): Promise<string> =>
  (await readRootId({ provider, lockName: 'tau-fs-root-id:test', root, create: false }))!;

/**
 * Open a mark on `path` for a writer realm that then died, noting what its write was to do, as the writer would have
 * before its move: the mark a sweep finds. Its root is given an id if it has none.
 */
const deadMark = async (
  table: TrustTable,
  provider: OPFSProvider,
  { path = 'proj/doc.bin', note, realm = 'dead-realm' }: Readonly<{ path?: string; note?: MarkNote; realm?: string }>,
): Promise<string> => {
  const id = (await readRootId({ provider, lockName: 'tau-fs-root-id:test', root: 'proj', create: true }))!;
  const [mark] = await table.mark({ realm, requests: [{ root: id, paths: [path], prefixes: [] }], origin: 'edit' });
  if (note !== undefined) {
    await table.note({ mark: mark!, path, note });
  }
  return id;
};

/** A staged replace's note of `bytes` under `staged`. */
const replaceNote = async (bytes: Uint8Array<ArrayBuffer>, staged = 'sibling'): Promise<MarkNote> => ({
  size: bytes.byteLength,
  staged,
  sha256: await sha256Bytes(bytes),
});

const read = async (directory: Directory, name: string): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  try {
    const handle = await originalGetFileHandle.call(directory, name);
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return undefined;
  }
};

/** An owner's directory under `.tau/staging`. */
const ownerDirectory = async (root: Root, owner: string, create = false): Promise<Directory> => {
  const tau = await root.getDirectoryHandle('.tau', { create });
  const staging = await tau.getDirectoryHandle('staging', { create });
  return staging.getDirectoryHandle(owner, { create });
};

/** The realm's staging directory's files, by name. */
const staged = async (root: Root): Promise<Map<string, Uint8Array<ArrayBuffer>>> => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  try {
    const owner = await ownerDirectory(root, realmOwnerId);
    for await (const name of owner.keys()) {
      files.set(name, (await read(owner, name))!);
    }
  } catch {
    // No staging directory: nothing staged.
  }
  return files;
};

const stagedCount = async (root: Root): Promise<number> => {
  const files = await staged(root);
  return files.size;
};

const write = async (root: Root, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> => {
  const handle = await root.getFileHandle(name, { create: true });
  const sync = await handle.createSyncAccessHandle!();
  sync.write(bytes);
  sync.truncate(bytes.byteLength);
  sync.close();
};

/**
 * Wrap the staged file's handle, the one a realm creates in its own staging directory, so `at` throws `failure`
 * before it runs (or, for `moved`, after the move). A kill models a dead process and its disk: every later browser
 * call of the writer never settles, bytes written to the staged file since its last `flush()` are lost, and a kill
 * inside `move` on a Firefox engine first leaves the target empty or absent.
 */
const injectAtStaged = (
  at: Step | 'table',
  failure: () => Error,
  options: Readonly<{ kill: boolean; engine?: Engine }>,
): { fired: () => boolean; die: () => void } => {
  let fired = false;
  /* Undoes what the staged file was given since its last flush; set once its sync handle opens. */
  let loseUnflushed = (): void => undefined;
  /* Kills the writer from outside a browser call (inside a table transaction, at `table`). */
  const die = (): void => {
    fired = true;
    if (options.kill) {
      loseUnflushed();
    }
  };
  const fire = (): never => {
    die();
    throw failure();
  };
  const dead = (): boolean => options.kill && fired;
  const never = async (): Promise<never> =>
    new Promise<never>(() => {
      // A dead process: never settles.
    });
  vi.spyOn(directoryProto, 'removeEntry').mockImplementation(async function (this: Directory, ...rest) {
    return dead() ? never() : originalRemoveEntry.apply(this, rest);
  });
  vi.spyOn(directoryProto, 'getFileHandle').mockImplementation(async function (
    this: Directory,
    name: string,
    open?: { create?: boolean },
  ) {
    if (dead()) {
      return never();
    }
    if (this.name !== realmOwnerId || open?.create !== true) {
      return originalGetFileHandle.call(this, name, open);
    }
    if (at === 'stage') {
      fire();
    }
    const handle = await originalGetFileHandle.call(this, name, open);
    const acquire = handle.createSyncAccessHandle!;
    handle.createSyncAccessHandle = async (): Promise<SyncHandle> => {
      if (at === 'open') {
        fire();
      }
      const sync = await acquire();
      const store = sync.write.bind(sync);
      const truncate = sync.truncate.bind(sync);
      const flush = sync.flush.bind(sync);
      /* The staged file is new: what survives a kill is what it held at its last flush. */
      let durable = new Uint8Array(0);
      let written = new Uint8Array(0);
      loseUnflushed = (): void => {
        truncate(0);
        store(durable, { at: 0 });
      };
      Object.defineProperty(sync, 'write', {
        value: (bytes: Uint8Array<ArrayBuffer>, writeOptions?: { at?: number }): number => {
          if (at === 'write') {
            fire();
          }
          const offset = writeOptions?.at ?? 0;
          const grown = new Uint8Array(Math.max(written.byteLength, offset + bytes.byteLength));
          grown.set(written);
          grown.set(bytes, offset);
          written = grown;
          return store(bytes, writeOptions);
        },
      });
      Object.defineProperty(sync, 'flush', {
        value: (): void => {
          if (at === 'flush') {
            fire();
          }
          flush();
          durable = written;
        },
      });
      return sync;
    };
    const move = handle.move!;
    handle.move = async (destination, target): Promise<void> => {
      if (dead()) {
        return never();
      }
      if (at === 'move') {
        if (options.engine?.killInMove === 'empty') {
          const emptied = await originalGetFileHandle.call(destination, target, { create: true });
          const sync = await emptied.createSyncAccessHandle!();
          sync.truncate(0);
          sync.close();
        } else if (options.engine?.killInMove === 'absent') {
          await originalRemoveEntry.call(destination, target).catch(() => undefined);
        }
        fire();
      }
      await move(destination, target);
      if (at === 'moved') {
        fire();
      }
    };
    return handle;
  });
  return { fired: () => fired, die };
};

const equal = (left: Uint8Array<ArrayBuffer> | undefined, right: Uint8Array<ArrayBuffer>): boolean =>
  left !== undefined && left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

afterEach(() => {
  for (const release of heldTokens.splice(0)) {
    release();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a replace killed at each step', () => {
  describe.each(engines)('$name', (engine) => {
    it.each(
      steps.flatMap((step) =>
        [true, false].flatMap((existed) =>
          /* A new file has nothing to replace: an edit writes it in place, as main does, and stages nothing. */
          (existed ? (['edit', 'batch'] as const) : (['batch'] as const)).map((via) => ({ step, existed, via })),
        ),
      ),
    )(
      'leaves the target old or new and whole, or recoverable from its sibling: $via killed at $step, file existed $existed',
      async ({ step, existed, via }) => {
        const { root, provider } = await mount();
        if (existed) {
          await write(root, 'doc.bin', before);
        }
        const kill = injectAtStaged(step, () => new Error('killed'), { kill: true, engine });

        const writer = async (): Promise<void> => {
          try {
            await (via === 'edit'
              ? provider.writeFile('doc.bin', grown)
              : provider.applyBatch([{ op: 'write', path: 'doc.bin', data: large }]));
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

        const target = await read(root, 'doc.bin');
        /* A batch makes a new file empty before it writes it: an empty new file is an owed state a resumer accepts. */
        const absentBefore = target === undefined || (via === 'batch' && target.byteLength === 0);
        const next = via === 'edit' ? grown : large;
        if (equal(target, next) || (existed ? equal(target, before) : absentBefore)) {
          return;
        }
        /* Not whole: only an engine whose move is not whole after a kill, inside the move, with the sibling whole. */
        expect(engine.killInMove).not.toBe('atomic');
        expect(step).toBe('move');
        expect(target === undefined || target.byteLength === 0).toBe(true);
        const siblings = await staged(root);
        const [stagedName] = [...siblings.keys()];
        expect(equal(siblings.get(stagedName!), next)).toBe(true);
        /* With no trust table, no mark names the sibling as the replace's content: completing from it is refused. */
        await expect(
          provider.completeReplaceFromSibling({
            owner: realmOwnerId,
            stagedName: stagedName!,
            path: 'doc.bin',
            size: next.byteLength,
            sha256: await sha256Bytes(next),
          }),
        ).rejects.toBeInstanceOf(SiblingRefusedError);
        expect(await stagedCount(root)).toBe(1);
      },
    );
  });
});

describe('a replace whose staged write finds no space', () => {
  const quota = (): Error => new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  const quotaSteps = ['stage', 'open', 'write', 'flush'] as const;

  it.each(quotaSteps)('writes an edit that does not grow the file in place, as main does (%s)', async (step) => {
    const { root, provider } = await mount();
    await write(root, 'doc.bin', before);
    injectAtStaged(step, quota, { kill: false });

    await provider.writeFile('doc.bin', shrunk);

    expect(equal(await read(root, 'doc.bin'), shrunk)).toBe(true);
    expect(await stagedCount(root)).toBe(0);
  });

  it('refuses an edit that grows the file naming its path', async () => {
    const { provider, root } = await mount();
    await write(root, 'doc.bin', before);
    injectAtStaged('write', quota, { kill: false });

    await expect(provider.writeFile('doc.bin', grown)).rejects.toThrow("'doc.bin'");
  });

  it.each(quotaSteps)('refuses an edit that grows the file, untouched (%s)', async (step) => {
    const { root, provider } = await mount();
    await write(root, 'doc.bin', before);
    injectAtStaged(step, quota, { kill: false });

    await expect(provider.writeFile('doc.bin', grown)).rejects.toMatchObject({ code: 'ENOSPC' });

    expect(equal(await read(root, 'doc.bin'), before)).toBe(true);
    expect(await stagedCount(root)).toBe(0);
  });

  it('refuses a tree write that would shrink the file, untouched', async () => {
    const { root, provider } = await mount();
    await write(root, 'doc.bin', before);
    injectAtStaged('write', quota, { kill: false });

    await expect(
      withWriteScope(provider, { paths: ['doc.bin'], origin: { treeWrite: 'pull', generation: 1 } }, async () =>
        provider.writeFile('doc.bin', shrunk),
      ),
    ).rejects.toMatchObject({ code: 'ENOSPC' });

    expect(equal(await read(root, 'doc.bin'), before)).toBe(true);
  });

  it('treats a write that makes no progress as a full disk, as Firefox reports one', async () => {
    const { root, provider } = await mount();
    await write(root, 'doc.bin', before);
    vi.spyOn(directoryProto, 'getFileHandle').mockImplementation(async function (
      this: Directory,
      name: string,
      open?: { create?: boolean },
    ) {
      const handle = await originalGetFileHandle.call(this, name, open);
      if (this.name === realmOwnerId) {
        const acquire = handle.createSyncAccessHandle!;
        handle.createSyncAccessHandle = async (): Promise<SyncHandle> => {
          const sync = await acquire();
          Object.defineProperty(sync, 'write', { value: () => 0 });
          return sync;
        };
      }
      return handle;
    });

    await expect(provider.writeFile('doc.bin', grown)).rejects.toMatchObject({ code: 'ENOSPC' });
    await provider.writeFile('doc.bin', shrunk);

    expect(equal(await read(root, 'doc.bin'), shrunk)).toBe(true);
  });

  it('treats a staged file that holds less than its writes reported as a full disk (D5)', async () => {
    const { root, provider } = await mount();
    await write(root, 'doc.bin', before);
    vi.spyOn(directoryProto, 'getFileHandle').mockImplementation(async function (
      this: Directory,
      name: string,
      open?: { create?: boolean },
    ) {
      const handle = await originalGetFileHandle.call(this, name, open);
      if (this.name === realmOwnerId) {
        const acquire = handle.createSyncAccessHandle!;
        handle.createSyncAccessHandle = async (): Promise<SyncHandle> => {
          const sync = await acquire();
          const store = sync.write.bind(sync);
          /* Reports every byte written, stores half: a short write with no exception. */
          Object.defineProperty(sync, 'write', {
            value: (bytes: Uint8Array<ArrayBuffer>, options?: { at?: number }): number => {
              store(bytes.subarray(0, Math.ceil(bytes.byteLength / 2)), options);
              return bytes.byteLength;
            },
          });
          return sync;
        };
      }
      return handle;
    });

    await expect(provider.writeFile('doc.bin', grown)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(equal(await read(root, 'doc.bin'), before)).toBe(true);
  });

  it('refuses a batch write that grows the file as a refusal, naming its path, with the file untouched', async () => {
    const { root, provider } = await mount();
    await root.getDirectoryHandle('nested', { create: true });
    await write(await root.getDirectoryHandle('nested'), 'doc.bin', before);
    injectAtStaged('write', quota, { kill: false });

    const [receipt] = await provider.applyBatch([{ op: 'write', path: 'nested/doc.bin', data: large }]);

    expect(receipt).toMatchObject({ outcome: 'failed', error: { code: 'ENOSPC' } });
    expect((receipt as { error: Error }).error.message).toContain("'nested/doc.bin'");
    expect(equal(await read(await root.getDirectoryHandle('nested'), 'doc.bin'), before)).toBe(true);
    expect(await stagedCount(root)).toBe(0);
  });

  it('refuses a large batch edit that does not grow the file, untouched', async () => {
    const { root, provider } = await mount();
    const larger = fill(opfsLargeWriteBytes + 1, 1);
    await write(root, 'doc.bin', larger);
    injectAtStaged('write', quota, { kill: false });

    const [receipt] = await provider.applyBatch([{ op: 'write', path: 'doc.bin', data: large }]);

    expect(receipt).toMatchObject({ outcome: 'failed', error: { code: 'ENOSPC' } });
    expect(equal(await read(root, 'doc.bin'), larger)).toBe(true);
  });

  it('refuses a tree write batch that would shrink the file, untouched', async () => {
    const { root, provider } = await mount();
    const before = fill(opfsLargeWriteBytes + 1, 1);
    await write(root, 'doc.bin', before);
    injectAtStaged('write', quota, { kill: false });

    const [receipt] = await withWriteScope(
      provider,
      { paths: ['doc.bin'], origin: { treeWrite: 'pull', generation: 1 } },
      async () => provider.applyBatch([{ op: 'write', path: 'doc.bin', data: large }]),
    );

    expect(receipt).toMatchObject({ outcome: 'failed', error: { code: 'ENOSPC' } });
    expect(equal(await read(root, 'doc.bin'), before)).toBe(true);
  });

  it('names an edit’s full path in its refusal', async () => {
    const { root, provider } = await mount();
    await write(await root.getDirectoryHandle('nested', { create: true }), 'doc.bin', before);
    injectAtStaged('write', quota, { kill: false });

    await expect(provider.writeFile('nested/doc.bin', grown)).rejects.toThrow("'nested/doc.bin'");
  });
});

describe('a native batch write that does not apply (fix round 4)', () => {
  it('leaves the path out of the record, as debt, whatever route produced the receipt', async () => {
    const { provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    /* Recovery cannot settle the debt here, so a path left out of the record stays named by its mark. */
    vi.spyOn(table, 'recover').mockRejectedValue(new Error('The table refused the recovery.'));
    /* A batch file below the large-write bound goes through `createWritable`, which fails as it closes. */
    vi.spyOn(directoryProto, 'getFileHandle').mockImplementation(async function (
      this: Directory,
      name: string,
      open?: { create?: boolean },
    ) {
      const handle = await originalGetFileHandle.call(this, name, open);
      if (this.name === 'proj' && name === 'doc.bin') {
        const create = handle.createWritable.bind(handle);
        handle.createWritable = async (...arguments_) => {
          const writable = await create(...arguments_);
          Object.defineProperty(writable, 'close', {
            value: async (): Promise<never> => {
              throw new DOMException('The write could not be committed.', 'InvalidStateError');
            },
          });
          return writable;
        };
      }
      return handle;
    });

    const receipt = await applyChangesetToProvider(provider, {
      entries: [
        { op: 'write', path: 'proj/other.bin', data: grown },
        { op: 'write', path: 'proj/doc.bin', data: grown },
      ],
    });

    expect(receipt.entries[1]?.outcome).not.toBe('applied');
    expect(await table.row(id, 'proj/other.bin')).toBeDefined();
    const debts = await table.marks(id);
    expect(debts.map(({ paths }) => paths)).toEqual([['proj/doc.bin']]);
  });
});

describe('a replace on an engine with both primitives', () => {
  it('stages and moves an edit, leaving nothing staged and never opening a writable stream', async () => {
    const calls: string[] = [];
    const root = createMockRootHandle({ nativeMove: true, onAcquireWriteApi: (api) => calls.push(api) });
    vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn().mockResolvedValue(root) } });
    const provider = new OPFSProvider({ uncommitted: false });
    await provider.initialize();
    await write(root, 'doc.bin', before);
    calls.length = 0;

    await provider.writeFile('doc.bin', shrunk);

    expect(calls).toEqual(['sync']);
    expect(equal(await read(root, 'doc.bin'), shrunk)).toBe(true);
    expect(await stagedCount(root)).toBe(0);
  });

  it('writes a new file in place, as main does, with nothing to replace and so no move', async () => {
    const moved: string[] = [];
    const root = createMockRootHandle({ nativeMove: true, onMove: (from, to) => moved.push(`${from} to ${to}`) });
    vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn().mockResolvedValue(root) } });
    const provider = new OPFSProvider({ uncommitted: false });
    await provider.initialize();

    await provider.writeFile('doc.bin', shrunk);

    expect(moved).toEqual([]);
    expect(equal(await read(root, 'doc.bin'), shrunk)).toBe(true);
    expect(await stagedCount(root)).toBe(0);
  });

  it('writes two new files into one new directory at once, both whole', async () => {
    const { root, provider } = await mount();

    await Promise.all([provider.writeFile('made/a.bin', shrunk), provider.writeFile('made/b.bin', grown)]);

    const made = await root.getDirectoryHandle('made');
    expect(equal(await read(made, 'a.bin'), shrunk)).toBe(true);
    expect(equal(await read(made, 'b.bin'), grown)).toBe(true);
  });

  it('writes a new file into a new directory with no move, never making and removing a parent a sibling may hold', async () => {
    const moved: string[] = [];
    const calls: string[] = [];
    const root = createMockRootHandle({
      nativeMove: true,
      onMove: (from, to) => moved.push(`${from} to ${to}`),
      onBrowserCall: (call) => calls.push(call),
    });
    vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn().mockResolvedValue(root) } });
    const provider = new OPFSProvider({ uncommitted: false });
    await provider.initialize();
    const before = new Set<string>();
    for await (const [entry] of root.entries()) {
      before.add(entry);
    }

    calls.length = 0;

    await provider.writeFile('made/deeper/doc.bin', shrunk);

    const after = new Set<string>();
    for await (const [entry] of root.entries()) {
      after.add(entry);
    }
    expect(moved).toEqual([]);
    /* A parent made and then removed would race a sibling create that already holds it (NotFoundError). */
    expect(calls).not.toContain('removeEntry');
    expect([...after].filter((entry) => !before.has(entry))).toEqual(['made']);
    const made = await root.getDirectoryHandle('made');
    const deeper = await made.getDirectoryHandle('deeper');
    expect(equal(await read(deeper, 'doc.bin'), shrunk)).toBe(true);
    expect(await stagedCount(root)).toBe(0);
  });

  it('refuses a directory at the path with EISDIR', async () => {
    const { root, provider } = await mount();
    await root.getDirectoryHandle('folder', { create: true });

    await expect(provider.writeFile('folder', shrunk)).rejects.toMatchObject({ code: 'EISDIR' });
  });
});

describe('completing a replace from its staged sibling', () => {
  const leaveSibling = async (root: Root, bytes: Uint8Array<ArrayBuffer>): Promise<string> => {
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', bytes);
    return 'sibling';
  };

  /** The project directory, made if absent. */
  const project = async (root: Root): Promise<Directory> => root.getDirectoryHandle('proj', { create: true });

  /** Ask to complete `path` from the dead realm's `sibling` as the replace of `bytes`. */
  const check = async (provider: OPFSProvider, bytes: Uint8Array<ArrayBuffer>, path = 'proj/doc.bin') =>
    provider.completeReplaceFromSibling({
      owner: 'dead-realm',
      stagedName: 'sibling',
      path,
      size: bytes.byteLength,
      sha256: await sha256Bytes(bytes),
    });

  it('completes the replace when an open mark of the owner notes this sibling as its content', async () => {
    const { root, provider, table } = await mountBound();
    await write(await project(root), 'doc.bin', new Uint8Array(0));
    await leaveSibling(root, grown);
    await deadMark(table, provider, { note: await replaceNote(grown) });

    await expect(check(provider, grown)).resolves.toBe('completed');

    expect(equal(await read(await project(root), 'doc.bin'), grown)).toBe(true);
  });

  it('refuses, typed, a sibling no open mark names, moving nothing', async () => {
    const { root, provider } = await mountBound();
    await write(await project(root), 'doc.bin', new Uint8Array(0));
    await leaveSibling(root, grown);

    await expect(check(provider, grown)).rejects.toMatchObject({ name: 'SiblingRefusedError', code: 'EREPLACE' });

    expect(await read(await project(root), 'doc.bin')).toEqual(new Uint8Array(0));
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });

  it.each([
    ['another staged name', { staged: 'other' }],
    ['another length', { size: grown.byteLength + 1 }],
    ['another digest', { sha256: 'f'.repeat(64) }],
  ] as const)('refuses a sibling whose mark notes %s', async (_case, differs) => {
    const { root, provider, table } = await mountBound();
    await write(await project(root), 'doc.bin', new Uint8Array(0));
    await leaveSibling(root, grown);
    await deadMark(table, provider, { note: { ...(await replaceNote(grown)), ...differs } });

    await expect(check(provider, grown)).rejects.toBeInstanceOf(SiblingRefusedError);

    expect(await read(await project(root), 'doc.bin')).toEqual(new Uint8Array(0));
  });

  it('refuses a sibling once a row newer than its mark records the path', async () => {
    const { root, provider, table } = await mountBound();
    await leaveSibling(root, grown);
    await deadMark(table, provider, { note: await replaceNote(grown) });
    /* A later writer recorded the path; the target is then left empty again by hand, so only the row refuses. */
    await scopedWrite(provider, 'proj/doc.bin', fill(2000, 7));
    await write(await project(root), 'doc.bin', new Uint8Array(0));

    await expect(check(provider, grown)).rejects.toBeInstanceOf(SiblingRefusedError);

    expect(await read(await project(root), 'doc.bin')).toEqual(new Uint8Array(0));
  });

  it('keeps a short sibling and leaves the target as it is', async () => {
    const { root, provider, table } = await mountBound();
    await write(await project(root), 'doc.bin', new Uint8Array(0));
    await leaveSibling(root, fill(100, 2));
    await deadMark(table, provider, { note: await replaceNote(grown) });

    await expect(check(provider, grown)).resolves.toBe('mismatch');

    expect(await read(await project(root), 'doc.bin')).toEqual(new Uint8Array(0));
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), fill(100, 2))).toBe(true);
  });

  it('keeps a sibling whose digest differs from the mark’s', async () => {
    const { root, provider, table } = await mountBound();
    await leaveSibling(root, fill(grown.byteLength, 9));
    await deadMark(table, provider, { note: await replaceNote(grown) });

    await expect(check(provider, grown)).resolves.toBe('mismatch');

    expect(await read(await project(root), 'doc.bin')).toBeUndefined();
  });

  it('keeps a target a newer write filled, and its sibling (D3)', async () => {
    const { root, provider, table } = await mountBound();
    await leaveSibling(root, grown);
    await deadMark(table, provider, { note: await replaceNote(grown) });
    const newer = fill(2000, 7);
    await provider.writeFile('proj/doc.bin', newer);

    await expect(check(provider, grown)).resolves.toBe('target-written');

    expect(equal(await read(await project(root), 'doc.bin'), newer)).toBe(true);
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });

  it('answers parent-gone, and makes no parent, when the target’s directory was removed', async () => {
    const { root, provider, table } = await mountBound();
    await leaveSibling(root, grown);
    await deadMark(table, provider, { path: 'proj/gone/doc.bin', note: await replaceNote(grown) });

    await expect(check(provider, grown, 'proj/gone/doc.bin')).resolves.toBe('parent-gone');

    const directory = await project(root);
    await expect(directory.getDirectoryHandle('gone')).rejects.toThrow();
  });

  it('answers unsupported on an engine without move, the sibling kept', async () => {
    const { root, provider, table } = await mountBound({ root: createMockRootHandle() });
    await leaveSibling(root, grown);
    await deadMark(table, provider, { note: await replaceNote(grown) });

    await expect(check(provider, grown)).resolves.toBe('unsupported');

    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });

  it('answers absent when no sibling is left', async () => {
    const { provider, table } = await mountBound();
    await deadMark(table, provider, { note: await replaceNote(grown) });

    await expect(check(provider, grown)).resolves.toBe('absent');
  });

  /** Make the sibling's `move()` run `before`, then refuse `NotFoundError`, as an engine does for a missing entry. */
  const moveNotFound = (before: () => Promise<void>): void => {
    vi.spyOn(directoryProto, 'getFileHandle').mockImplementation(async function (
      this: Directory,
      name: string,
      open?: { create?: boolean },
    ) {
      const handle = await originalGetFileHandle.call(this, name, open);
      if (this.name === 'dead-realm' && name === 'sibling') {
        handle.move = async (): Promise<void> => {
          await before();
          throw new DOMException('not found', 'NotFoundError');
        };
      }
      return handle;
    });
  };

  it('answers absent, not parent-gone, when the sibling vanished just before its move (E1a-R3)', async () => {
    const { root, provider, table } = await mountBound();
    await write(await project(root), 'doc.bin', new Uint8Array(0));
    await leaveSibling(root, grown);
    await deadMark(table, provider, { note: await replaceNote(grown) });
    moveNotFound(async () => {
      await originalRemoveEntry.call(await ownerDirectory(root, 'dead-realm'), 'sibling');
    });

    await expect(check(provider, grown)).resolves.toBe('absent');
  });

  it('answers parent-gone when the target’s directory went just before the move (E1a-R3)', async () => {
    const { root, provider, table } = await mountBound();
    const directory = await project(root);
    const sub = await directory.getDirectoryHandle('sub', { create: true });
    await write(sub, 'doc.bin', new Uint8Array(0));
    await leaveSibling(root, grown);
    await deadMark(table, provider, { path: 'proj/sub/doc.bin', note: await replaceNote(grown) });
    moveNotFound(async () => {
      await originalRemoveEntry.call(await project(root), 'sub', { recursive: true });
    });

    await expect(check(provider, grown, 'proj/sub/doc.bin')).resolves.toBe('parent-gone');
  });

  it('answers neither absent nor parent-gone when the parent was removed and made again while the sibling stays (E1a-R3 round 1)', async () => {
    const { root, provider, table } = await mountBound();
    const directory = await project(root);
    const sub = await directory.getDirectoryHandle('sub', { create: true });
    await write(sub, 'doc.bin', new Uint8Array(0));
    await leaveSibling(root, grown);
    await deadMark(table, provider, { path: 'proj/sub/doc.bin', note: await replaceNote(grown) });
    moveNotFound(async () => {
      const parent = await project(root);
      await originalRemoveEntry.call(parent, 'sub', { recursive: true });
      await parent.getDirectoryHandle('sub', { create: true });
    });

    await expect(check(provider, grown, 'proj/sub/doc.bin')).rejects.toMatchObject({ code: 'ENOENT' });

    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });
});

describe('recovery of a replace killed at each step, by owner lock', () => {
  /* The staged write's browser steps, then the note on its mark, the move, and the record of its row. */
  const recoverySteps = ['stage', 'open', 'write', 'flush', 'note', 'move', 'moved', 'record'] as const;

  describe.each(engines)('$name', (engine) => {
    it.each(recoverySteps)(
      'leaves the target whole, its row equal to the disk, no mark open and the staging clear: killed at %s',
      async (step) => {
        const { root, provider, table } = await mountBound();
        await scopedWrite(provider, 'proj/doc.bin', before);
        const id = await rootIdOf(provider);
        const inTable = step === 'note' || step === 'record';
        const kill = injectAtStaged(inTable ? 'table' : step, () => new Error('killed'), { kill: true, engine });
        if (inTable) {
          vi.spyOn(table, step).mockImplementation(async () => {
            kill.die();
            return new Promise<never>(() => {
              // A dead process: its transaction never settles.
            });
          });
        }

        startKilled(provider, 'proj/doc.bin', grown);
        await vi.waitFor(() => {
          expect(kill.fired()).toBe(true);
        });
        vi.restoreAllMocks();

        /* The sweep judges the writer dead by its owner lock; this file's realm holds its own for life, so the test
         * asks recovery directly, as the sweep does for a dead owner. */
        const stagedFiles = await staged(root);
        const files = new Set(stagedFiles.keys());
        const recovered = await recoverOwner(provider, realmOwnerId, files);
        expect(recovered!.removable.every((name) => files.has(name))).toBe(true);

        const target = await read(await root.getDirectoryHandle('proj'), 'doc.bin');
        expect(equal(target, before) || equal(target, grown)).toBe(true);
        if (engine.killInMove !== 'atomic' && step === 'move') {
          /* The sibling held the only whole copy: the replace was completed from it, not lost. */
          expect(equal(target, grown)).toBe(true);
        }
        const stat = await provider.stat('proj/doc.bin');
        const rows = await table.rows(id);
        expect(rows).toEqual([
          expect.objectContaining({ path: 'proj/doc.bin', size: stat.size, mtimeMs: stat.mtimeMs }),
        ]);
        expect(rows[0]!.flag).toBeUndefined();
        expect(await table.marks(id)).toEqual([]);
      },
    );
  });
});

describe('a replace whose move throws after emptying its target, its writer alive (E1a-R3)', () => {
  const failing = engines.filter(({ killInMove }) => killInMove !== 'atomic');

  describe.each(failing)('$name', (engine) => {
    it('keeps the staged sibling, the only whole copy, and completes the replace from it once the token is free', async () => {
      const { root, provider, table } = await mountBound({ locks: realLocks });
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), { kill: false, engine });
      /* The writer's lock set, as the mutation pipeline holds it around the write. */
      const release = await holdToken('proj/doc.bin');

      await expect(scopedWrite(provider, 'proj/doc.bin', grown)).rejects.toThrow();
      vi.restoreAllMocks();

      /* The target lost its old bytes inside the move: the sibling is not removed. */
      const project = await root.getDirectoryHandle('proj');
      const target = await read(project, 'doc.bin');
      expect(target === undefined || target.byteLength === 0).toBe(true);
      const stagedFiles = await staged(root);
      const siblings = [...stagedFiles.values()];
      expect(siblings).toHaveLength(1);
      expect(equal(siblings[0], grown)).toBe(true);
      /* Its mark stays open, unresolved debt, never recorded. */
      expect(await table.marks(id)).toEqual([expect.objectContaining({ paths: ['proj/doc.bin'] })]);

      /* Once the writer releases its lock set, the debt is recovered as a reader would: completed from the sibling. */
      release();
      await vi.waitFor(async () => {
        expect(equal(await read(project, 'doc.bin'), grown)).toBe(true);
      });
      await vi.waitFor(async () => {
        expect(await table.marks(id)).toEqual([]);
      });
      const stat = await provider.stat('proj/doc.bin');
      const row = await table.row(id, 'proj/doc.bin');
      expect(row).toEqual(
        expect.objectContaining({
          size: grown.byteLength,
          mtimeMs: stat.mtimeMs,
        }),
      );
      expect(row?.flag).toBeUndefined();
      expect(await table.marks(id)).toEqual([]);
      expect(await stagedCount(root)).toBe(0);
    });
  });

  describe('the refusal of a move that changed its target (E1a-R3 round 1)', () => {
    const quota = (): Error => new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    const emptied = engines.find(({ killInMove }) => killInMove === 'empty')!;
    /** The in-place write the full-disk fallback makes. */
    const inPlace = () =>
      vi.spyOn(
        OPFSProvider.prototype as unknown as { _writeBytes: (...args: unknown[]) => Promise<void> },
        '_writeBytes',
      );

    it('rejects an edit EIO, never ENOSPC or refused, and never writes it in place', async () => {
      const { root, provider } = await mount();
      await write(root, 'doc.bin', before);
      injectAtStaged('move', quota, { kill: false, engine: emptied });
      const written = inPlace();

      const refusal = await provider.writeFile('doc.bin', shrunk).catch((error: unknown) => error);

      expect(refusal).toMatchObject({ code: 'EIO' });
      expect((refusal as { refused?: boolean }).refused).toBeUndefined();
      expect(written).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      expect(await read(root, 'doc.bin')).toEqual(new Uint8Array(0));
      const siblings = await staged(root);
      expect(equal([...siblings.values()][0], shrunk)).toBe(true);
    });

    it('answers a large batch write uncertain with EIO, its staged copy kept', async () => {
      const { root, provider } = await mount();
      const larger = fill(opfsLargeWriteBytes + 1, 1);
      await write(root, 'doc.bin', larger);
      injectAtStaged('move', quota, { kill: false, engine: emptied });
      const written = inPlace();

      const [receipt] = await provider.applyBatch([{ op: 'write', path: 'doc.bin', data: large }]);

      expect(receipt).toMatchObject({ outcome: 'uncertain', error: { code: 'EIO' } });
      expect(written).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      expect(await read(root, 'doc.bin')).toEqual(new Uint8Array(0));
      const siblings = await staged(root);
      expect(equal([...siblings.values()][0], large)).toBe(true);
    });
  });

  describe('a staged copy kept after a failed move, completed at once (E1a-R3 round 1)', () => {
    const emptied = engines.find(({ killInMove }) => killInMove === 'empty')!;

    it('completes the replace as the write settles, with no other record, and reports the path changed', async () => {
      const { root, provider, table } = await mountBound();
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      const facts: unknown[] = [];
      provider.observeRecovery((delivered) => facts.push(...delivered));
      injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), {
        kill: false,
        engine: emptied,
      });

      await expect(scopedWrite(provider, 'proj/doc.bin', grown)).rejects.toMatchObject({ code: 'EIO' });
      vi.restoreAllMocks();

      expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), grown)).toBe(true);
      const row = await table.row(id, 'proj/doc.bin');
      expect(row).toEqual(expect.objectContaining({ size: grown.byteLength }));
      expect(row?.flag).toBeUndefined();
      expect(await table.marks(id)).toEqual([]);
      expect(await stagedCount(root)).toBe(0);
      expect(facts).toEqual([{ kind: 'modified', path: 'proj/doc.bin', entry: 'file' }]);
    });
  });

  describe('a large batch write whose move fails part way (E1a-R3 round 2)', () => {
    const emptied = engines.find(({ killInMove }) => killInMove === 'empty')!;
    const larger = fill(opfsLargeWriteBytes + 1, 1);
    const entries = [{ op: 'write', path: 'proj/big.bin', data: large }] as const;

    it('notes its staged copy, so recovery completes it and nothing is left staged', async () => {
      const { root, provider, table } = await mountBound();
      await scopedWrite(provider, 'proj/big.bin', larger);
      const id = await rootIdOf(provider);
      injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), {
        kill: false,
        engine: emptied,
      });

      /* Applied as the mutation pipeline applies a batch: its receipts told to the seam. */
      const [receipt] = await withWriteScope(provider, batchWriteScope([...entries]), async () =>
        noteUnsettledEntries(provider, [...entries], await provider.applyBatch([...entries])),
      );
      vi.restoreAllMocks();
      expect(receipt).toMatchObject({ outcome: 'uncertain', error: { code: 'EIO' } });
      await scopedWrite(provider, 'proj/other.bin', fill(10, 4));

      expect(equal(await read(await root.getDirectoryHandle('proj'), 'big.bin'), large)).toBe(true);
      const row = await table.row(id, 'proj/big.bin');
      expect(row).toEqual(expect.objectContaining({ size: large.byteLength }));
      expect(row?.flag).toBeUndefined();
      expect(await stagedCount(root)).toBe(0);
    });

    it.each(engines.filter(({ killInMove }) => killInMove !== 'atomic'))(
      'fails a large create whose move fails, leaving no file, no staged copy and no note: $name (E1a-R3 round 3)',
      async (engine) => {
        const { root, provider, table } = await mountBound();
        await scopedWrite(provider, 'proj/doc.bin', before);
        const id = await rootIdOf(provider);
        const create = [{ op: 'write', path: 'proj/new.bin', data: large }] as const;
        const note = vi.spyOn(table, 'note');
        /* Each stamp a new millisecond, so whatever the failed move did to the created target shows in its time. */
        let clock = Date.now();
        vi.spyOn(Date, 'now').mockImplementation(() => ++clock);
        injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), { kill: false, engine });

        const [receipt] = await withWriteScope(provider, batchWriteScope([...create]), async () =>
          noteUnsettledEntries(provider, [...create], await provider.applyBatch([...create])),
        );
        vi.restoreAllMocks();
        await scopedWrite(provider, 'proj/other.bin', fill(10, 4));

        expect(receipt).toMatchObject({ outcome: 'failed' });
        expect(note).not.toHaveBeenCalled();
        expect(await read(await root.getDirectoryHandle('proj'), 'new.bin')).toBeUndefined();
        expect(await stagedCount(root)).toBe(0);
        const row = await table.row(id, 'proj/new.bin');
        expect(row?.flag).toBeUndefined();
        expect(await table.marks(id)).toEqual([]);
      },
    );

    it.each(engines.filter(({ killInMove }) => killInMove !== 'atomic'))(
      'fails a large create whose move fails with a defined errno, leaving no staged copy: $name (E1b-1)',
      async (engine) => {
        const { root, provider } = await mountBound();
        await scopedWrite(provider, 'proj/doc.bin', before);
        const create = [{ op: 'write', path: 'proj/new.bin', data: large }] as const;
        injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), { kill: false, engine });

        const [receipt] = await withWriteScope(provider, batchWriteScope([...create]), async () =>
          noteUnsettledEntries(provider, [...create], await provider.applyBatch([...create])),
        );
        vi.restoreAllMocks();

        expect(receipt).toMatchObject({ outcome: 'failed', error: { code: 'EIO' } });
        expect(receipt?.error).toHaveProperty('cause.name', 'NotReadableError');
        expect(await read(await root.getDirectoryHandle('proj'), 'new.bin')).toBeUndefined();
        expect(await stagedCount(root)).toBe(0);
      },
    );

    it('flags, never records, an own debt that left its path emptied with no note', async () => {
      const { root, provider, table } = await mountBound();
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      const project = await root.getDirectoryHandle('proj');
      /* A write that emptied its target and failed with nothing noted: any copy it kept is named nowhere. */
      await expect(
        withWriteScope(provider, { paths: ['proj/doc.bin'] }, async () => {
          await write(project, 'doc.bin', new Uint8Array(0));
          throw new Error('failed part way');
        }),
      ).rejects.toThrow('failed part way');

      await scopedWrite(provider, 'proj/other.bin', fill(10, 4));

      expect(await table.row(id, 'proj/doc.bin')).toEqual(
        expect.objectContaining({ size: 0, flag: { reason: 'possibly-incomplete' } }),
      );
    });

    it('never flags an own failed write that left no file where no row was (E1a-R3 round 3)', async () => {
      const { provider, table } = await mountBound();
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      await expect(
        withWriteScope(provider, { paths: ['proj/new.bin'] }, async () => {
          throw new Error('failed before it wrote');
        }),
      ).rejects.toThrow('failed before it wrote');

      await scopedWrite(provider, 'proj/other.bin', fill(10, 4));

      const row = await table.row(id, 'proj/new.bin');
      expect(row?.flag).toBeUndefined();
    });

    it.each([
      ['uncertain', true],
      ['failed', false],
    ] as const)(
      'flags an own batch entry answered %s that left its path emptied only when it may have applied (E1a-R3 round 3)',
      async (outcome, flagged) => {
        const { root, provider, table } = await mountBound();
        await scopedWrite(provider, 'proj/doc.bin', before);
        const id = await rootIdOf(provider);
        const entries = [{ op: 'write', path: 'proj/doc.bin', data: shrunk }] as const;
        await withWriteScope(provider, batchWriteScope([...entries]), async () => {
          await write(await root.getDirectoryHandle('proj'), 'doc.bin', new Uint8Array(0));
          noteUnsettledEntries(provider, [...entries], [{ outcome, error: new Error(outcome) }]);
        });

        await scopedWrite(provider, 'proj/other.bin', fill(10, 4));

        const row = await table.row(id, 'proj/doc.bin');
        expect(row).toEqual(expect.objectContaining({ size: 0 }));
        expect(row?.flag).toEqual(flagged ? { reason: 'possibly-incomplete' } : undefined);
      },
    );

    it.each(['uncertain', 'failed'] as const)(
      'tells the seam both ends of a move answered %s, with that outcome (E1a-R3 round 3)',
      async (outcome) => {
        const { provider } = await mountBound();
        const entries = [{ op: 'move', from: 'proj/a.bin', to: 'proj/b.bin' }] as const;
        const seen = await withWriteScope(provider, batchWriteScope([...entries]), async (open) => {
          noteUnsettledEntries(provider, [...entries], [{ outcome, error: new Error(outcome) }]);
          return { unsettled: [...(open.unsettled ?? [])], refused: [...(open.refused ?? [])] };
        });

        expect(seen.unsettled).toEqual(['proj/a.bin', 'proj/b.bin']);
        expect(seen.refused).toEqual(outcome === 'failed' ? ['proj/a.bin', 'proj/b.bin'] : []);
      },
    );

    it('records unflagged an own write that emptied its path and resolved, whose record alone failed', async () => {
      const { provider, table } = await mountBound();
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      await withWriteScope(provider, { paths: ['proj/doc.bin'] }, async () => provider.unlink('proj/doc.bin'));
      expect(await table.marks(id)).toHaveLength(1);
      await scopedWrite(provider, 'proj/other.bin', fill(10, 4));

      const row = await table.row(id, 'proj/doc.bin');
      expect(row).toEqual(expect.objectContaining({ size: -1 }));
      expect(row?.flag).toBeUndefined();
    });
  });

  describe('a staged copy kept after a failed move, once its debt settles (E1a-R3 round 1)', () => {
    const emptied = engines.find(({ killInMove }) => killInMove === 'empty')!;

    it('is removed when a retry overtakes its debt, the retry’s bytes on disk', async () => {
      const { root, provider, table } = await mountBound({ locks: realLocks });
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), {
        kill: false,
        engine: emptied,
      });
      /* The writer's lock set stays held through the retry, so the debt cannot settle before the retry overtakes it. */
      const release = await holdToken('proj/doc.bin');
      await expect(scopedWrite(provider, 'proj/doc.bin', grown)).rejects.toMatchObject({ code: 'EIO' });
      vi.restoreAllMocks();

      /* The person saves again, then anything else is recorded. */
      await scopedWrite(provider, 'proj/doc.bin', shrunk);
      release();
      await scopedWrite(provider, 'proj/other.bin', fill(10, 4));

      expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), shrunk)).toBe(true);
      await vi.waitFor(async () => {
        expect(await stagedCount(root)).toBe(0);
      });
      expect(await table.marks(id)).toEqual([]);
      await expect(recoverOwner(provider, realmOwnerId, new Set())).resolves.toEqual({ removable: [], open: false });
    });

    it('is kept, named by the flag, when its debt finds it fails its check', async () => {
      const { root, provider, table } = await mountBound({ locks: realLocks });
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), {
        kill: false,
        engine: emptied,
      });
      const release = await holdToken('proj/doc.bin');
      await expect(scopedWrite(provider, 'proj/doc.bin', grown)).rejects.toMatchObject({ code: 'EIO' });
      vi.restoreAllMocks();
      /* The kept copy is found short when its debt settles. */
      const owner = await ownerDirectory(root, realmOwnerId);
      const stagedFiles = await staged(root);
      const [name] = stagedFiles.keys();
      await write(owner, name!, fill(100, 2));

      release();
      await vi.waitFor(async () => {
        expect(await table.row(id, 'proj/doc.bin')).toEqual(
          expect.objectContaining({ flag: { reason: 'possibly-incomplete', owner: realmOwnerId, staged: name } }),
        );
      });
      expect(await read(owner, name!)).toEqual(fill(100, 2));
    });

    it('is removed once its debt recovers the target as unchanged, after a read around the move failed', async () => {
      const { root, provider, table } = await mountBound();
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), { kill: false });
      /* The target's read before the move fails: whether the move touched it cannot be proven. */
      const spy = vi.mocked(directoryProto.getFileHandle);
      const injected = spy.getMockImplementation()!;
      let reads = 0;
      spy.mockImplementation(async function (this: Directory, name: string, open?: { create?: boolean }) {
        if (this.name === 'proj' && name === 'doc.bin' && open?.create !== true && ++reads === 2) {
          throw new DOMException('unreadable', 'NotReadableError');
        }
        return injected.call(this, name, open);
      });
      await expect(scopedWrite(provider, 'proj/doc.bin', grown)).rejects.toMatchObject({ code: 'EIO' });
      vi.restoreAllMocks();

      await scopedWrite(provider, 'proj/other.bin', fill(10, 4));

      expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), before)).toBe(true);
      const row = await table.row(id, 'proj/doc.bin');
      expect(row).toEqual(expect.objectContaining({ size: before.byteLength }));
      expect(row?.flag).toBeUndefined();
      expect(await stagedCount(root)).toBe(0);
    });
  });

  it('removes the sibling when the move threw with the target as it found it', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), { kill: false });

    await expect(scopedWrite(provider, 'proj/doc.bin', grown)).rejects.toThrow('move failed');
    vi.restoreAllMocks();

    expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), before)).toBe(true);
    expect(await stagedCount(root)).toBe(0);

    /* Recovery finds the old version, as its row records it. */
    await scopedWrite(provider, 'proj/other.bin', shrunk);
    expect(await table.row(id, 'proj/doc.bin')).toEqual(expect.objectContaining({ size: before.byteLength }));
    expect(await table.marks(id)).toEqual([]);
  });
});

describe('a full-disk edit written in place, flagged on its mark', () => {
  const quota = (): Error => new DOMException('The quota has been exceeded.', 'QuotaExceededError');

  it('notes on its mark that it writes in place before it writes', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    injectAtStaged('write', quota, { kill: false });
    const noted = vi.spyOn(table, 'note');

    await scopedWrite(provider, 'proj/doc.bin', shrunk);

    const [call] = noted.mock.calls;
    expect(call?.[0].mark.paths).toEqual(['proj/doc.bin']);
    expect(call?.[0].path).toBe('proj/doc.bin');
    expect(call?.[0].note).toEqual({ size: shrunk.byteLength, inPlace: true });
    expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), shrunk)).toBe(true);
  });

  it('flags the path as possibly incomplete when its writer dies after the write, before its record (P30)', async () => {
    const { provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    injectAtStaged('write', quota, { kill: false });
    let died = false;
    vi.spyOn(table, 'record').mockImplementation(async () => {
      died = true;
      return new Promise<never>(() => {
        // A dead process: its record never settles.
      });
    });

    startKilled(provider, 'proj/doc.bin', shrunk);
    await vi.waitFor(() => {
      expect(died).toBe(true);
    });
    vi.restoreAllMocks();

    await expect(recoverOwner(provider, realmOwnerId, new Set())).resolves.toEqual({ removable: [], open: false });

    expect(await table.rows(id)).toEqual([
      expect.objectContaining({
        path: 'proj/doc.bin',
        size: shrunk.byteLength,
        flag: { reason: 'possibly-incomplete' },
      }),
    ]);
    expect(await table.marks(id)).toEqual([]);
  });

  it.each([
    ['shrinks', shrunk],
    ['keeps', fill(4096, 4)],
  ] as const)(
    'flags an in-place edit that %s the file, killed between its write and its truncate, at a coarse mtime (P30)',
    async (_, edit) => {
      /* One-second stamps (WebKit) and a frozen clock: the torn file keeps the size and mtime its row recorded. */
      vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
      const root = createMockRootHandle({ nativeMove: true, timestampGranularity: 1000 });
      const { provider, table } = await mountBound({ root });
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(directoryProto, 'getFileHandle').mockImplementation(async function (
        this: Directory,
        name: string,
        open?: { create?: boolean },
      ) {
        const handle = await originalGetFileHandle.call(this, name, open);
        const acquire = handle.createSyncAccessHandle!;
        if (this.name === realmOwnerId && open?.create === true) {
          /* The staged write finds the disk full, so the edit falls back in place. */
          handle.createSyncAccessHandle = async (): Promise<SyncHandle> => {
            const sync = await acquire();
            Object.defineProperty(sync, 'write', {
              value: (): never => {
                throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
              },
            });
            return sync;
          };
        } else if (this.name === 'proj' && name === 'doc.bin') {
          /* The process dies after the in-place write, before its truncate and flush. */
          handle.createSyncAccessHandle = async (): Promise<SyncHandle> => {
            const sync = await acquire();
            Object.defineProperty(sync, 'truncate', {
              value: (): never => {
                throw new Error('killed');
              },
            });
            return sync;
          };
        }
        return handle;
      });

      await expect(scopedWrite(provider, 'proj/doc.bin', edit)).rejects.toThrow();
      vi.mocked(directoryProto.getFileHandle).mockRestore();
      const torn = await read(await root.getDirectoryHandle('proj'), 'doc.bin');
      const [row] = await table.rows(id);
      const stat = await provider.stat('proj/doc.bin');
      expect({ size: stat.size, mtimeMs: stat.mtimeMs }).toEqual({ size: row?.size, mtimeMs: row?.mtimeMs });
      expect(torn?.byteLength).toBe(before.byteLength);

      await recoverOwner(provider, realmOwnerId, new Set());

      expect(await table.rows(id)).toEqual([
        expect.objectContaining({ path: 'proj/doc.bin', flag: { reason: 'possibly-incomplete' } }),
      ]);
      expect(await table.marks(id)).toEqual([]);
    },
  );

  it('records a completed in-place edit whose record failed unflagged once a later record clears its debt (fix round 2)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    injectAtStaged('write', quota, { kill: false });
    vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    /* The edit falls back in place, completes and is acknowledged; only its record fails. */
    await scopedWrite(provider, 'proj/doc.bin', shrunk);
    expect(await table.marks(id)).toHaveLength(1);
    await scopedWrite(provider, 'proj/other.bin', shrunk);

    expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), shrunk)).toBe(true);
    const row = await table.row(id, 'proj/doc.bin');
    expect(row).toEqual(expect.objectContaining({ size: shrunk.byteLength }));
    expect(row?.flag).toBeUndefined();
    expect(await table.marks(id)).toEqual([]);
  });

  it('flags an in-place edit that threw once a later record clears its debt (fix round 2)', async () => {
    const { provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(directoryProto, 'getFileHandle').mockImplementation(async function (
      this: Directory,
      name: string,
      open?: { create?: boolean },
    ) {
      const handle = await originalGetFileHandle.call(this, name, open);
      const acquire = handle.createSyncAccessHandle!;
      if (this.name === realmOwnerId && open?.create === true) {
        handle.createSyncAccessHandle = async (): Promise<SyncHandle> => {
          const sync = await acquire();
          Object.defineProperty(sync, 'write', {
            value: (): never => {
              throw quota();
            },
          });
          return sync;
        };
      } else if (this.name === 'proj' && name === 'doc.bin') {
        handle.createSyncAccessHandle = async (): Promise<SyncHandle> => {
          const sync = await acquire();
          Object.defineProperty(sync, 'truncate', {
            value: (): never => {
              throw new Error('torn');
            },
          });
          return sync;
        };
      }
      return handle;
    });

    await expect(scopedWrite(provider, 'proj/doc.bin', shrunk)).rejects.toThrow();
    vi.mocked(directoryProto.getFileHandle).mockRestore();
    await scopedWrite(provider, 'proj/other.bin', shrunk);

    expect(await table.row(id, 'proj/doc.bin')).toEqual(
      expect.objectContaining({ flag: { reason: 'possibly-incomplete' } }),
    );
    expect(await table.marks(id)).toEqual([]);
  });

  it('refuses the edit, the file untouched, when its mark cannot take the flag', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    injectAtStaged('write', quota, { kill: false });
    vi.spyOn(table, 'note').mockRejectedValue(new Error('The table refused the note.'));

    await expect(scopedWrite(provider, 'proj/doc.bin', shrunk)).rejects.toMatchObject({ code: 'ENOSPC' });

    expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), before)).toBe(true);
  });
});

describe('the next start’s sweep of a dead realm', () => {
  /** Mount with Web Locks that hold nothing, so every other owner is dead and the sweep runs. */
  const mountSweeping = async (root: Root): Promise<OPFSProvider> => {
    vi.stubGlobal('navigator', {
      storage: { getDirectory: vi.fn().mockResolvedValue(root) },
      locks: {
        request: async (_name: string, _options: unknown, callback: () => Promise<unknown>) => callback(),
        query: async () => ({ held: [] }),
      },
    });
    const provider = new OPFSProvider({ uncommitted: false });
    await provider.initialize();
    return provider;
  };

  it('keeps a dead realm’s staged sibling when no trust table tells its files apart (D1)', async () => {
    const root = createMockRootHandle({ nativeMove: true });
    await write(root, 'doc.bin', new Uint8Array(0));
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);

    await mountSweeping(root);

    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });

  it('counts the dead owner directories it keeps, and their bytes', async () => {
    const counter = (name: 'fs.staging.kept' | 'fs.staging.keptBytes'): number =>
      workerTimings.summarize(0).counters[name]?.total ?? 0;
    const kept = counter('fs.staging.kept');
    const keptBytes = counter('fs.staging.keptBytes');
    const root = createMockRootHandle({ nativeMove: true });
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);
    await ownerDirectory(root, 'empty-realm', true);

    await mountSweeping(root);

    expect(counter('fs.staging.kept') - kept).toBe(1);
    expect(counter('fs.staging.keptBytes') - keptBytes).toBe(grown.byteLength);
  });

  it('undoes a dead realm’s crashed create, then recovers its mark, so the row records the removal', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/seed.bin', before);
    const id = await rootIdOf(provider);
    await table.mark({
      realm: 'dead-realm',
      requests: [{ root: id, paths: ['proj/new.bin'], prefixes: [] }],
      origin: 'edit',
    });
    /* The dead realm's batch created the file and died before its bytes: an empty file, and its record. */
    await write(await root.getDirectoryHandle('proj'), 'new.bin', new Uint8Array(0));
    const records = new Map<string, UncommittedRecord>([
      [
        'changeset-1',
        {
          root: 'opfs:origin',
          owner: 'dead-realm',
          changesetId: changesetIdSchema.parse('changeset-1'),
          recordedAt: Date.now(),
          entries: [{ path: 'proj/new.bin', size: 6 }],
        },
      ],
    ]);
    const uncommitted: UncommittedChangesetStore = {
      put: async (record) => {
        records.set(record.changesetId, record);
      },
      delete: async ({ changesetId }) => {
        records.delete(changesetId);
      },
      list: async (key) => [...records.values()].filter((record) => record.root === key),
    };

    await mountBound({
      root,
      table,
      uncommitted,
      locks: {
        request: (async (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) =>
          callback({ name, mode: options.mode ?? 'exclusive' })) as unknown as LockManager['request'],
        query: async () => ({ held: [], pending: [] }),
      },
    });

    expect(await read(await root.getDirectoryHandle('proj'), 'new.bin')).toBeUndefined();
    expect(records.size).toBe(0);
    const rows = await table.rows(id);
    expect(rows.find(({ path }) => path === 'proj/new.bin')).toMatchObject({ size: -1 });
    expect(await table.marks(id)).toEqual([]);
  });

  it('removes a dead realm’s empty staging directory', async () => {
    const root = createMockRootHandle({ nativeMove: true });
    await ownerDirectory(root, 'dead-realm', true);

    await mountSweeping(root);

    await expect(ownerDirectory(root, 'dead-realm')).rejects.toThrow();
  });
});

describe('the next start’s sweep recovers a dead realm before it removes its staging (P34)', () => {
  /** A held Web Lock, released by the returned function. */
  const hold = async (name: string): Promise<() => void> => {
    const granted = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    void realLocks.request(name, async () => {
      granted.resolve();
      await held.promise;
    });
    await granted.promise;
    return held.resolve;
  };

  /** A project whose file a dead realm was replacing with `grown` when a Firefox kill left it empty. */
  const killedInMove = async (sibling: Uint8Array<ArrayBuffer>) => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    await write(await root.getDirectoryHandle('proj'), 'doc.bin', new Uint8Array(0));
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', sibling);
    const id = await deadMark(table, provider, { note: await replaceNote(grown) });
    return { root, table, id };
  };

  it('completes a replace a kill left inside move from its noted sibling, then removes the staging (a)', async () => {
    const { root, table, id } = await killedInMove(grown);

    const { provider } = await mountBound({ root, table, locks: realLocks });

    expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), grown)).toBe(true);
    const stat = await provider.stat('proj/doc.bin');
    expect(await table.rows(id)).toEqual([expect.objectContaining({ path: 'proj/doc.bin', size: stat.size })]);
    expect(await table.marks(id)).toEqual([]);
    await expect(ownerDirectory(root, 'dead-realm')).rejects.toThrow();
  });

  it('B2: never completes a replace from its sibling once the epoch moved since its note, flagging the path', async () => {
    const { root, table, id } = await killedInMove(grown);
    /* A writer the table could not see removed the path after the kill; a reset since raised the epoch. */
    const project = await root.getDirectoryHandle('proj');
    await project.removeEntry('doc.bin');
    await table.raiseEpoch(await table.epoch(), 'nonce-after-unmarked');

    await mountBound({ root, table, locks: realLocks });

    expect(await read(await root.getDirectoryHandle('proj'), 'doc.bin')).toBeUndefined();
    expect(await table.rows(id)).toEqual([
      expect.objectContaining({
        path: 'proj/doc.bin',
        flag: { reason: 'possibly-incomplete', owner: 'dead-realm', staged: 'sibling' },
      }),
    ]);
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });

  it('flags the path and keeps a sibling that fails its check, until a later write records the path (b)', async () => {
    const { root, table, id } = await killedInMove(fill(100, 2));

    await mountBound({ root, table, locks: realLocks });

    expect(await table.rows(id)).toEqual([
      expect.objectContaining({
        path: 'proj/doc.bin',
        size: 0,
        flag: { reason: 'possibly-incomplete', owner: 'dead-realm', staged: 'sibling' },
      }),
    ]);
    /* The mark stays, naming nothing, while the flag keeps the sibling its note names. */
    expect(await table.marks(id)).toEqual([expect.objectContaining({ paths: [] })]);
    expect(await read(await ownerDirectory(root, 'dead-realm'), 'sibling')).toEqual(fill(100, 2));

    /* A sweep while the flag stands keeps it; a later write that records the path clears the flag, and the next
     * sweep reclaims the directory. */
    const { provider } = await mountBound({ root, table, locks: realLocks });
    expect(await read(await ownerDirectory(root, 'dead-realm'), 'sibling')).toEqual(fill(100, 2));
    await scopedWrite(provider, 'proj/doc.bin', shrunk);
    await mountBound({ root, table, locks: realLocks });
    await expect(ownerDirectory(root, 'dead-realm')).rejects.toThrow();
    expect(await table.marks(id)).toEqual([]);
  });

  it('B1: keeps a staged file of a dead registered realm that has no marks: no settled note names it', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    /* Registered, then wrote unmarked: a sibling no mark names may be the only whole copy after a kill in move. */
    await table.register('dead-realm');
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);

    await mountBound({ root, table, locks: realLocks });

    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });

  it('B2: keeps a dead tree write’s staged file, its mark left to whoever resumes it', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    await table.mark({
      realm: 'dead-realm',
      requests: [{ root: id, paths: ['proj/doc.bin'], prefixes: [] }],
      origin: 'pull-1',
    });
    await write(await ownerDirectory(root, 'dead-realm', true), 'batch-sibling', large);

    await mountBound({ root, table, locks: realLocks });

    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'batch-sibling'), large)).toBe(true);
    expect(await table.marks(id)).toHaveLength(1);
  });

  it('flags a dead realm’s unnoted replace that a kill left empty, with nothing staged (E1a-R3 round 3)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    /* A batch file under 8 MiB is written with createWritable: a Firefox kill inside it leaves the target empty, with
     * no note and no sibling. */
    const id = await deadMark(table, provider, {});
    await write(await root.getDirectoryHandle('proj'), 'doc.bin', new Uint8Array(0));
    await ownerDirectory(root, 'dead-realm', true);

    await mountBound({ root, table, locks: realLocks });

    expect(await table.rows(id)).toEqual([
      expect.objectContaining({ path: 'proj/doc.bin', size: 0, flag: { reason: 'possibly-incomplete' } }),
    ]);
  });

  it('B3: leaves undecided a noteless replace whose target is absent while an unnamed sibling is staged', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await deadMark(table, provider, {});
    /* A Firefox kill inside an unnoted move left the target absent and the sibling the only whole copy. */
    const project = await root.getDirectoryHandle('proj');
    await project.removeEntry('doc.bin');
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);

    await mountBound({ root, table, locks: realLocks });

    expect(await table.marks(id)).toEqual([expect.objectContaining({ paths: ['proj/doc.bin'] })]);
    expect(await table.rows(id)).toEqual([expect.objectContaining({ path: 'proj/doc.bin', size: before.byteLength })]);
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });

  it.each([
    ['the file, removed as a subtree that may be a directory', 'proj/sub/doc.bin', 'proj/sub/doc.bin'],
    ['its directory, made again empty', 'proj/sub/doc.bin', 'proj/sub'],
  ])('B4: never brings back a file another realm removed after the kill: %s', async (_case, path, removed) => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, path, before);
    const project = await root.getDirectoryHandle('proj');
    const sub = await project.getDirectoryHandle('sub');
    await write(sub, 'doc.bin', new Uint8Array(0));
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);
    await deadMark(table, provider, { path, note: await replaceNote(grown) });
    /* Another realm removes it, recorded under a prefix, which strips no path from the dead mark. */
    await withWriteScope(provider, { paths: [], prefixes: [removed] }, async () => {
      await provider.unlink(path);
      if (removed !== path) {
        await provider.rmdir(removed);
      }
    });
    await provider.mkdir('proj/sub', { recursive: true });

    await mountBound({ root, table, locks: realLocks });

    expect(await read(await project.getDirectoryHandle('sub'), 'doc.bin')).toBeUndefined();
  });

  it('skips a mark whose path token is held, without waiting, and keeps the staging for a later sweep (c)', async () => {
    const { root, table, id } = await killedInMove(grown);
    const release = await hold('tau-fs-write:opfs:origin:proj/doc.bin');

    await mountBound({ root, table, locks: realLocks });

    expect(await read(await root.getDirectoryHandle('proj'), 'doc.bin')).toEqual(new Uint8Array(0));
    expect(await table.marks(id)).toHaveLength(1);
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);

    release();
    await mountBound({ root, table, locks: realLocks });

    expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), grown)).toBe(true);
    await expect(ownerDirectory(root, 'dead-realm')).rejects.toThrow();
  });

  it('keeps an emptied owner directory while its noted mark is open, so a later sweep releases the mark, then the directory', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    /* The dead realm's move landed: the target holds the noted bytes and its staging directory is empty. */
    await write(await root.getDirectoryHandle('proj'), 'doc.bin', grown);
    await ownerDirectory(root, 'dead-realm', true);
    const id = await deadMark(table, provider, { note: await replaceNote(grown) });
    const release = await hold('tau-fs-write:opfs:origin:proj/doc.bin');

    const { provider: live } = await mountBound({ root, table, locks: realLocks });

    expect(await table.marks(id)).toHaveLength(1);
    await expect(ownerDirectory(root, 'dead-realm')).resolves.toBeDefined();

    release();
    /* Another realm records the path: the dead mark loses it and is kept, naming nothing, for its notes. */
    await scopedWrite(live, 'proj/doc.bin', before);
    expect(await table.marks(id)).toEqual([expect.objectContaining({ realm: 'dead-realm', paths: [] })]);

    await mountBound({ root, table, locks: realLocks });

    expect(await table.marks(id)).toEqual([]);
    await expect(ownerDirectory(root, 'dead-realm')).rejects.toThrow();
  });

  it('keeps a target that holds bytes and drops the sibling: its move landed or never began', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);
    const id = await deadMark(table, provider, { note: await replaceNote(grown) });

    await mountBound({ root, table, locks: realLocks });

    expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), before)).toBe(true);
    expect(await table.rows(id)).toEqual([expect.objectContaining({ path: 'proj/doc.bin', size: before.byteLength })]);
    expect(await table.marks(id)).toEqual([]);
    await expect(ownerDirectory(root, 'dead-realm')).rejects.toThrow();
  });

  it('leaves undecided a target that holds neither its recorded nor its noted bytes, until a later write records it', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    await write(await root.getDirectoryHandle('proj'), 'doc.bin', fill(3000, 5));
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);
    const id = await deadMark(table, provider, { note: await replaceNote(grown) });

    await mountBound({ root, table, locks: realLocks });

    expect(await table.marks(id)).toHaveLength(1);
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);

    await scopedWrite(provider, 'proj/doc.bin', shrunk);
    await mountBound({ root, table, locks: realLocks });

    expect(await table.marks(id)).toEqual([]);
    await expect(ownerDirectory(root, 'dead-realm')).rejects.toThrow();
  });

  /**
   * A project whose file existed with no row (written before E1a, by an unmarked writer, or its row dropped by a prefix
   * record) when a dead realm's Firefox replace of it was killed inside move, leaving the target absent. A replace is
   * staged only over a file that exists, so the absent target never means "no file".
   */
  const unrecordedKilledInMove = async (
    sibling: Uint8Array<ArrayBuffer> | undefined,
    options: Readonly<{ root?: Root }> = {},
  ) => {
    const { root, provider, table } = await mountBound(options);
    const project = await root.getDirectoryHandle('proj', { create: true });
    await write(project, 'doc.bin', before);
    const id = await deadMark(table, provider, {
      note: await replaceNote(grown),
    });
    await project.removeEntry('doc.bin');
    const owner = await ownerDirectory(root, 'dead-realm', true);
    if (sibling !== undefined) {
      await write(owner, 'sibling', sibling);
    }
    return { root, table, id };
  };

  const keptFlag = {
    reason: 'possibly-incomplete',
    owner: 'dead-realm',
    staged: 'sibling',
  } as const;

  it('keeps the sibling and flags a file no row records once the epoch moved since its note, never recording it absent', async () => {
    const { root, table, id } = await unrecordedKilledInMove(grown);
    expect(await table.row(id, 'proj/doc.bin')).toBeUndefined();
    await table.raiseEpoch(await table.epoch(), 'nonce-after-unmarked');

    await mountBound({ root, table, locks: realLocks });

    expect(await read(await root.getDirectoryHandle('proj'), 'doc.bin')).toBeUndefined();
    expect(await table.rows(id)).toEqual([expect.objectContaining({ path: 'proj/doc.bin', flag: keptFlag })]);
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);

    /* A later sweep keeps it too, while the flag stands. */
    await mountBound({ root, table, locks: realLocks });
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });

  it('flags a file no row records whose target and sibling are both absent', async () => {
    const { root, table, id } = await unrecordedKilledInMove(undefined);

    await mountBound({ root, table, locks: realLocks });

    expect(await table.rows(id)).toEqual([
      expect.objectContaining({
        path: 'proj/doc.bin',
        flag: { reason: 'possibly-incomplete' },
      }),
    ]);
  });

  it.each([
    {
      outcome: 'mismatch',
      target: 'no row, the target absent',
      sibling: fill(100, 2),
      recorded: false,
    },
    {
      outcome: 'unsupported',
      target: 'no row, the target absent',
      sibling: grown,
      recorded: false,
    },
    {
      outcome: 'mismatch',
      target: 'an empty file its row records as it is',
      sibling: fill(100, 2),
      recorded: true,
    },
    {
      outcome: 'unsupported',
      target: 'an empty file its row records as it is',
      sibling: grown,
      recorded: true,
    },
  ] as const)(
    'keeps a sibling the provider answers $outcome for, with $target',
    async ({ outcome, sibling, recorded }) => {
      const options = outcome === 'unsupported' ? { root: createMockRootHandle() } : {};
      let fixture: Awaited<ReturnType<typeof unrecordedKilledInMove>>;
      if (recorded) {
        const { root, provider, table } = await mountBound(options);
        await scopedWrite(provider, 'proj/doc.bin', new Uint8Array(0));
        await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', sibling);
        fixture = {
          root,
          table,
          id: await deadMark(table, provider, {
            note: await replaceNote(grown),
          }),
        };
      } else {
        fixture = await unrecordedKilledInMove(sibling, options);
      }
      const { root, table, id } = fixture;
      const complete = vi.spyOn(OPFSProvider.prototype, 'completeReplaceFromSibling');

      await mountBound({ root, table, locks: realLocks });

      await expect(complete.mock.results[0]?.value).resolves.toBe(outcome);
      expect(await read(await ownerDirectory(root, 'dead-realm'), 'sibling')).toEqual(sibling);
      expect(await table.rows(id)).toEqual([expect.objectContaining({ path: 'proj/doc.bin', flag: keptFlag })]);
    },
  );

  it('completes the replace of a file no row records from a whole sibling, unflagged (a)', async () => {
    const { root, table, id } = await unrecordedKilledInMove(grown);

    const { provider } = await mountBound({ root, table, locks: realLocks });

    expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), grown)).toBe(true);
    const stat = await provider.stat('proj/doc.bin');
    expect(await table.rows(id)).toEqual([expect.not.objectContaining({ flag: expect.anything() as unknown })]);
    expect(await table.rows(id)).toEqual([
      expect.objectContaining({
        path: 'proj/doc.bin',
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      }),
    ]);
    await expect(ownerDirectory(root, 'dead-realm')).rejects.toThrow();
  });

  it('records the removal, unflagged, of a file no row records whose directory was removed (parent-gone)', async () => {
    const { root, provider, table } = await mountBound();
    await root.getDirectoryHandle('proj', { create: true });
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);
    const id = await deadMark(table, provider, {
      path: 'proj/gone/doc.bin',
      note: await replaceNote(grown),
    });

    await mountBound({ root, table, locks: realLocks });

    expect(await table.rows(id)).toEqual([
      expect.objectContaining({
        path: 'proj/gone/doc.bin',
        size: -1,
        mtimeMs: -1,
      }),
    ]);
    expect(await table.rows(id)).toEqual([expect.not.objectContaining({ flag: expect.anything() as unknown })]);
    const project = await root.getDirectoryHandle('proj');
    await expect(project.getDirectoryHandle('gone')).rejects.toThrow();
    await expect(ownerDirectory(root, 'dead-realm')).rejects.toThrow();
  });

  it.each([
    ['records unflagged, the sibling dropped, a target written with the noted bytes', grown, true],
    ['flags, the sibling kept, a target written with other bytes', fill(3000, 5), false],
  ] as const)('%s since recovery found it empty (target-written)', async (_case, written, landed) => {
    const { root, table, id } = await killedInMove(grown);
    /* A writer the path token cannot stop fills the target between recovery's stat and the provider's check. */
    vi.spyOn(OPFSProvider.prototype, 'completeReplaceFromSibling').mockImplementation(async () => {
      await write(await root.getDirectoryHandle('proj'), 'doc.bin', written);
      return 'target-written';
    });

    await mountBound({ root, table, locks: realLocks });

    expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), written)).toBe(true);
    const [row] = await table.rows(id);
    expect(row).toEqual(
      expect.objectContaining({
        path: 'proj/doc.bin',
        size: written.byteLength,
      }),
    );
    if (landed) {
      expect(row?.flag).toBeUndefined();
      await expect(ownerDirectory(root, 'dead-realm')).rejects.toThrow();
    } else {
      expect(row?.flag).toEqual(keptFlag);
      expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
    }
  });

  it('flags, the sibling kept, a target written since recovery found it empty that only its row’s size and mtime match (E1a-R3)', async () => {
    /* A backend that keeps no time: any bytes of the old length match the row on size and mtime alone. */
    const { root, provider, table } = await mountBound({
      root: createMockRootHandle({ nativeMove: true, timestampGranularity: Number.POSITIVE_INFINITY }),
    });
    await scopedWrite(provider, 'proj/doc.bin', before);
    const project = await root.getDirectoryHandle('proj');
    await write(project, 'doc.bin', new Uint8Array(0));
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);
    const id = await deadMark(table, provider, { note: await replaceNote(grown) });
    const other = fill(before.byteLength, 9);
    vi.spyOn(OPFSProvider.prototype, 'completeReplaceFromSibling').mockImplementation(async () => {
      await write(project, 'doc.bin', other);
      return 'target-written';
    });

    await mountBound({ root, table, locks: realLocks });

    expect(equal(await read(project, 'doc.bin'), other)).toBe(true);
    expect(await table.rows(id)).toEqual([
      expect.objectContaining({ path: 'proj/doc.bin', size: before.byteLength, flag: keptFlag }),
    ]);
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });

  it('records unflagged a whole replace with empty new content that left an empty target and no sibling (E1a-R3)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    /* The move landed the empty new content and took the sibling with it; the writer died before its record. */
    await write(await root.getDirectoryHandle('proj'), 'doc.bin', new Uint8Array(0));
    await ownerDirectory(root, 'dead-realm', true);
    const id = await deadMark(table, provider, { note: await replaceNote(new Uint8Array(0)) });

    await mountBound({ root, table, locks: realLocks });

    const [row] = await table.rows(id);
    expect(row).toEqual(expect.objectContaining({ path: 'proj/doc.bin', size: 0 }));
    expect(row?.flag).toBeUndefined();
    expect(await table.marks(id)).toEqual([]);
  });

  it('flags a replace with empty new content whose target is absent and sibling gone (E1a-R3)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    const project = await root.getDirectoryHandle('proj');
    await project.removeEntry('doc.bin');
    await ownerDirectory(root, 'dead-realm', true);
    const id = await deadMark(table, provider, { note: await replaceNote(new Uint8Array(0)) });

    await mountBound({ root, table, locks: realLocks });

    expect(await table.rows(id)).toEqual([
      expect.objectContaining({ path: 'proj/doc.bin', flag: { reason: 'possibly-incomplete' } }),
    ]);
  });

  it('never cuts back or flags a live realm’s append, whatever its file holds (P6, the reader’s side)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    /* The live realm is inside an append: half its bytes are on disk, the rest still to come. */
    const midway = new Uint8Array([...before, ...fill(1024, 5)]);
    await write(await root.getDirectoryHandle('proj'), 'doc.bin', midway);
    await write(await ownerDirectory(root, 'live-realm', true), 'earlier', grown);
    const id = await deadMark(table, provider, {
      note: { prior: before.byteLength, size: before.byteLength + 2048 },
      realm: 'live-realm',
    });
    await table.register('live-realm');
    const rowBefore = await table.row(id, 'proj/doc.bin');
    const release = await hold(`${realmOwnerLockPrefix}live-realm`);

    try {
      await mountBound({ root, table, locks: realLocks });

      expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), midway)).toBe(true);
      expect(await table.row(id, 'proj/doc.bin')).toEqual(rowBefore);
      expect(await table.marks(id)).toHaveLength(1);
    } finally {
      release();
    }
  });

  it('never touches a live realm’s staged files or marks', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    await write(await root.getDirectoryHandle('proj'), 'doc.bin', new Uint8Array(0));
    await write(await ownerDirectory(root, 'live-realm', true), 'sibling', grown);
    const id = await deadMark(table, provider, { note: await replaceNote(grown), realm: 'live-realm' });
    const release = await hold(`${realmOwnerLockPrefix}live-realm`);

    try {
      await mountBound({ root, table, locks: realLocks });

      expect(await read(await root.getDirectoryHandle('proj'), 'doc.bin')).toEqual(new Uint8Array(0));
      expect(await table.marks(id)).toHaveLength(1);
      expect(equal(await read(await ownerDirectory(root, 'live-realm'), 'sibling'), grown)).toBe(true);
    } finally {
      release();
    }
  });
});

describe('a replace whose primitives fail for a reason other than space', () => {
  const downgrades = (
    counter: 'fs.replace.downgraded' | `fs.replace.downgraded.${string}` = 'fs.replace.downgraded',
  ): (() => number) => {
    const total = (): number =>
      (workerTimings.summarize(0).counters as Readonly<Record<string, { total: number } | undefined>>)[counter]
        ?.total ?? 0;
    const start = total();
    return () => total() - start;
  };

  it('stages after a sync-handle probe that failed once at start (D4)', async () => {
    const calls: string[] = [];
    const root = createMockRootHandle({ nativeMove: true, onAcquireWriteApi: (api) => calls.push(api) });
    vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn().mockResolvedValue(root) } });
    let failed = false;
    vi.spyOn(directoryProto, 'getFileHandle').mockImplementation(async function (
      this: Directory,
      name: string,
      open?: { create?: boolean },
    ) {
      const handle = await originalGetFileHandle.call(this, name, open);
      if (name.startsWith('.tau-opfs-sync-probe-')) {
        const acquire = handle.createSyncAccessHandle!;
        /* Held for a moment by someone else: the first acquisition is refused, the next one opens. */
        handle.createSyncAccessHandle = async (): Promise<SyncHandle> => {
          if (!failed) {
            failed = true;
            throw new DOMException('busy', 'NoModificationAllowedError');
          }
          return acquire();
        };
      }
      return handle;
    });
    const provider = new OPFSProvider({ uncommitted: false });
    await provider.initialize();
    vi.restoreAllMocks();
    await write(root, 'doc.bin', before);
    calls.length = 0;

    await provider.writeFile('doc.bin', grown);

    expect(provider.capabilities.durability).toBe('exclusive-append');
    expect(calls).toEqual(['sync']);
    expect(equal(await read(root, 'doc.bin'), grown)).toBe(true);
  });

  it('writes an edit the old way, counted, when the staged file’s sync handle will not open', async () => {
    const counted = downgrades();
    const named = downgrades('fs.replace.downgraded.NoModificationAllowedError');
    const { root, provider } = await mount();
    await write(root, 'doc.bin', before);
    injectAtStaged('open', () => new DOMException('busy', 'NoModificationAllowedError'), { kill: false });

    await provider.writeFile('doc.bin', grown);

    expect(equal(await read(root, 'doc.bin'), grown)).toBe(true);
    expect(counted()).toBe(1);
    expect(named()).toBe(1);
    expect(await stagedCount(root)).toBe(0);
  });

  it('removes the parents a downgraded edit made when its old-way write then fails', async () => {
    const { root, provider } = await mount();
    await write(root, '.tau', fill(1, 1));
    vi.spyOn(directoryProto, 'getFileHandle').mockImplementation(async function (
      this: Directory,
      name: string,
      open?: { create?: boolean },
    ) {
      const handle = await originalGetFileHandle.call(this, name, open);
      if (name === 'doc.bin') {
        const refuse = async (): Promise<never> => {
          throw new DOMException('refused', 'InvalidStateError');
        };
        handle.createSyncAccessHandle = refuse;
        Object.defineProperty(handle, 'createWritable', { value: refuse });
      }
      return handle;
    });

    await expect(provider.writeFile('made/deeper/doc.bin', grown)).rejects.toThrow('refused');

    vi.restoreAllMocks();
    await expect(root.getDirectoryHandle('made')).rejects.toThrow();
  });

  it('writes an edit the old way, counted, when a file named .tau blocks the staging directory (D2)', async () => {
    const counted = downgrades();
    const { root, provider } = await mount();
    await write(root, '.tau', fill(1, 1));
    await write(root, 'doc.bin', before);

    await provider.writeFile('doc.bin', grown);

    expect(equal(await read(root, 'doc.bin'), grown)).toBe(true);
    expect(counted()).toBe(1);
  });

  it('types a move the engine refuses as EBUSY naming the full path, the target untouched', async () => {
    const { root, provider } = await mount();
    await root.getDirectoryHandle('nested', { create: true });
    const nested = await root.getDirectoryHandle('nested');
    await write(nested, 'doc.bin', before);
    injectAtStaged('move', () => new DOMException('locked', 'NoModificationAllowedError'), { kill: false });

    await expect(provider.writeFile('nested/doc.bin', grown)).rejects.toMatchObject({ code: 'EBUSY' });
    await expect(provider.writeFile('nested/doc.bin', grown)).rejects.toThrow("'nested/doc.bin'");

    expect(equal(await read(nested, 'doc.bin'), before)).toBe(true);
    expect(await stagedCount(root)).toBe(0);
  });
});

describe('the review of E1a-R3 (fix round 4)', () => {
  const emptied = engines.find(({ killInMove }) => killInMove === 'empty')!;
  const moveFails = (): void => {
    injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), { kill: false, engine: emptied });
  };

  it.each(['an empty save', 'a delete'] as const)(
    'never moves an older kept copy over %s that overtook it and whose record failed (7)',
    async (overtaking) => {
      const { root, provider, table } = await mountBound({ locks: realLocks });
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      moveFails();
      const release = await holdToken('proj/doc.bin');
      await expect(scopedWrite(provider, 'proj/doc.bin', grown)).rejects.toMatchObject({ code: 'EIO' });
      vi.restoreAllMocks();
      /* The person's next write lands and is acknowledged; only its record fails. */
      vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await (overtaking === 'an empty save'
        ? scopedWrite(provider, 'proj/doc.bin', new Uint8Array(0))
        : withWriteScope(provider, { paths: ['proj/doc.bin'] }, async () => provider.unlink('proj/doc.bin')));

      release();
      await vi.waitFor(async () => {
        const row = await table.row(id, 'proj/doc.bin');
        expect(row?.flag).toEqual(expect.objectContaining({ reason: 'possibly-incomplete' }));
      });

      const left = await read(await root.getDirectoryHandle('proj'), 'doc.bin');
      expect(overtaking === 'an empty save' ? left : left === undefined).toEqual(
        overtaking === 'an empty save' ? new Uint8Array(0) : true,
      );
      const stagedFiles = await staged(root);
      expect(equal([...stagedFiles.values()][0], grown)).toBe(true);
    },
  );

  it('never removes a kept copy a flag names when a later pass settles the rest of its mark (8)', async () => {
    const { root, provider, table } = await mountBound({ locks: realLocks });
    await scopedWrite(provider, 'proj/doc.bin', before);
    await scopedWrite(provider, 'proj/q.bin', before);
    const id = await rootIdOf(provider);
    const project = await root.getDirectoryHandle('proj');
    const release = await holdToken('proj/q.bin');
    /* One write of two paths: q lands staged and noted, then doc's move fails part way and keeps its copy. */
    await expect(
      withWriteScope(provider, { paths: ['proj/doc.bin', 'proj/q.bin'] }, async () => {
        await provider.writeFile('proj/q.bin', shrunk);
        moveFails();
        await provider.writeFile('proj/doc.bin', grown);
      }),
    ).rejects.toMatchObject({ code: 'EIO' });
    vi.restoreAllMocks();
    /* The doc copy is found short (flagged and kept); q holds bytes that are neither version (undecided). */
    const owner = await ownerDirectory(root, realmOwnerId);
    const stagedFiles = await staged(root);
    const [name] = stagedFiles.keys();
    await write(owner, name!, fill(100, 2));
    await write(project, 'q.bin', fill(3000, 5));

    release();
    await vi.waitFor(async () => {
      const row = await table.row(id, 'proj/doc.bin');
      expect(row?.flag).toEqual({ reason: 'possibly-incomplete', owner: realmOwnerId, staged: name });
    });
    /* With q back to its noted bytes, the next record settles the rest of the mark. */
    await write(project, 'q.bin', shrunk);
    await scopedWrite(provider, 'proj/other.bin', fill(10, 4));

    expect(await table.row(id, 'proj/doc.bin')).toEqual(
      expect.objectContaining({ flag: { reason: 'possibly-incomplete', owner: realmOwnerId, staged: name } }),
    );
    expect(await read(owner, name!)).toEqual(fill(100, 2));
  });

  it('completes an uncertain large batch replace once the writer releases its token (9)', async () => {
    const { root, provider } = await mountBound({ locks: realLocks });
    const larger = fill(opfsLargeWriteBytes + 1, 1);
    await scopedWrite(provider, 'proj/big.bin', larger);
    const entries = [{ op: 'write', path: 'proj/big.bin', data: large }] as const;
    moveFails();
    const release = await holdToken('proj/big.bin');

    const [receipt] = await withWriteScope(provider, batchWriteScope([...entries]), async () =>
      noteUnsettledEntries(provider, [...entries], await provider.applyBatch([...entries])),
    );
    vi.restoreAllMocks();
    expect(receipt).toMatchObject({ outcome: 'uncertain' });
    expect(await read(await root.getDirectoryHandle('proj'), 'big.bin')).toEqual(new Uint8Array(0));

    release();
    await vi.waitFor(async () => {
      expect(equal(await read(await root.getDirectoryHandle('proj'), 'big.bin'), large)).toBe(true);
    });
    await vi.waitFor(async () => {
      expect(await stagedCount(root)).toBe(0);
    });
  });

  /** A dead Firefox realm's noted replace of `proj/d/doc.bin`: target emptied, the whole new version in its sibling. */
  const deadReplaceUnder = async (root: Root, provider: OPFSProvider, table: TrustTable): Promise<void> => {
    await scopedWrite(provider, 'proj/d/doc.bin', before);
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);
    await deadMark(table, provider, { path: 'proj/d/doc.bin', note: await replaceNote(grown) });
  };

  const scopedBatch = async (provider: OPFSProvider, entries: readonly BatchEntry[]): Promise<void> => {
    await withWriteScope(provider, batchWriteScope(entries), async () => provider.applyBatch(entries));
  };

  /** What `proj/d/doc.bin` holds, or `undefined` with no file (or no `d`). */
  const fileUnderDirectory = async (root: Root): Promise<Uint8Array<ArrayBuffer> | undefined> => {
    const project = await root.getDirectoryHandle('proj');
    const directory = await project.getDirectoryHandle('d').catch(() => undefined);
    return directory === undefined ? undefined : read(directory, 'doc.bin');
  };

  it.each([
    ['removed', false],
    ['removed, then made again', true],
  ])(
    'never completes a dead realm’s older replace under a directory that was %s (E1b-1 review N1)',
    async (_case, madeAgain) => {
      const { root, provider, table } = await mountBound();
      await deadReplaceUnder(root, provider, table);

      /* The person removes the directory, and (second case) makes an empty one again. */
      await scopedBatch(provider, [{ op: 'delete', path: 'proj/d', kind: 'dir', recursive: true }]);
      if (madeAgain) {
        await scopedBatch(provider, [{ op: 'mkdir', path: 'proj/d' }]);
      }
      await mountBound({ root, table, locks: realLocks });

      expect(await fileUnderDirectory(root)).toBeUndefined();
    },
  );

  it('never completes a dead realm’s older replace under a directory removed, made a file, deleted and made again (E1b-1 review N1)', async () => {
    const { root, provider, table } = await mountBound();
    await deadReplaceUnder(root, provider, table);

    await scopedBatch(provider, [{ op: 'delete', path: 'proj/d', kind: 'dir', recursive: true }]);
    await scopedWrite(provider, 'proj/d', fill(10, 4));
    await scopedBatch(provider, [{ op: 'delete', path: 'proj/d', kind: 'file' }]);
    await scopedBatch(provider, [{ op: 'mkdir', path: 'proj/d' }]);
    await mountBound({ root, table, locks: realLocks });

    expect(await fileUnderDirectory(root)).toBeUndefined();
  });

  /** Whether `proj/d/doc.bin` was completed from the sibling, or flagged with the sibling kept. */
  const recoveredOrKept = async (root: Root, table: TrustTable, id: string): Promise<boolean> => {
    const document = await fileUnderDirectory(root);
    const owner = await ownerDirectory(root, 'dead-realm').catch(() => undefined);
    const sibling = owner === undefined ? undefined : await read(owner, 'sibling');
    const row = await table.row(id, 'proj/d/doc.bin');
    return equal(document, grown) || (sibling !== undefined && row?.flag !== undefined);
  };

  it('a dead realm’s directory removal that never ran never hides an older dead replace under it (E1b-1 review P1)', async () => {
    const { root, provider, table } = await mountBound();
    await deadReplaceUnder(root, provider, table);
    /* The kill left the target empty (Firefox, E0 item 1n). */
    const project = await root.getDirectoryHandle('proj');
    await write(await project.getDirectoryHandle('d'), 'doc.bin', new Uint8Array(0));
    /* Another realm marked `rmdir -r proj/d` and died before it removed anything. */
    const id = await rootIdOf(provider);
    await table.mark({
      realm: 'dead-rmdir',
      requests: [{ root: id, paths: [], prefixes: ['proj/d'] }],
      origin: 'edit',
    });
    await ownerDirectory(root, 'dead-rmdir', true);

    await recoverOwner(provider, 'dead-rmdir', new Set());
    const { provider: later } = await mountBound({ root, table, locks: realLocks });
    /* The start's sweep recovers both dead owners at once: the prefix mark, left open, holds `proj/d`'s token, so the
     * replace may wait for the next reader, its sibling kept meanwhile. That reader recovers it. */
    await recoverOwner(later, 'dead-realm', new Set(['sibling']));

    expect(await recoveredOrKept(root, table, id)).toBe(true);
    expect(await table.row(id, 'proj/d')).toBeUndefined();
    expect(await table.marks(id)).toEqual(
      expect.arrayContaining([expect.objectContaining({ realm: 'dead-rmdir', prefixes: ['proj/d'] })]),
    );
  });

  it('a mkdir of the directory over an older dead replace never hides it (E1b-1 review P1)', async () => {
    const { root, provider, table } = await mountBound();
    await deadReplaceUnder(root, provider, table);
    const project = await root.getDirectoryHandle('proj');
    await write(await project.getDirectoryHandle('d'), 'doc.bin', new Uint8Array(0));
    const id = await rootIdOf(provider);

    await scopedBatch(provider, [{ op: 'mkdir', path: 'proj/d', recursive: true }]);
    await mountBound({ root, table, locks: realLocks });

    expect(await recoveredOrKept(root, table, id)).toBe(true);
  });

  it('records no removal of a prefix whose entry did not apply, keeping it in the mark (E1b-1 review P1)', async () => {
    const { provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/d/doc.bin', before);
    const id = await rootIdOf(provider);
    const entries = [{ op: 'delete', path: 'proj/d', kind: 'dir', recursive: true }] as const;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await withWriteScope(provider, batchWriteScope([...entries]), async () =>
      noteUnsettledEntries(provider, [...entries], [{ outcome: 'uncertain', error: new Error('lost') }]),
    );

    expect(await table.row(id, 'proj/d')).toBeUndefined();
    expect(await table.row(id, 'proj/d/doc.bin')).toMatchObject({ size: before.byteLength });
    expect(await table.marks(id)).toEqual([expect.objectContaining({ prefixes: ['proj/d'] })]);
  });

  it('never brings back a moved-away file: an older dead replace under a prefix whose own move debt cleared over a later write (E1b-1 review S1)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/a/y.bin', before);
    /* A Firefox realm died inside its replace of a/y.bin: target emptied, the whole new version in its sibling. */
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);
    await deadMark(table, provider, { path: 'proj/a/y.bin', note: await replaceNote(grown) });
    const project = await root.getDirectoryHandle('proj');
    await write(await project.getDirectoryHandle('a'), 'y.bin', new Uint8Array(0));
    /* This realm moves a to b; the move resolves but its record fails: a resolved debt. */
    vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await withWriteScope(provider, batchWriteScope([{ op: 'move', from: 'proj/a', to: 'proj/b' }]), async () =>
      provider.rename('proj/a', 'proj/b'),
    );
    /* The next save makes a again; its record commits and clears the move's debt. */
    await scopedWrite(provider, 'proj/a/x.bin', before);

    await mountBound({ root, table, locks: realLocks });

    expect(await read(await project.getDirectoryHandle('a'), 'y.bin')).toBeUndefined();
  });

  it('records a dead realm’s finished delete as a removal at the next start, never flagged (E1b-1)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', new Uint8Array(0));
    await scopedWrite(provider, 'proj/kept.bin', before);
    const id = await rootIdOf(provider);
    await table.mark({
      realm: 'dead-realm',
      requests: [
        {
          root: id,
          paths: ['proj/doc.bin', 'proj/kept.bin'],
          prefixes: [],
          operations: { 'proj/doc.bin': 'delete', 'proj/kept.bin': 'delete' },
        },
      ],
      origin: 'edit',
    });
    /* It removed one file and died before it removed the other. */
    const project = await root.getDirectoryHandle('proj');
    await project.removeEntry('doc.bin');
    await ownerDirectory(root, 'dead-realm', true);

    await mountBound({ root, table, locks: realLocks });

    const removed = await table.row(id, 'proj/doc.bin');
    expect(removed).toEqual(expect.objectContaining({ size: -1 }));
    expect(removed?.flag).toBeUndefined();
    const kept = await table.row(id, 'proj/kept.bin');
    expect(kept).toEqual(expect.objectContaining({ size: before.byteLength }));
    expect(kept?.flag).toBeUndefined();
    expect(await table.marks(id)).toEqual([]);
  });

  it('flags a dead realm’s unnoted write that left a recorded empty file absent (2)', async () => {
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', new Uint8Array(0));
    const id = await deadMark(table, provider, {});
    const project = await root.getDirectoryHandle('proj');
    await project.removeEntry('doc.bin');
    await ownerDirectory(root, 'dead-realm', true);

    await mountBound({ root, table, locks: realLocks });

    expect(await table.rows(id)).toEqual([
      expect.objectContaining({ path: 'proj/doc.bin', flag: { reason: 'possibly-incomplete' } }),
    ]);
  });

  it('completes a replace and tells every listener though one throws (4)', async () => {
    const { root, provider, table } = await mountBound();
    await write(await root.getDirectoryHandle('proj', { create: true }), 'doc.bin', new Uint8Array(0));
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);
    await deadMark(table, provider, { note: await replaceNote(grown) });
    const told: unknown[] = [];
    provider.observeRecovery(() => {
      throw new Error('a listener that throws');
    });
    provider.observeRecovery((facts) => told.push(...facts));

    await expect(
      provider.completeReplaceFromSibling({
        owner: 'dead-realm',
        stagedName: 'sibling',
        path: 'proj/doc.bin',
        size: grown.byteLength,
        sha256: await sha256Bytes(grown),
      }),
    ).resolves.toBe('completed');
    expect(told).toEqual([{ kind: 'modified', path: 'proj/doc.bin', entry: 'file' }]);
  });
});

describe('reviewer red tests (E1a-R3 fix round 4)', () => {
  const emptied = engines.find(({ killInMove }) => killInMove === 'empty')!;

  it('never removes a flagged kept copy when an earlier clearDebts read its flags before the flag landed', async () => {
    const { root, provider, table } = await mountBound({ locks: realLocks });
    await scopedWrite(provider, 'proj/doc.bin', before);
    const id = await rootIdOf(provider);
    /* W1: doc's move fails part way and keeps its copy; its settle waits for the token. */
    injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), { kill: false, engine: emptied });
    const release = await holdToken('proj/doc.bin');
    await expect(scopedWrite(provider, 'proj/doc.bin', grown)).rejects.toMatchObject({ code: 'EIO' });
    vi.restoreAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    /* The kept copy is found short, so the waiting pass will flag doc and keep it. */
    const owner = await ownerDirectory(root, realmOwnerId);
    const stagedFiles = await staged(root);
    const [name] = stagedFiles.keys();
    await write(owner, name!, fill(100, 2));
    /* D: a later write of this realm whose record fails, a newer debt than W1's. */
    vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
    await scopedWrite(provider, 'proj/d.bin', fill(10, 7));

    /* W3: a record that commits reads the realm's flags, then clears its debts newest first: D, then W1's. */
    const gate = Promise.withResolvers<void>();
    const stalled = Promise.withResolvers<void>();
    let armed = false;
    let armedOnce = false;
    const realKeptBy = table.keptBy.bind(table);
    vi.spyOn(table, 'keptBy').mockImplementation(async (realm) => {
      const rows = await realKeptBy(realm);
      if (!armedOnce) {
        armedOnce = true;
        armed = true;
      }
      return rows;
    });
    const realMarks = table.marks.bind(table);
    vi.spyOn(table, 'marks').mockImplementation(async (rootId) => {
      if (armed) {
        armed = false;
        stalled.resolve();
        await gate.promise;
      }
      return realMarks(rootId);
    });
    const w3 = scopedWrite(provider, 'proj/w3.bin', fill(10, 8));
    await stalled.promise;

    /* W1's waiting pass runs now: doc flagged, its copy kept. */
    release();
    await vi.waitFor(async () => {
      const row = await table.row(id, 'proj/doc.bin');
      expect(row?.flag).toEqual({ reason: 'possibly-incomplete', owner: realmOwnerId, staged: name });
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    gate.resolve();
    await w3;

    /* The flag still names the copy, so the copy must still be there. */
    expect(await table.row(id, 'proj/doc.bin')).toEqual(
      expect.objectContaining({ flag: { reason: 'possibly-incomplete', owner: realmOwnerId, staged: name } }),
    );
    expect(await read(owner, name!)).toEqual(fill(100, 2));
  });
  it('never removes a copy another pass flagged in a mark still owed, after its reader was made (round 4)', async () => {
    const { root, provider, table } = await mountBound({ locks: realLocks });
    await scopedWrite(provider, 'proj/doc.bin', before);
    await scopedWrite(provider, 'proj/q.bin', before);
    const id = await rootIdOf(provider);
    const project = await root.getDirectoryHandle('proj');
    /* W1 writes two paths: q lands staged and noted, then doc's move fails part way and keeps its copy. */
    const releaseDocument = await holdToken('proj/doc.bin');
    const releaseQ = await holdToken('proj/q.bin');
    await expect(
      withWriteScope(provider, { paths: ['proj/doc.bin', 'proj/q.bin'] }, async () => {
        await provider.writeFile('proj/q.bin', shrunk);
        injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), {
          kill: false,
          engine: emptied,
        });
        await provider.writeFile('proj/doc.bin', grown);
      }),
    ).rejects.toMatchObject({ code: 'EIO' });
    vi.restoreAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    /* The doc copy is found short (flagged, kept); q holds neither version (undecided), so W1's mark stays owed. */
    const owner = await ownerDirectory(root, realmOwnerId);
    const stagedFiles = await staged(root);
    const documentCopy = [...stagedFiles.keys()][0]!;
    await write(owner, documentCopy, fill(100, 2));
    await write(project, 'q.bin', fill(3000, 5));
    /* D: a later write of this realm whose record fails, a newer debt than W1's. */
    vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
    await scopedWrite(provider, 'proj/d.bin', fill(10, 7));

    /* W3: a record that commits makes its reader, then stalls in D's recovery. */
    const gate = Promise.withResolvers<void>();
    const stalled = Promise.withResolvers<void>();
    let armed = false;
    let armedOnce = false;
    const realKeptBy = table.keptBy.bind(table);
    vi.spyOn(table, 'keptBy').mockImplementation(async (realm) => {
      const rows = await realKeptBy(realm);
      if (!armedOnce) {
        armedOnce = true;
        armed = true;
      }
      return rows;
    });
    const realMarks = table.marks.bind(table);
    vi.spyOn(table, 'marks').mockImplementation(async (rootId) => {
      if (armed) {
        armed = false;
        stalled.resolve();
        await gate.promise;
      }
      return realMarks(rootId);
    });
    const w3 = scopedWrite(provider, 'proj/w3.bin', fill(10, 8));
    await stalled.promise;

    /* W1's waiting pass runs now: doc flagged and its copy kept; q undecided, so the mark stays owed. */
    releaseDocument();
    releaseQ();
    await vi.waitFor(async () => {
      const row = await table.row(id, 'proj/doc.bin');
      expect(row?.flag).toEqual({ reason: 'possibly-incomplete', owner: realmOwnerId, staged: documentCopy });
    });
    /* With q back to its noted bytes, W3's clearDebts settles the rest of W1's mark. */
    await write(project, 'q.bin', shrunk);
    gate.resolve();
    await w3;

    expect(await table.row(id, 'proj/doc.bin')).toEqual(
      expect.objectContaining({ flag: { reason: 'possibly-incomplete', owner: realmOwnerId, staged: documentCopy } }),
    );
    expect(await read(owner, documentCopy)).toEqual(fill(100, 2));
  });
  it.each(['its record fails', 'its write then throws'] as const)(
    'completes an uncertain large batch replace with a kept copy once its token frees, when %s (round 4)',
    async (then) => {
      const { root, provider, table } = await mountBound({ locks: realLocks });
      const larger = fill(opfsLargeWriteBytes + 1, 1);
      await scopedWrite(provider, 'proj/big.bin', larger);
      const entries = [{ op: 'write', path: 'proj/big.bin', data: large }] as const;
      injectAtStaged('move', () => new DOMException('move failed', 'NotReadableError'), {
        kill: false,
        engine: emptied,
      });
      const release = await holdToken('proj/big.bin');
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      if (then === 'its record fails') {
        vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
      }

      const applying = withWriteScope(provider, batchWriteScope([...entries]), async () => {
        const receipts = noteUnsettledEntries(provider, [...entries], await provider.applyBatch([...entries]));
        if (then === 'its write then throws') {
          throw new Error('a later step of the write failed');
        }
        return receipts;
      });
      await (then === 'its write then throws' ? expect(applying).rejects.toThrow('a later step') : applying);
      vi.mocked(directoryProto.getFileHandle).mockRestore();
      vi.mocked(directoryProto.removeEntry).mockRestore();
      expect(await read(await root.getDirectoryHandle('proj'), 'big.bin')).toEqual(new Uint8Array(0));

      release();
      await vi.waitFor(async () => {
        expect(equal(await read(await root.getDirectoryHandle('proj'), 'big.bin'), large)).toBe(true);
      });
    },
  );
});

describe('reviewer red tests (E1a-R3 fix round 5)', () => {
  it('two sweeps of one dead owner never name a copy the other flagged and kept as removable', async () => {
    const { root, provider, table } = await mountBound();
    await write(await root.getDirectoryHandle('proj', { create: true }), 'doc.bin', new Uint8Array(0));
    /* The dead writer's copy is short: recovery flags doc and keeps the copy. */
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', fill(100, 2));
    const id = await deadMark(table, provider, { note: await replaceNote(grown) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    /* Sweep A (one tab) reads the owner's flags, then is overtaken by sweep B (another tab). */
    const gate = Promise.withResolvers<void>();
    const stalled = Promise.withResolvers<void>();
    let first = true;
    const realKeptBy = table.keptBy.bind(table);
    vi.spyOn(table, 'keptBy').mockImplementation(async (owner) => {
      const rows = await realKeptBy(owner);
      if (first) {
        first = false;
        stalled.resolve();
        await gate.promise;
      }
      return rows;
    });
    const sweepA = recoverOwner(provider, 'dead-realm', new Set(['sibling']));
    await stalled.promise;
    const sweepB = await recoverOwner(provider, 'dead-realm', new Set(['sibling']));
    expect(sweepB?.removable).toEqual([]);
    const row = await table.row(id, 'proj/doc.bin');
    expect(row?.flag).toEqual({
      reason: 'possibly-incomplete',
      owner: 'dead-realm',
      staged: 'sibling',
    });
    gate.resolve();

    /* The flag names the copy: neither sweep may remove it. */
    const sweptA = await sweepA;
    expect(sweptA?.removable).toEqual([]);
  });
});

describe('a streamed write whose move fails part way (E1a-F2)', () => {
  const failing = engines.filter(({ killInMove }) => killInMove !== 'atomic');
  const moveFailed = (): Error => new DOMException('move failed', 'NotReadableError');

  const streamOf = (bytes: Uint8Array<ArrayBuffer>): ReadableStream<Uint8Array<ArrayBuffer>> =>
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });

  /** A scoped stream over `path`, as a versioned write through the seam makes it. */
  const scopedStream = async (provider: OPFSProvider, path: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> =>
    withWriteScope(provider, { paths: [path] }, async () => provider.writeFileStream(path, streamOf(bytes)));

  describe.each(failing)('$name', (engine) => {
    /* The production caller, storeLfsObjectBytes (revisions), streams a download to a fresh `.partial` under
     * `.git/lfs/objects` and unlinks it on any error: the staged copy must not outlive it, named by nothing. */
    it('removes its staged copy when it streamed to a path that did not exist, as an LFS download does', async () => {
      const { root, provider, table } = await mountBound();
      await scopedWrite(provider, 'proj/seed.bin', before);
      const id = await rootIdOf(provider);
      await provider.mkdir('proj/.git/lfs/objects/ab/cd', { recursive: true });
      const partial = 'proj/.git/lfs/objects/ab/cd/abcd.1234.partial';
      injectAtStaged('move', moveFailed, { kill: false, engine });

      await expect(provider.writeFileStream(partial, streamOf(large))).rejects.toThrow();
      vi.restoreAllMocks();
      /* The caller's cleanup, as storeLfsObjectBytes does. */
      await provider.unlink(partial).catch(() => undefined);
      await scopedWrite(provider, 'proj/other.bin', fill(10, 4));

      expect(await table.marks(id)).toEqual([]);
      expect(await table.row(id, partial)).toBeUndefined();
      expect(await stagedCount(root)).toBe(0);
    });

    /* Nothing holds the path's token across writeFileStream's existence check and its move: another writer creates the
     * target while the stream is read. The move empties or removes that file and fails; the staged copy must not be
     * removed as a created target's would be, or neither writer's bytes survive anywhere. */
    it('keeps a whole copy when another writer created the target after the existence check', async () => {
      const { root, provider, table } = await mountBound();
      await scopedWrite(provider, 'proj/seed.bin', before);
      const id = await rootIdOf(provider);
      injectAtStaged('move', moveFailed, { kill: false, engine });
      let raced = false;
      const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
        async pull(controller) {
          if (!raced) {
            raced = true;
            /* Another writer, acknowledged and recorded, creates the path while this stream stages. */
            await scopedWrite(provider, 'proj/race.bin', before);
            controller.enqueue(grown);
            return;
          }
          controller.close();
        },
      });

      await expect(provider.writeFileStream('proj/race.bin', source)).rejects.toThrow();
      vi.restoreAllMocks();

      const target = await read(await root.getDirectoryHandle('proj'), 'race.bin');
      const copies = await staged(root);
      const row = await table.row(id, 'proj/race.bin');
      const whole =
        (target !== undefined && (equal(target, before) || equal(target, grown))) ||
        [...copies.values()].some((copy) => equal(copy, grown));
      /* Either a whole version survives, or the path is at least flagged rather than recorded as `before`. */
      expect(whole || row?.flag !== undefined).toBe(true);
    });

    it('to a new file under a write scope, removes its staged copy and never records an empty target unflagged', async () => {
      const { root, provider, table } = await mountBound();
      await scopedWrite(provider, 'proj/seed.bin', before);
      const id = await rootIdOf(provider);
      injectAtStaged('move', moveFailed, { kill: false, engine });

      await expect(scopedStream(provider, 'proj/new.bin', grown)).rejects.toThrow();
      vi.restoreAllMocks();
      await scopedWrite(provider, 'proj/other.bin', fill(10, 4));

      expect(await stagedCount(root)).toBe(0);
      const target = await read(await root.getDirectoryHandle('proj'), 'new.bin');
      const row = await table.row(id, 'proj/new.bin');
      if (target === undefined) {
        /* Absent, as it was before the write: no old version was lost. */
        expect(row === undefined || row.size === -1).toBe(true);
      } else {
        /* Left empty by the move: flagged, never recorded as an empty file. */
        expect(row?.flag?.reason).toBe('possibly-incomplete');
      }
      expect(await table.marks(id)).toEqual([]);
    });

    it('over an existing file under a write scope, completes the replace from its kept copy as the write settles', async () => {
      const { root, provider, table } = await mountBound();
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      injectAtStaged('move', moveFailed, { kill: false, engine });

      await expect(scopedStream(provider, 'proj/doc.bin', grown)).rejects.toMatchObject({
        code: 'EIO',
        stagedKept: true,
      });
      vi.restoreAllMocks();

      /* The note named the kept copy, so the settling write completed from it rather than flag the path unnamed. */
      expect(equal(await read(await root.getDirectoryHandle('proj'), 'doc.bin'), grown)).toBe(true);
      const row = await table.row(id, 'proj/doc.bin');
      expect(row).toEqual(expect.objectContaining({ size: grown.byteLength }));
      expect(row?.flag).toBeUndefined();
      expect(await table.marks(id)).toEqual([]);
      expect(await stagedCount(root)).toBe(0);
    });

    it('over an existing file, recovered by a later reader, ends whole or flagged with its copy kept, never empty', async () => {
      const { root, provider, table } = await mountBound({ locks: realLocks });
      await scopedWrite(provider, 'proj/doc.bin', before);
      const id = await rootIdOf(provider);
      injectAtStaged('move', moveFailed, { kill: false, engine });
      /* The writer's lock set, as the mutation pipeline holds it around the write. */
      const release = await holdToken('proj/doc.bin');

      await expect(scopedStream(provider, 'proj/doc.bin', grown)).rejects.toMatchObject({ code: 'EIO' });
      vi.restoreAllMocks();
      const project = await root.getDirectoryHandle('proj');

      /* While the writer holds its token, the mark stays open, its note naming the kept copy, its length and digest. */
      const copies = await staged(root);
      const [copy] = [...copies.entries()];
      expect(equal(copy?.[1], grown)).toBe(true);
      const [mark] = await table.marks(id);
      expect(mark?.notes?.['proj/doc.bin']).toEqual(expect.objectContaining(await replaceNote(grown, copy![0])));

      /* Once the writer releases its lock set, the debt is recovered as a reader would. */
      release();
      await vi.waitFor(async () => {
        expect(await table.marks(id)).toEqual([]);
      });
      const target = await read(project, 'doc.bin');
      const row = await table.row(id, 'proj/doc.bin');
      const remaining = await staged(root);
      const kept = [...remaining.entries()];
      if (equal(target, grown)) {
        expect(row).toEqual(expect.objectContaining({ size: grown.byteLength }));
        expect(row?.flag).toBeUndefined();
        expect(kept).toEqual([]);
      } else {
        /* Never empty or absent and unflagged: flagged, naming the copy that holds the only whole version. */
        expect(kept).toHaveLength(1);
        expect(equal(kept[0]![1], grown)).toBe(true);
        expect(row?.flag).toEqual({ reason: 'possibly-incomplete', owner: realmOwnerId, staged: kept[0]![0] });
      }
    });
  });

  it('reads its staged copy back for a note only when a mark names an existing path, so other writes pay nothing', async () => {
    const { provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/doc.bin', before);
    await provider.mkdir('proj/.git', { recursive: true });
    await provider.writeFile('proj/.git/index', before);
    /* The note's read-back opens the staged file by name in the realm's staging directory, without creating it. */
    const readBack = vi.spyOn(directoryProto, 'getFileHandle');
    const readsBack = (): number =>
      readBack.mock.calls.filter((call, index) => {
        const directory = readBack.mock.contexts[index] as Directory;
        return directory.name === realmOwnerId && (call[1] as { create?: boolean } | undefined)?.create !== true;
      }).length;

    const noted = vi.spyOn(table, 'note');

    await provider.writeFileStream('proj/.git/index', streamOf(grown));
    expect(readsBack()).toBe(0);

    /* A new file has no old version to lose: even under a mark, it builds no note and reads nothing back. */
    await scopedStream(provider, 'proj/fresh.bin', grown);
    expect(readsBack()).toBe(0);
    expect(noted).not.toHaveBeenCalled();

    await scopedStream(provider, 'proj/doc.bin', grown);
    expect(readsBack()).toBe(1);
    expect(noted).toHaveBeenCalledTimes(1);
  });

  it('keeps and counts a dead realm’s unnamed staged copy at each start, never removing it', async () => {
    const counter = (name: 'fs.staging.kept' | 'fs.staging.keptBytes'): number =>
      workerTimings.summarize(0).counters[name]?.total ?? 0;
    const { root, provider, table } = await mountBound();
    await scopedWrite(provider, 'proj/seed.bin', before);
    /* What a dead realm's failed stream left before E1a-F2: an unnamed file in its staging directory. */
    await write(await ownerDirectory(root, 'dead-realm', true), 'unnamed-stream-copy', large);
    const kept = counter('fs.staging.kept');
    const keptBytes = counter('fs.staging.keptBytes');

    await mountBound({ root, table, locks: realLocks });
    await mountBound({ root, table, locks: realLocks });

    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'unnamed-stream-copy'), large)).toBe(true);
    expect(counter('fs.staging.kept') - kept).toBe(2);
    expect(counter('fs.staging.keptBytes') - keptBytes).toBe(2 * large.byteLength);
  });
});
