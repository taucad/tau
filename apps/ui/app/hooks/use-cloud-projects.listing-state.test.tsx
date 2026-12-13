// @vitest-environment jsdom
/**
 * H6, the state part (app state orchestration plan § 4 A13): the library reports the Tau Cloud listing as one of
 * three states, `fetching | ready | failed`, and Home's cloud line reads that state rather than two flags.
 *
 * `failed` is a listing react-query reports as errored; `fetching` is otherwise a request in flight (a retry of a listing
 * that never answered included, as react-query clears its error when that retry starts); `ready` is every other case,
 * including a listing not asked yet. These are the cases, in the order, that the cloud line draws today.
 */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setRevisionSessionUser } from '@taucad/revisions-ui/lib/revision-actor';
import { useCloudProjects } from '#hooks/use-cloud-projects.js';

// eslint-disable-next-line @typescript-eslint/naming-convention -- Deployment environment keys.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'https://api.test' } }));

const fetchMock = vi.fn<typeof fetch>();
const safeMode = vi.hoisted(() => ({ on: false }));
vi.mock('#hooks/use-runtime-safe-mode.js', () => ({ useRuntimeSafeMode: () => safeMode.on }));

let client: QueryClient;
const createWrapper = () => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: PropsWithChildren): React.JSX.Element {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return Wrapper;
};

/** The listing state the hook reports. */
const cloudOf = (result: { readonly current: ReturnType<typeof useCloudProjects> }): string => result.current.cloud;

beforeEach(() => {
  safeMode.on = false;
  localStorage.clear();
  setRevisionSessionUser(undefined);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('H6: the cloud listing state', () => {
  /* W9 R5 (operator ruling): safe mode makes no Tau Cloud read, the deletion recovery and a person's Retry included. */
  it('reports safe-mode and never reads Tau Cloud in safe mode, a Retry included', async () => {
    safeMode.on = true;
    setRevisionSessionUser({ id: 'user-1', name: 'One' } as Parameters<typeof setRevisionSessionUser>[0]);
    localStorage.setItem(
      'tau:cloud-project-deletions:user-1',
      JSON.stringify([{ id: 'proj_p10000000000000000000', name: 'P', state: 'checking' }]),
    );
    const { result } = renderHook(() => useCloudProjects(), { wrapper: createWrapper() });

    expect(cloudOf(result)).toBe('safe-mode');
    await act(async () => {
      await result.current.retry();
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cloudOf(result)).toBe('safe-mode');
  });

  it('H6: reports fetching while the listing request is in flight, then ready once it answers', async () => {
    const response = Promise.withResolvers<Response>();
    fetchMock.mockImplementation(async () => response.promise);
    const { result } = renderHook(() => useCloudProjects(), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(cloudOf(result)).toBe('fetching');
    });

    await act(async () => {
      response.resolve(Response.json([]));
      await response.promise;
    });
    await waitFor(() => {
      expect(cloudOf(result)).toBe('ready');
    });
  });

  it('H6: reports failed when the listing request fails, and fetching while its retry is in flight', async () => {
    /* A status the listing does not ask again for on its own, so the failure is reported at once. */
    fetchMock.mockImplementation(async () => new Response(undefined, { status: 400 }));
    const { result } = renderHook(() => useCloudProjects(), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(cloudOf(result)).toBe('failed');
    });

    const retried = Promise.withResolvers<Response>();
    fetchMock.mockImplementation(async () => retried.promise);
    act(() => {
      void result.current.retry();
    });
    await waitFor(() => {
      expect(cloudOf(result)).toBe('fetching');
    });

    await act(async () => {
      retried.resolve(Response.json([]));
      await retried.promise;
    });
    await waitFor(() => {
      expect(cloudOf(result)).toBe('ready');
    });
  });

  it('H6: reports ready for a listing that is not asked', () => {
    fetchMock.mockImplementation(async () => Response.json([]));
    const { result } = renderHook(() => useCloudProjects({ enabled: false }), { wrapper: createWrapper() });

    expect(cloudOf(result)).toBe('ready');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  /* D21 round 1: a 5xx from Tau Cloud is often transient (a deploy), so the listing asks again on its own. */
  it('H6: asks again on its own when Tau Cloud answers 503, and settles when it recovers', async () => {
    fetchMock.mockResolvedValueOnce(new Response(undefined, { status: 503 }));
    fetchMock.mockResolvedValue(Response.json([]));
    const { result } = renderHook(() => useCloudProjects(), { wrapper: createWrapper() });
    await waitFor(
      () => {
        expect(cloudOf(result)).toBe('ready');
        expect(result.current.isSettled).toBe(true);
      },
      { timeout: 4000 },
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  /* K-c: a person's Retry is one request, even when Tau Cloud answers it with a 5xx again. */
  it('H6: asks once for a Retry, whatever Tau Cloud answers', async () => {
    fetchMock.mockResolvedValue(new Response(undefined, { status: 400 }));
    const { result } = renderHook(() => useCloudProjects(), { wrapper: createWrapper() });
    await waitFor(() => {
      expect(cloudOf(result)).toBe('failed');
    });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(new Response(undefined, { status: 503 }));
    act(() => {
      void result.current.retry();
    });
    await waitFor(() => {
      expect(cloudOf(result)).toBe('failed');
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 1500);
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  /* D21 round 2 (guard): a person's Retry is one request, and later refreshes keep the listing's own retries. */
  it("H6: still asks again on its own for a later refresh after a person's Retry", async () => {
    fetchMock.mockResolvedValue(new Response(undefined, { status: 400 }));
    const { result } = renderHook(() => useCloudProjects(), { wrapper: createWrapper() });
    await waitFor(() => {
      expect(cloudOf(result)).toBe('failed');
    });
    fetchMock.mockResolvedValue(Response.json([]));
    await act(async () => {
      await result.current.retry();
    });
    await waitFor(() => {
      expect(result.current.isSettled).toBe(true);
    });
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(new Response(undefined, { status: 503 }));
    fetchMock.mockResolvedValue(Response.json([]));
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(
      () => {
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(cloudOf(result)).toBe('ready');
      },
      { timeout: 4000 },
    );
  });

  /* D21 round 2: Retry beside the slow words asks again even while the first request hangs. */
  it('H6: asks again for a Retry while the first listing request hangs', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Promise<Response>(() => {
          /* Never answers. */
        }),
    );
    const { result } = renderHook(() => useCloudProjects(), { wrapper: createWrapper() });
    await waitFor(() => {
      expect(cloudOf(result)).toBe('fetching');
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    act(() => {
      void result.current.retry();
    });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    expect(cloudOf(result)).toBe('fetching');
  });
});
