import { agentHostHoldIdSchema } from '@taucad/types/desktop-ids';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const projectA = routeKeyFixture('project-a');
const projectB = routeKeyFixture('project-b');

const probe = vi.hoisted(() => vi.fn());
const readConfig = vi.hoisted(() => vi.fn());
const local = vi.hoisted(() => ({
  hostId: undefined as 'origin' | undefined,
  open: vi.fn(),
  execute: vi.fn(),
  close: vi.fn(),
}));

vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({
  desktopBridge: () => undefined,
  isDesktopTarget: false,
}));
vi.mock('#lib/agent-host-placement.js', () => ({
  desktopWorkspaceRoot: vi.fn(),
  localAgentHostId: () => local.hostId,
  openProjectAgentHostChannel: local.open,
}));
vi.mock('#services/agent-host-client.js', () => ({ probeBrowserAgentHostCapability: probe }));
vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({ getProjectFileSystemConfig: readConfig }));

const { registerProjectAgentHost } = await import('#services/project-agent-host-registration.js');

describe('project agent-host registration', () => {
  beforeEach(() => {
    probe.mockReset();
    readConfig.mockReset();
    local.hostId = undefined;
    local.open.mockReset();
    local.execute.mockReset();
    local.close.mockReset();
  });

  /* A page `tau serve` served runs its project on the daemon (served-folder TS-4, N2): its session is ready once the
   * daemon admits the project's root and answers a read-only attach, and the browser worker is never probed. */
  it('attaches over the origin channel on a served page, naming the project, and never probes the worker', async () => {
    local.hostId = 'origin';
    local.open.mockResolvedValue({ execute: local.execute, close: local.close });
    local.execute.mockResolvedValue({ status: 'accepted' });

    const registration = await registerProjectAgentHost(projectA, agentHostHoldIdSchema.parse('window-a'));

    expect(local.open).toHaveBeenCalledExactlyOnceWith('origin', projectA);
    expect(local.execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'attach' }) as unknown);
    expect(local.close).toHaveBeenCalledExactlyOnceWith('project-session-ready');
    expect(probe).not.toHaveBeenCalled();
    await expect(registration.release()).resolves.toBeUndefined();
  });

  it('fails a served page registration the daemon refuses, and closes the channel', async () => {
    local.hostId = 'origin';
    local.open.mockResolvedValue({ execute: local.execute, close: local.close });
    local.execute.mockResolvedValue({ status: 'refused', code: 'HOST_REFUSED', message: 'Not this folder.' });

    await expect(registerProjectAgentHost(projectA, agentHostHoldIdSchema.parse('window-a'))).rejects.toMatchObject({
      message: 'Not this folder.',
      code: 'HOST_REFUSED',
    });
    expect(local.close).toHaveBeenCalledExactlyOnceWith('project-session-ready');
  });

  it('reports the functional browser worker probe result', async () => {
    probe.mockResolvedValueOnce({ supported: true });
    const registration = await registerProjectAgentHost(projectA, agentHostHoldIdSchema.parse('window-a'));
    await expect(registration.release()).resolves.toBeUndefined();

    probe.mockResolvedValueOnce({ supported: false, reason: 'worker-protocol' });
    await expect(registerProjectAgentHost(projectB, agentHostHoldIdSchema.parse('window-a'))).rejects.toThrow(
      'Browser agent host is unavailable: worker-protocol',
    );
  });

  it.each([
    ['opfs', 'exclusive-append'],
    ['indexeddb', 'transactional-rewrite'],
    ['webaccess', 'stream-append'],
    ['memory', 'ephemeral'],
  ] as const)('probes a %s project for the %s log its storage provides', async (backend, durability) => {
    readConfig.mockResolvedValueOnce({ projectId: projectA, backend, providerBasePath: projectA });
    probe.mockResolvedValueOnce({ supported: true });

    await registerProjectAgentHost(projectA, agentHostHoldIdSchema.parse('window-a'));

    expect(readConfig).toHaveBeenCalledWith(projectA);
    expect(probe).toHaveBeenCalledWith({ durability });
  });

  it('opens an IndexedDB project where the window has no origin-private filesystem', async () => {
    readConfig.mockResolvedValueOnce({ projectId: projectA, backend: 'indexeddb', providerBasePath: projectA });
    probe.mockImplementation(async ({ durability }: { durability: string }) =>
      durability === 'exclusive-append' ? { supported: false, reason: 'STORAGE_NOT_WRITABLE' } : { supported: true },
    );

    await expect(registerProjectAgentHost(projectA, agentHostHoldIdSchema.parse('window-a'))).resolves.toMatchObject({
      release: expect.any(Function) as unknown,
    });
  });

  it('probes the exclusive-append log for a project whose storage it cannot read', async () => {
    readConfig.mockResolvedValueOnce(undefined);
    probe.mockResolvedValueOnce({ supported: true });

    await registerProjectAgentHost(projectA, agentHostHoldIdSchema.parse('window-a'));

    expect(probe).toHaveBeenCalledWith({ durability: 'exclusive-append' });
  });
});
