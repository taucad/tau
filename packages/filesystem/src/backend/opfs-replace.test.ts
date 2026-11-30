import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Bytes } from '@taucad/utils/hash';
import { OPFSProvider, opfsLargeWriteBytes } from '#backend/opfs-provider.js';
import { realmOwnerId } from '#backend/uncommitted-changesets.js';
import { createMockRootHandle } from '#testing/mock-handle-factory.js';
import { withWriteScope } from '#write-seam.js';
import { workerTimings } from '#worker-timings.js';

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
  at: Step,
  failure: () => Error,
  options: Readonly<{ kill: boolean; engine?: Engine }>,
): { fired: () => boolean } => {
  let fired = false;
  /* Undoes what the staged file was given since its last flush; set once its sync handle opens. */
  let loseUnflushed = (): void => undefined;
  const fire = (): never => {
    fired = true;
    if (options.kill) {
      loseUnflushed();
    }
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
  return { fired: () => fired };
};

const equal = (left: Uint8Array<ArrayBuffer> | undefined, right: Uint8Array<ArrayBuffer>): boolean =>
  left !== undefined && left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

afterEach(() => {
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
        await expect(
          provider.completeReplaceFromSibling({
            owner: realmOwnerId,
            stagedName: stagedName!,
            path: 'doc.bin',
            size: next.byteLength,
            sha256: await sha256Bytes(next),
          }),
        ).resolves.toBe('completed');
        expect(equal(await read(root, 'doc.bin'), next)).toBe(true);
        expect(await stagedCount(root)).toBe(0);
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

  const check = async (provider: OPFSProvider, bytes: Uint8Array<ArrayBuffer>, size = bytes.byteLength) =>
    provider.completeReplaceFromSibling({
      owner: 'dead-realm',
      stagedName: 'sibling',
      path: 'doc.bin',
      size,
      sha256: await sha256Bytes(bytes),
    });

  it('keeps a short sibling and leaves the target as it is', async () => {
    const { root, provider } = await mount();
    await write(root, 'doc.bin', new Uint8Array(0));
    await leaveSibling(root, fill(100, 2));

    await expect(check(provider, grown)).resolves.toBe('mismatch');

    expect(await read(root, 'doc.bin')).toEqual(new Uint8Array(0));
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), fill(100, 2))).toBe(true);
  });

  it('keeps a sibling whose digest differs from the mark’s', async () => {
    const { root, provider } = await mount();
    await leaveSibling(root, fill(grown.byteLength, 9));

    await expect(check(provider, grown)).resolves.toBe('mismatch');

    expect(await read(root, 'doc.bin')).toBeUndefined();
  });

  it('keeps a target a newer write filled, and its sibling (D3)', async () => {
    const { root, provider } = await mount();
    await write(root, 'doc.bin', new Uint8Array(0));
    await leaveSibling(root, grown);
    const newer = fill(2000, 7);
    await provider.writeFile('doc.bin', newer);

    await expect(check(provider, grown)).resolves.toBe('target-written');

    expect(equal(await read(root, 'doc.bin'), newer)).toBe(true);
    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });

  it('answers parent-gone, and makes no parent, when the target’s directory was removed', async () => {
    const { root, provider } = await mount();
    await leaveSibling(root, grown);

    await expect(
      provider.completeReplaceFromSibling({
        owner: 'dead-realm',
        stagedName: 'sibling',
        path: 'gone/doc.bin',
        size: grown.byteLength,
        sha256: await sha256Bytes(grown),
      }),
    ).resolves.toBe('parent-gone');

    await expect(root.getDirectoryHandle('gone')).rejects.toThrow();
  });

  it('answers unsupported on an engine without move, the sibling kept', async () => {
    const root = createMockRootHandle();
    vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn().mockResolvedValue(root) } });
    const provider = new OPFSProvider({ uncommitted: false });
    await provider.initialize();
    await leaveSibling(root, grown);

    await expect(check(provider, grown)).resolves.toBe('unsupported');

    expect(equal(await read(await ownerDirectory(root, 'dead-realm'), 'sibling'), grown)).toBe(true);
  });

  it('answers absent when no sibling is left', async () => {
    const { provider } = await mount();

    await expect(check(provider, grown)).resolves.toBe('absent');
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

  it('keeps a dead realm’s staged sibling, so a Firefox replace killed inside move is completed after it (D1)', async () => {
    const root = createMockRootHandle({ nativeMove: true });
    await write(root, 'doc.bin', new Uint8Array(0));
    await write(await ownerDirectory(root, 'dead-realm', true), 'sibling', grown);

    const provider = await mountSweeping(root);

    await expect(
      provider.completeReplaceFromSibling({
        owner: 'dead-realm',
        stagedName: 'sibling',
        path: 'doc.bin',
        size: grown.byteLength,
        sha256: await sha256Bytes(grown),
      }),
    ).resolves.toBe('completed');
    expect(equal(await read(root, 'doc.bin'), grown)).toBe(true);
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

  it('removes a dead realm’s empty staging directory', async () => {
    const root = createMockRootHandle({ nativeMove: true });
    await ownerDirectory(root, 'dead-realm', true);

    await mountSweeping(root);

    await expect(ownerDirectory(root, 'dead-realm')).rejects.toThrow();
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
