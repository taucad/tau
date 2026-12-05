// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { ProjectPaneRouteIntent } from '#routes/w.$workspace.$project/project-pane-route-intent.js';
const { openPanel, flag } = vi.hoisted(() => ({
  openPanel: vi.fn(),
  flag: { enabled: true },
}));
vi.mock('#flags/use-feature.js', () => ({ useFeature: () => flag.enabled }));
beforeEach(() => {
  flag.enabled = true;
  openPanel.mockClear();
});
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useProjectWorkspace: () => ({ openPanel }),
}));
function Location(): React.JSX.Element {
  return <output>{useLocation().search}</output>;
}
it('opens a closed Print pane and retains the exact machine/job intent', async () => {
  render(
    <MemoryRouter
      initialEntries={['/w/home/tray?workbench=print&machineHost=host&machine=mill&job=request&chat=chat-1']}
    >
      <ProjectPaneRouteIntent />
      <Location />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(openPanel).toHaveBeenCalledExactlyOnceWith('print', 'route');
  });
  expect(screen.getByRole('status')).toHaveTextContent('?machineHost=host&machine=mill&job=request&chat=chat-1');
});

it('does not reopen Print from a saved URL when machines are disabled', () => {
  flag.enabled = false;
  render(
    <MemoryRouter initialEntries={['/w/home/tray?workbench=print&machine=mill']}>
      <ProjectPaneRouteIntent />
    </MemoryRouter>,
  );
  expect(openPanel).not.toHaveBeenCalled();
});

it('opens History from the sidebar link and consumes the parameter', async () => {
  render(
    <MemoryRouter initialEntries={['/w/home/tray?chat=chat-1&workbench=revisions']}>
      <ProjectPaneRouteIntent />
      <Location />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(openPanel).toHaveBeenCalledExactlyOnceWith('revisions', 'route');
  });
  expect(screen.getByRole('status')).toHaveTextContent('?chat=chat-1');
});

it('opens History even when machines are disabled', async () => {
  flag.enabled = false;
  render(
    <MemoryRouter initialEntries={['/w/home/tray?workbench=revisions']}>
      <ProjectPaneRouteIntent />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(openPanel).toHaveBeenCalledExactlyOnceWith('revisions', 'route');
  });
});
