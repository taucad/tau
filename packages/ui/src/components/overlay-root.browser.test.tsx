import '#components/select.browser.css';
import * as React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { OverlayRoot } from '#components/overlay-root.js';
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

/** The application's shape: the app first, the overlay root after it, both children of `<body>`. */
const renderApp = (app: React.ReactNode): HTMLElement => {
  const host = document.createElement('div');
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

    // The open select hides the rest of the page from assistive technology, so the button is found by its text.
    await userEvent.click(screen.getByText('Outside'), { force: true });
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });
    expect(onOutside).not.toHaveBeenCalled();
  });
});
