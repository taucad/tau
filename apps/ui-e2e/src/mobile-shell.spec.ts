import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import type { Locator } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { composerSelector, prepareComposerPage } from '#support/chat-attachments.js';
import { waitForStageReady } from '#support/viewer-stage.js';

/**
 * The phone shell's geometry: the nav's 40px targets fit inside it, and a workbench drawer docks over it (OP26, OP50):
 * full width, its bottom on the safe-area bottom with square corners and its top at the concentric 39px radius, the nav
 * hidden (not dimmed) while it is open and shown again once it closes. At every detent the chat's composer and Send
 * sit on the visible bottom (OP83).
 */

const navigation = (): Locator => selectors.getByRole('navigation', { name: 'Workbench' });
const navButton = (name: string): Locator => navigation().getByRole('button', { name, exact: true });
const grabber = (): Locator => selectors.getByRole('slider', { name: 'Drawer height' });

/**
 * Waits for the sheet to finish moving to its detent. The detent's value changes at once, but the sheet slides there
 * over a transition while the surface takes its new height in one step, so a box read mid-slide is not the detent's.
 */
const sheetSettled = async (): Promise<void> =>
  target.evaluateLocator(grabber(), async (handle) => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    });
    const sheet = handle.closest('[data-slot=drawer-content]');
    if (!sheet) {
      throw new Error('The grabber is not inside the sheet.');
    }
    // A cancelled transition has settled too: a newer one replaced it or the sheet stopped moving.
    await Promise.all(sheet.getAnimations().map(async (animation) => animation.finished.catch(() => undefined)));
  });

type Box = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

const boxOf = async (locator: Locator, what: string): Promise<Box> => {
  const box = await target.boundingBox(locator);
  if (!box) {
    throw new Error(`${what} has no layout box.`);
  }
  return box;
};

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])(
  'docks the chat drawer over the hidden nav with its composer on screen at every detent at $width×$height',
  async (viewport) => {
    await target.commands.uiOpenTarget({ hasTouch: true, isMobile: true });
    await prepareComposerPage();
    await target.setViewport(viewport);
    await target.navigate('/__e2e/chat-attachments');
    await target.expectUrl(/\/w\/[^/]+\/[^/?]+\?/u, 60_000);
    /* A tap needs a stable target, which needs compositor frames: wait until the stage has presented its first frame. */
    await waitForStageReady();
    await target.expectVisible(navigation(), 60_000);
    const nav = await boxOf(navigation(), 'The workbench nav');
    expect(nav.y + nav.height).toBeLessThanOrEqual(viewport.height + 0.5);
    for (const name of ['Chat', 'Parameters', 'Model', 'All']) {
      // oxlint-disable-next-line no-await-in-loop -- one destination at a time.
      const button = await boxOf(navButton(name), `The ${name} destination`);
      expect(button.height).toBeGreaterThanOrEqual(40);
      expect(button.y).toBeGreaterThanOrEqual(nav.y);
      expect(button.y + button.height).toBeLessThanOrEqual(nav.y + nav.height + 0.5);
    }

    await target.click(navButton('Chat'), { touch: true });
    await target.expectVisible(selectors.getByCss(composerSelector).first(), 60_000);
    // OP50: the open drawer hides the nav; it is not left under a scrim.
    await target.expectCount(navigation(), 0, 30_000);

    const detents = Number(await target.getAttribute(grabber(), 'aria-valuemax'));
    // Half and full; collapsed is the sheet closed. A surface opens at half.
    expect(detents).toBe(2);
    expect(await target.getAttribute(grabber(), 'aria-valuenow')).toBe('1');
    // Half is the lowest detent: Home keeps it there, and the chat's composer must clear the nav there too (R4).
    await target.press(grabber(), 'Home');
    await expect.poll(async () => target.getAttribute(grabber(), 'aria-valuenow')).toBe('1');
    // Chat fits half at rest: across a 1s window, sampled every frame, the sheet never raises itself (I5), and
    // nothing in it is clipped. A raise lands within a frame or two of the resize, well inside the window.
    const heldDetents = await target.evaluateLocator(grabber(), async (handle) => {
      const seen = new Set<string>();
      const until = performance.now() + 1000;
      while (performance.now() < until) {
        seen.add(String(handle.getAttribute('aria-valuenow')));
        // oxlint-disable-next-line no-await-in-loop -- one sample per frame.
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }
      seen.add(String(handle.getAttribute('aria-valuenow')));
      return [...seen];
    });
    expect(heldDetents).toEqual(['1']);
    expect(await target.getAttribute(grabber(), 'aria-valuetext')).toBe('Half');
    const clipped = await target.evaluateLocator(
      selectors.getByRole('region', { name: 'Chat', exact: true }),
      (surface) => {
        const content = surface.querySelector('[data-slot=floating-panel-content]');
        return content ? content.scrollHeight - content.clientHeight : Number.POSITIVE_INFINITY;
      },
    );
    expect(clipped).toBeLessThanOrEqual(1);
    for (let detent = 0; detent < detents; detent++) {
      if (detent > 0) {
        // oxlint-disable-next-line no-await-in-loop -- each detent in turn.
        await target.press(grabber(), 'Enter');
        // oxlint-disable-next-line no-await-in-loop -- each detent in turn.
        await expect.poll(async () => target.getAttribute(grabber(), 'aria-valuenow')).toBe(String(detent + 1));
      }
      // oxlint-disable-next-line no-await-in-loop -- each detent in turn.
      await sheetSettled();
      // oxlint-disable-next-line no-await-in-loop -- each detent in turn.
      const [composer, send] = await Promise.all([
        boxOf(selectors.getByCss(composerSelector).first(), 'The composer'),
        boxOf(selectors.getByRole('button', { name: 'Send', exact: true }).first(), 'Send'),
      ]);
      for (const box of [composer, send]) {
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
      }
      // OP26, OP18: full width, on the screen's bottom (the safe area is 0 here), square bottom corners, the 39px top.
      // oxlint-disable-next-line no-await-in-loop -- each detent in turn.
      const sheet = await target.evaluateLocator(grabber(), (handle) => {
        const content = handle.closest<HTMLElement>('[data-slot=drawer-content]');
        if (!content) {
          throw new Error('The grabber is not inside the sheet.');
        }
        const box = content.getBoundingClientRect();
        const style = getComputedStyle(content);
        const slot = content.querySelector('[data-slot=drawer-pinned-bottom]')?.getBoundingClientRect();
        return {
          left: box.left,
          width: box.width,
          visibleBottom: Math.min(box.bottom, innerHeight),
          topRadius: Number.parseFloat(style.borderTopLeftRadius),
          bottomRadius: Number.parseFloat(style.borderBottomLeftRadius),
          placement: content.dataset['placement'],
          slotBottom: slot?.bottom,
        };
      });
      expect(sheet.placement).toBe('docked');
      expect(sheet.left).toBe(0);
      expect(sheet.width).toBe(viewport.width);
      expect(Math.abs(sheet.visibleBottom - viewport.height)).toBeLessThanOrEqual(0.5);
      expect(sheet.topRadius).toBe(39);
      expect(sheet.bottomRadius).toBe(0);
      // OP83: the composer is the drawer's pinned slot, on the visible bottom at every detent.
      expect(Math.abs((sheet.slotBottom ?? Number.NaN) - viewport.height)).toBeLessThanOrEqual(1);
    }
    // Closed to the Model view, the nav shows again.
    await target.press(grabber(), 'Escape');
    await target.expectVisible(navigation(), 30_000);
  },
);

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])(
  'gives the sheet grabber a 44px target that covers no header control nor the viewer bar at $width×$height',
  async (viewport) => {
    await target.commands.uiOpenTarget({ hasTouch: true, isMobile: true });
    await prepareComposerPage();
    await target.setViewport(viewport);
    await target.navigate('/__e2e/chat-attachments');
    await target.expectUrl(/\/w\/[^/]+\/[^/?]+\?/u, 60_000);
    await waitForStageReady();
    await target.click(navButton('Parameters'), { touch: true });
    const surface = selectors.getByRole('region', { name: 'Parameters', exact: true });
    await target.expectVisible(surface, 60_000);
    await sheetSettled();

    const handle = await boxOf(grabber(), 'The grabber');
    const header = await boxOf(
      surface.getByCss('[data-slot=floating-panel-content-header]').first(),
      'The pane header',
    );
    /* The bar sits a gap above the header with no row of space below it; the target reaches from 8px above the
     * sheet's edge down over the header strip, so it is 44px or more (D4) without a pixel of its own. */
    expect(handle.height).toBeGreaterThanOrEqual(44);
    const indicator = await boxOf(selectors.getByCss('[data-slot=drawer-handle-indicator]').first(), 'The bar');
    // The space between the bar and the header actions equals the space below them.
    const action = await boxOf(surface.getByRole('button', { name: /^Close/u }).first(), 'The header Close');
    expect(
      Math.abs(action.y - (indicator.y + indicator.height) - (header.y + header.height - (action.y + action.height))),
    ).toBeLessThanOrEqual(1);
    expect(handle.width).toBeGreaterThanOrEqual(viewport.width - 2);
    // The target ends where the header strip does, and never reaches the surface's body.
    expect(Math.abs(handle.y + handle.height - (header.y + header.height))).toBeLessThanOrEqual(0.5);
    const hits = await target.evaluate(
      ({ x, top, bottom, strip }) => ({
        above: Boolean(document.elementFromPoint(x, top + 2)?.closest('[data-vaul-handle]')),
        strip: Boolean(document.elementFromPoint(x, strip)?.closest('[data-vaul-handle]')),
        below: Boolean(document.elementFromPoint(x, bottom + 2)?.closest('[data-vaul-handle]')),
      }),
      {
        x: handle.x + handle.width / 2,
        top: handle.y,
        bottom: handle.y + handle.height,
        strip: header.y + header.height / 2,
      },
    );
    expect(hits).toEqual({ above: true, strip: true, below: false });
    // It covers no header control (I3): each is still what a tap at its centre reaches, on top of the target.
    const covered = await target.evaluateLocator(
      surface.getByCss('[data-slot=floating-panel-content-header]').first(),
      (strip) =>
        [...strip.querySelectorAll<HTMLElement>('button, a[href], [role=button]')]
          .filter((control) => {
            const box = control.getBoundingClientRect();
            if (box.width === 0 || box.height === 0) {
              return false;
            }
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return !hit || !control.contains(hit);
          })
          .map((control) => control.getAttribute('aria-label') ?? control.textContent.trim()),
    );
    expect(covered).toEqual([]);
    // The viewer bar's toggle (the bar starts closed on a phone) stays on the stage above the sheet, clear of the grabber
    // target.
    const bar = await boxOf(
      selectors.getByRole('button', { name: 'Show viewer tools' }).first(),
      'The viewer bar toggle',
    );
    expect(bar.y + bar.height).toBeLessThanOrEqual(handle.y + 0.5);
    // A tap on the strip never changes the detent (W1); a drag there moves the sheet; the header's Close still works.
    const before = await target.getAttribute(grabber(), 'aria-valuetext');
    await target.mouseClick(handle.x + handle.width / 2, header.y + header.height / 2);
    await target.delay(400);
    expect(await target.getAttribute(grabber(), 'aria-valuetext')).toBe(before);
    await target.mouseMove(handle.x + handle.width / 2, header.y + header.height / 2);
    await target.mouseDown();
    await target.mouseMove(handle.x + handle.width / 2, header.y + header.height / 2 - 260, { steps: 12 });
    await target.mouseUp();
    await expect.poll(async () => target.getAttribute(grabber(), 'aria-valuetext')).toBe('Full');
    await sheetSettled();
    await target.click(surface.getByRole('button', { name: 'Close Parameters', exact: true }), { touch: true });
    await target.expectCount(selectors.getByCss('[data-slot="mobile-surface"]'), 0);
  },
);

/* C2 (G6): the installed iOS app has a 59px status bar over the viewport's top. The workbench drawer owns its top inset:
 * at full its box, grabber and header start below the status bar, and at half its top is the 50% line plus the inset,
 * while its bottom stays docked on the screen bottom (C4). */
test('keeps the chat drawer below a 59px top inset at every detent at 390×844', async () => {
  const viewport = { width: 390, height: 844 };
  const insets = { top: 59, bottom: 34 };
  await target.commands.uiOpenTarget({ deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await prepareComposerPage();
  await target.setViewport(viewport);
  await target.emulateSafeAreaInsets(insets);
  try {
    await target.navigate('/__e2e/chat-attachments');
    await target.expectUrl(/\/w\/[^/]+\/[^/?]+\?/u, 60_000);
    await waitForStageReady();
    await target.click(navButton('Chat'), { touch: true });
    await target.expectVisible(selectors.getByCss(composerSelector).first(), 60_000);
    const surface = selectors.getByRole('region', { name: 'Chat', exact: true });

    const read = async (): Promise<{ top: number; bottom: number; indicator: number; header: number }> =>
      target.evaluateLocator(grabber(), (handle) => {
        const content = handle.closest<HTMLElement>('[data-slot=drawer-content]');
        const header = content?.querySelector('[data-slot=floating-panel-content-header]');
        const indicator = content?.querySelector('[data-slot=drawer-handle-indicator]');
        if (!content || !header || !indicator) {
          throw new Error('The sheet, its grabber bar or its pane header is missing.');
        }
        const box = content.getBoundingClientRect();
        return {
          top: box.top,
          bottom: Math.min(box.bottom, innerHeight),
          indicator: indicator.getBoundingClientRect().top,
          header: header.getBoundingClientRect().top,
        };
      });

    await target.press(grabber(), 'Home');
    await expect.poll(async () => target.getAttribute(grabber(), 'aria-valuetext')).toBe('Half');
    await sheetSettled();
    await target.screenshot(undefined, 'mobile-shell-top-inset-half.png');
    const half = await read();
    expect(Math.abs(half.top - (viewport.height / 2 + insets.top))).toBeLessThanOrEqual(1);
    expect(Math.abs(half.bottom - viewport.height)).toBeLessThanOrEqual(0.5);

    await target.press(grabber(), 'Enter');
    await expect.poll(async () => target.getAttribute(grabber(), 'aria-valuetext')).toBe('Full');
    await sheetSettled();
    await target.screenshot(undefined, 'mobile-shell-top-inset-full.png');
    const full = await read();
    expect(full.top).toBeGreaterThanOrEqual(insets.top - 0.5);
    expect(full.top).toBeLessThanOrEqual(insets.top + 1);
    expect(full.indicator).toBeGreaterThanOrEqual(insets.top);
    expect(full.header).toBeGreaterThanOrEqual(insets.top);
    expect(Math.abs(full.bottom - viewport.height)).toBeLessThanOrEqual(0.5);
    // The header's controls are below the status bar, and the composer still ends on screen.
    const controls = await target.evaluateLocator(
      surface.getByCss('[data-slot=floating-panel-content-header]').first(),
      (strip) =>
        [...strip.querySelectorAll<HTMLElement>('button, a[href], [role=button]')]
          .map((control) => control.getBoundingClientRect())
          .filter((box) => box.width > 0 && box.height > 0)
          .map((box) => box.top),
    );
    expect(controls.length).toBeGreaterThan(0);
    for (const top of controls) {
      expect(top).toBeGreaterThanOrEqual(insets.top);
    }
    const composer = await boxOf(selectors.getByCss(composerSelector).first(), 'The composer');
    expect(composer.y + composer.height).toBeLessThanOrEqual(viewport.height + 0.5);
  } finally {
    await target.emulateSafeAreaInsets(null);
  }
});
