import { describe, expect, it, vi, beforeEach } from 'vitest';
import type * as RpcModule from '@taucad/rpc';
import { createFileSystemBridgePort, createTransferredFileSystemBridgeProxy } from '@taucad/fs-bridge';
import { fromMemoryFs } from '#filesystem/runtime-filesystem.js';
import { nodeWorkerClient } from '#transport/node-worker-client.js';
import type { NodeWorkerLike } from '#transport/node-worker-client.js';
import type { RuntimeInitializePayload } from '#transport/runtime-transport.types.js';
import { webWorkerClient } from '#transport/web-worker-client.js';
import { resolveRuntimeFileSystem, wrapAsRuntimeFileSystem } from '#transport/_internal/runtime-filesystem-handle.js';
import { inProcessClient } from '#transport/in-process-client.js';
import { defineRuntime } from '#worker/runtime-definition.js';
import { _registerComputeStore } from '#cache/kernel-compute-runtime.js';
import { documentAbortState } from '#framework/document-abort-state.js';
import { interruptSlotByteLength, publishInterruptEpoch } from '#framework/interrupt-handoff.js';
import { abortReason } from '#types/runtime-wire.types.js';
import { fromComputeStoreChannel } from '#transport/_internal/compute-store-channel.js';
import type { ComputeGeneration, ComputeStore, ComputeStoreControl } from '#types/runtime-compute.types.js';
import { runtimeEvaluationIdSchema } from '#types/runtime-ids.js';

const mocks = vi.hoisted(() => {
  const channel = {
    call: vi.fn(),
    notify: vi.fn(),
    onNotify: vi.fn((_name: string, _handler: (value: unknown) => void) => () => undefined),
    close: vi.fn(),
    ready: Promise.resolve(),
  };
  return {
    channel,
    createChannelClient: vi.fn(() => channel),
  };
});

vi.mock('@taucad/rpc', async (importOriginal) => ({
  ...(await importOriginal<typeof RpcModule>()),
  createChannelClient: mocks.createChannelClient,
}));

type InitializeCallPayload = {
  value?: {
    memoryHandle?: {
      fileSystemPort?: MessagePort;
      computeBindingMode?: 'off' | 'memory' | 'durable';
      computeStorePort?: MessagePort;
      computeMemoryConstrained?: boolean;
    };
  };
};

const registeredComputeStore = (): ComputeStore => {
  const generation = 0 as ComputeGeneration;
  const control: ComputeStoreControl = {
    inspect: async () => ({
      entries: 0,
      logicalBytes: 0,
      pinnedBytes: 0,
      pendingBytes: 0,
      generation,
      physicalBytes: { status: 'unsupported' },
    }),
    clear: async () => ({ status: 'cleared', generation, retained: 0 }),
    collect: async () => ({ status: 'complete', reclaimed: 0 }),
  };
  return _registerComputeStore({
    spec: Object.freeze({}) as ComputeStore,
    workspace: 'test',
    engine: { open: vi.fn() },
    control,
  });
};

const createWebWorker = (): Worker => {
  const listeners = new Set<(event: { data: unknown }) => void>();
  return {
    postMessage: vi.fn(),
    addEventListener: vi.fn((_type: 'message', listener: (event: { data: unknown }) => void) => {
      listeners.add(listener);
    }),
    removeEventListener: vi.fn((_type: 'message', listener: (event: { data: unknown }) => void) => {
      listeners.delete(listener);
    }),
    terminate: vi.fn(() => {
      listeners.clear();
    }),
  } as unknown as Worker;
};

const createNodeWorkerCtor = () => {
  const created: Array<{ terminate: ReturnType<typeof vi.fn> }> = [];
  const workerCtor = function fakeNodeWorker(this: unknown) {
    const listeners = new Set<(data: unknown) => void>();
    const worker = {
      postMessage: vi.fn(),
      on: vi.fn((event: string, listener: (data: unknown) => void) => {
        if (event === 'message') {
          listeners.add(listener);
        }
        return worker;
      }),
      off: vi.fn((event: string, listener: (data: unknown) => void) => {
        if (event === 'message') {
          listeners.delete(listener);
        }
        return worker;
      }),
      terminate: vi.fn(async () => {
        listeners.clear();
        return 0;
      }),
    };
    created.push(worker);
    return worker;
  } as unknown as new (url: string | URL) => NodeWorkerLike;
  return { workerCtor, created };
};

const createChannelBackedFileSystem = () => {
  const openConnection = vi.fn(() => {
    const handle = resolveRuntimeFileSystem(fromMemoryFs());
    if (handle.kind !== 'inline') {
      throw new Error('fromMemoryFs must create an inline handle');
    }
    return createFileSystemBridgePort(handle.create());
  });
  const fileSystem = wrapAsRuntimeFileSystem({
    kind: 'channel',
    create: openConnection,
  });
  return { fileSystem, openConnection };
};

const initializePayload = {
  config: {},
} satisfies RuntimeInitializePayload;
const mainFilePath = 'main.ts';
const mainFileSource = 'export default 1;';

const expectTransferredFileSystem = async (payload: InitializeCallPayload): Promise<void> => {
  const port = payload.value?.memoryHandle?.fileSystemPort;
  expect(port).toBeInstanceOf(MessagePort);
  if (!port) {
    return;
  }

  const fileSystem = createTransferredFileSystemBridgeProxy(port);
  try {
    await fileSystem.ready;
    await expect(fileSystem.readFile(mainFilePath, 'utf8')).resolves.toBe(mainFileSource);
  } finally {
    fileSystem.dispose();
  }
};

describe('worker transport initialize filesystem bridge retries', () => {
  beforeEach(() => {
    mocks.channel.call.mockReset();
    mocks.channel.notify.mockReset();
    mocks.channel.close.mockReset();
    mocks.createChannelClient.mockClear();
  });

  it('public worker factories bind modes and mint independent durable authority ports', async () => {
    const store = registeredComputeStore();
    const web = webWorkerClient({ createWorker: createWebWorker, compute: { mode: 'off' } });
    mocks.channel.call.mockResolvedValue({});
    await web.initialize(initializePayload);
    const offPayload = mocks.channel.call.mock.calls.at(-1)?.[1] as InitializeCallPayload;
    const offMemory =
      offPayload.value?.memoryHandle ??
      (
        offPayload as {
          memoryHandle?: { computeBindingMode?: 'off' | 'memory' | 'durable'; computeStorePort?: MessagePort };
        }
      ).memoryHandle;
    expect(offMemory).toMatchObject({ computeBindingMode: 'off' });
    expect(offMemory?.computeStorePort).toBeUndefined();
    await web.close();

    const { workerCtor } = createNodeWorkerCtor();
    const first = nodeWorkerClient({ url: new URL('about:blank'), workerCtor, compute: { mode: 'durable', store } });
    const second = nodeWorkerClient({ url: new URL('about:blank'), workerCtor, compute: { mode: 'durable', store } });
    await first.initialize(initializePayload);
    const firstPayload = mocks.channel.call.mock.calls.at(-1)?.[1] as InitializeCallPayload;
    await second.initialize(initializePayload);
    const secondPayload = mocks.channel.call.mock.calls.at(-1)?.[1] as InitializeCallPayload;
    expect(firstPayload.value?.memoryHandle).toMatchObject({ computeBindingMode: 'durable' });
    expect(firstPayload.value?.memoryHandle?.computeStorePort).toBeInstanceOf(MessagePort);
    expect(secondPayload.value?.memoryHandle?.computeStorePort).not.toBe(
      firstPayload.value?.memoryHandle?.computeStorePort,
    );
    await first.close();
    await second.close();
  });

  /** An initialize with no transferables is sent bare, without the transfer envelope. */
  const lastMemoryHandle = () => {
    const payload = mocks.channel.call.mock.calls.at(-1)?.[1] as InitializeCallPayload &
      Pick<NonNullable<InitializeCallPayload['value']>, 'memoryHandle'>;
    return payload.value?.memoryHandle ?? payload.memoryHandle;
  };

  it('public worker factories carry the device memory class with memory and durable bindings', async () => {
    const memory = webWorkerClient({
      createWorker: createWebWorker,
      compute: { mode: 'memory', memoryConstrained: true },
    });
    mocks.channel.call.mockResolvedValue({});
    await memory.initialize(initializePayload);
    expect(lastMemoryHandle()).toMatchObject({
      computeBindingMode: 'memory',
      computeMemoryConstrained: true,
    });
    await memory.close();

    const { workerCtor } = createNodeWorkerCtor();
    const durable = nodeWorkerClient({
      url: new URL('about:blank'),
      workerCtor,
      compute: { mode: 'durable', store: registeredComputeStore(), memoryConstrained: true },
    });
    await durable.initialize(initializePayload);
    expect(lastMemoryHandle()).toMatchObject({
      computeBindingMode: 'durable',
      computeMemoryConstrained: true,
    });
    await durable.close();

    const standard = webWorkerClient({ createWorker: createWebWorker, compute: { mode: 'memory' } });
    await standard.initialize(initializePayload);
    expect(lastMemoryHandle()).not.toHaveProperty('computeMemoryConstrained');
    await standard.close();
  });

  it('public worker factory refuses a forged durable capability', async () => {
    const forged = Object.freeze({}) as ComputeStore;
    const client = webWorkerClient({ createWorker: createWebWorker, compute: { mode: 'durable', store: forged } });
    await expect(client.initialize(initializePayload)).rejects.toThrow(/unregistered or foreign/);
    await client.close();
  });

  it('hands a port-backed durable store its own authority port and closes it when initialize fails', async () => {
    const minted: Array<{ readonly runtime: MessagePort; readonly closed: Promise<void> }> = [];
    const store = fromComputeStoreChannel(() => {
      const channel = new MessageChannel();
      const closed = new Promise<void>((resolve) => {
        channel.port1.addEventListener('close', () => {
          resolve();
        });
      });
      minted.push({ runtime: channel.port2, closed });
      return channel.port2;
    });
    const transferablesOf = (callIndex: number): readonly unknown[] =>
      (mocks.channel.call.mock.calls[callIndex]?.[1] as { transferables?: readonly unknown[] } | undefined)
        ?.transferables ?? [];

    const web = webWorkerClient({ createWorker: createWebWorker, compute: { mode: 'durable', store } });
    mocks.channel.call.mockRejectedValueOnce(new Error('Invalid runtime config')).mockResolvedValueOnce({});
    await expect(web.initialize(initializePayload)).rejects.toThrow('Invalid runtime config');
    await expect(minted[0]!.closed).resolves.toBeUndefined();
    await expect(web.initialize(initializePayload)).resolves.toEqual({});
    const retried = mocks.channel.call.mock.calls[1]?.[1] as InitializeCallPayload;
    expect(retried.value?.memoryHandle).toMatchObject({ computeBindingMode: 'durable' });
    /* Identity, not deep equality: a MessagePort is not a plain value to compare structurally. */
    expect(retried.value?.memoryHandle?.computeStorePort === minted[1]!.runtime).toBe(true);
    expect(transferablesOf(1).includes(minted[1]!.runtime)).toBe(true);
    await web.close();
    // A ready worker drains before it is terminated (D9).
    expect(mocks.channel.call.mock.calls[2]?.[0]).toBe('dispose');

    const { workerCtor } = createNodeWorkerCtor();
    const node = nodeWorkerClient({ url: new URL('about:blank'), workerCtor, compute: { mode: 'durable', store } });
    mocks.channel.call.mockResolvedValueOnce({});
    await node.initialize(initializePayload);
    const nodePayload = mocks.channel.call.mock.calls[3]?.[1] as InitializeCallPayload;
    expect(nodePayload.value?.memoryHandle?.computeStorePort === minted[2]!.runtime).toBe(true);
    expect(transferablesOf(3).includes(minted[2]!.runtime)).toBe(true);
    await node.close();
    expect(minted).toHaveLength(3);
  });

  it('should rebuild inline web-worker filesystem bridges after failed initialize', async () => {
    const client = webWorkerClient({
      createWorker: createWebWorker,
      fileSystem: fromMemoryFs({ [mainFilePath]: mainFileSource }),
    });
    mocks.channel.call.mockRejectedValueOnce(new Error('Invalid runtime config')).mockResolvedValueOnce({});

    await expect(client.initialize(initializePayload)).rejects.toThrow('Invalid runtime config');
    await expect(client.initialize(initializePayload)).resolves.toEqual({});

    expect(mocks.channel.call).toHaveBeenCalledTimes(2);
    const firstPayload = mocks.channel.call.mock.calls[0]?.[1] as InitializeCallPayload;
    const secondPayload = mocks.channel.call.mock.calls[1]?.[1] as InitializeCallPayload;
    expect(firstPayload.value?.memoryHandle?.fileSystemPort).toBeInstanceOf(MessagePort);
    expect(secondPayload.value?.memoryHandle?.fileSystemPort).toBeInstanceOf(MessagePort);
    expect(secondPayload.value?.memoryHandle?.fileSystemPort).not.toBe(
      firstPayload.value?.memoryHandle?.fileSystemPort,
    );
    await expectTransferredFileSystem(secondPayload);
    await client.close();
  });

  it('should open a fresh channel filesystem bridge after failed web-worker initialize', async () => {
    const { fileSystem, openConnection } = createChannelBackedFileSystem();
    const client = webWorkerClient({
      createWorker: createWebWorker,
      fileSystem,
    });
    mocks.channel.call.mockRejectedValueOnce(new Error('Invalid runtime config')).mockResolvedValueOnce({});

    await expect(client.initialize(initializePayload)).rejects.toThrow('Invalid runtime config');
    await expect(client.initialize(initializePayload)).resolves.toEqual({});

    expect(mocks.channel.call).toHaveBeenCalledTimes(2);
    expect(openConnection).toHaveBeenCalledTimes(2);
    const firstPayload = mocks.channel.call.mock.calls[0]?.[1] as InitializeCallPayload;
    const secondPayload = mocks.channel.call.mock.calls[1]?.[1] as InitializeCallPayload;
    expect(secondPayload.value?.memoryHandle?.fileSystemPort).not.toBe(
      firstPayload.value?.memoryHandle?.fileSystemPort,
    );
    await client.close();
  });

  it('should rebuild inline node-worker filesystem bridges after failed initialize', async () => {
    const { workerCtor } = createNodeWorkerCtor();
    const client = nodeWorkerClient({
      url: new URL('about:blank'),
      workerCtor,
      fileSystem: fromMemoryFs({ [mainFilePath]: mainFileSource }),
    });
    mocks.channel.call.mockRejectedValueOnce(new Error('Invalid runtime config')).mockResolvedValueOnce({});

    await expect(client.initialize(initializePayload)).rejects.toThrow('Invalid runtime config');
    await expect(client.initialize(initializePayload)).resolves.toEqual({});

    expect(mocks.channel.call).toHaveBeenCalledTimes(2);
    const firstPayload = mocks.channel.call.mock.calls[0]?.[1] as InitializeCallPayload;
    const secondPayload = mocks.channel.call.mock.calls[1]?.[1] as InitializeCallPayload;
    expect(firstPayload.value?.memoryHandle?.fileSystemPort).toBeInstanceOf(MessagePort);
    expect(secondPayload.value?.memoryHandle?.fileSystemPort).toBeInstanceOf(MessagePort);
    expect(secondPayload.value?.memoryHandle?.fileSystemPort).not.toBe(
      firstPayload.value?.memoryHandle?.fileSystemPort,
    );
    await expectTransferredFileSystem(secondPayload);
    await client.close();
  });

  it('should open a fresh channel filesystem bridge after failed node-worker initialize', async () => {
    const { workerCtor } = createNodeWorkerCtor();
    const { fileSystem, openConnection } = createChannelBackedFileSystem();
    const client = nodeWorkerClient({
      url: new URL('about:blank'),
      workerCtor,
      fileSystem,
    });
    mocks.channel.call.mockRejectedValueOnce(new Error('Invalid runtime config')).mockResolvedValueOnce({});

    await expect(client.initialize(initializePayload)).rejects.toThrow('Invalid runtime config');
    await expect(client.initialize(initializePayload)).resolves.toEqual({});

    expect(mocks.channel.call).toHaveBeenCalledTimes(2);
    expect(openConnection).toHaveBeenCalledTimes(2);
    const firstPayload = mocks.channel.call.mock.calls[0]?.[1] as InitializeCallPayload;
    const secondPayload = mocks.channel.call.mock.calls[1]?.[1] as InitializeCallPayload;
    expect(secondPayload.value?.memoryHandle?.fileSystemPort).not.toBe(
      firstPayload.value?.memoryHandle?.fileSystemPort,
    );
    await client.close();
  });

  it.each([
    ['web', () => webWorkerClient({ createWorker: createWebWorker })],
    ['node', () => nodeWorkerClient({ url: new URL('about:blank'), workerCtor: createNodeWorkerCtor().workerCtor })],
  ] as const)(
    'should raise the handed-off cancel word when a %s-worker abort wins the document CAS',
    async (_name, create) => {
      const client = create();
      mocks.channel.call.mockResolvedValue({});
      await client.initialize(initializePayload);
      const signalBuffer = (lastMemoryHandle() as { signalBuffer?: SharedArrayBuffer } | undefined)?.signalBuffer;
      expect(signalBuffer).toBeInstanceOf(SharedArrayBuffer);
      const signal = new BigInt64Array(signalBuffer!, 0, 1);
      const words = new SharedArrayBuffer(8);
      const slot = new SharedArrayBuffer(interruptSlotByteLength);
      // Without words, an abort changes only the document word.
      Atomics.store(signal, 0, documentAbortState(3, 1, 0));
      expect(client.signalDocumentAbort(runtimeEvaluationIdSchema.parse('3'), 1, abortReason.superseded)).toBe(true);
      expect(Atomics.load(new Int32Array(words), 1)).toBe(0);

      const subscription = mocks.channel.onNotify.mock.calls.findLast(([name]) => name === 'interruptWords');
      subscription![1]({ buffer: words, index: 0, slot });
      publishInterruptEpoch(slot, 4, 6);
      Atomics.store(signal, 0, documentAbortState(4, 2, 0));
      // A lost CAS leaves the words alone.
      expect(client.signalDocumentAbort(runtimeEvaluationIdSchema.parse('4'), 1, abortReason.superseded)).toBe(false);
      expect(Atomics.load(new Int32Array(words), 1)).toBe(0);
      expect(client.signalDocumentAbort(runtimeEvaluationIdSchema.parse('4'), 2, abortReason.superseded)).toBe(true);
      expect(Atomics.load(new Int32Array(words), 1)).toBe(6);
      await client.close();
    },
  );

  it('should open one fresh channel connection for each in-process runtime binding', async () => {
    const { fileSystem, openConnection } = createChannelBackedFileSystem();
    const runtime = defineRuntime({});
    const firstClient = inProcessClient({ runtime, fileSystem });
    const secondClient = inProcessClient({ runtime, fileSystem });

    await firstClient.initialize(initializePayload);
    await secondClient.initialize(initializePayload);

    expect(openConnection).toHaveBeenCalledTimes(2);
    await firstClient.close();
    await secondClient.close();
  });
});
