import { Profiler, useSyncExternalStore } from 'react';
import { act, render, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { RevisionStatusProjection } from '@taucad/revisions';

/*
 * The open's failure readers on the first view's path read the projection by facet (U2): a frame that changes another
 * field leaves them as they were. The projection is a store both hooks subscribe to, as the revision client is.
 */
const frames = vi.hoisted(() => {
  let value: unknown;
  const listeners = new Set<() => void>();
  return {
    get: (): unknown => value,
    set: (next: unknown): void => {
      value = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});
vi.mock('#hooks/use-revision-status.js', () => {
  const current = (): RevisionStatusProjection | undefined => frames.get() as RevisionStatusProjection | undefined;
  return {
    useRevisionStatus: () => useSyncExternalStore(frames.subscribe, current),
    useRevisionStatusFacet: <Facet,>(select: (status: RevisionStatusProjection | undefined) => Facet): Facet =>
      useSyncExternalStore(frames.subscribe, () => select(current())),
    useRevisionClient: () => undefined,
    useRevisionCommands: () => ({ connectRemote: async () => undefined, syncNow: () => undefined }),
  };
});

const { useViewerWaitFailure } = await import('#routes/w.$workspace.$project/viewer-wait-status.js');
const { ProjectFilesAction } = await import('#routes/w.$workspace.$project/project-sync-placeholder.js');

/* The client shares unchanged facets between frames, so the facets are one value across these frames. */
const remote = { kind: 'tau', phase: 'failed', reason: 'offline' };
const sync = { state: 'failed', reason: 'offline' };
const failed = (headRevisionId: string) => ({ headRevisionId, remote, sync });

describe('the open failure readers (U2)', () => {
  it('should not render the viewer stage failure again for a frame that leaves its words as they were', () => {
    frames.set(failed('revision-1'));
    let renders = 0;
    const { result, unmount } = renderHook(() => {
      renders += 1;
      return useViewerWaitFailure('failed');
    });
    const settled = renders;

    act(() => {
      frames.set(failed('revision-2'));
    });

    expect(result.current).toMatchObject({ kind: 'failed' });
    expect(renders).toBe(settled);
    unmount();
  });

  it('should not render the open failure action again for a frame that leaves its choice as it was', () => {
    frames.set(failed('revision-1'));
    let commits = 0;
    const { unmount } = render(
      <MemoryRouter>
        <Profiler
          id='action'
          onRender={() => {
            commits += 1;
          }}
        >
          <ProjectFilesAction state='failed' />
        </Profiler>
      </MemoryRouter>,
    );
    const settled = commits;

    act(() => {
      frames.set(failed('revision-2'));
    });

    expect(commits).toBe(settled);
    unmount();
  });
});
