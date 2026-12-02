/**
 * What the error tracker is told about the page's service worker with every code-load failure (offline-first course
 * review R7): whether a worker controlled the page (`controlled`), and whether that worker held every file of its
 * version (`version_whole`). The course review's claim is that a page opened from a version the device wholly holds
 * never sees a module-load error, so the target is zero events tagged `controlled` = `true` and `version_whole` =
 * `true`. Instrumentation only: nothing here recovers, retries or changes what the page does.
 */
import { versionStateMessageType } from '#offline/pwa-messages.js';
import type { VersionStateAnswer } from '#offline/pwa-messages.js';

/** The two tags, as Sentry tag values. `unknown`: no worker controls the page, or it did not answer in time. */
export type CodeLoadWorkerTags = Readonly<{
  controlled: 'true' | 'false';
  version_whole: 'true' | 'false' | 'unknown';
}>;

/** How long a report waits for the worker's answer before it says `unknown`. Milliseconds. */
export const versionStateWait = 1000;

/** The worker a page talks to, as far as the tags need it. */
export type WorkerContainer = Readonly<{
  // oxlint-disable-next-line typescript/no-restricted-types -- The DOM answers an uncontrolled page with `null`.
  controller: { postMessage(message: unknown, transfer: Transferable[]): void } | null;
}>;

const readContainer = (): WorkerContainer | undefined =>
  (globalThis.navigator as Navigator | undefined)?.serviceWorker as WorkerContainer | undefined;

const isVersionStateAnswer = (data: unknown): data is VersionStateAnswer =>
  typeof data === 'object' &&
  data !== null &&
  (data as { type?: unknown }).type === versionStateMessageType &&
  typeof (data as { whole?: unknown }).whole === 'boolean';

/**
 * The tags as far as they are known without asking the worker: whether it controls the page, and the version
 * unknown. For a report that cannot wait (a hidden page).
 *
 * @param container - The page's service worker container; defaults to the browser's.
 * @returns The tags.
 */
export const readCodeLoadWorkerTagsNow = (container: WorkerContainer | undefined = readContainer()): CodeLoadWorkerTags => ({
  controlled: container?.controller ? 'true' : 'false',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- A Sentry tag name, filtered on by operators.
  version_whole: 'unknown',
});

/**
 * The tags for one failure: asks the controlling worker, on a port of its own, whether it holds its whole version,
 * and waits at most `wait` for the answer. Never rejects.
 *
 * @param options - The page's container and the wait; default to the browser's and {@link versionStateWait}.
 * @returns The tags.
 */
export const readCodeLoadWorkerTags = async (
  options: Readonly<{ container?: WorkerContainer; wait?: number }> = {},
): Promise<CodeLoadWorkerTags> => {
  const container = options.container ?? readContainer();
  const now = readCodeLoadWorkerTagsNow(container);
  const controller = container?.controller;
  if (!controller) {
    return now;
  }
  const { port1, port2 } = new MessageChannel();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const whole = await new Promise<boolean | undefined>((resolve) => {
      timer = setTimeout(() => {
        resolve(undefined);
      }, options.wait ?? versionStateWait);
      port1.addEventListener('message', (event: MessageEvent) => {
        resolve(isVersionStateAnswer(event.data) ? event.data.whole : undefined);
      });
      port1.start();
      controller.postMessage({ type: versionStateMessageType }, [port2]);
    });
    // eslint-disable-next-line @typescript-eslint/naming-convention -- A Sentry tag name, filtered on by operators.
    return whole === undefined ? now : { ...now, version_whole: whole ? 'true' : 'false' };
  } catch {
    return now;
  } finally {
    clearTimeout(timer);
    port1.close();
  }
};
