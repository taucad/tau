import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router';
import { describe, expect, it } from 'vitest';
import { NavChat } from '#components/nav/nav-chat.js';
import { SidebarProvider } from '#components/ui/sidebar.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';

function NavigationProbe(): React.JSX.Element {
  const location = useLocation() as { state: unknown };
  return (
    <>
      <output data-testid='navigation-type'>{useNavigationType()}</output>
      <output data-testid='focus-request'>
        {String((location.state as { focusChatComposer?: unknown } | undefined)?.focusChatComposer === true)}
      </output>
    </>
  );
}

function renderNavChat({ path = '/projects' }: { readonly path?: string } = {}): void {
  render(
    <MemoryRouter initialEntries={[path]}>
      <KeyboardProvider>
        <TooltipProvider>
          <SidebarProvider>
            <NavChat />
            <NavigationProbe />
            <Routes>
              <Route path='/' element={<p>Home Composer</p>} />
              <Route path='*' element={null} />
            </Routes>
          </SidebarProvider>
        </TooltipProvider>
      </KeyboardProvider>
    </MemoryRouter>,
  );
}

describe('NavChat', () => {
  it('should link New project to the home composer, not the project creation page', () => {
    renderNavChat();

    expect(screen.getByRole('link', { name: /New project/ })).toHaveAttribute('href', '/');
  });

  it('should ask the home composer for focus when clicked', async () => {
    renderNavChat();

    await userEvent.click(screen.getByRole('link', { name: /New project/ }));

    expect(await screen.findByText('Home Composer')).toBeInTheDocument();
    expect(screen.getByTestId('focus-request')).toHaveTextContent('true');
  });

  it('should open the home composer from its shortcut', async () => {
    renderNavChat();

    await userEvent.keyboard('{Control>}n{/Control}');

    expect(await screen.findByText('Home Composer')).toBeInTheDocument();
    expect(screen.getByTestId('focus-request')).toHaveTextContent('true');
  });

  it('should replace the history entry when the shortcut is pressed on the home composer', async () => {
    renderNavChat();

    await userEvent.keyboard('{Control>}n{/Control}');
    await userEvent.keyboard('{Control>}n{/Control}');

    expect(await screen.findByText('Home Composer')).toBeInTheDocument();
    expect(screen.getByTestId('navigation-type')).toHaveTextContent('REPLACE');
  });

  it('should show the label New with a plus, named New project with its shortcut (D3)', () => {
    renderNavChat();
    const link = screen.getByRole('link', { name: 'New project' });

    expect(link.textContent).toMatch(/^New/u);
    expect(link).toHaveAttribute('aria-keyshortcuts', 'Control+N');
    expect(link.querySelector('svg.lucide-plus')).not.toBeNull();
  });

  it('should mark New as the current page on Home (Rule 11)', () => {
    renderNavChat({ path: '/' });
    const link = screen.getByRole('link', { name: 'New project' });
    const button = link.querySelector('[data-slot=sidebar-menu-button]');

    expect(link).toHaveAttribute('aria-current', 'page');
    expect(button).toHaveAttribute('data-active', 'true');
  });

  it('should not mark New as the current page away from Home (Rule 11)', () => {
    renderNavChat({ path: '/projects' });
    const link = screen.getByRole('link', { name: 'New project' });
    const button = link.querySelector('[data-slot=sidebar-menu-button]');

    expect(link).not.toHaveAttribute('aria-current', 'page');
    expect(button).not.toHaveAttribute('data-active', 'true');
  });

  it('should hide its shortcut hint at rest and reveal it with the row (D4)', () => {
    renderNavChat();
    const hint = screen.getByRole('link', { name: 'New project' }).querySelector('[data-slot=key-shortcut]');

    expect(hint).toHaveAttribute('aria-hidden', 'true');
    expect(hint).toHaveClass('opacity-[var(--key-hint-opacity,0)]', 'group-hover/key-hint:opacity-100');
  });
});
