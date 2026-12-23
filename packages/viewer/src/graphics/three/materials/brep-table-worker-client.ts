/**
 * The BRep table worker's client (BRep WGSL blueprint, W41b): one lazy worker for the page validates, plans and packs
 * large tables and runs the host's check of a program against an arrived table, one request at a time. The page copies
 * a table's bytes in slices and transfers the copy; the packed blocks are transferred back, and the page opens the
 * table over its own bytes without validating them again.
 */
import { openValidatedFaceTable } from '@taucad/brep-table-core/validated';
import type { ValidatedFaceTable } from '@taucad/brep-table-core/validated';
import type { FaceTable, ParametricArtifact, TracedArtifact } from '@taucad/brep-table-core';
import type { TableCheck } from '@taucad/brep-lift-core/check';
import {
  brepTableStepWords,
  isSameTableSteps,
  loadFailure,
  runInSlices,
} from '#graphics/three/materials/brep-table-pack.js';
import type {
  BrepTableDeviceLimits,
  BrepTableLikeness,
  BrepTableLoad,
  BrepTablePack,
  BrepTableRefusal,
  LoadBrepTableOptions,
} from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTableCheckInput } from '#graphics/three/materials/brep-table-check.js';

/** Milliseconds without a request after which the worker is terminated. */
export const brepTableWorkerIdleMilliseconds = 60_000;

/** What of an artifact's bytes the worker read crosses back: everything but the functions and the bytes. */
export type BrepTableReadMessage = Omit<ValidatedFaceTable, 'bytes'> &
  Readonly<{ artifact?: Omit<TracedArtifact, 'table'> | Omit<Exclude<ParametricArtifact, TracedArtifact>, 'table'> }>;

/** What the page posts. */
export type BrepTableWorkerRequest =
  | Readonly<{
      type: 'load';
      id: number;
      bytes: Uint8Array<ArrayBuffer>;
      budgetBytes: number | undefined;
      limits: BrepTableDeviceLimits;
      /** What tells whether the table can be the one on screen; if so the worker asks before it packs. */
      shown: BrepTableLikeness | undefined;
    }>
  /** The answer to `like`: the table is not the one on screen. */
  | Readonly<{ type: 'continue'; id: number }>
  | Readonly<{ type: 'cancel'; id: number }>
  | (Readonly<{ type: 'check'; id: number }> & BrepTableCheckInput);

/** What the worker posts. */
export type BrepTableWorkerMessage =
  /** The table has the size and bounds of the one on screen: only the page can compare their words. */
  | Readonly<{ type: 'like'; id: number; read: BrepTableReadMessage }>
  | Readonly<{ type: 'loaded'; id: number; read: BrepTableReadMessage; pack: Omit<BrepTablePack, 'table'> }>
  | Readonly<{ type: 'refused'; id: number; refusal: BrepTableRefusal }>
  | Readonly<{ type: 'checked'; id: number; check: TableCheck }>
  | Readonly<{ type: 'failed'; id: number; message: string }>;

/** The part of a `Worker` the client uses, so tests can supply a double. */
export type BrepTableWorkerPort = {
  postMessage(message: BrepTableWorkerRequest, transfer: Transferable[]): void;
  terminate(): void;
  addEventListener(type: 'message' | 'error' | 'messageerror', listener: (event: Event) => void): void;
};

type Handlers = Readonly<{
  answer: (message: BrepTableWorkerMessage) => void;
  /** The worker is gone, or never came. */
  lost: () => void;
}>;

/** The page's side of the worker. */
export type BrepTableWorkerClient = Readonly<{
  /**
   * Loads a table in the worker, to the same result as `loadBrepTable`.
   *
   * @param bytes - The artifact's content. The result's table is over these bytes, or an aligned copy of them.
   * @param options - The host's budget.
   * @param on - `load` is called once with the result, or `unavailable` when no worker can give one; neither after a cancel.
   * @returns Cancels the load.
   */
  load: (
    bytes: Uint8Array<ArrayBuffer>,
    options: LoadBrepTableOptions,
    on: Readonly<{ load: (load: BrepTableLoad) => void; unavailable: () => void }>,
  ) => () => void;
  /** Runs the host's check in the worker, or answers `undefined` when there is none. Rejects when the check throws. */
  check: (input: BrepTableCheckInput) => Promise<TableCheck | undefined>;
}>;

/** Copies bytes into a buffer of their own, in steps. */
function* copySteps(bytes: Uint8Array<ArrayBuffer>): Generator<void, Uint8Array<ArrayBuffer>, void> {
  const copy = new Uint8Array(bytes.byteLength);
  const stepBytes = brepTableStepWords * 4;
  for (let start = 0; start < bytes.byteLength; start += stepBytes) {
    if (start > 0) {
      yield;
    }
    copy.set(bytes.subarray(start, start + stepBytes), start);
  }
  return copy;
}

/** The bytes a table opens over, which must be aligned, and a copy for the worker. */
function* loadCopySteps(
  bytes: Uint8Array<ArrayBuffer>,
): Generator<void, Readonly<Record<'own' | 'sent', Uint8Array<ArrayBuffer>>>, void> {
  const own = bytes.byteOffset % 4 === 0 ? bytes : yield* copySteps(bytes);
  return { own, sent: yield* copySteps(own) };
}

/** Opens what the worker read over the page's own bytes. */
const open = (
  { header, bodyOffset, artifact }: BrepTableReadMessage,
  bytes: Uint8Array<ArrayBuffer>,
): Readonly<{ table: FaceTable; artifact?: ParametricArtifact }> => {
  const table = openValidatedFaceTable({ bytes, header, bodyOffset });
  return artifact === undefined ? { table } : { table, artifact: { ...artifact, table } };
};

/** A device's limits as plain data: a `GPUSupportedLimits` cannot be posted. */
const plainLimits = (limits: BrepTableDeviceLimits): BrepTableDeviceLimits => {
  const names = [
    'maxStorageBufferBindingSize',
    'maxBufferSize',
    'maxStorageBuffersPerShaderStage',
    'maxStorageBuffersInVertexStage',
    'maxStorageBuffersInFragmentStage',
  ] as const;
  return Object.fromEntries(names.flatMap((name) => (limits[name] === undefined ? [] : [[name, limits[name]]])));
};

const likenessOf = ({ surfaceBlock, header }: FaceTable): BrepTableLikeness => ({
  surfaceBlock: { length: surfaceBlock.length },
  header: { bounds: header.bounds },
});

/**
 * Creates a client. The worker starts with the first request, takes them one at a time, and is terminated after a minute
 * without one. A worker that fails before it ever answered is not started again: its script does not load here.
 *
 * @param createWorker - Starts a worker; `undefined` or a throw where there is none.
 * @returns The client.
 */
export const createBrepTableWorkerClient = (
  createWorker: () => BrepTableWorkerPort | undefined,
): BrepTableWorkerClient => {
  let worker: BrepTableWorkerPort | undefined;
  let hasAnswered = false;
  let isUnavailable = false;
  let nextId = 1;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<number, Handlers>();

  const lose = (): void => {
    clearTimeout(idleTimer);
    worker?.terminate();
    worker = undefined;
    isUnavailable ||= !hasAnswered;
    // Not those a fallback starts meanwhile.
    const all = [...pending];
    for (const [id, { lost }] of all) {
      // One that is told may cancel another.
      if (pending.delete(id)) {
        lost();
      }
    }
  };

  const acquire = (): BrepTableWorkerPort | undefined => {
    if (worker !== undefined || isUnavailable) {
      return worker;
    }
    let created: BrepTableWorkerPort | undefined;
    try {
      created = createWorker();
    } catch (error) {
      console.warn('The BRep table worker did not start; large tables load on the page', error);
    }
    if (created === undefined) {
      isUnavailable = true;
      return undefined;
    }
    worker = created;
    created.addEventListener('message', (event) => {
      if (worker !== created) {
        return;
      }
      hasAnswered = true;
      const { data } = event as MessageEvent<BrepTableWorkerMessage>;
      pending.get(data.id)?.answer(data);
    });
    const onFailure = (event: Event): void => {
      // Handled here: every request falls back, so the error does not reach the page as uncaught.
      event.preventDefault();
      if (worker === created) {
        console.warn('The BRep table worker stopped; its tables load on the page', event);
        lose();
      }
    };
    created.addEventListener('error', onFailure);
    created.addEventListener('messageerror', onFailure);
    return created;
  };

  const begin = (handlers: Handlers): number => {
    clearTimeout(idleTimer);
    const id = nextId++;
    pending.set(id, handlers);
    return id;
  };
  const end = (id: number): void => {
    if (pending.delete(id) && pending.size === 0) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        worker?.terminate();
        worker = undefined;
      }, brepTableWorkerIdleMilliseconds);
    }
  };

  /** Posts a request, or loses the worker that cannot take it. */
  const post = (message: BrepTableWorkerRequest, transfer: Transferable[] = []): void => {
    try {
      worker?.postMessage(message, transfer);
    } catch (error) {
      console.warn('The BRep table worker took no request', error);
      lose();
    }
  };

  return {
    // oxlint-disable-next-line max-lines-per-function -- One load: the copy, the question and the answer.
    load(bytes, options, on) {
      const started = performance.now();
      const { shown, limits = {}, budgetBytes } = options;
      if (acquire() === undefined) {
        on.unavailable();
        return () => undefined;
      }
      let own = bytes;
      let cancelSteps = (): void => undefined;
      let isPosted = false;
      const settle = (load: BrepTableLoad): void => {
        end(id);
        on.load(load);
      };
      const refuse = (refusal: BrepTableRefusal): void => {
        settle({ ok: false, refusal, loadMilliseconds: performance.now() - started });
      };
      const failed = (error: unknown): void => {
        if (isPosted) {
          post({ type: 'cancel', id });
        }
        refuse(loadFailure(error));
      };
      const present = (pack: BrepTablePack, read: ReturnType<typeof open>): void => {
        settle({ ok: true, pack, ...read, loadMilliseconds: performance.now() - started });
      };
      const id = begin({
        lost() {
          cancelSteps();
          on.unavailable();
        },
        answer(message) {
          switch (message.type) {
            case 'loaded': {
              const read = open(message.read, own);
              present({ table: read.table, ...message.pack }, read);
              break;
            }
            case 'like': {
              const read = open(message.read, own);
              cancelSteps = runInSlices(isSameTableSteps(shown!.table, read.table), {
                done(isSame) {
                  post({ type: isSame ? 'cancel' : 'continue', id });
                  if (isSame) {
                    present(shown!, read);
                  }
                },
                failed,
              });
              break;
            }
            case 'refused': {
              refuse(message.refusal);
              break;
            }
            case 'failed': {
              refuse(loadFailure(message.message));
              break;
            }
            case 'checked': {
              break;
            }
          }
        },
      });
      cancelSteps = runInSlices(loadCopySteps(bytes), {
        done(copies) {
          own = copies.own;
          isPosted = true;
          post(
            {
              type: 'load',
              id,
              bytes: copies.sent,
              budgetBytes,
              limits: plainLimits(limits),
              shown: shown === undefined ? undefined : likenessOf(shown.table),
            },
            [copies.sent.buffer],
          );
        },
        failed,
      });
      return () => {
        cancelSteps();
        if (pending.has(id)) {
          end(id);
          if (isPosted) {
            post({ type: 'cancel', id });
          }
        }
      };
    },

    async check({ previous, arrived, demotions, changed }) {
      return new Promise((resolve, reject) => {
        if (acquire() === undefined) {
          resolve(undefined);
          return;
        }
        let cancelSteps = (): void => undefined;
        const id = begin({
          lost() {
            cancelSteps();
            resolve(undefined);
          },
          answer(message) {
            end(id);
            if (message.type === 'checked') {
              resolve(message.check);
            } else {
              reject(new Error(message.type === 'failed' ? message.message : `unexpected ${message.type}`));
            }
          },
        });
        cancelSteps = runInSlices(
          (function* copyBoth(): Generator<void, Readonly<Record<'before' | 'after', Uint8Array<ArrayBuffer>>>, void> {
            return { before: yield* copySteps(previous), after: yield* copySteps(arrived) };
          })(),
          {
            done({ before, after }) {
              post({ type: 'check', id, previous: before, arrived: after, demotions, changed }, [
                before.buffer,
                after.buffer,
              ]);
            },
            failed(error) {
              end(id);
              reject(error instanceof Error ? error : new Error(String(error)));
            },
          },
        );
      });
    },
  };
};

/** The page's client. */
export const brepTableWorkerClient = createBrepTableWorkerClient(() =>
  typeof Worker === 'undefined'
    ? undefined
    : new Worker(new URL('../workers/brep-table.worker.ts', import.meta.url), {
        type: 'module',
        name: 'tau-brep-table',
      }),
);
