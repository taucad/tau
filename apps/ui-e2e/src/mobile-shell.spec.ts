import { afterEach, describe, expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import type { Locator } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { composerSelector, prepareComposerPage } from '#support/chat-attachments.js';
import { projectPhoneFloors } from '#support/mobile-surfaces/project.js';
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
      // The shared tab bar's 36px item (WP9, OP14); its touch target grows to 44.
      expect(button.height).toBeGreaterThanOrEqual(projectPhoneFloors.navDestination);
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
    /* The sheet drags from its grabber row and its whole header, the grab strip (Rule 5): the two meet with no
     * gap, so together they are one target of 44px or more (D4) that never reaches the surface's body. */
    expect(header.y + header.height - handle.y).toBeGreaterThanOrEqual(44);
    expect(Math.abs(header.y - (handle.y + handle.height))).toBeLessThanOrEqual(1);
    const indicator = await boxOf(selectors.getByCss('[data-slot=drawer-handle-indicator]').first(), 'The bar');
    // The space between the bar and the header actions equals the space below them.
    const action = await boxOf(surface.getByRole('button', { name: /^Close/u }).first(), 'The header Close');
    expect(
      Math.abs(action.y - (indicator.y + indicator.height) - (header.y + header.height - (action.y + action.height))),
    ).toBeLessThanOrEqual(1);
    expect(handle.width).toBeGreaterThanOrEqual(viewport.width - 2);
    /* The strip is probed in its widest blank run, clear of Close at the start, the centred title (Rule 6a) and the
     * actions at the end. */
    const blankX = await target.evaluateLocator(
      surface.getByCss('[data-slot=floating-panel-content-header]').first(),
      (strip) => {
        const box = strip.getBoundingClientRect();
        const parts = [...strip.querySelectorAll('button, a[href], [role=button], [data-slot=header-bar-title]')]
          .map((part) => part.getBoundingClientRect())
          .filter((part) => part.width > 0 && part.height > 0)
          .toSorted((first, second) => first.left - second.left);
        let x = box.left + box.width / 2;
        let widest = 0;
        let cursor = box.left;
        for (const part of [...parts, { left: box.right, right: box.right }]) {
          if (part.left - cursor > widest) {
            widest = part.left - cursor;
            x = (cursor + part.left) / 2;
          }
          cursor = Math.max(cursor, part.right);
        }
        return x;
      },
    );
    const hits = await target.evaluate(
      ({ x, stripX, top, bottom, strip }) => ({
        above: Boolean(document.elementFromPoint(x, top + 2)?.closest('[data-vaul-handle]')),
        strip: Boolean(document.elementFromPoint(stripX, strip)?.closest('[data-vaul-handle]')),
        below: Boolean(document.elementFromPoint(x, bottom + 2)?.closest('[data-vaul-handle]')),
      }),
      {
        x: handle.x + handle.width / 2,
        stripX: blankX,
        top: handle.y,
        bottom: header.y + header.height,
        strip: header.y + header.height / 2,
      },
    );
    expect(hits).toEqual({ above: true, strip: true, below: false });
    // Every header control still takes its own tap (I3): each is what a tap at its centre reaches.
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

/* C1 and WP4 at 390×844 with the installed iOS app's 59px status bar and 34px home indicator. The page section is
 * sized by the shell it sits in, not by the viewport, so a page scrolled to its end shows its last row; the workbench
 * tab bar touches the screen bottom with its items above the home indicator. */
describe('the installed root height and the page section at 390×844 with 59px and 34px insets', () => {
  const viewport = { width: 390, height: 844 };
  const insets = { top: 59, bottom: 34 };
  const section = 'main[data-slot=sidebar-inset] > section';

  const openInsetPhone = async (): Promise<void> => {
    await target.commands.uiOpenTarget({ deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    await target.setViewport(viewport);
    await target.emulateSafeAreaInsets(insets);
  };

  /** Scrolls the page section to its end and reads its box and the last box matching `last` inside it. */
  const scrollSectionToEnd = async (
    last: string,
  ): Promise<{ sectionBottom: number; scrolled: number; lastBottom: number; innerHeight: number }> =>
    target.evaluate(
      async ({ sectionSelector, lastSelector }) => {
        const element = document.querySelector<HTMLElement>(sectionSelector);
        const rows = element ? [...element.querySelectorAll<HTMLElement>(lastSelector)] : [];
        const row = rows.at(-1);
        if (!element || !row) {
          throw new Error(`The page section or its last ${lastSelector} is missing.`);
        }
        element.scrollTo({ top: element.scrollHeight, behavior: 'instant' });
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve();
            });
          });
        });
        return {
          sectionBottom: element.getBoundingClientRect().bottom,
          scrolled: element.scrollTop,
          lastBottom: row.getBoundingClientRect().bottom,
          innerHeight,
        };
      },
      { sectionSelector: section, lastSelector: last },
    );

  afterEach(async () => {
    await target.emulateSafeAreaInsets(null);
  });

  test('holds the root at the viewport height under the rule, unscoped, so nothing scrolls', async () => {
    await openInsetPhone();
    await target.navigate('/');
    await target.expectVisible(selectors.getByRole('textbox', { name: 'Ask Tau to build anything...' }), 60_000);
    // The shipped declaration, read from the installed-mode rule and applied without its media query: in a browser whose
    // viewport is already right the cap makes it a no-op, so the root stays the viewport's height and cannot scroll.
    const root = await target.evaluate(async () => {
      const rules = [...document.styleSheets].flatMap((sheet) => {
        try {
          return [...sheet.cssRules];
        } catch {
          return [];
        }
      });
      const installed = rules.find(
        (rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.conditionText.includes('display-mode'),
      );
      const html = [...(installed?.cssRules ?? [])].find(
        (rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && rule.selectorText === 'html',
      );
      const minHeight = html?.style.minHeight ?? '';
      const style = document.createElement('style');
      style.textContent = `html { min-height: ${minHeight}; }`;
      document.head.append(style);
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
      scrollTo(0, 200);
      const reading = {
        condition: installed?.conditionText,
        minHeight,
        html: document.documentElement.getBoundingClientRect().height,
        scrollHeight: document.documentElement.scrollHeight,
        scrollY,
        innerHeight,
      };
      style.remove();
      return reading;
    });
    expect(root.condition).toBe('(display-mode: standalone), (display-mode: fullscreen)');
    expect(root.minHeight).toContain('100lvh');
    expect(root.minHeight).toContain('safe-area-inset-top');
    expect(root.html).toBe(root.innerHeight);
    expect(root.innerHeight).toBe(viewport.height);
    expect(root.scrollHeight).toBe(viewport.height);
    expect(root.scrollY).toBe(0);
  });

  test('ends the page section on the viewport bottom and scrolls Home and Projects to their last row', async () => {
    await openInsetPhone();
    await target.navigate('/');
    await target.expectVisible(selectors.getByRole('heading', { level: 2, name: 'Built with Tau' }), 60_000);
    // Home with no project of its own lists the community examples, longer than the screen: once scrolled to the end its
    // last row reaches the viewport, under no clip.
    const home = await scrollSectionToEnd('a[href]');
    expect(home.scrolled).toBeGreaterThan(0);
    expect(Math.abs(home.sectionBottom - viewport.height)).toBeLessThanOrEqual(1);
    expect(home.lastBottom).toBeLessThanOrEqual(home.sectionBottom + 0.5);
    // The section's own height is its shell's, not the viewport's: unshrunk, it still ends on the viewport bottom. A
    // viewport-sized section ends a top inset below it and is held on screen only by flex shrinking.
    const declaredBottom = await target.evaluate((sectionSelector) => {
      const element = document.querySelector<HTMLElement>(sectionSelector);
      if (!element) {
        throw new Error('The page section is missing.');
      }
      element.style.flexShrink = '0';
      const { bottom } = element.getBoundingClientRect();
      element.style.flexShrink = '';
      return bottom;
    }, section);
    expect(Math.abs(declaredBottom - viewport.height)).toBeLessThanOrEqual(1);
    await target.screenshot(undefined, 'mobile-shell-inset-home-end.png');

    await target.navigate('/__e2e/project-navigation?activity=1');
    await target.expectUrl(/\/w\/[^/]+\/[^/?]+/u, 60_000);
    await target.navigate('/projects');
    const lastCard = selectors.getByRole('link', { name: 'Open Project Navigation B', exact: true });
    await target.expectVisible(lastCard, 60_000);
    const projects = await scrollSectionToEnd('a[href^="/w/"]');
    expect(Math.abs(projects.sectionBottom - viewport.height)).toBeLessThanOrEqual(1);
    expect(projects.lastBottom).toBeLessThanOrEqual(projects.sectionBottom + 0.5);
    // The last row clears the bottom capsule, which stands on the home indicator.
    const capsule = await boxOf(selectors.getByCss('[data-slot=page-action-bar] > *').first(), 'The bottom capsule');
    expect(projects.lastBottom).toBeLessThanOrEqual(capsule.y + 0.5);
    await target.screenshot(undefined, 'mobile-shell-inset-projects-end.png');
  });

  test('floats the workbench tab bar as a 48px capsule 20px above the bottom of a 34px home indicator', async () => {
    await openInsetPhone();
    await prepareComposerPage();
    await target.navigate('/__e2e/chat-attachments');
    await target.expectUrl(/\/w\/[^/]+\/[^/?]+\?/u, 60_000);
    await waitForStageReady();
    await target.expectVisible(navigation(), 60_000);
    /* Floating chrome (2026-12-10): a 48px capsule inset 20px from the sides and max(inset − 14px, 12px) from the
     * bottom (`--nav-gap`), as iOS 26's floating tab bar; every item sits inside it. */
    const gap = Math.max(insets.bottom - 14, 12);
    const nav = await boxOf(navigation(), 'The workbench nav');
    expect(Math.abs(nav.y + nav.height - (viewport.height - gap))).toBeLessThanOrEqual(0.5);
    expect(Math.abs(nav.height - 48)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(nav.x - 20)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(nav.width - (viewport.width - 40))).toBeLessThanOrEqual(0.5);
    for (const name of ['Chat', 'Parameters', 'Model', 'All']) {
      // oxlint-disable-next-line no-await-in-loop -- one destination at a time.
      const button = await boxOf(navButton(name), `The ${name} destination`);
      expect(button.y + button.height).toBeLessThanOrEqual(nav.y + nav.height + 0.5);
      expect(button.y).toBeGreaterThanOrEqual(nav.y - 0.5);
    }
    await target.screenshot(undefined, 'mobile-shell-inset-model.png');
  });
});
