import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands, page } from 'vitest/browser';
import { ActionButton, ActionsRow } from '#components/actions.js';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList } from '#components/breadcrumb.js';
import { Calendar } from '#components/calendar.js';
import { Collapsible } from '#components/collapsible.js';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    emulateCoarsePointer(coarse: boolean): Promise<void>;
  }
}

/*
 * WP12c's kit controls drawn with the shipped styles in Chromium (Mobile UI Policy, Rules 1 and 2). A phone is 390×844
 * with a coarse pointer; a desktop is 1440×900 with a fine pointer, where nothing changes.
 */

/**
 * The hit area a host's `::after` draws, as offsets from its own border box, measured the way the mobile probe does
 * (`elementsFromPoint` stepping out from the middle of each edge, up to 16px); `undefined` when it draws none. The page
 * takes room around it while it measures, so a step past an edge stays inside the viewport.
 */
const hitArea = (element: Element): { top: number; right: number; bottom: number; left: number } | undefined => {
  const after = getComputedStyle(element, '::after');
  if (after.content === 'none' || after.content === 'normal') {
    return undefined;
  }
  const { padding } = document.body.style;
  document.body.style.padding = '48px';
  const box = element.getBoundingClientRect();
  const midX = box.left + box.width / 2;
  const midY = box.top + box.height / 2;
  const outward = (from: (step: number) => readonly [number, number]): number => {
    let reach = 0;
    for (let step = 1; step <= 16; step += 1) {
      const [top] = document.elementsFromPoint(...from(step));
      if (top === undefined || (top !== element && !element.contains(top))) {
        break;
      }
      reach = step;
    }
    /* `0 -` keeps a zero reach a positive zero. */
    return 0 - reach;
  };
  const area = {
    top: outward((step) => [midX, box.top - step]),
    right: outward((step) => [box.right - 1 + step, midY]),
    bottom: outward((step) => [midX, box.bottom - 1 + step]),
    left: outward((step) => [box.left - step, midY]),
  };
  document.body.style.padding = padding;
  return area;
};

const phone = async (): Promise<void> => {
  await page.viewport(390, 844);
  await commands.emulateCoarsePointer(true);
};

const desktop = async (): Promise<void> => {
  await page.viewport(1440, 900);
  await commands.emulateCoarsePointer(false);
};

const day = new Date(2026, 11, 6);

beforeEach(async () => {
  await phone();
});

afterEach(async () => {
  cleanup();
  await desktop();
});

describe('calendar', () => {
  it('should draw each day and the month buttons at the 36px control size on a phone', () => {
    render(<Calendar mode='single' month={day} selected={day} />);

    const today = screen.getByRole('button', { name: /December 6/ });
    expect(today.getBoundingClientRect().height).toBe(36);
    const previous = screen.getByRole('button', { name: /previous month/i });
    expect(previous.getBoundingClientRect().height).toBe(36);
    expect(getComputedStyle(previous).getPropertyValue('corner-shape')).toMatch(/round|superellipse\(1\)/);
  });

  it('should keep the 32px days on a desktop', async () => {
    await desktop();
    render(<Calendar mode='single' month={day} selected={day} />);

    expect(screen.getByRole('button', { name: /December 6/ }).getBoundingClientRect().height).toBe(32);
    expect(hitArea(screen.getByRole('button', { name: /previous month/i }))).toBeUndefined();
  });
});

describe('actions row', () => {
  it('should give each action half the 8px row gap as its block reach', () => {
    render(
      <Collapsible>
        <ActionsRow slot='recovery-actions'>
          <ActionButton verb='Retry' />
          <ActionButton verb='Open settings' />
        </ActionsRow>
      </Collapsible>,
    );

    const retry = screen.getByRole('button', { name: 'Retry' });
    /* A label wider than 44px grows on the block axis only (Rule 1): 24 + 4 + 4 across the wrapping row's gap. */
    expect(hitArea(retry)).toEqual({ top: -4, right: 0, bottom: -4, left: 0 });
  });
});

describe('breadcrumb', () => {
  it('should grow a link toward 44px under a coarse pointer and draw nothing under a fine one', async () => {
    render(
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href='/projects'>Projects</BreadcrumbLink>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>,
    );

    const link = screen.getByRole('link', { name: 'Projects' });
    /* A 20px line grows 8px above and below; a label wider than 44px grows on the block axis only. */
    expect(hitArea(link)).toMatchObject({ top: -8, bottom: -8, left: 0, right: 0 });

    await desktop();
    expect(hitArea(link)).toBeUndefined();
  });
});
