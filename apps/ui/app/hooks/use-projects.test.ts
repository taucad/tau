import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const page = vi.hoisted(() => ({ served: false }));
const listing = vi.hoisted(() => ({
  projects: [
    { id: 'proj_home', locator: { backend: 'indexeddb', storageRootKey: 'home', relativeDirectory: 'cube' } },
    {
      id: 'proj_lamp',
      locator: { backend: 'node', storageRootKey: 'node:/srv/parts', relativeDirectory: 'lamp', path: '/srv/parts' },
    },
  ],
  conflicts: [
    { status: 'adoption-required', locator: { backend: 'opfs', storageRootKey: 'home', relativeDirectory: 'old' } },
  ],
}));

vi.mock('@taucad/project-library/hooks/use-projects', () => ({ useProjects: () => listing }));
vi.mock('#hooks/use-project-manager.js', () => ({ useProjectManager: () => ({}) }));
vi.mock('#hooks/chat-session-store-provider.js', () => ({ useChatSessionStore: () => ({}) }));
vi.mock('#workbench-records/view-exceptions.js', () => ({ viewExceptions: {} }));
/* The daemon's marker cookie, as `isServedPage` reads it. */
vi.mock('@taucad/files-ui/filesystem/node-host', () => ({ isServedPage: () => page.served }));

const { useProjects } = await import('#hooks/use-projects.js');

describe('useProjects on a page tau serve served (served-folder ruling Q1)', () => {
  afterEach(() => {
    page.served = false;
  });

  it('should list every project on any other page', () => {
    const { result } = renderHook(() => useProjects());

    expect(result.current.projects.map((project) => project.id)).toStrictEqual(['proj_home', 'proj_lamp']);
    expect(result.current.conflicts).toHaveLength(1);
  });

  it('should list only the served folder’s project, and none of this origin’s browser storage', () => {
    page.served = true;
    const { result } = renderHook(() => useProjects());

    expect(result.current.projects.map((project) => project.id)).toStrictEqual(['proj_lamp']);
    expect(result.current.conflicts).toStrictEqual([]);
  });

  it('should keep the filtered list across renders while the listing is unchanged', () => {
    page.served = true;
    const { result, rerender } = renderHook(() => useProjects());
    const first = result.current.projects;
    rerender();

    expect(result.current.projects).toBe(first);
  });
});
