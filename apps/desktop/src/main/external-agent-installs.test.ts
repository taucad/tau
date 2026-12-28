import type { AcpCliInstall, AcpCliInstalls } from '@taucad/host';
import { describe, expect, it, vi } from 'vitest';

import {
  agentInstallsListingAgeMilliseconds,
  agentLatestVersionAgeMilliseconds,
  createExternalAgentInstalls,
} from '#main/external-agent-installs.js';
import type { ChosenAgentExecutables, ExternalAgentInstallsOptions } from '#main/external-agent-installs.js';

const copy = (fields: Partial<AcpCliInstall> = {}): AcpCliInstall => ({
  executablePath: '/opt/homebrew/bin/claude',
  version: '2.1.353',
  method: 'npm',
  isOnPath: true,
  ...fields,
});

const claude = (installs: readonly AcpCliInstall[], fields: Partial<AcpCliInstalls> = {}): AcpCliInstalls => ({
  agentId: 'claude',
  displayName: 'Claude Code',
  installs,
  areUpdatesOff: false,
  releaseTag: 'latest',
  ...fields,
});

const createHarness = (first: AcpCliInstalls, overrides: Partial<ExternalAgentInstallsOptions> = {}) => {
  let time = 0;
  let agent = first;
  const fetchJson = vi.fn(async (_url: string): Promise<unknown> => ({ latest: '2.1.358', stable: '2.1.352' }));
  const saveChosen = vi.fn<(chosen: ChosenAgentExecutables) => void>();
  const onChange = vi.fn<() => void>();
  const scan = vi.fn(async () => [agent]);
  const installs = createExternalAgentInstalls({
    scan,
    fetchJson,
    chosen: {},
    saveChosen,
    onChange,
    log: { filePath: '/logs/desktop.log', log: vi.fn() },
    now: () => time,
    ...overrides,
  });
  return {
    installs,
    fetchJson,
    saveChosen,
    onChange,
    scan,
    advance(milliseconds: number) {
      time += milliseconds;
    },
    replace(next: AcpCliInstalls) {
      agent = next;
    },
    /** What the windows see once the background check has settled. */
    async offer() {
      await vi.waitFor(() => {
        expect(onChange).toHaveBeenCalled();
      });
      const [listed] = await installs.list();
      return listed?.offer;
    },
  };
};

describe('createExternalAgentInstalls', () => {
  it('should offer the update the copy in use can run, with its command', async () => {
    const harness = createHarness(claude([copy()]));

    await harness.installs.list();

    await expect(harness.offer()).resolves.toEqual({ kind: 'update', version: '2.1.358', command: 'claude update' });
    expect(harness.installs.launchOf('claude')).toMatchObject({ file: '/opt/homebrew/bin/claude', args: ['update'] });
  });

  it('should answer the copies without waiting for the newest version', async () => {
    const harness = createHarness(claude([copy()]), {
      fetchJson: async () => Promise.withResolvers<unknown>().promise,
    });

    await expect(harness.installs.list()).resolves.toMatchObject([
      { agentId: 'claude', isLatestKnown: false, copies: [{ version: '2.1.353', isInUse: true }] },
    ]);
  });

  it('should offer nothing for a current copy', async () => {
    const harness = createHarness(claude([copy({ version: '2.1.358' })]));

    await harness.installs.list();

    await expect(harness.offer()).resolves.toBeUndefined();
  });

  it('should compare a copy on the stable channel with the stable version', async () => {
    const harness = createHarness(claude([copy({ version: '2.1.352' })], { releaseTag: 'stable' }));

    await harness.installs.list();

    await expect(harness.offer()).resolves.toBeUndefined();
  });

  it('should ask no registry when the person turned updates off, or this Tau may not check', async () => {
    const optedOut = createHarness(claude([copy()], { areUpdatesOff: true }));
    await optedOut.installs.check();
    expect(optedOut.fetchJson).not.toHaveBeenCalled();

    const managed = createHarness(claude([copy()]), { fetchJson: undefined });
    await expect(managed.installs.check()).resolves.toMatchObject([{ isLatestKnown: false }]);
  });

  it('should ask again only once a day, or when the person checks', async () => {
    const harness = createHarness(claude([copy()]));
    await harness.installs.list();
    await harness.offer();
    expect(harness.fetchJson).toHaveBeenCalledOnce();

    harness.advance(agentInstallsListingAgeMilliseconds);
    await harness.installs.list();
    await vi.waitFor(() => {
      expect(harness.scan).toHaveBeenCalledTimes(2);
    });
    expect(harness.fetchJson).toHaveBeenCalledOnce();

    await harness.installs.check();
    expect(harness.fetchJson).toHaveBeenCalledTimes(2);

    harness.advance(agentLatestVersionAgeMilliseconds);
    await harness.installs.list();
    await vi.waitFor(() => {
      expect(harness.fetchJson).toHaveBeenCalledTimes(3);
    });
  });

  it('should keep the last known version when a later check fails', async () => {
    const harness = createHarness(claude([copy()]));
    await harness.installs.check();
    harness.fetchJson.mockRejectedValueOnce(new Error('offline'));

    await expect(harness.installs.check()).resolves.toMatchObject([{ offer: { version: '2.1.358' } }]);
  });

  it('should stop offering an update once it is installed', async () => {
    const harness = createHarness(claude([copy()]));
    await harness.installs.check();
    harness.replace(claude([copy({ version: '2.1.358' })]));

    const [updated] = await harness.installs.check();

    expect(updated?.offer).toBeUndefined();
    expect(harness.onChange).toHaveBeenCalledTimes(2);
  });

  it("should offer the person's own newer copy before an update, and never switch to it unasked", async () => {
    const newer = copy({ executablePath: '/Users/ada/.local/bin/claude', version: '2.1.357', isOnPath: false });
    const harness = createHarness(claude([copy(), newer]));

    const [listed] = await harness.installs.check();
    expect(listed?.offer).toEqual({ kind: 'use', version: '2.1.357', path: '/Users/ada/.local/bin/claude' });
    expect(harness.installs.chosen()).toEqual({});

    expect(harness.installs.choose('claude', '/Users/ada/.local/bin/claude')).toBe(true);
    expect(harness.saveChosen).toHaveBeenCalledExactlyOnceWith({ claude: '/Users/ada/.local/bin/claude' });
    const [chosen] = await harness.installs.list();
    expect(chosen?.copies.map(({ isInUse }) => isInUse)).toEqual([false, true]);
  });

  it("should neither offer nor accept another application's newer copy", async () => {
    const bundled = copy({ executablePath: '/Users/ada/Claude.app/claude', version: '2.1.360', method: 'app' });
    const harness = createHarness(claude([copy({ version: '2.1.358' }), bundled]));

    const [listed] = await harness.installs.check();

    expect(listed?.offer).toBeUndefined();
    expect(harness.installs.choose('claude', '/Users/ada/Claude.app/claude')).toBe(false);
  });

  it('should refuse a path the scan never listed', async () => {
    const harness = createHarness(claude([copy()]));
    await harness.installs.list();

    expect(harness.installs.choose('claude', '/tmp/evil')).toBe(false);
    expect(harness.saveChosen).not.toHaveBeenCalled();
  });

  it('should ask for a manual update where Tau knows no command', async () => {
    const harness = createHarness(claude([copy({ method: 'winget' })]));

    await expect(harness.installs.check()).resolves.toMatchObject([{ offer: { kind: 'manual', version: '2.1.358' } }]);
  });
});
