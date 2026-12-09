// @vitest-environment jsdom
/**
 * A project-id address keeps the copy it opened (project identity W8, OQ23, re-review N1). The canonical correction is a
 * `replaceState`, so the router keeps the `proj_` segment; a listing in which another copy became more recent must not
 * re-resolve that segment to the other copy mid-session, and the address bar keeps showing the open copy.
 */
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCanonicalProjectUrlCorrection, useProjectIdBySlugs } from '#hooks/use-project-slug-route.js';

const projectId = 'proj_twinshaft000000000000';
const firstKey = 'wc_firstcopy000000000000';
const secondKey = 'wc_secondcopy00000000000';

const listing = vi.hoisted(() => ({ firstActivity: 9, secondActivity: 1, secondDeleted: false, firstListed: true }));

vi.mock('#hooks/use-projects.js', () => ({
  useProjects: () => ({
    projects: [
      ...(listing.firstListed
        ? [
            {
              id: firstKey,
              projectId,
              locator: { backend: 'opfs', storageRootKey: 'opfs:tau', relativeDirectory: '/twin-shaft' },
              slugs: { workspaceSlug: 'home', projectSlug: 'twin-shaft' },
              lastActivityAt: listing.firstActivity,
            },
          ]
        : []),
      {
        id: secondKey,
        projectId,
        locator: { backend: 'opfs', storageRootKey: 'opfs:tau', relativeDirectory: '/twin-shaft-2' },
        slugs: { workspaceSlug: 'home', projectSlug: 'twin-shaft-2' },
        lastActivityAt: listing.secondActivity,
        ...(listing.secondDeleted ? { deletedAt: 1 } : {}),
      },
    ],
    isLoading: false,
  }),
}));

const showPath = (path: string): void => {
  globalThis.history.replaceState(null, '', path);
};

const renderRoute = () => {
  const from = `/w/home/${projectId}`;
  showPath(from);
  return renderHook(() => {
    const resolution = useProjectIdBySlugs('home', projectId);
    const opened = resolution.status === 'resolved' ? resolution.value : undefined;
    useCanonicalProjectUrlCorrection(opened, '', from);
    return opened;
  });
};

afterEach(() => {
  listing.firstActivity = 9;
  listing.secondActivity = 1;
  listing.secondDeleted = false;
  listing.firstListed = true;
  showPath('/');
});

describe('a project-id address after the copy it opened', () => {
  it('should stay on the first copy when another copy becomes more recent, with the address bar on it', () => {
    const { result, rerender } = renderRoute();
    expect(result.current).toBe(firstKey);
    expect(globalThis.location.pathname).toBe('/w/home/twin-shaft');

    listing.secondActivity = 20;
    rerender();

    expect(result.current).toBe(firstKey);
    expect(globalThis.location.pathname).toBe('/w/home/twin-shaft');
  });

  it('should follow the open table again once the copy it opened is no longer among the matches', () => {
    const { result, rerender } = renderRoute();
    expect(result.current).toBe(firstKey);

    listing.firstListed = false;
    rerender();

    expect(result.current).toBe(secondKey);
  });
});
