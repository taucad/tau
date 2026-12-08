// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@taucad/ui/components/context-menu';
import { MemoryRouter } from 'react-router';
import {
  SidebarRowActions,
  SidebarRowLink,
  SidebarRowMenuButton,
  sidebarRowClass,
} from '#components/nav/sidebar-row.js';
import type { SidebarRowMenuItems } from '#components/nav/sidebar-row.js';

const items: SidebarRowMenuItems = ({ Item, Separator }) => (
  <>
    <Item>Rename</Item>
    <Separator />
    <Item variant='destructive'>Move to Trash</Item>
  </>
);

beforeEach(() => {
  // Vaul reads the media query when a drawer opens; jsdom has none.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SidebarRowMenuButton on a phone', () => {
  it('should open a sidebar row’s items in a drawer named by the row, above the sidebar sheet', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <SidebarRowMenuButton isResponsive name='Bracket' items={items} className='w-48' />
      </ResponsiveSurfaceProvider>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'More actions for Bracket' }));

    const drawer = await screen.findByRole('dialog', { name: 'Bracket' });
    expect(within(drawer).getByRole('button', { name: 'Move to Trash' })).toHaveAttribute(
      'data-variant',
      'destructive',
    );
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('should keep the row lit while its drawer is open, as it does while its menu is', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <div data-testid='row' className={sidebarRowClass(false)}>
          <span>Bracket</span>
          <SidebarRowActions>
            <SidebarRowMenuButton isResponsive name='Bracket' items={items} className='w-48' />
          </SidebarRowActions>
        </div>
      </ResponsiveSurfaceProvider>,
    );
    const trigger = screen.getByRole('button', { name: 'More actions for Bracket' });

    await userEvent.click(trigger);
    await screen.findByRole('dialog', { name: 'Bracket' });

    // The drawer's trigger says it opens a dialog and that it is open; the row's shared open-trigger variant (Rule 8,
    // `has-trigger-open:`) takes it as it takes a menu's.
    const openTrigger = ":is([aria-haspopup]:not([aria-haspopup='false'])[aria-expanded='true'])";
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(trigger.matches(openTrigger)).toBe(true);
    expect(screen.getByTestId('row')).toHaveClass('has-trigger-open:bg-sidebar-accent');
  });

  it('should keep the dropdown for a row that does not opt in, as the file tree inside the workbench sheet', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <SidebarRowMenuButton name='bracket.ts' items={items} className='w-48' />
      </ResponsiveSurfaceProvider>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'More actions for bracket.ts' }));

    expect(await screen.findByRole('menu')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('SidebarRowActions', () => {
  it('shows only once the row is reached when the row has no standing status', () => {
    render(
      <SidebarRowActions>
        <button type='button'>More actions for Bracket</button>
      </SidebarRowActions>,
    );
    const slot = screen.getByRole('button', { name: 'More actions for Bracket' }).closest('[data-slot=row-actions]');
    expect(slot).toHaveAttribute('data-slot', 'row-actions');
    expect(slot).toHaveClass('fade-action', 'absolute', 'hidden', 'group-hover/row:flex', 'pointer-coarse:flex');
  });

  /* Rule 1 under touch: always shown, the actions take their place in the row, so the name's link ends where
     their target starts instead of running under them. */
  it('takes its place in the row under a coarse pointer', () => {
    render(
      <SidebarRowActions>
        <button type='button'>More actions for Bracket</button>
      </SidebarRowActions>,
    );
    const slot = screen.getByRole('button', { name: 'More actions for Bracket' }).closest('[data-slot=row-actions]');
    expect(slot).toHaveClass('pointer-coarse:relative', 'pointer-coarse:right-0', 'pointer-coarse:shrink-0');
  });

  /* D13: a project's sync exception sits in the slot over the name, shown at rest; the actions join it on reach. */
  it('keeps a standing status shown at rest and reveals the actions beside it on reach', () => {
    render(
      <SidebarRowActions status={<button type='button'>Offline</button>}>
        <button type='button'>More actions for Bracket</button>
      </SidebarRowActions>,
    );
    const status = screen.getByRole('button', { name: 'Offline' });
    const slot = status.parentElement;
    expect(slot).toHaveClass('fade-action', 'absolute', 'flex');
    expect(slot).not.toHaveClass('hidden');
    const actions = screen.getByRole('button', { name: 'More actions for Bracket' }).parentElement;
    expect(actions).not.toBe(slot);
    expect(actions).toHaveClass('hidden', 'group-hover/row:flex', 'group-focus-within/row:flex', 'pointer-coarse:flex');
    expect(status.compareDocumentPosition(actions!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe('SidebarRowLink without scroll-driven animations', () => {
  const renderLink = (): HTMLElement => {
    render(
      <MemoryRouter>
        <SidebarRowLink
          to='/p/one'
          name='A project name'
          sentence={undefined}
          descriptionId='d'
          isActive={false}
          isPending={false}
          labelClassName='fade-label'
        />
      </MemoryRouter>,
    );
    return screen.getByText('A project name');
  };

  it('should mark a name that fits, so it is drawn whole as in engines with a scroll timeline', () => {
    expect(renderLink()).toHaveAttribute('data-overflow', 'false');
  });

  it('should leave a name that overflows to dissolve at its end', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(240);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(120);
    expect(renderLink()).toHaveAttribute('data-overflow', 'true');
    vi.restoreAllMocks();
  });
});

describe('sidebarRowClass', () => {
  it('should light a right-clicked row and draw the open ring on it, a selected row included (Rule 8)', async () => {
    render(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div data-testid='row' data-active='true' className={sidebarRowClass(false)}>
            Bracket
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>Rename</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );
    const row = screen.getByTestId('row');

    fireEvent.contextMenu(row);
    await screen.findByRole('menu');

    // The row is the context menu's trigger: it carries the open marker the shared variant keys on.
    expect(row).toHaveAttribute('data-context-menu-open');
    expect(row).toHaveClass(
      'trigger-open:bg-sidebar-accent',
      'trigger-open:inset-ring-[1.5px]',
      'trigger-open:inset-ring-(--trigger-open-ring)',
    );
  });
});
