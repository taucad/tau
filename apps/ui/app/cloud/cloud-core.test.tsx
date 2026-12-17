/**
 * The adaptive financial core and the Cloud seam (adaptive app deployment mode charter W3): the loader (T-BA10,
 * T-BA25), the one surface helper (T-BA11, T-BA25), and the adaptive root boundary bound from the display mode
 * (T-BA8, T-BA12, T-BA20, T-BA22, T-BA23). The adaptive files are imported directly; unit tests run under the `cloud`
 * ceiling.
 */
import { act, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { Component, useEffect } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBillingSession } from '@taucad/billing/hooks/billing-session';
import { useFinancialSession } from '@taucad/billing-ui/providers/financial-session-provider';
import type { DeploymentModeSnapshot } from '#cloud/deployment-mode.types.js';
import { CloudImportTimeoutError, createCloudLoader } from '#cloud/cloud-loader.js';
import type { CloudLoader } from '#cloud/cloud-loader.js';
import { CloudSurface } from '#cloud/cloud-surface.js';
import { cloudPort } from '#cloud/cloud-port.js';
import { reportBootStage, resetBootSignals } from '#lib/boot-signals.js';
import { writeIdentityRecord } from '#hooks/use-identity.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

const pendingMode: DeploymentModeSnapshot = { state: 'unknown', problem: 'pending' };
const harness = vi.hoisted(() => ({
  mode: undefined as DeploymentModeSnapshot | undefined,
  listeners: new Set<() => void>(),
  userId: undefined as string | undefined,
  /* The session query has no answer: an offline launch, its check paused or failed. */
  offline: false,
  purgeSavedUsage: vi.fn(async (_keep?: unknown) => undefined),
  reported: [] as unknown[],
}));

vi.mock('#cloud/use-deployment-mode.js', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useDeploymentMode: () =>
      useSyncExternalStore(
        (listener: () => void) => {
          harness.listeners.add(listener);
          return () => harness.listeners.delete(listener);
        },
        () => harness.mode ?? pendingMode,
        () => harness.mode ?? pendingMode,
      ),
  };
});
vi.mock('@better-auth-ui/react', () => ({
  useSession: () =>
    harness.offline
      ? { data: undefined, isSuccess: false, error: undefined }
      : {
          data: harness.userId === undefined ? null : { user: { id: harness.userId } },
          isSuccess: true,
          error: null,
        },
}));
vi.mock('#providers/auth-provider.js', () => ({
  AuthConfigProvider: ({ children }: { children: ReactNode }): ReactNode => children,
}));
vi.mock('@taucad/billing-ui/db/billing-snapshot-database', () => ({
  purgeSavedUsage: async (keep?: unknown) => harness.purgeSavedUsage(keep),
}));
vi.mock('#lib/error-reporting.js', () => ({
  reportUiError: async (error: unknown) => {
    harness.reported.push(error);
    return undefined;
  },
}));

const setMode = (mode: DeploymentModeSnapshot): void => {
  act(() => {
    harness.mode = mode;
    for (const listener of harness.listeners) {
      listener();
    }
  });
};

const funded: DeploymentModeSnapshot = { state: 'funded', basis: 'confirmed', environment: 'staging' };

beforeEach(() => {
  harness.mode = undefined;
  harness.userId = undefined;
  harness.offline = false;
  localStorage.clear();
  harness.reported.length = 0;
  harness.purgeSavedUsage.mockClear();
  resetBootSignals();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cloudPort.clear();
});

/** A loader over a scripted import, ready at once, with recorded failures. */
const scripted = <Module,>(importer: () => Promise<Module>) => {
  const reported: unknown[] = [];
  const recovered: unknown[] = [];
  const loader = createCloudLoader({
    importer,
    deadlineMilliseconds: 1000,
    report: (error) => {
      reported.push(error);
    },
    recover: (error) => {
      recovered.push(error);
    },
    whenReady: (start) => {
      start();
      return () => undefined;
    },
  });
  return { loader, reported, recovered };
};

describe('cloud loader', () => {
  it('should retry a rejected import once on its own, then wait for the person, reporting once (T-BA10)', async () => {
    const importer = vi.fn(async (): Promise<{ ok: boolean }> => {
      throw new RangeError('The Cloud chunk threw while it evaluated');
    });
    const { loader, reported, recovered } = scripted(importer);
    loader.load();
    await waitFor(() => {
      expect(loader.state()).toEqual({ status: 'failed', retryable: true });
    });
    expect(importer).toHaveBeenCalledTimes(2);
    expect(reported).toHaveLength(1);
    expect(recovered).toHaveLength(2);
    loader.load();
    expect(importer).toHaveBeenCalledTimes(2);

    importer.mockResolvedValueOnce({ ok: true });
    loader.retry();
    await waitFor(() => {
      expect(loader.state()).toEqual({ status: 'loaded', module: { ok: true } });
    });
    expect(reported).toHaveLength(1);
  });

  it('should never import again a chunk the browser failed to load, which this page keeps failed (FP9)', async () => {
    const failure = new TypeError('Failed to fetch dynamically imported module');
    const importer = vi.fn(async (): Promise<{ ok: boolean }> => {
      throw failure;
    });
    const { loader, reported, recovered } = scripted(importer);
    loader.load();
    await waitFor(() => {
      expect(loader.state()).toEqual({ status: 'failed', retryable: false });
    });
    loader.retry();

    expect(importer).toHaveBeenCalledOnce();
    expect(reported).toEqual([failure]);
    // The stale-build recovery alone decides: reload the page into the live build, or offer it.
    expect(recovered).toEqual([failure]);
  });

  it('should give up on an import that never settles at the deadline, twice, then fail (T-BA25, I15)', async () => {
    vi.useFakeTimers();
    const importer = vi.fn(async () => Promise.withResolvers<never>().promise);
    const { loader, reported } = scripted(importer);
    loader.load();
    expect(loader.state()).toEqual({ status: 'loading' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(importer).toHaveBeenCalledTimes(2);
    expect(loader.state()).toEqual({ status: 'loading' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(loader.state()).toEqual({ status: 'failed', retryable: true });
    expect(reported).toEqual([expect.any(CloudImportTimeoutError)]);
  });

  it('should not start before home-ready (I1)', async () => {
    const importer = vi.fn(async () => ({}));
    const loader = createCloudLoader({ importer, report: () => undefined, recover: () => undefined });
    loader.load();
    await act(async () => {
      await Promise.resolve();
    });
    expect(importer).not.toHaveBeenCalled();
    reportBootStage('shell-mounted');
    reportBootStage('home-ready');
    await waitFor(() => {
      expect(importer).toHaveBeenCalledTimes(1);
    });
  });
});

describe('cloud loader preload (W11)', () => {
  it('should start at once, before home-ready, and hand out one promise per wait', async () => {
    const { promise, resolve } = Promise.withResolvers<{ ok: boolean }>();
    const importer = vi.fn(async () => promise);
    const loader = createCloudLoader({ importer, report: () => undefined, recover: () => undefined });
    const first = loader.preload();
    expect(loader.preload()).toBe(first);
    expect(importer).toHaveBeenCalledTimes(1);
    resolve({ ok: true });
    await first;
    expect(loader.state()).toEqual({ status: 'loaded', module: { ok: true } });
    await expect(loader.preload()).resolves.toBeUndefined();
    expect(importer).toHaveBeenCalledTimes(1);
  });
});

describe('cloud surface hydration (W11)', () => {
  it('should keep the server-rendered Cloud markup through hydration until the chunk loads, with no mismatch', async () => {
    const serverLoader = createCloudLoader({
      importer: async () => ({ label: 'cloud' }),
      report: () => undefined,
      recover: () => undefined,
    });
    await serverLoader.preload();
    const surface = (loader: CloudLoader<{ label: string }>): ReactNode => (
      <div>
        <CloudSurface loader={loader} enabled fallback='self-host' render={(module) => <b>{module.label}</b>} />
      </div>
    );
    const markup = renderToString(surface(serverLoader));
    expect(markup).toContain('<b>cloud</b>');

    const { promise, resolve } = Promise.withResolvers<{ label: string }>();
    const clientLoader = createCloudLoader({
      importer: async () => promise,
      report: () => undefined,
      recover: () => undefined,
    });
    const container = document.createElement('div');
    container.innerHTML = markup;
    document.body.append(container);
    const recoverable: unknown[] = [];
    const root = await act(async () =>
      hydrateRoot(container, surface(clientLoader), {
        onRecoverableError: (error) => {
          recoverable.push(error);
        },
      }),
    );
    expect(container.innerHTML).toContain('<b>cloud</b>');
    expect(container.textContent).not.toContain('self-host');
    await act(async () => {
      resolve({ label: 'cloud' });
      await promise;
    });
    expect(container.innerHTML).toContain('<b>cloud</b>');
    expect(recoverable).toEqual([]);
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('should show the fallback, and wait for home-ready, when a client-rendered surface turns funded', async () => {
    const importer = vi.fn(async () => ({ label: 'cloud' }));
    const loader = createCloudLoader({ importer, report: () => undefined, recover: () => undefined });
    const { container, rerender } = render(
      <CloudSurface loader={loader} enabled={false} fallback='self-host' render={(module) => module.label} />,
    );
    rerender(<CloudSurface loader={loader} enabled fallback='self-host' render={(module) => module.label} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.textContent).toBe('self-host');
    expect(importer).not.toHaveBeenCalled();
    reportBootStage('shell-mounted');
    reportBootStage('home-ready');
    await waitFor(() => {
      expect(container.textContent).toBe('cloud');
    });
  });
});

describe('cloud surface', () => {
  const loaded = <Module,>(module: Module): CloudLoader<Module> => {
    const state = { status: 'loaded', module } as const;
    return {
      state: () => state,
      load: () => undefined,
      preload: async () => undefined,
      retry: () => undefined,
      subscribe: () => () => undefined,
    };
  };

  it('should render the fallback while the mode is not funded or the chunk has not loaded, and never load then', () => {
    const load = vi.fn();
    const loading = { status: 'loading' } as const;
    const pending: CloudLoader<unknown> = {
      state: () => loading,
      load,
      preload: async () => undefined,
      retry: () => undefined,
      subscribe: () => () => undefined,
    };
    const { container, rerender } = render(
      <CloudSurface loader={pending} enabled={false} fallback='self-host' render={() => 'cloud'} />,
    );
    expect(container.textContent).toBe('self-host');
    expect(load).not.toHaveBeenCalled();
    rerender(<CloudSurface loader={pending} enabled fallback='self-host' render={() => 'cloud'} />);
    expect(container.textContent).toBe('self-host');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('should render a surface with no loader yet, without re-rendering forever (the W2 stubs)', () => {
    const { container } = render(<CloudSurface enabled fallback='self-host' render={() => 'cloud'} />);
    expect(container.textContent).toBe('self-host');
  });

  it('should keep the shell when a Cloud surface throws in render or in an effect, and report once (T-BA11)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ThrowsInRender = (): never => {
      throw new Error('render');
    };
    const ThrowsInEffect = (): string => {
      useEffect(() => {
        throw new Error('effect');
      }, []);
      return 'mounted';
    };
    const { container } = render(
      <>
        <nav>sidebar</nav>
        <CloudSurface loader={loaded({})} enabled fallback='a' render={() => <ThrowsInRender />} />
        <CloudSurface loader={loaded({})} enabled fallback='b' render={() => <ThrowsInEffect />} />
      </>,
    );
    expect(container.textContent).toBe('sidebarab');
    expect(harness.reported).toHaveLength(2);
  });
});

/* The root boundary under test, imported after the mocks. */
const { CloudRootBoundary, fundedIdentity } = await import('#cloud/root-billing.js');
const { useCloudFinancialPurge } = await import('#cloud/financial-purge.js');

class Catch extends Component<{ readonly children: ReactNode }, { readonly error: string | undefined }> {
  public static getDerivedStateFromError(error: Error): { error: string } {
    return { error: error.message };
  }

  public override state: { readonly error: string | undefined } = { error: undefined };

  public override render(): ReactNode {
    return this.state.error ?? this.props.children;
  }
}

describe('adaptive root boundary', () => {
  /* The Cloud chunk carries every funded surface: warm its transform once, so the loader's own import below measures
   * the seam, not a cold compile. */
  beforeAll(async () => {
    await import('#cloud/cloud-surfaces.lazy.js');
  }, 60_000);

  const seen: Array<ReturnType<typeof useBillingSession>> = [];
  const mounts = { count: 0 };
  /** A shell child: reads the billing session, needs the financial provider, counts its mounts. */
  const Shell = (): string => {
    useFinancialSession();
    seen.push(useBillingSession());
    useEffect(() => {
      mounts.count += 1;
    }, []);
    return 'shell';
  };
  const mount = () => {
    seen.length = 0;
    mounts.count = 0;
    const queryClient = new QueryClient();
    const posted: unknown[] = [];
    vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation((message: unknown) => {
      posted.push(message);
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <Catch>
          <CloudRootBoundary>
            <Shell />
          </CloudRootBoundary>
        </Catch>
      </QueryClientProvider>,
    );
    return { queryClient, posted, view };
  };

  it('should fill the port for the bound identity only after home-ready, through the one loader', async () => {
    /* The Cloud loader is one module instance: a row that mounted a funded owner before this one left it waiting for a
     * home-ready whose listener `resetBootSignals` then dropped. A fresh module graph gives this row its own loader,
     * port and boot signals, whatever order the rows run in. */
    vi.resetModules();
    const [{ CloudRootBoundary: FreshBoundary }, { cloudPort: freshPort }, { reportBootStage: reportFreshStage }] =
      await Promise.all([
        import('#cloud/root-billing.js'),
        import('#cloud/cloud-port.js'),
        import('#lib/boot-signals.js'),
      ]);
    harness.mode = funded;
    harness.userId = 'a';
    const QueryProbe = (): undefined => {
      useQueryClient();
      return undefined;
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FreshBoundary>
          <QueryProbe />
        </FreshBoundary>
      </QueryClientProvider>,
    );
    const key = JSON.stringify(['http://localhost:4000', 'staging', 'a']);
    expect(freshPort.read(key)).toBeUndefined();
    act(() => {
      reportFreshStage('shell-mounted');
      reportFreshStage('home-ready');
    });
    await waitFor(() => {
      expect(freshPort.read(key)).toEqual({});
    });
  });

  it('should mount every provider in every mode, and bind no billing session unless funded (T-BA12, T-BA22)', () => {
    harness.userId = 'a';
    const { view } = mount();
    expect(view.container.textContent).toBe('shell');
    expect(seen.at(-1)).toEqual({ apiBaseUrl: undefined, environment: undefined, userId: undefined });
    setMode({ state: 'unfunded', basis: 'confirmed' });
    expect(seen.at(-1)).toEqual({ apiBaseUrl: undefined, environment: undefined, userId: undefined });
    setMode(funded);
    expect(seen.at(-1)).toEqual({
      apiBaseUrl: 'http://localhost:4000',
      environment: 'staging',
      userId: testUserId('a'),
      isOwnerVerified: true,
    });
    expect(view.container.textContent).toBe('shell');
  });

  it('should keep the session signed out with no owner, even when funded (T-BA22)', () => {
    harness.mode = funded;
    mount();
    expect(seen.at(-1)).toEqual({
      apiBaseUrl: 'http://localhost:4000',
      environment: 'staging',
      userId: undefined,
      isOwnerVerified: false,
    });
    expect(
      fundedIdentity({ apiBaseUrl: 'http://x', state: 'funded', environment: 'staging', ownerId: undefined }),
    ).toBeUndefined();
  });

  it('should keep the tree and the saved usage, drop billing queries and tell no window when the mode leaves funded (T-BA23, T-BA8)', async () => {
    harness.mode = funded;
    harness.userId = 'a';
    const { queryClient, posted } = mount();
    await waitFor(() => {
      expect(mounts.count).toBe(1);
    });
    queryClient.setQueryData(['billing', 'credits'], { balance: 'a' });
    harness.purgeSavedUsage.mockClear();
    posted.length = 0;

    setMode({ state: 'unknown', problem: 'unsupported' });
    expect(queryClient.getQueryData(['billing', 'credits'])).toBeUndefined();
    expect(harness.purgeSavedUsage).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
    expect(mounts.count).toBe(1);

    setMode(funded);
    expect(mounts.count).toBe(1);
  });

  it('should not remount on sign-out while not funded (D17 c)', async () => {
    harness.userId = 'a';
    const { view } = mount();
    await waitFor(() => {
      expect(mounts.count).toBe(1);
    });
    harness.userId = undefined;
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <Catch>
          <CloudRootBoundary>
            <Shell />
          </CloudRootBoundary>
        </Catch>
      </QueryClientProvider>,
    );
    expect(harness.purgeSavedUsage).not.toHaveBeenCalled();
  });

  /* W9 D1 (R1): an offline launch keeps the last-known owner, so an offline-induced "no owner" never purges or
   * remounts (D17). */
  describe('offline launch with a recorded owner (W9 R1, D17)', () => {
    const rerender = (view: ReturnType<typeof mount>['view']): void => {
      view.rerender(
        <QueryClientProvider client={new QueryClient()}>
          <Catch>
            <CloudRootBoundary>
              <Shell />
            </CloudRootBoundary>
          </Catch>
        </QueryClientProvider>,
      );
    };
    const keepsA = { environment: 'staging', ownerId: testUserId('a') };
    const launchOffline = async () => {
      writeIdentityRecord({ id: testUserId('a'), name: 'A', email: 'a@example.test' });
      harness.mode = funded;
      harness.offline = true;
      const mounted = mount();
      await waitFor(() => {
        expect(mounts.count).toBe(1);
      });
      return mounted;
    };

    it('should bind the recorded owner, keep its saved usage and tell no window to purge it', async () => {
      const { posted } = await launchOffline();
      // Bound, but as the last-known owner: the session has not confirmed it (the usage page reads it as saved).
      expect(seen.at(-1)).toEqual({
        apiBaseUrl: 'http://localhost:4000',
        environment: 'staging',
        userId: testUserId('a'),
        isOwnerVerified: false,
      });
      expect(
        harness.purgeSavedUsage.mock.calls.every(([keep]) => JSON.stringify(keep) === JSON.stringify(keepsA)),
      ).toBe(true);
      expect(harness.purgeSavedUsage).toHaveBeenCalledWith(keepsA);
      expect(harness.purgeSavedUsage).not.toHaveBeenCalledWith(undefined);
      expect(posted.every((message) => JSON.stringify(message) === JSON.stringify({ keep: keepsA }))).toBe(true);
    });

    it('should not remount, purge or tell a window when the network returns and the same owner verifies', async () => {
      const { posted, view } = await launchOffline();
      harness.purgeSavedUsage.mockClear();
      posted.length = 0;

      harness.offline = false;
      harness.userId = 'a';
      rerender(view);
      expect(seen.at(-1)).toEqual({
        apiBaseUrl: 'http://localhost:4000',
        environment: 'staging',
        userId: testUserId('a'),
        isOwnerVerified: true,
      });
      expect(mounts.count).toBe(1);
      expect(harness.purgeSavedUsage).not.toHaveBeenCalled();
      expect(posted).toEqual([]);
    });

    it('should purge and remount once another owner verifies (D17 a)', async () => {
      const { posted, view } = await launchOffline();
      harness.purgeSavedUsage.mockClear();
      posted.length = 0;

      harness.offline = false;
      harness.userId = 'b';
      rerender(view);
      await waitFor(() => {
        expect(mounts.count).toBe(2);
      });
      expect(harness.purgeSavedUsage).toHaveBeenCalledWith({
        environment: 'staging',
        ownerId: testUserId('b'),
      });
      expect(posted).toEqual([{ keep: { environment: 'staging', ownerId: testUserId('b') } }]);
    });
  });

  it('should purge every saved usage on sign-out with the Cloud chunk never loaded (T-BA20, I5)', () => {
    let purge: ((reason: 'logout' | 'owner_changed') => void) | undefined;
    const SignOut = (): undefined => {
      purge = useCloudFinancialPurge();
      return undefined;
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CloudRootBoundary>
          <SignOut />
        </CloudRootBoundary>
      </QueryClientProvider>,
    );
    harness.purgeSavedUsage.mockClear();
    purge?.('logout');
    expect(harness.purgeSavedUsage).toHaveBeenCalledWith(undefined);
  });
});
