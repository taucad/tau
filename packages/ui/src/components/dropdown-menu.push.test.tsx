import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button } from '#components/button.js';
import { Drawer, DrawerContent, DrawerTitle } from '#components/drawer.js';
import type { DrawerPlacement } from '#components/drawer.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '#components/dropdown-menu.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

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

function ExportMenu({ onPick }: { readonly onPick?: () => void }): React.JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type='button'>Export</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent drawerTitle='Export'>
        <DropdownMenuItem onSelect={onPick}>STL</DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>More formats</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem>STEP</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Sheet({
  placement = 'floating',
  onPick,
}: {
  readonly placement?: DrawerPlacement;
  readonly onPick?: () => void;
}): React.JSX.Element {
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <Drawer open>
        <DrawerContent placement={placement} aria-describedby={undefined}>
          <DrawerTitle>Project</DrawerTitle>
          <ExportMenu onPick={onPick} />
        </DrawerContent>
      </Drawer>
    </ResponsiveSurfaceProvider>
  );
}

const drawerContents = (): Element[] => [...document.querySelectorAll('[data-slot=drawer-content]')];

describe('a responsive menu inside a drawer on a phone (OP19)', () => {
  it('should push its items as a page of the drawer, with its submenu a view inside that page', async () => {
    render(<Sheet />);
    const trigger = screen.getByRole('button', { name: 'Export' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(trigger);
    const page = await screen.findByRole('region', { name: 'Export' });
    expect(drawerContents()).toHaveLength(1);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => {
      expect(within(page).getByRole('button', { name: 'STL' })).toHaveFocus();
    });

    fireEvent.click(within(page).getByRole('button', { name: 'More formats' }));
    expect(within(page).getByRole('button', { name: 'STEP' })).toBeInTheDocument();
    fireEvent.click(within(page).getByRole('button', { name: 'Back' }));
    expect(within(page).getByRole('button', { name: 'STL' })).toBeInTheDocument();
  });

  it('should close the page when an item is chosen, leaving the drawer open', async () => {
    const onPick = vi.fn();
    render(<Sheet onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const page = await screen.findByRole('region', { name: 'Export' });
    fireEvent.click(within(page).getByRole('button', { name: 'STL' }));
    expect(onPick).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Export' })).not.toBeInTheDocument();
    });
    expect(drawerContents()).toHaveLength(1);
  });

  it('should push its items as a page of a docked pane too, and step back on Back and on Escape', async () => {
    render(<Sheet placement='docked' />);
    const trigger = screen.getByRole('button', { name: 'Export' });
    fireEvent.click(trigger);
    const page = await screen.findByRole('region', { name: 'Export' });
    expect(drawerContents()).toHaveLength(1);
    expect(page.closest('[data-slot=drawer-content]')).toHaveAttribute('data-pushed');
    expect(screen.queryByRole('dialog', { name: 'Export' })).not.toBeInTheDocument();

    fireEvent.click(within(page).getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Export' })).not.toBeInTheDocument();
    });
    expect(drawerContents()[0]).not.toHaveAttribute('data-pushed');

    fireEvent.click(trigger);
    await screen.findByRole('region', { name: 'Export' });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Export' })).not.toBeInTheDocument();
    });
    expect(drawerContents()).toHaveLength(1);
  });
});

describe('a pushed menu page closing (onCloseAutoFocus)', () => {
  function CreateMenu(): React.JSX.Element {
    const [isPending, setIsPending] = React.useState(false);
    const inputRef = React.useRef<HTMLInputElement>(null);
    return (
      <>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type='button'>More</button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            drawerTitle='More'
            onCloseAutoFocus={(event) => {
              // What the item created takes focus, as a file tree's new-folder field does.
              if (inputRef.current) {
                event.preventDefault();
                inputRef.current.focus();
              }
            }}
          >
            <DropdownMenuItem
              onSelect={() => {
                ReactDOM.flushSync(() => {
                  setIsPending(true);
                });
              }}
            >
              New folder
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {isPending ? <input ref={inputRef} aria-label='Folder name' /> : null}
      </>
    );
  }

  it('should hand the close to the menu’s onCloseAutoFocus once the content shows again, keeping the focus it moves', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <Drawer open>
          <DrawerContent placement='docked' aria-describedby={undefined}>
            <DrawerTitle>Files</DrawerTitle>
            <CreateMenu />
          </DrawerContent>
        </Drawer>
      </ResponsiveSurfaceProvider>,
    );
    const trigger = screen.getByRole('button', { name: 'More' });
    trigger.focus();
    fireEvent.click(trigger);
    const page = await screen.findByRole('region', { name: 'More' });
    fireEvent.click(within(page).getByRole('button', { name: 'New folder' }));
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Folder name' })).toHaveFocus();
    });
    expect(screen.queryByRole('region', { name: 'More' })).not.toBeInTheDocument();
  });

  it('should return focus to the trigger when the handler moves none', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <Drawer open>
          <DrawerContent placement='docked' aria-describedby={undefined}>
            <DrawerTitle>Files</DrawerTitle>
            <CreateMenu />
          </DrawerContent>
        </Drawer>
      </ResponsiveSurfaceProvider>,
    );
    const trigger = screen.getByRole('button', { name: 'More' });
    trigger.focus();
    fireEvent.click(trigger);
    const page = await screen.findByRole('region', { name: 'More' });
    fireEvent.click(within(page).getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
    expect(screen.queryByRole('textbox', { name: 'Folder name' })).not.toBeInTheDocument();
  });
});

describe('a responsive menu drawer header end control (OP17)', () => {
  it('should put Close at the start, the title centred and the end control at the end', async () => {
    const user = userEvent.setup();
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type='button'>Viewer settings</button>
          </DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='Viewer' drawerHeaderEnd={<Button aria-label='Reset viewer settings' />}>
            <DropdownMenuItem>Grid</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ResponsiveSurfaceProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Viewer settings' }));
    const drawer = await screen.findByRole('dialog', { name: 'Viewer' });
    expect(
      within(drawer).getByRole('button', { name: 'Close' }).closest('[data-slot=header-bar-start]'),
    ).not.toBeNull();
    expect(
      within(drawer).getByRole('button', { name: 'Reset viewer settings' }).closest('[data-slot=header-bar-end]'),
    ).not.toBeNull();
  });

  it('should put Close at the start and centre the title without one (Rule 6)', async () => {
    const user = userEvent.setup();
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <ExportMenu />
      </ResponsiveSurfaceProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Export' }));
    const drawer = await screen.findByRole('dialog', { name: 'Export' });
    expect(
      within(drawer).getByRole('button', { name: 'Close' }).closest('[data-slot=header-bar-start]'),
    ).toBeInTheDocument();
    expect(within(drawer).getByRole('heading', { name: 'Export' })).toHaveClass('text-center');
  });
});

describe('a pushed menu page returning focus to its trigger', () => {
  it('should focus the trigger after Back, Escape, a sub-view and a choice, though the tap that opened it focused nothing', async () => {
    render(<Sheet placement='docked' />);
    const trigger = screen.getByRole('button', { name: 'Export' });
    /* A tap on iOS focuses no button: the page cannot learn its trigger from what held focus. */
    const openByTap = async (): Promise<HTMLElement> => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      fireEvent.click(trigger);
      const page = await screen.findByRole('region', { name: 'Export' });
      expect(trigger).not.toHaveFocus();
      return page;
    };
    const expectBackOnTrigger = async (): Promise<void> => {
      await waitFor(() => {
        expect(screen.queryByRole('region', { name: 'Export' })).not.toBeInTheDocument();
      });
      await waitFor(() => {
        expect(trigger).toHaveFocus();
      });
    };

    await openByTap();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await expectBackOnTrigger();

    await openByTap();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await expectBackOnTrigger();

    const page = await openByTap();
    fireEvent.click(within(page).getByRole('button', { name: /More formats/u }));
    await within(page).findByRole('button', { name: /STEP/u });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await within(page).findByRole('button', { name: /STL/u });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await expectBackOnTrigger();

    await openByTap();
    fireEvent.click(screen.getByRole('button', { name: /STL/u }));
    await expectBackOnTrigger();
  });
});
