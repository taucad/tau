/**
 * Web-worker transport — client factory.
 *
 * Owns the consumer-facing client handle, the `Worker` constructor
 * lookup, the SAB pool allocator, and the FS bridge plumbing.
 * Application code owns the worker module URL so framework bundlers
 * can see the native `new Worker(new URL(...), { type: 'module' })`
 * expression in the app graph.
 *
 * @public
 */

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
import { webWorkerId } from '#transport/_internal/web-worker-id.js';
import type { WebWorkerId } from '#transport/_internal/web-worker-id.js';
import type { ComputeBinding } from '#types/runtime-compute.types.js';
import { buildComputeStoreBridge } from '#transport/_internal/compute-store-bridge.js';

/**
 * Subset of the DOM `Worker` surface the transport depends on. Tests
 * substitute a stub that exposes the same shape without dragging in
 * `worker_threads`.
 *
 * @public
 */
export type WebWorkerLike = {
  postMessage(value: unknown, transfer?: readonly Transferable[]): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  terminate(): void;
};

/**
 * Options accepted by {@link webWorkerClient} and {@link webWorkerTransport}.
 *
 * @public
 */
export type WebWorkerTransportOptions = {
  /**
   * URL of the worker module entry. Must resolve to a `type: 'module'`
   * worker that composes `createRuntimeWorker({ runtime })` with
   * `webWorkerHost(...)`. Required unless `createWorker` is supplied.
   */
  readonly url?: string | URL;
  /**
   * Override for the global `Worker` constructor — primary use is
   * unit-test injection of a fake worker.
   */
  readonly workerCtor?: typeof Worker;
  /**
   * Create an app-owned worker instance. Use this in frameworks whose bundler
   * requires the native worker expression at the app callsite, for example
   * `new Worker(new URL('./runtime.worker.ts', import.meta.url), { type:
   * 'module' })` in Next/Turbopack.
   */
  readonly createWorker?: () => WebWorkerLike;
  readonly sharedMemory?: { readonly geometry?: { readonly bytes: number } };
  readonly fileSystem?: RuntimeFileSystem;
  /** Mirror runtime spans into the worker Performance Timeline for DevTools. */
  readonly devtoolsTelemetry?: boolean;
  /** Host-compiled WASM modules cloned into the worker during initialization. */
  readonly compiledWasmModules?: RuntimeInitializeMemoryHandle['compiledWasmModules'];
  readonly compute?: ComputeBinding;
};

const wrapWorkerAsPort = (worker: WebWorkerLike): Port<unknown> => {
  const messages = new Topic<unknown>({ name: 'web-worker-port' });
  const listener = (event: { data: unknown }): void => {
    messages.emit(event.data);
  };
  let listening = false;
  let closed = false;
  return {
    postMessage(data, transfer) {
      if (closed) {
        return;
      }
      worker.postMessage(data, transfer);
    },
    onMessage(handler) {
      if (!listening) {
        listening = true;
        worker.addEventListener('message', listener);
      }
      const unsubscribe = messages.subscribe(handler);
      return () => {
        unsubscribe();
        if (messages.size === 0 && listening) {
          listening = false;
          worker.removeEventListener('message', listener);
        }
      };
    },
    close() {
      if (closed) {
        return;
      }
      closed = true;
      if (listening) {
        worker.removeEventListener('message', listener);
      }
      listening = false;
      messages.dispose();
    },
  };
};

/**
 * Pure descriptor for bundled web-worker client options — no SAB
 * allocation or worker spawn.
 *
 * @param options - Client options; same shape as {@link webWorkerClient}.
 * @returns Diagnostic {@link TransportDescriptor}.
 * @public
 */
export const webWorkerClientDescribe = (options: WebWorkerTransportOptions): TransportDescriptor<WebWorkerId> => {
  const fsKind = options.fileSystem ? 'inline' : 'unbound';
  const sabAvailable = typeof SharedArrayBuffer === 'function';
  const geometryDelivery = sabAvailable && options.sharedMemory?.geometry !== undefined ? 'pool' : 'transfer';
  const abortSignal = sabAvailable ? 'sab-atomics' : 'wire-notify';

  return {
    id: webWorkerId,
    wire: 'web-worker',
    memory: {
      geometryDelivery,
      abortSignal,
    },
    fileSystem: fsKind,
  };
};

/**
 * Standalone client factory for the web-worker transport.
 * Compose into {@link defineRuntimeTransport} via
 * {@link web-worker-transport.ts}.
 *
 * @param options - Transport options; see {@link WebWorkerTransportOptions}.
 * @returns The {@link RuntimeTransportClient} fat handle for the web-worker wire.
 * @public
 */
export const webWorkerClient = (
  options: WebWorkerTransportOptions,
): RuntimeTransportClient<RuntimeDocumentProtocol, Readonly<Record<never, never>>, WebWorkerId> => {
  const workerCtor: typeof Worker | undefined =
    options.workerCtor ?? (typeof Worker === 'function' ? Worker : undefined);
  if (typeof options.createWorker !== 'function' && typeof workerCtor !== 'function') {
    throw new TypeError('webWorkerTransport: requires a `Worker` constructor (browser context or `workerCtor` option)');
  }
  if (options.fileSystem !== undefined && !isRuntimeFileSystem(options.fileSystem)) {
    throw new TypeError('webWorkerTransport: `fileSystem` must be produced by a `fromX` factory');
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
  let worker: WebWorkerLike | undefined;
  let port: Port<unknown> | undefined;
  let channel: Channel<RuntimeDocumentProtocol> | undefined;
  let interrupt: InterruptHandoff | undefined;
  let removeWorkerFailureListeners: (() => void) | undefined;
  let isClosed = false;
  /* Set once the worker's hello lands: only a live session has delivered work to drain. */
  let ready = false;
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
      worker?.terminate();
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
        throw new Error('webWorkerTransport: client closed before open()');
      }
      void ensurePools();
      if (typeof options.createWorker === 'function') {
        worker = options.createWorker();
      } else {
        if (typeof workerCtor !== 'function') {
          throw new TypeError('webWorkerTransport: requires a `Worker` constructor');
        }
        if (!options.url) {
          throw new TypeError('webWorkerTransport: requires `createWorker` or an explicit worker `url`');
        }
        const url = typeof options.url === 'string' ? options.url : options.url.href;
        worker = Reflect.construct(workerCtor, [url, { type: 'module' }]) as WebWorkerLike;
      }
      const eventWorker = worker as WebWorkerLike & {
        addEventListener(
          type: 'error' | 'messageerror',
          listener: (event: { error?: unknown; message?: string }) => void,
        ): void;
        removeEventListener(
          type: 'error' | 'messageerror',
          listener: (event: { error?: unknown; message?: string }) => void,
        ): void;
      };
      const onWorkerFailure = (event: { error?: unknown; message?: string }): void => {
        const error = event.error instanceof Error ? event.error : new Error(event.message ?? 'Web Worker failed');
        void finish({ cause: 'wire-failure', error });
      };
      eventWorker.addEventListener('error', onWorkerFailure);
      eventWorker.addEventListener('messageerror', onWorkerFailure);
      removeWorkerFailureListeners = () => {
        eventWorker.removeEventListener('error', onWorkerFailure);
        eventWorker.removeEventListener('messageerror', onWorkerFailure);
      };
      port = wrapWorkerAsPort(worker);
      channel = createChannelClient<RuntimeDocumentProtocol>({
        port,
        sessionKey: runtimeChannelSessionKey,
        protocolSchemas: runtimeDocumentProtocolSchemas,
      });
      /* The worker hands over a module's shared interrupt words once; an abort raises their cancel word from here. */
      channel.onNotify('interruptWords', (handoff) => {
        interrupt = handoff;
      });
      // We deliberately do NOT `await channel.ready` here — the fake
      // worker used in unit tests never replies. The runtime client
      // will await readiness before issuing any RPC. Production
      // workers reply with `lh` on module load.
      /* Readiness is observed separately: only a worker that said hello has delivered work to drain. */
      const observeReadiness = async (hello: Promise<unknown>): Promise<void> => {
        try {
          await hello;
          ready = true;
        } catch {
          /* Never ready: close terminates without a drain. */
        }
      };
      void observeReadiness(channel.ready);
      return { channel };
    })();
    return openPromise;
  };

  return {
    id: webWorkerId,
    signalDocumentAbort(evaluationId, generation, reason) {
      return signalDocumentAbort(ensurePools().signalBuffer, evaluationId, generation, reason, interrupt);
    },
    operationTimeoutRecovery: {
      kind: 'terminable',
      async terminate(): Promise<void> {
        await finish({ cause: 'operation-timeout' });
      },
    },
    describe(): TransportDescriptor<WebWorkerId> {
      return webWorkerClientDescribe(options);
    },
    open,
    async initialize(input: RuntimeInitializePayload): Promise<RuntimeInitializeResult> {
      if (!channel) {
        await open();
      }
      if (!channel) {
        throw new Error('webWorkerTransport: channel unavailable after open()');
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
          if (!isClosed && ready && channel) {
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

webWorkerClient.describe = webWorkerClientDescribe;
