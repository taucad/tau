import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import type { Locator } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { prepareComposerPage } from '#support/chat-attachments.js';
import { motionSettled } from '#support/phone-shell.js';
import { openPhoneSearch, phoneSearchField, phoneSearchResults, phoneSearchSheet } from '#support/phone-search.js';

/**
 * The phone sidebar's push-reveal and the phone chat switcher on a real project route (OP10, OP13, OP39, OP70, OP71,
 * Rule 7, Rule 11; canvas SB-04, SB-05, CH-09; charter D10, I2, I3).
 *
 * The seed (`/__e2e/project-navigation?activity=1`) makes two local projects, the first with two chats, and opens
 * the first. Every page here is signed out: the e2e build points at an API that is not running, so these are the
 * signed-out sheet as a visitor sees it (SB-05).
 */

const seedRoute = '/__e2e/project-navigation?activity=1';
const projectNames = { a: 'Project Navigation A', b: 'Project Navigation B' } as const;
const chatNames = ['Newer activity', 'Older activity'] as const;
/** OP70: the page slides 82% of the viewport and keeps an 18% strip that closes the sidebar. */
const revealShare = 0.82;

const sidebarSheet = (): Locator => selectors.getByRole('dialog', { name: 'Sidebar' });
const sidebarInset = (): Locator => selectors.getByCss('[data-slot="sidebar-inset"]');
/** The one part that slides: the provider's wrapper, holding the page and the page's own overlay root. */
const slidingPage = (): Locator => selectors.getByCss('[data-slot="sidebar-wrapper"]');
const sidebarPanel = (): Locator => selectors.getByCss('[data-slot="sidebar-panel"]');
const sidebarStrip = (): Locator => sidebarSheet().getByRole('button', { name: 'Close sidebar', exact: true });
/** The page's horizontal offset, read from its computed transform (0 when it has none). */
const insetOffset = async (): Promise<number> =>
  target.evaluateLocator(slidingPage(), (page) => new DOMMatrixReadOnly(getComputedStyle(page).transform).m41);
const navigation = (): Locator => selectors.getByRole('navigation', { name: 'Workbench' });
/** The phone chat header's title: the chat's name, a capsule only while the chat has tasks (OP36). */
const chatTitle = (): Locator =>
  selectors.getByCss('[data-slot="floating-panel-content-header"] [data-slot="header-bar-title"]');
/** The chat header's ⋯ menu, a drawer on a phone (OP53). */
const chatOptions = (): Locator => selectors.getByRole('button', { name: 'Options', exact: true });
/** A row of the chat's Options, a page pushed inside the Chat drawer, whose rows are buttons in its group. */
const chatOptionsItem = (name: string): Locator =>
  selectors
    .getByCss('[data-slot=push-page-layer]')
    .getByRole('group', { name: 'Options', exact: true })
    .getByRole('button', { name, exact: true });
const composer = (): Locator => selectors.getByRole('textbox', { name: 'Ask Tau to build anything...', exact: true });
/** Whether a located element holds focus. */
const hasFocus = async (locator: Locator): Promise<boolean> =>
  target.evaluateLocator(locator, (element) => element.contains(document.activeElement));

const openSeededProject = async (viewport: { readonly width: number; readonly height: number }): Promise<void> => {
  await target.commands.uiOpenTarget({ hasTouch: true, isMobile: true });
  await prepareComposerPage();
  await target.setViewport(viewport);
  await target.navigate(seedRoute);
  // The seed writes both projects through the file-manager worker before it navigates.
  await target.expectUrl(/\/w\/[^/]+\/[^/?]+/u, 60_000);
  await target.expectVisible(navigation(), 60_000);
};

/**
 * Waits for every transition under the document with an end to finish, so boxes are read where they settle. The
 * seed's live activity spins without an end, so it is not waited on (`motionSettled`).
 */
const settleMotion = motionSettled;

const openSidebarSheet = async (): Promise<void> => {
  await target.click(selectors.getByRole('button', { name: 'Open sidebar', exact: true }), { touch: true });
  await target.expectVisible(sidebarSheet());
  // The page slides aside; read boxes only once it stops.
  await settleMotion();
};

const openMenu = (): Locator => selectors.getByRole('menu');
/** A sidebar menu on a phone: a bottom drawer named by what it acts on, above the sheet it opens from. */
const menuDrawer = (name: string): Locator => selectors.getByRole('dialog', { name, exact: true });

type MenuItems = ReadonlyArray<{ readonly name: string; readonly variant: string }>;

/** A menu's items, by their names and variants, in order: a context menu's `menuitem`s or a menu drawer's items. */
const readItems = async (container: Locator): Promise<MenuItems> =>
  target.evaluateLocator(container, (element) =>
    [...element.querySelectorAll<HTMLElement>('[role="menuitem"], [data-slot="dropdown-menu-item"]')].map((item) => ({
      name: item.textContent.trim(),
      variant: item.dataset['variant'] ?? 'default',
    })),
  );

/**
 * Whether the element painted at the centre of `locator` belongs to it. Pointer events are switched on everywhere
 * for the probe: an open modal layer switches them off on what lies beside it, and a hit test that skips those
 * would report an item painted under the sidebar sheet as reachable.
 */
const isPaintedOnTop = async (locator: Locator): Promise<boolean> =>
  target.evaluateLocator(locator, (element) => {
    const box = element.getBoundingClientRect();
    const probe = document.createElement('style');
    probe.textContent = '* { pointer-events: auto !important; }';
    document.head.append(probe);
    try {
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return hit !== null && element.contains(hit);
    } finally {
      probe.remove();
    }
  });

/**
 * Tap a sidebar control and expect its options in a drawer painted above the sheet, with no dropdown behind it; then
 * close the drawer from its circular Close and expect the sheet still open under it.
 *
 * @param trigger - The control, inside the sheet.
 * @param title - The drawer's name.
 * @param item - An item the drawer lists, which must be the element a tap at its centre reaches: an action is a
 * button, a destination a link.
 */
const expectMenuDrawer = async (
  trigger: Locator,
  title: string,
  item: Readonly<{ name: string; role: 'button' | 'link' }>,
): Promise<void> => {
  await target.click(trigger, { touch: true });
  const drawer = menuDrawer(title);
  await target.expectVisible(drawer);
  await target.evaluateLocator(drawer, async (element) => {
    await Promise.all(element.getAnimations().map(async (animation) => animation.finished.catch(() => undefined)));
  });
  await target.expectCount(openMenu(), 0);
  const entry = drawer.getByRole(item.role, { name: item.name, exact: true });
  await target.expectVisible(entry);
  expect(await isPaintedOnTop(entry), `${item.name} should be painted above the sidebar sheet`).toBe(true);
  const close = drawer.getByRole('button', { name: 'Close', exact: true });
  const shape = await target.evaluateLocator(close, (element) => {
    const style = getComputedStyle(element);
    return {
      width: element.getBoundingClientRect().width,
      height: element.getBoundingClientRect().height,
      radius: style.borderTopLeftRadius,
      border: style.borderTopWidth,
    };
  });
  // A circle with one border.
  expect(shape.width).toBeCloseTo(shape.height, 0);
  expect(Number.parseFloat(shape.radius)).toBeGreaterThanOrEqual(shape.height / 2);
  expect(shape.border).toBe('1px');
  await target.click(close, { touch: true });
  await target.expectHidden(drawer);
  await target.expectVisible(sidebarSheet());
};

test.each([
  { width: 320, height: 640 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
])(
  'slides the page 82% aside with an 18% strip, ends in the bottom bar, and closes from the strip at $width×$height',
  async (viewport) => {
    await openSeededProject(viewport);
    expect(await target.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await openSidebarSheet();

    // OP70: the page itself moves, by 82% of the viewport; the sidebar beneath is uncovered, square-cornered.
    expect(await insetOffset()).toBeCloseTo(viewport.width * revealShare, 0);
    const panel = await target.evaluateLocator(sidebarPanel(), (element) => {
      const style = getComputedStyle(element);
      return { radius: style.borderTopRightRadius, clip: style.clipPath, transform: style.transform };
    });
    expect(panel.radius).toBe('0px');
    // One moving part: the panel is neither clipped nor moved, so no edge of it can lag the page's.
    expect(panel.clip).toBe('none');
    expect(panel.transform).toBe('none');
    const strip = await target.boundingBox(sidebarStrip());
    if (!strip) {
      throw new Error('The sidebar strip has no layout box.');
    }
    // The strip is still, over the 18% the page keeps.
    expect(strip.x).toBeCloseTo(viewport.width * revealShare, 0);
    expect(strip.x + strip.width).toBeGreaterThanOrEqual(viewport.width - 0.5);
    expect(await target.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
      0,
    );

    // OP70: the header holds the wordmark and Search only, no Close: the strip closes it.
    const header = await target.evaluateLocator(sidebarSheet(), (sheet) =>
      [...sheet.querySelectorAll<HTMLElement>('[data-slot="sidebar-header"] :is(a, button)')].map(
        (control) => control.getAttribute('aria-label') ?? control.textContent.trim(),
      ),
    );
    expect(header).toEqual(['Home', 'Search']);

    // Rule 7, OP39: the account circle and the New project capsule end the bottom bar, both 44px; the list has no New.
    const bar = await target.evaluateLocator(sidebarSheet(), (sheet) =>
      [...sheet.querySelectorAll<HTMLElement>('[data-slot="sidebar-bottom-bar"] :is(a, button)')].map((control) => {
        const box = control.getBoundingClientRect();
        return { name: control.getAttribute('aria-label') ?? control.textContent.trim(), height: box.height };
      }),
    );
    expect(bar.map(({ name }) => name)).toEqual(['Account', 'New project']);
    for (const control of bar) {
      expect(control.height, control.name).toBeCloseTo(44, 0);
    }
    await target.expectCount(sidebarSheet().getByRole('link', { name: 'New project', exact: true }), 1);

    // Rule 11: the list's rows are 40px on a phone.
    const rowHeight = await target.evaluateLocator(
      sidebarSheet().getByRole('link', { name: 'Projects', exact: true }),
      (link) => link.getBoundingClientRect().height,
    );
    expect(rowHeight).toBeCloseTo(40, 0);

    // A tap on the strip's visible part (it runs off the viewport's edge) closes it, and the page slides home.
    await target.mouseClick((strip.x + viewport.width) / 2, viewport.height / 2);
    await target.expectHidden(sidebarSheet());
    await settleMotion();
    expect(await insetOffset()).toBe(0);
  },
);

test('leads a project row with its chevron in the nav icons column and starts every name on the labels edge', async () => {
  await openSeededProject({ width: 390, height: 844 });
  await openSidebarSheet();
  const geometry = await target.evaluateLocator(sidebarSheet(), (sheet) => {
    const textLeft = (node: Element): number => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().left;
    };
    const centre = (node: Element): number => {
      const bounds = node.getBoundingClientRect();
      return bounds.left + bounds.width / 2;
    };
    const navButton = sheet.querySelector('[data-sidebar-nav="main"] [data-sidebar="menu-button"]');
    const navIcon = navButton?.querySelector('svg');
    const navLabel = navButton?.querySelector('span.flex-1');
    const project = sheet.querySelector('[data-slot="project-trigger"]');
    const chevron = project?.firstElementChild;
    const projectLabel = project?.querySelector('a .fade-label');
    const chatLabel = sheet.querySelector('[data-slot="chat-trigger"] a .fade-label');
    if (!navIcon || !navLabel || !chevron || !projectLabel || !chatLabel) {
      throw new Error('Sidebar rows were not ready.');
    }
    return {
      chevronIsToggle: chevron.matches('button[aria-expanded]'),
      chevronHeight: chevron.getBoundingClientRect().height,
      chevronToNavIcon: centre(chevron) - centre(navIcon),
      navLabelLeft: textLeft(navLabel) - sheet.getBoundingClientRect().left,
      projectToNavLabel: textLeft(projectLabel) - textLeft(navLabel),
      chatToNavLabel: textLeft(chatLabel) - textLeft(navLabel),
    };
  });
  expect(geometry.chevronIsToggle).toBe(true);
  expect(geometry.chevronHeight).toBe(40);
  expect(Math.abs(geometry.chevronToNavIcon)).toBeLessThanOrEqual(0.5);
  expect(geometry.navLabelLeft).toBeCloseTo(50, 0);
  expect(Math.abs(geometry.projectToNavLabel)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(geometry.chatToNavLabel)).toBeLessThanOrEqual(0.5);
});

test('dims the uncovered sidebar under a scrim, and Escape closes it with focus back on the trigger', async () => {
  const viewport = { width: 390, height: 844 };
  await openSeededProject(viewport);
  await openSidebarSheet();

  // The open sidebar's strip sits in the shared overlay layer, so what opens from it stacks above by open order.
  expect(
    await target.evaluateLocator(sidebarStrip(), (element) => getComputedStyle(element).zIndex),
    'the strip takes the shared overlay layer',
  ).toBe('50');
  // Fully open, the scrim over the sidebar is clear; the page beside it is inert and hidden from assistive technology.
  expect(
    await target.evaluate(() => getComputedStyle(document.querySelector('[data-slot="sidebar-scrim"]')!).opacity),
  ).toBe('0');
  expect(await target.evaluateLocator(sidebarInset(), (inset) => (inset as HTMLElement).inert)).toBe(true);
  // Focus moved into the sidebar.
  await expect.poll(async () => hasFocus(sidebarSheet())).toBe(true);

  await target.keyboardPress('Escape');
  await target.expectHidden(sidebarSheet());
  await expect
    .poll(async () => hasFocus(selectors.getByRole('button', { name: 'Open sidebar', exact: true })))
    .toBe(true);
  expect(await target.evaluateLocator(sidebarInset(), (inset) => (inset as HTMLElement).inert)).toBe(false);
});

test('follows a drag: from the page edge it opens, and a drag back on the strip closes it', async () => {
  const viewport = { width: 390, height: 844 };
  await openSeededProject(viewport);
  const y = viewport.height / 2;

  // An edge drag past halfway opens the sidebar.
  await target.mouseMove(4, y);
  await target.mouseDown();
  for (const x of [40, 120, 220, 300]) {
    // oxlint-disable-next-line no-await-in-loop -- one pointer frame at a time.
    await target.mouseMove(x, y);
  }
  await target.mouseUp();
  await target.expectVisible(sidebarSheet());
  await settleMotion();
  expect(await insetOffset()).toBeCloseTo(viewport.width * revealShare, 0);

  // A drag back from the strip closes it, and its click does not reopen anything.
  const start = viewport.width * revealShare + 20;
  await target.mouseMove(start, y);
  await target.mouseDown();
  for (const x of [start - 40, start - 140, start - 260]) {
    // oxlint-disable-next-line no-await-in-loop -- one pointer frame at a time.
    await target.mouseMove(x, y);
  }
  await target.mouseUp();
  await target.expectHidden(sidebarSheet());
  await settleMotion();
  expect(await insetOffset()).toBe(0);
});

test('jumps without motion under reduced motion', async () => {
  await openSeededProject({ width: 390, height: 844 });
  await target.emulateReducedMotion('reduce');
  await target.click(selectors.getByRole('button', { name: 'Open sidebar', exact: true }), { touch: true });
  await target.expectVisible(sidebarSheet());
  // Tailwind's `motion-reduce:transition-none` leaves a duration of at most 10µs.
  const durations = await target.evaluateLocator(slidingPage(), (page) =>
    getComputedStyle(page)
      .transitionDuration.split(',')
      .map((value) => Number.parseFloat(value)),
  );
  expect(Math.max(...durations)).toBeLessThan(0.01);
  await target.emulateReducedMotion('no-preference');
});

test('opens the Search sheet above the sidebar from its header, listing the recent projects (OP95)', async () => {
  await openSeededProject({ width: 390, height: 844 });
  await openSidebarSheet();

  const search = sidebarSheet().getByRole('button', { name: 'Search', exact: true });
  expect(await target.getAttribute(search, 'aria-haspopup')).toBe('dialog');
  await openPhoneSearch(search);
  expect(await isPaintedOnTop(phoneSearchField()), 'the search field is painted above the sidebar').toBe(true);
  await expect.poll(async () => hasFocus(phoneSearchField())).toBe(true);
  // The field is the 44px chrome capsule.
  expect(await target.evaluateLocator(phoneSearchField(), (field) => field.getBoundingClientRect().height)).toBeCloseTo(
    44,
    0,
  );
  // Before a search it lists the recent projects.
  await target.expectVisible(phoneSearchResults().filter({ hasText: projectNames.a }));

  await target.keyboardPress('Escape');
  await target.expectHidden(phoneSearchSheet());
  await target.expectVisible(sidebarSheet());
});

test('opens a project row’s actions from ⋯ in a drawer and from a long press, with Move to Trash destructive', async () => {
  await openSeededProject({ width: 390, height: 844 });
  await openSidebarSheet();

  await target.click(sidebarSheet().getByRole('button', { name: `More actions for ${projectNames.b}`, exact: true }), {
    touch: true,
  });
  const drawer = menuDrawer(projectNames.b);
  await target.expectVisible(drawer);
  await target.expectCount(openMenu(), 0);
  const fromActions = await readItems(drawer);
  expect(fromActions.map(({ name }) => name)).toContain('Rename');
  expect(fromActions.find(({ name }) => name === 'Move to Trash')?.variant).toBe('destructive');
  // Every item but Trash is plain: the destructive styling is Trash's alone.
  expect(fromActions.filter(({ variant }) => variant === 'destructive')).toHaveLength(1);
  await target.keyboardPress('Escape');
  await target.expectHidden(drawer);
  // Escape closes only the drawer, not the sheet under it.
  await target.expectVisible(sidebarSheet());

  // A long press on the row opens the same items (I2: long-press equals the context menu).
  await target.evaluateLocator(
    sidebarSheet().getByRole('link', { name: projectNames.b, exact: true }),
    async (link) => {
      const box = link.getBoundingClientRect();
      const init = {
        bubbles: true,
        cancelable: true,
        pointerId: 23,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: 1,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
      } satisfies PointerEventInit;
      link.dispatchEvent(new PointerEvent('pointerdown', init));
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 900);
      });
      link.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
    },
  );
  await target.expectVisible(openMenu());
  expect(await isPaintedOnTop(openMenu().getByRole('menuitem', { name: 'Rename', exact: true }))).toBe(true);
  expect(await readItems(openMenu())).toEqual(fromActions);
});

test('opens every sidebar menu in a drawer above the sheet on a real tap, and each Close leaves the sheet open', async () => {
  await openSeededProject({ width: 390, height: 844 });
  await openSidebarSheet();
  const sheet = sidebarSheet();

  await expectMenuDrawer(
    sheet.getByRole('button', { name: `More actions for ${projectNames.b}`, exact: true }),
    projectNames.b,
    { name: 'Rename', role: 'button' },
  );
  await expectMenuDrawer(
    sheet.getByRole('button', { name: `More actions for ${chatNames[0]}`, exact: true }),
    chatNames[0],
    { name: 'Rename', role: 'button' },
  );
  // The project list has no label and no idle-close menu (sidebar hierarchy blueprint Q2).
  await target.expectCount(sheet.getByRole('button', { name: 'More actions for recent projects', exact: true }), 0);
  // More is marked with horizontal dots, like the rows' actions.
  const more = sheet.getByRole('button', { name: 'More', exact: true });
  await target.expectCount(more.getByCss('svg.lucide-ellipsis'), 1);
  await expectMenuDrawer(more, 'More', { name: 'Community', role: 'link' });
  await expectMenuDrawer(sheet.getByRole('button', { name: 'Account', exact: true }), 'Account', {
    name: 'Sign in',
    role: 'link',
  });
  // OP39: Help joins the account's menu on a phone.
  await expect.poll(async () => target.isVisible(sheet.getByRole('button', { name: 'Help', exact: true }))).toBe(false);
  await expectMenuDrawer(sheet.getByRole('button', { name: 'Account', exact: true }), 'Account', {
    name: 'Documentation',
    role: 'link',
  });
  // The account drawer fits its items (`drawerFit='content'`): its last item is on screen and takes a tap at open.
  await expectMenuDrawer(sheet.getByRole('button', { name: 'Account', exact: true }), 'Account', {
    name: 'Community Discord',
    role: 'link',
  });
});

test('runs a drawer item on a real tap: Rename on a project row starts the rename', async () => {
  await openSeededProject({ width: 390, height: 844 });
  await openSidebarSheet();

  await target.click(sidebarSheet().getByRole('button', { name: `More actions for ${projectNames.b}`, exact: true }), {
    touch: true,
  });
  const drawer = menuDrawer(projectNames.b);
  await target.expectVisible(drawer);
  await target.click(drawer.getByRole('button', { name: 'Rename', exact: true }), { touch: true });
  await target.expectHidden(drawer);
  await target.expectVisible(sidebarSheet());
  await target.expectCount(sidebarSheet().getByRole('textbox'), 1);
  // The editor has the focus: the drawer's close hands it nothing back that would end the rename.
  await expect.poll(async () => hasFocus(sidebarSheet().getByRole('textbox'))).toBe(true);
});

test('paints a dialog opened from a sidebar drawer above the sheet: Account, then Cookie preferences', async () => {
  await openSeededProject({ width: 390, height: 844 });
  await openSidebarSheet();

  await target.click(sidebarSheet().getByRole('button', { name: 'Account', exact: true }), { touch: true });
  const help = menuDrawer('Account');
  await target.expectVisible(help);
  await target.click(help.getByRole('button', { name: 'Cookie preferences', exact: true }), { touch: true });
  await target.expectHidden(help);

  const dialog = selectors.getByRole('dialog', { name: 'Cookie preferences' });
  await target.expectVisible(dialog);
  await target.evaluateLocator(dialog, async (element) => {
    await Promise.all(element.getAnimations().map(async (animation) => animation.finished.catch(() => undefined)));
  });
  // Its controls, its title and its overlay are above the sidebar sheet, which stays open beneath.
  expect(await isPaintedOnTop(dialog.getByRole('heading', { name: 'Cookie preferences' })), 'the title').toBe(true);
  const controls = await target.evaluateLocator(dialog, (element) =>
    [...element.querySelectorAll<HTMLElement>('button')].map((button) => button.textContent.trim()).filter(Boolean),
  );
  expect(controls.length).toBeGreaterThan(0);
  for (const name of controls) {
    // oxlint-disable-next-line no-await-in-loop -- one probe at a time.
    expect(await isPaintedOnTop(dialog.getByRole('button', { name, exact: true })), name).toBe(true);
  }
  // The modal dialog hides the sheet from the accessibility tree, so the sheet is found by its slot here.
  const sheetCoveredByOverlay = await target.evaluateLocator(
    selectors.getByCss('[data-slot=sidebar][data-mobile=true]'),
    (sheet) => {
      const box = sheet.getBoundingClientRect();
      const probe = document.createElement('style');
      probe.textContent = '* { pointer-events: auto !important; }';
      document.head.append(probe);
      try {
        const hit = document.elementFromPoint(box.left + 8, box.top + 8);
        return hit !== null && !sheet.contains(hit);
      } finally {
        probe.remove();
      }
    },
  );
  expect(sheetCoveredByOverlay, 'the dialog overlay dims the sheet too').toBe(true);
  await target.screenshot(undefined, 'cookie-dialog-390.png');

  await target.keyboardPress('Escape');
  await target.expectHidden(dialog);
  await target.expectVisible(sidebarSheet());
});

test('lists local projects signed out, with sign-in reachable from the footer', async () => {
  await openSeededProject({ width: 390, height: 844 });
  await openSidebarSheet();

  await target.expectVisible(sidebarSheet().getByRole('link', { name: projectNames.a, exact: true }));
  await target.expectVisible(sidebarSheet().getByRole('link', { name: projectNames.b, exact: true }));
  // The footer's account control; signed out, it carries the way in.
  await target.click(sidebarSheet().getByRole('button', { name: 'Account', exact: true }), { touch: true });
  const signIn = menuDrawer('Account').getByRole('link', { name: 'Sign in', exact: true });
  await target.expectVisible(signIn);
  expect(await target.getAttribute(signIn, 'href')).toMatch(/sign-in/u);
});

test('starts a new chat with the composer focused and renames in place from the chat’s Options (OP53)', async () => {
  await openSeededProject({ width: 390, height: 844 });
  await target.click(navigation().getByRole('button', { name: 'Chat', exact: true }), { touch: true });
  await target.expectVisible(chatTitle(), 60_000);
  await target.expectVisible(composer(), 60_000);
  // The chat header lists no chats: it names the open one alone, and the sidebar has the rest (OP53).
  const headerTitle = (await target.textContent(chatTitle())) ?? '';
  expect(chatNames.filter((name) => headerTitle.includes(name))).toHaveLength(1);

  const urlBefore = await target.currentUrl();
  await target.click(chatOptions(), { touch: true });
  await target.click(chatOptionsItem('New chat'), { touch: true });
  await expect.poll(async () => target.textContent(chatTitle())).toContain('New chat');
  await expect.poll(async () => target.currentUrl()).not.toBe(urlBefore);
  // PN-CHAT-3: the new chat's composer takes focus.
  await expect.poll(async () => hasFocus(composer())).toBe(true);

  // Rename: the editor starts once the menu has gone, and the page is left scrollable.
  await target.click(chatOptions(), { touch: true });
  await target.click(chatOptionsItem('Rename'), { touch: true });
  const field = selectors.getByRole('textbox', { name: 'Chat name' });
  await target.expectVisible(field);
  await expect.poll(async () => hasFocus(field)).toBe(true);
  await target.fill(field, 'Renamed on a phone');
  await target.press(field, 'Enter');
  await expect.poll(async () => target.textContent(chatTitle())).toContain('Renamed on a phone');
  expect(await target.evaluate(() => document.body.style.position)).not.toBe('fixed');
  expect(await target.evaluate(() => document.body.style.pointerEvents)).not.toBe('none');
});

test('slides an open docked chat drawer with the page as one piece, and keeps it under the sidebar', async () => {
  const viewport = { width: 390, height: 844 };
  await openSeededProject(viewport);
  await target.click(navigation().getByRole('button', { name: 'Chat', exact: true }), { touch: true });
  await target.expectVisible(composer(), 60_000);
  const drawerLeft = async (): Promise<number> =>
    target.evaluateLocator(composer(), (field) => {
      const drawer = field.closest<HTMLElement>('[data-slot="drawer-content"]');
      if (!drawer) {
        throw new Error('The composer is not in a drawer.');
      }
      return drawer.getBoundingClientRect().left;
    });
  const restingLeft = await drawerLeft();
  // A surface opened from the page mounts in the page's own overlay root, inside the part that slides.
  expect(
    await target.evaluateLocator(composer(), (field) => field.closest('[data-slot="page-overlay-root"]') !== null),
  ).toBe(true);

  await openSidebarSheet();
  // The drawer moved exactly as far as the page did: one transform carries both.
  expect((await drawerLeft()) - restingLeft).toBeCloseTo(await insetOffset(), 0);
  expect(await isPaintedOnTop(sidebarSheet().getByRole('link', { name: 'Projects', exact: true }))).toBe(true);

  await target.click(sidebarStrip(), { touch: true });
  await target.expectHidden(sidebarSheet());
  await settleMotion();
  expect(await drawerLeft()).toBeCloseTo(restingLeft, 0);
});
