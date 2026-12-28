import { createAsyncLogic, setup, types } from 'xstate';
import { eventSchemas } from '@taucad/ui-core/lib/xstate.lib';
import { isDesktopTarget } from '#lib/build-target.js';
import { readOfflineAvailability } from '#offline/offline-availability.js';
import type { OfflineAvailability } from '#offline/offline-availability.js';
import {
  announceOfflineRequest,
  pageOfflineRequestStore,
  readOfflineRequest,
  saveDataOn,
  writeOfflineRequest,
} from '#offline/offline-request.js';

/** How often the row reads the worker's whole record and bytes again while it is shown. Milliseconds. */
export const offlineAvailabilityRefresh = 2000;

/** What the row shows: the reading, the person's request and `Save-Data`. */
export type OfflineAvailabilityRow = Readonly<{
  supported: boolean;
  saveData: boolean;
  requested: boolean;
  availability: OfflineAvailability | undefined;
}>;

/**
 * What the row's status line says (OW7), worked out from a reading: whether a worker can keep Tau offline here, whether
 * the active version is whole or settled (with or without every shell's closure), or, while it is not, what keeps the
 * download from going on: data saver without the person's request, a full storage quota or too little free storage.
 */
export type OfflineRowStatus =
  | Readonly<{ kind: 'unsupported' }>
  | Readonly<{ kind: 'whole' }>
  /** Settled, and every shell's closure is stored: Tau opens offline, without the files this browser refused. */
  | Readonly<{ kind: 'settled'; missing: number }>
  /** Settled, and a shell's closure is among the missing files: Tau cannot open offline in this browser. */
  | Readonly<{ kind: 'cannot-open'; missing: number }>
  | Readonly<{ kind: 'save-data' }>
  | Readonly<{ kind: 'quota' }>
  | Readonly<{ kind: 'no-headroom' }>
  | Readonly<{ kind: 'filling' }>;

/**
 * The row's status for a reading.
 *
 * @param row - The reading.
 * @returns What the status line says.
 */
export const offlineRowStatus = (row: OfflineAvailabilityRow): OfflineRowStatus => {
  const { availability } = row;
  if (!row.supported) {
    return { kind: 'unsupported' };
  }
  if (availability?.whole === true) {
    return { kind: 'whole' };
  }
  if (availability?.settled !== undefined) {
    const missing = availability.settled.count;
    return availability.settled.shells ? { kind: 'settled', missing } : { kind: 'cannot-open', missing };
  }
  if (row.saveData && !row.requested) {
    return { kind: 'save-data' };
  }
  if (availability?.cause !== undefined) {
    return { kind: availability.cause };
  }
  return { kind: 'filling' };
};

type RowContext = { readonly row: OfflineAvailabilityRow | undefined };

type RowEvent = { readonly type: 'requestChanged'; readonly requested: boolean };

/**
 * Whether this page can keep Tau offline at all: a production web build (the gates of `use-pwa.ts`'s
 * `isServiceWorkerBuild`, read here, not imported: importing that module into Settings' chunk splits the interactive
 * tier's route-class registry into a request of its own) in a browser with service workers and Cache Storage.
 *
 * @returns Whether a worker can keep Tau offline here.
 */
const isSupported = (): boolean =>
  import.meta.env.PROD &&
  import.meta.env.TAU_SERVICE_WORKER === 'enabled' &&
  !isDesktopTarget() &&
  'serviceWorker' in globalThis.navigator &&
  'caches' in globalThis;

/**
 * Read the row's state now: the request, `Save-Data`, and the worker's whole record and bytes (none while one waits).
 *
 * @returns The row's state.
 */
export const readOfflineAvailabilityRow = async (): Promise<OfflineAvailabilityRow> => {
  const supported = isSupported();
  const saveData = saveDataOn(globalThis.navigator);
  if (!supported) {
    return { supported, saveData, requested: false, availability: undefined };
  }
  const { serviceWorker } = globalThis.navigator;
  const [requested, availability] = await Promise.all([
    readOfflineRequest(pageOfflineRequestStore()),
    serviceWorker
      .getRegistration()
      .catch(() => undefined)
      .then(async (registration) =>
        readOfflineAvailability({
          caches: globalThis.caches,
          origin: globalThis.location.origin,
          controller: serviceWorker.controller,
          // With a waiting worker the reading asks the active one nothing (K1).
          registration,
        }),
      ),
  ]);
  return { supported, saveData, requested, availability };
};

/** Reads the row once. */
const readRow = createAsyncLogic<OfflineAvailabilityRow>({
  run: async ({ signal }) => {
    const row = await readOfflineAvailabilityRow();
    signal.throwIfAborted();
    return row;
  },
});

/**
 * Stores or removes the person's request, then tells every page to ask, whether or not the write landed. Without
 * IndexedDB there is nothing to store and nothing to announce.
 */
const writeRequest = createAsyncLogic<void, { readonly requested: boolean }>({
  run: async ({ input }) => {
    const factory = pageOfflineRequestStore();
    if (factory === undefined) {
      return;
    }
    try {
      await writeOfflineRequest(factory, input.requested);
    } finally {
      announceOfflineRequest();
    }
  },
});

/**
 * Settings' "Make Tau available offline" row while it is shown (OW4): it reads the row, waits
 * {@link offlineAvailabilityRefresh} and reads again, until the row unmounts and stops it. A reading asks a waiting
 * worker's active predecessor nothing (`readOfflineAvailability`, K1). When the person turns the switch, the row shows
 * their choice at once, stores it, and reads again; a reading in flight is dropped, so it cannot undo the choice.
 *
 *   reading --done/error--> waiting --after refresh--> reading
 *      \__________requestChanged__________/--> writing --done/error--> reading
 */
export const offlineAvailabilityRowMachine = setup({
  schemas: {
    context: types<RowContext>(),
    events: eventSchemas<RowEvent>(),
  },
  actors: { readRow, writeRequest },
  delays: { refresh: offlineAvailabilityRefresh },
}).createMachine({
  id: 'offline-availability-row',
  context: { row: undefined },
  initial: 'reading',
  on: {
    requestChanged: ({ context, event }) => ({
      target: '.writing',
      reenter: true,
      context: { row: context.row === undefined ? undefined : { ...context.row, requested: event.requested } },
    }),
  },
  states: {
    reading: {
      invoke: {
        src: 'readRow',
        onDone: ({ event }) => ({ target: 'waiting', context: { row: event.output } }),
        // A failed reading keeps the last one; the next refresh tries again.
        onError: { target: 'waiting' },
      },
    },
    waiting: {
      after: { refresh: { target: 'reading' } },
    },
    writing: {
      invoke: {
        src: 'writeRequest',
        input: ({ event }) => ({ requested: event.requested }),
        onDone: { target: 'reading' },
        onError: { target: 'reading' },
      },
    },
  },
});
