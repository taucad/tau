import { Fragment, StrictMode, useEffect, useState } from 'react';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FinancialSessionProvider,
  FinancialSessionScope,
  useFinancialSession,
} from '#providers/financial-session-provider.js';
import type { FinancialSessionIdentity } from '#providers/financial-session-provider.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import type { UserId } from '@taucad/types/user-id';

const purgeSavedUsage = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('#db/billing-snapshot-database.js', () => ({ purgeSavedUsage }));

beforeEach(() => {
  purgeSavedUsage.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const wrap =
  (queryClient: QueryClient) =>
  ({ children }: { readonly children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <FinancialSessionProvider>{children}</FinancialSessionProvider>
    </QueryClientProvider>
  );

describe('FinancialSessionProvider', () => {
  it('aborts the old generation and removes only financial query and mutation state', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['billing', 'credits'], { balance: 'old' });
    queryClient.setQueryData(['editor', 'document'], { id: 'kept' });
    queryClient.getMutationCache().build(queryClient, { mutationKey: ['billing', 'topup'], mutationFn: async () => 1 });
    queryClient.getMutationCache().build(queryClient, { mutationKey: ['editor', 'save'], mutationFn: async () => 1 });
    const { result } = renderHook(() => useFinancialSession(), { wrapper: wrap(queryClient) });
    const before = result.current.capture();
    act(() => {
      result.current.purge('logout');
    });
    const after = result.current.capture();
    expect(before.signal.aborted).toBe(true);
    expect(before.isCurrent()).toBe(false);
    expect(after.generation).toBeGreaterThan(before.generation);
    expect(queryClient.getQueryData(['billing', 'credits'])).toBeUndefined();
    expect(queryClient.getQueryData(['editor', 'document'])).toEqual({ id: 'kept' });
    expect(queryClient.getMutationCache().find({ mutationKey: ['billing', 'topup'] })).toBeUndefined();
    expect(queryClient.getMutationCache().find({ mutationKey: ['editor', 'save'] })).toBeDefined();
  });

  it('keeps every generation distinct across A to B to A', () => {
    const queryClient = new QueryClient();
    const { result } = renderHook(() => useFinancialSession(), { wrapper: wrap(queryClient) });
    act(() => {
      result.current.bind({ apiBaseUrl: 'https://api', environment: 'development', ownerId: testUserId('a') });
    });
    const firstA = result.current.capture();
    act(() => {
      result.current.bind({ apiBaseUrl: 'https://api', environment: 'development', ownerId: testUserId('b') });
    });
    const ownerB = result.current.capture();
    act(() => {
      result.current.bind({ apiBaseUrl: 'https://api', environment: 'development', ownerId: testUserId('a') });
    });
    const secondA = result.current.capture();
    expect([firstA.generation, ownerB.generation, secondA.generation]).toEqual([1, 2, 3]);
    expect(firstA.isCurrent()).toBe(false);
    expect(ownerB.isCurrent()).toBe(false);
    expect(secondA.isCurrent()).toBe(true);
  });

  // ── Saved snapshot store ─────────────────────────────────────────────────
  it('clears this device saved usage on logout and account closure', () => {
    const { result } = renderHook(() => useFinancialSession(), { wrapper: wrap(new QueryClient()) });

    act(() => {
      result.current.purge('logout');
      result.current.purge('closure');
    });

    expect(purgeSavedUsage).toHaveBeenCalledTimes(2);
    expect(purgeSavedUsage).toHaveBeenNthCalledWith(1, undefined);
    expect(purgeSavedUsage).toHaveBeenNthCalledWith(2, undefined);
  });

  it('keeps only the newly bound owner saved usage on an account switch', () => {
    const { result } = renderHook(() => useFinancialSession(), { wrapper: wrap(new QueryClient()) });

    act(() => {
      result.current.bind({ apiBaseUrl: 'https://api', environment: 'development', ownerId: testUserId('a') });
      result.current.bind({ apiBaseUrl: 'https://api', environment: 'development', ownerId: testUserId('b') });
    });

    expect(purgeSavedUsage).toHaveBeenNthCalledWith(1, { environment: 'development', ownerId: testUserId('a') });
    expect(purgeSavedUsage).toHaveBeenNthCalledWith(2, { environment: 'development', ownerId: testUserId('b') });
  });

  it('applies a purge announced by another tab without announcing it again', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['billing', 'usage'], { balance: 'old' });
    render(
      <QueryClientProvider client={queryClient}>
        <FinancialSessionProvider>
          <FinancialSessionScope identity={undefined}>ready</FinancialSessionScope>
        </FinancialSessionProvider>
      </QueryClientProvider>,
    );
    const other = new BroadcastChannel('tau-financial-session-purge');
    const echoes: unknown[] = [];
    other.addEventListener('message', (event: MessageEvent) => {
      echoes.push(event.data);
    });

    other.postMessage({ keep: null });

    await waitFor(() => {
      expect(purgeSavedUsage).toHaveBeenCalledWith(undefined);
    });
    expect(queryClient.getQueryData(['billing', 'usage'])).toBeUndefined();
    expect(echoes).toEqual([]);
    other.close();
  });

  it('keeps the announced owner, and keeps nobody behind a closed fence when that owner is not a user id', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FinancialSessionProvider>
          <FinancialSessionScope identity={undefined}>ready</FinancialSessionScope>
        </FinancialSessionProvider>
      </QueryClientProvider>,
    );
    const other = new BroadcastChannel('tau-financial-session-purge');

    other.postMessage({ keep: { environment: 'development', ownerId: 'user-a' } });
    await waitFor(() => {
      expect(purgeSavedUsage).toHaveBeenLastCalledWith({ environment: 'development', ownerId: testUserId('user-a') });
    });
    other.postMessage({ keep: { environment: 'development', ownerId: 'a/b' } });
    await waitFor(() => {
      expect(purgeSavedUsage).toHaveBeenLastCalledWith('nobody');
    });
    other.close();
  });

  it('ignores a message that is not a purge announcement', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FinancialSessionProvider>ready</FinancialSessionProvider>
      </QueryClientProvider>,
    );
    const other = new BroadcastChannel('tau-financial-session-purge');

    other.postMessage({ keep: { ownerId: 42 } });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(purgeSavedUsage).not.toHaveBeenCalled();
    other.close();
  });
});

const owner = (ownerId: string): FinancialSessionIdentity => ({
  apiBaseUrl: 'https://api',
  environment: 'development',
  ownerId: testUserId(ownerId),
});

describe('FinancialSessionScope', () => {
  it('N1: keeps the children mounted when identity goes from none to an owner', () => {
    let mounts = 0;
    let unmounts = 0;
    const Marker = (): undefined => {
      useEffect(() => {
        mounts += 1;
        return () => {
          unmounts += 1;
        };
      }, []);
      return undefined;
    };
    const { rerender } = render(
      <FinancialSessionScope identity={undefined}>
        <Marker />
      </FinancialSessionScope>,
      { wrapper: wrap(new QueryClient()) },
    );

    rerender(
      <FinancialSessionScope identity={owner('a')}>
        <Marker />
      </FinancialSessionScope>,
    );

    expect({ mounts, unmounts }).toEqual({ mounts: 1, unmounts: 0 });
  });

  it('H7: keeps a child upgraded state and its single mount when identity goes from none to an owner', () => {
    let mounts = 0;
    let unmounts = 0;
    const seen: boolean[] = [];
    /** Stands in for the rich composer: it upgrades once after mount. */
    const Upgrading = (): undefined => {
      const [upgraded, setUpgraded] = useState(false);
      seen.push(upgraded);
      useEffect(() => {
        mounts += 1;
        // oxlint-disable-next-line react/set-state-in-effect -- the stand-in upgrades once after mount, as the composer does
        setUpgraded(true);
        return () => {
          unmounts += 1;
        };
      }, []);
      return undefined;
    };
    const { rerender } = render(
      <FinancialSessionScope identity={undefined}>
        <Upgrading />
      </FinancialSessionScope>,
      { wrapper: wrap(new QueryClient()) },
    );
    expect(seen.at(-1)).toBe(true);
    seen.length = 0;

    rerender(
      <FinancialSessionScope identity={owner('a')}>
        <Upgrading />
      </FinancialSessionScope>,
    );

    expect({ mounts, unmounts, seen: seen.every(Boolean) }).toEqual({ mounts: 1, unmounts: 0, seen: true });
  });

  it('still binds a first owner when identity goes from none to an owner: purges billing state and other accounts saved usage', () => {
    const queryClient = new QueryClient();
    let session: ReturnType<typeof useFinancialSession> | undefined;
    const Capture = (): undefined => {
      session = useFinancialSession();
      return undefined;
    };
    const tree = (identity: FinancialSessionIdentity | undefined): React.JSX.Element => (
      <FinancialSessionScope identity={identity}>
        <Capture />
      </FinancialSessionScope>
    );
    const { rerender } = render(tree(undefined), { wrapper: wrap(queryClient) });
    queryClient.setQueryData(['billing', 'credits'], { balance: 'device' });
    const before = session?.capture();
    purgeSavedUsage.mockClear();

    rerender(tree(owner('a')));

    expect(purgeSavedUsage).toHaveBeenCalledWith({ environment: 'development', ownerId: testUserId('a') });
    expect(queryClient.getQueryData(['billing', 'credits'])).toBeUndefined();
    expect(before?.isCurrent()).toBe(false);
  });

  it.each([
    { mode: 'plain', Wrapper: Fragment },
    { mode: 'StrictMode', Wrapper: StrictMode },
  ])(
    'fetches a first owner billing query once and stays on its live cache entry, $mode (pass-through relies on TanStack starting the fetch in its passive setOptions, after the layout bind purges; a double fetch fails this row)',
    async ({ Wrapper }) => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const fetched: string[] = [];
      /** A billing consumer keyed by owner, enabled only once an owner is known. */
      const Consumer = ({ ownerId }: { readonly ownerId: string | undefined }): React.ReactNode => {
        const { data } = useQuery({
          queryKey: ['billing', 'balance', ownerId],
          async queryFn() {
            fetched.push(ownerId ?? 'none');
            return { owner: ownerId };
          },
          enabled: ownerId !== undefined,
        });
        return data?.owner ?? 'empty';
      };
      const tree = (identity: FinancialSessionIdentity | undefined): React.JSX.Element => (
        <Wrapper>
          <FinancialSessionScope identity={identity}>
            <Consumer ownerId={identity?.ownerId} />
          </FinancialSessionScope>
        </Wrapper>
      );
      const { container, rerender } = render(tree(undefined), { wrapper: wrap(queryClient) });
      expect(container.textContent).toBe('empty');

      rerender(tree(owner('a')));
      await waitFor(() => {
        expect(container.textContent).toBe('a');
      });
      expect(fetched).toEqual(['a']);

      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ['billing'] });
      });
      expect(fetched).toEqual(['a', 'a']);
      expect(container.textContent).toBe('a');
    },
  );

  it('never renders a new identity with the previous owner billing state', () => {
    type Seen = {
      readonly identity: string | undefined;
      readonly cached: string | undefined;
      readonly held: string | undefined;
    };
    const seen: Seen[] = [];
    const balanceKey = ['billing', 'balance'] as const;
    /** Reads billing state two ways: the shared query cache and React state latched at mount. */
    const Probe = ({ identity }: { readonly identity: FinancialSessionIdentity | undefined }): undefined => {
      const cached = useQueryClient().getQueryData<{ owner: string }>(balanceKey)?.owner;
      const [held] = useState(() => identity?.ownerId);
      seen.push({ identity: identity?.ownerId, cached, held });
      return undefined;
    };
    const queryClient = new QueryClient();
    const tree = (identity: FinancialSessionIdentity | undefined): React.JSX.Element => (
      <FinancialSessionScope identity={identity}>
        <Probe identity={identity} />
      </FinancialSessionScope>
    );
    const { rerender } = render(tree(owner('a')), { wrapper: wrap(queryClient) });
    act(() => {
      queryClient.setQueryData(balanceKey, { owner: 'a' });
    });
    rerender(tree(owner('a')));
    expect(seen.at(-1)).toEqual({ identity: 'a', cached: 'a', held: 'a' });

    rerender(tree(owner('b')));
    expect(seen.at(-1)).toEqual({ identity: 'b', cached: undefined, held: 'b' });
    act(() => {
      queryClient.setQueryData(balanceKey, { owner: 'b' });
    });
    rerender(tree(owner('b')));
    rerender(tree(undefined));

    const stale = seen.filter(
      (row) =>
        (row.cached !== undefined && row.cached !== row.identity) ||
        (row.held !== undefined && row.held !== row.identity),
    );
    expect(stale).toEqual([]);
    expect(seen.at(-1)).toEqual({ identity: undefined, cached: undefined, held: undefined });
  });

  describe('D17: three causes (adaptive app deployment mode)', () => {
    /** Counts mounts of the subtree, so a remount shows. */
    const mounts = { count: 0 };
    const Counted = (): undefined => {
      useEffect(() => {
        mounts.count += 1;
      }, []);
      return undefined;
    };
    const tree = (identity: FinancialSessionIdentity | undefined, ownerId: UserId | undefined): React.JSX.Element => (
      <FinancialSessionScope identity={identity} ownerId={ownerId}>
        <Counted />
      </FinancialSessionScope>
    );
    const setup = (identity: FinancialSessionIdentity | undefined, ownerId: UserId | undefined) => {
      mounts.count = 0;
      const queryClient = new QueryClient();
      const posted: unknown[] = [];
      vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation((message: unknown) => {
        posted.push(message);
      });
      const view = render(tree(identity, ownerId), { wrapper: wrap(queryClient) });
      queryClient.setQueryData(['billing', 'credits'], { balance: 'x' });
      purgeSavedUsage.mockClear();
      posted.length = 0;
      return { queryClient, posted, rerender: view.rerender };
    };

    it('(b) keeps the tree and saved usage, drops billing queries and tells no tab when the mode leaves funded', async () => {
      const { queryClient, posted, rerender } = setup(owner('a'), testUserId('a'));
      await waitFor(() => {
        expect(mounts.count).toBe(1);
      });
      rerender(tree(undefined, testUserId('a')));
      expect(queryClient.getQueryData(['billing', 'credits'])).toBeUndefined();
      expect(purgeSavedUsage).not.toHaveBeenCalled();
      expect(posted).toEqual([]);
      expect(mounts.count).toBe(1);
    });

    it('(b) keeps the tree when the same owner moves to another billing environment', async () => {
      const { posted, rerender } = setup(owner('a'), testUserId('a'));
      await waitFor(() => {
        expect(mounts.count).toBe(1);
      });
      rerender(tree({ ...owner('a'), environment: 'staging' }, testUserId('a')));
      expect(purgeSavedUsage).not.toHaveBeenCalled();
      expect(posted).toEqual([]);
      expect(mounts.count).toBe(1);
    });

    it('(a) remounts, purges and tells other tabs when a bound owner signs out, as today', async () => {
      const { posted, rerender } = setup(owner('a'), testUserId('a'));
      await waitFor(() => {
        expect(mounts.count).toBe(1);
      });
      rerender(tree(undefined, undefined));
      await waitFor(() => {
        expect(mounts.count).toBe(2);
      });
      expect(purgeSavedUsage).toHaveBeenCalledWith(undefined);
      expect(posted).toEqual([{ keep: null }]);
    });

    it('(c) neither remounts nor purges when the owner changes while no identity is bound', async () => {
      const { posted, rerender } = setup(undefined, testUserId('a'));
      await waitFor(() => {
        expect(mounts.count).toBe(1);
      });
      rerender(tree(undefined, testUserId('b')));
      rerender(tree(undefined, undefined));
      expect(purgeSavedUsage).not.toHaveBeenCalled();
      expect(posted).toEqual([]);
      expect(mounts.count).toBe(1);
    });

    it('keeps the pinned cloud rule: with no owner prop, an account switch remounts and purges', async () => {
      mounts.count = 0;
      const queryClient = new QueryClient();
      const cloudTree = (identity: FinancialSessionIdentity | undefined): React.JSX.Element => (
        <FinancialSessionScope identity={identity}>
          <Counted />
        </FinancialSessionScope>
      );
      const { rerender } = render(cloudTree(owner('a')), { wrapper: wrap(queryClient) });
      purgeSavedUsage.mockClear();
      rerender(cloudTree(owner('b')));
      await waitFor(() => {
        expect(mounts.count).toBe(2);
      });
      expect(purgeSavedUsage).toHaveBeenCalledWith({ environment: 'development', ownerId: testUserId('b') });
    });
  });
});
