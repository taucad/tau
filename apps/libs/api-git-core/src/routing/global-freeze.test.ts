import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as schema from '@taucad/api-database/schema';
import { databaseReachable } from '@taucad/api-database/testing/database-reachable';
import { createScratchDatabase } from '@taucad/api-database/testing/scratch-database';
import type { ScratchDatabase } from '@taucad/api-database/testing/scratch-database';
import { freezeEverything, parseFreezeSeconds, thawEverything } from '#routing/global-freeze.js';
import { MemoryInFlightRegistry } from '#routing/in-flight.js';
import { isFrozen } from '#routing/route.js';
import { readRoute } from '#routing/route-table.js';
import { testProjectId } from '#testing/project-id.fixture.js';

describe('the freeze lease an operator asks for', () => {
  it('is a whole number of seconds, at most a day', () => {
    expect(parseFreezeSeconds('600')).toBe(600);
    expect(parseFreezeSeconds('86400')).toBe(86_400);
    for (const refused of [undefined, '', '0', '-5', '1.5', '86401', 'forever']) {
      expect(() => parseFreezeSeconds(refused)).toThrow(/--for/u);
    }
  });
});

/**
 * The restore runbook's global freeze (W13 step 0): `revisions-maintenance
 * freeze-all` writes it, then drains every repository's in-flight requests,
 * so a fleet restore starts with no write still landing in the store.
 */
describe.skipIf(!(await databaseReachable(process.env.DATABASE_URL)))('the global freeze command (DW1)', () => {
  let scratch: ScratchDatabase;
  let client: postgres.Sql;
  let database: ReturnType<typeof drizzle<typeof schema>>;

  beforeAll(async () => {
    scratch = await createScratchDatabase('git_route_global');
    client = postgres(scratch.url, { max: 2, prepare: false });
    database = drizzle(client, { schema });
  }, 300_000);

  afterAll(async () => {
    await client.end();
    await scratch.drop();
  }, 60_000);

  it('freezes every repository, waits for what was in flight, and thaws', async () => {
    const registry = new MemoryInFlightRegistry();
    const release = await registry.register(testProjectId(`proj_${randomBytes(4).toString('hex')}`));
    setTimeout(release, 200);

    const frozen = await freezeEverything({
      database,
      registry,
      reason: 'inc_restore_1',
      forSeconds: 600,
      settleMilliseconds: 50,
    });

    expect(frozen).toMatchObject({
      scope: 'global',
      reason: 'inc_restore_1',
      drained: true,
    });
    expect(frozen.frozenUntil.getTime() - frozen.frozenAt.getTime()).toBe(600_000);
    expect(isFrozen(await readRoute(database, testProjectId('proj_any')), Date.now())).toBe(true);

    expect(await thawEverything(database)).toStrictEqual({
      scope: 'global',
      lifted: true,
    });
    expect(isFrozen(await readRoute(database, testProjectId('proj_any')), Date.now())).toBe(false);
  });

  /* A Machine whose cached route predates the freeze admits for up to the cache's TTL after it
   * begins; the drain has to wait for those requests too, or a fleet restore starts under a write. */
  it('waits out the route cache, and drains what a stale Machine admitted after the freeze began', async () => {
    const registry = new MemoryInFlightRegistry();
    let released = false;
    const admitLate = async (): Promise<void> => {
      await delay(100);
      const release = await registry.register(testProjectId('proj_stale_cache'));
      await delay(300);
      released = true;
      release();
    };
    const late = admitLate();

    const frozen = await freezeEverything({
      database,
      registry,
      reason: 'inc_restore_3',
      forSeconds: 60,
      settleMilliseconds: 250,
    });
    try {
      expect(frozen.drained).toBe(true);
      expect(released).toBe(true);
    } finally {
      await late;
      await thawEverything(database);
    }
  });

  it('reports a drain that timed out rather than claiming the store is quiet', async () => {
    const registry = new MemoryInFlightRegistry();
    const release = await registry.register(testProjectId('proj_long'));
    try {
      const frozen = await freezeEverything({
        database,
        registry,
        reason: 'inc_restore_2',
        forSeconds: 60,
        drainTimeoutMilliseconds: 150,
        settleMilliseconds: 50,
      });
      expect(frozen.drained).toBe(false);
    } finally {
      release();
      await thawEverything(database);
    }
  });
});
