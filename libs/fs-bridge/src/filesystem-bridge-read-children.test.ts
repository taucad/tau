/**
 * `readChildren` (project-library fast path FW6): one directory's children and a few named files in each, in one
 * call. A chat list asks it once per project instead of a listing, a record read per chat and two probes per chat
 * that has no record yet.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import type { StringKeyedObject } from '@taucad/rpc/bridge';
import {
  createTransferredFileSystemBridgeProxy,
  exposeFileSystem,
  openFileSystemBridge,
  workspaceBridgeService,
} from '#filesystem-bridge.js';
import type { FileSystemBridgeRootedProxy } from '#filesystem-bridge.js';
import { withHostContentCalls } from '#filesystem-bridge-host-calls.js';
import { fileSystemBridgeSchemas, maxReadManyPaths } from '#filesystem-bridge-protocol.js';
import type { ReadChildrenOptions, ReadChildrenRow } from '#filesystem-bridge-protocol.js';
import {
  conformanceProjectRoot,
  nodeGrepMatcherWorker,
  rootedHandlersFor,
  seededWorkspace,
} from '#filesystem-bridge-rooted.test-fixture.js';

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** What a chat list asks of each chat directory. */
const chatRows: ReadChildrenOptions = { read: ['chat.json'], probe: ['events.jsonl', 'events/*.jsonl'] };

const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

/** A `'working-copy'` connection to the conformance project over a real authority connection. */
const connect = async (seed: Record<string, string>): Promise<FileSystemBridgeRootedProxy> => {
  const service = await seededWorkspace(seed);
  const boundary = new MessageChannel();
  const exposed = exposeFileSystem(workspaceBridgeService(service), {
    policy: tauPathPolicy,
    grepMatcherWorker: nodeGrepMatcherWorker,
    handlerForRoot: (root, context, consumer) => rootedHandlersFor({ service, root, context, consumer }),
    messageSource: boundary.port2,
  });
  const connection = openFileSystemBridge(boundary.port1, { root: conformanceProjectRoot, consumer: 'working-copy' });
  const proxy = createTransferredFileSystemBridgeProxy(connection.port);
  await proxy.ready;
  closers.push(() => {
    proxy.dispose();
    exposed.cleanup();
    boundary.port1.close();
    boundary.port2.close();
    service.dispose();
  });
  return proxy;
};

/** Rows as text, in name order, so a comparison reads. */
const decoded = (rows: readonly ReadChildrenRow[]) =>
  rows
    .map(([name, files, present]) => ({
      name,
      files: files.map((data) => (data === 'missing' ? data : decoder.decode(data))),
      present,
    }))
    .toSorted((left, right) => left.name.localeCompare(right.name));

describe('readChildren over a rooted connection', () => {
  it("should answer each child's named file, and probe only a child that has none", async () => {
    const proxy = await connect({
      '.tau/chats/a/chat.json': '{"id":"a"}',
      '.tau/chats/a/events.jsonl': '{}\n',
      '.tau/chats/b/events.jsonl': '{}\n',
      '.tau/chats/c/events/peer.jsonl': '{}\n',
      '.tau/chats/d/attachments/image.png': 'png',
      'main.ts': 'export {};',
    });

    const rows = await proxy.readChildren('.tau/chats', chatRows);

    expect(decoded(rows)).toEqual([
      { name: 'a', files: ['{"id":"a"}'], present: [] },
      { name: 'b', files: ['missing'], present: ['events.jsonl'] },
      { name: 'c', files: ['missing'], present: ['events/*.jsonl'] },
    ]);
  });

  it('should answer no rows for a directory that is not there, never ENOENT', async () => {
    const proxy = await connect({ 'main.ts': 'export {};' });

    await expect(proxy.readChildren('.tau/chats', chatRows)).resolves.toEqual([]);
    await expect(proxy.readdir('.tau/chats')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('should answer what a listing and a read of each file answer, after a write and a removal', async () => {
    const proxy = await connect({ '.tau/chats/a/chat.json': '{"id":"a"}' });
    await proxy.writeFile('.tau/chats/b/chat.json', '{"id":"b"}');
    await proxy.writeFile('.tau/chats/a/chat.json', '{"id":"a","name":"renamed"}');
    await proxy.rmdir('.tau/chats/b', { recursive: true });
    await proxy.writeFile('.tau/chats/c/chat.json', '{"id":"c"}');

    const names = await proxy.readdir('.tau/chats');
    const oneByOne = await Promise.all(
      names.map(
        async (name): Promise<ReadChildrenRow> => [name, [await proxy.readFile(`.tau/chats/${name}/chat.json`)], []],
      ),
    );

    expect(decoded(await proxy.readChildren('.tau/chats', chatRows))).toEqual(decoded(oneByOne));
  });

  it('should refuse a name that leaves its child, and a request that reads nothing', () => {
    const { args } = fileSystemBridgeSchemas.calls.readChildren;

    expect(args.safeParse(['.tau/chats', chatRows]).success).toBe(true);
    expect(args.safeParse(['.tau/chats', { read: [] }]).success).toBe(false);
    expect(args.safeParse(['.tau/chats', { read: ['../tau.json'] }]).success).toBe(false);
    expect(args.safeParse(['.tau/chats', { read: ['chat.json'], probe: ['/etc'] }]).success).toBe(false);
    expect(args.safeParse(['.tau/chats', { read: ['chat.json', 'chat.json'] }]).success).toBe(false);
    expect(
      args.safeParse(['.tau/chats', { read: ['chat.json'], probe: ['events.jsonl', 'events.jsonl'] }]).success,
    ).toBe(false);
  });
});

type Derived = { readChildren(path: string, options: ReadChildrenOptions): Promise<ReadChildrenRow[]> };
type DerivedLong = {
  readChildren(
    path: string,
    options: ReadChildrenOptions & Readonly<{ signal: AbortSignal }>,
  ): Promise<ReadChildrenRow[]>;
};

const absent = (): Error => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });

describe('derived readChildren', () => {
  it("should derive readChildren, with its bounds, even over a handler set's own", async () => {
    const own = vi.fn(async () => [['c0', ['missing'], []]]);
    const readdir = vi.fn(async () => Array.from({ length: maxReadManyPaths + 1 }, (_, index) => `c${String(index)}`));
    const handlers = withHostContentCalls({
      readFile: vi.fn(),
      readdir,
      exists: vi.fn(async () => false),
      readChildren: own,
    }) as unknown as Derived;

    await expect(handlers.readChildren('.tau/chats', chatRows)).rejects.toMatchObject({ code: 'EFBIG' });
    expect(own).not.toHaveBeenCalled();
    expect(readdir).toHaveBeenCalledWith('.tau/chats');
  });

  it('should derive nothing for a handler set with no listing', () => {
    const handlers = withHostContentCalls({
      readFile: vi.fn(),
      exists: vi.fn(),
    } as StringKeyedObject) as Partial<Derived>;

    expect(handlers.readChildren).toBeUndefined();
  });

  it("should refuse a handler set's own readChildren where it cannot derive a bounded one", async () => {
    const own = vi.fn(async () => []);
    const handlers = withHostContentCalls({
      readFile: vi.fn(),
      exists: vi.fn(),
      readChildren: own,
    } as StringKeyedObject) as unknown as Derived;

    await expect(handlers.readChildren('.tau/chats', chatRows)).rejects.toMatchObject({ code: 'ENOTSUP' });
    expect(own).not.toHaveBeenCalled();
  });

  it('should refuse with EFBIG past the files one call reads, before reading any', async () => {
    const readFile = vi.fn();
    const handlers = withHostContentCalls({
      readFile,
      readdir: async () => Array.from({ length: maxReadManyPaths + 1 }, (_, index) => `c${String(index)}`),
      exists: async () => false,
    }) as unknown as Derived;

    await expect(handlers.readChildren('.tau/chats', { read: ['chat.json'] })).rejects.toMatchObject({
      code: 'EFBIG',
    });
    expect(readFile).not.toHaveBeenCalled();
  });

  it('should pass on a failure that is not an absence', async () => {
    const handlers = withHostContentCalls({
      readFile: async () => {
        throw Object.assign(new Error('denied'), { code: 'EPERM' });
      },
      readdir: async () => ['a'],
      exists: async () => false,
    }) as unknown as Derived;

    await expect(handlers.readChildren('.tau/chats', chatRows)).rejects.toMatchObject({ code: 'EPERM' });
  });

  it('should read a child where a file stands as missing, and leave it out', async () => {
    const handlers = withHostContentCalls({
      readFile: async (path: string) => {
        if (path === '.tau/chats/a/chat.json') {
          return encoder.encode('{}');
        }
        throw Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' });
      },
      readdir: async (path: string) => {
        if (path === '.tau/chats') {
          return ['a', 'stray.txt'];
        }
        throw absent();
      },
      exists: async () => false,
    }) as unknown as Derived;

    expect(decoded(await handlers.readChildren('.tau/chats', chatRows))).toEqual([
      { name: 'a', files: ['{}'], present: [] },
    ]);
  });

  it('should give each child its own files when a read name repeats', async () => {
    const files: Record<string, string> = { 'c/a/x': 'A', 'c/b/x': 'B', 'c/b/y': 'BY' };
    const handlers = withHostContentCalls({
      readFile: async (path: string) => {
        if (path in files) {
          return encoder.encode(files[path]);
        }
        throw absent();
      },
      readdir: async () => ['a', 'b'],
      exists: async () => false,
    }) as unknown as Derived;

    expect(decoded(await handlers.readChildren('c', { read: ['x', 'x', 'y'] }))).toEqual([
      { name: 'a', files: ['A', 'A', 'missing'], present: [] },
      { name: 'b', files: ['B', 'B', 'BY'], present: [] },
    ]);
  });

  it('should probe a child whose name starts with a star by the probe as asked', async () => {
    const handlers = withHostContentCalls({
      readFile: async () => {
        throw absent();
      },
      readdir: async (path: string) => {
        if (path === 'c') {
          return ['*star', 'plain'];
        }
        throw absent();
      },
      exists: async (path: string) => path === 'c/*star/events.jsonl' || path === 'c/plain/events.jsonl',
    }) as unknown as Derived;

    expect(decoded(await handlers.readChildren('c', { read: ['chat.json'], probe: ['events.jsonl'] }))).toEqual([
      { name: '*star', files: ['missing'], present: ['events.jsonl'] },
      { name: 'plain', files: ['missing'], present: ['events.jsonl'] },
    ]);
  });

  it('should probe record-less children side by side, a bounded number at a time', async () => {
    let inFlight = 0;
    let most = 0;
    const handlers = withHostContentCalls({
      readFile: async () => {
        throw absent();
      },
      readdir: async (path: string) => {
        if (path === 'c') {
          return Array.from({ length: 64 }, (_, index) => `c${String(index)}`);
        }
        throw absent();
      },
      exists: async () => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => {
          setTimeout(resolve, 1);
        });
        inFlight -= 1;
        return false;
      },
    }) as unknown as Derived;

    await handlers.readChildren('c', { read: ['chat.json'], probe: ['events.jsonl'] });

    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(8);
  });

  it("should stop probing at the caller's abort", async () => {
    const abort = new AbortController();
    let probes = 0;
    const handlers = withHostContentCalls({
      readFile: async () => {
        throw absent();
      },
      readdir: async (path: string) => {
        if (path === 'c') {
          return Array.from({ length: 64 }, (_, index) => `c${String(index)}`);
        }
        throw absent();
      },
      exists: async () => {
        probes += 1;
        abort.abort();
        return false;
      },
    }) as unknown as DerivedLong;

    await expect(
      handlers.readChildren('c', { read: ['chat.json'], probe: ['events.jsonl'], signal: abort.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(probes).toBeLessThanOrEqual(8);
  });
});
