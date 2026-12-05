// @vitest-environment jsdom
import { useState } from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Folder } from 'lucide-react';
import { TooltipProvider } from '@taucad/ui/components/tooltip';

/*
 * The palette's registry on a project open (UI review U2, STO-25 E2a-2): a route's items register again each time
 * their facts change. While the palette is closed that must render nothing; the open palette shows the latest items.
 */

/* The sidebar's Search row, which counts its renders: it sits under the palette's trigger. */
const triggerRenders = vi.hoisted(() => ({ count: 0 }));

vi.mock('#components/ui/sidebar.js', () => ({
  useSidebar: () => ({ isMobile: false }),
  SidebarMenuItem: ({ children }: { readonly children?: React.ReactNode }) => <li>{children}</li>,
  SidebarMenuButton: ({
    children,
    onClick,
    'aria-label': ariaLabel,
  }: {
    readonly children?: React.ReactNode;
    readonly onClick?: React.MouseEventHandler<HTMLButtonElement>;
    readonly 'aria-label'?: string;
  }) => {
    triggerRenders.count += 1;
    return (
      <button type='button' aria-label={ariaLabel} onClick={onClick}>
        {children}
      </button>
    );
  },
}));
vi.mock('#components/nav/project-navigation-command-items.js', () => ({
  ProjectNavigationCommandItems: () => null,
}));
vi.mock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: () => ({ formattedKeyCombination: 'Ctrl K' }),
}));

const { CommandPaletteProvider, Commands, useCommandPaletteItems } =
  await import('#components/layout/command-palette.js');

let setRevision: (revision: number) => void = () => undefined;

/* A route's registration whose items are rebuilt as a fact changes, as the project's are while it opens. */
function ChangingItems(): undefined {
  const [revision, setRevisionState] = useState(0);
  setRevision = setRevisionState;
  useCommandPaletteItems(
    'routes/project',
    () => [
      {
        id: 'project-action',
        label: `Project action ${String(revision)}`,
        group: 'Project',
        icon: <Folder aria-hidden />,
      },
    ],
    [revision],
  );
  return undefined;
}

/* One change of the registration's fact, and the registration it causes. */
const changeFact = (revision: number): void => {
  act(() => {
    setRevision(revision);
  });
};

function renderPalette(): void {
  render(
    <MemoryRouter>
      <TooltipProvider>
        <CommandPaletteProvider>
          <ChangingItems />
          <Commands />
        </CommandPaletteProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
}

describe('command palette registry', () => {
  beforeEach(() => {
    // JSDOM lays nothing out: give the virtualized result list a viewport.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should render nothing of the closed palette when a registration changes', () => {
    renderPalette();
    triggerRenders.count = 0;

    for (const revision of [1, 2, 3, 4, 5]) {
      changeFact(revision);
    }

    expect(triggerRenders.count).toBe(0);
  });

  it('should show the latest registration on open, and a registration that changes while it is open', async () => {
    renderPalette();
    changeFact(3);

    await userEvent.click(screen.getByRole('button', { name: 'Search' }));

    expect(await screen.findByRole('option', { name: 'Project action 3' })).toBeInTheDocument();
    changeFact(4);
    expect(await screen.findByRole('option', { name: 'Project action 4' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Project action 3' })).not.toBeInTheDocument();
  });
});
