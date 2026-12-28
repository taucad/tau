import { beforeEach, describe, expect, it, vi } from 'vitest';
import { desktopAgentHostId } from '@taucad/project-core/agent-host-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { testProjectId } from '#services/revision-ids.fixture.js';
import { agentHostHoldIdSchema } from '@taucad/types/desktop-ids';
import { exampleId } from '@taucad/ids/testing';

const pageHold = exampleId(agentHostHoldIdSchema, 'window-1');
const projectWidget = routeKeyFixture('project-widget');
const wcWidget = routeKeyFixture('wc_widget');
const cloudWidget = testProjectId('widget');

const desktop = vi.hoisted(() => ({
  enabled: false,
  retain: vi.fn(async () => undefined),
  release: vi.fn(async () => undefined),
  execute: vi.fn(async () => ({ type: 'tail' })),
  close: vi.fn(),
  open: vi.fn(),
}));

vi.mock('#flags/feature-flags.js', () => ({ isFeatureEnabled: () => desktop.enabled }));
vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({
  desktopBridge: () => ({ agentHost: { retain: desktop.retain, release: desktop.release } }),
  isDesktopTarget: true,
}));
vi.mock('#lib/agent-host-placement.js', () => ({
  desktopWorkspaceRoot: async () => '/projects/widget',
  localAgentHostId: () => 'desktop',
  openProjectAgentHostChannel: desktop.open,
}));
vi.mock('#services/agent-host-client.js', () => ({ probeBrowserAgentHostCapability: vi.fn() }));
/* Each route key's row: a migrated key holds itself, a minted one the project its directory holds. */
vi.mock('@taucad/files-ui/filesystem/handle-store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getProjectFileSystemConfig: async (routeKey: string) => ({
    projectId: routeKey === wcWidget ? cloudWidget : routeKey,
    backend: 'node',
    providerBasePath: 'widget',
  }),
}));

const { registerProjectAgentHost } = await import('#services/project-agent-host-registration.js');
const { dialAgentHost } = await import('#chat-clients/_internal/turn-body.js');

describe('desktop GeoSpec engine selection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    desktop.open.mockResolvedValue({ execute: desktop.execute, close: desktop.close });
  });

  it.each([false, true])('should ignore the stale opt-in %s for registration and turn dialing', async (enabled) => {
    desktop.enabled = enabled;
    const registration = await registerProjectAgentHost(projectWidget, pageHold);
    await dialAgentHost(desktopAgentHostId, projectWidget);

    expect(desktop.open).toHaveBeenCalledTimes(2);
    for (const call of desktop.open.mock.calls) {
      expect(call).toEqual(['desktop', projectWidget]);
    }
    expect(desktop.retain).toHaveBeenCalledExactlyOnceWith('/projects/widget', projectWidget, pageHold);
    expect(desktop.close).toHaveBeenCalledExactlyOnceWith('project-session-ready');
    await registration.release();
    expect(desktop.release).toHaveBeenCalledExactlyOnceWith('/projects/widget', projectWidget, pageHold);
  });

  /* Project identity W8: main files the launcher's checkouts under the project id, so the hold names the row's project
   * id, never a minted copy's route key. */
  it('should retain and release the launcher under the project id a minted copy’s row holds', async () => {
    const registration = await registerProjectAgentHost(wcWidget, pageHold);

    expect(desktop.open).toHaveBeenCalledWith('desktop', wcWidget);
    expect(desktop.retain).toHaveBeenCalledExactlyOnceWith('/projects/widget', cloudWidget, pageHold);
    await registration.release();
    expect(desktop.release).toHaveBeenCalledExactlyOnceWith('/projects/widget', cloudWidget, pageHold);
  });
});
