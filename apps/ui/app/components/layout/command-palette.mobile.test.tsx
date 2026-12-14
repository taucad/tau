// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';

vi.mock('#components/ui/sidebar.js', () => ({
  useSidebar: () => ({ isMobile: true }),
  SidebarMenuButton: ({ children }: { readonly children?: React.ReactNode }) => (
    <button type='button'>{children}</button>
  ),
  SidebarMenuItem: ({ children }: { readonly children?: React.ReactNode }) => <li>{children}</li>,
}));
vi.mock('#components/nav/project-navigation-command-items.js', () => ({
  ProjectNavigationCommandItems: () => null,
}));
vi.mock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: () => ({ formattedKeyCombination: 'Ctrl K' }),
}));

const { CommandPaletteProvider, Commands, useCommandPaletteItems } =
  await import('#components/layout/command-palette.js');

function RegisterItems(): undefined {
  useCommandPaletteItems(
    'test',
    () => [
      {
        id: 'rotor',
        label: 'Rotor housing',
        group: 'Projects',
        link: '/projects/rotor',
        isRecent: true,
        icon: <span />,
      },
      { id: 'gear', label: 'Gear train', group: 'Projects', link: '/projects/gear', isRecent: true, icon: <span /> },
      { id: 'theme', label: 'Toggle theme', group: 'Actions', action: () => undefined, icon: <span /> },
    ],
    [],
  );
  return undefined;
}

function renderCommands(): void {
  render(
    <MemoryRouter>
      <TooltipProvider>
        <CommandPaletteProvider>
          <RegisterItems />
          <Commands />
        </CommandPaletteProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  // JSDOM lays nothing out: give the virtualized result list a viewport, and cmdk's selection a scroll.
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390);
  // Vaul reads the media query when a drawer opens; jsdom has none.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Commands on a phone', () => {
  it('should open the search sheet with the chrome capsule field and a chrome Close, with no divider (OP95, OP100)', async () => {
    const user = userEvent.setup();
    renderCommands();

    const search = screen.getByRole('button', { name: 'Search' });
    expect(search).toHaveAttribute('aria-haspopup', 'dialog');
    await user.click(search);

    const sheet = await screen.findByRole('dialog', { name: 'Search' });
    const field = within(sheet).getByRole('combobox', { name: 'Search projects and commands' });
    expect(field).toHaveClass('h-(--field-search-size)!', 'rounded-full', 'text-ellipsis');
    // The same 44px chrome circle every sheet header ends with, not a text Cancel.
    const close = within(sheet).getByRole('button', { name: 'Close' });
    expect(close).toHaveClass('max-md:size-(--chrome-size)', 'shrink-0');
    expect(within(sheet).queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(sheet.querySelector('[data-slot=drawer-divider]')).toBeNull();
    // The field's wrapper takes the row's remaining width and may shrink below its content.
    expect(field.closest('[data-slot=command-input-wrapper]')?.parentElement).toHaveClass(
      '[&_[data-slot=command-input-wrapper]]:min-w-0',
      '[&_[data-slot=command-input-wrapper]]:flex-1',
    );

    fireEvent.click(close);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Search' })).not.toBeInTheDocument();
    });
  });

  it('should publish the visual viewport on the sheet while it is open, never on the document (Rule 5)', async () => {
    vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), { height: 400, offsetTop: 300, scale: 1 }));
    const user = userEvent.setup();
    renderCommands();
    const html = document.documentElement.style;

    expect(html.getPropertyValue('--visual-viewport-height')).toBe('');

    await user.click(screen.getByRole('button', { name: 'Search' }));
    const sheet = await screen.findByRole('dialog', { name: 'Search' });

    expect(sheet.style.getPropertyValue('--visual-viewport-height')).toBe('400px');
    expect(sheet.style.getPropertyValue('--visual-viewport-top')).toBe('300px');
    expect(html.getPropertyValue('--visual-viewport-height')).toBe('');
    expect(html.getPropertyValue('--visual-viewport-top')).toBe('');

    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Search' })).not.toBeInTheDocument();
    });
    expect(sheet.style.getPropertyValue('--visual-viewport-height')).toBe('');
  });

  it('should list the recent projects under Recents before a search, and every match after one', async () => {
    const user = userEvent.setup();
    renderCommands();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const sheet = await screen.findByRole('dialog', { name: 'Search' });

    expect(within(sheet).getByText('Recents')).toBeInTheDocument();
    expect(
      within(sheet)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Rotor housing', 'Gear train']);
    expect(within(sheet).queryByText('No results found.')).not.toBeInTheDocument();

    await user.keyboard('theme');

    expect(await within(sheet).findByRole('option', { name: 'Toggle theme' })).toBeInTheDocument();
    expect(within(sheet).queryByText('Recents')).not.toBeInTheDocument();
  });
});
