/**
 * Behaviour change B9 (app state orchestration plan § 5; inventory S43; charter D5).
 *
 * On an owner change `FinancialSessionScope` withholds its children for one commit, so everything below the billing
 * fence remounts. Before A1a the sessions registry was React state there (`useState(() => createSessionsActor()
 * .start())` in `SessionsProvider`) and was rebuilt with every live session dropped. The runtime now sits in a
 * module holder above the fence, so across that remount the registry and a live session are the same instances.
 */
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { act, useEffect } from 'react';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { flush } from '@taucad/xstate-testing/clock';
import { describe, expect, it, vi } from 'vitest';
import {
  FinancialSessionProvider,
  FinancialSessionScope,
} from '@taucad/billing-ui/providers/financial-session-provider';
import type { FinancialSessionIdentity } from '@taucad/billing-ui/providers/financial-session-provider';
import { SessionsProvider, useProjectSession, useSessions } from '#hooks/use-sessions.js';
import { UnloadProvider } from '#hooks/use-flush-on-close.js';
import { AppRuntimeProvider } from '#runtime/app-runtime-provider.js';
import { createAppRuntime } from '#runtime/app-runtime.js';
import { createFakeEnvironmentHost } from '#runtime/environment.fixture.js';
import type * as FileManagerHostModule from '#runtime/file-manager-host.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

const keyP1 = routeKeyFixture('p1');

/* A6d: the session's runtime is a stand-in; these rows read the session's other regions. */
vi.mock('#runtime/project-runtime.session.js', async () => {
  const { openSessionRuntimeStandIn } = await import('#runtime/project-runtime.session.fixture.js');
  return { openSessionProjectRuntime: openSessionRuntimeStandIn, sessionProjectRuntimeOf: () => undefined };
});
vi.mock('#services/project-agent-host-registration.js', () => ({
  registerProjectAgentHost: async () => ({ release: async () => undefined }),
}));
vi.mock('@taucad/billing-ui/db/billing-snapshot-database', () => ({ purgeSavedUsage: async () => undefined }));
/* A6c: the session builds its file manager through the runtime's host once `rootFiles` holds the shared worker. jsdom
 * has no worker, so the host reports an inert one and a ready stand-in opens. */
vi.mock('#runtime/file-manager-host.js', async (importOriginal) => {
  const actual = await importOriginal<typeof FileManagerHostModule>();
  const inertWorker = { postMessage: () => undefined } as unknown as Worker;
  return {
    ...actual,
    createFileManagerHost: (...args: Parameters<typeof actual.createFileManagerHost>) => ({
      ...actual.createFileManagerHost(...args),
      sharedWorker: () => inertWorker,
      onSharedWorker: () => () => undefined,
    }),
  };
});
vi.mock('#runtime/session-file-manager.js', async (importOriginal) => {
  const { openSessionFileManagerStandIn } = await import('#runtime/session-file-manager.fixture.js');
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    openSessionFileManager: (projectId: string) => openSessionFileManagerStandIn(projectId),
  };
});

type Seen = { registry: unknown; session: unknown; mounts: number };

function Probe({ seen }: { readonly seen: Seen }): undefined {
  const registry = useSessions();
  seen.registry = registry;
  seen.session = useProjectSession(keyP1);
  useEffect(() => {
    seen.mounts += 1;
  }, [seen]);
  return undefined;
}

const identityOf = (ownerId: string): FinancialSessionIdentity => ({
  apiBaseUrl: 'https://api.example.test',
  environment: 'development',
  ownerId: testUserId(ownerId),
});

describe('B9: the runtime survives an owner change below the billing fence', () => {
  it('B9: keeps the registry and a live session as the same instances when the fence remounts from owner A to owner B', async () => {
    const runtime = createAppRuntime({ environment: () => createFakeEnvironmentHost() });
    const queryClient = new QueryClient();
    const seen: Seen = { registry: undefined, session: undefined, mounts: 0 };
    const at = (ownerId: string): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>
        <FinancialSessionProvider>
          <AppRuntimeProvider runtime={runtime}>
            <FinancialSessionScope identity={identityOf(ownerId)}>
              <UnloadProvider>
                <SessionsProvider>
                  <Probe seen={seen} />
                </SessionsProvider>
              </UnloadProvider>
            </FinancialSessionScope>
          </AppRuntimeProvider>
        </FinancialSessionProvider>
      </QueryClientProvider>
    );

    const view = render(at('owner-a'));
    const registryA = seen.registry as ReturnType<typeof useSessions>;
    await act(async () => {
      registryA.send({ type: 'open', routeKey: keyP1, request: { workspace: '' } });
      await Promise.resolve();
    });
    /* The agent-host double settles after a microtask, and the session's runtime loads by dynamic import (A6d). */
    await act(async () => {
      await flush();
    });
    await vi.waitFor(() => {
      expect(registryA.getSnapshot().context.status[keyP1]?.state).toBe('live');
    });
    const sessionA = seen.session;
    expect(sessionA).toBeDefined();
    expect(seen.mounts).toBe(1);

    await act(async () => {
      view.rerender(at('owner-b'));
      await Promise.resolve();
    });

    /* The subtree below the fence did remount: the row is not vacuous. */
    expect(seen.mounts).toBe(2);
    expect(seen.registry).toBe(registryA);
    expect(seen.session).toBe(sessionA);
    expect(registryA.getSnapshot().context.status[keyP1]?.state).toBe('live');
    view.unmount();
    runtime.stop();
  });
});
