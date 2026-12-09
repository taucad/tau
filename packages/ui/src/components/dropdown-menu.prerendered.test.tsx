import { useState } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';

/** Counts each new instance of the probe, a row of the menu's root view. */
const probe = { mounts: 0 };

function MountProbe(): React.JSX.Element {
  useState(() => {
    probe.mounts += 1;
    return probe.mounts;
  });
  return <DropdownMenuItem>Probe</DropdownMenuItem>;
}

function PrerenderedMenu({ isModal }: { readonly isModal?: boolean }): React.JSX.Element {
  return (
    <>
      <button type='button'>Outside menu</button>
      <DropdownMenu modal={isModal}>
        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
        <DropdownMenuContent isPrerendered>
          <MountProbe />
          <DropdownMenuItem>Rename</DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <span>Quick export</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem>STL</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** Waits one task: a menu returns focus, and the next copy renders while idle, a task after it closes. */
const nextTask = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

describe('DropdownMenuContent isPrerendered', () => {
  beforeEach(() => {
    probe.mounts = 0;
  });

  it('should render nothing before the first open', async () => {
    render(<PrerenderedMenu />);
    await nextTask();

    expect(probe.mounts).toBe(0);
    expect(document.querySelector('[data-slot=dropdown-menu-content]')).toBeNull();
    expect(document.querySelector('[data-slot=overlay-backdrop]')).toBeNull();
  });

  it('should keep a hidden fresh copy after a close and reveal it on the next open without mounting', async () => {
    const user = userEvent.setup();
    render(<PrerenderedMenu />);
    const trigger = screen.getByRole('button', { name: 'Actions' });
    await user.click(trigger);
    expect(probe.mounts).toBe(1);

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await nextTask();
    expect(trigger).toHaveFocus();
    // One fresh copy, kept in the document but hidden, with its backdrop before it.
    expect(probe.mounts).toBe(2);
    const contents = document.querySelectorAll('[data-slot=dropdown-menu-content]');
    expect(contents).toHaveLength(1);
    const backdrop = document.querySelector('[data-slot=overlay-backdrop]');
    expect(backdrop?.compareDocumentPosition(contents[0]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(contents[0]).not.toBeVisible();

    await user.click(trigger);
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Probe' })).toBeVisible();
    expect(probe.mounts).toBe(2);
  });

  it('should reopen at the root view after an outside press closed it in a sub-view', async () => {
    const user = userEvent.setup();
    render(<PrerenderedMenu />);
    const trigger = screen.getByRole('button', { name: 'Actions' });
    await user.click(trigger);
    await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Quick export' }));
    expect(screen.getByRole('menuitem', { name: 'STL' })).toBeVisible();

    await user.click(document.body);
    await waitFor(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });
    await nextTask();

    act(() => {
      trigger.focus();
    });
    await user.keyboard('{Enter}');
    const menu = screen.getByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'STL' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(within(menu).getByRole('menuitem', { name: 'Probe' })).toHaveFocus();
    });
    await user.keyboard('{ArrowDown}');
    expect(within(menu).getByRole('menuitem', { name: 'Rename' })).toHaveFocus();
  });

  it('should be ignored by a modal menu, which mounts its content on each open', async () => {
    const user = userEvent.setup();
    render(<PrerenderedMenu isModal />);
    const trigger = screen.getByRole('button', { name: 'Actions' });
    await user.click(trigger);
    await user.keyboard('{Escape}');
    await nextTask();
    expect(document.querySelector('[data-slot=dropdown-menu-content]')).toBeNull();

    await user.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(probe.mounts).toBe(2);
  });
});
