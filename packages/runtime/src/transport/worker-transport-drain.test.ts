/**
 * D9 rule 6: a worker transport drains its delivered publications before it terminates the thread.
 * A client that closes right after a delivery still finds the build in its store, as the in-process
 * and Electron transports already did. The web client drives the same worker entry through a
 * `WebWorkerLike` over the Node thread, so both clients meet a real worker that is really terminated.
 */

import { Worker as NodeWorker } from 'node:worker_threads';
import type { WorkerOptions } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { createMemoryComputeEngine } from '#cache/memory-compute-engine.js';
import { _registerComputeStore } from '#cache/kernel-compute-runtime.js';
import { createRuntimeClient } from '#client/runtime-document-client-core.js';
import { fromMemoryFs } from '#filesystem/runtime-filesystem.js';
import { nodeWorkerTransport } from '#transport/node-worker-transport.js';
import { webWorkerTransport } from '#transport/web-worker-transport.js';
import type { WebWorkerLike } from '#transport/web-worker-client.js';
import type { ComputeStore } from '#types/runtime-compute.types.js';

/** Runs the `.ts` fixture entry under tsx; the transport's own `workerCtor` seam. */
class TsxWorker extends NodeWorker {
  public constructor(url: string | URL, options?: WorkerOptions) {
    super(url, { ...options, execArgv: ['--import', 'tsx'] });
  }
}

const fixtureUrl = new URL('worker-transport-drain.fixture.ts', import.meta.url);

type Relay = (data: unknown) => void;
type Listener = (event: { data: unknown; error?: unknown }) => void;

/** A browser-shaped worker over a Node thread: the web client's wire is the same channel. */
const webWorkerOverNodeThread = (): WebWorkerLike => {
  const thread = new TsxWorker(fixtureUrl);
  const relays = new Map<string, Map<Listener, Relay>>();
  /* The client also listens for `error` and `messageerror`, which a thread reports as `error`. */
  const eventOf = (type: string): 'message' | 'error' => (type === 'message' ? 'message' : 'error');
  return {
    postMessage(value: unknown, transfer?: readonly Transferable[]) {
      thread.postMessage(value, transfer as Parameters<NodeWorker['postMessage']>[1]);
    },
    addEventListener(type: string, listener: Listener) {
      const relay: Relay = (data) => {
        listener(type === 'message' ? { data } : { data: undefined, error: data });
      };
      const byListener = relays.get(type) ?? new Map<Listener, Relay>();
      byListener.set(listener, relay);
      relays.set(type, byListener);
      thread.on(eventOf(type), relay);
    },
    removeEventListener(type: string, listener: Listener) {
      const relay = relays.get(type)?.get(listener);
      if (relay) {
        thread.off(eventOf(type), relay);
        relays.get(type)?.delete(listener);
      }
    },
    terminate() {
      void thread.terminate();
    },
  };
};
type RuntimeTransport = Parameters<typeof createRuntimeClient>[0]['transport'];

describe('worker transports — drain before terminate (D9)', () => {
  it.each([
    [
      'nodeWorkerTransport',
      (store: ComputeStore): RuntimeTransport =>
        nodeWorkerTransport({
          url: fixtureUrl,
          workerCtor: TsxWorker,
          fileSystem: fromMemoryFs({ 'main.fixture': 'drain' }),
          compute: { mode: 'durable', store },
        }),
    ],
    [
      'webWorkerTransport',
      (store: ComputeStore): RuntimeTransport =>
        webWorkerTransport({
          createWorker: webWorkerOverNodeThread,
          fileSystem: fromMemoryFs({ 'main.fixture': 'drain' }),
          compute: { mode: 'durable', store },
        }),
    ],
  ] as const)(
    'should store a build whose publication is still encoding when a %s client shuts down',
    async (_name, createTransport) => {
      const authority = createMemoryComputeEngine();
      const control = authority.control({ workspace: 'drain' });
      const store = _registerComputeStore({
        spec: Object.freeze({}) as ComputeStore,
        engine: authority.engine,
        workspace: 'drain',
        control,
      });
      const client = createRuntimeClient({ transport: createTransport(store) });
      const document = client.open({ source: { path: 'main.fixture' }, watch: false });
      const outcome = await document.evaluation();
      expect(outcome.superseded).toBe(false);
      if (!outcome.superseded) {
        expect(outcome.evaluation.success, JSON.stringify(outcome.evaluation.issues)).toBe(true);
      }
      const delivered = await control.inspect({});
      expect(delivered.entries, 'the build publishes after delivery, not on the result path').toBe(0);

      document.close();
      await client.shutdown();

      const closed = await control.inspect({});
      expect(closed.entries).toBe(1);
    },
    30_000,
  );
});
