import { act, render, screen } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { isProjectPath, useWorkspaceFrameState } from '#components/layout/use-workspace-frame-state.js';
import { useProjectOpenStart } from '#hooks/use-project-open-mark.js';
import { createOpenWaitRecord, openWaitContext } from '#hooks/use-wait-start.js';

/*
 * F11 (A15b2): the shell draws the workspace frame from the router's own state, so a click on a project draws it
 * before React Router's transition commits the route. `pending` is that gap: the router is at (or loading) a project
 * while the committed route is still the page being left.
 */

function Probe(): React.JSX.Element {
  const { drawn, pending, pathname } = useWorkspaceFrameState();
  return <output data-testid='frame-state'>{`${String(drawn)} ${String(pending)} ${pathname}`}</output>;
}

/* The frame's own open start for a destination: the route's commit, later than the click. */
const frame = { startedAt: 5000, isRevealed: false, record: createOpenWaitRecord() } as const;

const readState = (): string => screen.getByTestId('frame-state').textContent;

describe('isProjectPath', () => {
  it('matches the project route and nothing else under /w/', () => {
    expect(isProjectPath('/w/home/gearbox')).toBe(true);
    expect(isProjectPath('/w/home/gearbox/')).toBe(true);
    expect(isProjectPath('/')).toBe(false);
    expect(isProjectPath('/w/home/gearbox/preview')).toBe(false);
    expect(isProjectPath('/w/home/gearbox.data')).toBe(false);
    expect(isProjectPath('/w/home')).toBe(false);
    /* React Router matches paths case-insensitively. */
    expect(isProjectPath('/W/home/gearbox')).toBe(true);
  });
});

describe('useWorkspaceFrameState', () => {
  it('draws the frame on a committed project route, not ahead of it', () => {
    render(
      <MemoryRouter initialEntries={['/w/home/gearbox']}>
        <Probe />
      </MemoryRouter>,
    );

    expect(readState()).toBe('true false /w/home/gearbox');
  });

  it('draws nothing off a project route', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Probe />
      </MemoryRouter>,
    );

    expect(readState()).toBe('false false /');
  });

  it('draws the frame ahead of the route while the router loads a project, and settles once it commits', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<unknown>((resolve) => {
      release = () => {
        resolve(null);
      };
    });
    const router = createMemoryRouter(
      [
        { path: '/', element: <Probe /> },
        { path: '/w/:workspace/:project', element: <Probe />, loader: async () => held },
      ],
      { initialEntries: ['/'] },
    );
    render(<RouterProvider router={router} />);
    expect(readState()).toBe('false false /');

    await act(async () => {
      void router.navigate('/w/home/gearbox');
      await Promise.resolve();
    });
    expect(router.state.navigation.state).toBe('loading');
    /* The router has not pushed the URL yet: the frame is drawn for the destination it reports. */
    expect(router.state.location.pathname).toBe('/');
    expect(readState()).toBe('true true /w/home/gearbox');

    await act(async () => {
      release();
      await held;
    });
    expect(router.state.location.pathname).toBe('/w/home/gearbox');
    expect(readState()).toBe('true false /w/home/gearbox');
  });

  it('keeps the frame drawn while leaving a project, until the next route commits', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<unknown>((resolve) => {
      release = () => {
        resolve(null);
      };
    });
    const router = createMemoryRouter(
      [
        { path: '/', element: <Probe />, loader: async () => held },
        { path: '/w/:workspace/:project', element: <Probe /> },
      ],
      { initialEntries: ['/w/home/gearbox'], hydrationData: { loaderData: {} } },
    );
    render(<RouterProvider router={router} />);
    expect(readState()).toBe('true false /w/home/gearbox');

    await act(async () => {
      void router.navigate('/');
      await Promise.resolve();
    });
    expect(readState()).toBe('true false /w/home/gearbox');

    await act(async () => {
      release();
      await held;
    });
    expect(readState()).toBe('false false /');
  });

  /* STO-25 E0: a project open reached by a client navigation counts from the router's start, not the route's commit. */
  it('starts a project open reached by a client navigation when the router starts it', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(4200);
    let release: () => void = () => undefined;
    const held = new Promise<unknown>((resolve) => {
      release = () => {
        resolve(null);
      };
    });
    function OpenStart(): React.JSX.Element {
      return <output data-testid='open-start'>{String(useProjectOpenStart())}</output>;
    }
    const router = createMemoryRouter(
      [
        {
          id: 'project',
          path: '/w/:workspace/:project',
          element: (
            <openWaitContext.Provider value={frame}>
              <Probe />
              <OpenStart />
            </openWaitContext.Provider>
          ),
          loader: async ({ params }) => (params['project'] === 'b' ? held : null),
        },
      ],
      { initialEntries: ['/w/home/a'], hydrationData: { loaderData: { project: null } } },
    );
    render(<RouterProvider router={router} />);
    expect(screen.getByTestId('open-start').textContent).toBe('5000');

    await act(async () => {
      void router.navigate('/w/home/b');
      await Promise.resolve();
    });
    now.mockReturnValue(4900);
    await act(async () => {
      release();
      await held;
    });
    expect(router.state.location.pathname).toBe('/w/home/b');
    expect(screen.getByTestId('open-start').textContent).toBe('4200');
    now.mockRestore();
  });
});
