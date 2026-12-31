import { acpAgentProfiles } from '@taucad/host';
import type { AcpAdapter, AcpAdapterRefusal, AcpAgentDiscovery, AcpAgentProfile } from '@taucad/host';
import { describe, expect, it, vi } from 'vitest';

import type { DiagnosticsLog } from '#main/diagnostics.js';
import {
  createExternalAgentDiscovery,
  externalAgentListingAgeMilliseconds,
  externalAgentRediscoveryMilliseconds,
  externalAgentRefreshMilliseconds,
} from '#main/external-agent-discovery.js';
import type { ExternalAgentDiscoverOptions } from '#main/external-agent-discovery.js';

const resolveFrom = 'file:///app/main.js';

const profileFor = (id: string): AcpAgentProfile => {
  const profile = acpAgentProfiles.find((candidate) => candidate.id === id);
  if (!profile) {
    throw new Error(`No reviewed profile ${id}`);
  }
  return profile;
};

const adapterFor = (id: string): AcpAdapter => {
  const profile = profileFor(id);
  return profile.package === undefined
    ? { ...profile, modulePath: undefined }
    : { ...profile, modulePath: `/adapters/${id}.js` };
};

const refusalOf = (id: string, message = `${id} --version timed out after 10000 ms`): AcpAdapterRefusal => ({
  id,
  code: 'EXTERNAL_AGENT_UNAVAILABLE',
  message,
});

/** A discovery whose answers the test queues and settles by hand. */
const createHarness = (environment: NodeJS.ProcessEnv = {}) => {
  let time = 0;
  const pending: Array<PromiseWithResolvers<AcpAgentDiscovery>> = [];
  const discover = vi.fn(async (_options: ExternalAgentDiscoverOptions): Promise<AcpAgentDiscovery> => {
    const next = Promise.withResolvers<AcpAgentDiscovery>();
    pending.push(next);
    return next.promise;
  });
  const onChange = vi.fn<() => void>();
  const configure = vi.fn<(agents: readonly AcpAdapter[] | undefined) => void>();
  const records: Array<{ level: string; event: string; detail: unknown }> = [];
  const log: DiagnosticsLog = {
    filePath: '/logs/desktop.log',
    log(level, event, detail) {
      records.push({ level, event, detail });
    },
  };
  const discovery = createExternalAgentDiscovery({
    resolveFrom,
    discover,
    configure,
    log,
    now: () => time,
    environment,
    onChange,
  });
  /** Settle the oldest discovery still waiting. */
  const settle = async (answer: AcpAgentDiscovery | Error): Promise<void> => {
    const next = pending.shift();
    if (!next) {
      throw new Error('No discovery is waiting');
    }
    if (answer instanceof Error) {
      next.reject(answer);
    } else {
      next.resolve(answer);
    }
    await Promise.resolve();
  };
  return {
    discover,
    configure,
    onChange,
    records,
    discovery,
    settle,
    advance(milliseconds: number) {
      time += milliseconds;
    },
  };
};

describe('createExternalAgentDiscovery', () => {
  it("should hand each adapter main's account and agent variables, because the services utility runs without them", async () => {
    /* Claude Code finds its keychain sign-in by USER; the services utility's own environment carries no HOME or USER. */
    /* eslint-disable @typescript-eslint/naming-convention -- environment variable names */
    const harness = createHarness({
      HOME: '/Users/ada',
      USER: 'ada',
      CLAUDE_CONFIG_DIR: '/Users/ada/.claude-work',
      CODEX_HOME: '/Users/ada/.codex-work',
      XDG_CONFIG_HOME: '/Users/ada/.config',
      HTTPS_PROXY: 'http://proxy.example:3128',
      TAU_API_URL: 'https://api.example',
      AWS_SECRET_ACCESS_KEY: 'not-for-agents',
    });

    const listing = harness.discovery.list();
    await harness.settle({ agents: [adapterFor('claude'), adapterFor('codex')], refused: [] });
    await listing;

    const [claude, codex] = harness.configure.mock.calls.at(-1)?.[0] ?? [];
    expect(claude?.spawnEnv).toEqual({
      HOME: '/Users/ada',
      USER: 'ada',
      CLAUDE_CONFIG_DIR: '/Users/ada/.claude-work',
      XDG_CONFIG_HOME: '/Users/ada/.config',
      HTTPS_PROXY: 'http://proxy.example:3128',
    });
    expect(codex?.spawnEnv).toMatchObject({ HOME: '/Users/ada', USER: 'ada', CODEX_HOME: '/Users/ada/.codex-work' });
    expect(codex?.spawnEnv).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    /* eslint-enable @typescript-eslint/naming-convention -- end of the environment variable names */
  });

  it('should discover with the library probe budgets when no timeout is passed', async () => {
    const harness = createHarness();

    const listing = harness.discovery.list();
    await harness.settle({ agents: [], refused: [] });
    await listing;

    expect(harness.discover).toHaveBeenCalledExactlyOnceWith({ resolveFrom });
  });

  it('should share one discovery between concurrent listings', async () => {
    const harness = createHarness();

    const first = harness.discovery.list();
    const second = harness.discovery.list();
    await harness.settle({ agents: [adapterFor('codex')], refused: [] });

    expect(harness.discover).toHaveBeenCalledOnce();
    await expect(first).resolves.toEqual([{ id: 'codex', displayName: 'Codex', models: [] }]);
    await expect(second).resolves.toBe(await first);
  });

  it('should post the discovered adapters to the services utility', async () => {
    const harness = createHarness();

    const listing = harness.discovery.list();
    await harness.settle({ agents: [adapterFor('codex')], refused: [refusalOf('claude')] });
    await listing;

    expect(harness.configure).toHaveBeenCalledExactlyOnceWith([adapterFor('codex')]);
  });

  it('should answer the discovered adapter by id for the sign-in tab, and nothing for a refused or unknown one', async () => {
    const harness = createHarness();

    expect(harness.discovery.adapterOf('codex')).toBeUndefined();
    const listing = harness.discovery.list();
    await harness.settle({ agents: [adapterFor('codex')], refused: [refusalOf('claude')] });
    await listing;

    expect(harness.discovery.adapterOf('codex')).toEqual(adapterFor('codex'));
    expect(harness.discovery.adapterOf('claude')).toBeUndefined();
    expect(harness.discovery.adapterOf('unknown')).toBeUndefined();
  });

  it('should not probe a clean result again within the listing age', async () => {
    const harness = createHarness();
    const initial = harness.discovery.list();
    await harness.settle({ agents: [adapterFor('claude'), adapterFor('codex')], refused: [] });
    await initial;

    harness.advance(externalAgentListingAgeMilliseconds - 1);
    const later = await harness.discovery.list();

    expect(harness.discover).toHaveBeenCalledOnce();
    expect(later.map((descriptor) => descriptor.id)).toEqual(['claude', 'codex']);
  });

  it('should refresh a clean result in the background once it is older than the listing age', async () => {
    const harness = createHarness();
    const initial = harness.discovery.list();
    /* A boot under load: Claude Code answers its aliases alone. */
    await harness.settle({
      agents: [{ ...adapterFor('claude'), models: [{ id: 'opus', name: 'Opus' }] }],
      refused: [],
    });
    await initial;

    harness.advance(externalAgentListingAgeMilliseconds);
    const during = await harness.discovery.list();

    expect(during[0]?.models.map((model) => model.name)).toEqual(['Opus']);
    expect(harness.discover).toHaveBeenLastCalledWith({ resolveFrom });
    /* A listing while the refresh runs waits for nothing either. */
    const meanwhile = await harness.discovery.list();
    expect(meanwhile[0]?.models).toHaveLength(1);

    await harness.settle({
      agents: [
        {
          ...adapterFor('claude'),
          models: [
            { id: 'opus', name: 'Opus 5.5' },
            { id: 'claude-opus-5', name: 'Opus 5' },
          ],
        },
      ],
      refused: [],
    });
    const after = await harness.discovery.list();
    expect(after[0]?.models.map((model) => model.name)).toEqual(['Opus 5.5', 'Opus 5']);
    expect(harness.discover).toHaveBeenCalledTimes(2);
  });

  it('should try a rejected background refresh again once the rediscovery interval has passed', async () => {
    const harness = createHarness();
    const initial = harness.discovery.list();
    await harness.settle({ agents: [adapterFor('claude')], refused: [] });
    await initial;

    harness.advance(externalAgentRefreshMilliseconds);
    await harness.discovery.list();
    await harness.settle(new Error('The external agent could not be discovered.'));

    harness.advance(externalAgentRediscoveryMilliseconds - 1);
    await harness.discovery.list();
    expect(harness.discover).toHaveBeenCalledTimes(2);

    harness.advance(1);
    await harness.discovery.list();
    expect(harness.discover).toHaveBeenCalledTimes(3);
    expect(harness.discover).toHaveBeenLastCalledWith({ resolveFrom });
  });

  it('should keep the longer model list when a refresh answers a shorter one', async () => {
    const harness = createHarness();
    const full = [
      { id: 'opus', name: 'Opus 5.5' },
      { id: 'claude-opus-5', name: 'Opus 5' },
    ];
    const initial = harness.discovery.list();
    await harness.settle({ agents: [{ ...adapterFor('claude'), models: full }], refused: [] });
    await initial;

    harness.advance(externalAgentRefreshMilliseconds);
    await harness.discovery.list();
    await harness.settle({
      agents: [{ ...adapterFor('claude'), models: [{ id: 'opus', name: 'Opus' }] }],
      refused: [],
    });

    const kept = await harness.discovery.list();
    expect(kept[0]?.models).toEqual([{ id: 'opus', name: 'Opus' }, full[1]]);
  });

  it('should drop a model once it has been missing from three refreshes in a row, and not before', async () => {
    const harness = createHarness();
    const full = [
      { id: 'fable', name: 'Fable' },
      { id: 'fable[1m]', name: 'Fable (1M context)' },
    ];
    const initial = harness.discovery.list();
    await harness.settle({ agents: [{ ...adapterFor('claude'), models: full }], refused: [] });
    await initial;

    const refresh = async (models: ReadonlyArray<{ id: string; name: string }>) => {
      harness.advance(externalAgentRefreshMilliseconds);
      await harness.discovery.list();
      await harness.settle({ agents: [{ ...adapterFor('claude'), models: [...models] }], refused: [] });
      return harness.discovery.list();
    };
    const ids = (descriptors: Awaited<ReturnType<typeof refresh>>) => descriptors[0]?.models.map(({ id }) => id);

    expect(ids(await refresh([full[0]!]))).toEqual(['fable', 'fable[1m]']);
    expect(ids(await refresh([full[0]!]))).toEqual(['fable', 'fable[1m]']);
    expect(ids(await refresh([full[0]!]))).toEqual(['fable']);
    expect(harness.configure.mock.lastCall?.[0]?.[0]?.models?.map(({ id }) => id)).toEqual(['fable']);
  });

  it('should not withdraw a model because the picker was opened several times within one interval', async () => {
    const harness = createHarness();
    const full = [
      { id: 'fable', name: 'Fable' },
      { id: 'fable[1m]', name: 'Fable (1M context)' },
    ];
    const initial = harness.discovery.list();
    await harness.settle({ agents: [{ ...adapterFor('claude'), models: full }], refused: [] });
    await initial;

    for (let opened = 0; opened < 5; opened += 1) {
      harness.advance(externalAgentListingAgeMilliseconds);
      // oxlint-disable-next-line no-await-in-loop -- one refresh at a time.
      await harness.discovery.list();
      // oxlint-disable-next-line no-await-in-loop -- one refresh at a time.
      await harness.settle({ agents: [{ ...adapterFor('claude'), models: [full[0]!] }], refused: [] });
    }

    const listed = await harness.discovery.list();
    expect(listed[0]?.models.map(({ id }) => id)).toEqual(['fable', 'fable[1m]']);
  });

  it.each([
    {
      case: 'refreshes run nine minutes apart, so three of them span under thirty minutes',
      refreshes: [
        { minute: 9, isListed: false },
        { minute: 18, isListed: false },
        { minute: 27, isListed: false },
      ],
    },
    {
      case: 'a refresh between two counted ones lists it again',
      refreshes: [
        { minute: 10, isListed: false },
        { minute: 20, isListed: false },
        { minute: 21, isListed: true },
        { minute: 30, isListed: false },
      ],
    },
  ])('should keep a missing model when $case', async ({ refreshes }) => {
    const harness = createHarness();
    const full = [
      { id: 'fable', name: 'Fable' },
      { id: 'fable[1m]', name: 'Fable (1M context)' },
    ];
    const initial = harness.discovery.list();
    await harness.settle({ agents: [{ ...adapterFor('claude'), models: full }], refused: [] });
    await initial;

    let elapsed = 0;
    for (const { minute, isListed } of refreshes) {
      harness.advance((minute - elapsed) * 60_000);
      elapsed = minute;
      // oxlint-disable-next-line no-await-in-loop -- one refresh at a time.
      await harness.discovery.list();
      const models = isListed ? full : [full[0]!];
      // oxlint-disable-next-line no-await-in-loop -- one refresh at a time.
      await harness.settle({ agents: [{ ...adapterFor('claude'), models }], refused: [] });
    }

    const listed = await harness.discovery.list();
    expect(listed[0]?.models.map(({ id }) => id)).toEqual(['fable', 'fable[1m]']);
  });

  it('should refresh on request without waiting for a listing, and say when the answer changed', async () => {
    const harness = createHarness();
    const answer = (name: string): AcpAgentDiscovery => ({
      agents: [{ ...adapterFor('claude'), models: [{ id: 'opus', name }] }],
      refused: [],
    });
    const initial = harness.discovery.list();
    await harness.settle(answer('Opus 5.5'));
    await initial;
    expect(harness.onChange).toHaveBeenCalledOnce();

    const unchanged = harness.discovery.refresh();
    await vi.waitFor(async () => harness.settle(answer('Opus 5.5')));
    await unchanged;
    expect(harness.onChange).toHaveBeenCalledOnce();

    const changed = harness.discovery.refresh();
    await vi.waitFor(async () => harness.settle(answer('Opus 5.6')));
    await changed;
    expect(harness.onChange).toHaveBeenCalledTimes(2);
    const listed = await harness.discovery.list();
    expect(listed[0]?.models[0]?.name).toBe('Opus 5.6');
  });

  it('should start a requested refresh after a discovery already running, which may have read the old CLI', async () => {
    const harness = createHarness();
    const initial = harness.discovery.list();
    const requested = harness.discovery.refresh();
    expect(harness.discover).toHaveBeenCalledOnce();

    await harness.settle({ agents: [adapterFor('claude')], refused: [] });
    await initial;
    await vi.waitFor(async () => harness.settle({ agents: [adapterFor('claude')], refused: [] }));
    await requested;

    expect(harness.discover).toHaveBeenCalledTimes(2);
  });

  it('should keep a model a degraded refresh omitted once a later refresh lists it again', async () => {
    const harness = createHarness();
    const full = [
      { id: 'fable', name: 'Fable' },
      { id: 'fable[1m]', name: 'Fable (1M context)' },
    ];
    const initial = harness.discovery.list();
    await harness.settle({ agents: [{ ...adapterFor('claude'), models: full }], refused: [] });
    await initial;

    for (const models of [[full[0]!], [full[0]!], full, [full[0]!], [full[0]!]]) {
      harness.advance(externalAgentRefreshMilliseconds);
      // oxlint-disable-next-line no-await-in-loop -- one refresh at a time.
      await harness.discovery.list();
      // oxlint-disable-next-line no-await-in-loop -- one refresh at a time.
      await harness.settle({ agents: [{ ...adapterFor('claude'), models }], refused: [] });
    }

    const listed = await harness.discovery.list();
    expect(listed[0]?.models.map(({ id }) => id)).toEqual(['fable', 'fable[1m]']);
  });

  it('should take the default model from the refresh while it keeps the longer list', async () => {
    const harness = createHarness();
    const full = [
      { id: 'opus', name: 'Opus 5.5' },
      { id: 'claude-opus-5', name: 'Opus 5' },
    ];
    const initial = harness.discovery.list();
    await harness.settle({
      agents: [{ ...adapterFor('claude'), models: full, defaultModel: 'claude-opus-5' }],
      refused: [],
    });
    await initial;

    harness.advance(externalAgentRefreshMilliseconds);
    await harness.discovery.list();
    await harness.settle({
      agents: [{ ...adapterFor('claude'), models: [{ id: 'opus', name: 'Opus' }], defaultModel: 'opus' }],
      refused: [],
    });

    const [adapter] = harness.configure.mock.lastCall?.[0] ?? [];
    expect(adapter?.models?.map(({ id }) => id)).toEqual(['opus', 'claude-opus-5']);
    expect(adapter?.defaultModel).toBe('opus');
  });

  it('should still refresh every agent while a refused one is retried between listings', async () => {
    const harness = createHarness();
    const initial = harness.discovery.list();
    await harness.settle({ agents: [adapterFor('claude')], refused: [refusalOf('codex')] });
    await initial;

    /* Refused-only retries until the listing age has passed since the full discovery. */
    let elapsed = 0;
    while (elapsed + externalAgentRediscoveryMilliseconds < externalAgentListingAgeMilliseconds) {
      harness.advance(externalAgentRediscoveryMilliseconds);
      elapsed += externalAgentRediscoveryMilliseconds;
      const retry = harness.discovery.list();
      // oxlint-disable-next-line no-await-in-loop -- each retry settles before the clock moves to the next.
      await harness.settle({ agents: [], refused: [refusalOf('codex')] });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await retry;
    }
    const retries = harness.discover.mock.calls.length;
    expect(harness.discover.mock.calls.slice(1).every(([options]) => options.pins !== undefined)).toBe(true);

    harness.advance(externalAgentListingAgeMilliseconds - elapsed);
    await harness.discovery.list();
    expect(harness.discover).toHaveBeenCalledTimes(retries + 1);
    expect(harness.discover.mock.lastCall?.[0].pins).toBeUndefined();
  });

  it('should not probe a refused agent again within the rediscovery interval', async () => {
    const harness = createHarness();
    const initial = harness.discovery.list();
    await harness.settle({ agents: [adapterFor('codex')], refused: [refusalOf('claude')] });
    await initial;

    harness.advance(externalAgentRediscoveryMilliseconds - 1);
    const listing = await harness.discovery.list();

    expect(harness.discover).toHaveBeenCalledOnce();
    expect(listing).toContainEqual({
      id: 'claude',
      displayName: 'Claude Code',
      models: [],
      refusal: 'EXTERNAL_AGENT_UNAVAILABLE',
    });
  });

  it('should probe only the refused profiles on the next listing once the interval has passed', async () => {
    const harness = createHarness();
    const initial = harness.discovery.list();
    await harness.settle({
      agents: [adapterFor('codex')],
      refused: [refusalOf('claude'), refusalOf('grok')],
    });
    await initial;

    harness.advance(externalAgentRediscoveryMilliseconds);
    const listing = harness.discovery.list();

    expect(harness.discover).toHaveBeenCalledTimes(2);
    expect(harness.discover).toHaveBeenLastCalledWith({
      resolveFrom,
      pins: [profileFor('claude'), profileFor('grok')],
    });
    await harness.settle({ agents: [adapterFor('claude')], refused: [refusalOf('grok')] });
    await listing;
  });

  it('should merge a recovered agent, post the adapters again and return the new descriptors', async () => {
    const harness = createHarness();
    const initial = harness.discovery.list();
    await harness.settle({ agents: [adapterFor('codex')], refused: [refusalOf('claude'), refusalOf('grok')] });
    await initial;

    harness.advance(externalAgentRediscoveryMilliseconds);
    const listing = harness.discovery.list();
    await harness.settle({ agents: [adapterFor('claude')], refused: [refusalOf('grok')] });

    await expect(listing).resolves.toEqual([
      { id: 'claude', displayName: 'Claude Code', models: [] },
      { id: 'codex', displayName: 'Codex', models: [] },
      { id: 'grok', displayName: 'Grok Build', models: [], refusal: 'EXTERNAL_AGENT_UNAVAILABLE' },
    ]);
    expect(harness.configure).toHaveBeenLastCalledWith([adapterFor('claude'), adapterFor('codex')]);
    expect(harness.configure).toHaveBeenCalledTimes(2);
  });

  it('should keep the agents it has when a rediscovery rejects', async () => {
    const harness = createHarness();
    const initial = harness.discovery.list();
    await harness.settle({ agents: [adapterFor('codex')], refused: [refusalOf('claude')] });
    const before = await initial;

    harness.advance(externalAgentRediscoveryMilliseconds);
    const listing = harness.discovery.list();
    await harness.settle(new Error('The external agent could not be discovered.'));

    await expect(listing).resolves.toEqual(before);
    expect(harness.configure).toHaveBeenCalledOnce();
  });

  it('should answer no agents and configure the host without them when discovery rejects', async () => {
    const harness = createHarness();

    const listing = harness.discovery.list();
    await harness.settle(new Error('The external agent could not be discovered.'));

    await expect(listing).resolves.toEqual([]);
    expect(harness.configure).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(harness.records).toContainEqual({
      level: 'error',
      event: 'agent-host.external-agents-failed',
      detail: { message: 'Error: The external agent could not be discovered.' },
    });
  });

  it('should retry a rejected discovery in full on the next listing once the interval has passed', async () => {
    const harness = createHarness();
    const initial = harness.discovery.list();
    await harness.settle(new Error('The external agent could not be discovered.'));
    await initial;

    harness.advance(externalAgentRediscoveryMilliseconds - 1);
    await expect(harness.discovery.list()).resolves.toEqual([]);
    expect(harness.discover).toHaveBeenCalledOnce();

    harness.advance(1);
    const listing = harness.discovery.list();
    expect(harness.discover).toHaveBeenLastCalledWith({ resolveFrom });
    await harness.settle({ agents: [adapterFor('codex')], refused: [] });

    await expect(listing).resolves.toEqual([{ id: 'codex', displayName: 'Codex', models: [] }]);
    expect(harness.configure).toHaveBeenLastCalledWith([adapterFor('codex')]);
  });

  it('should log each refusal with its code and message', async () => {
    const harness = createHarness();

    const listing = harness.discovery.list();
    await harness.settle({
      agents: [adapterFor('codex')],
      refused: [refusalOf('claude', 'claude --version timed out after 10000 ms')],
    });
    await listing;

    expect(harness.records).toEqual([
      {
        level: 'info',
        event: 'agent-host.external-agents',
        detail: {
          agents: ['codex:0'],
          refused: ['claude: EXTERNAL_AGENT_UNAVAILABLE: claude --version timed out after 10000 ms'],
        },
      },
    ]);
  });

  it('should cut a long refusal message to 300 characters', async () => {
    const harness = createHarness();

    const listing = harness.discovery.list();
    await harness.settle({ agents: [], refused: [refusalOf('claude', 'x'.repeat(1000))] });
    await listing;

    expect(harness.records).toEqual([
      {
        level: 'info',
        event: 'agent-host.external-agents',
        detail: { agents: [], refused: [`claude: EXTERNAL_AGENT_UNAVAILABLE: ${'x'.repeat(300)}`] },
      },
    ]);
  });
});
