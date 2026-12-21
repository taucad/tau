/**
 * What the error tracker is told about the page's service worker with every code-load failure (offline-first course
 * review R7): whether a worker controlled the page (`controlled`), and whether that worker, of the page's own build,
 * holds its whole catalogue (`version_whole`): every catalogue entry stored or superseded, the boot tier its install
 * stored and the rest its update's diff batch and the fill stored (offline PWA blueprint revision 6, OW3). Packs are
 * outside the catalogue, so `true` says every chunk the page could load from the version is held, packs aside; `false`
 * is the fill window, a version whose missing files only the fill fetches. The course review's claim is that a page opened from a version the device wholly holds never sees a module-load error,
 * so the target is zero events tagged `controlled` = `true` and `version_whole` = `true`. Instrumentation only: nothing
 * here recovers, retries or changes what the page does.
 */
import { isPageHidden } from '@taucad/ui-core/lib/page-visibility';
import { readBuildId } from '#lib/build-identity.js';
import { versionStateMessageType } from '#offline/pwa-messages.js';
import type { VersionStateAnswer } from '#offline/pwa-messages.js';

/**
 * The two tags, as Sentry tag values. `version_whole`: `true` or `false` for the page's own build's worker,
 * `other_build` when the worker that answered is another build (its catalogue says nothing of the page's), and
 * `unknown` when no worker controls the page, the page does not know its own build, the worker did not answer in time,
 * or the page was hidden.
 */
export type CodeLoadWorkerTags = Readonly<{
  controlled: 'true' | 'false';
  version_whole: 'true' | 'false' | 'other_build' | 'unknown';
}>;

/** How long a report waits for the worker's answer before it says `unknown`. Milliseconds. */
export const versionStateWait = 1000;

/** The worker a page talks to, as far as the tags need it. */
export type WorkerContainer = Readonly<{
  // oxlint-disable-next-line typescript/no-restricted-types -- The DOM answers an uncontrolled page with `null`.
  controller: { postMessage(message: unknown, transfer: Transferable[]): void } | null;
}>;

/** Whether the page is hidden, and its becoming hidden: a hidden page may be frozen or go, so nothing waits on it. */
export type PageHide = Readonly<{
  isHidden: () => boolean;
  /** Calls the listener when the page is hidden or goes; returns the unsubscribe. */
  subscribe: (listener: () => void) => () => void;
}>;

/**
 * The page's own hide (`isPageHidden`): the document turning hidden, or any `pagehide`, kept in the back/forward cache
 * or not. A `pagehide` ends the wait itself, whichever listener notes it first.
 */
const pageHide: PageHide = {
  isHidden: isPageHidden,
  subscribe: (listener) => {
    const onVisibilityChange = (): void => {
      if (isPageHidden()) {
        listener();
      }
    };
    globalThis.addEventListener('pagehide', listener);
    globalThis.document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      globalThis.removeEventListener('pagehide', listener);
      globalThis.document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  },
};

/** The page's service worker container; `undefined` where there is none or it cannot be read (storage blocked). */
const readContainer = (): WorkerContainer | undefined => {
  try {
    return (globalThis.navigator as Navigator | undefined)?.serviceWorker as WorkerContainer | undefined;
  } catch {
    // A browser with site storage blocked throws `SecurityError` on the read: no worker can control the page.
    return undefined;
  }
};

const isVersionStateAnswer = (data: unknown): data is VersionStateAnswer =>
  typeof data === 'object' &&
  data !== null &&
  (data as { type?: unknown }).type === versionStateMessageType &&
  typeof (data as { whole?: unknown }).whole === 'boolean' &&
  typeof (data as { buildId?: unknown }).buildId === 'number';

/**
 * The read under way for each controlling worker, so failures that arrive together ask it once. Keyed by the worker,
 * not the container: after `controllerchange` the page asks the worker that controls it now, not the one it replaced.
 */
const inFlight = new WeakMap<NonNullable<WorkerContainer['controller']>, Promise<CodeLoadWorkerTags>>();

/**
 * The tags as far as they are known without asking the worker: whether it controls the page, and the version
 * unknown. For a report that cannot wait (a hidden page).
 *
 * @param container - The page's service worker container; defaults to the browser's.
 * @returns The tags.
 */
export const readCodeLoadWorkerTagsNow = (
  container: WorkerContainer | undefined = readContainer(),
): CodeLoadWorkerTags => ({
  controlled: container?.controller ? 'true' : 'false',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- A Sentry tag name, filtered on by operators.
  version_whole: 'unknown',
});

/** Ask the controlling worker on a port of its own, until it answers, the wait ends or the page is hidden. */
const askWorker = async (
  controller: NonNullable<WorkerContainer['controller']>,
  now: CodeLoadWorkerTags,
  options: Readonly<{ buildId: number; wait: number; hide: PageHide }>,
): Promise<CodeLoadWorkerTags> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe = (): void => undefined;
  let port1: MessagePort | undefined;
  try {
    const channel = new MessageChannel();
    port1 = channel.port1;
    const { port2 } = channel;
    const answer = await new Promise<VersionStateAnswer | undefined>((resolve) => {
      timer = setTimeout(() => {
        resolve(undefined);
      }, options.wait);
      unsubscribe = options.hide.subscribe(() => {
        resolve(undefined);
      });
      channel.port1.addEventListener('message', (event: MessageEvent) => {
        resolve(isVersionStateAnswer(event.data) ? event.data : undefined);
      });
      channel.port1.start();
      controller.postMessage({ type: versionStateMessageType }, [port2]);
    });
    // A worker that does not know its own build (`0`) cannot be told to be the page's build or another one.
    if (answer === undefined || answer.buildId === 0) {
      return now;
    }
    if (answer.buildId === options.buildId) {
      // eslint-disable-next-line @typescript-eslint/naming-convention -- A Sentry tag name, filtered on by operators.
      return { ...now, version_whole: answer.whole ? 'true' : 'false' };
    }
    // Another build's worker: its catalogue is not the page's, whole or not.
    // eslint-disable-next-line @typescript-eslint/naming-convention -- A Sentry tag name, filtered on by operators.
    return { ...now, version_whole: 'other_build' };
  } catch {
    return now;
  } finally {
    clearTimeout(timer);
    unsubscribe();
    port1?.close();
  }
};

/**
 * The tags for one failure: asks the controlling worker, on a port of its own, whether its precache list is fully
 * stored and which build it is, and waits at most `wait` for the answer, and not past the page being hidden. A hidden
 * page, or one that does not know its own build, asks nothing ({@link readCodeLoadWorkerTagsNow}). Failures that
 * arrive while a read of the same worker is under way share it. Never rejects.
 *
 * @param options - The page's container, its build, its hide and the wait; default to the browser's, `readBuildId`,
 * the page's own and {@link versionStateWait}.
 * @returns The tags.
 */
export const readCodeLoadWorkerTags = async (
  options: Readonly<{ container?: WorkerContainer; buildId?: number; hide?: PageHide; wait?: number }> = {},
): Promise<CodeLoadWorkerTags> => {
  const container = options.container ?? readContainer();
  const hide = options.hide ?? pageHide;
  const now = readCodeLoadWorkerTagsNow(container);
  const controller = container?.controller;
  const buildId = options.buildId ?? readBuildId();
  // A build id of `0` is unknown: no worker's answer can be told to be the page's own build or another's.
  if (!controller || buildId === 0 || hide.isHidden()) {
    return now;
  }
  const pending = inFlight.get(controller);
  if (pending !== undefined) {
    return pending;
  }
  const reading = askWorker(controller, now, { buildId, wait: options.wait ?? versionStateWait, hide });
  inFlight.set(controller, reading);
  try {
    return await reading;
  } finally {
    inFlight.delete(controller);
  }
};
