import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { generateProjectId, generateWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { publishCloudProjectPreview, usePublishCloudProjectPreview } from '#hooks/use-publish-cloud-project-preview.js';
import { userIdSchema } from '@taucad/project-core/user-id';

// This test exercises the producer boundary: the app's session user, thumbnail and API base arrive as inputs.
const apiBaseUrl = (): string => 'https://api.test/';
const readyThumbnail = (url?: string) => ({ url, status: 'ready' }) as const;
const project = projectIdSchema.parse('proj_PrevwPrevwPrevwPrevwP');
const otherProject = projectIdSchema.parse('proj_OthrPOthrPOthrPOthrP0');
/* The hook's saved-preview set lives for the module, so the backfill test uses an id no other test uses. */
const project2012 = projectIdSchema.parse('proj_Issue2012Issue2012Is0');
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('saved catalog preview producer', () => {
  it('should upload the thumbnail byte for byte, with no canvas and no re-encode', async () => {
    const fetcher = vi.fn(async (input: Parameters<typeof fetch>[0]) =>
      input === 'blob:local-thumbnail' ? new Response(new Uint8Array([1, 2, 3])) : new Response(new Uint8Array([1])),
    );
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal('OffscreenCanvas', undefined);
    vi.stubGlobal('createImageBitmap', undefined);
    await publishCloudProjectPreview({
      apiBaseUrl,
      projectId: project,
      source: 'blob:local-thumbnail',
      createOnly: true,
      signal: new AbortController().signal,
    });
    expect(fetcher).toHaveBeenLastCalledWith(
      `https://api.test/v1/projects/${project}/preview`,
      expect.objectContaining({
        headers: { 'Content-Type': 'application/json', 'If-None-Match': '*' },
        method: 'PUT',
        credentials: 'include',
        body: JSON.stringify({ image: 'AQID' }),
      }),
    );
  });

  it('should hold a verified fresh capture until authored sync settles, then replace the old saved preview', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response());
    vi.stubGlobal('fetch', fetcher);
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const { result, rerender, unmount } = renderHook(
      ({ enabled }) =>
        usePublishCloudProjectPreview({
          projectId: project,
          enabled,
          captureEnabled: true,
          userId: userIdSchema.parse('owner'),
          thumbnail: readyThumbnail(),
          apiBaseUrl,
        }),
      {
        initialProps: { enabled: false },
        wrapper: ({ children }) => createElement(QueryClientProvider, { client }, children),
      },
    );
    act(() => {
      result.current(new Uint8Array([1]));
    });
    expect(fetcher).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => {
      expect(fetcher).toHaveBeenCalledOnce();
    });
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(fetcher.mock.calls[0]?.[1]?.headers).not.toHaveProperty('If-None-Match');
    unmount();
    client.clear();
  });

  const owner = userIdSchema.parse('owner');
  it.each(['account', 'project', 'disconnect'] as const)(
    'should discard a pending capture after its %s scope changes',
    async (change) => {
      const fetcher = vi.fn<typeof fetch>(async () => new Response());
      vi.stubGlobal('fetch', fetcher);
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const { result, rerender, unmount } = renderHook((props) => usePublishCloudProjectPreview(props), {
        initialProps: {
          projectId: project,
          enabled: false,
          captureEnabled: true,
          userId: owner,
          thumbnail: readyThumbnail(),
          apiBaseUrl,
        },
        wrapper: ({ children }) => createElement(QueryClientProvider, { client }, children),
      });
      act(() => {
        result.current(new Uint8Array([1]));
      });
      const userId = change === 'account' ? userIdSchema.parse('other') : owner;
      const projectId = change === 'project' ? otherProject : project;
      const scope = { projectId, userId, thumbnail: readyThumbnail(), apiBaseUrl };
      rerender({ ...scope, enabled: false, captureEnabled: change !== 'disconnect' });
      await act(async () => {
        rerender({ ...scope, enabled: true, captureEnabled: true });
      });
      expect(fetcher).not.toHaveBeenCalled();
      unmount();
      client.clear();
    },
  );

  it('should backfill a project the server already holds a preview for once per session, not on every open', async () => {
    // Tau #2012: each open re-sent the create-only backfill and the API answered 412 every time.
    const scope = {
      userId: userIdSchema.parse('owner-2012'),
      thumbnail: readyThumbnail('blob:local-thumbnail'),
      apiBaseUrl,
    };
    const urlOf = (input: Parameters<typeof fetch>[0]): string =>
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const fetcher = vi.fn<typeof fetch>(async (input) =>
      urlOf(input).startsWith('blob:') ? new Response(new Uint8Array([1])) : new Response(null, { status: 412 }),
    );
    vi.stubGlobal('fetch', fetcher);
    const uploads = (): number => fetcher.mock.calls.filter(([input]) => urlOf(input).startsWith('https:')).length;
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
    const first = renderHook(() => usePublishCloudProjectPreview({ ...scope, projectId: project2012, enabled: true }), {
      wrapper,
    });
    await waitFor(() => {
      expect(uploads()).toBe(1);
    });
    await waitFor(() => {
      expect(client.isMutating()).toBe(0);
    });
    first.unmount();
    const second = renderHook(
      () => usePublishCloudProjectPreview({ ...scope, projectId: project2012, enabled: true }),
      {
        wrapper,
      },
    );
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });
    expect(uploads()).toBe(1);
    second.unmount();
    client.clear();
  });

  it("should save a working copy's preview under its cloud project, and send nothing before that is known", async () => {
    // Route-key cloud identity S7: the open copy's route key named the preview, and the API answered 404.
    const copy = { routeKey: generateWorkingCopyId(), projectId: generateProjectId() };
    const unresolved: { projectId: ProjectId | undefined } = { projectId: undefined };
    const fetcher = vi.fn<typeof fetch>(async () => new Response());
    vi.stubGlobal('fetch', fetcher);
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const { result, rerender, unmount } = renderHook(
      ({ projectId }) =>
        usePublishCloudProjectPreview({
          projectId,
          enabled: true,
          backfill: false,
          userId: userIdSchema.parse('owner-s7'),
          thumbnail: readyThumbnail(),
          apiBaseUrl,
        }),
      {
        initialProps: unresolved,
        wrapper: ({ children }) => createElement(QueryClientProvider, { client }, children),
      },
    );
    act(() => {
      result.current(new Uint8Array([1]));
    });
    expect(fetcher).not.toHaveBeenCalled();
    rerender({ projectId: copy.projectId });
    act(() => {
      result.current(new Uint8Array([1]));
    });
    await waitFor(() => {
      expect(fetcher).toHaveBeenCalledOnce();
    });
    const [url] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe(`https://api.test/v1/projects/${copy.projectId}/preview`);
    expect(url).not.toContain(copy.routeKey);
    unmount();
    client.clear();
  });

  it('should refuse a thumbnail over the API ceiling without uploading it', async () => {
    const fetcher = vi.fn(async () => new Response(new Uint8Array([1])));
    vi.stubGlobal('fetch', fetcher);
    await expect(
      publishCloudProjectPreview({
        apiBaseUrl,
        projectId: project,
        source: new Uint8Array(1_048_577),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('transfer limit');
    expect(fetcher).not.toHaveBeenCalled();
  });
});
