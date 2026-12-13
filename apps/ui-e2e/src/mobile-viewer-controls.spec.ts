import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import type { Locator } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { prepareComposerPage } from '#support/chat-attachments.js';

/**
 * The phone viewer bar on the real project route (D6–D8, T5, T6, T9; WP8): closed behind the show and hide toggle in the
 * stage's bottom-right corner until tapped, then one line of 36px toolbar tools beside the toggle, with
 * no fullscreen, the tools a narrow frame cannot hold in a trailing More tools drawer, AR only where it can launch (never in Chromium, which has no Quick Look), nothing scrolling sideways, and
 * no control inside the model's image. Running tools keep their rows inside the stage and the controls line whole.
 */

const navigation = (): Locator => selectors.getByRole('navigation', { name: 'Workbench' });
const navButton = (name: string): Locator => navigation().getByRole('button', { name, exact: true });
const controls = (): Locator => selectors.getByRole('group', { name: 'Viewer controls' }).first();

type Box = Readonly<{ left: number; top: number; right: number; bottom: number; width: number; height: number }>;
type Layout = Readonly<{
  frame: Box;
  bar: Box;
  group: Box;
  toggle: Box;
  buttons: ReadonlyArray<Readonly<{ name: string; box: Box; insideImage: boolean }>>;
  pageOverflow: number;
  rows?: Readonly<{ box: Box; scrollWidth: number; clientWidth: number }>;
}>;

/**
 * Waits for the sheet to finish moving to its detent. The detent's value changes at once and the stage takes its new
 * height in one step, but the sheet (and its grabber) slides there over a transition, so a box read mid-slide is not
 * the detent's.
 */
const sheetSettled = async (inside: Locator): Promise<void> =>
  target.evaluateLocator(inside, async (handle) => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    });
    const sheet = handle.closest('[data-slot=drawer-content]');
    if (!sheet) {
      throw new Error('The element is not inside a sheet.');
    }
    // A cancelled transition has settled too: a newer one replaced it or the sheet stopped moving.
    await Promise.all(sheet.getAnimations().map(async (animation) => animation.finished.catch(() => undefined)));
  });

const readLayout = async (): Promise<Layout> =>
  target.evaluateLocator(controls(), (group) => {
    const toBox = (element: Element): Box => {
      const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    const bar = group.closest('[data-slot="viewer-controls"]');
    const frame = group.closest('[data-viewer-frame]');
    if (!bar || !frame) {
      throw new Error('The viewer bar is not on a viewer stage.');
    }
    const rows = bar.querySelector('[data-slot="viewer-tool-rows"]');
    const toggle = frame.querySelector('[data-slot="viewer-controls-toggle"]');
    if (!toggle) {
      throw new Error('The viewer has no show and hide toggle.');
    }
    return {
      frame: toBox(frame),
      bar: toBox(bar),
      group: toBox(group),
      toggle: toBox(toggle),
      buttons: [...group.querySelectorAll('button')]
        .filter((button) => button.getClientRects().length > 0)
        .map((button) => ({
          name: button.getAttribute('aria-label') ?? button.textContent.trim(),
          box: toBox(button),
          insideImage: button.closest('[role="img"]') !== null,
        })),
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      rows: rows ? { box: toBox(rows), scrollWidth: rows.scrollWidth, clientWidth: rows.clientWidth } : undefined,
    };
  });

/**
 * The bar opens out of the corner: it ends 4 px before the toggle (a drawer header's button gap), which sits 16 px in
 * from the stage's right edge (12 px under 330 px), centred over a drawer header's Close.
 */
const expectDocked = (layout: Layout): void => {
  const inset = layout.frame.right - layout.frame.left < 330 ? 12 : 16;
  expect(layout.frame.right - layout.toggle.right).toBeCloseTo(inset, 0);
  expect(layout.toggle.left - layout.bar.right).toBeCloseTo(4, 0);
  expect(layout.bar.bottom).toBeCloseTo(layout.toggle.bottom, 0);
};

async function openStage(viewport: { width: number; height: number }): Promise<void> {
  await target.commands.uiOpenTarget({ hasTouch: true, isMobile: true });
  await prepareComposerPage();
  await target.setViewport(viewport);
  await target.navigate('/__e2e/chat-attachments');
  await target.expectUrl(/\/w\/[^/]+\/[^/?]+\?/u, 60_000);
  await target.expectVisible(navigation(), 60_000);
  // Model restores the stage (D8).
  await target.click(navButton('Model'), { touch: true });
  await target.expectAttribute(navButton('Model'), 'aria-current', 'page');
  // A phone's bar starts closed behind the toggle in the stage's corner.
  await target.expectCount(controls(), 0);
  await target.click(selectors.getByRole('button', { name: 'Show viewer tools' }), { touch: true });
  await target.expectVisible(controls(), 60_000);
  await target.expectVisible(controls().getByRole('button', { name: 'Section view' }), 60_000);
}

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])('opens one line of 36px viewer tools beside the toggle, with no fullscreen, at $width×$height', async (viewport) => {
  await openStage(viewport);
  const layout = await readLayout();
  const names = layout.buttons.map((button) => button.name);

  // The D6 order; fullscreen never shows on a phone, and Chromium cannot launch AR, so AR is absent, not disabled.
  // The grid size and units moved into Viewer settings, so Section starts the tools.
  const tools = names.slice(names.indexOf('Section view'));
  expect(names.filter((name) => name.startsWith('Grid '))).toEqual([]);
  // A phone has no Measure.
  expect(tools).toEqual(expect.arrayContaining(['Section view', 'Fit view', 'Viewer settings']));
  expect(names).not.toContain('Measure');
  expect(tools.indexOf('Section view')).toBeLessThan(tools.indexOf('Fit view'));
  expect(tools.indexOf('Fit view')).toBeLessThan(tools.indexOf('Viewer settings'));
  // A frame narrower than 375px leaves Capture view to chat, when the chat offers it, out of its place in the line
  // (WP8, with the toggle beside the line); as the one tool left out, it is drawn at the line's end in place of More
  // tools, since a menu of one is no menu. From 375px every tool keeps its place in the line.
  expect(names).not.toContain('More tools');
  expect(tools.at(-1)).toBe(
    viewport.width < 375 && names.includes('Capture view to chat') ? 'Capture view to chat' : 'Viewer settings',
  );
  expect(names).not.toContain('Enter fullscreen');
  expect(names).not.toContain('View in your space');

  for (const button of layout.buttons.filter(({ name }) => tools.includes(name))) {
    expect([button.name, button.box.width, button.box.height]).toEqual([button.name, 36, 36]);
  }
  for (const button of layout.buttons) {
    // I3 floor and no overlap between neighbours on the same line.
    expect(button.box.height).toBeGreaterThanOrEqual(24);
    expect(button.insideImage, `${button.name} should not sit inside the model image`).toBe(false);
    expect(button.box.left).toBeGreaterThanOrEqual(layout.frame.left - 0.5);
    expect(button.box.right).toBeLessThanOrEqual(layout.frame.right + 0.5);
  }
  const toolBoxes = layout.buttons.filter(({ name }) => tools.includes(name)).map(({ box }) => box);
  for (const [index, box] of toolBoxes.entries()) {
    const next = toolBoxes[index + 1];
    if (next && Math.abs(next.top - box.top) < 1) {
      // 8px apart: each tool's 44px hit area reaches 4px toward its neighbour, and none overlaps (Rule 1).
      expect(next.left - box.right).toBeGreaterThanOrEqual(8 - 0.5);
    }
  }

  expectDocked(layout);
  expect(layout.group.left).toBeGreaterThanOrEqual(layout.frame.left);
  expect(layout.group.right).toBeLessThanOrEqual(layout.frame.right);
  expect(layout.pageOverflow).toBeLessThanOrEqual(0);
});

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])('opens Viewer settings as a whole bottom drawer with its sub-views at $width×$height', async (viewport) => {
  await openStage(viewport);
  await target.click(controls().getByRole('button', { name: 'Viewer settings' }), { touch: true });
  // On a phone the settings are the responsive menu's drawer, never a menu clipped behind the bar.
  const drawer = selectors.getByRole('dialog', { name: 'Viewer settings' });
  await target.expectVisible(drawer);
  await target.expectCount(selectors.getByRole('menu'), 0);
  // The drawer slides up from below the screen, so its box is the detent's only once the slide ends.
  await sheetSettled(drawer);
  const box = await target.boundingBox(drawer);
  if (!box) {
    throw new Error('The settings drawer has no layout box.');
  }
  expect(box.x).toBeGreaterThanOrEqual(-0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(box.y).toBeGreaterThanOrEqual(0);
  /* Its top is on screen; below it the drawer is laid out at full height, the rest off screen until it is raised, never
   * squeezed into the detent (OP79). */
  expect(box.y).toBeLessThan(viewport.height);

  // One reset for the whole sheet, disabled while every setting has its default, and no per-setting reset (OP17).
  await target.expectCount(drawer.getByRole('button', { name: /^Reset /u }), 1);
  await target.expectVisible(drawer.getByRole('button', { name: 'Reset viewer settings' }));
  // The field of view takes the Parameters pane's number field (OP86).
  await target.expectVisible(drawer.getByRole('spinbutton', { name: 'Field of view, 0° is orthographic' }));

  /* Its lower rows are reached by raising it to full, as a person drags it up or taps the grabber's Expand (Rule 5,
   * WCAG 2.5.7). */
  const expand = drawer.getByRole('button', { name: 'Expand', exact: true });
  if (await target.isVisible(expand)) {
    await target.click(expand, { touch: true });
    await target.expectVisible(drawer.getByRole('button', { name: 'Collapse', exact: true }));
    await sheetSettled(drawer);
  }
  /* Grid & units opens in the same drawer under a Back row, the drawer then named by the page it shows, and Back
   * returns to the settings. */
  await target.click(drawer.getByRole('button', { name: /^Grid & units, /u }), { touch: true });
  const gridPage = selectors.getByRole('dialog', { name: 'Grid & units' });
  await target.expectVisible(gridPage.getByRole('group', { name: 'Grid & units' }));
  await target.expectCount(selectors.getByRole('dialog'), 1);
  await target.click(gridPage.getByRole('button', { name: 'Back to Viewer settings' }), { touch: true });
  await target.expectVisible(drawer.getByRole('switch', { name: 'Grid', exact: true }));
  // The modal drawer hides the stage from the accessibility tree, so the page's overflow is read through the drawer.
  const pageOverflow = await target.evaluateLocator(
    drawer,
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(pageOverflow).toBeLessThanOrEqual(0);

  await target.click(drawer.getByRole('button', { name: 'Close' }), { touch: true });
  await target.expectCount(drawer, 0);
});

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])('keeps running tool rows inside the stage above a whole controls line at $width×$height', async (viewport) => {
  await openStage(viewport);
  await target.click(controls().getByRole('button', { name: 'Section view', exact: true }), { touch: true });
  await target.expectVisible(selectors.getByRole('group', { name: 'Section view options' }));

  const layout = await readLayout();
  expect(layout.bar.top).toBeGreaterThanOrEqual(layout.frame.top);
  expect(layout.bar.bottom).toBeLessThanOrEqual(layout.frame.bottom);
  expect(layout.group.top).toBeGreaterThanOrEqual(layout.frame.top);
  expect(layout.bar.left).toBeGreaterThanOrEqual(layout.frame.left);
  expect(layout.rows, 'the tool rows should render in the bar').toBeDefined();
  expect(layout.rows!.scrollWidth).toBeLessThanOrEqual(layout.rows!.clientWidth);
  expect(layout.pageOverflow).toBeLessThanOrEqual(0);

  // The row's Done is reachable inside the rows and ends its tool.
  const sectionDone = selectors.getByRole('button', { name: 'Done with section' });
  await target.scrollIntoView(sectionDone);
  await target.click(sectionDone, { touch: true });
  await target.expectCount(selectors.getByRole('group', { name: 'Section view options' }), 0);
});

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])('bounds running tool rows to the stage the sheet leaves at half at $width×$height', async (viewport) => {
  await openStage(viewport);
  // A surface opens the sheet at half, leaving a short stage above it.
  await target.click(navButton('Chat'), { touch: true });
  const grabber = selectors.getByRole('slider', { name: 'Drawer height' });
  await target.expectAttribute(grabber, 'aria-valuenow', '1');
  await target.click(controls().getByRole('button', { name: 'Section view', exact: true }), { touch: true });
  await target.expectVisible(selectors.getByRole('group', { name: 'Section view options' }));

  const expectBounded = async (detent: string): Promise<void> => {
    await sheetSettled(grabber);
    // The bar settles once the sheet's move ends and the stage resizes.
    await expect
      .poll(
        async () => {
          const { bar, frame } = await readLayout();
          return bar.top >= frame.top + 7.5 && bar.bottom <= frame.bottom;
        },
        { timeout: 5000, message: `the bar should stay inside the stage at ${detent}` },
      )
      .toBe(true);
    const layout = await readLayout();
    const handle = await target.boundingBox(grabber);
    if (!handle) {
      throw new Error('The grabber has no layout box.');
    }
    // The controls line is whole, on the stage and above the sheet; the rows scroll rather than spill sideways.
    expect(layout.group.top, detent).toBeGreaterThanOrEqual(layout.frame.top);
    expect(layout.group.bottom, detent).toBeLessThanOrEqual(Math.min(layout.frame.bottom, handle.y) + 0.5);
    for (const button of layout.buttons.filter(({ name }) => name === 'Fit view' || name === 'Viewer settings')) {
      expect([detent, button.name, button.box.height]).toEqual([detent, button.name, 36]);
    }
    expect(layout.rows, `the tool rows should render in the bar at ${detent}`).toBeDefined();
    expect(layout.rows!.box.top).toBeGreaterThanOrEqual(layout.frame.top);
    expect(layout.rows!.scrollWidth).toBeLessThanOrEqual(layout.rows!.clientWidth);
    expect(layout.pageOverflow).toBeLessThanOrEqual(0);
  };

  await expectBounded('Half');
  // Up to full, which covers the stage, and back down to half: the stage returns, and the rows still fit inside it.
  await target.press(grabber, 'End');
  await target.expectAttribute(grabber, 'aria-valuenow', '2');
  await target.press(grabber, 'Home');
  await target.expectAttribute(grabber, 'aria-valuenow', '1');
  await expectBounded('Half again');
});

test('draws Capture view to chat in place of More tools at 320px, where it is the one tool left out', async () => {
  await openStage({ width: 320, height: 640 });
  // A menu of one is no menu: the line's end holds Capture's own 36px button, not a ⋯ that opens a drawer of one row.
  await target.expectCount(controls().getByRole('button', { name: 'More tools' }), 0);
  const capture = controls().getByRole('button', { name: 'Capture view to chat', exact: true });
  await target.expectVisible(capture);
  const layout = await readLayout();
  expect(layout.buttons.at(-1)?.name).toBe('Capture view to chat');
  expect([layout.buttons.at(-1)?.box.width, layout.buttons.at(-1)?.box.height]).toEqual([36, 36]);
  expect(await target.getAttribute(capture, 'aria-haspopup')).toBeNull();
});

test('keeps the real fullscreen and no AR on desktop', async () => {
  await target.commands.uiOpenTarget();
  await prepareComposerPage();
  await target.setViewport({ width: 1280, height: 800 });
  await target.navigate('/__e2e/chat-attachments');
  await target.expectUrl(/\/w\/[^/]+\/[^/?]+\?/u, 60_000);
  await target.expectVisible(controls(), 60_000);
  await target.expectVisible(controls().getByRole('button', { name: 'Enter fullscreen' }), 60_000);
  await target.expectCount(controls().getByRole('button', { name: 'View in your space' }), 0);
  const fullscreen = await target.boundingBox(controls().getByRole('button', { name: 'Enter fullscreen' }));
  expect(fullscreen?.height).toBe(28);
});
