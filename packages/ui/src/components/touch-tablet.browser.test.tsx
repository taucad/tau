import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands, page } from 'vitest/browser';
import { Command, CommandGroup, CommandItem, CommandList } from '#components/command.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '#components/dialog.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '#components/dropdown-menu.js';
import { SearchInput } from '#components/search-input.js';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
} from '#components/sidebar.js';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    emulateCoarsePointer(coarse: boolean): Promise<void>;
  }
}

/*
 * A touch tablet is `md` up under a coarse pointer (Mobile UI Policy, Rule 10): desktop layout and near-desktop drawn
 * sizes, with hit areas that fill the room their neighbours leave, up to Rule 1's 44px, and never overlap. These read what a tap reaches the way the mobile probe does
 * (`apps/ui-e2e/src/support/mobile-probe.ts`): `elementsFromPoint` stepping out from each edge of the drawn box, and a
 * point one pixel inside each edge, which must reach the control itself. A desktop is 1440×900 with a fine pointer,
 * where nothing reaches past its drawn box.
 */

const touchTarget = 44;
/* A touch tablet's list keeps the desktop's density: 32px rows 2px apart, each reaching 1px into the gap, so the
   targets tile the 34px pitch (Rule 10; WCAG 2.5.8 asks for 24). */
const tabletRowHeight = 32;
const tabletRowPitch = 34;

const tablet = async (): Promise<void> => {
  await page.viewport(1024, 768);
  await commands.emulateCoarsePointer(true);
};

const phone = async (): Promise<void> => {
  await page.viewport(390, 844);
  await commands.emulateCoarsePointer(true);
};

const desktop = async (): Promise<void> => {
  await page.viewport(1440, 900);
  await commands.emulateCoarsePointer(false);
};

/** Whether a tap at a point lands on the control or inside it. */
const reaches = (control: Element, x: number, y: number): boolean => {
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) {
    return false;
  }
  const [top] = document.elementsFromPoint(x, y);
  return top !== undefined && (top === control || control.contains(top));
};

/** How far past an edge a tap still reaches the control, one pixel at a time, up to 16px (the probe's limit). */
const outward = (control: Element, from: (step: number) => readonly [number, number]): number => {
  let reach = 0;
  for (let step = 1; step <= 16; step += 1) {
    const [x, y] = from(step);
    if (!reaches(control, x, y)) {
      break;
    }
    reach = step;
  }
  return reach;
};

/** The box a tap reaches, as the probe measures it. */
const hitBox = (control: Element): { width: number; height: number } => {
  const box = control.getBoundingClientRect();
  const midX = box.left + box.width / 2;
  const midY = box.top + box.height / 2;
  const top = outward(control, (step) => [midX, box.top - step]);
  const right = outward(control, (step) => [box.right - 1 + step, midY]);
  const bottom = outward(control, (step) => [midX, box.bottom - 1 + step]);
  const left = outward(control, (step) => [box.left - step, midY]);
  return { width: box.width + left + right, height: box.height + top + bottom };
};

/** Whether a tap one pixel inside each edge of the drawn box reaches the control (top, right, bottom, left). */
const edgesReach = (control: Element): boolean[] => {
  const box = control.getBoundingClientRect();
  const midX = box.left + box.width / 2;
  const midY = box.top + box.height / 2;
  return [
    reaches(control, midX, box.top + 1),
    reaches(control, box.right - 2, midY),
    reaches(control, midX, box.bottom - 2),
    reaches(control, box.left + 1, midY),
  ];
};

/** Waits for the open animation, so the dialog is measured at its resting size. */
const settled = async (): Promise<void> => {
  await Promise.all(document.getAnimations().map(async (animation) => animation.finished));
};

/** The desktop sidebar as the app draws it: the pinned rows, a project with one nested chat, and the resize rail. */
const AppSidebar = (): React.JSX.Element => (
  <SidebarProvider>
    <Sidebar>
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu>
            {['New', 'Search', 'Projects', 'More'].map((label) => (
              <SidebarMenuItem key={label}>
                <SidebarMenuButton>{label}</SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarMenu className='gap-0.5'>
            <SidebarMenuItem>
              <SidebarMenuButton>Bracket</SidebarMenuButton>
              {/* The app's chat list narrows the nested list's gaps; touch keeps them. */}
              <SidebarMenuSub className='mt-0.5 gap-0.5 py-0'>
                <SidebarMenuSubItem>
                  <SidebarMenuButton>First chat</SidebarMenuButton>
                </SidebarMenuSubItem>
                <SidebarMenuSubItem>
                  <SidebarMenuButton>Second chat</SidebarMenuButton>
                </SidebarMenuSubItem>
              </SidebarMenuSub>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  </SidebarProvider>
);

const sidebarRows = ['New', 'Search', 'Projects', 'More', 'Bracket', 'First chat', 'Second chat'];

beforeEach(async () => {
  await tablet();
});

afterEach(async () => {
  cleanup();
  await desktop();
});

describe('desktop sidebar on a touch tablet', () => {
  it('should draw 32px rows whose taps fill the 34px pitch and only reach that row', () => {
    render(<AppSidebar />);

    for (const name of sidebarRows) {
      const row = screen.getByRole('button', { name });
      expect.soft(row.getBoundingClientRect().height, name).toBe(tabletRowHeight);
      expect.soft(hitBox(row).height, name).toBe(tabletRowPitch);
      expect.soft(edgesReach(row), name).toEqual([true, true, true, true]);
    }
  });

  it('should not draw the resize rail over the rows under a coarse pointer', () => {
    render(<AppSidebar />);

    const rail = document.querySelector('[data-slot="sidebar-rail"]')!;
    expect(getComputedStyle(rail).display).toBe('none');
  });

  it('should keep the fine-pointer rows, their gaps and the rail on a desktop', async () => {
    await desktop();
    render(<AppSidebar />);

    const rows = sidebarRows.map((name) => screen.getByRole('button', { name }).getBoundingClientRect());
    for (const row of rows) {
      expect.soft(row.height).toBe(28);
    }
    /* The pinned rows sit 2px apart, and the nested list keeps the app's 2px gaps. */
    expect(rows[1]!.top - rows[0]!.bottom).toBe(2);
    expect(rows[6]!.top - rows[5]!.bottom).toBe(2);
    const rail = document.querySelector('[data-slot="sidebar-rail"]')!;
    expect(getComputedStyle(rail).display).toBe('flex');
  });
});

describe('sidebar menu outside a sidebar on a touch tablet', () => {
  /* The Settings dialog's navigation is a sidebar menu in a dialog, not in the app's sidebar. */
  it('should give each 32px navigation row a tap that fills the 34px pitch and only reaches that row', () => {
    render(
      <SidebarProvider>
        {/* The dialog's column pads the menu; at the viewport's edge a tap past the row could not be measured. */}
        <SidebarMenu className='p-4'>
          {['General', 'Account', 'Security'].map((label) => (
            <SidebarMenuItem key={label}>
              <SidebarMenuButton>{label}</SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarProvider>,
    );

    for (const name of ['General', 'Account', 'Security']) {
      const row = screen.getByRole('button', { name });
      expect.soft(row.getBoundingClientRect().height, name).toBe(tabletRowHeight);
      expect.soft(hitBox(row).height, name).toBe(tabletRowPitch);
      expect.soft(edgesReach(row), name).toEqual([true, true, true, true]);
    }
  });
});

describe('dialog close on a touch tablet', () => {
  const OpenDialog = (): React.JSX.Element => (
    <Dialog open>
      <DialogContent>
        <DialogTitle>Settings</DialogTitle>
        <DialogDescription>Preferences</DialogDescription>
      </DialogContent>
    </Dialog>
  );

  it('should give the 28px close a 44px tap', async () => {
    render(<OpenDialog />);
    await settled();

    const close = screen.getByRole('button', { name: 'Close' });
    expect(close.getBoundingClientRect().height).toBe(28);
    const hit = hitBox(close);
    expect(hit.width).toBeGreaterThanOrEqual(touchTarget);
    expect(hit.height).toBeGreaterThanOrEqual(touchTarget);
    expect(edgesReach(close)).toEqual([true, true, true, true]);
  });

  it('should keep the close to its drawn box on a desktop', async () => {
    await desktop();
    render(<OpenDialog />);
    await settled();

    expect(hitBox(screen.getByRole('button', { name: 'Close' }))).toEqual({ width: 28, height: 28 });
  });
});

/*
 * The rows and fields that open over a touch tablet's layout follow compact touch too (Rule 10, the owner's decision of
 * 2026-12-08): a menu or command row is the 32px compact row and a page search field keeps the desktop's 32px, each a
 * target of at least 24px (WCAG 2.5.8). A phone keeps the 44px rows and field (Rule 2); a desktop keeps its own.
 */
describe('menus and fields on a touch tablet', () => {
  const menuRows = ['Community', 'Convert', 'Import'];

  const OpenMenu = (): React.JSX.Element => (
    <DropdownMenu open>
      <DropdownMenuTrigger>More</DropdownMenuTrigger>
      <DropdownMenuContent>
        {menuRows.map((label) => (
          <DropdownMenuItem key={label}>{label}</DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const Commands = (): React.JSX.Element => (
    <Command>
      <CommandList>
        <CommandGroup heading='Projects'>
          {menuRows.map((label) => (
            <CommandItem key={label}>{label}</CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );

  const PageSearch = (): React.JSX.Element => (
    <SearchInput controlSize='chrome' aria-label='Search projects' value='' onClear={() => undefined} />
  );

  const commandRowHeights = (): number[] =>
    [...document.querySelectorAll('[data-slot="command-item"]')].map((row) => row.getBoundingClientRect().height);

  it('should draw a menu row as the 32px compact row', async () => {
    render(<OpenMenu />);
    await settled();

    for (const name of menuRows) {
      expect.soft(screen.getByRole('menuitem', { name }).getBoundingClientRect().height, name).toBe(tabletRowHeight);
    }
  });

  it('should draw a command row as the 32px compact row', () => {
    render(<Commands />);

    expect(commandRowHeights()).toEqual([tabletRowHeight, tabletRowHeight, tabletRowHeight]);
  });

  it('should keep a page search field at the desktop height with 16px text', () => {
    render(<PageSearch />);

    const field = screen.getByRole('searchbox', { name: 'Search projects' });
    expect(field.getBoundingClientRect().height).toBe(32);
    expect(getComputedStyle(field).fontSize).toBe('16px');
  });

  it('should keep the 44px command row and search field on a phone', async () => {
    await phone();
    render(
      <>
        <Commands />
        <PageSearch />
      </>,
    );

    expect(commandRowHeights()).toEqual([touchTarget, touchTarget, touchTarget]);
    expect(screen.getByRole('searchbox', { name: 'Search projects' }).getBoundingClientRect().height).toBe(touchTarget);
  });

  it('should keep the desktop menu row, command row and search field under a fine pointer', async () => {
    await desktop();
    render(
      <>
        <OpenMenu />
        <Commands />
        <PageSearch />
      </>,
    );
    await settled();

    for (const name of menuRows) {
      expect.soft(screen.getByRole('menuitem', { name }).getBoundingClientRect().height, name).toBeLessThan(28);
    }
    for (const height of commandRowHeights()) {
      expect.soft(height).toBeLessThan(28);
    }
    expect(screen.getByRole('searchbox', { name: 'Search projects' }).getBoundingClientRect().height).toBe(32);
  });
});
