import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuSwitchItem,
  DropdownMenuToggleGroupItem,
  DropdownMenuTrigger,
} from '#components/dropdown-menu.js';
import { DropdownMenuSliderItem } from '#components/menu-slider-item.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '#components/tooltip.js';

type MenuProperties = {
  readonly isResponsive?: boolean;
  readonly onRename?: (event: Event) => void;
  readonly onCloseAutoFocus?: (event: Event) => void;
};

function ProjectMenu({ isResponsive = true, onRename, onCloseAutoFocus }: MenuProperties): React.JSX.Element {
  return (
    <DropdownMenu isResponsive={isResponsive}>
      <DropdownMenuTrigger asChild>
        <button type='button' aria-label='More actions for Bracket'>
          ⋮
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent drawerTitle='Bracket' className='w-48' onCloseAutoFocus={onCloseAutoFocus}>
        <DropdownMenuLabel>Project</DropdownMenuLabel>
        <DropdownMenuItem onSelect={onRename}>Rename</DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href='/docs'>Documentation</a>
        </DropdownMenuItem>
        <DropdownMenuItem disabled>Unavailable</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant='destructive'>Move to Trash</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const onPhone = (children: React.ReactNode): React.JSX.Element => (
  <ResponsiveSurfaceProvider isMobile container={undefined}>
    {children}
  </ResponsiveSurfaceProvider>
);

beforeEach(() => {
  // Vaul reads the media query when a drawer opens; jsdom has none.
  vi.stubGlobal(
    'matchMedia',
    (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('responsive dropdown menu', () => {
  it('should open its items in a bottom drawer named by its title on a phone', async () => {
    const user = userEvent.setup();
    render(onPhone(<ProjectMenu />));

    await user.click(screen.getByRole('button', { name: 'More actions for Bracket' }));

    const drawer = await screen.findByRole('dialog', { name: 'Bracket' });
    expect(drawer).toHaveAttribute('data-slot', 'drawer-content');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: 'Rename' })).toHaveAttribute('data-slot', 'dropdown-menu-item');
    expect(within(drawer).getByRole('link', { name: 'Documentation' })).toHaveAttribute('href', '/docs');
    expect(within(drawer).getByRole('button', { name: 'Unavailable' })).toBeDisabled();
    expect(within(drawer).getByRole('button', { name: 'Move to Trash' })).toHaveAttribute(
      'data-variant',
      'destructive',
    );
    expect(within(drawer).getByText('Project')).toHaveAttribute('data-slot', 'dropdown-menu-label');
    // Rule 5 (OP2): the separator parts the rows into two cards, the label above the first, and is not drawn itself.
    expect(within(drawer).queryByRole('separator')).not.toBeInTheDocument();
    const cards = [...drawer.querySelectorAll('[data-slot=dropdown-menu-drawer-card]')];
    expect(cards.map((card) => card.textContent)).toEqual(['RenameDocumentationUnavailable', 'Move to Trash']);
    expect(cards[0]?.previousElementSibling).toBe(within(drawer).getByText('Project'));
    expect(cards[0]).toHaveClass('bg-(--drawer-card)', 'rounded-xl', 'mx-4');
    // The desktop width is for the menu; the drawer spans the screen.
    expect(drawer).not.toHaveClass('w-48');
  });

  it('should open on the shared overlay layer, after the surface it opens from, overlay included', async () => {
    const user = userEvent.setup();
    render(onPhone(<ProjectMenu />));
    const trigger = screen.getByRole('button', { name: 'More actions for Bracket' });

    await user.click(trigger);

    // Overlays share z-50 and stack by open order, so the drawer paints over the sheet it opens from.
    const drawer = await screen.findByRole('dialog', { name: 'Bracket' });
    const overlay = document.querySelector('[data-slot=drawer-overlay]');
    expect(drawer).toHaveClass('z-50');
    expect(overlay).toHaveClass('z-50');
    const inDocumentOrder = [...document.body.querySelectorAll('*')];
    expect(inDocumentOrder.indexOf(drawer)).toBeGreaterThan(inDocumentOrder.indexOf(trigger));
  });

  it('should run an item’s onSelect and close the drawer', async () => {
    const user = userEvent.setup();
    const onRename = vi.fn<(event: Event) => void>();
    render(onPhone(<ProjectMenu onRename={onRename} />));

    await user.click(screen.getByRole('button', { name: 'More actions for Bracket' }));
    // A click, not a pointer sequence: vaul's drag handling reads layout jsdom does not have.
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));

    expect(onRename).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Bracket' })).not.toBeInTheDocument();
    });
  });

  it('should stay open when onSelect prevents the default, as a menu item does', async () => {
    const user = userEvent.setup();
    render(
      onPhone(
        <ProjectMenu
          onRename={(event) => {
            event.preventDefault();
          }}
        />,
      ),
    );

    await user.click(screen.getByRole('button', { name: 'More actions for Bracket' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));

    expect(screen.getByRole('dialog', { name: 'Bracket' })).toBeInTheDocument();
  });

  it('should close from its circular Close action', async () => {
    const user = userEvent.setup();
    render(onPhone(<ProjectMenu />));

    await user.click(screen.getByRole('button', { name: 'More actions for Bracket' }));
    const close = await screen.findByRole('button', { name: 'Close' });
    expect(close).toHaveClass('rounded-full!', 'border', 'size-11');

    fireEvent.click(close);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Bracket' })).not.toBeInTheDocument();
    });
  });

  it('should keep the dropdown menu on a wide screen', async () => {
    const user = userEvent.setup();
    render(
      <ResponsiveSurfaceProvider isMobile={false} container={undefined}>
        <ProjectMenu />
      </ResponsiveSurfaceProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'More actions for Bracket' }));

    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('should open a menu that names no isResponsive as a drawer on a phone (Rule 10)', async () => {
    const user = userEvent.setup();
    render(
      onPhone(
        <DropdownMenu>
          <DropdownMenuTrigger>Sort</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Newest</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>,
      ),
    );

    await user.click(screen.getByRole('button', { name: 'Sort' }));

    const drawer = await screen.findByRole('dialog', { name: 'Options' });
    expect(within(drawer).getByRole('button', { name: 'Newest' })).toBeInTheDocument();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('should keep the dropdown menu on a phone when the menu opts out', async () => {
    const user = userEvent.setup();
    render(onPhone(<ProjectMenu isResponsive={false} />));

    await user.click(screen.getByRole('button', { name: 'More actions for Bracket' }));

    expect(await screen.findByRole('menu')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('should keep the drawer open when an item’s onClick prevents the default, and skip its onSelect', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn<(event: Event) => void>();
    render(
      onPhone(
        <DropdownMenu isResponsive>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='Actions'>
            <DropdownMenuItem
              onSelect={onSelect}
              onClick={(event) => {
                event.preventDefault();
              }}
            >
              Duplicate
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>,
      ),
    );

    await user.click(screen.getByRole('button', { name: 'Open' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Duplicate' }));

    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Actions' })).toBeInTheDocument();
  });

  it('should never select a disabled item, and keep a disabled link from navigating or being tabbed to', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn<(event: Event) => void>();
    render(
      onPhone(
        <DropdownMenu isResponsive>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='Actions'>
            <DropdownMenuItem disabled onSelect={onSelect}>
              Archive
            </DropdownMenuItem>
            <DropdownMenuItem asChild disabled onSelect={onSelect}>
              <a href='/billing'>Billing</a>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>,
      ),
    );

    await user.click(screen.getByRole('button', { name: 'Open' }));
    const archive = await screen.findByRole('button', { name: 'Archive' });
    fireEvent.click(archive);
    const link = screen.getByRole('link', { name: 'Billing' });
    expect(link).toHaveAttribute('aria-disabled', 'true');
    expect(link).toHaveAttribute('tabindex', '-1');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Actions' })).toBeInTheDocument();
  });

  it('should follow a controlled open state and report every change through onOpenChange', async () => {
    const onOpenChange = vi.fn<(open: boolean) => void>();
    function Controlled(): React.JSX.Element {
      const [isOpen, setIsOpen] = useState(false);
      return (
        <>
          <button
            type='button'
            onClick={() => {
              setIsOpen(true);
            }}
          >
            Open from outside
          </button>
          <DropdownMenu
            isResponsive
            open={isOpen}
            onOpenChange={(next) => {
              onOpenChange(next);
              setIsOpen(next);
            }}
          >
            <DropdownMenuTrigger>Trigger</DropdownMenuTrigger>
            <DropdownMenuContent drawerTitle='Actions'>
              <DropdownMenuItem>Rename</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      );
    }
    render(onPhone(<Controlled />));

    fireEvent.click(screen.getByRole('button', { name: 'Open from outside' }));
    expect(await screen.findByRole('dialog', { name: 'Actions' })).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Actions' })).not.toBeInTheDocument();
    });
  });

  it('should move focus into the drawer when it opens and back to the trigger when it closes', async () => {
    const user = userEvent.setup();
    render(onPhone(<ProjectMenu />));
    const trigger = screen.getByRole('button', { name: 'More actions for Bracket' });

    await user.click(trigger);
    // As a menu opens: on its first item.
    const rename = await screen.findByRole('button', { name: 'Rename' });
    await waitFor(() => {
      expect(rename).toHaveFocus();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
  });

  it('should skip a tooltip trigger on open focus, so its tooltip waits for the person', async () => {
    const user = userEvent.setup();
    render(
      onPhone(
        <TooltipProvider>
          <DropdownMenu isResponsive>
            <DropdownMenuTrigger asChild>
              <button type='button'>Account</button>
            </DropdownMenuTrigger>
            <DropdownMenuContent drawerTitle='Account'>
              <div>
                Monthly credits
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button type='button' aria-label='About monthly credits'>
                      i
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>Used before purchased credits.</TooltipContent>
                </Tooltip>
              </div>
              <DropdownMenuItem>Files</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </TooltipProvider>,
      ),
    );

    await user.click(screen.getByRole('button', { name: 'Account' }));
    const files = await screen.findByRole('button', { name: 'Files' });
    await waitFor(() => {
      expect(files).toHaveFocus();
    });
    expect(screen.getByRole('button', { name: 'About monthly credits' })).not.toHaveFocus();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('should return focus to the trigger even when the menu prevents its close auto-focus, if nothing took it', async () => {
    const user = userEvent.setup();
    render(
      onPhone(
        <ProjectMenu
          onCloseAutoFocus={(event) => {
            event.preventDefault();
          }}
        />,
      ),
    );
    const trigger = screen.getByRole('button', { name: 'More actions for Bracket' });

    await user.click(trigger);
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Bracket' })).not.toBeInTheDocument();
    });
    expect(trigger).toHaveFocus();
  });

  it('should leave focus where an item moved it when the menu prevents its close auto-focus', async () => {
    const user = userEvent.setup();
    render(
      onPhone(
        <>
          <input aria-label='Name' />
          <ProjectMenu
            onCloseAutoFocus={(event) => {
              // What the item opened takes focus as the drawer closes, as a dialog or an inline editor does.
              document.querySelector<HTMLInputElement>('input[aria-label=Name]')!.focus();
              event.preventDefault();
            }}
          />
        </>,
      ),
    );

    await user.click(screen.getByRole('button', { name: 'More actions for Bracket' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Bracket' })).not.toBeInTheDocument();
    });
    expect(document.querySelector('input[aria-label=Name]')).toHaveFocus();
  });
});

describe('responsive dropdown menu parts in a drawer', () => {
  /** Opens a responsive menu holding `children` on a phone and returns its drawer. */
  const openWith = async (children: React.ReactNode): Promise<HTMLElement> => {
    const user = userEvent.setup();
    render(
      onPhone(
        <DropdownMenu isResponsive>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='View'>{children}</DropdownMenuContent>
        </DropdownMenu>,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Open' }));
    return screen.findByRole('dialog', { name: 'View' });
  };

  it('should render a checkbox item as a checkbox row that toggles and closes the drawer', async () => {
    const onCheckedChange = vi.fn<(checked: boolean) => void>();
    const drawer = await openWith(
      <DropdownMenuCheckboxItem checked onCheckedChange={onCheckedChange}>
        Grid
      </DropdownMenuCheckboxItem>,
    );

    const row = within(drawer).getByRole('checkbox', { name: 'Grid' });
    expect(row).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(row);

    expect(onCheckedChange).toHaveBeenCalledWith(false);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'View' })).not.toBeInTheDocument();
    });
  });

  it('should keep the drawer open when a checkbox item’s onSelect prevents the default, and still toggle', async () => {
    const onCheckedChange = vi.fn<(checked: boolean) => void>();
    const drawer = await openWith(
      <DropdownMenuCheckboxItem
        checked={false}
        onCheckedChange={onCheckedChange}
        onSelect={(event) => {
          event.preventDefault();
        }}
      >
        Grid
      </DropdownMenuCheckboxItem>,
    );

    fireEvent.click(within(drawer).getByRole('checkbox', { name: 'Grid' }));

    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole('dialog', { name: 'View' })).toBeInTheDocument();
  });

  it('should render a radio group as radio rows that choose its value', async () => {
    const onValueChange = vi.fn<(value: string) => void>();
    const drawer = await openWith(
      <DropdownMenuRadioGroup value='cozy' onValueChange={onValueChange}>
        <DropdownMenuRadioItem value='compact'>Compact</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value='cozy'>Cozy</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>,
    );

    expect(within(drawer).getByRole('radio', { name: 'Cozy' })).toHaveAttribute('aria-checked', 'true');
    const compact = within(drawer).getByRole('radio', { name: 'Compact' });
    expect(compact).toHaveAttribute('aria-checked', 'false');
    expect(compact.closest('[data-slot=dropdown-menu-drawer-card]')?.parentElement?.parentElement).toHaveAttribute(
      'role',
      'radiogroup',
    );
    fireEvent.click(compact);

    expect(onValueChange).toHaveBeenCalledWith('compact');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'View' })).not.toBeInTheDocument();
    });
  });

  it('should lay its items out as grouped cards: separators, labels and groups part them, fragments do not (OP2)', async () => {
    const drawer = await openWith(
      <>
        <DropdownMenuItem>Rename</DropdownMenuItem>
        <>
          <DropdownMenuItem>Duplicate</DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
        <DropdownMenuLabel>Sort</DropdownMenuLabel>
        <DropdownMenuRadioGroup value='name'>
          <DropdownMenuRadioItem value='name'>Name</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value='date'>Date</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuGroup>
          <DropdownMenuItem>Grid</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem>Table</DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuItem variant='destructive'>Move to Trash</DropdownMenuItem>
      </>,
    );

    const cards = [...drawer.querySelectorAll('[data-slot=dropdown-menu-drawer-card]')];
    expect(cards.map((card) => card.textContent)).toEqual([
      'RenameDuplicate',
      'NameDate',
      'Grid',
      'Table',
      'Move to Trash',
    ]);
    expect(within(drawer).queryByRole('separator')).not.toBeInTheDocument();
    const sort = within(drawer).getByText('Sort');
    expect(sort.nextElementSibling).toHaveAttribute('role', 'radiogroup');
    // Rule 5's row: a 20px leading icon, its divider past it.
    expect(cards[0]).toHaveClass('[&_[data-drawer-row]]:[--drawer-row-icon:1.25rem]');
    // The list is the sheet tier (OP37).
    expect(drawer.querySelector('[data-slot=dropdown-menu-drawer-items]')).toHaveAttribute('data-density', 'sheet');
  });

  it('should name a sub-view in the drawer header, with Back in place of Close and its items in one card', async () => {
    const drawer = await openWith(
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>Units</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuItem>Millimetres</DropdownMenuItem>
          <DropdownMenuItem>Inches</DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>,
    );

    fireEvent.click(within(drawer).getByRole('button', { name: 'Units' }));

    const bar = drawer.querySelector('[data-slot=drawer-bar]')!;
    expect(within(bar as HTMLElement).getByRole('button', { name: 'Back to View' })).toHaveAttribute(
      'data-slot',
      'drawer-action',
    );
    expect(within(bar as HTMLElement).queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    expect(bar.textContent).toContain('Units');
    const view = drawer.querySelector('[data-slot=dropdown-menu-sub-content]')!;
    const cards = [...view.querySelectorAll('[data-slot=dropdown-menu-drawer-card]')];
    expect(cards).toHaveLength(1);
    expect(cards[0]?.textContent).toBe('MillimetresInches');

    fireEvent.click(within(bar as HTMLElement).getByRole('button', { name: 'Back to View' }));
    expect(within(bar as HTMLElement).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(bar.textContent).toContain('View');
  });

  it('should keep an open sub-view when a section before it leaves the menu', async () => {
    const user = userEvent.setup();
    const Menu = ({ hasFirst }: { readonly hasFirst: boolean }) =>
      onPhone(
        <DropdownMenu isResponsive>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='View'>
            {hasFirst && (
              <>
                <DropdownMenuLabel>Model</DropdownMenuLabel>
                <DropdownMenuItem>Surfaces</DropdownMenuItem>
              </>
            )}
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Viewport</DropdownMenuLabel>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Units</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem>Inches</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </>
          </DropdownMenuContent>
        </DropdownMenu>,
      );
    const { rerender } = render(<Menu hasFirst />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    const drawer = await screen.findByRole('dialog', { name: 'View' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Units' }));
    expect(within(drawer).getByRole('button', { name: 'Inches' })).toBeVisible();

    rerender(<Menu hasFirst={false} />);

    expect(within(drawer).getByRole('button', { name: 'Inches' })).toBeVisible();
    expect(within(drawer).getByRole('button', { name: 'Back to View' })).toBeInTheDocument();
  });

  it('should leave the drawer header to its own menu when a menu inside it opens a sub-view', async () => {
    const drawer = await openWith(
      <DropdownMenu isResponsive={false}>
        <DropdownMenuTrigger>Inner</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuSub defaultOpen>
            <DropdownMenuSubTrigger>Nested</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem>Deep</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    fireEvent.click(within(drawer).getByRole('button', { name: 'Inner' }));

    const bar = drawer.querySelector<HTMLElement>('[data-slot=drawer-bar]')!;
    expect(bar).toHaveTextContent('View');
    expect(within(bar).getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('should give checkbox, radio and switch rows roles that need no menu parent', async () => {
    const drawer = await openWith(
      <>
        <DropdownMenuCheckboxItem checked>Grid</DropdownMenuCheckboxItem>
        <DropdownMenuRadioGroup value='cozy'>
          <DropdownMenuRadioItem value='compact'>Compact</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value='cozy'>Cozy</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSwitchItem isChecked={false}>Snap</DropdownMenuSwitchItem>
      </>,
    );

    const results = await axe.run(drawer, {
      runOnly: { type: 'rule', values: ['aria-required-parent', 'aria-required-children', 'aria-allowed-role'] },
    });

    expect(results.violations).toEqual([]);
  });

  it('should draw every kind of row in the shared drawer list, so each gets the drawer row divider', async () => {
    const drawer = await openWith(
      <>
        <DropdownMenuItem>Rename</DropdownMenuItem>
        <DropdownMenuCheckboxItem checked>Grid</DropdownMenuCheckboxItem>
        <DropdownMenuRadioGroup value='cozy'>
          <DropdownMenuRadioItem value='cozy'>Cozy</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSwitchItem isChecked={false}>Snap</DropdownMenuSwitchItem>
      </>,
    );

    const list = drawer.querySelector('[data-slot=dropdown-menu-drawer-items]');
    expect(list).toHaveClass('drawer-row-dividers');
    for (const row of [
      within(drawer).getByRole('button', { name: 'Rename' }),
      within(drawer).getByRole('checkbox', { name: 'Grid' }),
      within(drawer).getByRole('radio', { name: 'Cozy' }),
      within(drawer).getByRole('switch', { name: 'Snap' }),
    ]) {
      expect(row).toHaveAttribute('data-drawer-row');
      expect(list).toContainElement(row);
    }
  });

  it('should render a switch item as one switch row that toggles and keeps the drawer open', async () => {
    const onIsCheckedChange = vi.fn<(checked: boolean) => void>();
    const drawer = await openWith(
      <DropdownMenuSwitchItem isChecked={false} description='Align to the grid' onIsCheckedChange={onIsCheckedChange}>
        Snap
      </DropdownMenuSwitchItem>,
    );

    const row = within(drawer).getByRole('switch', { name: 'Snap' });
    expect(row).toHaveAttribute('aria-checked', 'false');
    expect(row).toHaveAccessibleDescription('Align to the grid');
    // The switch only shows the state: no control inside the row.
    expect(within(row).queryByRole('switch')).not.toBeInTheDocument();
    fireEvent.click(row);

    expect(onIsCheckedChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole('dialog', { name: 'View' })).toBeInTheDocument();
  });

  it('should render a toggle group item with its options', async () => {
    const onValueChange = vi.fn<(value: string) => void>();
    const drawer = await openWith(
      <DropdownMenuToggleGroupItem
        value='mm'
        options={[
          { value: 'mm', label: 'mm' },
          { value: 'in', label: 'in' },
        ]}
        onValueChange={onValueChange}
      >
        Units
      </DropdownMenuToggleGroupItem>,
    );

    fireEvent.click(within(drawer).getByRole('radio', { name: 'in' }));

    expect(onValueChange).toHaveBeenCalledWith('in');
    // A drawer row of the shared list, which only its options act on.
    const row = within(drawer)
      .getByRole('radio', { name: 'in' })
      .closest('[data-slot=dropdown-menu-toggle-group-item]');
    expect(row).toHaveAttribute('data-drawer-row');
    expect(drawer.querySelector('[data-slot=dropdown-menu-drawer-items]')).toContainElement(row as HTMLElement);
    expect(screen.getByRole('dialog', { name: 'View' })).toBeInTheDocument();
    // Its options are the card's segmented capsule track (Rule 4), named by the row's label.
    const group = within(drawer).getByRole('radiogroup', { name: 'Units' });
    expect(group).toHaveAttribute('data-slot', 'toggle-group');
    expect(group).not.toHaveAttribute('data-variant', 'outline');
  });

  it('should render a slider item as a drawer row whose drag scrubs instead of moving the sheet', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn<(value: number) => void>();
    const drawer = await openWith(
      <DropdownMenuSliderItem value={50} trailingAdornment='%' aria-label='Opacity' onValueChange={onValueChange}>
        Opacity
      </DropdownMenuSliderItem>,
    );

    // No menu item: a drawer has no menu for one to belong to.
    expect(within(drawer).queryByRole('menuitem')).not.toBeInTheDocument();
    const field = within(drawer).getByRole('spinbutton', { name: 'Opacity' });
    const row = field.closest('[data-drawer-row]');
    expect(drawer.querySelector('[data-slot=dropdown-menu-drawer-items]')).toContainElement(row as HTMLElement);
    expect(row).toHaveAttribute('data-vaul-no-drag');

    // The keys, not a pointer: vaul's drag handling under the pointer needs pointer capture, which jsdom lacks.
    act(() => {
      field.focus();
    });
    await user.keyboard('{Control>}a{/Control}75{Enter}');

    expect(onValueChange).toHaveBeenLastCalledWith(75);
    expect(screen.getByRole('dialog', { name: 'View' })).toBeInTheDocument();
  });

  it('should open a submenu as a sub-view with Back in the header, and close the drawer when one of its items is chosen', async () => {
    const onSelect = vi.fn<(event: Event) => void>();
    const drawer = await openWith(
      <>
        <DropdownMenuItem>Rename</DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Export</DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent>
              <DropdownMenuItem onSelect={onSelect}>
                STL
                <DropdownMenuShortcut>⌘E</DropdownMenuShortcut>
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
      </>,
    );

    const trigger = within(drawer).getByRole('button', { name: 'Export' });
    expect(within(drawer).queryByRole('button', { name: /STL/u })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    // The sub-view replaces the items in the same drawer: one surface, its header's Back named for where it goes.
    const back = within(drawer).getByRole('button', { name: 'Back to View' });
    expect(within(drawer).getByRole('group', { name: 'Export' })).toBeVisible();
    expect(within(drawer).queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await waitFor(() => {
      expect(within(drawer).getByRole('button', { name: /STL/u })).toHaveFocus();
    });

    fireEvent.click(back);
    expect(within(drawer).getByRole('button', { name: 'Rename' })).toBeVisible();
    await waitFor(() => {
      expect(within(drawer).getByRole('button', { name: 'Export' })).toHaveFocus();
    });

    fireEvent.click(within(drawer).getByRole('button', { name: 'Export' }));
    fireEvent.click(within(drawer).getByRole('button', { name: /STL/u }));
    expect(onSelect).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'View' })).not.toBeInTheDocument();
    });
  });

  it('should name a sub-view opened without a tap on its trigger in the drawer header', async () => {
    const user = userEvent.setup();
    render(
      onPhone(
        <DropdownMenu isResponsive>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='View'>
            <DropdownMenuSub open>
              <DropdownMenuSubTrigger textValue='Timeout'>
                <span>Timeout</span>
                <span>3 min</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent>
                  <DropdownMenuItem>Disabled</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Open' }));

    // The header names the open sub-view from its trigger, and its Back names the menu it returns to.
    const drawer = await screen.findByRole('dialog', { name: 'Timeout' });
    expect(within(drawer).getByRole('button', { name: 'Back to View' })).toBeInTheDocument();
  });

  it('should step back from a sub-view on Escape before it closes the drawer', async () => {
    const user = userEvent.setup();
    const drawer = await openWith(
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>Export</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuItem>STL</DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>,
    );
    fireEvent.click(within(drawer).getByRole('button', { name: 'Export' }));
    await waitFor(() => {
      expect(within(drawer).getByRole('button', { name: 'STL' })).toHaveFocus();
    });

    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'View' })).toBeInTheDocument();
    await waitFor(() => {
      expect(within(drawer).getByRole('button', { name: 'Export' })).toHaveFocus();
    });

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'View' })).not.toBeInTheDocument();
    });
  });

  it('should render a group and keep a menu that opts out of the drawer a menu inside it', async () => {
    const drawer = await openWith(
      <DropdownMenuGroup aria-label='Nested'>
        <DropdownMenu isResponsive={false}>
          <DropdownMenuTrigger>Inner</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Inner item</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </DropdownMenuGroup>,
    );

    expect(within(drawer).getByRole('group', { name: 'Nested' })).toBeInTheDocument();
    const inner = within(drawer).getByRole('button', { name: 'Inner' });
    expect(inner).toHaveAttribute('aria-haspopup', 'menu');
    // The keys, not a pointer: vaul's drag handling under the pointer reads layout jsdom does not have.
    inner.focus();
    fireEvent.keyDown(inner, { key: 'Enter' });
    expect(await screen.findByRole('menuitem', { name: 'Inner item' })).toBeInTheDocument();
  });
});
