import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { wrapMessagePort } from '@taucad/rpc';
import type { Port } from '@taucad/rpc';
import {
  ChangeEventBus,
  CrossTabCoordinator,
  EventCoalescer,
  MountTable,
  ProviderRegistry,
  ResourceQueue,
  RootedFileSystemError,
  tagEventOrigin,
  WorkspaceFileService,
  WorkspaceMutationError,
} from '@taucad/filesystem';
import { MemoryProvider } from '@taucad/filesystem/backend';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import type { ChangeSet, WatchEvent, WatchRequest, WorkspaceScope } from '@taucad/filesystem';
import type { ChangeEvent, PathChangeEvent } from '@taucad/types';
import { projectToManifest, projectIdSchema } from '@taucad/types';
import type { FileSystemBridgeHello, FileSystemBridgeProxy } from '@taucad/fs-bridge';
import {
  bindMutationContextForPort,
  consumableBytes,
  createFileSystemBridge,
  createFileSystemBridgeProxy,
  createTransferredFileSystemBridgeProxy,
  fileSystemBridgeProtocolVersion,
  fileSystemBridgeSchemas,
  filesystemBridgeConnectMessageType,
  openFileSystemBridge,
} from '@taucad/fs-bridge';
import { createBridgeCall, createBridgeServer } from '@taucad/rpc/bridge';
import {
  exposeFileSystem as exposeFileSystemPublic,
  exposeFileSystemForTesting as exposeFileSystem,
  workspaceBridgeService,
} from '#filesystem-bridge.js';
import { createFileSystemBridgeHello } from '#filesystem-bridge-protocol.js';
import { migratedWorkingCopyId } from '@taucad/project-core/project-id';

/** A project id and the route id every route has until working copies are minted (project identity blueprint W2). */
const routeKeys = (projectId: string) => {
  const parsed = projectIdSchema.parse(projectId);
  return { routeId: migratedWorkingCopyId(parsed), projectId: parsed };
};

const testBackend = 'memory';
const workspaceMutationErrorMarker = '__workspaceMutationError__';
const written = (path: string): ChangeEvent => ({ type: 'fileWritten', path, backend: testBackend });

function fsBridgePort(port: MessagePort, label: string): Port<unknown> {
  const wrapped = wrapMessagePort<unknown>(port, { label });
  if (wrapped.start !== undefined) {
    wrapped.start();
  }
  return wrapped;
}

it('carries metadata rows that hold only the facts already known (I3)', async () => {
  const channel = new MessageChannel();
  const row = { name: 'large.txt', type: 'file', size: 2048, mtimeMs: 1 };
  const server = createBridgeServer(
    { readdirWithStats: async () => [row], stat: async () => row },
    fsBridgePort(channel.port1, 'listing-server'),
    {
      hello: createFileSystemBridgeHello({
        state: 'ready',
        capabilities: { persistent: false, writable: true, quotaBased: false },
        watchable: false,
      }),
      protocolSchemas: fileSystemBridgeSchemas,
    },
  );
  const proxy = createFileSystemBridgeProxy({
    port: fsBridgePort(channel.port2, 'listing-client'),
    dispose: () => {
      channel.port2.close();
    },
  });
  try {
    await expect(proxy.readdirWithStats('')).resolves.toEqual([row]);
    await expect(proxy.stat('large.txt')).resolves.toEqual(row);
  } finally {
    proxy.dispose();
    server.dispose();
    channel.port1.close();
  }
});

/**
 * A proxy over a bridge server that answers only `commitPendingProjectDirectory`.
 * `silence` makes the server hang the way a wedged authority does: its port
 * stays open and it sends nothing more, heartbeats included.
 */
function pendingCommitBridge(
  label: string,
  commitPendingProjectDirectory: (input: unknown) => Promise<unknown>,
): { proxy: FileSystemBridgeProxy; close: () => void; silence: () => void } {
  const channel = new MessageChannel();
  const served = fsBridgePort(channel.port1, `${label}-server`);
  let silent = false;
  const serverPort: Port<unknown> = {
    ...served,
    postMessage(data, transfer) {
      if (!silent) {
        served.postMessage(data, transfer);
      }
    },
  };
  createBridgeServer({ commitPendingProjectDirectory }, serverPort, {
    hello: createFileSystemBridgeHello({
      state: 'ready',
      capabilities: { persistent: false, writable: true, quotaBased: false, durability: 'ephemeral' },
      watchable: false,
    }),
    protocolSchemas: fileSystemBridgeSchemas,
  });
  const proxy = createFileSystemBridgeProxy({
    port: fsBridgePort(channel.port2, `${label}-client`),
    dispose: channel.port2.close.bind(channel.port2),
  });
  const close = (): void => {
    proxy.dispose();
    channel.port1.close();
    vi.useRealTimers();
  };
  return {
    proxy,
    close,
    silence() {
      silent = true;
    },
  };
}

function firstFailedBulkMoveError(result: unknown): unknown {
  if (typeof result !== 'object' || result === null) {
    return undefined;
  }
  const { failed } = result as { readonly failed?: unknown };
  if (!Array.isArray(failed)) {
    return undefined;
  }
  return (failed[0] as { readonly error?: unknown } | undefined)?.error;
}

/**
 * Build a fresh fake handler object containing every mutating method
 * plus the common reads. Each method is a typed `vi.fn<…>()` so tests
 * can call it directly via the wrapper and inspect `.mock.calls`.
 */
type AnyAsync = (...args: unknown[]) => Promise<unknown>;
function makeMutatingFakeHandlers() {
  return {
    writeFile: vi.fn<AnyAsync>().mockResolvedValue(undefined),
    writeFileChecked: vi.fn<AnyAsync>().mockResolvedValue({ status: 'applied', content: new Uint8Array([1]) }),
    appendFile: vi.fn<AnyAsync>().mockResolvedValue(undefined),
    writeFiles: vi.fn<AnyAsync>().mockResolvedValue(undefined),
    mkdir: vi.fn<AnyAsync>().mockResolvedValue(undefined),
    move: vi.fn<AnyAsync>().mockResolvedValue({ type: 'file', size: 0, mtimeMs: 0 }),
    bulkMove: vi.fn<AnyAsync>().mockResolvedValue({ moved: [], failed: [] }),
    canMove: vi.fn<AnyAsync>().mockResolvedValue(true),
    canRename: vi.fn<AnyAsync>().mockResolvedValue(true),
    canCreate: vi.fn<AnyAsync>().mockResolvedValue(true),
    canDelete: vi.fn<AnyAsync>().mockResolvedValue(true),
    unlink: vi.fn<AnyAsync>().mockResolvedValue(undefined),
    rmdir: vi.fn<AnyAsync>().mockResolvedValue(undefined),
    commitPendingProjectDirectory: vi.fn<AnyAsync>().mockResolvedValue({ status: 'committed' }),
    readFile: vi.fn<AnyAsync>().mockResolvedValue(new Uint8Array()),
    readdir: vi.fn<AnyAsync>().mockResolvedValue([]),
    stat: vi.fn<AnyAsync>().mockResolvedValue({ type: 'file', size: 0, mtimeMs: 0 }),
    lstat: vi.fn<AnyAsync>().mockResolvedValue({ type: 'file', size: 0, mtimeMs: 0 }),
    exists: vi.fn<AnyAsync>().mockResolvedValue(false),
  };
}

describe('bindMutationContextForPort', () => {
  const mutationContext = { originClientId: 'port_test_abc' };

  describe('mutating-method context injection', () => {
    it('writeFile(path, data) lands as service.writeFile(path, data, context)', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      const data = new TextEncoder().encode('hi');
      await wrapper.writeFile('/x.txt', data);
      expect(handlers.writeFile).toHaveBeenCalledTimes(1);
      expect(handlers.writeFile.mock.calls[0]).toEqual(['/x.txt', data, mutationContext]);
    });

    it('writeFileChecked(input) lands as service.writeFileChecked(input, context)', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      const input = { path: '/x.txt', data: 'new', preconditions: [{ path: '/x.txt', expected: 'old' }] };
      await wrapper.writeFileChecked(input);
      expect(handlers.writeFileChecked.mock.calls[0]).toEqual([input, mutationContext]);
    });

    it('appendFile(path, data) lands as service.appendFile(path, data, context)', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      const data = new TextEncoder().encode('tail');
      await wrapper.appendFile('/x.txt', data);
      expect(handlers.appendFile.mock.calls[0]).toEqual(['/x.txt', data, mutationContext]);
    });

    it('writeFiles(files) lands as service.writeFiles(files, context)', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      // Path-keyed map; constructed via fromEntries to keep the linter
      // (which insists on strictCamelCase property names) happy with
      // these absolute paths.
      const files = Object.fromEntries([['/a.txt', { content: 'hi' }]]);
      await wrapper.writeFiles(files);
      expect(handlers.writeFiles).toHaveBeenCalledTimes(1);
      expect(handlers.writeFiles.mock.calls[0]).toEqual([files, mutationContext]);
    });

    it('mkdir(path) lands as service.mkdir(path, undefined, context)', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      await wrapper.mkdir('/d');
      expect(handlers.mkdir).toHaveBeenCalledTimes(1);
      expect(handlers.mkdir.mock.calls[0]).toEqual(['/d', undefined, mutationContext]);
    });

    it('mkdir(path, { recursive: true }) preserves the options bag and appends context', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      await wrapper.mkdir('/d', { recursive: true });
      expect(handlers.mkdir.mock.calls[0]).toEqual(['/d', { recursive: true }, mutationContext]);
    });

    it('move(source, target) lands as service.move(source, target, context)', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      await wrapper.move('/a', '/b');
      expect(handlers.move.mock.calls[0]).toEqual(['/a', '/b', mutationContext]);
    });

    it('bulkMove serializes failed WorkspaceMutationError instances before they cross the bridge', async () => {
      const handlers = makeMutatingFakeHandlers();
      const error = new WorkspaceMutationError('NAME_EXISTS', '/b', { target: '/b' });
      handlers.bulkMove.mockResolvedValueOnce({
        moved: [],
        failed: [{ edit: { source: '/a', target: '/b' }, error }],
      });

      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      const result = await wrapper.bulkMove([{ source: '/a', target: '/b' }]);
      const firstError = firstFailedBulkMoveError(result);

      expect(handlers.bulkMove.mock.calls[0]).toEqual([[{ source: '/a', target: '/b' }], mutationContext]);
      expect(firstError).toEqual({
        [workspaceMutationErrorMarker]: true,
        name: 'WorkspaceMutationError',
        code: 'NAME_EXISTS',
        path: '/b',
        target: '/b',
        message: "A file or folder already exists at '/b'.",
      });
      expect(firstError).not.toBeInstanceOf(WorkspaceMutationError);
    });

    it('unlink(path) lands as service.unlink(path, context)', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      await wrapper.unlink('/x.txt');
      expect(handlers.unlink.mock.calls[0]).toEqual(['/x.txt', mutationContext]);
    });

    it('rmdir(path) lands as service.rmdir(path, undefined, context)', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      await wrapper.rmdir('/d');
      expect(handlers.rmdir.mock.calls[0]).toEqual(['/d', undefined, mutationContext]);
    });

    it('rmdir(path, { recursive: true }) preserves the options bag and appends context', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      const options = { recursive: true };
      await wrapper.rmdir('/d', options);
      expect(handlers.rmdir.mock.calls[0]).toEqual(['/d', options, mutationContext]);
    });

    it('commitPendingProjectDirectory(input) appends the mutation context', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      const input: Parameters<typeof wrapper.commitPendingProjectDirectory>[0] = {
        projectId: 'proj_ppppppppppppppppppppp',
        providerBasePath: 'pending',
        scope: { backend: 'memory', storageRootKey: 'memory:0' },
        files: { 'main.ts': { content: new Uint8Array([1]) } },
        manifest: new Uint8Array([2]),
      };

      await wrapper.commitPendingProjectDirectory(input);

      expect(handlers.commitPendingProjectDirectory.mock.calls[0]).toEqual([input, mutationContext]);
    });
  });

  describe('non-mutating passthrough — must NOT inject context', () => {
    it('readFile(path) calls service.readFile with exactly one argument', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      await wrapper.readFile('/x.ts');
      expect(handlers.readFile).toHaveBeenCalledTimes(1);
      expect(handlers.readFile.mock.calls[0]).toHaveLength(1);
      expect(handlers.readFile.mock.calls[0]).toEqual(['/x.ts']);
    });

    it('readFile(path, "utf8") calls service.readFile with exactly two arguments', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      await wrapper.readFile('/x.ts', 'utf8');
      expect(handlers.readFile.mock.calls[0]).toHaveLength(2);
      expect(handlers.readFile.mock.calls[0]).toEqual(['/x.ts', 'utf8']);
    });

    it('readdir, stat, lstat, exists forward exactly the caller args (no context appended)', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapper = bindMutationContextForPort(handlers, mutationContext);
      await wrapper.readdir('/');
      await wrapper.stat('/a');
      await wrapper.lstat('/b');
      await wrapper.exists('/c');
      expect(handlers.readdir.mock.calls[0]).toEqual(['/']);
      expect(handlers.stat.mock.calls[0]).toEqual(['/a']);
      expect(handlers.lstat.mock.calls[0]).toEqual(['/b']);
      expect(handlers.exists.mock.calls[0]).toEqual(['/c']);
    });

    it('preflight methods do not inject context and serialize WorkspaceMutationError results', async () => {
      const handlers = makeMutatingFakeHandlers();
      handlers.canMove.mockResolvedValueOnce(new WorkspaceMutationError('NAME_EXISTS', '/b', { target: '/b' }));
      handlers.canRename.mockResolvedValueOnce(new WorkspaceMutationError('INVALID_NAME', 'bad/name'));
      handlers.canCreate.mockResolvedValueOnce(
        new WorkspaceMutationError('BUNDLED_TYPES_WORKSPACE', '/node_modules/x'),
      );
      handlers.canDelete.mockResolvedValueOnce(new WorkspaceMutationError('NOT_FOUND', '/gone'));

      const wrapper = bindMutationContextForPort(handlers, mutationContext);

      await expect(wrapper.canMove('/a', '/b')).resolves.toMatchObject({
        [workspaceMutationErrorMarker]: true,
        code: 'NAME_EXISTS',
        path: '/b',
        target: '/b',
      });
      await expect(wrapper.canRename('/a', 'bad/name')).resolves.toMatchObject({
        [workspaceMutationErrorMarker]: true,
        code: 'INVALID_NAME',
        path: 'bad/name',
      });
      await expect(wrapper.canCreate('/node_modules/x', 'file')).resolves.toMatchObject({
        [workspaceMutationErrorMarker]: true,
        code: 'BUNDLED_TYPES_WORKSPACE',
        path: '/node_modules/x',
      });
      await expect(wrapper.canDelete('/gone')).resolves.toMatchObject({
        [workspaceMutationErrorMarker]: true,
        code: 'NOT_FOUND',
        path: '/gone',
      });

      expect(handlers.canMove.mock.calls[0]).toEqual(['/a', '/b']);
      expect(handlers.canRename.mock.calls[0]).toEqual(['/a', 'bad/name']);
      expect(handlers.canCreate.mock.calls[0]).toEqual(['/node_modules/x', 'file']);
      expect(handlers.canDelete.mock.calls[0]).toEqual(['/gone']);
    });
  });

  describe('prototype-method `this` binding', () => {
    it('binds prototype methods to the real target so `this` is never the proxy', () => {
      // A class with a JS `#private` field — accessing `#secret` via a
      // proxy receiver throws TypeError in V8, which is exactly the
      // failure mode the wrapper's `.bind(target)` guards against.
      // The non-literal initialiser keeps the linter quiet about
      // class-literal-property-style without changing the semantics.
      const seedId = `service-${Date.now()}`;
      class FakeService {
        public readonly id: string = seedId;
        readonly #secret: string = `hush-${seedId}`;
        public reveal(): string {
          return this.#secret;
        }
        public who(): string {
          return this.id;
        }
      }
      const service = new FakeService();
      const wrapper = bindMutationContextForPort(service, mutationContext);
      // Without `.bind(target)` in the proxy, these would TypeError on
      // the `#secret` access because `this` would be the proxy.
      expect(wrapper.reveal()).toBe(`hush-${seedId}`);
      expect(wrapper.who()).toBe(seedId);
    });

    it('non-function properties pass through unchanged', () => {
      const service = { id: 'x', count: 42, nested: { a: 1 } };
      const wrapper = bindMutationContextForPort(service, mutationContext);
      expect(wrapper.id).toBe('x');
      expect(wrapper.count).toBe(42);
      expect(wrapper.nested).toBe(service.nested);
    });
  });

  describe('partial-handler safety', () => {
    it('does NOT synthesise mutating methods on a partial handler that lacks them', () => {
      const partial = { readFile: vi.fn<AnyAsync>().mockResolvedValue(new Uint8Array()) };
      const wrapper = bindMutationContextForPort(partial, mutationContext);
      expect('writeFile' in wrapper).toBe(false);
      expect('unlink' in wrapper).toBe(false);
      expect((wrapper as { writeFile?: unknown }).writeFile).toBeUndefined();
      expect((wrapper as { unlink?: unknown }).unlink).toBeUndefined();
    });

    it('still proxies non-mutating reads on a partial handler', async () => {
      const partial = { readFile: vi.fn<AnyAsync>().mockResolvedValue(new Uint8Array([1, 2, 3])) };
      const wrapper = bindMutationContextForPort(partial, mutationContext);
      const result: unknown = await wrapper.readFile('/x');
      expect(result).toEqual(new Uint8Array([1, 2, 3]));
      expect(partial.readFile.mock.calls[0]).toEqual(['/x']);
    });
  });

  describe('distinct port contexts', () => {
    it('two wrappers around the same service carry independent contexts', async () => {
      const handlers = makeMutatingFakeHandlers();
      const wrapperA = bindMutationContextForPort(handlers, { originClientId: 'port_A' });
      const wrapperB = bindMutationContextForPort(handlers, { originClientId: 'port_B' });
      await wrapperA.unlink('/a');
      await wrapperB.unlink('/b');
      expect(handlers.unlink.mock.calls[0]).toEqual(['/a', { originClientId: 'port_A' }]);
      expect(handlers.unlink.mock.calls[1]).toEqual(['/b', { originClientId: 'port_B' }]);
    });
  });
});

describe('createFileSystemBridge', () => {
  it('should close its port on dispose without sending a non-protocol frame', () => {
    const postSpy = vi.spyOn(MessagePort.prototype, 'postMessage');
    const closeSpy = vi.spyOn(MessagePort.prototype, 'close');
    try {
      const worker = {
        postMessage: vi.fn(),
      } as unknown as Worker;

      const handle = createFileSystemBridge(worker);
      handle.dispose();

      expect(postSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'disconnect' }));
      expect(closeSpy).toHaveBeenCalled();
    } finally {
      postSpy.mockRestore();
      closeSpy.mockRestore();
    }
  });

  it('sends a rooted connection’s background lane in its envelope, and no lane for an interactive or unrooted one (FW4)', () => {
    const postMessage = vi.fn<(message: unknown, transfer: Transferable[]) => void>();
    const worker = { postMessage } as unknown as Worker;

    const background = openFileSystemBridge(worker, { root: '/projects/alpha', consumer: 'user', lane: 'background' });
    const interactive = openFileSystemBridge(worker, {
      root: '/projects/alpha',
      consumer: 'user',
      lane: 'interactive',
    });
    const workspace = openFileSystemBridge(worker);

    expect(postMessage.mock.calls.map(([envelope]) => (envelope as { lane?: unknown }).lane)).toEqual([
      'background',
      undefined,
      undefined,
    ]);
    background.dispose();
    interactive.dispose();
    workspace.dispose();
  });

  it('sends the requested root and its consumer in the trusted connection envelope', () => {
    const postMessage = vi.fn<(message: unknown, transfer: Transferable[]) => void>();
    const worker = { postMessage } as unknown as Worker;

    const handle = createFileSystemBridge(worker, { root: '/projects/alpha', consumer: 'user' });

    expect(postMessage).toHaveBeenCalledOnce();
    const [envelope, transfer] = postMessage.mock.calls[0]!;
    expect(envelope).toMatchObject({
      v: fileSystemBridgeProtocolVersion,
      type: filesystemBridgeConnectMessageType,
      root: '/projects/alpha',
      consumer: 'user',
    });
    const { port } = envelope as { readonly port: unknown };
    expect(port).toBeInstanceOf(MessagePort);
    expect(transfer).toEqual([port]);
    handle.dispose();
  });
});

describe('createFileSystemBridgeProxy', () => {
  /* The other half of the W2 pairing: a worker left over from before the deploy
   * answers with a version-1 hello, and the client refuses it with the typed
   * protocol error rather than hanging or reporting a blank success. */
  it('should reject a version-1 hello from a stale server with the typed protocol error', async () => {
    const channel = new MessageChannel();
    const staleHello = {
      v: 1,
      state: 'ready',
      capabilities: { persistent: false, writable: true, quotaBased: false, durability: 'ephemeral' },
      watchable: false,
    } as unknown as FileSystemBridgeHello;
    createBridgeServer({ exists: async () => true }, fsBridgePort(channel.port1, 'fs-bridge-stale-hello-server'), {
      hello: staleHello,
      protocolSchemas: fileSystemBridgeSchemas,
    });
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-stale-hello-client'),
      dispose: () => {
        channel.port2.close();
      },
    });

    await expect(proxy.ready).rejects.toMatchObject({ code: 'FILESYSTEM_BRIDGE_PROTOCOL_VERSION_MISMATCH' });

    proxy.dispose();
    channel.port1.close();
  });

  /* React's development render log diffs old props by reading `$$typeof`; a
   * client disposed on a re-root is still the old prop, and a throw there aborts
   * the commit that brings the new client in. */
  it('should answer a disposed proxy probed for `$$typeof` with undefined', () => {
    const channel = new MessageChannel();
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-disposed-probe-client'),
      dispose: () => {
        channel.port2.close();
      },
    });
    proxy.dispose();

    expect(Reflect.get(proxy, '$$typeof')).toBeUndefined();
    channel.port1.close();
  });

  it('rejects malformed method arguments before a mutating handler runs', async () => {
    const channel = new MessageChannel();
    const writeFile = vi.fn();
    createBridgeServer({ writeFile }, fsBridgePort(channel.port1, 'fs-bridge-invalid-args-server'), {
      hello: createFileSystemBridgeHello({
        state: 'ready',
        capabilities: { persistent: false, writable: true, quotaBased: false, durability: 'ephemeral' },
        watchable: false,
      }),
      protocolSchemas: fileSystemBridgeSchemas,
    });
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-invalid-args-client'),
      dispose: () => {
        channel.port2.close();
      },
    });

    await expect(proxy.writeFile('main.ts', 42 as unknown as string)).rejects.toThrow(/server-call-args 'writeFile'/);
    expect(writeFile).not.toHaveBeenCalled();
    proxy.dispose();
  });

  it('rejects malformed method results before resolving the client call', async () => {
    const channel = new MessageChannel();
    createBridgeServer({ exists: async () => 'yes' }, fsBridgePort(channel.port1, 'fs-bridge-invalid-result-server'), {
      hello: createFileSystemBridgeHello({
        state: 'ready',
        capabilities: { persistent: false, writable: true, quotaBased: false, durability: 'ephemeral' },
        watchable: false,
      }),
      protocolSchemas: fileSystemBridgeSchemas,
    });
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-invalid-result-client'),
      dispose: () => {
        channel.port2.close();
      },
    });

    await expect(proxy.exists('main.ts')).rejects.toMatchObject({
      name: 'WireValidationError',
      site: 'client-call-result',
      entry: 'exists',
    });
    proxy.dispose();
  });

  it('rejects malformed nested project-root arguments before the handler runs', async () => {
    const channel = new MessageChannel();
    const configureProjectRoots = vi.fn();
    createBridgeServer(
      { configureProjectRoots },
      fsBridgePort(channel.port1, 'fs-bridge-invalid-project-roots-server'),
      {
        hello: createFileSystemBridgeHello({ state: 'workspace', watchable: false }),
        protocolSchemas: fileSystemBridgeSchemas,
      },
    );
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-invalid-project-roots-client'),
      dispose: () => {
        channel.port2.close();
      },
    });

    await expect(
      proxy.configureProjectRoots({
        projects: [{ backend: 'ftp' }],
        roots: [],
      } as unknown as Parameters<typeof proxy.configureProjectRoots>[0]),
    ).rejects.toThrow(/server-call-args 'configureProjectRoots'/);
    expect(configureProjectRoots).not.toHaveBeenCalled();
    proxy.dispose();
  });

  it('rejects unknown permanent-delete result modes before client resolution', async () => {
    const channel = new MessageChannel();
    createBridgeServer(
      { permanentlyDeleteProjectDirectory: async () => ({ status: 'surprise' }) },
      fsBridgePort(channel.port1, 'fs-bridge-invalid-delete-result-server'),
      {
        hello: createFileSystemBridgeHello({ state: 'workspace', watchable: false }),
        protocolSchemas: fileSystemBridgeSchemas,
      },
    );
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-invalid-delete-result-client'),
      dispose: () => {
        channel.port2.close();
      },
    });

    await expect(
      proxy.permanentlyDeleteProjectDirectory({
        ...routeKeys('proj_000000000000000000000'),
        providerBasePath: 'project',
        scope: { backend: 'indexeddb' },
      }),
    ).rejects.toMatchObject({
      name: 'WireValidationError',
      site: 'client-call-result',
      entry: 'permanentlyDeleteProjectDirectory',
    });
    proxy.dispose();
  });

  it('rejects unknown project-discovery result modes before client resolution', async () => {
    const channel = new MessageChannel();
    createBridgeServer(
      { listProjectManifests: async () => ({ entries: [{ status: 'surprise' }], roots: [] }) },
      fsBridgePort(channel.port1, 'fs-bridge-invalid-discovery-result-server'),
      {
        hello: createFileSystemBridgeHello({ state: 'workspace', watchable: false }),
        protocolSchemas: fileSystemBridgeSchemas,
      },
    );
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-invalid-discovery-result-client'),
      dispose: () => {
        channel.port2.close();
      },
    });

    await expect(proxy.listProjectManifests()).rejects.toMatchObject({
      name: 'WireValidationError',
      site: 'client-call-result',
      entry: 'listProjectManifests',
    });
    proxy.dispose();
  });

  it('carries the directory a project verification read, and an answer that names none', async () => {
    const channel = new MessageChannel();
    const verified = {
      status: 'verified',
      project: {
        projectId: 'proj_aaaaaaaaaaaaaaaaaaaaa',
        manifest: projectToManifest({ name: 'P', description: '', tags: [], assets: {} }),
      },
      storageRootKey: 'opfs',
      providerBasePath: 'p',
    } as const;
    let answer: unknown = verified;
    createBridgeServer(
      { verifyProjectRoute: async () => answer },
      fsBridgePort(channel.port1, 'fs-bridge-verification-result-server'),
      {
        hello: createFileSystemBridgeHello({ state: 'workspace', watchable: false }),
        protocolSchemas: fileSystemBridgeSchemas,
      },
    );
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-verification-result-client'),
      dispose: () => {
        channel.port2.close();
      },
    });

    await expect(proxy.verifyProjectRoute(routeKeys('proj_aaaaaaaaaaaaaaaaaaaaa'))).resolves.toEqual(verified);
    /* An authority from before the directory was sent still answers; its proof names no copy. */
    const { storageRootKey: _storageRootKey, providerBasePath: _providerBasePath, ...older } = verified;
    answer = older;
    await expect(proxy.verifyProjectRoute(routeKeys('proj_aaaaaaaaaaaaaaaaaaaaa'))).resolves.toEqual(older);
    proxy.dispose();
  });

  /* Fast-path FW3: one additive workspace method, and two optional fields on the delete's answer. */
  it('carries a probe of known locations, and a delete answer with or without what remains', async () => {
    const channel = new MessageChannel();
    const locator = { backend: 'opfs', storageRootKey: 'opfs', relativeDirectory: 'p' } as const;
    const probe = { locations: [{ locator, status: 'held' }], names: ['p', 'q'] } as const;
    let deleted: unknown = { status: 'deleted', remaining: [locator] };
    createBridgeServer(
      {
        probeProjectDirectories: async () => probe,
        permanentlyDeleteProjectDirectory: async () => deleted,
      },
      fsBridgePort(channel.port1, 'fs-bridge-probe-server'),
      {
        hello: createFileSystemBridgeHello({ state: 'workspace', watchable: false }),
        protocolSchemas: fileSystemBridgeSchemas,
      },
    );
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-probe-client'),
      dispose: () => {
        channel.port2.close();
      },
    });
    const input = {
      ...routeKeys('proj_aaaaaaaaaaaaaaaaaaaaa'),
      providerBasePath: 'q',
      scope: { backend: 'opfs' },
      copy: true,
      locations: [locator],
    } as const;

    await expect(
      proxy.probeProjectDirectories({
        projectId: projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa'),
        locators: [locator],
        known: true,
      }),
    ).resolves.toEqual(probe);
    await expect(proxy.permanentlyDeleteProjectDirectory(input)).resolves.toEqual(deleted);
    deleted = { status: 'copy-unproven', reason: 'unknown' };
    await expect(proxy.permanentlyDeleteProjectDirectory(input)).resolves.toEqual(deleted);
    /* An authority from before FW3 answers neither field; the caller reads that as no proof. */
    deleted = { status: 'deleted' };
    await expect(proxy.permanentlyDeleteProjectDirectory(input)).resolves.toEqual(deleted);
    proxy.dispose();
  });

  it('rejects unknown project-verification result modes before client resolution', async () => {
    const channel = new MessageChannel();
    createBridgeServer(
      { verifyProjectRoute: async () => ({ status: 'surprise' }) },
      fsBridgePort(channel.port1, 'fs-bridge-invalid-verification-result-server'),
      {
        hello: createFileSystemBridgeHello({ state: 'workspace', watchable: false }),
        protocolSchemas: fileSystemBridgeSchemas,
      },
    );
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-invalid-verification-result-client'),
      dispose: () => {
        channel.port2.close();
      },
    });

    await expect(proxy.verifyProjectRoute(routeKeys('proj_aaaaaaaaaaaaaaaaaaaaa'))).rejects.toMatchObject({
      name: 'WireValidationError',
      site: 'client-call-result',
      entry: 'verifyProjectRoute',
    });
    proxy.dispose();
  });

  it('rejects unknown workspace mutation error codes before client resolution', async () => {
    const channel = new MessageChannel();
    createBridgeServer(
      { canDelete: async () => ({ code: 'SURPRISE', path: '/main.ts', message: 'surprise' }) },
      fsBridgePort(channel.port1, 'fs-bridge-invalid-mutation-result-server'),
      {
        hello: createFileSystemBridgeHello({ state: 'workspace', watchable: false }),
        protocolSchemas: fileSystemBridgeSchemas,
      },
    );
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-invalid-mutation-result-client'),
      dispose: () => {
        channel.port2.close();
      },
    });

    await expect(proxy.canDelete('main.ts')).rejects.toMatchObject({
      name: 'WireValidationError',
      site: 'client-call-result',
      entry: 'canDelete',
    });
    proxy.dispose();
  });

  it('rejects malformed watch requests before registering the server watcher', async () => {
    const channel = new MessageChannel();
    const watch = vi.fn(() => () => undefined);
    createBridgeServer({ watch }, fsBridgePort(channel.port1, 'fs-bridge-invalid-watch-request-server'), {
      hello: createFileSystemBridgeHello({
        state: 'ready',
        capabilities: { persistent: false, writable: true, quotaBased: false, durability: 'ephemeral' },
        watchable: true,
      }),
      protocolSchemas: fileSystemBridgeSchemas,
    });
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-invalid-watch-request-client'),
      dispose: () => {
        channel.port2.close();
      },
    });

    const subscription = proxy.watchReady({ paths: [42 as unknown as string] }, vi.fn());
    await expect(subscription.ready).rejects.toThrow(/server-listen-args 'watch'/);
    expect(watch).not.toHaveBeenCalled();
    proxy.dispose();
  });

  it('rejects malformed watch events before invoking the client handler', async () => {
    const channel = new MessageChannel();
    createBridgeServer(
      {
        watch(_request: WatchRequest, handler: (event: unknown) => void): () => void {
          handler({ type: 'change', path: 42 });
          return () => undefined;
        },
      },
      fsBridgePort(channel.port1, 'fs-bridge-invalid-watch-event-server'),
      {
        hello: createFileSystemBridgeHello({
          state: 'ready',
          capabilities: { persistent: false, writable: true, quotaBased: false, durability: 'ephemeral' },
          watchable: true,
        }),
        protocolSchemas: fileSystemBridgeSchemas,
      },
    );
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-invalid-watch-event-client'),
      dispose: () => {
        channel.port2.close();
      },
    });
    const handler = vi.fn();

    const subscription = proxy.watchReady({ paths: ['main.ts'] }, handler);
    await subscription.ready;
    await expect(subscription.closed).rejects.toMatchObject({
      name: 'WireValidationError',
      site: 'client-listen-event',
      entry: 'watch',
    });
    expect(handler).not.toHaveBeenCalled();
    proxy.dispose();
  });

  it('clones pending-commit bytes before transfer and outlives the default bridge deadline', async () => {
    vi.useFakeTimers();
    let resolveCommit!: () => void;
    const commitGate = new Promise<void>((resolve) => {
      resolveCommit = resolve;
    });
    const received = vi.fn();
    const { proxy, close } = pendingCommitBridge('fs-bridge-pending-commit', async (input) => {
      received(input);
      await commitGate;
      return { status: 'committed' };
    });
    const content = new Uint8Array([1, 2, 3]);
    const manifest = new Uint8Array([4, 5, 6]);

    try {
      await proxy.ready;
      const pending = proxy.commitPendingProjectDirectory({
        projectId: projectIdSchema.parse('proj_ppppppppppppppppppppp'),
        providerBasePath: 'pending',
        scope: { backend: 'indexeddb' },
        files: { 'main.ts': { content } },
        manifest,
      });

      await vi.advanceTimersByTimeAsync(30_001);
      expect(content).toEqual(new Uint8Array([1, 2, 3]));
      expect(manifest).toEqual(new Uint8Array([4, 5, 6]));
      resolveCommit();
      await expect(pending).resolves.toEqual({ status: 'committed' });
      expect(received).toHaveBeenCalledOnce();
    } finally {
      close();
    }
  });

  /*
   * A commit is a long call (W10, I10): no wall-clock deadline classifies it
   * failed while the authority still works on it, however long that takes,
   * and an authority that stops answering fails it after one liveness window.
   */
  it('should keep a commit pending while its authority heartbeats, past the old five-minute deadline', async () => {
    vi.useFakeTimers();
    let resolveCommit!: () => void;
    const commitGate = new Promise<void>((resolve) => {
      resolveCommit = resolve;
    });
    const { proxy, close } = pendingCommitBridge('fs-bridge-long-commit', async () => {
      await commitGate;
      return { status: 'committed' };
    });

    try {
      await proxy.ready;
      let outcome: 'pending' | 'settled' = 'pending';
      const pending = proxy.commitPendingProjectDirectory({
        projectId: projectIdSchema.parse('proj_ppppppppppppppppppppp'),
        providerBasePath: 'pending',
        scope: { backend: 'indexeddb' },
        files: { 'main.ts': { content: new Uint8Array([1, 2, 3]) } },
        manifest: new Uint8Array([4, 5, 6]),
      });
      const observe = async (): Promise<void> => {
        try {
          await pending;
        } finally {
          outcome = 'settled';
        }
      };
      void observe();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(outcome).toBe('pending');
      resolveCommit();
      await expect(pending).resolves.toEqual({ status: 'committed' });
    } finally {
      close();
    }
  });

  it('should fail a commit whose authority stops answering with PEER_UNRESPONSIVE', async () => {
    vi.useFakeTimers();
    // `Promise.race([])` never settles; `silence` then wedges the whole authority.
    const { proxy, close, silence } = pendingCommitBridge('fs-bridge-stalled-commit', async () =>
      Promise.race<never>([]),
    );

    try {
      // `ready` first, or the channel's 30 s hello deadline closes it instead.
      await proxy.ready;
      const pending = proxy.commitPendingProjectDirectory({
        projectId: projectIdSchema.parse('proj_ppppppppppppppppppppp'),
        providerBasePath: 'pending',
        scope: { backend: 'indexeddb' },
        files: { 'main.ts': { content: new Uint8Array([1, 2, 3]) } },
        manifest: new Uint8Array([4, 5, 6]),
      });

      // Attached before the clock moves: an unhandled rejection inside
      // `advanceTimersByTimeAsync` fails the run.
      const rejection = expect(pending).rejects.toMatchObject({ code: 'PEER_UNRESPONSIVE' });
      await vi.advanceTimersByTimeAsync(45_000);
      silence();
      await vi.advanceTimersByTimeAsync(30_001);
      await rejection;
    } finally {
      close();
    }
  });

  /*
   * G2c-2: a host that dies after its consumer is ready takes its port with it,
   * and the channel already treats that death as the bye frame the peer never
   * sent. `closed` is how a consumer above the transport learns of it — the
   * Worker `error` event does not mean the proxies are dead, and this does.
   */
  it('should settle `closed` when the served port dies, and refuse calls afterwards', async () => {
    const channel = new MessageChannel();
    createBridgeServer({ exists: async () => true }, fsBridgePort(channel.port1, 'fs-bridge-port-death-server'), {
      hello: createFileSystemBridgeHello({
        state: 'ready',
        capabilities: { persistent: false, writable: true, quotaBased: false, durability: 'ephemeral' },
        watchable: false,
      }),
      protocolSchemas: fileSystemBridgeSchemas,
    });
    const proxy = createFileSystemBridgeProxy({
      port: fsBridgePort(channel.port2, 'fs-bridge-port-death-client'),
      dispose: () => {
        channel.port2.close();
      },
    });

    await proxy.ready;
    await expect(proxy.exists('main.ts')).resolves.toBe(true);

    channel.port1.close();

    await expect(proxy.closed).resolves.toBeUndefined();
    await expect(proxy.exists('main.ts')).rejects.toThrow(/closed/i);

    proxy.dispose();
  });
});

describe('exposeFileSystem coalesced delivery', () => {
  let messageHandlers: Array<(event: MessageEvent) => void>;

  beforeEach(() => {
    messageHandlers = [];
    vi.stubGlobal('self', {
      addEventListener: (_type: string, handler: (event: MessageEvent) => void) => {
        messageHandlers.push(handler);
      },
      removeEventListener: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('publishes the filesystem bridge protocol version in hello', async () => {
    const handle = exposeFileSystem({
      capabilities: { persistent: false, writable: true, quotaBased: false, durability: 'ephemeral' },
    });
    const channel = new MessageChannel();
    messageHandlers[0]!(
      new MessageEvent('message', {
        data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
      }),
    );
    const proxy = createTransferredFileSystemBridgeProxy(channel.port2);

    await proxy.ready;
    expect(proxy.hello.payload).toMatchObject({ v: fileSystemBridgeProtocolVersion });

    proxy.dispose();
    handle.cleanup();
    channel.port1.close();
  });

  it('should carry a scoped workspace archive and its blob across the wire', async () => {
    /* The archive is the one workspace call whose result is a `Blob` and whose
     * options bag is read by the authority, not by the proxy: a transport that
     * dropped either would leave the `/files` browser's folder download silently
     * wrong rather than failing. Every *routed* archive belongs to the rooted
     * surface now (charter D2); the physical scope no view roots survives here. */
    const getScopedZippedDirectory = vi.fn(async () => new Blob(['PK\u0003\u0004'], { type: 'application/zip' }));
    const handle = exposeFileSystem({ getScopedZippedDirectory });
    const channel = new MessageChannel();
    messageHandlers[0]!(
      new MessageEvent('message', {
        data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
      }),
    );
    const proxy = createTransferredFileSystemBridgeProxy(channel.port2);

    await proxy.ready;
    const scope = { backend: 'memory', storageRootKey: 'memory:files' } satisfies WorkspaceScope;
    const archive = await proxy.getScopedZippedDirectory('/models', { scope });

    expect(getScopedZippedDirectory).toHaveBeenCalledWith('/models', { scope });
    /* `text()` on the result is what proves a real `Blob` survived the wire. */
    await expect(archive.text()).resolves.toBe('PK\u0003\u0004');

    proxy.dispose();
    handle.cleanup();
    channel.port1.close();
  });

  /* A version-1 peer predates the required `consumer` (W2), so the pairing is
   * refused by version rather than by a confusing `ROOT_UNAVAILABLE`. */
  it('rejects a version-1 connect envelope with a typed protocol error', async () => {
    const handle = exposeFileSystem({});
    const channel = new MessageChannel();
    messageHandlers[0]!(
      new MessageEvent('message', {
        data: { v: 1, type: filesystemBridgeConnectMessageType, port: channel.port1 },
      }),
    );
    const proxy = createTransferredFileSystemBridgeProxy(channel.port2);

    await expect(proxy.ready).rejects.toMatchObject({
      code: 'FILESYSTEM_BRIDGE_PROTOCOL_VERSION_MISMATCH',
    });

    proxy.dispose();
    handle.cleanup();
    channel.port1.close();
  });

  /*
   * STO-25 SP2g: a window past its bound is a scoped loss, not a backend swap.
   * A root-wide `backendChanged` made the page re-list every directory it had
   * shown and re-read every document it held, for a fill that wrote one folder.
   * Each directory a discarded fact touched is reset instead, so a rooted
   * connection hears its own part of the loss and nothing outside it (I7).
   */
  it('should replace a discarded window with a directoryChanged per directory it touched', () => {
    const bus = new ChangeEventBus();
    const handle = exposeFileSystem(
      {},
      {
        policy: tauPathPolicy,
        changeEventBus: bus,
        createCoalescer: (deliver, coalescingWindow, onOverflow) =>
          new EventCoalescer(deliver, { coalescingWindow, maxQueueDepth: 4, onOverflow }),
      },
    );
    const channel = new MessageChannel();
    for (const h of messageHandlers) {
      h(
        new MessageEvent('message', {
          data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
        }),
      );
    }
    const serverHandle = [...handle.serverHandles.values()][0]!;
    const emitSpy = vi.spyOn(serverHandle, 'emit');

    bus.emit(written('/projects/alpha/parts/a.scad'));
    bus.emit(written('/projects/alpha/parts/b.scad'));
    bus.emit({
      type: 'fileRenamed',
      oldPath: '/projects/alpha/parts/b.scad',
      newPath: '/projects/alpha/b.scad',
      backend: testBackend,
    });
    bus.emit({ type: 'directoryDeleted', path: '/projects/alpha/old', backend: testBackend });
    bus.emit({ type: 'fileWritten', path: '/c.txt', backend: 'opfs' });

    /* One message per port per delivery (D6): every loss signal travels together. */
    expect(emitSpy).toHaveBeenCalledOnce();
    expect(emitSpy).toHaveBeenCalledWith('fileChanged', {
      type: 'changeSet',
      /* The removal as itself, then one re-list per directory no later re-list of an ancestor covers. */
      entries: [
        { type: 'directoryDeleted', path: '/projects/alpha/old', backend: testBackend },
        { type: 'directoryChanged', path: '/projects/alpha', backend: testBackend },
        { type: 'directoryChanged', path: '/projects/alpha/old', backend: testBackend },
        { type: 'directoryChanged', path: '/', backend: 'opfs' },
      ],
    });

    handle.cleanup();
    channel.port2.close();
  });

  it('should keep a discarded backendChanged as the loss signal of its backend', () => {
    const bus = new ChangeEventBus();
    const handle = exposeFileSystem(
      {},
      {
        policy: tauPathPolicy,
        changeEventBus: bus,
        createCoalescer: (deliver, coalescingWindow, onOverflow) =>
          new EventCoalescer(deliver, { coalescingWindow, maxQueueDepth: 2, onOverflow }),
      },
    );
    const channel = new MessageChannel();
    for (const h of messageHandlers) {
      h(
        new MessageEvent('message', {
          data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
        }),
      );
    }
    const serverHandle = [...handle.serverHandles.values()][0]!;
    const emitSpy = vi.spyOn(serverHandle, 'emit');

    bus.emit(written('/a/one.txt'));
    bus.emit({ type: 'backendChanged', backend: testBackend });
    bus.emit({ type: 'fileWritten', path: '/b/two.txt', backend: 'opfs' });

    expect(emitSpy).toHaveBeenCalledWith('fileChanged', {
      type: 'changeSet',
      entries: [
        { type: 'backendChanged', backend: testBackend },
        { type: 'directoryChanged', path: '/b', backend: 'opfs' },
      ],
    });

    handle.cleanup();
    channel.port2.close();
  });

  it('releases server connection state when the remote port closes without a protocol frame', async () => {
    const unsubscribe = vi.fn();
    const handle = exposeFileSystem({ watch: vi.fn(() => unsubscribe) });
    const channel = new MessageChannel();
    for (const handler of messageHandlers) {
      handler(
        new MessageEvent('message', {
          data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
        }),
      );
    }
    const client = createTransferredFileSystemBridgeProxy(channel.port2);
    const watch = client.watchReady({ paths: ['main.ts'] }, vi.fn());
    await watch.ready;
    expect(handle.activePorts.size).toBe(1);

    channel.port2.close();

    await vi.waitFor(() => {
      expect(handle.activePorts.size).toBe(0);
      expect(handle.serverHandles.size).toBe(0);
      expect(unsubscribe).toHaveBeenCalledOnce();
    });
    handle.cleanup();
  });

  it('should deliver continuous UI traffic by the first 500 ms deadline', () => {
    vi.useFakeTimers();
    const bus = new ChangeEventBus();
    const handle = exposeFileSystem(
      {},
      {
        policy: tauPathPolicy,
        changeEventBus: bus,
        createCoalescer: (deliver, coalescingWindow, onOverflow) =>
          new EventCoalescer(deliver, { coalescingWindow, onOverflow }),
      },
    );
    const channel = new MessageChannel();
    for (const handler of messageHandlers) {
      handler(
        new MessageEvent('message', {
          data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
        }),
      );
    }
    const emitSpy = vi.spyOn([...handle.serverHandles.values()][0]!, 'emit');

    bus.emit(written('/a.txt'));
    vi.advanceTimersByTime(400);
    bus.emit(written('/b.txt'));
    vi.advanceTimersByTime(100);

    /* The window's facts arrive by its deadline as one message (D6). */
    expect(emitSpy).toHaveBeenCalledOnce();
    expect(emitSpy).toHaveBeenCalledWith('fileChanged', {
      type: 'changeSet',
      entries: [written('/a.txt'), written('/b.txt')],
    });

    handle.cleanup();
    channel.port2.close();
  });

  it('should deliver a fifty-fact changeset to each port as one message (S8, D6)', () => {
    const bus = new ChangeEventBus();
    const handle = exposeFileSystem({}, { policy: tauPathPolicy, changeEventBus: bus });
    const channels = [new MessageChannel(), new MessageChannel()];
    for (const channel of channels) {
      for (const handler of messageHandlers) {
        handler(
          new MessageEvent('message', {
            data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
          }),
        );
      }
    }
    const spies = [...handle.serverHandles.values()].map((serverHandle) => vi.spyOn(serverHandle, 'emit'));
    const facts = Array.from({ length: 50 }, (_, index) =>
      written(`/agent/file-${String(index)}.ts`),
    ) as PathChangeEvent[];

    bus.emit({ type: 'changeSet', entries: facts });

    expect(spies).toHaveLength(2);
    for (const spy of spies) {
      expect(spy).toHaveBeenCalledOnce();
      expect(spy).toHaveBeenCalledWith('fileChanged', { type: 'changeSet', entries: facts });
    }

    handle.cleanup();
    for (const channel of channels) {
      channel.port2.close();
    }
  });
});

describe('exposeFileSystem skip-originator dispatch', () => {
  let messageHandlers: Array<(event: MessageEvent) => void>;

  beforeEach(() => {
    messageHandlers = [];
    vi.stubGlobal('self', {
      addEventListener: (_type: string, handler: (event: MessageEvent) => void) => {
        messageHandlers.push(handler);
      },
      removeEventListener: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should deliver fileChanged to peer ports but skip the originating port on self-write', async () => {
    const bus = new ChangeEventBus();

    const handle = exposeFileSystem(
      {
        async writeFile(
          path: string,
          data: Uint8Array<ArrayBuffer>,
          context?: { originClientId?: string },
        ): Promise<void> {
          void data;
          const event: ChangeEvent = { type: 'fileWritten', path, backend: 'memory' };
          if (context?.originClientId !== undefined) {
            tagEventOrigin(event, context.originClientId);
          }
          bus.emit(event);
        },
      },
      { policy: tauPathPolicy, changeEventBus: bus },
    );

    const fireConnect = (port: MessagePort) => {
      const mh = messageHandlers[0];
      expect(mh).toBeDefined();
      mh!(
        new MessageEvent('message', {
          data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port },
        }),
      );
    };

    const chA = new MessageChannel();
    const chB = new MessageChannel();
    fireConnect(chA.port1);
    fireConnect(chB.port1);

    expect(handle.serverHandles.size).toBe(2);

    const clientA = createBridgeCall(fsBridgePort(chA.port2, 'fs-bridge-client-a'));
    const clientB = createBridgeCall(fsBridgePort(chB.port2, 'fs-bridge-client-b'));

    const receivedA: unknown[] = [];
    const receivedB: unknown[] = [];
    const offA = clientA.listen('fileChanged', (d) => {
      receivedA.push(d);
    });
    const offB = clientB.listen('fileChanged', (d) => {
      receivedB.push(d);
    });

    const bytes = new TextEncoder().encode('hi');
    await clientA.call('writeFile', ['/x.txt', bytes]);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 30);
    });

    expect(receivedA).toHaveLength(0);
    expect(receivedB).toHaveLength(1);
    expect(receivedB[0]).toEqual({ type: 'fileWritten', path: '/x.txt', backend: 'memory' });

    offA();
    offB();
    clientA.dispose();
    clientB.dispose();
    handle.cleanup();
    chA.port2.close();
    chB.port2.close();
  });

  it('should append through the workspace bridge while suppressing the author echo', async () => {
    const providerRegistry = new ProviderRegistry();
    const provider = await providerRegistry.getProvider({ backend: 'memory', storageRootKey: 'memory:bridge-test' });
    const mountTable = new MountTable();
    mountTable.mount('/', provider, { class: 'authored', backend: 'memory', storageRootKey: 'memory:bridge-test' });
    const bus = new ChangeEventBus();
    const crossTabCoordinator = new CrossTabCoordinator();
    const service = new WorkspaceFileService({
      providerRegistry,
      resourceQueue: new ResourceQueue(),
      eventBus: bus,
      crossTabCoordinator,
      mountTable,
    });
    const handle = exposeFileSystem(service, { policy: tauPathPolicy, changeEventBus: bus });
    const fireConnect = (port: MessagePort): void => {
      const messageHandler = messageHandlers[0];
      expect(messageHandler).toBeDefined();
      messageHandler!(
        new MessageEvent('message', {
          data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port },
        }),
      );
    };
    const channelA = new MessageChannel();
    const channelB = new MessageChannel();
    fireConnect(channelA.port1);
    fireConnect(channelB.port1);

    const clientA = createTransferredFileSystemBridgeProxy(channelA.port2);
    const clientB = createTransferredFileSystemBridgeProxy(channelB.port2);
    const authorEvents: unknown[] = [];
    const peerEvents: unknown[] = [];
    const peerWatchEvents: WatchEvent[] = [];
    const path = '/main.scad';
    const stopAuthorEvents = clientA.listen('fileChanged', (event) => {
      authorEvents.push(event);
    });
    const stopPeerEvents = clientB.listen('fileChanged', (event) => {
      peerEvents.push(event);
    });
    const peerWatch = clientB.watchReady({ paths: [path] }, (event) => {
      peerWatchEvents.push(event);
    });

    try {
      await peerWatch.ready;
      await clientA.writeFiles({ [path]: { content: 'cube([10, 10, 10]);' } });
      await clientA.appendFile(path, '\nsphere(5);');
      await vi.waitFor(() => {
        /* Two writes coalesce into one watch change only when they land inside one batch; under load they arrive as two. */
        expect(peerWatchEvents.length).toBeGreaterThan(0);
        expect(peerWatchEvents.every((event) => event.type === 'change' && event.path === path)).toBe(true);
        expect(peerEvents).toEqual([
          { type: 'fileWritten', path, backend: 'memory' },
          { type: 'fileWritten', path, backend: 'memory' },
        ]);
      });

      expect(authorEvents).toEqual([]);
      await expect(clientA.readFile(path, 'utf8')).resolves.toBe('cube([10, 10, 10]);\nsphere(5);');
    } finally {
      peerWatch.unsubscribe();
      stopAuthorEvents();
      stopPeerEvents();
      clientA.dispose();
      clientB.dispose();
      handle.cleanup();
      service.dispose();
      crossTabCoordinator.dispose();
      channelA.port1.close();
      channelA.port2.close();
      channelB.port1.close();
      channelB.port2.close();
    }
  });

  /**
   * Parameterised echo-suppression matrix.
   *
   * For each mutating method the bridge handles, the per-port wrapper
   * must thread `originClientId` from port-connect time all the way
   * through to {@link tagEventOrigin} so the event-bus broadcaster can
   * suppress echo to the originator. This was previously covered only
   * by the `writeFile` test above; the other seven methods could
   * silently lose context if the wrapper or bridge changed.
   *
   * Each case provides a fake handler that reads `context.originClientId`
   * and emits a synthetic event tagged with that origin. The matrix
   * proves: caller A invokes method → fake handler tags origin → peer
   * B receives, A is suppressed.
   */
  type EchoCase<Args extends readonly unknown[]> = {
    name: string;
    args: Args;
    handler: (context: { originClientId?: string }, bus: ChangeEventBus, args: Args) => Promise<void>;
  };

  const buildEmitter =
    (eventFactory: (args: readonly unknown[]) => ChangeEvent) =>
    async (context: { originClientId?: string }, bus: ChangeEventBus, args: readonly unknown[]): Promise<void> => {
      const event = eventFactory(args);
      if (context.originClientId !== undefined) {
        tagEventOrigin(event, context.originClientId);
      }
      bus.emit(event);
    };

  const echoCases: ReadonlyArray<EchoCase<readonly unknown[]>> = [
    {
      name: 'writeFile',
      args: ['/x.txt', new TextEncoder().encode('hi')],
      handler: buildEmitter((a) => ({ type: 'fileWritten', path: a[0] as string, backend: 'memory' })),
    },
    {
      name: 'appendFile',
      args: ['/x.txt', new TextEncoder().encode('tail')],
      handler: buildEmitter((a) => ({ type: 'fileWritten', path: a[0] as string, backend: 'memory' })),
    },
    {
      name: 'writeFiles',
      args: [Object.fromEntries([['/a.txt', { content: 'hi' }]])],
      handler: buildEmitter(() => ({ type: 'fileWritten', path: '/a.txt', backend: 'memory' })),
    },
    {
      name: 'mkdir',
      args: ['/d'],
      handler: buildEmitter(() => ({ type: 'directoryChanged', path: '/', backend: 'memory' })),
    },
    {
      name: 'unlink',
      args: ['/x.txt'],
      handler: buildEmitter((a) => ({ type: 'fileDeleted', path: a[0] as string, backend: 'memory' })),
    },
    {
      name: 'rmdir',
      args: ['/d'],
      handler: buildEmitter(() => ({ type: 'directoryChanged', path: '/', backend: 'memory' })),
    },
  ];

  it.each(echoCases)('should suppress echo to the originating port on $name', async ({ name, args, handler }) => {
    const bus = new ChangeEventBus();

    const handlers: Record<string, (...callArgs: unknown[]) => Promise<void>> = {};
    handlers[name] = async (...callArgs: unknown[]): Promise<void> => {
      // The bridge wrapper appends `context` as the trailing arg for
      // mutating methods. Pop it off so we hand the original args
      // to the event factory.
      const context = callArgs.at(-1) as { originClientId?: string };
      const userArgs = callArgs.slice(0, -1) as readonly unknown[];
      await handler(context, bus, userArgs);
    };

    const handle = exposeFileSystem(handlers, { policy: tauPathPolicy, changeEventBus: bus });

    const fireConnect = (port: MessagePort): void => {
      const mh = messageHandlers[0];
      expect(mh).toBeDefined();
      mh!(
        new MessageEvent('message', {
          data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port },
        }),
      );
    };

    const chA = new MessageChannel();
    const chB = new MessageChannel();
    fireConnect(chA.port1);
    fireConnect(chB.port1);

    const clientA = createBridgeCall(fsBridgePort(chA.port2, `fs-bridge-client-a-${name}`));
    const clientB = createBridgeCall(fsBridgePort(chB.port2, `fs-bridge-client-b-${name}`));

    const receivedA: unknown[] = [];
    const receivedB: unknown[] = [];
    const offA = clientA.listen('fileChanged', (data) => {
      receivedA.push(data);
    });
    const offB = clientB.listen('fileChanged', (data) => {
      receivedB.push(data);
    });

    await clientA.call(name, args as unknown[]);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 30);
    });

    expect(receivedA, `${name}: originator should be suppressed`).toHaveLength(0);
    expect(receivedB, `${name}: peer should receive exactly one event`).toHaveLength(1);

    offA();
    offB();
    clientA.dispose();
    clientB.dispose();
    handle.cleanup();
    chA.port2.close();
    chB.port2.close();
  });

  it('declares read bytes on the response transfer list instead of cloning them', async () => {
    const provider = new MemoryProvider();
    await provider.writeFile('data.bin', new Uint8Array([4, 5, 6]));
    const channel = new MessageChannel();
    const posted: Array<{ frame: unknown; transfer: readonly Transferable[] | undefined }> = [];
    const postMessage = channel.port1.postMessage.bind(channel.port1);
    vi.spyOn(channel.port1, 'postMessage').mockImplementation(
      (frame: unknown, transfer?: readonly Transferable[] | StructuredSerializeOptions) => {
        const transferList = Array.isArray(transfer) ? (transfer as readonly Transferable[]) : undefined;
        posted.push({ frame, transfer: transferList });
        Reflect.apply(postMessage, channel.port1, [frame, transferList]);
      },
    );
    const handle = exposeFileSystem({ readFile: provider.readFile.bind(provider) });
    messageHandlers[0]!(
      new MessageEvent('message', {
        data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
      }),
    );
    const client = createBridgeCall(fsBridgePort(channel.port2, 'fs-bridge-transfer-list-client'));

    try {
      await expect(client.call('readFile', ['data.bin'])).resolves.toEqual(new Uint8Array([4, 5, 6]));

      const responses = posted.filter(({ frame }) => (frame as { k?: string }).k === 'rs');
      expect(responses).toHaveLength(1);
      const payload = (responses[0]!.frame as { d: Uint8Array<ArrayBuffer> }).d;
      expect(responses[0]!.transfer).toEqual([payload.buffer]);
    } finally {
      client.dispose();
      handle.cleanup();
      channel.port1.close();
      channel.port2.close();
    }
  });

  /* A write is copied because the caller keeps its bytes. An import does not
   * keep them: marked consumable, the caller's own buffers ride the transfer
   * list instead of being copied first (W9c). */
  it('should transfer a consumable batch and copy an unmarked one', async () => {
    const written: Array<Record<string, { content: Uint8Array<ArrayBuffer> }>> = [];
    const handle = exposeFileSystem({
      writeFiles: async (files: Record<string, { content: Uint8Array<ArrayBuffer> }>) => {
        written.push(files);
      },
    });
    const channel = new MessageChannel();
    const posted: Array<readonly Transferable[] | undefined> = [];
    const postMessage = channel.port2.postMessage.bind(channel.port2);
    vi.spyOn(channel.port2, 'postMessage').mockImplementation(
      (frame: unknown, transfer?: readonly Transferable[] | StructuredSerializeOptions) => {
        const transferList = Array.isArray(transfer) ? (transfer as readonly Transferable[]) : undefined;
        posted.push(transferList);
        Reflect.apply(postMessage, channel.port2, [frame, transferList]);
      },
    );
    messageHandlers[0]!(
      new MessageEvent('message', {
        data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
      }),
    );
    const proxy = createTransferredFileSystemBridgeProxy(channel.port2);

    try {
      /* The default transfers a *copy*: the caller's own buffer is not on the
       * list and its bytes survive the call. */
      const kept = { '/kept.bin': { content: new Uint8Array([1, 2, 3]) } };
      const keptBuffer = kept['/kept.bin'].content.buffer;
      posted.length = 0;
      await proxy.writeFiles(kept);
      const copied = posted.filter((transfer) => transfer !== undefined);
      expect(copied.length).toBe(1);
      expect(copied[0]!.includes(keptBuffer)).toBe(false);
      expect(kept['/kept.bin'].content.byteLength).toBe(3);

      const handedOver = { '/given.bin': { content: new Uint8Array([4, 5, 6]) } };
      const givenBuffer = handedOver['/given.bin'].content.buffer;
      posted.length = 0;
      await proxy.writeFiles(Object.assign(handedOver, { [consumableBytes]: true }));

      const transferred = posted.filter((transfer) => transfer !== undefined);
      expect(transferred.length).toBe(1);
      expect(transferred[0]!.length === 1 && transferred[0]![0] === givenBuffer).toBe(true);
      expect(givenBuffer.byteLength).toBe(0);
      expect(written.map((files) => Object.keys(files))).toEqual([['/kept.bin'], ['/given.bin']]);
    } finally {
      proxy.dispose();
      handle.cleanup();
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('transfers provider-owned reads without detaching authoritative bytes', async () => {
    const provider = new MemoryProvider();
    await provider.writeFile('data.bin', new Uint8Array([1, 2, 3]));
    const handle = exposeFileSystem({ readFile: provider.readFile.bind(provider) });
    const channel = new MessageChannel();
    messageHandlers[0]!(
      new MessageEvent('message', {
        data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
      }),
    );
    const client = createBridgeCall(fsBridgePort(channel.port2, 'fs-bridge-owned-read-client'));

    try {
      await expect(client.call('readFile', ['data.bin'])).resolves.toEqual(new Uint8Array([1, 2, 3]));
      await expect(client.call('readFile', ['data.bin'])).resolves.toEqual(new Uint8Array([1, 2, 3]));
      await expect(provider.readFile('data.bin')).resolves.toEqual(new Uint8Array([1, 2, 3]));
    } finally {
      client.dispose();
      handle.cleanup();
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('should deliver observer-sourced bus events to every connected port', async () => {
    const bus = new ChangeEventBus();

    const handle = exposeFileSystem({ readFile: vi.fn() }, { policy: tauPathPolicy, changeEventBus: bus });

    const fireConnect = (port: MessagePort) => {
      messageHandlers[0]!(
        new MessageEvent('message', {
          data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port },
        }),
      );
    };

    const chA = new MessageChannel();
    const chB = new MessageChannel();
    fireConnect(chA.port1);
    fireConnect(chB.port1);

    const clientA = createBridgeCall(fsBridgePort(chA.port2, 'fs-bridge-client-a'));
    const clientB = createBridgeCall(fsBridgePort(chB.port2, 'fs-bridge-client-b'));

    const receivedA: unknown[] = [];
    const receivedB: unknown[] = [];
    clientA.listen('fileChanged', (d) => {
      receivedA.push(d);
    });
    clientB.listen('fileChanged', (d) => {
      receivedB.push(d);
    });

    bus.emit({ type: 'fileWritten', path: '/ext.txt', backend: 'memory' });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 30);
    });

    expect(receivedA).toHaveLength(1);
    expect(receivedB).toHaveLength(1);
    expect(receivedA[0]).toEqual({ type: 'fileWritten', path: '/ext.txt', backend: 'memory' });
    expect(receivedB[0]).toEqual({ type: 'fileWritten', path: '/ext.txt', backend: 'memory' });

    clientA.dispose();
    clientB.dispose();
    handle.cleanup();
    chA.port2.close();
    chB.port2.close();
  });

  it('does not broadcast an in-flight write after its project route is replaced', async () => {
    const projectId = projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa');
    const oldScope = { backend: 'memory', storageRootKey: 'memory:bridge-stale-old' } satisfies WorkspaceScope;
    const providerRegistry = new ProviderRegistry();
    const rootProvider = await providerRegistry.getProvider({
      backend: 'memory',
      storageRootKey: 'memory:bridge-stale-root',
    });
    const mountTable = new MountTable();
    mountTable.mount('/', rootProvider, {
      class: 'authored',
      backend: 'memory',
      storageRootKey: 'memory:bridge-stale-root',
    });
    const bus = new ChangeEventBus();
    const service = new WorkspaceFileService({
      providerRegistry,
      resourceQueue: new ResourceQueue(),
      eventBus: bus,
      mountTable,
    });
    await service.configureProjectRoots({
      projects: [
        {
          routeId: migratedWorkingCopyId(projectId),
          projectId,
          ...oldScope,
          providerBasePath: projectId,
        },
      ],
      roots: [],
    });
    const oldProvider = await providerRegistry.getProvider(oldScope);
    const originalWrite = oldProvider.writeFile.bind(oldProvider);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.spyOn(oldProvider, 'writeFile').mockImplementation(async (path, data) => {
      started.resolve();
      await release.promise;
      await originalWrite(path, data);
    });
    const rooted = service.createRootedFileSystem(`/projects/${projectId}`);
    const queuedWrite = rooted.writeFile('queued.txt', 'old provider');
    await started.promise;
    await service.configureProjectRoots({
      projects: [
        {
          routeId: migratedWorkingCopyId(projectId),
          projectId,
          backend: 'memory',
          storageRootKey: 'memory:bridge-stale-new',
          providerBasePath: projectId,
        },
      ],
      roots: [],
    });

    const handle = exposeFileSystem(service, { policy: tauPathPolicy, changeEventBus: bus });
    const channel = new MessageChannel();
    messageHandlers[0]!(
      new MessageEvent('message', {
        data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
      }),
    );
    const client = createBridgeCall(fsBridgePort(channel.port2, 'fs-bridge-stale-route-client'));
    const received: unknown[] = [];
    const stopListening = client.listen('fileChanged', (event) => received.push(event));

    try {
      release.resolve();
      await queuedWrite;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 30);
      });

      expect(received).toEqual([]);
      await expect(oldProvider.readFile(`${projectId}/queued.txt`, 'utf8')).resolves.toBe('old provider');
      await expect(service.exists(`/projects/${projectId}/queued.txt`)).resolves.toBe(false);
    } finally {
      release.resolve();
      stopListening();
      client.dispose();
      handle.cleanup();
      service.dispose();
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('captures one rooted handler per scoped port and scopes every broadcast to that port root', async () => {
    const alphaProjectId = projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa');
    const betaProjectId = projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb');
    const providerRegistry = new ProviderRegistry();
    const rootProvider = await providerRegistry.getProvider({
      backend: 'memory',
      storageRootKey: 'memory:bridge-root',
    });
    const mountTable = new MountTable();
    mountTable.mount('/', rootProvider, { class: 'authored', backend: 'memory' });
    const bus = new ChangeEventBus();
    const service = new WorkspaceFileService({
      providerRegistry,
      resourceQueue: new ResourceQueue(),
      eventBus: bus,
      mountTable,
    });
    await service.configureProjectRoots({
      projects: [
        {
          routeId: migratedWorkingCopyId(alphaProjectId),
          projectId: alphaProjectId,
          backend: 'memory',
          storageRootKey: 'memory:bridge-alpha',
          providerBasePath: alphaProjectId,
        },
        {
          routeId: migratedWorkingCopyId(betaProjectId),
          projectId: betaProjectId,
          backend: 'memory',
          storageRootKey: 'memory:bridge-beta',
          providerBasePath: betaProjectId,
        },
      ],
      roots: [],
    });
    const handlerForRoot = vi.fn((root: string, context: { originClientId?: string }) =>
      service.createRootedFileSystem(root, context),
    );
    const handle = exposeFileSystem(service, { policy: tauPathPolicy, changeEventBus: bus, handlerForRoot });
    const connect = (port: MessagePort, root: string): void => {
      messageHandlers[0]!(
        new MessageEvent('message', {
          data: {
            v: fileSystemBridgeProtocolVersion,
            type: filesystemBridgeConnectMessageType,
            port,
            root,
            consumer: 'working-copy',
          },
        }),
      );
    };
    const alphaChannel = new MessageChannel();
    const betaChannel = new MessageChannel();
    connect(alphaChannel.port1, `/projects/${alphaProjectId}`);
    connect(betaChannel.port1, `/projects/${betaProjectId}`);
    const alpha = createTransferredFileSystemBridgeProxy(alphaChannel.port2);
    const beta = createTransferredFileSystemBridgeProxy(betaChannel.port2);
    const globalEvents: unknown[] = [];
    const stopBroadcast = alpha.listen('fileChanged', (event) => globalEvents.push(event));
    const watchEvents: WatchEvent[] = [];
    const stopWatch = alpha.watch({ paths: [''], recursive: true }, (event) => watchEvents.push(event));

    try {
      await alpha.writeFile('same.ts', 'alpha');
      await beta.writeFile('same.ts', 'beta');
      await service.writeFile(`/projects/${alphaProjectId}/external.ts`, 'external');

      await expect(alpha.readFile('same.ts', 'utf8')).resolves.toBe('alpha');
      await expect(beta.readFile('same.ts', 'utf8')).resolves.toBe('beta');
      await vi.waitFor(() => {
        expect(watchEvents).toContainEqual({ type: 'change', path: 'external.ts' });
      });
      expect(watchEvents).not.toContainEqual({ type: 'change', path: 'same.ts' });
      /* Alpha hears the external write in its own namespace, never its own
       * write and never beta's, whose path lies outside alpha's root (L4). */
      await vi.waitFor(() => {
        expect(globalEvents).toContainEqual(expect.objectContaining({ type: 'fileWritten', path: 'external.ts' }));
      });
      expect(globalEvents).not.toContainEqual(expect.objectContaining({ path: 'same.ts' }));
      expect(globalEvents).not.toContainEqual(
        expect.objectContaining({ path: `/projects/${alphaProjectId}/external.ts` }),
      );
      expect(handlerForRoot).toHaveBeenCalledTimes(2);
      expect(handlerForRoot.mock.calls[0]?.[0]).toBe(`/projects/${alphaProjectId}`);
      expect(handlerForRoot.mock.calls[0]?.[1].originClientId).toMatch(/^port_/u);
      expect(handlerForRoot.mock.calls[1]?.[0]).toBe(`/projects/${betaProjectId}`);
      expect(handlerForRoot.mock.calls[1]?.[1].originClientId).toMatch(/^port_/u);

      /* D6: the change-set form crosses the rooted wire as one frame per
       * committed changeset, however many paths it wrote. */
      const sets: ChangeSet[] = [];
      const changeSetWatch = alpha.watchChangeSets({ paths: [''], recursive: true }, (set) => sets.push(set));
      await changeSetWatch.ready;
      await service.writeFiles(
        Object.fromEntries(
          Array.from({ length: 50 }, (_, index) => [
            `/projects/${alphaProjectId}/turn/file-${String(index)}.ts`,
            { content: `export const value = ${String(index)};` },
          ]),
        ),
      );
      await vi.waitFor(() => {
        expect(sets).toHaveLength(1);
      });
      expect(sets[0]!.entries.filter((entry) => entry.kind === 'file')).toHaveLength(50);
      expect(sets[0]!.entries.every((entry) => entry.path.startsWith('turn'))).toBe(true);
      changeSetWatch.unsubscribe();

      /* D23: a fenced append crosses the rooted wire as one call, and its
       * refusal keeps its code and writes nothing. */
      await alpha.appendFileFenced('log.jsonl', 'a\n', { expectedLength: 0, token: 1 });
      await expect(
        alpha.appendFileFenced('log.jsonl', 'late\n', { expectedLength: 0, token: 1 }),
      ).rejects.toMatchObject({ code: 'EAPPENDSTALE' });
      await expect(alpha.readFile('log.jsonl', 'utf8')).resolves.toBe('a\n');
    } finally {
      stopWatch();
      stopBroadcast();
      alpha.dispose();
      beta.dispose();
      handle.cleanup();
      service.dispose();
      alphaChannel.port1.close();
      betaChannel.port1.close();
    }
  });

  /*
   * North-star W2 red pin (execution-queue ruling P2): a rooted port is a
   * composed view of one checkout, and "events ride the view" (architecture
   * L4). Today `deliverToHandles` skips every scoped port outright
   * (`filesystem-bridge.ts:526`), so a UI reading a checkout through a rooted
   * port never learns that another port wrote into it. Remove `.fails` in the
   * change that gives scoped ports their in-root fan-out.
   */
  it('should deliver a peer port write under a scoped port root to that scoped port', async () => {
    const projectId = projectIdSchema.parse('proj_ccccccccccccccccccccc');
    const providerRegistry = new ProviderRegistry();
    const rootProvider = await providerRegistry.getProvider({
      backend: 'memory',
      storageRootKey: 'memory:bridge-fanout-root',
    });
    const mountTable = new MountTable();
    mountTable.mount('/', rootProvider, { class: 'authored', backend: 'memory' });
    const bus = new ChangeEventBus();
    const service = new WorkspaceFileService({
      providerRegistry,
      resourceQueue: new ResourceQueue(),
      eventBus: bus,
      mountTable,
    });
    await service.configureProjectRoots({
      projects: [
        {
          routeId: migratedWorkingCopyId(projectId),
          projectId,
          backend: 'memory',
          storageRootKey: 'memory:bridge-fanout',
          providerBasePath: projectId,
        },
      ],
      roots: [],
    });
    const handle = exposeFileSystem(service, {
      policy: tauPathPolicy,
      changeEventBus: bus,
      handlerForRoot: (root, context) => service.createRootedFileSystem(root, context),
    });
    const connect = (port: MessagePort, root?: string): void => {
      messageHandlers[0]!(
        new MessageEvent('message', {
          data: {
            v: fileSystemBridgeProtocolVersion,
            type: filesystemBridgeConnectMessageType,
            port,
            ...(root === undefined ? {} : { root, consumer: 'working-copy' }),
          },
        }),
      );
    };
    const readerChannel = new MessageChannel();
    const writerChannel = new MessageChannel();
    connect(readerChannel.port1, `/projects/${projectId}`);
    connect(writerChannel.port1, `/projects/${projectId}`);
    const reader = createTransferredFileSystemBridgeProxy(readerChannel.port2);
    const writer = createTransferredFileSystemBridgeProxy(writerChannel.port2);
    const received: unknown[] = [];
    const stopListening = reader.listen('fileChanged', (event) => received.push(event));

    try {
      await reader.ready;
      await writer.ready;
      await writer.writeFile('peer.ts', 'peer');
      await vi.waitFor(() => {
        expect(received).toContainEqual(expect.objectContaining({ type: 'fileWritten', path: 'peer.ts' }));
      });
    } finally {
      stopListening();
      reader.dispose();
      writer.dispose();
      handle.cleanup();
      service.dispose();
      readerChannel.port1.close();
      writerChannel.port1.close();
    }
  });

  it('returns a typed root error over RPC instead of exposing the authority namespace', async () => {
    const handle = exposeFileSystem({}, { policy: tauPathPolicy, handlerForRoot: () => undefined });
    const channel = new MessageChannel();
    messageHandlers[0]!(
      new MessageEvent('message', {
        data: {
          v: fileSystemBridgeProtocolVersion,
          type: filesystemBridgeConnectMessageType,
          port: channel.port1,
          root: '/projects/missing',
          consumer: 'working-copy',
        },
      }),
    );
    const proxy = createTransferredFileSystemBridgeProxy(channel.port2);

    try {
      await proxy.ready;
      expect(proxy.hello.payload).toMatchObject({
        state: 'unavailable',
        capabilities: null,
        watchable: false,
        error: { code: 'ROOT_UNAVAILABLE' },
      });
      await expect(proxy.readFile('main.ts')).rejects.toMatchObject({
        code: 'ROOT_UNAVAILABLE',
        message: 'The requested filesystem root is unavailable.',
      });
    } finally {
      proxy.dispose();
      handle.cleanup();
      channel.port1.close();
    }
  });

  /*
   * Invariant CI2 (blueprint W2, EQ2): `consumer` is a required member of a
   * rooted connect envelope. An absent or unknown value is refused with
   * `ROOT_UNAVAILABLE` and never reaches `handlerForRoot` — no code path
   * treats absence as a value.
   */
  const connectRooted = (
    envelope: Record<string, unknown>,
  ): {
    readonly handlerForRoot: ReturnType<typeof vi.fn>;
    readonly proxy: FileSystemBridgeProxy;
    readonly cleanup: () => void;
  } => {
    const handlerForRoot = vi.fn(() => ({
      capabilities: { persistent: false, writable: true, quotaBased: false, durability: 'ephemeral' } as const,
      readFile: async () => new Uint8Array([1]),
    }));
    const handle = exposeFileSystem({}, { policy: tauPathPolicy, handlerForRoot });
    const channel = new MessageChannel();
    messageHandlers.at(-1)!(
      new MessageEvent('message', {
        data: {
          v: fileSystemBridgeProtocolVersion,
          type: filesystemBridgeConnectMessageType,
          port: channel.port1,
          root: '/projects/alpha',
          ...envelope,
        },
      }),
    );
    const proxy = createTransferredFileSystemBridgeProxy(channel.port2);
    return {
      handlerForRoot,
      proxy,
      cleanup: () => {
        proxy.dispose();
        handle.cleanup();
        channel.port1.close();
      },
    };
  };

  it('should refuse a rooted connection whose consumer is not a recognised value', async () => {
    const { handlerForRoot, proxy, cleanup } = connectRooted({ consumer: 'agnet' });

    try {
      await proxy.ready;
      expect(proxy.hello.payload).toMatchObject({ state: 'unavailable', error: { code: 'ROOT_UNAVAILABLE' } });
      await expect(proxy.readFile('main.ts')).rejects.toMatchObject({
        code: 'ROOT_UNAVAILABLE',
        message: 'The requested filesystem root is unavailable.',
      });
      expect(handlerForRoot).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

  it('should refuse a rooted connection that names no consumer', async () => {
    const { handlerForRoot, proxy, cleanup } = connectRooted({});

    try {
      await proxy.ready;
      expect(proxy.hello.payload).toMatchObject({ state: 'unavailable', error: { code: 'ROOT_UNAVAILABLE' } });
      /* Absent and unknown are the same refusal, down to the message (CI2). */
      await expect(proxy.readFile('main.ts')).rejects.toMatchObject({
        code: 'ROOT_UNAVAILABLE',
        message: 'The requested filesystem root is unavailable.',
      });
      expect(handlerForRoot).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

  it('should hand the handler the literal consumer the rooted envelope named', async () => {
    const user = connectRooted({ consumer: 'user' });
    const agent = connectRooted({ consumer: 'agent' });
    const workingCopy = connectRooted({ consumer: 'working-copy' });

    try {
      await Promise.all([user.proxy.ready, agent.proxy.ready, workingCopy.proxy.ready]);
      expect(user.handlerForRoot.mock.calls[0]?.[2]).toBe('user');
      expect(agent.handlerForRoot.mock.calls[0]?.[2]).toBe('agent');
      expect(workingCopy.handlerForRoot.mock.calls[0]?.[2]).toBe('working-copy');
      expect(workingCopy.proxy.hello.payload).toMatchObject({ state: 'ready' });
    } finally {
      user.cleanup();
      agent.cleanup();
      workingCopy.cleanup();
    }
  });

  it('should hand the handler the background lane a rooted envelope declared, and the interactive lane otherwise (FW4)', async () => {
    const background = connectRooted({ consumer: 'working-copy', lane: 'background' });
    const interactive = connectRooted({ consumer: 'working-copy' });
    const unknown = connectRooted({ consumer: 'working-copy', lane: 'urgent' });

    try {
      await Promise.all([background.proxy.ready, interactive.proxy.ready, unknown.proxy.ready]);
      const contextOf = (connection: typeof background): Readonly<Record<string, unknown>> =>
        (connection.handlerForRoot.mock.calls[0] as unknown as [string, Readonly<Record<string, unknown>>])[1];
      expect(contextOf(background)['originClientId']).toMatch(/^port_/u);
      expect(contextOf(background)['lane']).toBe('background');
      /* Absent, or any value but `'background'`, is the interactive lane: the connection is still served. */
      expect(Object.keys(contextOf(interactive))).toEqual(['originClientId']);
      expect(Object.keys(contextOf(unknown))).toEqual(['originClientId']);
      /* A background connection's queued reads end with it: its context's signal aborts when the port closes. */
      const signal = contextOf(background)['signal'] as AbortSignal;
      expect(signal.aborted).toBe(false);
      background.cleanup();
      await vi.waitFor(() => {
        expect(signal.aborted).toBe(true);
      });
      expect(unknown.proxy.hello.payload).toMatchObject({ state: 'ready' });
    } finally {
      background.cleanup();
      interactive.cleanup();
      unknown.cleanup();
    }
  });

  /*
   * G0-12: the refusal the hello states is the refusal the caller gets. A
   * `VirtualPathError` from `resolveAuthorityPath` used to reach the client as
   * itself while the hello said `ROOT_UNAVAILABLE`.
   */
  const connectThrowingHandler = (
    error: unknown,
  ): { readonly proxy: FileSystemBridgeProxy; readonly cleanup: () => void } => {
    const handle = exposeFileSystem(
      {},
      {
        policy: tauPathPolicy,
        handlerForRoot: () => {
          throw error;
        },
      },
    );
    const channel = new MessageChannel();
    messageHandlers.at(-1)!(
      new MessageEvent('message', {
        data: {
          v: fileSystemBridgeProtocolVersion,
          type: filesystemBridgeConnectMessageType,
          port: channel.port1,
          root: '/projects/alpha',
          consumer: 'agent',
        },
      }),
    );
    const proxy = createTransferredFileSystemBridgeProxy(channel.port2);
    return {
      proxy,
      cleanup: () => {
        proxy.dispose();
        handle.cleanup();
        channel.port1.close();
      },
    };
  };

  it('should answer the refusal its hello states when the rooted handler throws another error', async () => {
    const { proxy, cleanup } = connectThrowingHandler(
      Object.assign(new Error('VIRTUAL_PATH: /projects/../alpha'), { code: 'VIRTUAL_PATH' }),
    );

    try {
      await proxy.ready;
      expect(proxy.hello.payload).toMatchObject({ state: 'unavailable', error: { code: 'ROOT_UNAVAILABLE' } });
      await expect(proxy.readFile('main.ts')).rejects.toMatchObject({
        code: 'ROOT_UNAVAILABLE',
        message: 'The requested filesystem root is unavailable.',
      });
    } finally {
      cleanup();
    }
  });

  it('should carry a stale rooted filesystem to the caller as itself', async () => {
    const { proxy, cleanup } = connectThrowingHandler(new RootedFileSystemError('ESTALE'));

    try {
      await proxy.ready;
      await expect(proxy.readFile('main.ts')).rejects.toMatchObject({
        code: 'ESTALE',
        message: 'The rooted filesystem is stale and must be reopened.',
      });
    } finally {
      cleanup();
    }
  });
});

/**
 * The authority's wire is topology, the `/files` browser's scoped reads and
 * `pollExternalChanges` (H3 closed, W11/EQ3).
 *
 * `workspaceBridgeService` is the one place that decides it, so this suite
 * drives the public {@link exposeFileSystem} over a real authority exactly as
 * the file-manager worker composes it: a per-path content call does not merely
 * fail to typecheck, it is not a method the served object has.
 */
describe('workspaceBridgeService', () => {
  let messageHandlers: Array<(event: MessageEvent) => void>;

  beforeEach(() => {
    messageHandlers = [];
    vi.stubGlobal('self', {
      addEventListener: (_type: string, handler: (event: MessageEvent) => void) => {
        messageHandlers.push(handler);
      },
      removeEventListener: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const w11Scope: WorkspaceScope = { backend: 'memory', storageRootKey: 'memory:w11' };

  const authority = async (): Promise<WorkspaceFileService> => {
    const providerRegistry = new ProviderRegistry();
    const provider = await providerRegistry.getProvider(w11Scope);
    await provider.writeFile('secret.txt', new TextEncoder().encode('project bytes'));
    const mountTable = new MountTable();
    mountTable.mount('/', provider, { class: 'authored', ...w11Scope });
    return new WorkspaceFileService({
      providerRegistry,
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
      crossTabCoordinator: new CrossTabCoordinator(),
      mountTable,
    });
  };

  const connect = async (): Promise<{ call: ReturnType<typeof createBridgeCall>; cleanup: () => void }> => {
    const handle = exposeFileSystemPublic(workspaceBridgeService(await authority()));
    const channel = new MessageChannel();
    messageHandlers.at(-1)!(
      new MessageEvent('message', {
        data: { v: fileSystemBridgeProtocolVersion, type: filesystemBridgeConnectMessageType, port: channel.port1 },
      }),
    );
    const call = createBridgeCall(fsBridgePort(channel.port2, 'w11-unrooted-client'));
    return {
      call,
      cleanup: () => {
        call.dispose();
        handle.cleanup();
        channel.port1.close();
        channel.port2.close();
      },
    };
  };

  /**
   * All 21 of them, each with arguments its own wire schema accepts, so the
   * refusal is the server's dispatch and never an argument shape.
   */
  const perPathCalls: ReadonlyArray<readonly [name: string, args: unknown[]]> = [
    ['readFile', ['/secret.txt']],
    ['writeFile', ['/secret.txt', 'x']],
    ['writeFileChecked', [{ path: '/secret.txt', data: 'x', preconditions: [] }]],
    ['appendFile', ['/secret.txt', 'x']],
    ['writeFiles', [{ '/secret.txt': { content: 'x' } }]],
    ['mkdir', ['/dir']],
    ['readdir', ['/']],
    ['stat', ['/secret.txt']],
    ['lstat', ['/secret.txt']],
    ['move', ['/secret.txt', '/moved.txt']],
    ['canMove', ['/secret.txt', '/moved.txt']],
    ['canRename', ['/secret.txt', 'moved.txt']],
    ['canCreate', ['/new.txt', 'file']],
    ['canDelete', ['/secret.txt']],
    ['bulkMove', [[]]],
    ['unlink', ['/secret.txt']],
    ['rmdir', ['/dir']],
    ['exists', ['/secret.txt']],
    ['getZippedDirectory', ['/', { scope: w11Scope }]],
    ['readShallowDirectory', ['/', { scope: w11Scope }]],
    ['readDirectory', ['/']],
  ];

  it('should answer Unknown method for every per-path content call on an unrooted port', async () => {
    const { call, cleanup } = await connect();
    try {
      for (const [name, args] of perPathCalls) {
        // oxlint-disable-next-line no-await-in-loop -- One connection, one call at a time; the point is the refusal, not throughput.
        await expect(call.call(name, args)).rejects.toThrow(`Unknown method: ${name}`);
      }
    } finally {
      cleanup();
    }
  });

  it('should still serve the scoped read the `/files` browser makes', async () => {
    const { call, cleanup } = await connect();
    try {
      await expect(call.call('readScopedFile', ['/secret.txt', { encoding: 'utf8', scope: w11Scope }])).resolves.toBe(
        'project bytes',
      );
      await expect(call.call('pollExternalChanges', [])).resolves.toBe(false);
    } finally {
      cleanup();
    }
  });
});
