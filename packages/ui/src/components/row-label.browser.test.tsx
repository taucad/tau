import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { Link, Lock } from 'lucide-react';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import { DrawerList, drawerRowAttributes, drawerRowClass } from '#components/drawer.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSwitchItem,
  DropdownMenuTrigger,
} from '#components/dropdown-menu.js';
import { RowLabel } from '#components/row-label.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

/*
 * A row's description starts where its title starts, never under its icon or at the row's edge: in a desktop menu, in
 * a phone drawer's rows and in a phone picker, with and without an icon. A long description wraps inside that column.
 */

afterEach(() => {
  cleanup();
});

const longDescription =
  'Anyone with the link can open a read-only copy of this project, and it keeps working after you change it';

/** The left edges of a label's title, description and its description's lines, the icon's right edge, and how many lines the description takes. */
const edgesOf = (
  label: Element,
): { title: number; description: number; lineLeft: number; icon?: number; lines: number } => {
  const title = label.querySelector('[data-slot=row-label-title]')!.getBoundingClientRect();
  const description = label.querySelector('[data-slot=row-label-description]')!;
  const icon = label.querySelector(':scope > svg')?.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(description);
  const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
  const lineLefts = [...range.getClientRects()].map((rect) => rect.left);
  return {
    title: title.left,
    description: description.getBoundingClientRect().left,
    lineLeft: Math.min(...lineLefts),
    ...(icon === undefined ? {} : { icon: icon.right }),
    lines,
  };
};

const labelsIn = (root: ParentNode): Element[] => [...root.querySelectorAll('[data-slot=row-label]')];

/** The divider a row draws above itself starts at its left edge plus the pseudo-element's `left`. */
const dividerStart = (row: Element): number =>
  row.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(row, '::before').left);

describe('RowLabel', () => {
  it('should start the description at the title in a desktop menu, with and without an icon', async () => {
    await page.viewport(1280, 800);
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent className='w-64'>
          <DropdownMenuItem>
            <RowLabel icon={<Link />} description={longDescription}>
              Public link
            </RowLabel>
          </DropdownMenuItem>
          <DropdownMenuItem>
            <RowLabel description='No icon, so the description starts at the row text'>Plain</RowLabel>
          </DropdownMenuItem>
          <DropdownMenuSwitchItem icon={<Lock />} description='Only people you invite' isChecked={false}>
            Private
          </DropdownMenuSwitchItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const menu = await screen.findByRole('menu');
    const labels = labelsIn(menu);
    expect(labels).toHaveLength(3);
    for (const label of labels) {
      const edges = edgesOf(label);
      expect(edges.description).toBeCloseTo(edges.title, 0);
      expect(edges.lineLeft).toBeCloseTo(edges.title, 0);
      if (edges.icon !== undefined) {
        expect(edges.description).toBeGreaterThan(edges.icon);
      }
    }
    // The long description wraps, and every line stays in the title's column.
    const [described] = labels;
    expect(edgesOf(described!).lines).toBeGreaterThan(1);
  });

  it('should start the description and the divider at the title in a drawer’s rows', async () => {
    await page.viewport(390, 844);
    render(
      <DrawerList>
        <button type='button' {...drawerRowAttributes} className={`relative flex items-center ${drawerRowClass}`}>
          <RowLabel icon={<Link />} description={longDescription}>
            Public link
          </RowLabel>
        </button>
        <button type='button' {...drawerRowAttributes} className={`relative flex items-center ${drawerRowClass}`}>
          <RowLabel icon={<Lock />} description='Only people you invite'>
            Private
          </RowLabel>
        </button>
        <button type='button' {...drawerRowAttributes} className={`relative flex items-center ${drawerRowClass}`}>
          <RowLabel description='No icon'>Plain</RowLabel>
        </button>
      </DrawerList>,
    );
    const rows = screen.getAllByRole('button');
    for (const row of rows) {
      const edges = edgesOf(labelsIn(row)[0]!);
      expect(edges.description).toBeCloseTo(edges.title, 0);
    }
    const [first, second, third] = rows;
    // Rows with an icon start their text on one line, and the divider starts there.
    expect(edgesOf(labelsIn(second!)[0]!).title).toBeCloseTo(edgesOf(labelsIn(first!)[0]!).title, 0);
    expect(Math.abs(dividerStart(second!) - edgesOf(labelsIn(second!)[0]!).title)).toBeLessThanOrEqual(1);
    // A row without an icon starts its text, and its divider, at the row's inset.
    expect(Math.abs(dividerStart(third!) - edgesOf(labelsIn(third!)[0]!).title)).toBeLessThanOrEqual(1);
  });

  it('should start the description at the title in a phone picker, and its divider at the text', async () => {
    await page.viewport(390, 844);
    const methods = [
      { id: 'link', label: 'Public link', description: longDescription, icon: Link },
      { id: 'private', label: 'Private', description: 'Only people you invite', icon: Lock },
    ] as const;
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <ComboBoxResponsive<(typeof methods)[number]>
          title='Share with'
          description='Pick a kind of link'
          groupedItems={[{ name: 'Share with', items: [...methods] }]}
          isSearchEnabled={false}
          getValue={(method) => method.id}
          renderLabel={(method) => {
            const Icon = method.icon;
            return (
              <RowLabel icon={<Icon aria-hidden />} description={method.description}>
                {method.label}
              </RowLabel>
            );
          }}
          onSelect={() => undefined}
        >
          <button type='button'>Open</button>
        </ComboBoxResponsive>
      </ResponsiveSurfaceProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(2);
    for (const option of options) {
      const edges = edgesOf(labelsIn(option)[0]!);
      expect(edges.description).toBeCloseTo(edges.title, 0);
      expect(edges.description).toBeGreaterThan(edges.icon!);
    }
    expect(edgesOf(labelsIn(options[0]!)[0]!).lines).toBeGreaterThan(1);
    const [, second] = options;
    expect(Math.abs(dividerStart(second!) - edgesOf(labelsIn(second!)[0]!).title)).toBeLessThanOrEqual(1);
  });
});
