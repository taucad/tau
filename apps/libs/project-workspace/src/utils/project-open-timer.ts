import type { LfsTransport, RevisionStatusProjection } from '@taucad/revisions';

/**
 * Which moment of an open a mark times (STO-25): `first_view` and `model_rendered` are the page's open marks (E0,
 * `projectOpenMarkPhases` in `@taucad/ui-core`), `fully_fetched` every large object local. @public
 */
export type ProjectOpenPhase = 'first_view' | 'model_rendered' | 'fully_fetched';

/** Whether the open fetched any large object from the network. @public */
export type ProjectOpenCache = 'cold' | 'warm';

/** One timed phase, for the host's telemetry sender. @public */
export type ProjectOpenMark = Readonly<{
  phase: ProjectOpenPhase;
  cache: ProjectOpenCache;
  /** On a cold mark, the transport of the open's latest network fetch, when one reported it (`tau.lfs.transport`). */
  transport?: LfsTransport;
  /**
   * `first_view` and `model_rendered`: from the open's start on the page (the click, or navigation start), as the page
   * measured it. `fully_fetched`: from the timer's creation. Milliseconds.
   */
  durationMilliseconds: number;
  /**
   * A page mark held until the cache was known: how long after it was reached it was sent, in milliseconds. A host
   * that sums spans over the mark's window adds it, so the window starts at the open's start. Absent when sent at once.
   */
  heldMilliseconds?: number;
}>;

/** One project's open, timed once. @public */
export type ProjectOpenTimer = Readonly<{
  /**
   * At least one large object of the open was not in the local store: a tree
   * read fetched it, or the checkout opened with it still to download (a
   * transfer shared with another reader counts, though no read reports it).
   * A tree read that fetched names the transport that served it; the latest is kept.
   */
  fetchedFromNetwork: (transport?: LfsTransport) => void;
  /**
   * The page reached the open's first view, the later of composer usable and canvas; the first call counts. Sent once
   * the open's cache is known: at once when it already is, otherwise at the next `fetchedFromNetwork`, `cacheKnown` or
   * `fullyFetched`.
   *
   * @param durationMilliseconds - From the open's start on the page, as the page measured it.
   */
  firstView: (durationMilliseconds: number) => void;
  /** The page rendered the open's model; the first call counts, sent as `firstView` is. */
  modelRendered: (durationMilliseconds: number) => void;
  /** Whether the open fetched from the network is known (its checkout is applied): a mark held for it is sent. */
  cacheKnown: () => void;
  /** Every large object of the checkout is in the local store; the first call counts. */
  fullyFetched: () => void;
}>;

/**
 * Time one hosted project's open (STO-25, WP9: a budget names what it measures).
 *
 * `first_view` is the later of composer usable and canvas, and `model_rendered` the model's first rendering, each as
 * the page measured it from the open's start (the Open click, or navigation start on a reload), so the telemetry is
 * the harness's mark (`projectOpenMarkPhases`). Only the page says them: the applied checkout is no first view.
 * `fully_fetched` is every large object local, timed from the project's root opening, and is sent when the background
 * fill completes. `cache` is cold when any large object of the open came from the network; a page mark reached
 * before the open can know that waits for it (a fetch, or the applied checkout) and keeps the time it was reached.
 *
 * Opens that send nothing: a fill that fails, or a root released before its fill completes, sends no `fully_fetched`.
 * An open that fails or is released before its cache is known sends no page mark either: the wire's `cache` is `cold`
 * or `warm` only, and an unknown cache must not be reported as either.
 *
 * @param options - The clock, and where each mark goes.
 * @returns The timer.
 * @public
 */
export const createProjectOpenTimer = (
  options: Readonly<{ report: (mark: ProjectOpenMark) => void; now?: () => number }>,
): ProjectOpenTimer => {
  const now = options.now ?? Date.now;
  const startedAt = now();
  let cold = false;
  let isCacheKnown = false;
  let fetched = false;
  let transport: LfsTransport | undefined;
  /* Each page mark's duration once reached, and whether it was sent. */
  const held = new Map<
    'first_view' | 'model_rendered',
    Readonly<{ durationMilliseconds: number; reachedAt: number; sent: boolean }>
  >();
  const mark = (phase: ProjectOpenPhase, durationMilliseconds: number, heldMilliseconds = 0): void => {
    options.report({
      phase,
      cache: cold ? 'cold' : 'warm',
      ...(cold && transport !== undefined ? { transport } : {}),
      durationMilliseconds,
      ...(heldMilliseconds > 0 ? { heldMilliseconds } : {}),
    });
  };
  /* Held page marks go out once the cache is known, in the order they were reached, with the time each was reached. */
  const sendHeld = (): void => {
    if (!isCacheKnown) {
      return;
    }
    for (const [phase, entry] of held) {
      if (!entry.sent) {
        held.set(phase, { ...entry, sent: true });
        mark(phase, entry.durationMilliseconds, Math.max(0, now() - entry.reachedAt));
      }
    }
  };
  const knowCache = (): void => {
    isCacheKnown = true;
    sendHeld();
  };
  const reached =
    (phase: 'first_view' | 'model_rendered') =>
    (durationMilliseconds: number): void => {
      if (!held.has(phase)) {
        held.set(phase, { durationMilliseconds: Math.max(0, durationMilliseconds), reachedAt: now(), sent: false });
        sendHeld();
      }
    };
  return Object.freeze({
    fetchedFromNetwork: (served?: LfsTransport) => {
      if (!fetched) {
        cold = true;
        transport = served ?? transport;
        knowCache();
      }
    },
    firstView: reached('first_view'),
    modelRendered: reached('model_rendered'),
    cacheKnown: knowCache,
    fullyFetched: () => {
      if (!fetched) {
        /* Every object is local: whatever the open fetched is known. */
        knowCache();
        fetched = true;
        mark('fully_fetched', Math.max(0, now() - startedAt));
      }
    },
  });
};

/**
 * Whether a status shows a Tau Cloud project's open pull has applied the
 * remote's authored checkout (`sync.hasAppliedRemote`): the repository is
 * checked out, the first-view boundary.
 *
 * @param status - A status the project's root published.
 * @returns Whether the checkout is applied.
 * @public
 */
export const isHostedCheckoutApplied = (status: Pick<RevisionStatusProjection, 'remote' | 'sync'>): boolean =>
  status.remote.kind === 'tau' && status.sync.hasAppliedRemote === true;

/**
 * Mark an open's boundaries from one status its root published.
 *
 * The applied checkout is where the cache is known (it is no first view: the page says that,
 * {@link ProjectOpenTimer}'s `firstView`): the large objects are filled after the apply ("open the UI, model waits"),
 * and the status carries `largeObjects` until the last placeholder is written — published before the checkout reads
 * as applied — so an applied checkout without it is `fully_fetched`. A checkout that opened with objects still to
 * download is a cold open.
 *
 * @param timer - The project's open timer.
 * @param status - A status the project's root published.
 * @public
 */
export const markProjectOpen = (
  timer: ProjectOpenTimer,
  status: Pick<RevisionStatusProjection, 'remote' | 'sync' | 'largeObjects'>,
): void => {
  if (status.largeObjects !== undefined) {
    timer.fetchedFromNetwork();
  }
  if (!isHostedCheckoutApplied(status)) {
    return;
  }
  timer.cacheKnown();
  if (status.largeObjects === undefined) {
    timer.fullyFetched();
  }
};
