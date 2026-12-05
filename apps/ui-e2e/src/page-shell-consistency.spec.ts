import { describe, expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import { waitForRenderedGeometry } from '#support/headless-capture.js';
import * as target from '#support/external-target.js';
import { measureHorizontalOverflow, seriousAxeViolations } from '#support/page-audit.js';

describe('page shell and populated Projects', () => {
  test('should keep top-edge content reachable and preserve collection state across views', async () => {
    await target.setViewport({ width: 1280, height: 720 });
    await target.navigate('/__e2e/project-navigation');
    await target.expectUrl(/\/w\/[^/]+\/[^/]+$/u, 60_000);
    await target.navigate('/projects');
    await target.expectVisible(selectors.getByRole('searchbox', { name: 'Search projects' }), 60_000);
    // The shell paints its controls before the catalog resolves (#1554), so wait for the first card, not the toolbar.
    await target.expectVisible(
      selectors.getByRole('list', { name: 'Projects', exact: true }).getByRole('listitem').first(),
      60_000,
    );
    const geometry = await target.evaluate(() => {
      const scroller = document.querySelector('main > section');
      const card = document.querySelector('ul[aria-label="Projects"] > li');
      return { top: scroller?.getBoundingClientRect().top, firstCard: card?.getBoundingClientRect().top };
    });
    expect(geometry.top).toBe(0);
    expect(geometry.firstCard).toBeLessThanOrEqual(180);
    await target.screenshot(undefined, 'projects-production-1280.png');
    await target.setViewport({ width: 1280, height: 320 });
    for (const top of [0, 20, 36, 60, 0]) {
      // oxlint-disable-next-line no-await-in-loop -- Scroll offsets must be observed sequentially in the same scrollport.
      const result = await target.evaluate((offset) => {
        const scroller = document.querySelector<HTMLElement>('main > section');
        if (!scroller) {
          throw new Error('Page scrollport missing');
        }
        scroller.scrollTop = offset;
        return { top: scroller.getBoundingClientRect().top, scrollTop: scroller.scrollTop };
      }, top);
      expect(result).toEqual({ top: 0, scrollTop: top });
    }
    await target.setViewport({ width: 1280, height: 720 });
    await target.fill(selectors.getByRole('searchbox', { name: 'Search projects' }), 'Navigation A');
    // One Filter control holds Sort, View and, in the table, Columns (OP7, D10).
    const filter = selectors.getByRole('button', { name: 'Filter', exact: true });
    const filterList = selectors.getByRole('listbox');
    await target.click(filter);
    await target.click(filterList.getByRole('group', { name: 'View' }).getByRole('option', { name: /^Table/u }));
    await target.expectVisible(selectors.getByRole('table'));
    expect(new URL(await target.currentUrl()).searchParams.get('q')).toBe('Navigation A');
    await target.click(filter);
    await target.expectVisible(filterList.getByRole('group', { name: 'Columns' }));
    await target.click(filterList.getByRole('group', { name: 'View' }).getByRole('option', { name: /^Grid/u }));
    await target.expectHidden(selectors.getByRole('table'));
    await target.click(filter);
    await target.expectCount(filterList.getByRole('group', { name: 'Columns' }), 0);
    await target.keyboardPress('Escape');
    await target.setViewport({ width: 320, height: 720 });
    await expect.poll(measureHorizontalOverflow).toEqual({ document: 0, scroller: 0, offenders: [] });
    expect(await seriousAxeViolations()).toEqual([]);
    await target.screenshot(undefined, 'projects-production-320.png');
  });
});

/** The compact Preview bar's boxes: the bar, and every control in it by its name. */
const readPreviewBar = async (): Promise<{
  readonly bar: { readonly top: number; readonly height: number; readonly overflow: number };
  readonly controls: ReadonlyArray<{ readonly name: string; readonly width: number; readonly height: number }>;
}> =>
  target.evaluateLocator(selectors.getByCss('[data-slot="preview-top-bar"]'), (bar) => {
    const box = bar.getBoundingClientRect();
    return {
      bar: { top: box.top, height: box.height, overflow: bar.scrollWidth - bar.clientWidth },
      controls: [...bar.querySelectorAll<HTMLElement>('a, button')].map((control) => {
        const rect = control.getBoundingClientRect();
        return {
          name: control.getAttribute('aria-label') ?? control.textContent.trim(),
          width: rect.width,
          height: rect.height,
        };
      }),
    };
  });

describe.each([
  { width: 320, height: 720 },
  { width: 390, height: 844 },
])('mobile Preview at $width×$height (HDR-12)', (viewport) => {
  test('should put a 52px bar with Back to the project over the stage, with Export in the Workbench', async () => {
    await target.setViewport({ width: 1280, height: 720 });
    await target.navigate('/__e2e/project-navigation');
    await target.expectUrl(/\/w\/[^/]+\/[^/]+$/u, 60_000);
    const editorUrl = new URL(await target.currentUrl()).pathname;
    await target.setViewport(viewport);
    await target.navigate(`${editorUrl}/preview`);
    const workbench = selectors.getByRole('button', { name: 'Workbench', exact: true });
    await target.expectVisible(workbench, 60_000);
    await target.expectVisible(selectors.getByRole('application', { name: 'CAD canvas' }));

    // Rule 6: one 52px band at the top, Back at the start and 44px chrome circles, nothing scrolling sideways (I3).
    const geometry = await readPreviewBar();
    expect(geometry.bar.top).toBeLessThanOrEqual(0.5);
    expect(geometry.bar.height).toBeGreaterThanOrEqual(51.5);
    expect(geometry.bar.height).toBeLessThanOrEqual(52.5);
    expect(geometry.bar.overflow).toBeLessThanOrEqual(0);
    expect(geometry.controls.map((control) => control.name)).toEqual([
      'Back to Project Navigation A',
      'Workbench',
      'More preview actions',
    ]);
    for (const control of geometry.controls) {
      expect(control.height).toBeGreaterThanOrEqual(43.5);
      expect(control.width).toBeGreaterThanOrEqual(43.5);
    }
    // The shell reserves no second strip above it: the start slot is Back, so no sidebar control on the page.
    await target.expectCount(selectors.getByRole('button', { name: 'Open sidebar', exact: true }), 0);
    await target.expectText(selectors.getByRole('heading', { level: 1 }), 'Project Navigation A Preview');
    await expect.poll(measureHorizontalOverflow).toEqual({ document: 0, scroller: 0, offenders: [] });
    expect(await seriousAxeViolations()).toEqual([]);
    await target.screenshot(undefined, `preview-production-${String(viewport.width)}.png`);

    // The Workbench drawer holds Preview's own surfaces under their workbench titles (I6), with a 40px grabber (D4)
    // that has no space of its own below the bar: its target reaches over the tab strip, whose tabs stay on top (I3).
    await target.click(workbench);
    const drawer = selectors.getByRole('dialog', { name: 'Project workbench' });
    await target.expectVisible(drawer);
    await target.evaluateLocator(drawer, async (element) => {
      await Promise.all(element.getAnimations().map(async (animation) => animation.finished.catch(() => undefined)));
    });
    const grabber = await target.evaluateLocator(drawer, (element) => {
      const handle = element.querySelector('[data-slot="drawer-handle"]')!.getBoundingClientRect();
      const strip = element.querySelector('.dv-tabs-and-actions-container')!;
      const stripBox = strip.getBoundingClientRect();
      const covered = [...strip.querySelectorAll<HTMLElement>('button, [role=tab]')]
        .filter((control) => {
          const box = control.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) {
            return false;
          }
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return !hit || !control.contains(hit);
        })
        .map((control) => control.getAttribute('aria-label') ?? control.textContent.trim());
      const blank = document.elementFromPoint(stripBox.right - 4, stripBox.top + stripBox.height / 2);
      return {
        height: handle.height,
        endsWithStrip: Math.abs(handle.bottom - stripBox.bottom) <= 0.5,
        covered,
        blankIsGrabber: blank?.closest('[data-vaul-handle]') !== null && blank !== null,
      };
    });
    expect(grabber.height).toBeGreaterThanOrEqual(40);
    expect(grabber).toMatchObject({ endsWithStrip: true, covered: [], blankIsGrabber: true });
    await target.click(selectors.getByRole('button', { name: 'Open workbench tab', exact: true }));
    await target.expectVisible(selectors.getByRole('menuitem', { name: 'Parameters', exact: true }));
    await target.expectCount(selectors.getByText(/^Params$/u), 0);
    await target.click(selectors.getByRole('menuitem', { name: 'Files', exact: true }));
    await target.expectVisible(selectors.getByRole('tabpanel', { name: 'Open file', exact: true }));
    expect(await seriousAxeViolations()).toEqual([]);
    await target.screenshot(undefined, `preview-workbench-${String(viewport.width)}.png`);
    // Export is not on the bar (I4); the Workbench is where it lives.
    await target.click(selectors.getByRole('button', { name: 'Open workbench tab', exact: true }));
    await target.click(selectors.getByRole('menuitem', { name: 'Export', exact: true }));
    await target.expectVisible(selectors.getByRole('tabpanel', { name: 'Export', exact: true }));
    await target.keyboardPress('Escape');
    await target.expectHidden(drawer);

    // More holds the page's other actions; the crumb alone goes to the editor (I4).
    await target.click(selectors.getByRole('button', { name: 'More preview actions', exact: true }));
    const more = selectors.getByRole('menu');
    await target.expectVisible(more);
    await target.expectCount(more.getByRole('menuitem'), 2);
    await target.expectVisible(more.getByRole('menuitem', { name: 'Download source', exact: true }));
    await target.expectVisible(more.getByRole('menuitem', { name: 'Project settings', exact: true }));
    await target.keyboardPress('Escape');
    await target.expectHidden(more);

    const crumb = selectors.getByRole('link', { name: 'Back to Project Navigation A', exact: true });
    await target.expectVisible(crumb, 60_000);
    await target.click(crumb);
    await target.expectUrl(new RegExp(`${editorUrl}$`, 'u'));
  });
});

describe('compact owned Preview parameters', () => {
  test('keeps edited parameters temporary when Preview is reopened', async () => {
    await target.setViewport({ width: 1728, height: 1080 });
    await target.navigate('/__e2e/example-fixture?locator=replicad.v8-engine');
    await target.expectUrl(/\/w\/[^/]+\/[^/]+$/u, 60_000);
    const editorUrl = new URL(await target.currentUrl()).pathname;
    await target.navigate(`${editorUrl}/preview`);
    const angle = selectors.getByRole('spinbutton', { name: 'Input for Crank Angle' });
    await target.expectVisible(angle, 60_000);
    const readAngle = async (): Promise<string | undefined> =>
      target.evaluate(() => document.querySelector<HTMLInputElement>('[aria-label="Input for Crank Angle"]')?.value);
    await expect.poll(readAngle).toBe('0');
    await waitForRenderedGeometry('gltf');
    const settledBefore = await target.evaluate(() => performance.getEntriesByName('tau:parameter-settled').length);
    await target.fill(angle, '35');
    await target.press(angle, 'Enter');
    await expect.poll(readAngle).toBe('35');
    await target.waitFor(
      (before) => performance.getEntriesByName('tau:parameter-settled').length > before,
      settledBefore,
      { timeout: 60_000 },
    );
    await target.navigate('/projects');
    await target.navigate(`${editorUrl}/preview`);
    await target.expectVisible(angle, 60_000);
    await expect.poll(readAngle).toBe('0');
    await waitForRenderedGeometry('gltf');
    await target.expectHidden(selectors.getByText('Rendering…', { exact: true }), 60_000);
    await target.screenshot(undefined, 'preview-compact-v8-1728.png');
    await target.setViewport({ width: 768, height: 720 });
    await target.expectVisible(selectors.getByRole('button', { name: 'Workbench', exact: true }));
    await expect.poll(measureHorizontalOverflow).toEqual({ document: 0, scroller: 0, offenders: [] });
    await target.screenshot(undefined, 'preview-compact-v8-768.png');
  });
});

describe.each(['Light', 'Dark', 'Black', 'High Contrast'])('Projects in %s', (theme) => {
  test('should retain readable controls and reflow across the reviewed widths', async () => {
    await target.setViewport({ width: 1280, height: 720 });
    await target.navigate('/__e2e/project-navigation');
    await target.expectUrl(/\/w\/[^/]+\/[^/]+$/u, 60_000);
    await target.navigate('/projects?settings=general');
    await target.click(selectors.getByRole('button', { name: /^(?:light|dark|black|high contrast|system)$/iu }));
    await target.click(selectors.getByRole('option', { name: new RegExp(`^${theme}`, 'iu') }));
    await target.keyboardPress('Escape');
    await target.expectHidden(selectors.getByRole('dialog', { name: /^settings$/iu }));
    for (const width of [320, 390, 768, 1280, 1920, 2560]) {
      // oxlint-disable-next-line no-await-in-loop -- Each width owns the same page and must settle before measurement.
      await target.setViewport({ width, height: 720 });
      // oxlint-disable-next-line no-await-in-loop -- Measure the current viewport before changing it.
      await expect.poll(measureHorizontalOverflow).toEqual({ document: 0, scroller: 0, offenders: [] });
      if (width === 320 || width === 1280) {
        // oxlint-disable-next-line no-await-in-loop -- Audit the current theme and viewport before changing it.
        expect(await seriousAxeViolations()).toEqual([]);
      }
    }
  });
});
