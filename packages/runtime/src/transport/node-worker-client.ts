/**
 * Node-worker transport — client factory.
 *
 * Owns the consumer-facing client handle, the `node:worker_threads.Worker`
 * constructor lookup, the SAB pool allocator, and FS bridge plumbing. The
 * consuming application supplies the executable worker URL because only its
 * build tool knows how the worker entry is materialized.
 *
 * @public
 */

import { Worker as NodeWorker } from 'node:worker_threads';
import type { Transferable as NodeTransferable, WorkerOptions } from 'node:worker_threads';

import { createChannelClient } from '@taucad/rpc';
import type { Channel, Port } from '@taucad/rpc';
import { Topic } from '@taucad/events';
import { runtimeDocumentProtocolSchemas } from '#types/runtime-document-protocol.schemas.js';
import type {
  RuntimeInitializeMemoryHandle,
  RuntimeInitializePayload,
  RuntimeTransportCloseResult,
  RuntimeTransportClient,
  TransportClientReady,
} from '#transport/runtime-transport.types.js';
import type { TransportDescriptor } from '#transport/runtime-transport-descriptor.types.js';
import { acknowledgeDispose } from '#transport/_internal/acknowledge-dispose.js';
import { runtimeChannelSessionKey } from '#transport/_internal/runtime-channel-bindings.js';
import { isRuntimeFileSystem } from '#filesystem/runtime-filesystem.js';
import type { RuntimeFileSystem } from '#filesystem/runtime-filesystem.js';
import { materialiseBinaryContent } from '#transport/_internal/export-materialiser.js';
import type { RuntimeDocumentProtocol } from '#types/runtime-document-protocol.types.js';
import type { BinaryContentDelivery, RuntimeInitializeResult } from '#types/runtime-wire.types.js';
import { allocatePools } from '#transport/_internal/sab-pools.js';
import { signalDocumentAbort } from '#transport/_internal/abort-channel.js';
import type { InterruptHandoff } from '#framework/interrupt-handoff.js';
import { buildFileSystemBridge } from '#transport/_internal/file-system-bridge.js';
import { nodeWorkerId } from '#transport/_internal/node-worker-id.js';
import type { NodeWorkerId } from '#transport/_internal/node-worker-id.js';
import type { ComputeBinding } from '#types/runtime-compute.types.js';
import { buildComputeStoreBridge } from '#transport/_internal/compute-store-bridge.js';

/**
 * Subset of `node:worker_threads.Worker` the transport depends on.
 *
 * @public
 */
export type NodeWorkerLike = {
  postMessage(value: unknown, transferList?: readonly NodeTransferable[]): void;
  on(event: 'message', listener: (data: unknown) => void): NodeWorkerLike;
  /** The transport settles the client from `'error'` and `'exit'`; a worker that never emits them hangs until the operation timeout. */
  on(event: 'error', listener: (error: Error) => void): NodeWorkerLike;
  on(event: 'exit', listener: (exitCode: number) => void): NodeWorkerLike;
  off(event: 'message', listener: (data: unknown) => void): NodeWorkerLike;
  off(event: 'error', listener: (error: Error) => void): NodeWorkerLike;
  off(event: 'exit', listener: (exitCode: number) => void): NodeWorkerLike;
  terminate(): Promise<number>;
};

/**
 * A value `node:worker_threads` can structured-clone into a worker's
 * `workerData`: primitives, dates, regular expressions, binary data, and
 * arrays, maps, sets and plain objects of these. Functions, class instances
 * with behaviour and symbols cannot cross the thread boundary.
 *
 * Declare an object's shape with `type`, not `interface`: an interface has no
 * implicit index signature, so it is not assignable here even when every
 * member is cloneable.
 *
 * @public
 */
export type NodeWorkerData =
  // oxlint-disable-next-line typescript/no-restricted-types -- `null` is a value a worker can receive; this type describes data, not an API's absence.
  | null
  | undefined
  | boolean
  | number
  | bigint
  | string
  | Date
  | RegExp
  | ArrayBuffer
  | ArrayBufferView
  | readonly NodeWorkerData[]
  | ReadonlyMap<NodeWorkerData, NodeWorkerData>
  | ReadonlySet<NodeWorkerData>
  | { readonly [key: string]: NodeWorkerData };

/**
 * Options accepted by {@link nodeWorkerClient}.
 *
 * @public
 */
export type NodeWorkerClientOptions = {
  /**
   * URL of the application-owned worker module entry. The entry must host a
   * configured runtime through `nodeWorkerHost` or an equivalent helper.
   */
  readonly url: string | URL;
  /**
   * Override for `node:worker_threads.Worker`, called as
   * `new workerCtor(url, { workerData })` — a tsx-run `.ts` entry, or a fake
   * worker in a unit test. A custom constructor must forward `options` to
   * `Worker`, or the entry never receives `workerData`.
   */
  readonly workerCtor?: new (url: string | URL, options?: WorkerOptions) => NodeWorkerLike;
  /**
   * Structured-cloned into the worker as `workerData` from
   * `node:worker_threads`, so one application-owned entry can configure the
   * runtime it hosts (a project root, a plugin list).
   */
  readonly workerData?: NodeWorkerData;
  readonly sharedMemory?: { readonly geometry?: { readonly bytes: number } };
  readonly fileSystem?: RuntimeFileSystem;
  /** Mirror runtime spans into the worker Performance Timeline for DevTools. */
  readonly devtoolsTelemetry?: boolean;
  /** Host-compiled WASM modules cloned into the worker during initialization. */
  readonly compiledWasmModules?: RuntimeInitializeMemoryHandle['compiledWasmModules'];
  readonly compute?: ComputeBinding;
};

const wrapNodeWorkerAsPort = (worker: NodeWorkerLike): Port<unknown> => {
  const messages = new Topic<unknown>({ name: 'node-worker-port' });
  const listener = (data: unknown): void => {
    messages.emit(data);
  };
  let listening = false;
  let closed = false;
  return {
    postMessage(data, transfer) {
      if (closed) {
        return;
      }
      worker.postMessage(data, transfer as NodeTransferable[] | undefined);
    },
    onMessage(handler) {
      if (!listening) {
        listening = true;
        worker.on('message', listener);
      }
      const unsubscribe = messages.subscribe(handler);
      return () => {
        unsubscribe();
        if (messages.size === 0 && listening) {
          listening = false;
          worker.off('message', listener);
        }
      };
    },
    close() {
      if (closed) {
        return;
      }
      closed = true;
      if (listening) {
        worker.off('message', listener);
      }
      listening = false;
      messages.dispose();
    },
  };
};

/**
 * Pure diagnostic descriptor for Node worker client options.
 *
 * @param options - Same shape as {@link nodeWorkerClient}.
 * @returns Diagnostic {@link TransportDescriptor} for the node-worker transport.
 * @public
 */
export const nodeWorkerClientDescribe = (options: NodeWorkerClientOptions): TransportDescriptor<NodeWorkerId> => {
  const fsKind = options.fileSystem ? 'inline' : 'unbound';
  const sabAvailable = typeof SharedArrayBuffer === 'function';
  const geometryDelivery = sabAvailable && options.sharedMemory?.geometry !== undefined ? 'pool' : 'transfer';
  const abortSignal = sabAvailable ? 'sab-atomics' : 'wire-notify';

  return {
    id: nodeWorkerId,
    wire: 'node-worker',
    memory: {
      geometryDelivery,
      abortSignal,
    },
    fileSystem: fsKind,
  };
};

/**
 * Standalone client factory for the node-worker transport.
 *
 * @param options - Client options; see {@link NodeWorkerClientOptions}.
 * @returns The {@link RuntimeTransportClient} fat handle for the node-worker wire.
 * @public
 */
export const nodeWorkerClient = (
  options: NodeWorkerClientOptions,
): RuntimeTransportClient<RuntimeDocumentProtocol, Readonly<Record<never, never>>, NodeWorkerId> => {
  const workerCtor = options.workerCtor ?? NodeWorker;
  if (typeof workerCtor !== 'function') {
    throw new TypeError('nodeWorkerTransport: requires `node:worker_threads.Worker` (or `workerCtor` test seam)');
  }
  if (options.fileSystem !== undefined && !isRuntimeFileSystem(options.fileSystem)) {
    throw new TypeError('nodeWorkerTransport: `fileSystem` must be produced by a `fromX` factory');
  }

  let pools: ReturnType<typeof allocatePools> | undefined;
  const ensurePools = (): ReturnType<typeof allocatePools> => {
    pools ??= allocatePools({
      geometry: options.sharedMemory?.geometry,
    });
    return pools;
  };

  let bridge: ReturnType<typeof buildFileSystemBridge>;
  let computeBridge: ReturnType<typeof buildComputeStoreBridge> | undefined;
  let openPromise: Promise<TransportClientReady> | undefined;
  let worker: NodeWorkerLike | undefined;
  let port: Port<unknown> | undefined;
  let channel: Channel<RuntimeDocumentProtocol> | undefined;
  let interrupt: InterruptHandoff | undefined;
  let removeWorkerFailureListeners: (() => void) | undefined;
  let isClosed = false;
  /* A worker that dies before its hello failed to start; one that dies after it
   * died mid-session. Readiness is the only thing that separates them. */
  let phase: 'boot' | 'session' = 'boot';
  let shutdownPromise: Promise<void> | undefined;

  let resolveClosed: ((result: RuntimeTransportCloseResult) => void) | undefined;
  const closed = new Promise<RuntimeTransportCloseResult>((resolve) => {
    resolveClosed = resolve;
  });

  const finish = async (result: RuntimeTransportCloseResult): Promise<void> => {
    if (isClosed) {
      return;
    }
    isClosed = true;
    try {
      channel?.close(result.cause);
    } catch {
      /* Best-effort */
    }
    try {
      port?.close();
    } catch {
      /* Best-effort */
    }
    removeWorkerFailureListeners?.();
    removeWorkerFailureListeners = undefined;
    try {
      await worker?.terminate();
    } catch {
      /* Best-effort */
    }
    try {
      bridge?.dispose();
    } catch {
      /* Best-effort */
    }
    try {
      computeBridge?.dispose();
    } catch {
      /* Best-effort */
    }
    resolveClosed?.(result);
  };

  const open = async (): Promise<TransportClientReady> => {
    if (openPromise) {
      return openPromise;
    }
    openPromise = (async () => {
      if (isClosed) {
        throw new Error('nodeWorkerTransport: client closed before open()');
      }
      void ensurePools();
      // oxlint-disable-next-line new-cap -- the constructor is held in a camel-case variable by naming policy.
      worker = new workerCtor(
        options.url,
        options.workerData === undefined ? undefined : { workerData: options.workerData },
      );
      const eventWorker = worker;
      const onWorkerError = (error: Error): void => {
        void finish({ cause: 'wire-failure', error });
      };
      const onWorkerExit = (exitCode: number): void => {
        void finish({ cause: 'host-exit', exitCode, phase });
      };
      eventWorker.on('error', onWorkerError);
      eventWorker.on('exit', onWorkerExit);
      removeWorkerFailureListeners = () => {
        eventWorker.off('error', onWorkerError);
        eventWorker.off('exit', onWorkerExit);
      };
      port = wrapNodeWorkerAsPort(worker);
      channel = createChannelClient<RuntimeDocumentProtocol>({
        port,
        sessionKey: runtimeChannelSessionKey,
        protocolSchemas: runtimeDocumentProtocolSchemas,
      });
      /* The worker hands over a module's shared interrupt words once; an abort raises their cancel word from here. */
      channel.onNotify('interruptWords', (handoff) => {
        interrupt = handoff;
      });
      /* `open()` hands the channel back before hello lands, so readiness is
       * observed separately; a host that never became ready died in boot. */
      const observeReadiness = async (ready: Promise<unknown>): Promise<void> => {
        try {
          await ready;
          phase = 'session';
        } catch {
          /* The phase stays `'boot'`. */
        }
      };
      void observeReadiness(channel.ready);
      return { channel };
    })();
    return openPromise;
  };

  return {
    id: nodeWorkerId,
    signalDocumentAbort(evaluationId, generation, reason) {
      return signalDocumentAbort(ensurePools().signalBuffer, evaluationId, generation, reason, interrupt);
    },
    operationTimeoutRecovery: {
      kind: 'terminable',
      async terminate(): Promise<void> {
        await finish({ cause: 'operation-timeout' });
      },
    },
    describe(): TransportDescriptor<NodeWorkerId> {
      return nodeWorkerClientDescribe(options);
    },
    open,
    async initialize(input: RuntimeInitializePayload): Promise<RuntimeInitializeResult> {
      if (!channel) {
        await open();
      }
      if (!channel) {
        throw new Error('nodeWorkerTransport: channel unavailable after open()');
      }
      bridge ??= buildFileSystemBridge(options.fileSystem);
      computeBridge ??= buildComputeStoreBridge(options.compute);
      const pooled = ensurePools();
      const memoryHandle: RuntimeInitializeMemoryHandle = {
        ...(pooled.signalBuffer ? { signalBuffer: pooled.signalBuffer } : {}),
        ...(pooled.geometryPoolBuffer ? { geometryPoolBuffer: pooled.geometryPoolBuffer } : {}),
        ...(bridge ? { fileSystemPort: bridge.port } : {}),
        ...computeBridge.memoryHandle,
        ...(options.devtoolsTelemetry === true ? { devtoolsTelemetry: true } : {}),
        ...(options.compiledWasmModules ? { compiledWasmModules: options.compiledWasmModules } : {}),
      };
      const transferables: Transferable[] = [...(bridge ? [bridge.port] : []), ...computeBridge.transfer];
      const args = { ...input, memoryHandle };
      try {
        const result = await channel.call(
          'initialize',
          transferables.length > 0 ? { value: args, transferables } : args,
        );
        return result;
      } catch (error) {
        if (bridge) {
          try {
            bridge.dispose();
          } finally {
            bridge = undefined;
          }
        }
        computeBridge.dispose();
        computeBridge = undefined;
        throw error;
      }
    },
    async resolveBinary(transport: BinaryContentDelivery): Promise<Uint8Array<ArrayBuffer>> {
      return materialiseBinaryContent(transport, ensurePools().geometryPool, (key) => {
        channel?.notify('binaryMaterialised', { key });
      });
    },
    async close(): Promise<void> {
      /* Let the worker drain delivered publications (within its own drain budget) and clean up
       * before the thread is terminated, as the Electron utility client does. A thread stuck in
       * a model answers nothing, so the wait is bounded. */
      shutdownPromise ??= (async () => {
        try {
          if (!isClosed && phase === 'session' && channel) {
            const session = channel;
            await acknowledgeDispose(async () => session.call('dispose', null));
          }
        } catch {
          // A dead or failing worker must still be terminated.
        } finally {
          await finish({ cause: 'requested' });
        }
      })();
      await shutdownPromise;
    },
    closed,
  };
};

nodeWorkerClient.describe = nodeWorkerClientDescribe;
