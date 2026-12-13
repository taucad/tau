import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

/* Characterization (app styling performance, S1): a virtualized phone combobox draws one hairline between each pair of
   rows (`drawer-row-dividers`), each one wrapped by the list in its own `[data-item-index]` element, and drops the two
   hairlines that touch a lit row. Where each hairline is drawn on screen must not move. */

afterEach(() => {
  cleanup();
});

beforeEach(async () => {
  await page.viewport(390, 844);
});

const items = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'];

function Picker(): React.JSX.Element {
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <ComboBoxResponsive
        withVirtualization
        title='Items'
        description='Pick an item'
        groupedItems={[{ name: 'All', items }]}
        getValue={(item) => item}
        renderLabel={(item) => item}
        searchPlaceHolder='Search items'
        onSelect={() => undefined}
      >
        <button type='button'>Open</button>
      </ComboBoxResponsive>
    </ResponsiveSurfaceProvider>
  );
}

/** A hairline drawn by a row's `::before` or `::after`, as its top edge and inline extent in viewport pixels. */
type Line = { readonly top: number; readonly left: number; readonly right: number };

/** Every hairline the rows draw, top to bottom. */
const lines = (rows: readonly HTMLElement[]): Line[] => {
  const found: Line[] = [];
  for (const row of rows) {
    const box = row.getBoundingClientRect();
    for (const pseudo of ['::before', '::after'] as const) {
      const style = getComputedStyle(row, pseudo);
      if (style.content === 'none' || style.borderTopStyle !== 'solid' || style.borderTopWidth !== '1px') {
        continue;
      }
      found.push({
        top: Math.round(box.top + row.clientTop + Number.parseFloat(style.top)),
        left: Math.round(box.left + row.clientLeft + Number.parseFloat(style.left)),
        right: Math.round(box.right - Number.parseFloat(style.right)),
      });
    }
  }
  return found.toSorted((a, b) => a.top - b.top);
};

/** The visible rows, each the list's one-row `[data-item-index]` wrapper's item. */
const openRows = async (): Promise<HTMLElement[]> => {
  render(<Picker />);
  await userEvent.click(screen.getByRole('button', { name: 'Open' }));
  const dialog = await screen.findByRole('dialog');
  await expect.poll(() => dialog.querySelectorAll('[data-item-index] > [data-slot=command-item]').length).toBe(5);
  /* Wait for the sheet to settle, so every measurement reads one layout. */
  let last = Number.NaN;
  await expect
    .poll(
      () => {
        const { top } = dialog.getBoundingClientRect();
        const isSettled = Math.abs(top - last) < 0.5;
        last = top;
        return isSettled;
      },
      { interval: 120, timeout: 3000 },
    )
    .toBe(true);
  return [...dialog.querySelectorAll<HTMLElement>('[data-item-index] > [data-slot=command-item]')];
};

/** Lights one row the way a Radix highlight does, or none: cmdk's own pick of the first row is cleared. */
const light = (rows: readonly HTMLElement[], index: number | undefined): void => {
  for (const [rowIndex, row] of rows.entries()) {
    delete row.dataset['selected'];
    row.toggleAttribute('data-highlighted', rowIndex === index);
  }
};

describe('drawer-row-dividers in a virtualized phone list (characterization)', () => {
  it('draws one hairline in the gap above each row after the first, from the text to the inline padding', async () => {
    const rows = await openRows();
    light(rows, undefined);
    const drawn = lines(rows);
    expect(drawn).toHaveLength(4);
    for (const [index, line] of drawn.entries()) {
      const below = rows[index + 1]!.getBoundingClientRect();
      /* The bottom pixel of the gap above the next row. */
      expect(line.top).toBe(Math.round(below.top) - 1);
      expect(line.left).toBe(Math.round(below.left) + 16);
      expect(line.right).toBe(Math.round(below.right) - 16);
    }
  });

  /* A lit row's band never sits on a line: the hairline above it and the one below it both drop out, as they do in a
     list that is not virtualized. */
  it.each([
    { name: 'first', index: 0, kept: [2, 3, 4] },
    { name: 'middle', index: 2, kept: [1, 4] },
    { name: 'last', index: 4, kept: [1, 2, 3] },
  ])('drops the hairlines on either side of the $name row while it is lit', async ({ index, kept }) => {
    const rows = await openRows();
    light(rows, index);
    const tops = lines(rows).map((line) => line.top);
    expect(tops).toEqual(kept.map((rowIndex) => Math.round(rows[rowIndex]!.getBoundingClientRect().top) - 1));
  });
});
