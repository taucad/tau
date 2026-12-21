import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  acpDiscoveryRefreshMilliseconds,
  acpModelWithdrawalRefreshes,
  refreshAcpAgentDiscovery,
  startAcpDiscoveryRefresh,
} from '#acp/discovery-refresh.js';
import type { AcpModelMisses } from '#acp/discovery-refresh.js';
import { acpAgentProfiles } from '#acp/registry.js';
import type { AcpAdapter, AcpAgentDiscovery } from '#acp/registry.js';

type Model = NonNullable<AcpAdapter['models']>[number];

const fable: Model = { id: 'fable', name: 'Fable' };
const fableLong: Model = { id: 'fable[1m]', name: 'Fable (1M context)' };
const opus: Model = { id: 'opus', name: 'Opus' };

const claude = (models: readonly Model[] | undefined): AcpAdapter => {
  const profile = acpAgentProfiles.find((candidate) => candidate.id === 'claude')!;
  const adapter: AcpAdapter =
    profile.package === undefined
      ? { ...profile, modulePath: undefined }
      : { ...profile, modulePath: '/adapters/claude.js' };
  return models === undefined ? adapter : { ...adapter, models: [...models] };
};

const discoveryOf = (...agents: AcpAdapter[]): AcpAgentDiscovery => ({ agents, refused: [] });

const idsOf = (discovery: AcpAgentDiscovery): readonly string[] | undefined =>
  discovery.agents[0]?.models?.map(({ id }) => id);

describe('refreshAcpAgentDiscovery (R11)', () => {
  it('should keep a model one degraded answer omitted, after the models it listed', () => {
    const { discovery, misses } = refreshAcpAgentDiscovery(
      discoveryOf(claude([fable, fableLong])),
      discoveryOf(claude([fable])),
    );
    expect(idsOf(discovery)).toEqual(['fable', 'fable[1m]']);
    expect(misses.get('claude')?.get('fable[1m]')).toBe(1);
  });

  it('should drop a model once it has been missing from the bounded number of refreshes in a row', () => {
    let current = discoveryOf(claude([fable, fableLong]));
    let misses: AcpModelMisses = new Map();
    const seen: Array<readonly string[] | undefined> = [];
    for (let refresh = 0; refresh < acpModelWithdrawalRefreshes; refresh += 1) {
      ({ discovery: current, misses } = refreshAcpAgentDiscovery(current, discoveryOf(claude([fable])), { misses }));
      seen.push(idsOf(current));
    }
    expect(seen.slice(0, -1).every((ids) => ids?.includes('fable[1m]'))).toBe(true);
    expect(seen.at(-1)).toEqual(['fable']);
    expect(misses.get('claude')).toBeUndefined();
  });

  it('should reset the count when a later answer lists the model again', () => {
    let current = discoveryOf(claude([fable, fableLong]));
    let misses: AcpModelMisses = new Map();
    for (const models of [[fable], [fable], [fable, fableLong], [fable], [fable]]) {
      ({ discovery: current, misses } = refreshAcpAgentDiscovery(current, discoveryOf(claude(models)), { misses }));
    }
    expect(idsOf(current)).toEqual(['fable', 'fable[1m]']);
    expect(misses.get('claude')?.get('fable[1m]')).toBe(2);
  });

  it('should keep the previous list and count no miss when the probe answered no list', () => {
    const misses: AcpModelMisses = new Map([['claude', new Map([['fable[1m]', 1]])]]);
    const { discovery, misses: next } = refreshAcpAgentDiscovery(
      discoveryOf(claude([fable, fableLong])),
      discoveryOf(claude(undefined)),
      { misses },
    );
    expect(idsOf(discovery)).toEqual(['fable', 'fable[1m]']);
    expect(next.get('claude')?.get('fable[1m]')).toBe(1);
  });

  it('should take the default model and controls from the new answer, and add a model it newly lists', () => {
    const { discovery } = refreshAcpAgentDiscovery(
      discoveryOf({ ...claude([fable, fableLong]), defaultModel: 'fable[1m]' }),
      discoveryOf({ ...claude([opus, fable]), defaultModel: 'opus' }),
    );
    expect(idsOf(discovery)).toEqual(['opus', 'fable', 'fable[1m]']);
    expect(discovery.agents[0]?.defaultModel).toBe('opus');
  });

  it('should advertise only the agents the new answer advertises, with its refusals', () => {
    const { discovery } = refreshAcpAgentDiscovery(discoveryOf(claude([fable])), {
      agents: [],
      refused: [{ id: 'claude', code: 'EXTERNAL_AGENT_UNAVAILABLE', message: 'gone' }],
    });
    expect(discovery.agents).toEqual([]);
    expect(discovery.refused.map(({ id }) => id)).toEqual(['claude']);
  });
});

describe('startAcpDiscoveryRefresh (R11)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should re-discover on the interval, so a host that discovered once at start stays fresh', async () => {
    vi.useFakeTimers();
    const discover = vi.fn(async () => discoveryOf(claude([fable, fableLong])));
    const onRefresh = vi.fn();
    const refresher = startAcpDiscoveryRefresh({ initial: discoveryOf(claude([fable])), discover, onRefresh });
    expect(idsOf(refresher.current())).toEqual(['fable']);
    await vi.advanceTimersByTimeAsync(acpDiscoveryRefreshMilliseconds - 1);
    expect(discover).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(idsOf(refresher.current())).toEqual(['fable', 'fable[1m]']);
    expect(onRefresh).toHaveBeenCalledWith(refresher.current());
    refresher.stop();
  });

  it('should keep the answer it has when a refresh rejects, and report the error', async () => {
    const onError = vi.fn();
    const initial = discoveryOf(claude([fable]));
    const refresher = startAcpDiscoveryRefresh({
      initial,
      discover: async () => {
        throw new Error('probe failed');
      },
      onError,
    });
    expect(await refresher.refresh()).toBe(initial);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'probe failed' }));
    refresher.stop();
  });

  it('should share one refresh between concurrent calls', async () => {
    const pending = Promise.withResolvers<AcpAgentDiscovery>();
    const discover = vi.fn(async () => pending.promise);
    const refresher = startAcpDiscoveryRefresh({ initial: discoveryOf(claude([fable])), discover });
    const first = refresher.refresh();
    const second = refresher.refresh();
    pending.resolve(discoveryOf(claude([fable, fableLong])));
    expect(await first).toBe(await second);
    expect(discover).toHaveBeenCalledTimes(1);
    refresher.stop();
  });

  it('should discard a refresh that settles after the stop', async () => {
    const pending = Promise.withResolvers<AcpAgentDiscovery>();
    const onRefresh = vi.fn();
    const initial = discoveryOf(claude([fable]));
    const refresher = startAcpDiscoveryRefresh({ initial, discover: async () => pending.promise, onRefresh });
    const settled = refresher.refresh();
    refresher.stop();
    pending.resolve(discoveryOf(claude([opus])));
    expect(await settled).toBe(initial);
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
