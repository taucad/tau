import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { KeyShortcut } from '#components/key-shortcut.js';
import {
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from '#components/sidebar.js';

/* Characterization (app styling performance, S1): a sidebar row leaves room for its trailing action, and its shortcut
   hint shows only while the row is hovered or holds keyboard focus (Rule 9). */

afterEach(() => {
  cleanup();
});

beforeEach(async () => {
  await page.viewport(1280, 800);
});

describe('SidebarMenuButton room for an action (characterization)', () => {
  it('keeps its own inline padding without an action', () => {
    render(
      <SidebarProvider>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton>Projects</SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarProvider>,
    );
    expect(getComputedStyle(screen.getByRole('button', { name: 'Projects' })).paddingRight).toBe('6px');
  });

  it('pads its end 32px beside an action, in either tree order', () => {
    for (const isActionFirst of [false, true]) {
      const action = <SidebarMenuAction aria-label='More' />;
      render(
        <SidebarProvider>
          <SidebarMenu>
            <SidebarMenuItem>
              {isActionFirst ? action : undefined}
              <SidebarMenuButton>Projects</SidebarMenuButton>
              {isActionFirst ? undefined : action}
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarProvider>,
      );
      expect(getComputedStyle(screen.getByRole('button', { name: 'Projects' })).paddingRight).toBe('32px');
      cleanup();
    }
  });
});

describe('SidebarMenuButton room for an action in a phone sidebar (characterization)', () => {
  it.each([
    { name: 'without an action', hasAction: false, value: '10px' },
    { name: 'beside an action', hasAction: true, value: '32px' },
  ])('pads its end $value $name', async ({ hasAction, value }) => {
    await page.viewport(390, 844);
    render(
      <SidebarProvider>
        <div data-slot='sidebar'>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton>Projects</SidebarMenuButton>
              {hasAction ? <SidebarMenuAction aria-label='More' /> : undefined}
            </SidebarMenuItem>
          </SidebarMenu>
        </div>
      </SidebarProvider>,
    );
    expect(getComputedStyle(screen.getByRole('button', { name: 'Projects' })).paddingRight).toBe(value);
  });
});

describe('SidebarMenuItem shortcut hint reveal (characterization)', () => {
  function Rows(): React.JSX.Element {
    return (
      <SidebarProvider>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton>
              <span>Search</span>
              <KeyShortcut aria-hidden reveal='row' variant='ghost'>
                ⌘K
              </KeyShortcut>
            </SidebarMenuButton>
            <SidebarMenuAction aria-label='Search options' />
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton>Other</SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <button type='button'>Outside</button>
      </SidebarProvider>
    );
  }

  const opacity = (): string => getComputedStyle(screen.getByText('⌘K')).opacity;

  it('hides the hint at rest and after a pointer focus', async () => {
    render(<Rows />);
    expect(opacity()).toBe('0');
    screen.getByRole('button', { name: 'Outside' }).focus();
    expect(opacity()).toBe('0');
  });

  it('shows the hint while its row holds keyboard focus, on the row button or on its action', async () => {
    render(<Rows />);
    /* The pointer rests off the rows, so only focus can reveal the hint. */
    await userEvent.hover(screen.getByRole('button', { name: 'Outside' }));
    expect(opacity()).toBe('0');
    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Search' }));
    expect(opacity()).toBe('1');
    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Search options' }));
    expect(opacity()).toBe('1');
    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Other' }));
    expect(opacity()).toBe('0');
  });

  it('shows the hint while its row is hovered', async (context) => {
    /* `group-hover:` applies under `(hover: hover)` only, which this shared browser sometimes stops reporting after
       an earlier suite (see `coarsePointerSuites`); the hover reveal is then untestable here. */
    if (!matchMedia('(hover: hover)').matches) {
      context.skip();
    }
    render(<Rows />);
    /* From off the rows: a pointer already resting where the row renders moves nowhere, so it would not hover it. */
    await userEvent.hover(screen.getByRole('button', { name: 'Outside' }));
    await expect.poll(opacity).toBe('0');
    await userEvent.hover(screen.getByRole('button', { name: 'Search' }));
    /* The pointer's hover lands with the next frame. */
    await expect.poll(opacity).toBe('1');
    await userEvent.hover(screen.getByRole('button', { name: 'Outside' }));
    await expect.poll(opacity).toBe('0');
  });

  it('keeps a row hint hidden outside any row', () => {
    render(
      <KeyShortcut aria-hidden reveal='row'>
        ⌘K
      </KeyShortcut>,
    );
    expect(opacity()).toBe('0');
  });
});
