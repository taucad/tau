/**
 * The page's idle signal for the worker's page side (offline PWA blueprint revision 7, OW9; Finding 21, L1): when the
 * registration starts (`use-pwa.ts` `afterLoadAndIdle`) and when the fill driver asks for its next batch
 * (`pwa-registration.ts`).
 *
 * Where the browser has `requestIdleCallback`, it is used with a timeout. Where it has none (Safari before 18.4), a
 * zero-delay timer is not idle: it fires in the middle of a first visit's own requests and input. There the signal
 * waits for the document's `load`, then for the first {@link quietPeriod} with no `pointerdown`, `keydown` or
 * `scroll`, and fires at {@link quietLimit} after `load` at the latest, so a page under constant input still gets it.
 * The two constants are starting values.
 */

/** Quiet time with no input that counts as idle where `requestIdleCallback` is missing. Milliseconds. */
export const quietPeriod = 2000;

/** Longest wait after `load` for a quiet period before the signal fires anyway. Milliseconds. */
export const quietLimit = 10_000;

/** The input events that end a quiet period. */
const inputEvents = ['pointerdown', 'keydown', 'scroll'] as const;

/** What the idle signal reads; the page's own globals by default, a test's doubles otherwise. */
export type PageIdleEnvironment = Readonly<{
  requestIdleCallback?: (callback: () => void, options: IdleRequestOptions) => number;
  cancelIdleCallback?: (handle: number) => void;
  /** Where `load` and the input events arrive. */
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  /** Whether the document has loaded (`document.readyState === 'complete'`). */
  isLoaded: () => boolean;
  setTimer: (callback: () => void, milliseconds: number) => () => void;
}>;

const pageEnvironment = (): PageIdleEnvironment => {
  const scope = globalThis as Partial<Pick<typeof globalThis, 'requestIdleCallback' | 'cancelIdleCallback'>>;
  const request = scope.requestIdleCallback;
  const cancel = scope.cancelIdleCallback;
  return {
    ...(typeof request === 'function' && typeof cancel === 'function'
      ? {
          requestIdleCallback: (callback, options) => request.call(globalThis, callback, options),
          cancelIdleCallback: (handle) => {
            cancel.call(globalThis, handle);
          },
        }
      : {}),
    target: globalThis,
    isLoaded: () => globalThis.document.readyState === 'complete',
    setTimer: (callback, milliseconds) => {
      const timer = setTimeout(callback, milliseconds);
      return () => {
        clearTimeout(timer);
      };
    },
  };
};

/**
 * Run the callback once the page is idle: `requestIdleCallback` with `idleTimeout` where it exists; otherwise, after
 * `load`, the first {@link quietPeriod} with no input, and at most {@link quietLimit} after `load`.
 *
 * @param callback - Called once.
 * @param options - The idle callback's timeout, `idleTimeout` in milliseconds (default {@link quietLimit}), and the environment (the page's own).
 * @returns Cancels a callback that has not run yet.
 */
export const whenPageIdle = (
  callback: () => void,
  options: Readonly<{ idleTimeout?: number; environment?: PageIdleEnvironment }> = {},
): (() => void) => {
  const environment = options.environment ?? pageEnvironment();
  const { requestIdleCallback, cancelIdleCallback } = environment;
  if (requestIdleCallback !== undefined && cancelIdleCallback !== undefined) {
    const handle = requestIdleCallback(callback, { timeout: options.idleTimeout ?? quietLimit });
    return () => {
      cancelIdleCallback(handle);
    };
  }
  let done = false;
  const cancels: Array<() => void> = [];
  const cancelAll = (): void => {
    for (const cancel of cancels.splice(0)) {
      cancel();
    }
  };
  const fire = (): void => {
    if (done) {
      return;
    }
    done = true;
    cancelAll();
    callback();
  };
  const startQuiet = (): void => {
    let cancelQuiet = environment.setTimer(fire, quietPeriod);
    const onInput = (): void => {
      cancelQuiet();
      cancelQuiet = environment.setTimer(fire, quietPeriod);
    };
    for (const type of inputEvents) {
      environment.target.addEventListener(type, onInput, { capture: true, passive: true });
    }
    cancels.push(
      () => {
        cancelQuiet();
      },
      () => {
        for (const type of inputEvents) {
          environment.target.removeEventListener(type, onInput, { capture: true });
        }
      },
      environment.setTimer(fire, quietLimit),
    );
  };
  if (environment.isLoaded()) {
    startQuiet();
  } else {
    const onLoad = (): void => {
      environment.target.removeEventListener('load', onLoad);
      if (!done) {
        startQuiet();
      }
    };
    environment.target.addEventListener('load', onLoad);
    cancels.push(() => {
      environment.target.removeEventListener('load', onLoad);
    });
  }
  return () => {
    done = true;
    cancelAll();
  };
};
