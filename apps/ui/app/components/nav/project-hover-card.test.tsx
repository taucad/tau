import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type * as SidebarStatusModule from '#hooks/use-sidebar-status.js';
import type { ProjectHoverCardProject } from '#components/nav/project-hover-card.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

vi.mock('#hooks/use-project-thumbnail.js', () => ({
  useProjectThumbnail: () => ({ url: 'blob:thumbnail', status: 'ready', error: undefined, refresh: vi.fn() }),
}));

const { ProjectHoverCard, ProjectHoverCardTrigger } = await import('#components/nav/project-hover-card.js');
/* The body loads lazily on the first hover; loading it once here keeps each case to the card's own delay. */
await import('#components/nav/project-hover-card-body.js');

const project: ProjectHoverCardProject = {
  id: routeKeyFixture('one'),
  name: 'Turbofan Engine',
  description: 'A high-bypass turbofan.',
  lastActivityAt: Date.now(),
};

const row = (
  glyph: SidebarStatusModule.ProjectSidebarRow['glyph'],
  running = 0,
): SidebarStatusModule.ProjectSidebarRow => ({
  routeKey: routeKeyFixture('one'),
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
});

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
    expect(screen.getByTestId('project-hover-card-status')).toMatchTextContent(/^2 agents working$/u);
    expect(screen.queryByText(/^(Open|Closed)$/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/chats?$/u)).not.toBeInTheDocument();
    expect(screen.getByText(/^Edited /u)).toBeInTheDocument();
  });

  it('opens at once, and ends the previous row’s card as the pointer moves down the list', () => {
    vi.useFakeTimers();
    try {
      render(
        <>
          {['First', 'Second'].map((name) => (
            <ProjectHoverCard key={name} project={{ ...project, name }} row={row('none')} isDisabled={false}>
              <ProjectHoverCardTrigger>
                <div data-testid={name}>Row</div>
              </ProjectHoverCardTrigger>
            </ProjectHoverCard>
          ))}
        </>,
      );
      const openCards = () => document.querySelectorAll('[data-slot=project-hover-card]');

      hover(screen.getByTestId('First'));
      act(() => {
        vi.advanceTimersByTime(0);
      });
      expect(openCards()).toHaveLength(1);
      expect(screen.getByTestId('First')).toHaveAttribute('data-state', 'open');

      fireEvent.pointerLeave(screen.getByTestId('First'), { pointerType: 'mouse' });
      hover(screen.getByTestId('Second'));
      act(() => {
        vi.advanceTimersByTime(0);
      });
      expect(openCards()).toHaveLength(1);
      expect(screen.getByTestId('First')).toHaveAttribute('data-state', 'closed');
      expect(screen.getByTestId('Second')).toHaveAttribute('data-state', 'open');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says nothing about whether a quiet project is open or closed', async () => {
    renderCard(row('none'));
    hover(screen.getByTestId('row'));
    expect(await screen.findByText(/^Edited /u, {}, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.queryByTestId('project-hover-card-status')).not.toBeInTheDocument();
  });

  it('closes on a press and stays off while the row is renamed', async () => {
    const view = renderCard(row('idle'));
    const trigger = screen.getByTestId('row');
    hover(trigger);
    await screen.findByText(/^Edited /u, {}, { timeout: 2000 });
    fireEvent.pointerDown(trigger, { pointerType: 'mouse' });
    expect(screen.queryByText(/^Edited /u)).not.toBeInTheDocument();

    view.unmount();
    renderCard(row('idle'), true);
    hover(screen.getByTestId('row'));
    await new Promise((resolve) => {
      setTimeout(resolve, 700);
    });
    expect(screen.queryByText(/^Edited /u)).not.toBeInTheDocument();
  });

  /* The row's context-menu trigger wraps this one, so its handlers must reach the row. */
  it('passes an outer trigger’s props and handlers through to the row', () => {
    const onContextMenu = vi.fn();
    const onPointerDown = vi.fn();
    render(
      <ProjectHoverCard project={project} row={row('idle')} isDisabled={false}>
        <ProjectHoverCardTrigger data-state='closed' onContextMenu={onContextMenu} onPointerDown={onPointerDown}>
          <div data-testid='row'>Turbofan Engine</div>
        </ProjectHoverCardTrigger>
      </ProjectHoverCard>,
    );
    const trigger = screen.getByTestId('row');
    fireEvent.contextMenu(trigger);
    fireEvent.pointerDown(trigger, { pointerType: 'mouse' });
    expect(onContextMenu).toHaveBeenCalledOnce();
    expect(onPointerDown).toHaveBeenCalledOnce();
  });
});
