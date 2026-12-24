/**
 * The BRep table worker's client (BRep WGSL blueprint, W41b): one lazy worker for the page validates, plans and packs
 * large tables, runs the host's check of a program against an arrived table and finds where a table's edges run. Loads
 * and checks go one at a time and ahead of a search, which waits between two of its slices. The page copies a table's
 * bytes in slices and transfers the copy; the packed blocks are transferred back, and the page opens the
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
import type { BrepTableEdgeAnchors } from '#graphics/three/materials/brep-table-edge-anchors.js';
import type { BrepTableCheckInput } from '#graphics/three/materials/brep-table-check.js';

/** Milliseconds without a request after which the worker is terminated. */
export const brepTableWorkerIdleMilliseconds = 60_000;

/**
 * Milliseconds without a word from a worker that owes one, its script's start included, after which it is given up.
 * It says that it works every second; its longest silence is the validation of one table: under a second for 40 MB on a
 * desktop.
 */
export const brepTableWorkerSilentMilliseconds = 10_000;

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
  | (Readonly<{ type: 'check'; id: number }> & BrepTableCheckInput)
  /** Where the edges of a table run. */
  | Readonly<{ type: 'edges'; id: number; bytes: Uint8Array<ArrayBuffer> }>;

/** What the worker posts. */
export type BrepTableWorkerMessage =
  /** Its script has run: it loads here. */
  | Readonly<{ type: 'ready' }>
  /** It has work and goes on with it: what it owes takes longer, and it does not hang. */
  | Readonly<{ type: 'working' }>
  /** The table has the size and bounds of the one on screen: only the page can compare their words. */
  | Readonly<{ type: 'like'; id: number; read: BrepTableReadMessage }>
  | Readonly<{ type: 'loaded'; id: number; read: BrepTableReadMessage; pack: Omit<BrepTablePack, 'table'> }>
  | Readonly<{ type: 'refused'; id: number; refusal: BrepTableRefusal }>
  | Readonly<{ type: 'checked'; id: number; check: TableCheck }>
  | Readonly<{ type: 'edges'; id: number; anchors: readonly BrepTableEdgeAnchors[] }>
  /** The last word on a cancelled request. */
  | Readonly<{ type: 'dropped'; id: number }>
  | Readonly<{ type: 'failed'; id: number; message: string }>;

/** The part of a `Worker` the client uses, so tests can supply a double. */
export type BrepTableWorkerPort = {
  postMessage(message: BrepTableWorkerRequest, transfer: Transferable[]): void;
  terminate(): void;
  addEventListener(type: 'message' | 'error' | 'messageerror', listener: (event: Event) => void): void;
};

/** A word on one request. */
type Answer = Exclude<BrepTableWorkerMessage, Readonly<{ type: 'ready' | 'working' }>>;

type Handlers = Readonly<{
  answer: (message: Answer) => void;
  /** The worker is gone, or never came. */
  lost: () => void;
}>;

/** The page's side of the worker. */
export type BrepTableWorkerClient = Readonly<{
  /** Starts the worker ahead of the first load, whose table then does not wait for its script. */
  warm: () => void;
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
  /**
   * Runs the host's check in the worker, or answers `undefined` when there is none. Rejects when the check throws, or when
   * the input cannot be posted.
   */
  check: (input: BrepTableCheckInput) => Promise<TableCheck | undefined>;
  /**
   * Finds where the edges of a table run (`brepTableEdgeAnchorSteps`) in the worker.
   *
   * @param bytes - The table's content.
   * @param on - `anchors` is called once with those of each part, `failed` with what went wrong, or `unavailable` when no
   *   worker can say; none after a cancel.
   * @returns Cancels the request.
   */
  edges: (
    bytes: Uint8Array<ArrayBuffer>,
    on: Readonly<{
      anchors: (anchors: readonly BrepTableEdgeAnchors[]) => void;
      failed: (error: unknown) => void;
      unavailable: () => void;
    }>,
  ) => () => void;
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
 * Creates a client. The worker starts with the first request or `warm`, and is terminated
 * after a minute without one. One that fails, or says nothing for {@link brepTableWorkerSilentMilliseconds} while the page
 * waits for it, is terminated and its requests are handed back. If its script had not run by then, none is started again.
 *
 * @param createWorker - Starts a worker; `undefined` or a throw where there is none.
 * @returns The client.
 */
export const createBrepTableWorkerClient = (
  createWorker: () => BrepTableWorkerPort | undefined,
): BrepTableWorkerClient => {
  let worker: BrepTableWorkerPort | undefined;
  /** The script of some worker has run on this page. */
  let hasRun = false;
  let isUnavailable = false;
  let nextId = 1;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<number, Handlers>();
  /** What the worker owes a word: its start, and each request posted to it, until it answers or says it dropped it. */
  const owed = new Set<number | 'start'>();

  const stop = (): void => {
    clearTimeout(idleTimer);
    clearTimeout(silenceTimer);
    owed.clear();
    worker?.terminate();
    worker = undefined;
  };

  const lose = (): void => {
    stop();
    isUnavailable ||= !hasRun;
    // Not those a fallback starts meanwhile.
    const all = [...pending];
    for (const [id, { lost }] of all) {
      // One that is told may cancel another.
      if (pending.delete(id)) {
        lost();
      }
    }
  };

  /** Starts the silence over. */
  const listen = (): void => {
    clearTimeout(silenceTimer);
    // Two waits: after a page that was frozen or blocked, the first can end before the answers that came are read.
    let waits = 2;
    const wait = (): void => {
      if (waits === 0) {
        console.warn('The BRep table worker says nothing; its tables load on the page');
        lose();
        return;
      }
      waits -= 1;
      silenceTimer = setTimeout(wait, brepTableWorkerSilentMilliseconds / 2);
    };
    if (owed.size > 0) {
      wait();
    }
  };
  const owe = (what: number | 'start'): void => {
    owed.add(what);
    // A later request does not start the silence over: a drag would put the end off for as long as it lasts.
    if (owed.size === 1) {
      listen();
    }
  };

  /** Starts the minute after which a worker without a request is stopped. */
  const rest = (): void => {
    clearTimeout(idleTimer);
    if (pending.size === 0) {
      idleTimer = setTimeout(stop, brepTableWorkerIdleMilliseconds);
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
      const { data } = event as MessageEvent<BrepTableWorkerMessage>;
      hasRun = true;
      const answer = data.type === 'ready' || data.type === 'working' ? undefined : data;
      if (data.type !== 'working') {
        owed.delete(answer?.id ?? 'start');
      }
      listen();
      if (answer !== undefined) {
        pending.get(answer.id)?.answer(answer);
      }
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
    owe('start');
    return created;
  };

  const begin = (handlers: Handlers): number => {
    clearTimeout(idleTimer);
    const id = nextId++;
    pending.set(id, handlers);
    return id;
  };
  const end = (id: number): void => {
    if (pending.delete(id)) {
      rest();
    }
  };

  /** Posts a request. Throws for one that cannot be cloned, which says nothing of the worker or of other requests. */
  const post = (message: BrepTableWorkerRequest, transfer: Transferable[] = []): void => {
    worker?.postMessage(message, transfer);
    owe(message.id);
  };

  return {
    warm() {
      if (acquire() !== undefined) {
        rest();
      }
    },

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
            case 'checked':
            case 'edges':
            case 'dropped': {
              break;
            }
          }
        },
      });
      cancelSteps = runInSlices(loadCopySteps(bytes), {
        done(copies) {
          own = copies.own;
          try {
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
            isPosted = true;
          } catch (error) {
            console.warn('The BRep table worker took no request; the table loads on the page', error);
            end(id);
            on.unavailable();
          }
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

    edges(bytes, on) {
      if (acquire() === undefined) {
        on.unavailable();
        return () => undefined;
      }
      let cancelSteps = (): void => undefined;
      let isPosted = false;
      const failed = (error: unknown): void => {
        end(id);
        on.failed(error);
      };
      const id = begin({
        lost() {
          cancelSteps();
          on.unavailable();
        },
        answer(message) {
          if (message.type === 'edges') {
            end(id);
            on.anchors(message.anchors);
          } else {
            failed(new Error(message.type === 'failed' ? message.message : `unexpected ${message.type}`));
          }
        },
      });
      cancelSteps = runInSlices(copySteps(bytes), {
        done(copy) {
          try {
            post({ type: 'edges', id, bytes: copy }, [copy.buffer]);
            isPosted = true;
          } catch (error) {
            failed(error);
          }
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
        const failed = (error: unknown): void => {
          end(id);
          reject(error instanceof Error ? error : new Error(String(error)));
        };
        cancelSteps = runInSlices(
          (function* copyBoth(): Generator<void, Readonly<Record<'before' | 'after', Uint8Array<ArrayBuffer>>>, void> {
            return { before: yield* copySteps(previous), after: yield* copySteps(arrived) };
          })(),
          {
            done({ before, after }) {
              try {
                post({ type: 'check', id, previous: before, arrived: after, demotions, changed }, [
                  before.buffer,
                  after.buffer,
                ]);
              } catch (error) {
                failed(error);
              }
            },
            failed,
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
