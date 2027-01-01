/* oxlint-disable new-cap -- NestJS's Logger is a class the module instantiates once */
import type { ProjectId } from '@taucad/project-core/project-id';
import { setTimeout as delay } from 'node:timers/promises';
import type { HttpException } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import type { DatabaseType } from '@taucad/api-database';
import type { MetricsService } from '@taucad/api-observability/metrics';
import { MemoryInFlightRegistry } from '#routing/in-flight.js';
import type { InFlightRegistry } from '#routing/in-flight.js';
import {
  defaultRoute,
  freezeHoldMilliseconds,
  frozenRefusal,
  frozenRouteRecheckMilliseconds,
  isFrozen,
  isServedStore,
} from '#routing/route.js';
import type { RepositoryRoute } from '#routing/route.js';
import { isFenceManifest } from '#store/fence-marker.js';
import type { Manifest } from '#store/manifest.js';

/** How the guard reads routes: through the per-Machine cache, or past it. `RouteCache` is the deployment's. */
export type RouteLookup = {
  lookup(projectId: ProjectId): Promise<RepositoryRoute>;
  lookupAuthoritative(projectId: ProjectId): Promise<RepositoryRoute>;
  lookupIn(database: DatabaseType, projectId: ProjectId): Promise<RepositoryRoute>;
  knownFrozen(projectId: ProjectId): boolean;
};

/** The route as a storage grant carries it. */
export type GrantRoute = { readonly store: string; readonly frozenUntil?: number; readonly authoritative: boolean };

/** The hold's bounds; the defaults are DW2's (about 5 s, re-checked every 100 ms). */
export type RouteGuardOptions = {
  readonly holdMilliseconds?: number;
  readonly pollMilliseconds?: number;
};

type HoldOutcome = 'released' | 'timed_out';

/**
 * The route step of git request admission (DW1, DW2): one composable step
 * that runs before a lease is admitted, so a held request costs no disk slot,
 * no hydrate budget and no object-store read.
 *
 * It answers three questions, each in one place:
 *
 * - **Admission** (`admit`): a repository that is frozen — by its own route
 *   or by the global freeze — is held for up to about 5 s, re-reading its
 *   route every 100 ms; past that the request is refused `429` with
 *   `Retry-After: 1` (W10 R2). An admitted request registers in flight until
 *   its release, which is what a drain waits for (W10 step 2).
 * - **Commit on a fence** (`assertCommittable`): a lease hydrated from a
 *   fence manifest reads the route past the cache before it commits, so an
 *   API Machine whose cache is up to 5 s stale cannot commit to the source
 *   after a cut-over's final delta (FR13).
 * - **A race lost to a freeze** (`refusalForLostRace`): a lease taken before
 *   the freeze loses its compare-and-swap to the fence; it is answered with
 *   the freeze answer rather than the 503 a lost race is, so the client waits
 *   1 s instead of its 5 s doubling backoff (W10 Finding 5).
 *
 * DA3 (admission by real bytes) and DA6 (a per-owner cap) are further steps
 * of the same admission, composed after this one.
 */
export class RepositoryRouteGuard {
  /**
   * A guard that admits everything: every repository on today's R2 store,
   * nothing frozen. What a `GitRepositoryService` built outside the Nest module
   * (a unit suite, a maintenance command) gets.
   *
   * @returns The guard.
   */
  public static open(): RepositoryRouteGuard {
    const route = async (): Promise<RepositoryRoute> => defaultRoute;
    return new RepositoryRouteGuard({
      routes: { lookup: route, lookupAuthoritative: route, lookupIn: route, knownFrozen: () => false },
      registry: new MemoryInFlightRegistry(),
    });
  }

  readonly #logger = new Logger(RepositoryRouteGuard.name);
  readonly #routes: RouteLookup;
  readonly #registry: InFlightRegistry;
  readonly #metrics: MetricsService | undefined;
  readonly #holdMilliseconds: number;
  readonly #pollMilliseconds: number;

  /**
   * @param args - The route lookup, the shared in-flight registry, the metrics and the hold's bounds.
   */
  public constructor(args: {
    routes: RouteLookup;
    registry: InFlightRegistry;
    metrics?: MetricsService;
    options?: RouteGuardOptions;
  }) {
    this.#routes = args.routes;
    this.#registry = args.registry;
    this.#metrics = args.metrics;
    this.#holdMilliseconds = args.options?.holdMilliseconds ?? freezeHoldMilliseconds;
    this.#pollMilliseconds = args.options?.pollMilliseconds ?? frozenRouteRecheckMilliseconds;
  }

  /**
   * Admits one request on a repository: holds it while the repository is
   * frozen, then registers it in flight.
   *
   * The route is read before the registration, so a held request never
   * registers and can never hold up the drain that is waiting to thaw it. A
   * request that read "unfrozen" just before a freeze and registers just after
   * it is not drained; the fence answers it instead.
   *
   * @param projectId - The repository's project.
   * @returns The release, which every path must call.
   * @throws HttpException `429 GIT_REPOSITORY_FROZEN` with `retryAfterSeconds: 1` when the hold is spent.
   */
  public async admit(projectId: ProjectId): Promise<() => void> {
    await this.#holdWhileFrozen(projectId);
    return this.#register(projectId);
  }

  /**
   * {@link admit} for a request that reads its route together with its other facts, so nothing waits for a route
   * alone. It registers in flight first and reads second, which keeps FR13: a write's authoritative route is read
   * after the drain can see the write.
   *
   * `read` runs once for a repository that is not frozen. One that is frozen is released, held as {@link admit}
   * holds, and read again once admitted. `read` also decides access, before any hold, so a caller without access
   * is refused at once and never learns of a freeze.
   *
   * @param projectId - The repository's project.
   * @param read - Reads the request's facts, its route among them (`readRoute`), and refuses a caller without access.
   * @returns What `read` answered last, and the release, which every path must call.
   * @throws HttpException `429 GIT_REPOSITORY_FROZEN` when the hold is spent or the route names an unserved store.
   */
  public async admitWith<T extends { readonly route: RepositoryRoute }>(
    projectId: ProjectId,
    read: () => Promise<T>,
  ): Promise<{ readonly facts: T; readonly release: () => void }> {
    let release = this.#routes.knownFrozen(projectId) ? undefined : await this.#register(projectId);
    try {
      const facts = await read();
      if (!isServedStore(facts.route.store)) {
        throw frozenRefusal();
      }
      if (release !== undefined && !isFrozen(facts.route, Date.now())) {
        return { facts, release };
      }
      release?.();
      release = undefined;
      release = await this.admit(projectId);
      return { facts: await read(), release };
    } catch (error) {
      release?.();
      throw error;
    }
  }

  /**
   * One repository's route on the caller's handle, for {@link admitWith}'s `read`.
   *
   * @param database - The handle, which may be one `DatabaseService.together` gave.
   * @param projectId - The repository's project.
   * @returns The route as Postgres holds it.
   */
  public async readRoute(database: DatabaseType, projectId: ProjectId): Promise<RepositoryRoute> {
    return this.#routes.lookupIn(database, projectId);
  }

  /**
   * Refuses a commit on a fence manifest while the repository is frozen,
   * reading the route past this Machine's cache. Free for every other commit.
   *
   * @param projectId - The repository's project.
   * @param hydrated - The manifest the committing lease was hydrated from.
   * @throws HttpException `429 GIT_REPOSITORY_FROZEN` while a freeze holds, or when the route names a store this build does not serve.
   */
  public async assertCommittable(projectId: ProjectId, hydrated: Manifest | undefined): Promise<void> {
    if (!isFenceManifest(hydrated)) {
      return;
    }
    const route = await this.#routes.lookupAuthoritative(projectId);
    if (isFrozen(route, Date.now()) || !isServedStore(route.store)) {
      throw frozenRefusal();
    }
  }

  /**
   * The route a storage grant carries (DC1, FR13): read past this Machine's
   * cache for a write, through it for a read. A write whose authoritative read
   * finds the repository frozen, or a route this build does not serve, is
   * refused here, after `admit` and before a grant exists.
   *
   * @param projectId - The repository's project.
   * @param authoritative - Whether to read past the cache, as every write does.
   * @returns The grant's `route`.
   * @throws HttpException `429 GIT_REPOSITORY_FROZEN` for a frozen write or an unserved store.
   */
  public async grantRoute(projectId: ProjectId, authoritative: boolean): Promise<GrantRoute> {
    return this.grantRouteOf(
      authoritative ? await this.#routes.lookupAuthoritative(projectId) : await this.#routes.lookup(projectId),
      authoritative,
    );
  }

  /**
   * {@link grantRoute} for a route the request already read after it was admitted.
   *
   * @param route - The route.
   * @param authoritative - Whether the request writes, and so needs a route read past the cache.
   * @returns The grant's `route`.
   * @throws HttpException `429 GIT_REPOSITORY_FROZEN` for a frozen write or an unserved store.
   */
  public grantRouteOf(route: RepositoryRoute, authoritative: boolean): GrantRoute {
    const now = Date.now();
    if (!isServedStore(route.store) || (authoritative && isFrozen(route, now))) {
      throw frozenRefusal();
    }
    return {
      store: route.store,
      ...(route.frozenUntil !== undefined && isFrozen(route, now)
        ? { frozenUntil: Math.ceil(route.frozenUntil.getTime() / 1000) }
        : {}),
      authoritative,
    };
  }

  /**
   * The answer for a lost compare-and-swap when the repository is frozen now.
   *
   * @param projectId - The repository's project.
   * @returns The freeze answer, or `undefined` to answer the lost race as usual.
   */
  public async refusalForLostRace(projectId: ProjectId): Promise<HttpException | undefined> {
    try {
      return isFrozen(await this.#routes.lookupAuthoritative(projectId), Date.now()) ? frozenRefusal() : undefined;
    } catch {
      return undefined;
    }
  }

  async #register(projectId: ProjectId): Promise<() => void> {
    try {
      return await this.#registry.register(projectId);
    } catch (error) {
      /* The registry is best effort: the fence, not the drain, keeps a write safe. */
      this.#logger.warn({ err: error, projectId }, 'A git request could not register in flight; admitting it anyway');
      return () => undefined;
    }
  }

  async #holdWhileFrozen(projectId: ProjectId): Promise<void> {
    let route = await this.#routes.lookup(projectId);
    if (!isServedStore(route.store)) {
      /* A newer build routed this repository to a store this one cannot reach (N/N-1). */
      throw frozenRefusal();
    }
    if (!isFrozen(route, Date.now())) {
      return;
    }
    const startedAt = performance.now();
    const deadline = Date.now() + this.#holdMilliseconds;
    while (isFrozen(route, Date.now())) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        this.#recordHold('timed_out', startedAt);
        throw frozenRefusal();
      }
      // oxlint-disable-next-line no-await-in-loop -- a hold re-reads its route in sequence
      await delay(Math.min(this.#pollMilliseconds, remaining));
      // oxlint-disable-next-line no-await-in-loop -- same reason
      route = await this.#routes.lookup(projectId);
    }
    this.#recordHold('released', startedAt);
    if (!isServedStore(route.store)) {
      /* Thawed by a switch to a store this build cannot reach: the client retries against one that can. */
      throw frozenRefusal();
    }
  }

  #recordHold(outcome: HoldOutcome, startedAt: number): void {
    this.#metrics?.gitRouteHolds.add(1, { outcome });
    this.#metrics?.gitRouteHoldDuration.record((performance.now() - startedAt) / 1000, { outcome });
  }
}
