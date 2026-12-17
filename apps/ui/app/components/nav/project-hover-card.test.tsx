import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type * as SidebarStatusModule from '#hooks/use-sidebar-status.js';
import type { ProjectHoverCardProject } from '#components/nav/project-hover-card.js';

vi.mock('#hooks/use-project-thumbnail.js', () => ({
  useProjectThumbnail: () => ({ url: 'blob:thumbnail', status: 'ready', error: undefined, refresh: vi.fn() }),
}));
vi.mock('#hooks/use-chat-records.js', () => ({
  useChatRecords: () => ({
    chats: [{ id: 'chat_1' }, { id: 'chat_2' }, { id: 'chat_3', deletedAt: 1 }],
    isLoading: false,
    error: undefined,
    retry: vi.fn(),
  }),
}));

const { ProjectHoverCard, ProjectHoverCardTrigger } = await import('#components/nav/project-hover-card.js');

const project = {
  id: 'wc_one',
  projectId: 'proj_one',
  name: 'Turbofan Engine',
  description: 'A high-bypass turbofan.',
  lastActivityAt: Date.now(),
  assets: { main: { entryPath: 'main.ts' } },
  tags: ['engine', 'replicad'],
} as unknown as ProjectHoverCardProject;

const row = (
  glyph: SidebarStatusModule.ProjectSidebarRow['glyph'],
  running = 0,
): SidebarStatusModule.ProjectSidebarRow =>
  ({
    routeKey: 'wc_one',
    glyph,
    closing: false,
    attention: 0,
    conflicted: false,
    settings: 0,
    settingsLabel: undefined,
    failed: 0,
    running,
    unread: 0,
    detail: undefined,
    runs: running,
  }) as unknown as SidebarStatusModule.ProjectSidebarRow;

const renderCard = (sidebarRow: SidebarStatusModule.ProjectSidebarRow, isDisabled = false) =>
  render(
    <ProjectHoverCard project={project} row={sidebarRow} isDisabled={isDisabled}>
      <ProjectHoverCardTrigger>
        <div data-testid='row'>Turbofan Engine</div>
      </ProjectHoverCardTrigger>
    </ProjectHoverCard>,
  );

const hover = (element: HTMLElement): void => {
  fireEvent.pointerEnter(element, { pointerType: 'mouse' });
  fireEvent.pointerMove(element, { pointerType: 'mouse' });
};

describe('ProjectHoverCard', () => {
  it('opens with the model and the project at a glance', async () => {
    renderCard(row('busy', 2));
    hover(screen.getByTestId('row'));

    const card = await screen.findByText('A high-bypass turbofan.', {}, { timeout: 2000 });
    const content = card.closest<HTMLElement>('[data-slot=project-hover-card]');
    expect(content).toBeInTheDocument();
    expect(content?.querySelector('img')).toHaveAttribute('src', 'blob:thumbnail');
    expect(screen.getByTestId('project-hover-card-status')).toHaveTextContent('Open · 2 agents working');
    expect(screen.getByTestId('project-hover-card-chats')).toHaveTextContent('2 chats');
    expect(screen.getByText('main.ts')).toBeInTheDocument();
    expect(screen.getByText('engine')).toBeInTheDocument();
    expect(screen.getByText(/^Edited /u)).toBeInTheDocument();
  });

  it('says a closed project is closed', async () => {
    renderCard(row('none'));
    hover(screen.getByTestId('row'));
    expect(await screen.findByTestId('project-hover-card-status', {}, { timeout: 2000 })).toHaveTextContent(
      /^Closed$/u,
    );
  });

  it('closes on a press and stays off while the row is renamed', async () => {
    const view = renderCard(row('idle'));
    const trigger = screen.getByTestId('row');
    hover(trigger);
    await screen.findByTestId('project-hover-card-status', {}, { timeout: 2000 });
    fireEvent.pointerDown(trigger, { pointerType: 'mouse' });
    expect(screen.queryByTestId('project-hover-card-status')).not.toBeInTheDocument();

    view.unmount();
    renderCard(row('idle'), true);
    hover(screen.getByTestId('row'));
    await new Promise((resolve) => {
      setTimeout(resolve, 700);
    });
    expect(screen.queryByTestId('project-hover-card-status')).not.toBeInTheDocument();
  });
});
