// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchCloudProjectPreview, useCloudProjectPreview } from '#hooks/use-cloud-project-preview.js';
import { projectIdSchema } from '@taucad/project-core/project-id';

const projectOne = projectIdSchema.parse('proj_projone00000000000000');
const previewProject = projectIdSchema.parse('proj_project00000000000000');

const session = vi.hoisted(() => ({ id: 'account-one' as string | undefined }));
vi.mock('@taucad/revisions-ui/lib/revision-actor', () => ({
  useRevisionSessionUser: () => (session.id ? { id: session.id } : undefined),
}));
/* eslint-disable-next-line @typescript-eslint/naming-convention -- Runtime environment names. */
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'https://api.test/' } }));
const imageResponse = () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/webp' } });

beforeEach(() => {
  session.id = 'account-one';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => imageResponse()),
  );
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:saved-preview');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('cloud saved previews', () => {
  it('should fetch only the authenticated image and distinguish no preview from denied access', async () => {
    const fetcher = vi.mocked(fetch);
    fetcher.mockResolvedValueOnce(new Response(undefined, { status: 204 }));
    await expect(fetchCloudProjectPreview(projectOne, new AbortController().signal)).resolves.toBeUndefined();
    expect(fetcher.mock.calls[0]?.[0]).toBe(`https://api.test/v1/projects/${projectOne}/preview`);
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ credentials: 'include', cache: 'no-store' });
    fetcher.mockResolvedValueOnce(new Response(undefined, { status: 404 }));
    await expect(fetchCloudProjectPreview(projectOne, new AbortController().signal)).rejects.toThrow('404');
    fetcher.mockResolvedValueOnce(
      new Response(new Uint8Array(1_048_577), { headers: { 'content-type': 'image/webp' } }),
    );
    await expect(fetchCloudProjectPreview(projectOne, new AbortController().signal)).rejects.toThrow('too large');
  });

  it('should bound concurrent reads and abort queued work without issuing a request', async () => {
    const finish: Array<() => void> = [];
    vi.mocked(fetch).mockImplementation(
      async () =>
        new Promise<Response>((resolve) => {
          finish.push(() => {
            resolve(imageResponse());
          });
        }),
    );
    const controllers = Array.from({ length: 6 }, () => new AbortController());
    const requests = controllers.map(async (controller, index) =>
      fetchCloudProjectPreview(projectIdSchema.parse(`proj_${String(index).padStart(21, '0')}`), controller.signal),
    );
    const outcomes = Promise.allSettled(requests);
    expect(fetch).toHaveBeenCalledTimes(4);
    controllers[4]!.abort();
    for (const resolve of finish.splice(0)) {
      resolve();
    }
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(5);
    });
    for (const resolve of finish.splice(0)) {
      resolve();
    }
    const settled = await outcomes;
    expect(settled[4]?.status).toBe('rejected');
  });

  it('should expose retry progress and recover from a transient preview failure', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(fetch).mockResolvedValueOnce(new Response(undefined, { status: 503 }));
    const view = renderHook(() => useCloudProjectPreview(previewProject, true), { wrapper });
    await waitFor(() => {
      expect(view.result.current.isFailed).toBe(true);
    });
    expect(view.result.current.canRetry).toBe(true);
    let finish: ((response: Response) => void) | undefined;
    vi.mocked(fetch).mockImplementationOnce(
      async () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    let retry: Promise<unknown> | undefined;
    act(() => {
      retry = view.result.current.retry();
    });
    await waitFor(() => {
      expect(view.result.current.isLoading).toBe(true);
    });
    await act(async () => {
      finish?.(imageResponse());
      await retry;
    });
    await waitFor(() => {
      expect(view.result.current.url).toBe('blob:saved-preview');
    });
    expect(view.result.current.isFailed).toBe(false);
    view.unmount();
    client.clear();
  });

  it('should release image URLs and never retain the previous account image on account switch', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const view = renderHook(() => useCloudProjectPreview(previewProject, true), { wrapper });
    await waitFor(() => {
      expect(view.result.current.url).toBe('blob:saved-preview');
    });
    vi.mocked(fetch).mockResolvedValue(new Response(undefined, { status: 403 }));
    session.id = 'account-two';
    act(() => {
      view.rerender();
    });
    expect(view.result.current.url).toBeUndefined();
    await waitFor(() => {
      expect(view.result.current.isFailed).toBe(true);
      expect(view.result.current.canRetry).toBe(false);
    });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:saved-preview');
    view.unmount();
    client.clear();
  });

  /* P-g, D21 round 1: a settled answer stays settled through a refetch, so a card's icon does not blink on focus. */
  it('should keep a settled "no saved preview" answer while it is asked again', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(undefined, { status: 204 }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const view = renderHook(() => useCloudProjectPreview(previewProject, true), { wrapper });
    await waitFor(() => {
      expect(view.result.current.isSettled).toBe(true);
    });
    vi.mocked(fetch).mockImplementation(
      async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          /* Never answers, so the refetch stays in flight; like a real fetch it ends on abort, which frees its request slot for the next test. */
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The preview read was aborted.', 'AbortError'));
          });
        }),
    );
    act(() => {
      void view.result.current.retry();
    });
    await waitFor(() => {
      expect(view.result.current.isLoading).toBe(true);
    });
    expect(view.result.current.isSettled).toBe(true);
    view.unmount();
    client.clear();
  });
});
