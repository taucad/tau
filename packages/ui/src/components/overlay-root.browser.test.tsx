import '#components/select.browser.css';
import * as React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { OverlayPortal, OverlayRoot } from '#components/overlay-root.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '#components/dropdown-menu.js';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '#components/context-menu.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '#components/dialog.js';
import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogTitle } from '#components/alert-dialog.js';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '#components/tooltip.js';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '#components/hover-card.js';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '#components/sheet.js';

/*
 * R1 (I4): every overlay mounts in the one overlay root and opening or closing one writes nothing at document level: no
 * `<style>` in `<head>`, no inline style or attribute on `<body>`, no new child of `<body>`. Menus are non-modal with a
 * backdrop, so an outside press still only closes them (I6 keeps keyboard and focus behaviour).
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/**
 * The application's shape: the app first, the overlay root after it, both children of `<body>`. The host keeps
 * `pointer-events: auto`, as the app's `global.css` rule gives every child of `<body>` but the overlay root, so a modal
 * surface's `pointer-events: none` on `<body>` does not reach the page and only a backdrop or overlay stops an outside
 * press.
 */
const renderApp = (app: React.ReactNode): HTMLElement => {
  const host = document.createElement('div');
  host.style.pointerEvents = 'auto';
  document.body.append(host);
  render(
    <>
      {app}
      <OverlayRoot />
    </>,
    { container: host },
  );
  const root = host.querySelector<HTMLElement>('[data-slot="overlay-root"]');
  if (root === null) {
    throw new Error('The overlay root did not render.');
  }
  return root;
};

type DocumentWrites = {
  readonly styles: number;
  readonly bodyStyle: string | undefined;
  readonly bodyChildren: number;
};

const documentState = (): DocumentWrites => ({
  styles: document.head.querySelectorAll('style').length,
  bodyStyle: document.body.getAttribute('style') ?? undefined,
  bodyChildren: document.body.children.length,
});

/** Records every attribute and child change made to `<head>` and `<body>` themselves while an overlay is used. */
const recordDocumentWrites = (): { readonly take: () => string[] } => {
  const writes: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.target === document.head || record.target === document.body) {
        writes.push(`${(record.target as Element).tagName.toLowerCase()} ${record.type} ${record.attributeName ?? ''}`);
      }
    }
  });
  observer.observe(document.head, { childList: true, attributes: true });
  observer.observe(document.body, { childList: true, attributes: true });
  return {
    take() {
      observer.takeRecords();
      observer.disconnect();
      return writes;
    },
  };
};

const AccountMenu = ({ onOutside }: { readonly onOutside?: () => void }): React.JSX.Element => (
  <>
    <button type='button' onClick={onOutside}>
      Outside
    </button>
    <DropdownMenu isResponsive={false}>
      <DropdownMenuTrigger>Account</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Settings</DropdownMenuItem>
        <DropdownMenuItem>Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </>
);

describe('dropdown menu in the overlay root', () => {
  it('should open and close in the overlay root without writing to the document', async () => {
    const root = renderApp(<AccountMenu />);
    const before = documentState();
    const writes = recordDocumentWrites();

    await userEvent.click(screen.getByRole('button', { name: 'Account' }));
    const menu = await screen.findByRole('menu');
    expect(root.contains(menu)).toBe(true);
    expect(documentState()).toEqual(before);
    expect(screen.getByRole('button', { name: 'Outside' }).closest('[aria-hidden]')).toBeNull();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
    expect(documentState()).toEqual(before);
    expect(writes.take()).toEqual([]);
  });

  it('should close on an outside press without activating what is under it, and return focus to the trigger', async () => {
    const onOutside = vi.fn();
    const root = renderApp(<AccountMenu onOutside={onOutside} />);
    const trigger = screen.getByRole('button', { name: 'Account' });
    await userEvent.click(trigger);
    await screen.findByRole('menu');
    expect(root.querySelector('[data-slot="overlay-backdrop"]')).not.toBeNull();

    // `force`: the backdrop covers the button, which is the point; the press lands on the backdrop.
    await userEvent.click(screen.getByRole('button', { name: 'Outside' }), { force: true });
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
    expect(onOutside).not.toHaveBeenCalled();
    expect(root.querySelector('[data-slot="overlay-backdrop"]')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('should keep keyboard navigation, Escape and focus return', async () => {
    renderApp(<AccountMenu />);
    const trigger = screen.getByRole('button', { name: 'Account' });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(menu).toHaveAttribute('aria-labelledby', trigger.id);
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Settings' }));
    });
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Sign out' }));
    await userEvent.keyboard('{Tab}');
    expect(menu.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  /*
   * The accessibility tree of an open non-modal menu. The rest of the page stays reachable on purpose: the WAI-ARIA
   * menu button pattern makes a menu a popup of its button, not a modal surface. `aria-modal` belongs to `dialog` and
   * `alertdialog` and is not a property of `menu`, so the menu takes none; it owns focus while open (it takes focus,
   * Tab stays in it, Escape returns to the button), and a screen reader's virtual cursor may still leave it, as it
   * may leave any native menu. Radix's modal menu hid every sibling with `aria-hidden`, a document-level write (I4).
   */
  it('should expose the open menu to assistive technology as a menu of its button, leaving the page reachable', async () => {
    renderApp(<AccountMenu />);
    const button = page.getByRole('button', { name: 'Account' });
    await expect.element(button).toHaveAttribute('aria-haspopup', 'menu');
    await expect.element(button).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(button);
    const menu = page.getByRole('menu', { name: 'Account' });
    await expect.element(menu).toBeVisible();
    await expect.element(button).toHaveAttribute('aria-expanded', 'true');
    await expect.element(button).toHaveAttribute('aria-controls', menu.element().id);
    expect(menu.element()).not.toHaveAttribute('aria-modal');
    expect(
      page
        .getByRole('menuitem')
        .elements()
        .map((item) => item.textContent),
    ).toEqual(['Settings', 'Sign out']);
    // A pointer open focuses the menu itself (a keyboard open its first item, above), so a screen reader announces it.
    await expect.element(menu).toHaveFocus();
    // The page is not hidden from the accessibility tree: no sibling takes `aria-hidden`.
    await expect.element(page.getByRole('button', { name: 'Outside' })).toBeInTheDocument();
    // The backdrop is presentational and outside the tree.
    expect(document.querySelector('[data-slot="overlay-backdrop"]')).toHaveAttribute('aria-hidden', 'true');
  });

  it('should leave a menu whose caller passes modal={false} without a backdrop, so an outside press goes through', async () => {
    const onOutside = vi.fn();
    const root = renderApp(
      <>
        <button type='button' onClick={onOutside}>
          Outside
        </button>
        <DropdownMenu isResponsive={false} modal={false}>
          <DropdownMenuTrigger>Mode</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Agent</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Mode' }));
    await screen.findByRole('menu');
    expect(root.querySelector('[data-slot="overlay-backdrop"]')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Outside' }));
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
    expect(onOutside).toHaveBeenCalledOnce();
  });
});

describe('context menu in the overlay root', () => {
  it('should open in the overlay root without writing to the document and close on an outside press alone', async () => {
    const onOutside = vi.fn();
    const root = renderApp(
      <>
        <button type='button' onClick={onOutside}>
          Outside
        </button>
        <ContextMenu>
          <ContextMenuTrigger>Tab</ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem>Close tab</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </>,
    );
    const before = documentState();
    const writes = recordDocumentWrites();
    await userEvent.click(screen.getByText('Tab'), { button: 'right' });
    const menu = await screen.findByRole('menu');
    expect(root.contains(menu)).toBe(true);
    expect(documentState()).toEqual(before);

    await userEvent.click(screen.getByRole('button', { name: 'Outside' }), { force: true });
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
    expect(onOutside).not.toHaveBeenCalled();
    expect(documentState()).toEqual(before);
    expect(writes.take()).toEqual([]);
  });
});

describe('other overlays in the overlay root', () => {
  it('should mount a popover, tooltip and hover card in the overlay root', async () => {
    const root = renderApp(
      <TooltipProvider delayDuration={0}>
        <Popover>
          <PopoverTrigger>Model</PopoverTrigger>
          <PopoverContent>Model list</PopoverContent>
        </Popover>
        <Tooltip>
          <TooltipTrigger>Help</TooltipTrigger>
          <TooltipContent>Help text</TooltipContent>
        </Tooltip>
        <HoverCard open>
          <HoverCardTrigger>Card</HoverCardTrigger>
          <HoverCardContent>Card text</HoverCardContent>
        </HoverCard>
      </TooltipProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Model' }));
    expect(root.contains(await screen.findByText('Model list'))).toBe(true);
    await userEvent.hover(screen.getByRole('button', { name: 'Help' }));
    expect(root.contains(await screen.findByRole('tooltip'))).toBe(true);
    expect(root.contains(screen.getByText('Card text'))).toBe(true);
  });

  it.each([
    [
      'dialog',
      <Dialog key='dialog' defaultOpen>
        <DialogContent>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Preferences</DialogDescription>
        </DialogContent>
      </Dialog>,
      'Preferences',
    ],
    [
      'alert dialog',
      <AlertDialog key='alert' defaultOpen>
        <AlertDialogContent>
          <AlertDialogTitle>Delete project?</AlertDialogTitle>
          <AlertDialogAction>Delete</AlertDialogAction>
        </AlertDialogContent>
      </AlertDialog>,
      'Delete project?',
    ],
    [
      'sheet',
      <Sheet key='sheet' defaultOpen>
        <SheetContent>
          <SheetTitle>Files</SheetTitle>
          <SheetDescription>Project files</SheetDescription>
        </SheetContent>
      </Sheet>,
      'Project files',
    ],
  ])(
    'should mount a %s in the overlay root with no scroll-lock style or new child of <body>',
    async (_name, overlay, text) => {
      const before = document.body.children.length;
      const styles = document.head.querySelectorAll('style').length;
      // The app's own host is the one new child of <body>.
      const root = renderApp(overlay);
      expect(root.contains(await screen.findByText(text))).toBe(true);
      expect(document.head.querySelectorAll('style')).toHaveLength(styles);
      expect(document.body).not.toHaveAttribute('data-scroll-locked');
      expect(document.body.children.length).toBe(before + 1);
    },
  );

  it('should keep the scroll lock and the focus guards on <body> in a document without an overlay root', async () => {
    // A scrolling page that renders no overlay root, such as the docs site: the patched dependencies keep their own
    // behaviour there, so its document still stops scrolling under a dialog.
    render(
      <Dialog defaultOpen>
        <DialogContent>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Preferences</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    await screen.findByRole('dialog');
    expect(document.querySelector('[data-slot="overlay-root"]')).toBeNull();
    expect(document.body).toHaveAttribute('data-scroll-locked');
    expect(document.body.firstElementChild).toHaveAttribute('data-radix-focus-guard');
    expect(document.body.lastElementChild).toHaveAttribute('data-radix-focus-guard');
  });

  it('should mount a select in the overlay root behind a backdrop, so an outside press only closes it', async () => {
    const onOutside = vi.fn();
    const root = renderApp(
      <>
        <button type='button' onClick={onOutside}>
          Outside
        </button>
        <Select defaultValue='mm'>
          <SelectTrigger aria-label='Units'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position='popper'>
            <SelectItem value='mm'>Millimetres</SelectItem>
            <SelectItem value='in'>Inches</SelectItem>
          </SelectContent>
        </Select>
      </>,
    );
    const styles = document.head.querySelectorAll('style').length;
    await userEvent.click(screen.getByRole('combobox', { name: 'Units' }));
    const listbox = await screen.findByRole('listbox');
    expect(root.contains(listbox)).toBe(true);
    expect(document.head.querySelectorAll('style')).toHaveLength(styles);
    expect(root.querySelector('[data-slot="overlay-backdrop"]')).not.toBeNull();

    // The host keeps `pointer-events: auto`, so Radix's write on <body> does not stop the press: the backdrop does.
    expect(getComputedStyle(screen.getByText('Outside')).pointerEvents).toBe('auto');
    // The open select hides the rest of the page from assistive technology, so the button is found by its text.
    await userEvent.click(screen.getByText('Outside'), { force: true });
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });
    expect(onOutside).not.toHaveBeenCalled();
  });

  it('should keep an outside press on an open dialog from reaching the page, through its overlay alone', async () => {
    const onOutside = vi.fn();
    renderApp(
      <>
        <button type='button' onClick={onOutside}>
          Outside
        </button>
        <Dialog defaultOpen>
          <DialogContent>
            <DialogTitle>Settings</DialogTitle>
            <DialogDescription>Preferences</DialogDescription>
          </DialogContent>
        </Dialog>
      </>,
    );
    await screen.findByRole('dialog');
    // The host keeps `pointer-events: auto`, so Radix's write on <body> does not stop the press: the overlay does.
    expect(getComputedStyle(screen.getByText('Outside')).pointerEvents).toBe('auto');
    await userEvent.click(screen.getByText('Outside'), { force: true });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(onOutside).not.toHaveBeenCalled();
  });
});

describe('a persistent layer portalled with OverlayPortal', () => {
  /** A full-screen layer at the overlays' z-index, mounted for the app's life, as the phone sidebar is. */
  const Layer = ({ children }: { readonly children: React.ReactNode }) => (
    <OverlayPortal>
      <div data-testid='layer' className='fixed inset-0 z-50 bg-background'>
        {children}
      </div>
    </OverlayPortal>
  );

  it('should mount in the overlay root, so a sheet opened from it shows above it', async () => {
    const OpensSheet = () => {
      const [isOpen, setIsOpen] = React.useState(false);
      return (
        <Layer>
          <button
            type='button'
            onClick={() => {
              setIsOpen(true);
            }}
          >
            Search
          </button>
          <Sheet open={isOpen} onOpenChange={setIsOpen}>
            <SheetContent side='bottom'>
              <SheetTitle>Search sheet</SheetTitle>
              <SheetDescription>Opened from the layer</SheetDescription>
            </SheetContent>
          </Sheet>
        </Layer>
      );
    };
    const root = renderApp(<OpensSheet />);
    expect(root.contains(screen.getByTestId('layer'))).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    const sheet = await screen.findByRole('dialog', { name: 'Search sheet' });
    /* Polled, since the sheet slides in: once it settles, the point at its middle is the sheet's, not the layer's. */
    await expect
      .poll(() => {
        const box = sheet.getBoundingClientRect();
        return sheet.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      })
      .toBe(true);
  });
});
