/**
 * The offline page side's telemetry (offline PWA blueprint revision 7, OW9 item 4; Observability; Finding 22, M8).
 * Loaded on demand with the registration (`use-pwa.ts`), so no interactive tier carries it, and never by the desktop
 * renderer.
 *
 * | Event | When |
 * | --- | --- |
 * | `offline_state` | Read at idle once per page load, and again when the fill driver gets an answer that ends its requests or the worker posts `whole`; never on a timer |
 * | `offline_install` | An install the page watched ends (`onInstallOutcome` of `startServiceWorker`) |
 * | `offline_whole` | A build first reaches whole or settled on this device: once per build, across tabs |
 * | `offline_report` | Each worker report record (`offline-report.ts`), drained |
 *
 * **State.** A `state`, `cause` or count that `readOfflineAvailability` reports is forwarded as it stands, so a package
 * that adds one there edits nothing here. What the page can tell without it is derived: `none` (no controller; cause
 * `unsupported` where there is no `serviceWorker`), `whole`, `filling` (this page's driver may ask), and otherwise
 * `stopped` with the cause `offline` or `save-data`, or `boot`.
 *
 * **Consent.** Events go through the analytics boundary's capture (`#telemetry/offline-capture.js`), whose decision has
 * three states. While no decision is known nothing is sent and nothing deleted: the report records stay, and the events
 * the page owes wait in memory (the latest `offline_state`; the others in order, at most {@link waitingEventLimit}, the
 * oldest dropped). On admission the waiting events are sent and the records drained. On a decline the waiting events are
 * dropped and the records deleted, unsent. `offline_whole`'s once-per-build marker is written only after the capture
 * answered true.
 *
 * **Reports.** Drained at idle once per page load, on each {@link offlineReportMessageType} message and on admission,
 * under the Web Lock {@link reportLockName}, so one tab sends each; a record is deleted once its event was handed over.
 */
import { readOfflineCapture, subscribeOfflineCapture } from '#telemetry/offline-capture.js';
import type { OfflineCaptureState } from '#telemetry/offline-capture.js';
import { readOfflineAvailability } from '#offline/offline-availability.js';
import type { OfflineAvailability } from '#offline/offline-availability.js';
import { isOfflineReportKey, isOfflineReportMessage, parseOfflineReport } from '#offline/offline-report.js';
import { fillMessageType, versionStateCacheName } from '#offline/pwa-messages.js';
import { pageOfflineRequestStore, saveDataBlocksFill, saveDataOn } from '#offline/offline-request.js';
import { readJsonRecord, readVersionPointers } from '#offline/version-records.js';
import { whenPageIdle } from '#offline/page-idle.js';
import { fleetLockName } from '#offline/pwa-registration.js';
import type { FillEvent, FleetLock, InstallOutcome } from '#offline/pwa-registration.js';

/* eslint-disable @typescript-eslint/naming-convention -- event and property names are analytics wire names. */

/** The Web Lock under which a tab drains the report records, so the tabs send each once. */
export const reportLockName = 'tau-offline-reports';

/** Where the page keeps, by build, the first fill request's time, the `stored` answers and the `offline_whole` marker. */
export const wholeProgressKey = 'tau-offline-whole';

/** How many builds' progress the page keeps. */
const wholeProgressKept = 4;

/** The most non-state events kept while no decision is known; the oldest is dropped. */
export const waitingEventLimit = 20;

/** The most missing paths an `offline_state` carries. */
const missingPathLimit = 10;

/** The states `offline_state` names (Observability). */
export type OfflineState = 'none' | 'boot' | 'filling' | 'whole' | 'settled' | 'stopped';

/** What a reading may carry beyond what `main` reports: forwarded as it stands. */
export type OfflineReading = OfflineAvailability &
  Readonly<{
    state?: string;
    cause?: string;
    missingFiles?: number;
    missingPaths?: readonly string[];
  }>;

/** The page's service worker container, as the telemetry reads it. */
export type TelemetryContainer = Pick<ServiceWorkerContainer, 'addEventListener' | 'removeEventListener'> &
  Readonly<{
    // oxlint-disable-next-line typescript/no-restricted-types -- The DOM answers an uncontrolled page with `null`.
    controller: Pick<ServiceWorker, 'postMessage'> | null;
    getRegistration: () => Promise<Pick<ServiceWorkerRegistration, 'waiting'> | undefined>;
  }>;

/** The analytics decision's source: `#telemetry/offline-capture.js` by default. */
export type CaptureSource = Readonly<{
  read: () => OfflineCaptureState;
  subscribe: (listener: (state: OfflineCaptureState) => void) => () => void;
}>;

/** A record cache as the drain uses it. */
type ReportCache = Pick<Cache, 'keys' | 'match' | 'delete'>;

/** What the telemetry reads; the page's own by default. */
export type OfflineTelemetryDeps = Readonly<{
  /** This page's build id (`readBuildId`), `0` when unknown. */
  buildId: number;
  /** Whether the page now shows a route whose class asks for the fill (`startsFill`). */
  startsFill: () => boolean;
  /** The page's service worker container; `undefined` where there is none. */
  container?: TelemetryContainer;
  caches?: Pick<CacheStorage, 'has' | 'open'>;
  origin?: string;
  /** Where the `offline_whole` progress is kept; `undefined` when storage is unavailable. */
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  /** Runs a callback under a named exclusive lock: the page's Web Lock by default. */
  lock?: FleetLock;
  whenIdle?: (callback: () => void) => () => void;
  readAvailability?: () => Promise<OfflineReading>;
  isOnline?: () => boolean;
  /** Whether `Save-Data` keeps this page from asking (no stored request). */
  saveDataBlocks?: () => Promise<boolean>;
  /** Whether the browser says `Save-Data`. */
  saveData?: () => boolean;
  /** Whether the app runs as an installed app (`display-mode: standalone`). */
  standalone?: () => boolean;
  capture?: CaptureSource;
  now?: () => number;
}>;

/** The page's handle on the telemetry. */
export type OfflineTelemetry = Readonly<{
  /** `startServiceWorker`'s `onInstallOutcome`. */
  onInstallOutcome: (outcome: InstallOutcome, milliseconds: number) => void;
  /** `startServiceWorker`'s `onFillEvent`. */
  onFillEvent: (event: FillEvent) => void;
  stop: () => void;
}>;

type Properties = Readonly<Record<string, unknown>>;
type WaitingEvent = Readonly<{ event: string; properties: Properties }>;

/** One build's progress toward whole, kept in `localStorage`. */
type WholeProgress = { firstAsk?: number; batches: number; sent?: boolean };

const pageLock: FleetLock = async <T>(name: string, callback: () => Promise<T>): Promise<T> => {
  const locks = (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;
  return locks === undefined ? callback() : (locks.request(name, callback) as Promise<T>);
};

const readPageStorage = (): Pick<Storage, 'getItem' | 'setItem'> | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

const readPageContainer = (): TelemetryContainer | undefined => {
  try {
    const navigatorLike = globalThis.navigator as Navigator | undefined;
    return navigatorLike !== undefined && 'serviceWorker' in navigatorLike
      ? (navigatorLike.serviceWorker as unknown as TelemetryContainer)
      : undefined;
  } catch {
    return undefined;
  }
};

/** The page's registration, or `undefined` with none or when the read fails. */
const readRegistration = async (
  container: TelemetryContainer | undefined,
): Promise<Pick<ServiceWorkerRegistration, 'waiting'> | undefined> => {
  try {
    return await container?.getRegistration();
  } catch {
    return undefined;
  }
};

const readProgress = (storage: Pick<Storage, 'getItem'> | undefined): Record<string, WholeProgress> => {
  try {
    const parsed = JSON.parse(storage?.getItem(wholeProgressKey) ?? '{}') as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, WholeProgress>)
      : {};
  } catch {
    return {};
  }
};

const writeProgress = (
  storage: Pick<Storage, 'setItem'> | undefined,
  progress: Readonly<Record<string, WholeProgress>>,
): void => {
  const kept = Object.keys(progress)
    .toSorted((left, right) => Number(right) - Number(left))
    .slice(0, wholeProgressKept);
  try {
    storage?.setItem(
      wholeProgressKey,
      JSON.stringify(Object.fromEntries(kept.map((build) => [build, progress[build]]))),
    );
  } catch {
    // Storage full or refused: the counts start again at the next answer.
  }
};

/**
 * Start the offline telemetry for this page's life.
 *
 * @param deps - The page's build, its route predicate and, for tests, its sources.
 * @returns The hooks `startServiceWorker` takes, and a stop.
 */
export const startOfflineTelemetry = (deps: OfflineTelemetryDeps): OfflineTelemetry => {
  const container = 'container' in deps ? deps.container : readPageContainer();
  const storageCaches = deps.caches ?? ('caches' in globalThis ? globalThis.caches : undefined);
  const origin = deps.origin ?? globalThis.location.origin;
  const storage = 'storage' in deps ? deps.storage : readPageStorage();
  const lock = deps.lock ?? pageLock;
  const now = deps.now ?? Date.now;
  const capture: CaptureSource = deps.capture ?? { read: readOfflineCapture, subscribe: subscribeOfflineCapture };
  const isOnline = deps.isOnline ?? (() => globalThis.navigator.onLine);
  const saveDataBlocks =
    deps.saveDataBlocks ?? (async () => saveDataBlocksFill(globalThis.navigator, pageOfflineRequestStore()));
  const saveData = deps.saveData ?? (() => saveDataOn(globalThis.navigator));
  const standalone =
    deps.standalone ??
    (() => typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(display-mode: standalone)').matches);
  const readAvailability =
    deps.readAvailability ??
    (async (): Promise<OfflineReading> => {
      const controller = container?.controller ?? null;
      return readOfflineAvailability({
        caches: storageCaches,
        origin,
        controller,
        // Only a controlled page asks its worker anything, so only it needs to know whether an update waits.
        registration: controller === null ? undefined : await readRegistration(container),
      });
    });

  /** Read through an object and a function: a stop may come while a reading is awaited. */
  const life = { stopped: false };
  const isStopped = (): boolean => life.stopped;
  /** The answers ended this page's fill requests, until a new worker takes control. */
  let fillEnded = false;
  let lastAskAt: number | undefined;
  let latestState: Properties | undefined;
  const waiting: WaitingEvent[] = [];
  /** A build that reached whole or settled while no decision was known: its event waits for admission. */
  let wholeWaiting: Readonly<{ build: number; settled: boolean }> | undefined;

  const decision = (): OfflineCaptureState => capture.read();

  /** Send now when admitted; keep while undecided; drop when declined. */
  const send = (event: string, properties: Properties): void => {
    const current = decision();
    if (current.decision === 'admitted') {
      current.capture(event, properties);
      return;
    }
    if (current.decision === 'undecided') {
      if (event === 'offline_state') {
        latestState = properties;
        return;
      }
      waiting.push({ event, properties });
      if (waiting.length > waitingEventLimit) {
        waiting.shift();
      }
    }
  };

  const openRecords = async (): Promise<ReportCache | undefined> => {
    if (storageCaches === undefined || !(await storageCaches.has(versionStateCacheName))) {
      return undefined;
    }
    return storageCaches.open(versionStateCacheName);
  };

  /** Hand each report record over (or, declined, delete it unsent), under the reports' lock. */
  const drain = async (): Promise<void> => {
    if (life.stopped || decision().decision === 'undecided') {
      return;
    }
    try {
      await lock(reportLockName, async () => {
        const records = await openRecords();
        if (records === undefined) {
          return;
        }
        const requests = await records.keys();
        const keys = requests
          .map((request) => request.url)
          .filter((key) => isOfflineReportKey(origin, key))
          .toSorted();
        for (const key of keys) {
          const current = decision();
          if (current.decision === 'undecided') {
            return;
          }
          // oxlint-disable-next-line no-await-in-loop -- At most fifty records, read and sent in order.
          const report = parseOfflineReport(await readJsonRecord(records, key));
          const handedOver =
            report === undefined ||
            current.decision === 'declined' ||
            current.capture('offline_report', { report: report.event, ...report.props, at: report.at });
          if (handedOver) {
            // oxlint-disable-next-line no-await-in-loop -- Deleted before the next is sent, so a cut drain repeats none.
            await records.delete(key);
          }
        }
      });
    } catch {
      // Storage refused or gone: the records stay for the next drain.
    }
  };

  /** Send `offline_whole` for a build once, across tabs, under the fleet rule's lock; the marker follows the capture. */
  const sendWhole = async (build: number, settled: boolean): Promise<void> => {
    if (build <= 0) {
      return;
    }
    try {
      await lock(fleetLockName, async () => {
        const progress = readProgress(storage);
        const entry: WholeProgress = progress[String(build)] ?? { batches: 0 };
        if (entry.sent === true) {
          return;
        }
        const current = decision();
        if (current.decision !== 'admitted') {
          wholeWaiting = current.decision === 'undecided' ? { build, settled } : undefined;
          return;
        }
        wholeWaiting = undefined;
        const sent = current.capture('offline_whole', {
          ms_since_first_ask: entry.firstAsk === undefined ? null : Math.max(0, now() - entry.firstAsk),
          batches: entry.batches,
          settled,
        });
        if (sent) {
          writeProgress(storage, { ...readProgress(storage), [String(build)]: { ...entry, sent: true } });
        }
      });
    } catch {
      // No lock or no storage: the next reading tries again.
    }
  };

  /** Read the state now and send `offline_state`; a whole or settled version sends `offline_whole` too. */
  const readState = async (): Promise<void> => {
    if (life.stopped) {
      return;
    }
    if (container === undefined) {
      send('offline_state', {
        state: 'none',
        cause: 'unsupported',
        controlled: false,
        worker_build_matches: false,
        save_data: saveData(),
        standalone: standalone(),
      });
      return;
    }
    try {
      const controlled = container.controller !== null;
      const [reading, activeBuild] = await Promise.all([readAvailability(), readActiveBuild()]);
      const derived = await deriveState(controlled, reading);
      const state = typeof reading.state === 'string' ? reading.state : derived.state;
      const cause = typeof reading.cause === 'string' ? reading.cause : derived.cause;
      if (isStopped()) {
        return;
      }
      send('offline_state', {
        state,
        ...(cause === undefined ? {} : { cause }),
        controlled,
        worker_build_matches: activeBuild !== undefined && activeBuild === deps.buildId,
        ...(typeof reading.missingFiles === 'number' ? { missing_files: reading.missingFiles } : {}),
        ...(state === 'settled' && Array.isArray(reading.missingPaths)
          ? { missing_paths: reading.missingPaths.slice(0, missingPathLimit) }
          : {}),
        save_data: saveData(),
        standalone: standalone(),
      });
      if ((state === 'whole' || state === 'settled') && activeBuild !== undefined) {
        await sendWhole(activeBuild, state === 'settled');
      }
    } catch {
      // A reading that failed sends nothing; the next one tries again.
    }
  };

  const readActiveBuild = async (): Promise<number | undefined> => {
    try {
      const records = await openRecords();
      if (records === undefined) {
        return undefined;
      }
      const pointers = await readVersionPointers(records, origin);
      return pointers.active;
    } catch {
      return undefined;
    }
  };

  const deriveState = async (
    controlled: boolean,
    reading: OfflineReading,
  ): Promise<Readonly<{ state: OfflineState; cause?: string }>> => {
    if (!controlled) {
      return { state: 'none' };
    }
    if (reading.whole) {
      return { state: 'whole' };
    }
    if (!isOnline()) {
      return { state: 'stopped', cause: 'offline' };
    }
    if (await saveDataBlocks()) {
      return { state: 'stopped', cause: 'save-data' };
    }
    return deps.startsFill() && !fillEnded ? { state: 'filling' } : { state: 'boot' };
  };

  // async-iife: bootstrap -- each reading and drain owns its errors.
  const later = (work: () => Promise<void>): void => {
    void work();
  };

  const onDecision = (next: OfflineCaptureState): void => {
    if (life.stopped) {
      return;
    }
    if (next.decision === 'undecided') {
      return;
    }
    const owed = [
      ...(latestState === undefined ? [] : [{ event: 'offline_state', properties: latestState }]),
      ...waiting,
    ];
    latestState = undefined;
    waiting.length = 0;
    const whole = wholeWaiting;
    wholeWaiting = undefined;
    if (next.decision === 'admitted') {
      for (const { event, properties } of owed) {
        next.capture(event, properties);
      }
      if (whole !== undefined) {
        later(async () => sendWhole(whole.build, whole.settled));
      }
    }
    later(drain);
  };

  const onMessage = (event: MessageEvent): void => {
    if (isOfflineReportMessage(event.data)) {
      later(drain);
      return;
    }
    const data = event.data as { type?: unknown; result?: unknown } | undefined;
    if (data?.type === fillMessageType && data.result === 'whole') {
      later(readState);
    }
  };
  const onControllerChange = (): void => {
    fillEnded = false;
  };
  container?.addEventListener('message', onMessage);
  container?.addEventListener('controllerchange', onControllerChange);
  const unsubscribe = capture.subscribe(onDecision);
  const cancelIdle = (deps.whenIdle ?? whenPageIdle)(() => {
    later(readState);
    later(drain);
  });

  return {
    onInstallOutcome: (outcome, milliseconds) => {
      if (!life.stopped) {
        send('offline_install', { outcome, ms: Math.round(milliseconds) });
      }
    },
    onFillEvent: (event) => {
      if (life.stopped) {
        return;
      }
      if (event.kind === 'asked') {
        lastAskAt ??= now();
        return;
      }
      const build = event.answer?.buildId;
      if (build !== undefined && build > 0) {
        const progress = readProgress(storage);
        const entry: WholeProgress = progress[String(build)] ?? { batches: 0 };
        writeProgress(storage, {
          ...progress,
          [String(build)]: {
            ...entry,
            ...(entry.firstAsk === undefined && lastAskAt !== undefined ? { firstAsk: lastAskAt } : {}),
            batches: entry.batches + (event.answer?.result === 'stored' ? 1 : 0),
          },
        });
      }
      if (event.ends) {
        fillEnded = true;
        later(readState);
      }
    },
    stop: () => {
      life.stopped = true;
      cancelIdle();
      unsubscribe();
      container?.removeEventListener('message', onMessage);
      container?.removeEventListener('controllerchange', onControllerChange);
    },
  };
};

/* eslint-enable @typescript-eslint/naming-convention -- restore application naming rules. */
