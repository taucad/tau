/* The table worker's own module, run in this thread behind messages that are cloned and transferred as a worker's are. */
import { vi } from 'vitest';
import type {
  BrepTableWorkerPort,
  BrepTableWorkerRequest,
} from '#graphics/three/materials/brep-table-worker-client.js';

/** A worker started here, and what passed. */
export type StartedWorker = Readonly<{
  /** Its script has run. */
  booted: Promise<void>;
  port: BrepTableWorkerPort;
  requests: Array<BrepTableWorkerRequest['type']>;
  messages: string[];
  isTerminated: () => boolean;
  /** Reports the failure a browser reports for a script that does not load, or a worker that dies. */
  crash: () => void;
  /** Withholds what it says from now on, and returns what lets all of it through. */
  hush: () => () => void;
}>;

const booting = new Set<Promise<void>>();

/** Wait until the script of every worker started here has run: it needs the stubbed globals until then. */
export const workersBooted = async (): Promise<void> => {
  await Promise.all(booting);
  booting.clear();
};

/**
 * Loads the worker module and returns what starts one. Each start gets a module of its own, as a `Worker` does.
 *
 * @returns The starter, for `createBrepTableWorkerClient`.
 */
export const workerStarter = (): Readonly<{ start: () => BrepTableWorkerPort; started: StartedWorker[] }> => {
  const started: StartedWorker[] = [];
  const start = (): BrepTableWorkerPort => {
    const listeners = new Map<string, Array<(event: Event) => void>>();
    const tell = (type: string, event: unknown): void => {
      for (const listener of listeners.get(type) ?? []) {
        listener(event as Event);
      }
    };
    let isTerminated = false;
    /** What a hushed worker said. */
    let withheld: unknown[] | undefined;
    const requests: Array<BrepTableWorkerRequest['type']> = [];
    const messages: string[] = [];
    let receive: ((event: unknown) => void) | undefined;
    /** What was posted while the script loaded. */
    const inbox: unknown[] = [];
    const deliver = (event: unknown): void => {
      setTimeout(() => {
        if (!isTerminated) {
          receive!(event);
        }
      }, 0);
    };
    const boot = async (): Promise<void> => {
      vi.resetModules();
      vi.stubGlobal('addEventListener', (_: string, listener: (event: unknown) => void) => {
        receive = listener;
        for (const event of inbox) {
          deliver(event);
        }
      });
      vi.stubGlobal('postMessage', (message: { type: string }, transfer: Transferable[] = []) => {
        const data = structuredClone(message, { transfer });
        messages.push(message.type);
        setTimeout(() => {
          if (withheld !== undefined) {
            withheld.push({ data });
          } else if (!isTerminated) {
            tell('message', { data });
          }
        }, 0);
      });
      await import('#graphics/three/workers/brep-table.worker.js');
    };
    const port: BrepTableWorkerPort = {
      postMessage(message, transfer) {
        const data = structuredClone(message, { transfer });
        requests.push(message.type);
        if (receive === undefined) {
          inbox.push({ data });
        } else {
          deliver({ data });
        }
      },
      terminate() {
        isTerminated = true;
      },
      addEventListener(type, listener) {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
    };
    const booted = boot();
    booting.add(booted);
    started.push({
      booted,
      port,
      requests,
      messages,
      isTerminated: () => isTerminated,
      crash() {
        tell('error', new Event('error', { cancelable: true }));
      },
      hush() {
        const said: unknown[] = [];
        withheld = said;
        return () => {
          withheld = undefined;
          // Terminated or not: a message can be on its way when the page gives the worker up.
          for (const event of said) {
            tell('message', event);
          }
        };
      },
    });
    return port;
  };
  return { start, started };
};
