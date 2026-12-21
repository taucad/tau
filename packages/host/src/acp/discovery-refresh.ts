/**
 * Fold a full re-discovery into the answer it refreshes (R11).
 *
 * An agent can answer a clean but degraded model list: Claude Code listed only its unversioned aliases on a boot under
 * load (2026-11-27), and nothing in the answer tells that apart from its real list. A shorter list is therefore never
 * read as models withdrawn on one answer. Keeping the longer list forever is wrong too: a model the CLI really
 * withdrew stays selectable, and every chat that picks it fails its turn. So a model the previous answer listed and
 * this one does not is kept for {@link acpModelWithdrawalRefreshes} consecutive refreshes, then dropped. A model listed
 * again resets its count. An agent whose probe answered no list at all (the probe failed, which is never a refusal)
 * keeps its previous list unchanged and counts no miss, because it said nothing about its models.
 */

import type { AcpAdapter, AcpAgentDiscovery } from '#acp/registry.js';

/**
 * How many consecutive full refreshes may omit a model before it is treated as withdrawn. At the desktop's ten-minute
 * refresh a withdrawn model leaves the picker within half an hour; one degraded answer never removes it.
 *
 * @public
 */
export const acpModelWithdrawalRefreshes = 3;

/**
 * Per agent id, the consecutive refreshes each kept model id has been missing from. A model listed by the latest
 * answer has no entry.
 *
 * @public
 */
export type AcpModelMisses = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** What {@link refreshAcpAgentDiscovery} answers. @public */
export type AcpDiscoveryRefresh = {
  /** The re-discovery, with models missing for fewer than the limit kept after the ones it listed. */
  readonly discovery: AcpAgentDiscovery;
  /** The miss counts to pass to the next refresh. */
  readonly misses: AcpModelMisses;
};

/**
 * Take a full re-discovery, keeping a model the previous answer listed until it has been missing from
 * `withdrawalRefreshes` consecutive refreshes.
 *
 * Who is advertised is the re-discovery's: an agent it refused or no longer resolves is gone. Only the model list
 * carries over; the default model, reasoning choices and controls are the new answer's, except for an agent whose
 * probe answered no list, which keeps its previous adapter's list.
 *
 * @param previous - The answer being refreshed.
 * @param next - The full re-discovery.
 * @param options - The counts the last refresh answered (none before the first), and how many consecutive misses drop
 *   a model ({@link acpModelWithdrawalRefreshes} by default).
 * @returns The refreshed discovery and the counts for the next refresh.
 * @public
 *
 * @example <caption>Refresh on a timer</caption>
 * ```typescript
 * import { discoverAcpAgents, refreshAcpAgentDiscovery } from '@taucad/host';
 * import type { AcpModelMisses } from '@taucad/host';
 *
 * let current = await discoverAcpAgents({ resolveFrom: import.meta.url });
 * let misses: AcpModelMisses = new Map();
 * setInterval(async () => {
 *   ({ discovery: current, misses } = refreshAcpAgentDiscovery(
 *     current,
 *     await discoverAcpAgents({ resolveFrom: import.meta.url }),
 *     { misses },
 *   ));
 * }, 600_000);
 * ```
 */
export const refreshAcpAgentDiscovery = (
  previous: AcpAgentDiscovery,
  next: AcpAgentDiscovery,
  options: Readonly<{ misses?: AcpModelMisses | undefined; withdrawalRefreshes?: number | undefined }> = {},
): AcpDiscoveryRefresh => {
  const misses = options.misses ?? new Map<string, ReadonlyMap<string, number>>();
  const withdrawalRefreshes = options.withdrawalRefreshes ?? acpModelWithdrawalRefreshes;
  const nextMisses = new Map<string, ReadonlyMap<string, number>>();
  const agents = next.agents.map((adapter): AcpAdapter => {
    const before = previous.agents.find(({ id }) => id === adapter.id);
    const beforeModels = before?.models ?? [];
    if (adapter.models === undefined) {
      /* No list at all: the probe failed or timed out. It withdrew nothing. */
      const carried = misses.get(adapter.id);
      if (carried !== undefined) {
        nextMisses.set(adapter.id, carried);
      }
      return before?.models === undefined ? adapter : { ...adapter, models: before.models };
    }
    const listed = new Set(adapter.models.map(({ id }) => id));
    const agentMisses = new Map<string, number>();
    const kept = beforeModels.filter((model) => {
      if (listed.has(model.id)) {
        return false;
      }
      const count = (misses.get(adapter.id)?.get(model.id) ?? 0) + 1;
      if (count >= withdrawalRefreshes) {
        return false;
      }
      agentMisses.set(model.id, count);
      return true;
    });
    if (agentMisses.size > 0) {
      nextMisses.set(adapter.id, agentMisses);
    }
    return kept.length === 0 ? adapter : { ...adapter, models: [...adapter.models, ...kept] };
  });
  return { discovery: { ...next, agents }, misses: nextMisses };
};

/**
 * How often a host with no listing to drive it (`tau serve`) re-discovers its agents: the desktop's refresh interval,
 * so both hosts are equally fresh (R11).
 *
 * @public
 */
export const acpDiscoveryRefreshMilliseconds = 10 * 60_000;

/** Options for {@link startAcpDiscoveryRefresh}. @public */
export type AcpDiscoveryRefreshOptions = {
  /** The discovery the host started with. */
  readonly initial: AcpAgentDiscovery;
  /** A full discovery, as the host ran it at start. */
  readonly discover: () => Promise<AcpAgentDiscovery>;
  /** Called with each refreshed discovery, after it is current. */
  readonly onRefresh?: ((discovery: AcpAgentDiscovery) => void) | undefined;
  /** Called with a discovery that rejected; the last answer stays current. */
  readonly onError?: ((error: unknown) => void) | undefined;
  /** Milliseconds between refreshes; {@link acpDiscoveryRefreshMilliseconds} by default. */
  readonly intervalMilliseconds?: number | undefined;
};

/** A running refresh: the current answer, and a stop. @public */
export type AcpDiscoveryRefresher = {
  /** The latest discovery: the initial one until a refresh settles. */
  current(): AcpAgentDiscovery;
  /** Run one refresh now; concurrent calls share it. Never rejects. */
  refresh(): Promise<AcpAgentDiscovery>;
  /** Stop the timer; a refresh in flight is discarded when it settles. */
  stop(): void;
};

/**
 * Re-discover on a timer, folding each answer in with {@link refreshAcpAgentDiscovery}, so a host that discovered once
 * at start neither keeps a degraded boot list nor offers a withdrawn model forever. The timer does not hold the process
 * open. One refresh runs at a time; a rejected one keeps the answer it had.
 *
 * @param options - The starting answer, the discover function and the callbacks.
 * @returns The refresher.
 * @public
 *
 * @example <caption>Keep a daemon's agents fresh</caption>
 * ```typescript
 * import { discoverAcpAgents, startAcpDiscoveryRefresh } from '@taucad/host';
 *
 * const discover = async () => discoverAcpAgents({ resolveFrom: import.meta.url });
 * const refresher = startAcpDiscoveryRefresh({ initial: await discover(), discover });
 * console.log(refresher.current().agents.map(({ id }) => id));
 * ```
 */
export const startAcpDiscoveryRefresh = (options: AcpDiscoveryRefreshOptions): AcpDiscoveryRefresher => {
  let current = options.initial;
  let misses: AcpModelMisses = new Map();
  let inFlight: Promise<AcpAgentDiscovery> | undefined;
  let isStopped = false;

  const refresh = async (): Promise<AcpAgentDiscovery> => {
    inFlight ??= (async (): Promise<AcpAgentDiscovery> => {
      try {
        const answer = await options.discover();
        if (!isStopped) {
          ({ discovery: current, misses } = refreshAcpAgentDiscovery(current, answer, { misses }));
          options.onRefresh?.(current);
        }
      } catch (error) {
        if (!isStopped) {
          options.onError?.(error);
        }
      } finally {
        inFlight = undefined;
      }
      return current;
    })();
    return inFlight;
  };

  const timer = setInterval(() => {
    // async-iife: bootstrap -- a timer tick has no caller; `refresh` never rejects.
    void refresh();
  }, options.intervalMilliseconds ?? acpDiscoveryRefreshMilliseconds);
  timer.unref();

  return {
    current: () => current,
    refresh,
    stop: () => {
      isStopped = true;
      clearInterval(timer);
    },
  };
};
