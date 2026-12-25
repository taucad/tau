import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FileSystemAccessProvider } from '#backend/fs-access-provider.js';
import { OPFSProvider } from '#backend/opfs-provider.js';
import { createMockRootHandle } from '#testing/mock-handle-factory.js';
import { changesetIdSchema } from '#backend/changeset-id.js';
import type { UncommittedChangesetStore, UncommittedRecord } from '#backend/uncommitted-changesets.js';

describe('FileSystemAccessProvider', () => {
  let provider: FileSystemAccessProvider;
  let rootHandle: ReturnType<typeof createMockRootHandle>;

  beforeEach(() => {
    rootHandle = createMockRootHandle();
    provider = new FileSystemAccessProvider(rootHandle as unknown as FileSystemDirectoryHandle);
  });

  // ---------------------------------------------------------------------------
  // provider metadata
  // ---------------------------------------------------------------------------

  describe('provider metadata', () => {
    it('should have id "webaccess"', () => {
      expect(provider.id).toBe('webaccess');
    });

    it('should report persistent, writable, non-quotaBased capabilities', () => {
      expect(provider.capabilities).toEqual({
        persistent: true,
        writable: true,
        quotaBased: false,
        durability: 'stream-append',
        trustworthyMtime: true,
        externallyEdited: true,
        streamsWrites: true,
      });
    });
  });

  // ---------------------------------------------------------------------------
  // writeFile + readFile round-trip
  // ---------------------------------------------------------------------------

  describe('writeFile + readFile round-trip', () => {
    it('should round-trip a string via utf8 encoding', async () => {
      await provider.writeFile('hello.txt', 'world');
      const content = await provider.readFile('hello.txt', 'utf8');
      expect(content).toBe('world');
    });

    it('should round-trip binary data', async () => {
      const data = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
      await provider.writeFile('bin.dat', data);
      const result = await provider.readFile('bin.dat');
      expect(new Uint8Array(result)).toEqual(data);
    });

    it('should overwrite existing file content', async () => {
      await provider.writeFile('file.txt', 'first');
      await provider.writeFile('file.txt', 'second');
      const content = await provider.readFile('file.txt', 'utf8');
      expect(content).toBe('second');
    });

    it('should handle empty string writes', async () => {
      await provider.writeFile('empty.txt', '');
      const content = await provider.readFile('empty.txt', 'utf8');
      expect(content).toBe('');
    });

    it('should auto-create parent directories for nested paths', async () => {
      await provider.writeFile('a/b/c/file.txt', 'nested');
      const result = await provider.readFile('a/b/c/file.txt', 'utf8');
      expect(result).toBe('nested');
    });
  });

  describe('appendFile', () => {
    it('proves exclusive mode before using positional append and caches the result', async () => {
      const acquired: string[] = [];
      rootHandle = createMockRootHandle({ onAcquireWriteApi: (api) => acquired.push(api) });
      provider = new FileSystemAccessProvider(rootHandle as unknown as FileSystemDirectoryHandle);
      await provider.writeFile('events.log', 'head');
      acquired.length = 0;

      await provider.appendFile('events.log', '-one');
      expect(acquired).toEqual(['writable', 'writable']);
      acquired.length = 0;
      await provider.appendFile('events.log', '-two');

      expect(acquired).toEqual(['writable']);
      await expect(provider.readFile('events.log', 'utf8')).resolves.toBe('head-one-two');
    });

    it('falls back to the base rewrite when an older browser ignores exclusive mode', async () => {
      const acquired: string[] = [];
      rootHandle = createMockRootHandle({
        exclusiveWritable: false,
        onAcquireWriteApi: (api) => acquired.push(api),
      });
      provider = new FileSystemAccessProvider(rootHandle as unknown as FileSystemDirectoryHandle);
      await provider.writeFile('events.log', 'head');
      acquired.length = 0;

      await provider.appendFile('events.log', '-tail');

      expect(acquired).toEqual(['writable', 'writable', 'writable']);
      await expect(provider.readFile('events.log', 'utf8')).resolves.toBe('head-tail');
    });
  });

  // ---------------------------------------------------------------------------
  // readFile errors
  // ---------------------------------------------------------------------------

  describe('readFile errors', () => {
    it('should throw ENOENT for non-existent file', async () => {
      await expect(provider.readFile('missing.txt')).rejects.toThrow('ENOENT');
    });

    it('should throw ENOENT for non-existent file with encoding', async () => {
      await expect(provider.readFile('missing.txt', 'utf8')).rejects.toThrow('ENOENT');
    });

    /** A snapshot a concurrent writable's commit invalidated: Chromium rejects reading it `NotFoundError`. */
    const invalidatedSnapshot = (): File =>
      ({
        arrayBuffer: async () => {
          throw new DOMException('A requested file or directory could not be found.', 'NotFoundError');
        },
      }) as unknown as File;

    /** The prototype every mock file handle shares. */
    const snapshotSource = async (): Promise<{ getFile(): Promise<File> }> =>
      Object.getPrototypeOf(await createMockRootHandle().getFileHandle('probe', { create: true })) as {
        getFile(): Promise<File>;
      };

    it('should read a new snapshot when a concurrent write invalidated the one it took', async () => {
      await provider.writeFile('log.jsonl', 'row\n');
      const snapshots = vi.spyOn(await snapshotSource(), 'getFile').mockResolvedValueOnce(invalidatedSnapshot());
      try {
        await expect(provider.readFile('log.jsonl', 'utf8')).resolves.toBe('row\n');
        expect(snapshots).toHaveBeenCalledTimes(2);
      } finally {
        snapshots.mockRestore();
      }
    });

    it('should throw ENOENT when the file went away after its snapshot was invalidated', async () => {
      await provider.writeFile('log.jsonl', 'row\n');
      const snapshots = vi.spyOn(await snapshotSource(), 'getFile').mockImplementationOnce(async () => {
        await rootHandle.removeEntry('log.jsonl');
        return invalidatedSnapshot();
      });
      try {
        await expect(provider.readFile('log.jsonl')).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        snapshots.mockRestore();
      }
    });

    it('should not read past a bounded number of invalidated snapshots', async () => {
      await provider.writeFile('log.jsonl', 'row\n');
      const snapshots = vi.spyOn(await snapshotSource(), 'getFile').mockResolvedValue(invalidatedSnapshot());
      try {
        await expect(provider.readFile('log.jsonl')).rejects.toMatchObject({ name: 'NotFoundError' });
        expect(snapshots).toHaveBeenCalledTimes(3);
      } finally {
        snapshots.mockRestore();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // readdir
  // ---------------------------------------------------------------------------

  describe('readdir', () => {
    it('should list files in root directory', async () => {
      await provider.writeFile('a.txt', 'a');
      await provider.writeFile('b.txt', 'b');
      const entries = await provider.readdir('');
      expect(entries.sort()).toEqual(['a.txt', 'b.txt']);
    });

    it('should list files in a subdirectory', async () => {
      await provider.mkdir('sub');
      await provider.writeFile('sub/x.txt', 'x');
      await provider.writeFile('sub/y.txt', 'y');
      const entries = await provider.readdir('sub');
      expect(entries.sort()).toEqual(['x.txt', 'y.txt']);
    });

    it('should return empty array for empty directory', async () => {
      await provider.mkdir('empty');
      const entries = await provider.readdir('empty');
      expect(entries).toEqual([]);
    });

    it('should throw for non-existent directory', async () => {
      await expect(provider.readdir('nonexistent')).rejects.toThrow('ENOENT');
    });

    it('should exclude Chromium swap entries without hiding near-miss user files', async () => {
      await provider.writeFile('main.ts.crswap', 'swap');
      await provider.writeFile('main.ts.1.crswap', 'swap collision');
      await provider.writeFile('notes.crswap.txt', 'user content');
      await provider.writeFile('.DS_Store', 'real host metadata');
      await provider.writeFile('main.ts', 'source');

      await expect(provider.readdir('')).resolves.toEqual(['notes.crswap.txt', '.DS_Store', 'main.ts']);
      await expect(provider.readdirWithStats('')).resolves.toEqual([
        expect.objectContaining({ name: 'notes.crswap.txt', type: 'file' }),
        expect.objectContaining({ name: '.DS_Store', type: 'file' }),
        expect.objectContaining({ name: 'main.ts', type: 'file' }),
      ]);
      await expect(provider.readFile('main.ts.crswap', 'utf8')).resolves.toBe('swap');
      await expect(provider.readFile('.DS_Store', 'utf8')).resolves.toBe('real host metadata');
    });
  });

  // ---------------------------------------------------------------------------
  // stat
  // ---------------------------------------------------------------------------

  describe('stat', () => {
    it('should return correct stats for a file', async () => {
      await provider.writeFile('sized.txt', 'hello');
      const stats = await provider.stat('sized.txt');
      expect(stats.size).toBe(5);
      expect(stats.type).toBe('file');
    });

    it('should return correct stats for a directory', async () => {
      await provider.mkdir('dir');
      const stats = await provider.stat('dir');
      expect(stats.type).toBe('dir');
    });

    it('should return correct stats for root', async () => {
      const stats = await provider.stat('');
      expect(stats.type).toBe('dir');
    });

    it('should throw for non-existent path', async () => {
      await expect(provider.stat('nope')).rejects.toThrow('ENOENT');
    });
  });

  describe('stat file handle reuse', () => {
    it('answers a stat after a listing from the listed handle, with current metadata', async () => {
      await provider.writeFile('dir/a.txt', 'alpha');
      await provider.refresh();
      await provider.readdirWithStats('');
      await provider.readdirWithStats('dir');
      const directory = await rootHandle.getDirectoryHandle('dir');
      const lookups = vi.spyOn(directory, 'getFileHandle');
      const reads = vi.spyOn(Blob.prototype, 'arrayBuffer');
      try {
        await expect(provider.stat('dir/a.txt')).resolves.toMatchObject({ type: 'file', size: 5 });
        expect(lookups).not.toHaveBeenCalled();
        expect(reads).not.toHaveBeenCalled();
      } finally {
        reads.mockRestore();
      }

      /* A rewrite keeps the file: the kept handle answers its new metadata. */
      await provider.writeFile('dir/a.txt', 'alphabet');
      lookups.mockClear();
      await expect(provider.stat('dir/a.txt')).resolves.toMatchObject({ type: 'file', size: 8 });
      expect(lookups).not.toHaveBeenCalled();
    });

    it('looks the path up again when the kept handle no longer resolves', async () => {
      await provider.writeFile('gone.txt', 'one');
      await provider.writeFile('replaced.txt', 'one');
      await provider.writeFile('now-dir', 'one');
      await provider.readdirWithStats('');

      /* Changes no authority announced: straight to the handles. */
      await rootHandle.removeEntry('gone.txt');
      await rootHandle.removeEntry('replaced.txt');
      const replacement = await rootHandle.getFileHandle('replaced.txt', { create: true });
      const writable = await replacement.createWritable();
      await writable.write(new TextEncoder().encode('replacement'));
      await writable.close();
      await rootHandle.removeEntry('now-dir');
      await rootHandle.getDirectoryHandle('now-dir', { create: true });

      await expect(provider.stat('gone.txt')).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(provider.stat('replaced.txt')).resolves.toMatchObject({ type: 'file', size: 11 });
      await expect(provider.stat('now-dir')).resolves.toMatchObject({ type: 'dir' });
    });

    /* A mock file handle's getFile fails once its entry is replaced, so a stale
     * kept handle and a forgotten one both end in a lookup. What tells them
     * apart is the read: a forgotten handle is never asked. */
    type MetadataReader = { getFile(): Promise<File> };
    type LookupParent = { getFileHandle(name: string, options?: { create?: boolean }): Promise<unknown> };

    /** The prototype every mock file handle shares. */
    const fileHandlePrototype = async (): Promise<MetadataReader> =>
      Object.getPrototypeOf(await createMockRootHandle().getFileHandle('probe', { create: true })) as MetadataReader;

    /** One stat, with the parent's handle lookups and every file handle's metadata reads during it. */
    const statCounting = async (
      subject: FileSystemAccessProvider,
      parent: LookupParent,
      path: string,
    ): Promise<{ outcome: unknown; lookups: number; reads: number }> => {
      const lookups = vi.spyOn(parent, 'getFileHandle');
      const reads = vi.spyOn(await fileHandlePrototype(), 'getFile');
      try {
        const outcome = await subject.stat(path).then(
          (stat) => stat,
          (error: unknown) => error,
        );
        return { outcome, lookups: lookups.mock.calls.length, reads: reads.mock.calls.length };
      } finally {
        lookups.mockRestore();
        reads.mockRestore();
      }
    };

    /** Write `content` at `name` under `directory` without the provider. */
    const writeBehind = async (directory: LookupParent, name: string, content: string): Promise<void> => {
      const handle = (await directory.getFileHandle(name, { create: true })) as FileSystemFileHandle;
      const writable = await handle.createWritable();
      await writable.write(new TextEncoder().encode(content));
      await writable.close();
    };

    it('looks the path up again when the kept handle refuses for any reason', async () => {
      await provider.writeFile('flaky.txt', 'flaky');
      await provider.stat('flaky.txt');
      const refused = vi
        .spyOn(await fileHandlePrototype(), 'getFile')
        .mockRejectedValueOnce(new DOMException('Busy', 'NoModificationAllowedError'));
      try {
        await expect(provider.stat('flaky.txt')).resolves.toMatchObject({ type: 'file', size: 5 });
        expect(refused).toHaveBeenCalledTimes(2);
      } finally {
        refused.mockRestore();
      }
      /* The refusing handle was forgotten; the lookup's handle is the one kept now. */
      await expect(statCounting(provider, rootHandle, 'flaky.txt')).resolves.toMatchObject({ lookups: 0, reads: 1 });
    });

    it('forgets the kept handle of a file it unlinks', async () => {
      await provider.writeFile('target.txt', 'old');
      await provider.stat('target.txt');

      await provider.unlink('target.txt');
      await writeBehind(rootHandle, 'target.txt', 'newer');

      await expect(statCounting(provider, rootHandle, 'target.txt')).resolves.toMatchObject({
        outcome: { type: 'file', size: 5 },
        lookups: 1,
        reads: 1,
      });
    });

    it('forgets the kept handles of both paths a native move names', async () => {
      const root = createMockRootHandle({ nativeMove: true });
      vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn().mockResolvedValue(root) } });
      try {
        const opfs = new OPFSProvider();
        await opfs.initialize();
        await opfs.writeFile('from.txt', 'source');
        await opfs.writeFile('to.txt', 'stale');
        await opfs.stat('from.txt');
        await opfs.stat('to.txt');
        /* The destination goes behind the provider's back, so its handle stays kept. */
        await root.removeEntry('to.txt');

        await opfs.rename('from.txt', 'to.txt');

        await expect(statCounting(opfs, root, 'from.txt')).resolves.toMatchObject({
          outcome: { code: 'ENOENT' },
          lookups: 1,
          reads: 0,
        });
        await expect(statCounting(opfs, root, 'to.txt')).resolves.toMatchObject({
          outcome: { type: 'file', size: 6 },
          lookups: 1,
          reads: 1,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('forgets the kept handle a batch move takes away, through the move itself', async () => {
      const root = createMockRootHandle({ nativeMove: true });
      vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn().mockResolvedValue(root) } });
      try {
        const opfs = new OPFSProvider();
        await opfs.initialize();
        await opfs.writeFile('batch/c.txt', 'c');
        await opfs.stat('batch/c.txt');

        await expect(opfs.applyBatch([{ op: 'move', from: 'batch/c.txt', to: 'batch/d.txt' }])).resolves.toEqual([
          { outcome: 'applied', kind: 'file' },
        ]);

        const directory = await root.getDirectoryHandle('batch');
        await expect(statCounting(opfs, directory, 'batch/c.txt')).resolves.toMatchObject({
          outcome: { code: 'ENOENT' },
          lookups: 1,
          reads: 0,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('forgets every kept handle under a directory it removes', async () => {
      await provider.writeFile('tree/leaf.txt', 'leaf');
      await provider.stat('tree/leaf.txt');
      /* The file goes behind the provider's back, so the directory is empty and its handle stays kept. */
      const tree = await rootHandle.getDirectoryHandle('tree');
      await tree.removeEntry('leaf.txt');

      await provider.rmdir('tree');
      const recreated = await rootHandle.getDirectoryHandle('tree', { create: true });
      await writeBehind(recreated, 'leaf.txt', 'regrown');

      await expect(statCounting(provider, recreated, 'tree/leaf.txt')).resolves.toMatchObject({
        outcome: { type: 'file', size: 7 },
        lookups: 1,
        reads: 1,
      });
    });

    it('drops kept handles on refresh', async () => {
      await provider.writeFile('kept.txt', 'kept');
      await provider.stat('kept.txt');
      await provider.refresh(['kept.txt']);
      await expect(statCounting(provider, rootHandle, 'kept.txt')).resolves.toMatchObject({ lookups: 1, reads: 1 });

      await provider.refresh();
      await expect(statCounting(provider, rootHandle, 'kept.txt')).resolves.toMatchObject({ lookups: 1, reads: 1 });
    });

    it('keeps no handle from a stat a refresh overtook', async () => {
      await provider.writeFile('kept.txt', 'kept');
      await provider.refresh();
      const prototype = await fileHandlePrototype();
      const { getFile } = prototype;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const held = vi.spyOn(prototype, 'getFile').mockImplementationOnce(async function (this: MetadataReader) {
        await gate;
        return getFile.call(this);
      });
      try {
        const pending = provider.stat('kept.txt');
        await vi.waitFor(() => {
          expect(held).toHaveBeenCalled();
        });
        await provider.refresh();
        release();
        await expect(pending).resolves.toMatchObject({ type: 'file', size: 4 });
      } finally {
        held.mockRestore();
      }

      await expect(statCounting(provider, rootHandle, 'kept.txt')).resolves.toMatchObject({ lookups: 1, reads: 1 });
    });
  });

  // ---------------------------------------------------------------------------
  // mkdir
  // ---------------------------------------------------------------------------

  describe('mkdir', () => {
    it('should create a directory', async () => {
      await provider.mkdir('newdir');
      const stats = await provider.stat('newdir');
      expect(stats.type).toBe('dir');
    });

    it('should create nested directories with recursive option', async () => {
      await provider.mkdir('a/b/c', { recursive: true });
      const stats = await provider.stat('a/b/c');
      expect(stats.type).toBe('dir');
    });
  });

  // ---------------------------------------------------------------------------
  // unlink
  // ---------------------------------------------------------------------------

  describe('unlink', () => {
    it('should delete a file', async () => {
      await provider.writeFile('delete-me.txt', 'gone');
      await provider.unlink('delete-me.txt');
      expect(await provider.exists('delete-me.txt')).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // rmdir
  // ---------------------------------------------------------------------------

  describe('rmdir', () => {
    it('should remove an empty directory', async () => {
      await provider.mkdir('removable');
      await provider.rmdir('removable');
      expect(await provider.exists('removable')).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // rename
  // ---------------------------------------------------------------------------

  describe('rename', () => {
    it('should rename a file by copying content and removing the original', async () => {
      await provider.writeFile('old.txt', 'content');
      await provider.rename('old.txt', 'new.txt');
      expect(await provider.exists('old.txt')).toBe(false);
      const content = await provider.readFile('new.txt', 'utf8');
      expect(content).toBe('content');
    });

    it('should throw when source does not exist', async () => {
      await expect(provider.rename('missing.txt', 'target.txt')).rejects.toThrow('ENOENT');
    });

    it('should remove a failed new file and only the parent directories it created', async () => {
      const originalGetDirectoryHandle = rootHandle.getDirectoryHandle.bind(rootHandle);
      const writeError = new Error('write failed');
      const writable = {
        write: vi.fn().mockRejectedValue(writeError),
        close: vi.fn().mockResolvedValue(undefined),
        abort: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(rootHandle, 'getDirectoryHandle').mockImplementation(async (name, options) => {
        const directory = await originalGetDirectoryHandle(name, options);
        if (name === 'created' && options?.create) {
          const originalGetFileHandle = directory.getFileHandle.bind(directory);
          vi.spyOn(directory, 'getFileHandle').mockImplementation(async (fileName, fileOptions) => {
            const handle = await originalGetFileHandle(fileName, fileOptions);
            if (fileName === 'failed.txt' && fileOptions?.create) {
              vi.spyOn(handle, 'createWritable').mockResolvedValue(
                writable as unknown as Awaited<ReturnType<typeof handle.createWritable>>,
              );
            }
            return handle;
          });
        }
        return directory;
      });

      await expect(provider.writeFile('created/failed.txt', 'new')).rejects.toThrow(writeError);

      expect(writable.abort).toHaveBeenCalledWith(writeError);
      await expect(provider.exists('created/failed.txt')).resolves.toBe(false);
      await expect(provider.exists('created')).resolves.toBe(false);
    });

    it('should preserve a pre-existing parent when a new file write fails', async () => {
      await provider.mkdir('existing');
      const existing = await rootHandle.getDirectoryHandle('existing');
      const originalGetFileHandle = existing.getFileHandle.bind(existing);
      vi.spyOn(existing, 'getFileHandle').mockImplementation(async (name, options) => {
        const handle = await originalGetFileHandle(name, options);
        if (name === 'failed.txt' && options?.create) {
          vi.spyOn(handle, 'createWritable').mockRejectedValue(new Error('create writable failed'));
        }
        return handle;
      });

      await expect(provider.writeFile('existing/failed.txt', 'new')).rejects.toThrow('create writable failed');

      await expect(provider.exists('existing/failed.txt')).resolves.toBe(false);
      await expect(provider.stat('existing')).resolves.toMatchObject({ type: 'dir' });
    });

    it('should remove a partial directory-copy destination and preserve the source', async () => {
      await provider.mkdir('source');
      await provider.writeFile('source/a.ts', 'a');
      await provider.writeFile('source/b.ts', 'b');
      const writeError = new Error('copy write failed');
      const originalWriteFile = provider.writeFile.bind(provider);
      vi.spyOn(provider, 'writeFile').mockImplementation(async (path, data) => {
        if (path === 'new-parent/destination/b.ts') {
          throw writeError;
        }
        await originalWriteFile(path, data);
      });

      await expect(provider.rename('source', 'new-parent/destination')).rejects.toThrow(writeError);
      await expect(provider.readFile('source/a.ts', 'utf8')).resolves.toBe('a');
      await expect(provider.readFile('source/b.ts', 'utf8')).resolves.toBe('b');
      await expect(provider.exists('new-parent/destination')).resolves.toBe(false);
      await expect(provider.exists('new-parent')).resolves.toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // exists
  // ---------------------------------------------------------------------------

  describe('exists', () => {
    it('should return true for existing file', async () => {
      await provider.writeFile('exists.txt', 'yes');
      expect(await provider.exists('exists.txt')).toBe(true);
    });

    it('should return true for existing directory', async () => {
      await provider.mkdir('exists-dir');
      expect(await provider.exists('exists-dir')).toBe(true);
    });

    it('should return false for non-existent path', async () => {
      expect(await provider.exists('nothing')).toBe(false);
    });

    it('should propagate permission failures instead of reporting absence', async () => {
      vi.spyOn(rootHandle, 'getFileHandle').mockRejectedValueOnce(
        new DOMException('Permission denied', 'NotAllowedError'),
      );
      await expect(provider.exists('denied')).rejects.toMatchObject({ name: 'NotAllowedError' });
    });

    it('should return false beneath a file instead of reporting ENOTDIR', async () => {
      await provider.writeFile('plain.txt', 'file');
      expect(await provider.exists('plain.txt/child')).toBe(false);
    });
  });

  describe('metadata-only preflights', () => {
    it('should answer exists, unlink and rmdir checks without reading file bytes', async () => {
      await provider.writeFile('a.txt', 'alpha');
      await provider.mkdir('dir');
      const slices = vi.spyOn(File.prototype, 'slice');
      const reads = vi.spyOn(Blob.prototype, 'arrayBuffer');

      expect(await provider.exists('a.txt')).toBe(true);
      expect(await provider.exists('dir')).toBe(true);
      expect(await provider.exists('missing.txt')).toBe(false);
      await expect(provider.unlink('dir')).rejects.toMatchObject({ code: 'EISDIR' });
      await expect(provider.unlink('missing.txt')).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(provider.rmdir('a.txt')).rejects.toMatchObject({ code: 'ENOTDIR' });
      await expect(provider.rmdir('missing')).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(provider.rename('missing.txt', 'b.txt')).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(provider.rename('a.txt', 'dir')).rejects.toMatchObject({ code: 'EEXIST' });
      await provider.unlink('a.txt');

      expect(slices).not.toHaveBeenCalled();
      expect(reads).not.toHaveBeenCalled();
      expect(await provider.exists('a.txt')).toBe(false);
      expect(await provider.exists('dir')).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // handle resolution
  // ---------------------------------------------------------------------------

  describe('handle resolution', () => {
    it('should resolve nested path segments to directory handles', async () => {
      await provider.mkdir('a/b/c', { recursive: true });
      await provider.writeFile('a/b/c/file.txt', 'deep');
      const content = await provider.readFile('a/b/c/file.txt', 'utf8');
      expect(content).toBe('deep');
    });

    it('should throw when intermediate directory does not exist', async () => {
      await expect(provider.readFile('nonexistent/dir/file.txt')).rejects.toThrow('ENOENT');
    });
  });

  describe('directory handle cache', () => {
    it('should reuse enumerated directories while reading fresh file bytes', async () => {
      await provider.writeFile('project/tau.json', 'first');
      await provider.refresh();
      const getDirectory = vi.spyOn(rootHandle, 'getDirectoryHandle');

      expect(await provider.readdirEntries('')).toEqual([{ name: 'project', kind: 'dir' }]);
      await expect(provider.readFile('project/tau.json', 'utf8')).resolves.toBe('first');
      expect(getDirectory).not.toHaveBeenCalled();

      await provider.writeFile('project/tau.json', 'updated');
      await expect(provider.readFile('project/tau.json', 'utf8')).resolves.toBe('updated');
    });

    it('should not restore enumerated handles after a refresh during listing', async () => {
      await provider.writeFile('project/tau.json', 'old');
      await provider.refresh();
      const oldHandle = await rootHandle.getDirectoryHandle('project');
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      vi.spyOn(rootHandle, 'entries').mockImplementationOnce(async function* () {
        entered.resolve();
        await release.promise;
        yield ['project', oldHandle];
      });
      const listing = provider.readdirEntries('');
      await entered.promise;
      await rootHandle.removeEntry('project', { recursive: true });
      await provider.writeFile('project/tau.json', 'new');
      await provider.refresh(['project']);
      release.resolve();
      await listing;

      await expect(provider.readFile('project/tau.json', 'utf8')).resolves.toBe('new');
    });

    it('should cache handles for repeated directory resolution', async () => {
      await provider.mkdir('cached/nested', { recursive: true });
      await provider.writeFile('cached/nested/a.txt', 'a');

      const content1 = await provider.readFile('cached/nested/a.txt', 'utf8');
      const content2 = await provider.readFile('cached/nested/a.txt', 'utf8');

      expect(content1).toBe('a');
      expect(content2).toBe('a');
    });

    it('should share concurrent directory acquisition across sibling file reads', async () => {
      await provider.writeFile('project/tau.json', 'manifest');
      await provider.writeFile('project/.tau/project.json', 'identity');
      await provider.refresh();
      const getDirectory = vi.spyOn(rootHandle, 'getDirectoryHandle');
      await expect(
        Promise.all([
          provider.readFile('project/tau.json', 'utf8'),
          provider.readFile('project/.tau/project.json', 'utf8'),
        ]),
      ).resolves.toEqual(['manifest', 'identity']);
      expect(getDirectory).toHaveBeenCalledTimes(1);
    });

    it('should detach pending acquisitions on refresh without restoring stale handles', async () => {
      await provider.writeFile('project/file.txt', 'old');
      await provider.refresh();
      const oldHandle = await rootHandle.getDirectoryHandle('project');
      const held = Promise.withResolvers<typeof oldHandle>();
      vi.spyOn(rootHandle, 'getDirectoryHandle').mockReturnValueOnce(held.promise);
      const oldRead = provider.readFile('project/file.txt', 'utf8');
      await rootHandle.removeEntry('project', { recursive: true });
      const replacement = await rootHandle.getDirectoryHandle('project', { create: true });
      const file = await replacement.getFileHandle('file.txt', { create: true });
      const writable = await file.createWritable();
      await writable.write(new TextEncoder().encode('new'));
      await writable.close();
      await provider.refresh(['project']);
      await expect(provider.readFile('project/file.txt', 'utf8')).resolves.toBe('new');
      held.resolve(oldHandle);
      await expect(oldRead).resolves.toBe('old');
      await expect(provider.readFile('project/file.txt', 'utf8')).resolves.toBe('new');
    });

    it('should invalidate cache on rmdir', async () => {
      await provider.mkdir('removeme');
      await provider.readdir('removeme');
      await provider.rmdir('removeme');
      expect(await provider.exists('removeme')).toBe(false);
    });

    it('should invalidate cache on rename', async () => {
      await provider.writeFile('old-file.txt', 'data');
      const read1 = await provider.readFile('old-file.txt', 'utf8');
      expect(read1).toBe('data');

      await provider.rename('old-file.txt', 'new-file.txt');
      const read2 = await provider.readFile('new-file.txt', 'utf8');
      expect(read2).toBe('data');
    });

    it('should clear sibling-stale directory handles on refresh', async () => {
      await provider.mkdir('cached');
      await expect(provider.readdir('cached')).resolves.toEqual([]);

      await rootHandle.removeEntry('cached', { recursive: true });
      const replacement = await rootHandle.getDirectoryHandle('cached', { create: true });
      const replacementFile = await replacement.getFileHandle('new.txt', { create: true });
      const writable = await replacementFile.createWritable();
      await writable.write(new TextEncoder().encode('new'));
      await writable.close();

      await expect(provider.readdir('cached')).resolves.toEqual([]);
      await provider.refresh();
      await expect(provider.readdir('cached')).resolves.toEqual(['new.txt']);
    });

    it('should clear every descendant when a scoped refresh names the root', async () => {
      await provider.writeFile('cached/file.txt', 'old');
      await provider.readdirEntries('');
      await rootHandle.removeEntry('cached', { recursive: true });
      const replacement = await rootHandle.getDirectoryHandle('cached', { create: true });
      const file = await replacement.getFileHandle('file.txt', { create: true });
      const writable = await file.createWritable();
      await writable.write(new TextEncoder().encode('new'));
      await writable.close();

      await provider.refresh(['']);

      await expect(provider.readFile('cached/file.txt', 'utf8')).resolves.toBe('new');
    });

    it('keeps handles outside the named prefixes when refresh is scoped', async () => {
      const replaceDirectory = async (name: string): Promise<void> => {
        await rootHandle.removeEntry(name, { recursive: true });
        const replacement = await rootHandle.getDirectoryHandle(name, { create: true });
        await replacement.getFileHandle('new.txt', { create: true });
      };
      await provider.mkdir('scoped/nested', { recursive: true });
      await provider.mkdir('untouched');
      await expect(provider.readdir('scoped/nested')).resolves.toEqual([]);
      await expect(provider.readdir('untouched')).resolves.toEqual([]);

      await replaceDirectory('scoped');
      await replaceDirectory('untouched');
      await provider.refresh(['scoped']);

      await expect(provider.readdir('scoped')).resolves.toEqual(['new.txt']);
      await expect(provider.readdir('untouched')).resolves.toEqual([]);
    });
  });

  describe('readFileStream', () => {
    it('rejects invalid ranges before resolving a file handle', () => {
      const resolveHandle = vi.spyOn(rootHandle, 'getFileHandle');

      expect(() => provider.readFileStream('stream.bin', { length: Number.POSITIVE_INFINITY })).toThrow(RangeError);
      expect(resolveHandle).not.toHaveBeenCalled();
    });

    it('should read one native chunk at a time and cancel the native reader', async () => {
      await provider.writeFile('stream.bin', 'seed');
      const handle = await rootHandle.getFileHandle('stream.bin');
      let index = 0;
      const read = vi.fn(async (): Promise<ReadableStreamReadResult<Uint8Array<ArrayBuffer>>> => {
        const chunks = [new Uint8Array([1]), new Uint8Array([2])];
        const value = chunks[index++];
        return value === undefined ? { done: true, value: undefined } : { done: false, value };
      });
      const cancel = vi.fn().mockResolvedValue(undefined);
      vi.spyOn(handle, 'getFile').mockResolvedValue({
        size: 2,
        stream: () => ({ getReader: () => ({ read, cancel }) }),
      } as unknown as File);
      vi.spyOn(rootHandle, 'getFileHandle').mockResolvedValue(handle);

      const stream = provider.readFileStream('stream.bin');
      await vi.waitFor(() => {
        expect(read).toHaveBeenCalledTimes(1);
      });

      const consumer = stream.getReader();
      await expect(consumer.read()).resolves.toEqual({ done: false, value: new Uint8Array([1]) });
      await vi.waitFor(() => {
        expect(read).toHaveBeenCalledTimes(2);
      });
      await consumer.cancel('stopped');

      expect(cancel).toHaveBeenCalledWith('stopped');
    });

    it('should cancel a pending native read when aborted after the first chunk', async () => {
      await provider.writeFile('abort.bin', 'seed');
      const handle = await rootHandle.getFileHandle('abort.bin');
      const pendingRead = Promise.withResolvers<ReadableStreamReadResult<Uint8Array<ArrayBuffer>>>();
      const read = vi
        .fn<() => Promise<ReadableStreamReadResult<Uint8Array<ArrayBuffer>>>>()
        .mockResolvedValueOnce({ done: false, value: new Uint8Array([1]) })
        .mockReturnValueOnce(pendingRead.promise);
      const cancel = vi.fn().mockResolvedValue(undefined);
      vi.spyOn(handle, 'getFile').mockResolvedValue({
        size: 2,
        stream: () => ({ getReader: () => ({ read, cancel }) }),
      } as unknown as File);
      vi.spyOn(rootHandle, 'getFileHandle').mockResolvedValue(handle);
      const abort = new AbortController();

      const consumer = provider.readFileStream('abort.bin', { signal: abort.signal }).getReader();
      await expect(consumer.read()).resolves.toEqual({ done: false, value: new Uint8Array([1]) });
      await vi.waitFor(() => {
        expect(read).toHaveBeenCalledTimes(2);
      });
      const next = consumer.read();
      abort.abort();

      await expect(next).rejects.toMatchObject({ name: 'AbortError' });
      expect(cancel).toHaveBeenCalledOnce();
      pendingRead.resolve({ done: true, value: undefined });
    });

    it('should cancel the native reader when aborted during stream initialization', async () => {
      await provider.writeFile('initializing.bin', 'seed');
      const handle = await rootHandle.getFileHandle('initializing.bin');
      const pendingFile = Promise.withResolvers<File>();
      const cancel = vi.fn().mockResolvedValue(undefined);
      vi.spyOn(handle, 'getFile').mockReturnValue(pendingFile.promise);
      vi.spyOn(rootHandle, 'getFileHandle').mockResolvedValue(handle);
      const abort = new AbortController();

      const consumer = provider.readFileStream('initializing.bin', { signal: abort.signal }).getReader();
      const read = consumer.read();
      abort.abort();

      await expect(read).rejects.toMatchObject({ name: 'AbortError' });
      pendingFile.resolve({
        size: 1,
        stream: () => ({ getReader: () => ({ read: vi.fn(), cancel }) }),
      } as unknown as File);
      await vi.waitFor(() => {
        expect(cancel).toHaveBeenCalledOnce();
      });
    });
  });

  // ---------------------------------------------------------------------------
  // metadata-only stat / readdirWithStats (P1, P2)
  // ---------------------------------------------------------------------------

  describe('metadata-only listing', () => {
    /**
     * Root handle whose files declare a size far larger than the bytes they can
     * materialise, so any full-content read is both observable and impossible
     * to mistake for a metadata read.
     *
     * @param names - Basenames to expose as binary children.
     * @returns The fake root handle plus the read/concurrency counters.
     */
    const createInstrumentedRoot = (names: readonly string[]) => {
      const counters = { fullReads: 0, sliceBytes: 0, inFlight: 0, maxInFlight: 0 };
      const head = new Uint8Array(1024);
      head[3] = 0x00;
      const makeFileHandle = (name: string) => ({
        kind: 'file',
        name,
        getFile: async () => {
          counters.inFlight++;
          counters.maxInFlight = Math.max(counters.maxInFlight, counters.inFlight);
          await new Promise((resolve) => {
            setTimeout(resolve, 1);
          });
          counters.inFlight--;
          return {
            size: 50_000_000,
            lastModified: 4242,
            slice: (start: number, end: number) => ({
              arrayBuffer: async () => {
                counters.sliceBytes += end - start;
                return head.slice(start, end).buffer;
              },
            }),
            arrayBuffer: async () => {
              counters.fullReads++;
              return new ArrayBuffer(0);
            },
          };
        },
      });
      const root = {
        kind: 'directory',
        name: 'root',
        async *entries() {
          for (const name of names) {
            yield [name, makeFileHandle(name)] as [string, unknown];
          }
        },
        getFileHandle: async (name: string) => {
          if (!names.includes(name)) {
            throw new DOMException(`File not found: ${name}`, 'NotFoundError');
          }
          return makeFileHandle(name);
        },
        getDirectoryHandle: async (name: string) => {
          throw new DOMException(`Directory not found: ${name}`, 'NotFoundError');
        },
      };
      return { root: root as unknown as FileSystemDirectoryHandle, counters };
    };

    it('should stat a huge file without reading its contents', async () => {
      const { root, counters } = createInstrumentedRoot(['huge.glb']);
      const instrumented = new FileSystemAccessProvider(root);

      await expect(instrumented.stat('huge.glb')).resolves.toEqual({
        type: 'file',
        size: 50_000_000,
        mtimeMs: 4242,
      });
      expect(counters.fullReads).toBe(0);
      expect(counters.sliceBytes).toBe(0);
    });

    it('should list stats without reading contents and with bounded concurrency', async () => {
      const names = Array.from({ length: 64 }, (_, index) => `asset-${index}.glb`);
      const { root, counters } = createInstrumentedRoot(names);
      const instrumented = new FileSystemAccessProvider(root);

      const entries = await instrumented.readdirWithStats('');

      expect(entries).toHaveLength(64);
      expect(entries.map((entry) => entry.name)).toEqual(names);
      expect(entries[0]).toEqual({
        name: 'asset-0.glb',
        type: 'file',
        size: 50_000_000,
        mtimeMs: 4242,
      });
      expect(counters.fullReads).toBe(0);
      expect(counters.sliceBytes).toBe(0);
      expect(counters.maxInFlight).toBeGreaterThan(1);
      expect(counters.maxInFlight).toBeLessThanOrEqual(16);
    });
  });

  // ---------------------------------------------------------------------------
  // readdirEntries
  // ---------------------------------------------------------------------------

  describe('readdirEntries', () => {
    it('should return each entry name with its kind', async () => {
      await provider.writeFile('src/index.ts', 'export {}');
      await provider.mkdir('src/utils');

      await expect(provider.readdirEntries('src')).resolves.toEqual([
        { name: 'index.ts', kind: 'file' },
        { name: 'utils', kind: 'dir' },
      ]);
    });

    it('should exclude Chromium swap entries', async () => {
      await provider.writeFile('main.ts.crswap', 'swap');
      await provider.writeFile('main.ts', 'source');

      await expect(provider.readdirEntries('')).resolves.toEqual([{ name: 'main.ts', kind: 'file' }]);
    });
  });

  describe('readdirWithStats', () => {
    it('lists and stats head metadata without reading a byte of content (I3)', async () => {
      await provider.writeFile('large.txt', `${'a'.repeat(1024)}\nend`);
      vi.restoreAllMocks();
      const slice = vi.spyOn(File.prototype, 'slice');
      const arrayBuffer = vi.spyOn(File.prototype, 'arrayBuffer');

      const rows = await provider.readdirWithStats('');
      const stat = await provider.stat('large.txt');

      /* Exactly kind, size and time: no content fact rides along. */
      expect(rows[0]).toStrictEqual({ name: 'large.txt', type: 'file', size: 1028, mtimeMs: stat.mtimeMs });
      expect(stat).toStrictEqual({ type: 'file', size: 1028, mtimeMs: rows[0]!.mtimeMs });
      expect(slice).not.toHaveBeenCalled();
      expect(arrayBuffer).not.toHaveBeenCalled();
    });

    it('should return entries with type and size in single pass', async () => {
      await provider.mkdir('src');
      await provider.writeFile('src/index.ts', 'export {}');
      await provider.mkdir('src/utils');

      const entries = await provider.readdirWithStats('src');
      expect(entries).toHaveLength(2);

      const file = entries.find((entry) => entry.name === 'index.ts');
      const directory = entries.find((entry) => entry.name === 'utils');

      expect(file!.type).toBe('file');
      expect(file!.size).toBeGreaterThan(0);

      expect(directory!.type).toBe('dir');
    });

    describe('when an entry disappears during the listing', () => {
      type ListedHandle = Awaited<ReturnType<typeof rootHandle.getFileHandle>>;

      /**
       * Enumerate the root as usual, running `beforeStat` once enumeration has
       * finished and before any child is stat'ed, and letting `prepare` adjust
       * each file handle on the way out.
       */
      const interceptListing = ({
        beforeStat,
        prepare,
      }: {
        beforeStat?: () => Promise<void>;
        prepare?: (name: string, handle: ListedHandle) => void;
      }): void => {
        const enumerate = rootHandle.entries.bind(rootHandle);
        vi.spyOn(rootHandle, 'entries').mockImplementation(async function* () {
          const listed: Array<[string, ListedHandle | Awaited<ReturnType<typeof rootHandle.getDirectoryHandle>>]> = [];
          for await (const [name, handle] of enumerate()) {
            if (handle.kind === 'file') {
              prepare?.(name, handle);
            }
            listed.push([name, handle]);
          }
          await beforeStat?.();
          yield* listed;
        });
      };

      const unreadable = (): DOMException =>
        new DOMException('The requested file could not be read.', 'NotReadableError');

      it('should skip the vanished entry and list the rest', async () => {
        const staged = '.kept.ts.tau-staged.00000000-0000-4000-8000-000000000000.tmp';
        await provider.writeFile('kept.ts', 'export {}');
        await provider.writeFile(staged, 'staged');
        interceptListing({ beforeStat: async () => rootHandle.removeEntry(staged) });

        const rows = await provider.readdirWithStats('');

        expect(rows.map((row) => row.name)).toEqual(['kept.ts']);
        expect(rows[0]).toMatchObject({ type: 'file', size: 9 });
      });

      it('should skip an entry whose File became unreadable because it was removed', async () => {
        await provider.writeFile('kept.ts', 'kept');
        await provider.writeFile('gone.ts', 'gone');
        interceptListing({
          prepare: (name, handle) => {
            if (name === 'gone.ts') {
              vi.spyOn(handle, 'getFile').mockImplementation(async () => {
                await rootHandle.removeEntry('gone.ts');
                throw unreadable();
              });
            }
          },
        });
        const lookups = vi.spyOn(rootHandle, 'getFileHandle');

        const rows = await provider.readdirWithStats('');

        expect(rows.map((row) => row.name)).toEqual(['kept.ts']);
        expect(lookups).toHaveBeenCalledWith('gone.ts');
      });

      it('should stat a file swapped in under the same name once more on a fresh handle', async () => {
        await provider.writeFile('kept.ts', 'kept');
        await provider.writeFile('swapped.ts', 'old');
        interceptListing({
          prepare: (name, handle) => {
            if (name === 'swapped.ts') {
              vi.spyOn(handle, 'getFile').mockImplementation(async () => {
                await provider.writeFile('swapped.ts', 'the replacement');
                throw unreadable();
              });
            }
          },
        });

        const rows = await provider.readdirWithStats('');

        expect(rows.map((row) => row.name)).toEqual(['kept.ts', 'swapped.ts']);
        expect(rows[1]).toMatchObject({ type: 'file', size: 15 });
      });

      it('should still reject an entry that stays unreadable on a fresh handle', async () => {
        await provider.writeFile('locked.ts', 'locked');
        const lookUp = rootHandle.getFileHandle.bind(rootHandle);
        const lockedHandle = async (name: string, options?: { create?: boolean }) => {
          const handle = await lookUp(name, options);
          vi.spyOn(handle, 'getFile').mockRejectedValue(unreadable());
          return handle;
        };
        interceptListing({
          prepare: (_name, handle) => {
            vi.spyOn(handle, 'getFile').mockRejectedValue(unreadable());
          },
        });
        const lookups = vi.spyOn(rootHandle, 'getFileHandle').mockImplementation(lockedHandle);

        await expect(provider.readdirWithStats('')).rejects.toMatchObject({ name: 'NotReadableError' });
        expect(lookups).toHaveBeenCalledWith('locked.ts');
        lookups.mockRestore();
        await expect(provider.readFile('locked.ts', 'utf8')).resolves.toBe('locked');
      });
    });
  });

  describe('applyBatch', () => {
    it('should leave no file a failed write created, and keep what landed', async () => {
      await provider.writeFile('existing.txt', 'old');
      const writeError = new Error('the writable did not commit');
      const target = provider as unknown as { _writeBatchData: (handle: { name: string }) => Promise<void> };
      const original = target._writeBatchData.bind(provider);
      vi.spyOn(target, '_writeBatchData').mockImplementation(async (...args) => {
        if (args[0].name === 'new.txt' || args[0].name === 'existing.txt') {
          throw writeError;
        }
        return original(...args);
      });
      const bytes = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value);

      const receipts = await provider.applyBatch([
        { op: 'write', path: 'fresh/deep/new.txt', data: bytes('new') },
        { op: 'write', path: 'fresh/ok.txt', data: bytes('ok') },
        { op: 'write', path: 'existing.txt', data: bytes('new') },
      ]);

      expect(receipts.map(({ outcome }) => outcome)).toEqual(['failed', 'applied', 'uncertain']);
      // Its parent stays: another changeset may hold that directory shared.
      await expect(provider.exists('fresh/deep/new.txt')).resolves.toBe(false);
      await expect(provider.readFile('fresh/ok.txt', 'utf8')).resolves.toBe('ok');
      await expect(provider.readFile('existing.txt', 'utf8')).resolves.toBe('old');
    });
  });

  describe('uncommitted creates of a user-picked root', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const bytes = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value);

    const memoryStore = (seed: readonly UncommittedRecord[] = []) => {
      const records = new Map(seed.map((record) => [record.changesetId, record]));
      const store: UncommittedChangesetStore = {
        put: async (record) => {
          records.set(record.changesetId, record);
        },
        delete: async ({ changesetId }) => {
          records.delete(changesetId);
        },
        list: async (root) => [...records.values()].filter((record) => record.root === root),
      };
      return { store, records };
    };

    const stubLocks = (): void => {
      vi.stubGlobal('navigator', {
        locks: {
          request: async <T>(_name: string, _options: unknown, callback: () => Promise<T>): Promise<T> => callback(),
          query: async () => ({ held: [], pending: [] }),
        },
      });
    };

    it('should record its creates under the workspace key and undo a dead realm’s empty one as it opens', async () => {
      stubLocks();
      const root = createMockRootHandle();
      await root.getFileHandle('torn.ts', { create: true });
      const { store, records } = memoryStore([
        {
          root: 'webaccess:workspace-1',
          owner: 'dead-owner',
          changesetId: changesetIdSchema.parse('changeset-1'),
          recordedAt: Date.now(),
          entries: [{ path: 'torn.ts', size: 4 }],
        },
      ]);
      const onRecovered = vi.fn();
      const picked = new FileSystemAccessProvider(root as unknown as FileSystemDirectoryHandle, {
        uncommitted: { root: 'webaccess:workspace-1', store },
        onRecovered,
      });

      await expect(picked.recoverUncommitted()).resolves.toEqual(['torn.ts']);

      expect(onRecovered).toHaveBeenCalledWith(['torn.ts']);
      expect(records.size).toBe(0);
      const puts: UncommittedRecord[] = [];
      const watched: UncommittedChangesetStore = {
        ...store,
        put: async (record) => {
          puts.push(record);
          await store.put(record);
        },
      };
      const writer = new FileSystemAccessProvider(root as unknown as FileSystemDirectoryHandle, {
        uncommitted: { root: 'webaccess:workspace-1', store: watched },
      });
      await writer.applyBatch([{ op: 'write', path: 'new.ts', data: bytes('new'), create: true }]);
      expect(puts.map(({ root: key, entries }) => [key, entries])).toEqual([
        ['webaccess:workspace-1', [{ path: 'new.ts', size: 3 }]],
      ]);
      expect(records.size).toBe(0);
    });

    it('should stage a create through a temporary sibling on a root that keeps no record', async () => {
      const root = createMockRootHandle();
      await root.getFileHandle('taken.ts', { create: true });
      const picked = new FileSystemAccessProvider(root as unknown as FileSystemDirectoryHandle, { stageCreates: true });
      const writes = vi.spyOn(
        picked as unknown as { _writeBatchData: (handle: { name: string }) => Promise<void> },
        '_writeBatchData',
      );

      const receipts = await picked.applyBatch([
        { op: 'write', path: 'dir/new.ts', data: bytes('new'), create: true },
        { op: 'write', path: 'taken.ts', data: bytes('mine'), create: true },
      ]);

      expect(receipts.map(({ outcome }) => outcome)).toEqual(['applied', 'failed']);
      // The bytes went to a sibling the revisions sweep recognises, never to the path itself.
      const written = writes.mock.calls.map(([handle]) => handle.name);
      expect(written).toHaveLength(1);
      expect(written[0]).toMatch(/^\.new\.ts\.tau-staged\.[\da-f-]{36}\.tmp$/u);
      await expect(picked.readFile('dir/new.ts', 'utf8')).resolves.toBe('new');
      await expect(picked.readdir('dir')).resolves.toEqual(['new.ts']);
      await expect(picked.readFile('taken.ts', 'utf8')).resolves.toBe('');
    });

    it('should refuse a create it cannot stage when the record cannot be kept, leaving no file', async () => {
      stubLocks();
      const root = createMockRootHandle();
      const { store: inner } = memoryStore();
      const picked = new FileSystemAccessProvider(root as unknown as FileSystemDirectoryHandle, {
        uncommitted: {
          root: 'webaccess:workspace-1',
          store: {
            ...inner,
            put: async () => {
              throw new Error('quota');
            },
          },
        },
      });

      const [receipt] = await picked.applyBatch([{ op: 'write', path: 'new.ts', data: bytes('new'), create: true }]);

      expect(receipt?.outcome).toBe('failed');
      await expect(picked.exists('new.ts')).resolves.toBe(false);
    });
  });
});
