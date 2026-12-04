/**
 * The engine failures a revision port raises, observed for field reporting.
 *
 * A port call that fails in the engine itself (`ENGINE_FAILED`, `ENGINE_UNAVAILABLE`) reaches the caller as it always
 * did; this only tells the host's reporter as well, with git's own words from the error's cause. Every other code is
 * a refusal the product already explains (a remote's status, a missing object, a conflict) and is not reported.
 */

import { RevisionPortError } from '@taucad/revisions';
import type { RevisionPort } from '@taucad/revisions';

/** The codes that mean the engine itself failed, not that a remote or the graph refused. @public */
export type RevisionEngineFailureCode = Extract<RevisionPortError['code'], 'ENGINE_FAILED' | 'ENGINE_UNAVAILABLE'>;

/**
 * One engine failure, before any redaction: the reporter that sends it off the machine redacts it.
 *
 * @public
 */
export type RevisionEngineFailure = Readonly<{
  code: RevisionEngineFailureCode;
  /** The port's own sentence, such as `Native Git failed worktree.` */
  message: string;
  /** The cause's message, which for a git command is everything it wrote to stderr. */
  detail?: string;
}>;

const engineFailureCodes: ReadonlySet<string> = new Set<RevisionEngineFailureCode>([
  'ENGINE_FAILED',
  'ENGINE_UNAVAILABLE',
]);

/**
 * The engine failure an error is, when it is one.
 *
 * Read structurally rather than with `instanceof`, so a port built against another copy of the package is read too.
 *
 * @param error - What a port call rejected with.
 * @returns The failure, or `undefined` for any other error.
 */
export const revisionEngineFailureOf = (error: unknown): RevisionEngineFailure | undefined => {
  if (!(error instanceof Error)) {
    return undefined;
  }
  const { code } = error as Error & { code?: unknown };
  if (typeof code !== 'string' || !engineFailureCodes.has(code)) {
    return undefined;
  }
  const { cause } = error;
  const detail = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : undefined;
  return {
    code: code as RevisionEngineFailureCode,
    message: error.message,
    ...(detail === undefined || detail.trim() === '' ? {} : { detail }),
  };
};

/**
 * A copy of a port whose every method is `wrap`ped; value members are copied as they are.
 *
 * A copy, not a proxy: a port is frozen, and a proxy may not answer a frozen member with another function. The names
 * come from the port and its prototypes, so a class instance keeps the methods it inherits.
 *
 * @param port - The port to copy.
 * @param wrap - Called once per method call with the bound call itself and the call's arguments.
 * @returns The frozen copy.
 */
const wrapPortMethods = (
  port: RevisionPort,
  wrap: (call: () => unknown, parameters: readonly unknown[]) => unknown,
): RevisionPort => {
  const names = new Set<string>();
  const owners: unknown[] = [port];
  for (
    let owner: unknown = Object.getPrototypeOf(port);
    owner !== Object.prototype && owner instanceof Object;
    owner = Object.getPrototypeOf(owner)
  ) {
    owners.push(owner);
  }
  for (const owner of owners) {
    for (const name of Object.getOwnPropertyNames(owner)) {
      if (name !== 'constructor') {
        names.add(name);
      }
    }
  }
  const wrapped = [...names].map((name) => {
    const value: unknown = Reflect.get(port, name, port);
    if (typeof value !== 'function') {
      return [name, value] as const;
    }
    const method = value as (...parameters: unknown[]) => unknown;
    return [
      name,
      (...parameters: unknown[]): unknown => wrap(() => Reflect.apply(method, port, parameters), parameters),
    ] as const;
  });
  return Object.freeze(Object.fromEntries(wrapped)) as RevisionPort;
};

/**
 * The same port, telling `report` about each engine failure one of its calls raises.
 *
 * The call still rejects with the same error, and a reporter that throws is ignored: reporting never fails a call.
 *
 * @param port - The port to observe.
 * @param report - Called once per failed call.
 * @returns The observed port.
 */
export const observeRevisionEngineFailures = (
  port: RevisionPort,
  report: (failure: RevisionEngineFailure) => void,
): RevisionPort => {
  const observe = (error: unknown): void => {
    const failure = revisionEngineFailureOf(error);
    if (failure === undefined) {
      return;
    }
    try {
      report(failure);
    } catch {
      /* Reporting only. */
    }
  };
  return wrapPortMethods(port, (call) => {
    let result: unknown;
    try {
      result = call();
    } catch (error) {
      observe(error);
      throw error;
    }
    if (result instanceof Promise) {
      return result.catch((error: unknown) => {
        observe(error);
        throw error;
      });
    }
    return result;
  });
};

/** The first wait after an engine that could not start: 5 s (I8). @public */
export const revisionEngineRetryMilliseconds = 5000;

/**
 * The shortest gap between two of a person's bypass attempts inside a wait (M5 review m8): a held *Save* key repeats
 * about 30 times a second, and each granted attempt is a real spawn.
 *
 * @public
 */
export const revisionEngineBypassMilliseconds = 1000;

/**
 * The longest wait between two attempts, and how long the engine must have stayed unreachable before it is said to be
 * unavailable: 5 min of wall time, however few attempts fell in it (I8, M4 review m5). @public
 */
export const revisionEngineMaxRetryMilliseconds = 300_000;

/** Options for {@link gateRevisionEngine}. @public */
export type RevisionEngineGateOptions = Readonly<{
  /** Called once when the engine has been unreachable for 5 min of wall time, at the first call after that. */
  onUnavailable: () => void;
  /** Called once when an attempt after {@link RevisionEngineGateOptions.onUnavailable} reached the engine again. */
  onAvailable: () => void;
  /**
   * Called when a real attempt reaches the engine after one or more attempts could not start it, whether or not the
   * state was raised: work refused meanwhile (a save, a turn's cut) can be tried again now.
   */
  onReopened?: () => void;
  /** Milliseconds since the epoch; tests pass a step clock. */
  now?: () => number;
}>;

/** What {@link gateRevisionEngine} returns. @public */
export type RevisionEngineGate = Readonly<{
  /** The gated port: every caller reaches the engine through it. */
  port: RevisionPort;
  /**
   * A person's explicit verb (*Try again*, *Save*): inside a wait, the next call makes one real attempt instead of
   * failing fast. Whichever caller makes that call, the answer is the engine's: a success opens the gate for every
   * caller, and a failure starts the next wait. Outside a wait it does nothing; automatic callers never call it. It
   * grants at most one real attempt per {@link revisionEngineBypassMilliseconds}, so a held key cannot start git at its
   * repeat rate, and a call aborted before it started never spends the grant.
   */
  attemptNow: () => void;
}>;

/* An `AbortSignal` already aborted, passed as an argument or as an argument's `signal`. */
const isAbortedSignal = (value: unknown): boolean => value instanceof AbortSignal && value.aborted;
const carriesAbortedSignal = (parameters: readonly unknown[]): boolean =>
  parameters.some(
    (parameter) =>
      isAbortedSignal(parameter) ||
      (typeof parameter === 'object' && parameter !== null && isAbortedSignal(Reflect.get(parameter, 'signal'))),
  );

/**
 * The same port, waiting out an engine that could not start instead of asking it again at every caller's pace (I8).
 *
 * After a call rejects with `ENGINE_UNAVAILABLE` (git could not be spawned at all), every call during the next wait
 * rejects at once with the same code and starts nothing; the wait doubles from 5 s to its 5 min cap with each
 * attempt that fails again, and the first call after a wait is a real attempt. The gate is passive: it never calls
 * the engine itself, so it learns that git is back only when some caller calls (the sync backoff, the renderer's
 * questions, an edit, or a person's verb through `attemptNow`). Once the engine has been unreachable for 5 min of
 * wall time, the first call after that (real or failed fast) calls `onUnavailable` once, so the host can show a state
 * instead of a log line every five seconds. Calls that were already running when one failed count as that one
 * attempt. Any real attempt that reaches the engine (it resolves, or git ran and failed) ends the wait, and calls
 * `onAvailable` when the state had been raised, and `onReopened` whenever it had been closed. A call whose signal was aborted before it started says nothing about
 * the engine, so it neither ends nor extends a wait. A callback that throws is ignored.
 *
 * Wrap this outside {@link observeRevisionEngineFailures}, so only real attempts are reported.
 *
 * @param port - The port to gate.
 * @param options - The two state callbacks and an optional clock.
 * @returns The gated port, and the person's one-attempt bypass.
 */
export const gateRevisionEngine = (port: RevisionPort, options: RevisionEngineGateOptions): RevisionEngineGate => {
  const now = options.now ?? ((): number => Date.now());
  let failures = 0;
  let waitUntil = 0;
  /* When the engine was first found unreachable since it was last reached. */
  let closedSince: number | undefined;
  let unavailable = false;
  let attemptGranted = false;
  /* When the person's last granted attempt ran (M5 review m8), so a held key cannot grant more than one a second. */
  let lastGrantedAttempt = Number.NEGATIVE_INFINITY;
  const tell = (callback: () => void): void => {
    try {
      callback();
    } catch {
      /* A state change is reported; it never fails a call. */
    }
  };
  const raiseWhenLong = (): void => {
    if (!unavailable && closedSince !== undefined && now() - closedSince >= revisionEngineMaxRetryMilliseconds) {
      unavailable = true;
      tell(options.onUnavailable);
    }
  };
  const reached = (): void => {
    const wasClosed = failures > 0;
    failures = 0;
    waitUntil = 0;
    closedSince = undefined;
    attemptGranted = false;
    if (unavailable) {
      unavailable = false;
      tell(options.onAvailable);
    }
    if (wasClosed && options.onReopened !== undefined) {
      tell(options.onReopened);
    }
  };
  const settle = (error: unknown, granted: boolean): void => {
    const failure = revisionEngineFailureOf(error);
    if (failure?.code === 'ENGINE_FAILED') {
      /* Git started and said no: the engine is there. */
      reached();
      return;
    }
    if (failure?.code !== 'ENGINE_UNAVAILABLE') {
      /* A refusal decided before or beside the engine says nothing about it. */
      return;
    }
    if (!granted && now() < waitUntil) {
      /* Calls that were already running when another one failed: one attempt, one doubling. */
      return;
    }
    failures += 1;
    closedSince ??= now();
    const wait = Math.min(revisionEngineRetryMilliseconds * 2 ** (failures - 1), revisionEngineMaxRetryMilliseconds);
    waitUntil = now() + wait;
    raiseWhenLong();
  };
  const gated = wrapPortMethods(port, (call, parameters) => {
    const waiting = now() < waitUntil;
    if (!waiting) {
      attemptGranted = false;
    }
    if (waiting && !attemptGranted) {
      raiseWhenLong();
      return Promise.reject(
        new RevisionPortError('ENGINE_UNAVAILABLE', 'Native Git could not start; waiting before trying again.'),
      );
    }
    /* M4 review m4: a call aborted before it started never reaches git, so its answer is not the engine's. M5 review
     * m1: it is read before the grant, so an aborted call that comes first leaves the person's attempt to a real one. */
    const silent = carriesAbortedSignal(parameters);
    const granted = waiting && !silent;
    if (granted) {
      attemptGranted = false;
      lastGrantedAttempt = now();
    }
    let result: unknown;
    try {
      result = call();
    } catch (error) {
      if (!silent) {
        settle(error, granted);
      }
      throw error;
    }
    if (silent || !(result instanceof Promise)) {
      return result;
    }
    return result.then(
      (value: unknown) => {
        reached();
        return value;
      },
      (error: unknown) => {
        settle(error, granted);
        throw error;
      },
    );
  });
  return Object.freeze({
    port: gated,
    attemptNow: (): void => {
      attemptGranted = now() < waitUntil && now() - lastGrantedAttempt >= revisionEngineBypassMilliseconds;
    },
  });
};
