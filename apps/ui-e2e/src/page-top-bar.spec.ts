import { describe, expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { measureHorizontalOverflow, seriousAxeViolations } from '#support/page-audit.js';

type TopBarGeometry = {
  readonly height: number | undefined;
  readonly overflow: number | undefined;
  readonly title: string | undefined;
  readonly trigger: number | undefined;
  readonly crumb: { readonly height: number; readonly right: number } | undefined;
  /**
   * The page's one `h1`: how many there are and whether it still paints. Below `md` the heading
   * itself is `max-md:sr-only` (absolute 1px box, `clip-path: inset(50%)`), while its count stays.
   */
  readonly headings: number;
  readonly headingPainted: boolean;
  /**
   * The page's primary capsule (Rule 7): its accessible text, its box and the viewport's, and the page scroller's
   * bottom padding that keeps the last row clear of it; and whether the title row's copy still paints.
   */
  readonly action:
    | {
        readonly text: string;
        readonly height: number;
        readonly right: number;
        readonly bottom: number;
        readonly viewportWidth: number;
        readonly viewportHeight: number;
        readonly clearance: number;
      }
    | undefined;
  readonly titleRowActionPainted: boolean;
};

/** The phone top bar's box, its own overflow, its title and its primary targets' sizes. */
const readTopBar = async (): Promise<TopBarGeometry> =>
  target.evaluate(() => {
    const header = document.querySelector<HTMLElement>('main > header');
    const trigger = header?.querySelector('[data-slot=sidebar-trigger]')?.getBoundingClientRect();
    const crumb = header?.querySelector('[data-slot=page-parent-crumb]')?.getBoundingClientRect();
    return {
      height: header?.getBoundingClientRect().height,
      overflow: header ? header.scrollWidth - header.clientWidth : undefined,
      title: header?.querySelector('[data-slot=page-title]')?.textContent ?? undefined,
      trigger: trigger?.height,
      crumb: crumb ? { height: crumb.height, right: crumb.right } : undefined,
      headings: document.querySelectorAll('h1').length,
      headingPainted: (() => {
        const heading = document.querySelector('h1');
        return heading
          ? heading.getBoundingClientRect().width > 1 && getComputedStyle(heading).clipPath !== 'inset(50%)'
          : true;
      })(),
      action: (() => {
        const link = document.querySelector<HTMLElement>('main [data-slot=page-action-bar] a');
        const box = link?.getBoundingClientRect();
        const section = document.querySelector('main > section');
        return link && box && section
          ? {
              text: link.textContent.trim(),
              height: box.height,
              right: box.right,
              bottom: box.bottom,
              viewportWidth: innerWidth,
              viewportHeight: innerHeight,
              clearance: Number.parseFloat(getComputedStyle(section).paddingBottom),
            }
          : undefined;
      })(),
      // The title row's own New project link only.
      titleRowActionPainted:
        document.querySelector<HTMLElement>('main > section [data-slot=new-project-link]')?.checkVisibility() ?? false,
    };
  });

// Rule 6 (PG-NEW-1, PG-PROJ-1): a 52px band with the sidebar toggle or Back at the start and the title centred; Rule 7:
// the page's one action is the bottom trailing capsule.
describe.each([320, 390])('shell page top bar at %ipx', (width) => {
  test('should fit the bar and return from a nested route to its parent', async () => {
    await target.setViewport({ width, height: 720 });
    await target.navigate('/projects/new');
    const crumb = selectors.getByRole('link', { name: 'Back to Projects', exact: true });
    await target.expectVisible(crumb, 60_000);

    const nested = await readTopBar();
    expect(nested).toMatchObject({
      height: 52,
      overflow: 0,
      title: 'New project',
      headings: 1,
      headingPainted: false,
    });
    // A nested page's start slot is Back, a 44px circle, in place of the sidebar toggle.
    expect(nested.trigger).toBeUndefined();
    expect(nested.crumb?.height).toBe(44);
    expect(nested.crumb?.right).toBeLessThanOrEqual(width);
    await expect.poll(measureHorizontalOverflow).toEqual({ document: 0, scroller: 0, offenders: [] });
    expect(await seriousAxeViolations()).toEqual([]);
    await target.screenshot(undefined, `page-top-bar-nested-${width}.png`);

    await target.click(crumb);
    await target.expectUrl(/\/projects$/u);
    await target.expectHidden(selectors.getByRole('link', { name: /^Back to /u }));
    await expect
      .poll(async () => {
        const { title } = await readTopBar();
        return title;
      })
      .toBe('Projects');
    const projects = await readTopBar();
    expect(projects).toMatchObject({ height: 52, overflow: 0, headings: 1, headingPainted: false });
    expect(projects.trigger).toBe(44);
    /* `target.evaluate` returns through the browser-command RPC, which serializes to JSON and drops a property whose
     * value is `undefined`; `toMatchObject({ crumb: undefined })` then fails on the missing key, so absence is checked
     * on its own. */
    expect(projects.crumb).toBeUndefined();
    // PG-PROJ-1, Rule 7: New project is the page's one action, a 44px capsule 16px from the inline end and the bottom,
    // the list keeps its last row clear of it, and the title row's copy is gone (I4).
    const { action } = projects;
    expect(action?.text).toBe('New project');
    expect(action?.height).toBe(44);
    expect((action?.viewportWidth ?? 0) - (action?.right ?? 0)).toBeCloseTo(16, 0);
    expect((action?.viewportHeight ?? 0) - (action?.bottom ?? 0)).toBeCloseTo(16, 0);
    expect(action?.clearance).toBeGreaterThanOrEqual(44 + 32);
    expect(projects.titleRowActionPainted).toBe(false);
    await expect.poll(measureHorizontalOverflow).toEqual({ document: 0, scroller: 0, offenders: [] });
    await target.screenshot(undefined, `page-top-bar-projects-${width}.png`);
  });
});

// D11: from `md` up the phone bar takes no room and New project stays in the title row.
describe('shell page header at 1280px', () => {
  test('should keep /projects headerless with New project in its title row', async () => {
    await target.setViewport({ width: 1280, height: 720 });
    await target.navigate('/projects');
    await target.expectVisible(selectors.getByRole('heading', { level: 1, name: 'Projects' }), 60_000);
    const desktop = await target.evaluate(() => ({
      headerPainted: document.querySelector<HTMLElement>('main > header')?.checkVisibility() ?? false,
      titleRowLinkPainted:
        document.querySelector<HTMLElement>('main > section [data-slot=new-project-link]')?.checkVisibility() ?? false,
      sectionTop: document.querySelector('main > section')?.getBoundingClientRect().top,
    }));
    expect(desktop).toEqual({ headerPainted: false, titleRowLinkPainted: true, sectionTop: 0 });
  });
});
