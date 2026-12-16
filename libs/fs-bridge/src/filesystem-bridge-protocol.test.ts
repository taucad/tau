import { MessageChannel } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { projectToManifest } from '@taucad/types';
import type { MessagePortLike } from '@taucad/rpc';
import * as barrel from '#index.js';
import {
  createFileSystemBridgeHello,
  FileSystemBridgeProtocolVersionError,
  fileSystemBridgeProtocolVersion,
  fileSystemBridgeSchemas,
  fileSystemLongCalls,
} from '#filesystem-bridge-protocol.js';
import { createTransferredFileSystemBridgeProxy } from '#filesystem-bridge.js';

describe('void call results', () => {
  const { result } = fileSystemBridgeSchemas.calls.writeFile;

  it('accepts undefined', () => {
    expect(result.safeParse(undefined)).toEqual({ success: true, data: undefined });
  });

  /* A binary codec (msgpack) encodes `undefined` as nil and decodes it back as
   * `null`, so every void response arrives as `null` over a socket. */
  it('accepts null', () => {
    expect(result.safeParse(null)).toEqual({ success: true, data: undefined });
  });

  it.each([0, '', {}, false])('rejects %o', (value) => {
    expect(result.safeParse(value)).toMatchObject({ success: false });
  });
});

describe('project root configuration results (T-R1.1)', () => {
  it('should parse the per-root result of configureProjectRoots and the two root-status calls', () => {
    const { configureProjectRoots, getRootStatuses, recheckRoots } = fileSystemBridgeSchemas.calls;
    const result = {
      roots: [
        { storageRootKey: 'node:/home', backend: 'node', state: 'available' },
        { storageRootKey: 'node:/lost', backend: 'node', state: 'notFound', code: 'ENOENT' },
      ],
      skipped: [{ kind: 'project', reason: 'root-unavailable', projectId: 'proj_x', storageRootKey: 'node:/lost' }],
    };
    expect(configureProjectRoots.result.safeParse(result)).toMatchObject({ success: true, data: result });
    expect(configureProjectRoots.result.safeParse(undefined).success).toBe(false);
    expect(
      configureProjectRoots.result.safeParse({ ...result, roots: [{ ...result.roots[0], state: 'gone' }] }).success,
    ).toBe(false);
    expect(getRootStatuses.args.safeParse([]).success).toBe(true);
    expect(getRootStatuses.result.safeParse(result.roots).success).toBe(true);
    expect(recheckRoots.args.safeParse([]).success).toBe(true);
    expect(recheckRoots.args.safeParse([['node:/lost']]).success).toBe(true);
    expect(recheckRoots.result.safeParse(result.roots).success).toBe(true);
  });
});

describe('identity sweep lanes (fast path FW4)', () => {
  it('should take verifyAbsent with no options or with a lane, and refuse an unknown lane', () => {
    const { args } = fileSystemBridgeSchemas.calls.verifyAbsent;
    const projectId = 'proj_aaaaaaaaaaaaaaaaaaaaa';

    expect(args.safeParse([projectId]).success).toBe(true);
    expect(args.safeParse([projectId, { lane: 'background' }]).success).toBe(true);
    expect(args.safeParse([projectId, {}]).success).toBe(true);
    expect(args.safeParse([projectId, { lane: 'sweep' }]).success).toBe(true);
    expect(args.safeParse([projectId, { lane: 'interactive' }]).success).toBe(false);
    expect(args.safeParse([projectId, { lane: 'urgent' }]).success).toBe(false);
  });
});

/*
 * Project identity blueprint W2: a route's two keys cross the bridge as their kinds. `routeId` is additive, so a page
 * from before it, which sends none, routes by its project id's migrated key; a route id that is neither a minted key
 * nor the project id's own is refused. Discovery has no status that depends on another directory (I1), and a
 * `duplicate-id` entry from an authority from before that reads as the `valid` entry it now is.
 */
describe('route keys and discovery statuses (project identity W2)', () => {
  const projectId = 'proj_aaaaaaaaaaaaaaaaaaaaa';
  const otherProjectId = 'proj_bbbbbbbbbbbbbbbbbbbbb';
  const minted = 'wc_bound0000000000000000';
  const route = { backend: 'indexeddb', providerBasePath: 'bound' } as const;
  const configure = (projects: ReadonlyArray<Record<string, unknown>>) =>
    fileSystemBridgeSchemas.calls.configureProjectRoots.args.safeParse([{ projects, roots: [] }]);

  it('should route a configured project by its route id, defaulting to its project id for an older page', () => {
    expect(configure([{ ...route, projectId }])).toMatchObject({
      success: true,
      data: [{ projects: [{ routeId: projectId, projectId }] }],
    });
    expect(configure([{ ...route, routeId: minted, projectId }])).toMatchObject({
      success: true,
      data: [{ projects: [{ routeId: minted, projectId }] }],
    });
    /* A row whose keys do not parse crosses as it was sent, so the authority skips and reports it alone (B3). */
    for (const keys of [
      { routeId: otherProjectId, projectId },
      { routeId: 'wc_short', projectId },
      { projectId: 'p1' },
    ]) {
      expect(configure([{ ...route, ...keys }])).toMatchObject({
        success: true,
        data: [{ projects: [{ routeId: keys.routeId ?? keys.projectId, projectId: keys.projectId }] }],
      });
    }
  });

  /* Branded ids ID5: a webaccess route names its folder by the workspace id kind; one that does not read crosses as it
   * was sent, so the authority skips it alone, as no configured root has that id (B3). */
  it('should read a webaccess route by its workspace id, and pass one whose id does not read as it was sent', () => {
    const folder = { backend: 'webaccess', providerBasePath: 'bound', routeId: minted, projectId } as const;
    const workspaceId = 'wsp_folder00000000000000';

    expect(configure([{ ...folder, workspaceId: `${workspaceId}1` }])).toMatchObject({
      success: true,
      data: [{ projects: [{ workspaceId: `${workspaceId}1`, routeId: minted, projectId }] }],
    });
    expect(configure([{ ...folder, workspaceId: 'w-legacy' }])).toMatchObject({
      success: true,
      data: [{ projects: [{ workspaceId: 'w-legacy', routeId: minted, projectId }] }],
    });
  });

  it('should carry both keys on a route verification and a permanent delete', () => {
    const { verifyProjectRoute, permanentlyDeleteProjectDirectory } = fileSystemBridgeSchemas.calls;
    expect(verifyProjectRoute.args.parse([{ projectId }])).toEqual([{ routeId: projectId, projectId }]);
    expect(verifyProjectRoute.args.parse([{ routeId: minted, projectId }])).toEqual([{ routeId: minted, projectId }]);
    expect(verifyProjectRoute.args.safeParse([{ routeId: otherProjectId, projectId }]).success).toBe(false);
    const target = { providerBasePath: 'bound', scope: { backend: 'indexeddb' } };
    expect(permanentlyDeleteProjectDirectory.args.parse([{ ...target, routeId: minted, projectId }])).toMatchObject([
      { routeId: minted, projectId },
    ]);
    expect(permanentlyDeleteProjectDirectory.args.parse([{ ...target, projectId }])).toMatchObject([
      { routeId: projectId, projectId },
    ]);
    expect(
      permanentlyDeleteProjectDirectory.args.safeParse([{ ...target, routeId: otherProjectId, projectId }]).success,
    ).toBe(false);
  });

  it('should read a copy an older authority marked duplicate-id as valid', () => {
    const manifest = projectToManifest({
      name: 'Copy',
      description: '',
      tags: [],
      assets: { main: { entryPath: 'main.ts' } },
    });
    const locator = { backend: 'indexeddb', storageRootKey: 'indexeddb', relativeDirectory: 'copy' };
    const listing = fileSystemBridgeSchemas.calls.listProjectManifests.result.parse({
      entries: [{ status: 'duplicate-id', projectId, manifest, locator, modifiedAt: 5 }],
      roots: [],
    });
    expect(listing.entries).toMatchObject([{ status: 'valid', projectId, locator, modifiedAt: 5 }]);
  });
});

describe('archive ceilings', () => {
  it('carries a caller byte ceiling on both archive calls and refuses a malformed one', () => {
    const { archive, getScopedZippedDirectory } = fileSystemBridgeSchemas.calls;
    const scope = { backend: 'opfs' } as const;
    expect(archive.args.safeParse(['', { versionedOnly: true, maxBytes: 1024 }]).success).toBe(true);
    expect(archive.args.safeParse(['', { maxBytes: 0 }]).success).toBe(false);
    expect(archive.args.safeParse(['', { maxBytes: 1.5 }]).success).toBe(false);
    expect(getScopedZippedDirectory.args.safeParse(['dir', { scope, maxBytes: 1024 }]).success).toBe(true);
    expect(getScopedZippedDirectory.args.safeParse(['dir', { scope, maxBytes: -1 }]).success).toBe(false);
  });
});

describe('metadata-only stats (I3)', () => {
  it('accepts a stat with no facts, with known facts, and refuses a malformed count', () => {
    const listing = fileSystemBridgeSchemas.calls.readdirWithStats;
    const head = { name: 'large.txt', type: 'file', size: 2048, mtimeMs: 1 };
    expect(listing.args.safeParse(['']).success).toBe(true);
    expect(listing.args.safeParse(['', { content: 'head' }]).success).toBe(false);
    expect(listing.result.safeParse([head]).success).toBe(true);
    expect(listing.result.safeParse([{ ...head, contentKind: 'text' }]).success).toBe(true);
    expect(listing.result.safeParse([{ ...head, contentKind: 'text', lineCount: 3 }]).success).toBe(true);
    expect(listing.result.safeParse([{ ...head, contentKind: 'binary', lineCount: 3 }]).success).toBe(false);
    expect(listing.result.safeParse([{ ...head, lineCount: 3 }]).success).toBe(false);
    expect(fileSystemBridgeSchemas.calls.stat.args.safeParse(['large.txt']).success).toBe(true);
    expect(fileSystemBridgeSchemas.calls.stat.result.safeParse(head).success).toBe(true);
  });

  it('accepts a scoped tree listing holding an unmeasured file beside a folder', () => {
    const tree = fileSystemBridgeSchemas.calls.readScopedShallowDirectory.result;
    const folder = { id: '/heatx', name: 'heatx', size: 0, mtimeMs: 0, children: [] };
    const file = { id: '/.DS_Store', name: '.DS_Store', size: 6148, mtimeMs: 1 };
    expect(tree.safeParse([folder, file]).success).toBe(true);
    expect(tree.safeParse([folder, { ...file, contentKind: 'binary' }]).success).toBe(true);
    expect(tree.safeParse([{ ...file, lineCount: 3 }]).success).toBe(false);
    expect(tree.safeParse([{ ...folder, children: [file] }]).success).toBe(true);
  });
});

/* A literal, so a bump is a deliberate edit to this line and not a silent one:
 * every other assertion in the suite now reads the constant (G0-11). */
describe('reads a tree write holds (D10, STO-25)', () => {
  it('should carry every read that may wait for a landing as a long call, never under the ordinary deadline', () => {
    for (const method of ['readFile', 'readFileWithDigest', 'readRange', 'stat', 'lstat', 'exists', 'readdir']) {
      expect(Object.hasOwn(fileSystemLongCalls, method)).toBe(true);
      expect(Object.hasOwn(fileSystemBridgeSchemas.calls, method)).toBe(true);
    }
  });
});

describe('filesystem bridge protocol version', () => {
  it('should be 11', () => {
    expect(fileSystemBridgeProtocolVersion).toBe(11);
  });

  it('rejects a version 4 peer', () => {
    expect(() =>
      fileSystemBridgeSchemas.hello.parse({
        ...createFileSystemBridgeHello({
          state: 'ready',
          capabilities: { persistent: false, writable: true, quotaBased: false },
          watchable: false,
        }),
        v: 4,
      }),
    ).toThrow('protocol version mismatch');
  });

  const helloAt = (v: number) => ({
    ...createFileSystemBridgeHello({
      state: 'ready',
      capabilities: { persistent: false, writable: true, quotaBased: false },
      watchable: false,
    }),
    v,
  });

  it('rejects a version 8 hello, the protocol before long calls', () => {
    expect(() => fileSystemBridgeSchemas.hello.parse(helloAt(8))).toThrow(FileSystemBridgeProtocolVersionError);
    expect(fileSystemBridgeSchemas.hello.parse(helloAt(fileSystemBridgeProtocolVersion))).toMatchObject({ v: 11 });
  });

  it('rejects a version 9 hello, whose changedSince answers no epoch or removals', () => {
    expect(() => fileSystemBridgeSchemas.hello.parse(helloAt(9))).toThrow(FileSystemBridgeProtocolVersionError);
  });

  it('rejects a version 10 hello, whose checked writes take no digest', () => {
    expect(() => fileSystemBridgeSchemas.hello.parse(helloAt(10))).toThrow(FileSystemBridgeProtocolVersionError);
  });

  it('refuses a connection whose authority answers with a version 8 hello', async () => {
    const channel = new MessageChannel();
    const proxy = createTransferredFileSystemBridgeProxy(channel.port2 as unknown as MessagePortLike);
    channel.port1.postMessage({ v: 1, k: 'lh', o: 1, d: helloAt(8) });
    try {
      const refusal = await proxy.ready.then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(FileSystemBridgeProtocolVersionError);
      expect(refusal).toMatchObject({ expected: 11, received: 8, code: 'FILESYSTEM_BRIDGE_PROTOCOL_VERSION_MISMATCH' });
    } finally {
      proxy.dispose();
      channel.port1.close();
    }
  });
});

describe('@taucad/fs-bridge barrel', () => {
  it('exports createFileSystemBridgeHello', () => {
    expect(barrel.createFileSystemBridgeHello).toBe(createFileSystemBridgeHello);
  });
});

describe('filesystem bridge hello capabilities', () => {
  it('carries current provider durability', () => {
    const hello = createFileSystemBridgeHello({
      state: 'ready',
      capabilities: {
        persistent: true,
        writable: true,
        quotaBased: true,
        durability: 'exclusive-append',
      },
      watchable: false,
    });

    expect(fileSystemBridgeSchemas.hello.safeParse(hello)).toEqual({ success: true, data: hello });
  });

  it('still accepts a hello from before durability classes', () => {
    const legacy = {
      v: fileSystemBridgeProtocolVersion,
      state: 'ready',
      capabilities: { persistent: true, writable: true, quotaBased: true },
      watchable: false,
    };

    expect(fileSystemBridgeSchemas.hello.safeParse(legacy)).toMatchObject({ success: true });
  });
});

describe('filesystem bridge Zod schemas', () => {
  it('uses Zod validators in the existing WireValidator slots', () => {
    // PH22(c): this intentionally rejects WireValidator lookalikes so the retired DSL cannot regrow.
    expect(fileSystemBridgeSchemas.hello).toBeInstanceOf(z.ZodType);
    expect(fileSystemBridgeSchemas.calls.readFile.args).toBeInstanceOf(z.ZodType);
    expect(fileSystemBridgeSchemas.calls.readFile.result).toBeInstanceOf(z.ZodType);
    expect(fileSystemBridgeSchemas.listens.watch.event).toBeInstanceOf(z.ZodType);
  });

  it('preserves readFile result references', () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const text = 'hello';
    const parsedBytes = fileSystemBridgeSchemas.calls.readFile.result.safeParse(bytes);
    const parsedText = fileSystemBridgeSchemas.calls.readFile.result.safeParse(text);

    expect(parsedBytes.success).toBe(true);
    expect(parsedText.success).toBe(true);
    if (parsedBytes.success && parsedText.success) {
      expect(parsedBytes.data).toBe(bytes);
      expect(parsedText.data).toBe(text);
    }
  });

  it('preserves listTree result references', () => {
    const tree = [
      {
        id: '/',
        name: 'root',
        size: 0,
        mtimeMs: 1,
        children: [{ id: '/main.ts', name: 'main.ts', size: 4, mtimeMs: 1, contentKind: 'text', lineCount: 1 }],
      },
    ];

    const parsedShallowDirectory = fileSystemBridgeSchemas.calls.readScopedShallowDirectory.result.safeParse(tree);

    expect(parsedShallowDirectory.success).toBe(true);
    if (parsedShallowDirectory.success) {
      expect(parsedShallowDirectory.data).toBe(tree);
    }
  });

  it('preserves stat-batch result references', () => {
    const stats = [
      { type: 'file', path: 'main.ts', name: 'main.ts', size: 4, mtimeMs: 1, contentKind: 'text', lineCount: 1 },
    ] as const;
    /* Both spellings are the rooted surface's since W12d: `statTree` over the
     * root's index and `search` over the same one, masked by the view. */
    const parsedDirectoryStats = fileSystemBridgeSchemas.calls.statTree.result.safeParse(stats);
    const parsedSearchStats = fileSystemBridgeSchemas.calls.search.result.safeParse(stats);

    expect(parsedDirectoryStats.success).toBe(true);
    expect(parsedSearchStats.success).toBe(true);
    if (parsedDirectoryStats.success && parsedSearchStats.success) {
      expect(parsedDirectoryStats.data).toBe(stats);
      expect(parsedSearchStats.data).toBe(stats);
    }
  });

  it('preserves the rooted contents result references', () => {
    const contents = {
      'main.ts': new Uint8Array([1, 2, 3]),
      'nested/model.step': new Uint8Array([4, 5, 6]),
    };

    const parsed = fileSystemBridgeSchemas.calls.contents.result.safeParse(contents);

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toBe(contents);
    }
  });
});

describe('rooted machine settings wire records', () => {
  const record = {
    version: 1,
    typeId: 'fixture.cnc',
    activeProfile: 'roughing',
    profiles: {
      roughing: { name: 'Roughing', configurations: { 'fixture.toolpath': { version: '1.2', values: { feed: 600 } } } },
    },
  };
  it('should carry captured versioned transitions and refuse unsafe JSON, identities and missing profiles', () => {
    const call = fileSystemBridgeSchemas.calls.editMachineSettings;
    expect(
      call.args.safeParse([{ operationId: 'op-1', typeId: 'fixture.cnc', base: null, next: record }]).success,
    ).toBe(true);
    expect(fileSystemBridgeSchemas.calls.readMachineSettings.args.safeParse(['../escape']).success).toBe(false);
    for (const invalid of [
      { ...record, activeProfile: 'missing' },
      { ...record, version: 2 },
      {
        ...record,
        profiles: {
          roughing: {
            name: 'Roughing',
            configurations: { 'fixture.toolpath': { version: '1', values: { feed: Infinity } } },
          },
        },
      },
    ]) {
      expect(
        call.args.safeParse([{ operationId: 'op-1', typeId: 'fixture.cnc', base: null, next: invalid }]).success,
      ).toBe(false);
    }
  });
});

describe('digest-checked writes and digested reads on the wire (D17)', () => {
  const sha256 = 'a'.repeat(64);
  const { writeFileChecked, readFileWithDigest } = fileSystemBridgeSchemas.calls;

  it('should carry a digest precondition and refuse one that is not a lowercase SHA-256', () => {
    const input = (expectedSha256: string) => [
      { path: 'a.ts', data: 'x', preconditions: [{ path: 'a.ts', expectedSha256 }] },
    ];
    expect(writeFileChecked.args.parse(input(sha256))).toEqual(input(sha256));
    expect(writeFileChecked.args.safeParse(input('A'.repeat(64))).success).toBe(false);
    expect(writeFileChecked.args.safeParse(input('abc')).success).toBe(false);
  });

  it("should keep a result's digest and a conflict's digest", () => {
    const content = new Uint8Array([1]);
    expect(writeFileChecked.result.parse({ status: 'applied', content, sha256 })).toEqual({
      status: 'applied',
      content,
      sha256,
    });
    expect(
      writeFileChecked.result.parse({ status: 'conflict', conflicts: [{ path: 'a.ts', actual: content, sha256 }] }),
    ).toEqual({ status: 'conflict', conflicts: [{ path: 'a.ts', actual: content, sha256 }] });
  });

  it('should answer a digested read as bytes and a digest', () => {
    const data = new Uint8Array([1, 2]);
    expect(readFileWithDigest.args.safeParse(['a.ts']).success).toBe(true);
    expect(readFileWithDigest.result.parse({ data, sha256 })).toEqual({ data, sha256 });
    expect(readFileWithDigest.result.safeParse({ data, sha256: 'x' }).success).toBe(false);
  });
});
