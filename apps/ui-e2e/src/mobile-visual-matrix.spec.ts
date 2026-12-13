import { afterEach, describe, expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import type { Locator } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { composerSelector, prepareComposerPage } from '#support/chat-attachments.js';
import { measureHorizontalOverflow, seriousAxeViolations, setTextZoom } from '#support/page-audit.js';
import {
  allSheet,
  closeOpenSheet,
  detent,
  detents,
  grabber,
  moveSheet,
  navButton,
  navigation,
  chooseTheme,
  motionSettled,
  sheetSettled,
  tapDestination,
  themeNames,
} from '#support/phone-shell.js';
import {
  openViewerTools,
  startViewerTool,
  viewerControls,
  waitForModelReady as modelReady,
} from '#support/viewer-stage.js';
import { readWorkbenchTree, writeWorkbenchFile } from '#support/workbench-files.js';
import { projectPhoneFloors } from '#support/mobile-surfaces/project.js';

/**
 * T5 on the real project route (W1–W11; I3, I7, D12): the phone shell's geometry across the responsive matrix, read
 * from layout boxes and hit tests rather than from screenshots alone. At 320, 360 and 390px, at the stage, with the
 * sheet at Half, with All open and with the project sheet open, nothing scrolls sideways, every visible action is at
 * least 24px, wholly inside the viewport and its clip, and is what a tap at its centre reaches; the top bar's and the
 * nav's controls are 40px, the viewer's are 36px (28px from 768px) and centred, the grabber's target is 40px, nothing
 * blank sits under the nav, and the composer and Send clear it. The same holds in all four themes, at 200% text, with a 34px
 * home-indicator inset and with reduced motion, which also stills the status glyph and the sheet's slide. Under a coarse
 * pointer 743px is the last phone width and 744px the first desktop one (Mobile UI Policy, Rule 10); a coarse-pointer
 * tablet keeps the desktop composition with the coarse rules (D12), and a phone held sideways (844×390) is a phone.
 * Screenshots are saved for the record beside the boxes.
 */

const seedRoute = '/__e2e/chat-attachments';
/* The numbers live in the project surface's manifest (A8), which a migrating package updates. */
const portraitViewports = projectPhoneFloors.viewports;
const themes = themeNames;

/** Retain navigation, layout and renderer evidence before the failed case's target closes. */
afterEach(async (context) => {
  if (context.task.result?.state !== 'fail') {
    return;
  }
  const name = `mobile-matrix-failure-${context.task.id}`;
  const page = await target.evaluate(() => ({
    href: location.href,
    readyState: document.readyState,
    visibilityState: document.visibilityState,
    navigation: performance.getEntriesByType('navigation').map((entry) => ({
      name: entry.name,
      startTime: entry.startTime,
      duration: entry.duration,
    })),
    dialogs: [...document.querySelectorAll('[role="dialog"]')].map((dialog) => ({
      label: dialog.getAttribute('aria-label'),
      rect: {
        x: dialog.getBoundingClientRect().x,
        y: dialog.getBoundingClientRect().y,
        width: dialog.getBoundingClientRect().width,
        height: dialog.getBoundingClientRect().height,
      },
      text: dialog.textContent.slice(0, 2000),
    })),
    animations: document.getAnimations().map((animation) => ({
      state: animation.playState,
      timing: animation.effect?.getComputedTiming(),
    })),
  }));
  const diagnostics = await target.commands.uiCaptureTargetDiagnostics();
  await target.writeArtifact(
    `${name}.json`,
    JSON.stringify({ test: context.task.name, page, ...diagnostics, screenshot: undefined }, null, 2),
  );
  await target.screenshot(undefined, `${name}.png`);
});

const topBar = (): Locator => selectors.getByCss('[data-slot="mobile-project-top-bar"]');
const titleButton = (): Locator => selectors.getByCss('[data-slot="project-title-button"]');
const projectSheet = (): Locator => selectors.getByCss('[data-slot="project-sheet"]');
const composer = (): Locator => selectors.getByCss(composerSelector).first();
const send = (): Locator => selectors.getByRole('button', { name: 'Send', exact: true }).first();
const chatLaneToggle = (): Locator => selectors.getByRole('button', { name: 'Toggle Chat lane' });

type Box = Readonly<{ left: number; top: number; right: number; bottom: number; width: number; height: number }>;

type LayerAudit = Readonly<{
  viewport: Readonly<{ width: number; height: number }>;
  /** Width the document scrolls past the viewport. */
  documentOverflow: number;
  /** How many visible actions were judged. */
  judged: number;
  /** Why each failing action fails: under 24px, outside the viewport or its clip, covered, or overlapping another. */
  problems: readonly string[];
}>;

/**
 * Judge every visible action on screen: each one a tap can reach (`elementFromPoint` at its centre lands in it) must
 * be at least 24 × 24 (I3; inline text links are WCAG 2.5.8's exception), wholly inside the viewport and any ancestor
 * that clips it sideways, and must not overlap another action in its layer. An action behind another layer (the sheet
 * or a dialog over the stage) is that layer's to answer for, and one scrolled out of its scroller is not on screen.
 *
 * @returns The audit.
 */
const auditLayer = async (): Promise<LayerAudit> =>
  target.evaluate(() => {
    const actionSelector = [
      'button',
      'a[href]',
      '[role="button"]',
      '[role="slider"]',
      '[role="tab"]',
      '[role="switch"]',
      '[role="checkbox"]',
      '[role="radio"]',
      '[role="menuitem"]',
      '[role="option"]',
      'input:not([type="hidden"])',
      'select',
    ].join(', ');
    const layerSelector = '[role="dialog"], [role="alertdialog"]';
    const width = document.documentElement.clientWidth;
    const height = window.innerHeight;
    type Judged = { element: HTMLElement; box: DOMRect; layer: Element | undefined };
    const describe = (element: Element): string => {
      const label = element.getAttribute('aria-label') ?? element.textContent.trim().slice(0, 30);
      const slot = element instanceof HTMLElement ? element.dataset['slot'] : undefined;
      const what = slot ? `[${slot}]` : `.${String(element.getAttribute('class')).split(' ').slice(0, 3).join('.')}`;
      return `${element.tagName.toLowerCase()}${what} "${label}"`;
    };
    /** A control a person can aim at: shown, hit-testable, and more than a visually hidden 1px box. */
    const isAimable = (element: HTMLElement): boolean =>
      !element.closest('[aria-hidden="true"], [inert]') &&
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      getComputedStyle(element).pointerEvents !== 'none' &&
      element.getBoundingClientRect().width > 1 &&
      element.getBoundingClientRect().height > 1;
    /** The vertical clip its scrollers give it, and the first ancestor that cuts it off sideways. */
    /* A drawer resting at 50% whose grabber says Expand (Rule 5, WCAG 2.5.7) is the full screen moved down: its lower
     * half is reached by expanding it, which lifts everything in it to the drawer's top snap by this much. */
    const expandLift = (parent: HTMLElement, parentBox: DOMRect, style: CSSStyleDeclaration): number => {
      const expand = parent.matches('[data-vaul-drawer]')
        ? parent.querySelector<HTMLElement>('[data-slot="drawer-expand"][aria-label="Expand"]')
        : null;
      return expand?.closest('[data-vaul-drawer]') === parent
        ? Math.max(0, parentBox.top - (Number.parseFloat(style.top) || 0))
        : 0;
    };
    const clipOf = (
      element: HTMLElement,
      box: DOMRect,
    ): { top: number; bottom: number; sideways?: string; vertical?: string } => {
      const clip: { top: number; bottom: number; sideways?: string; vertical?: string } = { top: 0, bottom: height };
      // Feasible top-edge positions after scrolling each ancestor, intersected with every intervening clip.
      // A hidden/clip ancestor contributes no movement; an outer scroller cannot repair clipping inside it.
      let reachableTop = box.top;
      let reachableBottom = box.top;
      let escapesToFixedBlock = getComputedStyle(element).position === 'fixed';
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        // Fixed descendants escape intermediate overflow until the ancestor establishing their containing block.
        const establishesFixedBlock =
          [
            style.transform,
            style.translate,
            style.rotate,
            style.scale,
            style.perspective,
            style.filter,
            style.backdropFilter,
          ].some((value) => value !== '' && value !== 'none') ||
          /layout|paint|strict|content/u.test(style.contain) ||
          /transform|translate|rotate|scale|perspective|filter/u.test(style.willChange) ||
          style.contentVisibility === 'auto';
        if (escapesToFixedBlock && !establishesFixedBlock) {
          continue;
        }
        escapesToFixedBlock = style.position === 'fixed';
        const parentBox = parent.getBoundingClientRect();
        if (style.overflowY !== 'visible') {
          clip.top = Math.max(clip.top, parentBox.top);
          clip.bottom = Math.min(clip.bottom, parentBox.bottom);
          if (/auto|scroll/u.test(style.overflowY)) {
            reachableTop -= Math.max(0, parent.scrollHeight - parent.clientHeight - parent.scrollTop);
            reachableBottom += parent.scrollTop;
          }
          reachableTop = Math.max(reachableTop, parentBox.top);
          reachableBottom = Math.min(reachableBottom, parentBox.bottom - box.height);
          if (reachableTop > reachableBottom + 0.5 && clip.vertical === undefined) {
            clip.vertical = `${describe(element)} is cut off vertically by ${describe(parent)} without scroll recovery`;
          }
        }
        reachableTop -= expandLift(parent, parentBox, style);
        const cutSideways = box.left < parentBox.left - 0.5 || box.right > parentBox.right + 0.5;
        /* A sideways scroller lets a person scroll the rest in, as a vertical one does, so long as the action fits it
         * whole; others clip. Dockview's tab strip hides its native overflow and scrolls with its own scrollbar. */
        const isScroller = /auto|scroll/u.test(style.overflowX) || parent.classList.contains('dv-tabs-container');
        const scrollsSideways =
          isScroller && parent.scrollWidth > parent.clientWidth && box.width <= parent.clientWidth + 0.5;
        if (style.overflowX !== 'visible' && !scrollsSideways && clip.sideways === undefined && cutSideways) {
          clip.sideways = `${describe(element)} is cut off sideways by ${describe(parent)}`;
        }
      }
      if (
        Math.max(reachableTop, 0) > Math.min(reachableBottom, height - box.height) + 0.5 &&
        clip.vertical === undefined
      ) {
        clip.vertical = `${describe(element)} leaves the viewport vertically without scroll recovery`;
      }
      return clip;
    };
    /** What a tap at its centre reaches: it, another layer over it, or something in its own layer covering it. */
    const tapAt = (element: HTMLElement, box: DOMRect): 'reaches' | 'behind' | string => {
      const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
      if (!hit) {
        return `${describe(element)} has its centre off screen`;
      }
      if (element.contains(hit) || (hit instanceof HTMLLabelElement && hit.control === element)) {
        return 'reaches';
      }
      const hitLayer = hit.closest(layerSelector) ?? undefined;
      if (hitLayer && hitLayer !== (element.closest(layerSelector) ?? undefined) && !hitLayer.contains(element)) {
        return 'behind';
      }
      /* The orientation cube stacks under the viewer bar by design (`ViewerStage`): on a short stage the bar's tool rows
       * reach over it and take the taps there, so the cube is behind the bar, not covered within it. */
      if (element.closest('.viewport-gizmo-cube') && hit.closest('[data-slot="viewer-controls"]')) {
        return 'behind';
      }
      return `${describe(element)} is covered by ${describe(hit)}`;
    };
    const problems: string[] = [];
    const judged: Judged[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(actionSelector)) {
      if (!isAimable(element)) {
        continue;
      }
      const box = element.getBoundingClientRect();
      // Wholly beside the viewport is offstage (a lane parked off screen), not on screen; part-way is judged.
      if (box.left >= width - 0.5 || box.right <= 0.5) {
        continue;
      }
      const clip = clipOf(element, box);
      // Exclude a clipped control only when scrolling can actually bring the whole target into view.
      if (box.top < clip.top - 0.5 || box.bottom > clip.bottom + 0.5) {
        if (clip.vertical) {
          problems.push(clip.vertical);
        }
        continue;
      }
      const tap = tapAt(element, box);
      if (tap === 'behind') {
        // Behind another layer: that layer is judged, not what it covers.
        continue;
      }
      if (tap !== 'reaches') {
        problems.push(tap);
        continue;
      }
      const isInlineLink = element.tagName === 'A' && getComputedStyle(element).display === 'inline';
      if (!isInlineLink && (box.width < 23.5 || box.height < 23.5)) {
        problems.push(`${describe(element)} is ${box.width.toFixed(1)}×${box.height.toFixed(1)}, under 24px`);
      }
      if (box.left < -0.5 || box.right > width + 0.5) {
        problems.push(
          `${describe(element)} leaves the viewport sideways (${box.left.toFixed(1)}–${box.right.toFixed(1)})`,
        );
      } else if (clip.sideways) {
        problems.push(clip.sideways);
      }
      judged.push({ element, box, layer: element.closest(layerSelector) ?? undefined });
    }
    const within = (inner: DOMRect, outer: DOMRect): boolean =>
      inner.left >= outer.left - 0.5 &&
      inner.right <= outer.right + 0.5 &&
      inner.top >= outer.top - 0.5 &&
      inner.bottom <= outer.bottom + 0.5;
    /* Two actions in one layer collide when their boxes cross each other's edges. One nested in the other, or a row's
     * own action drawn over its row (a ⋯ on a sidebar link), is not a collision: both took a tap at their centres. */
    const collides = (first: Judged, second: Judged): boolean => {
      if (
        first.layer !== second.layer ||
        first.element.contains(second.element) ||
        second.element.contains(first.element)
      ) {
        return false;
      }
      if (within(first.box, second.box) || within(second.box, first.box)) {
        return false;
      }
      const overlapX = Math.min(first.box.right, second.box.right) - Math.max(first.box.left, second.box.left);
      const overlapY = Math.min(first.box.bottom, second.box.bottom) - Math.max(first.box.top, second.box.top);
      return overlapX > 1 && overlapY > 1;
    };
    for (const [index, first] of judged.entries()) {
      for (const second of judged.slice(index + 1)) {
        if (collides(first, second)) {
          problems.push(`${describe(first.element)} overlaps ${describe(second.element)}`);
        }
      }
    }
    return {
      viewport: { width, height },
      documentOverflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - width,
      judged: judged.length,
      problems,
    };
  });

/**
 * Assert the generic T5 rules for the state on screen and return the audit.
 *
 * @param state - The state's name, for the failure message.
 */
const expectWholeLayer = async (state: string): Promise<LayerAudit> => {
  const audit = await auditLayer();
  if (audit.problems.length > 0) {
    await target.screenshot(undefined, 'mobile-matrix-audit-failure.png');
    await target.writeArtifact('mobile-matrix-audit-failure.json', JSON.stringify({ state, audit }, null, 2));
  }
  expect(audit.documentOverflow, `${state}: the page scrolls sideways`).toBeLessThanOrEqual(0);
  expect(audit.problems, `${state}: actions`).toEqual([]);
  expect(audit.judged, `${state}: no action was on screen to judge`).toBeGreaterThan(0);
  return audit;
};

const boxOf = async (locator: Locator, what: string): Promise<Box> =>
  target.evaluateLocator(
    locator,
    (element, name) => {
      const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
      if (width === 0 && height === 0) {
        throw new Error(`${name} has no layout box.`);
      }
      return { left, top, right, bottom, width, height };
    },
    what,
  );

/** Whether a tap at the element's centre reaches it. */
const reachable = async (locator: Locator): Promise<boolean> =>
  target.evaluateLocator(locator, (element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
    return hit !== null && element.contains(hit);
  });

/** Wait for a rendered stage with geometry, saving the stage's evidence if it never becomes ready. */
const waitForModelReady = async (): Promise<void> => modelReady({ diagnostics: 'mobile-matrix-stage-not-ready' });

/**
 * Open a touch phone at `viewport` on the seed route and wait for its geometry.
 *
 * @param viewport - The phone's size.
 * @param route - The seed route.
 */
const openPhoneProject = async (
  viewport: Readonly<{ width: number; height: number }>,
  route: string = seedRoute,
): Promise<void> => {
  await target.commands.uiOpenTarget({ hasTouch: true, isMobile: true });
  await prepareComposerPage();
  await target.setViewport(viewport);
  await target.navigate(route);
  await target.expectUrl(/\/w\/[^/]+\/[^/?]+/u, 120_000);
  await target.expectVisible(navigation(), 60_000);
  await target.expectVisible(titleButton(), 60_000);
  await waitForModelReady();
};

/** The project's 48px bar: three controls, each at least 40px tall, side by side inside it (D2, I3). */
const expectTopBar = async (viewport: Readonly<{ width: number }>): Promise<void> => {
  const bar = await boxOf(topBar(), 'The project top bar');
  expect(bar.top).toBeLessThanOrEqual(0.5);
  expect(bar.right).toBeLessThanOrEqual(viewport.width + 0.5);
  const controls = await target.evaluateLocator(topBar(), (element) =>
    [...element.querySelectorAll('button')].map((button) => {
      const { left, right, top, bottom, width, height } = button.getBoundingClientRect();
      return { name: button.getAttribute('aria-label') ?? 'title', left, right, top, bottom, width, height };
    }),
  );
  expect(controls).toHaveLength(3);
  for (const control of controls) {
    expect(control.height, `${control.name} height`).toBeGreaterThanOrEqual(projectPhoneFloors.topBarControl);
    expect(control.top).toBeGreaterThanOrEqual(bar.top - 0.5);
    expect(control.bottom).toBeLessThanOrEqual(bar.bottom + 0.5);
  }
  const [sidebar, title, share] = controls;
  expect(sidebar!.width).toBeGreaterThanOrEqual(projectPhoneFloors.topBarControl);
  expect(share!.width).toBeGreaterThanOrEqual(projectPhoneFloors.topBarControl);
  expect(sidebar!.right).toBeLessThanOrEqual(title!.left + 0.5);
  expect(title!.right).toBeLessThanOrEqual(share!.left + 0.5);
};

/**
 * The gap under the floating tab bar and the resting composer (`--nav-gap`): the bottom safe-area inset less 14px, and
 * never under 12px (floating chrome, 2026-12-10).
 *
 * @param inset - The bottom safe-area inset.
 * @returns The gap in CSS pixels.
 */
const navGap = (inset: number): number => Math.max(inset - 14, 12);

/**
 * The resting phone composer's gap above the screen's bottom: `--nav-gap` in an installed app, and 1px in a browser tab,
 * whose toolbar already stands below the page (`--composer-floor`, operator 2026-12-11).
 *
 * @param inset - The bottom safe-area inset.
 * @returns The gap in CSS pixels.
 */
const composerGap = async (inset: number): Promise<number> =>
  (await target.evaluate(() => globalThis.matchMedia('(display-mode: browser)').matches)) ? 1 : navGap(inset);

/**
 * The nav: a 3rem capsule floating over the stage, 1.25rem in from each side (48px and 20px at the default text size,
 * growing with it) and `--nav-gap` above the screen's bottom (floating chrome, #3548), whose four destinations a tap
 * reaches.
 *
 * @param inset - The bottom safe-area inset.
 * @returns The nav's box.
 */
const expectNavigation = async (inset = 0): Promise<Box> => {
  const nav = await boxOf(navigation(), 'The workbench nav');
  const { innerHeight, innerWidth, rem } = await target.evaluate(() => ({
    innerHeight: window.innerHeight,
    innerWidth: document.documentElement.clientWidth,
    rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  }));
  const floatGap = Math.abs(nav.bottom - (innerHeight - navGap(inset)));
  expect(floatGap, 'the nav floats --nav-gap above the bottom').toBeLessThanOrEqual(0.5);
  expect(Math.abs(nav.height - 3 * rem)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(nav.left - 1.25 * rem)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(nav.right - (innerWidth - 1.25 * rem))).toBeLessThanOrEqual(0.5);
  for (const name of ['Chat', 'Parameters', 'Model', 'All']) {
    // oxlint-disable-next-line no-await-in-loop -- one destination at a time.
    const button = await boxOf(navButton(name), `The ${name} destination`);
    expect(button.height, `${name} height`).toBeGreaterThanOrEqual(projectPhoneFloors.navDestination);
    expect(button.top).toBeGreaterThanOrEqual(nav.top - 0.5);
    expect(button.bottom).toBeLessThanOrEqual(nav.bottom + 0.5);
    // oxlint-disable-next-line no-await-in-loop -- one destination at a time.
    expect(await reachable(navButton(name)), `${name} should take a tap`).toBe(true);
    // Its icon and label stay inside it on one line each, at any text size.
    // oxlint-disable-next-line no-await-in-loop -- one destination at a time.
    const spill = await target.evaluateLocator(navButton(name), (element) => {
      const outer = element.getBoundingClientRect();
      return [...element.querySelectorAll(':scope > span:not([hidden])')]
        .map((part) => part.getBoundingClientRect())
        .filter((part) => part.top < outer.top - 0.5 || part.bottom > outer.bottom + 0.5)
        .map(
          (part) =>
            `${part.top.toFixed(1)}–${part.bottom.toFixed(1)} outside ${outer.top.toFixed(1)}–${outer.bottom.toFixed(1)}`,
        );
    });
    expect(spill, `${name}'s icon and label should stay inside it`).toEqual([]);
  }
  return nav;
};

/**
 * The viewer bar: one group of tools (scaled with the root text size), 36px on the `toolbar` surface at phone width and
 * 28px from 768px (WP8), docked beside its show and hide toggle, inside the stage (D6).
 */
const expectViewerBar = async (): Promise<void> => {
  const layout = await target.evaluateLocator(viewerControls(), (group) => {
    const toBox = (element: Element): Box => {
      const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    const frame = group.closest('[data-viewer-frame]');
    const toggle = frame?.querySelector('[data-slot="viewer-controls-toggle"]');
    if (!frame || !toggle) {
      throw new Error('The viewer bar is not on a viewer stage beside its toggle.');
    }
    return {
      frame: toBox(frame),
      group: toBox(group),
      toggle: toBox(toggle),
      tools: [...group.querySelectorAll('button')]
        .filter((button) => button.getClientRects().length > 0)
        .map((button) => ({
          name: button.getAttribute('aria-label') ?? '',
          box: toBox(button),
          // A wider bar shows some tools' labels beside their icons (a container query); those grow sideways only.
          labelled: [...button.querySelectorAll('span')].some(
            (span) => span.checkVisibility() && span.textContent.trim() !== '',
          ),
        })),
      /* The tools are sized in rem, so text zoom scales them with the rest of the page. */
      scale: Number.parseFloat(getComputedStyle(document.documentElement).fontSize) / 16,
      isPhone: globalThis.matchMedia('(max-width: 767px)').matches,
    };
  });
  // #2022 moved the grid size and units into Viewer settings, so Section starts the tools.
  const names = layout.tools.map(({ name }) => name);
  expect(names.filter((name) => name.startsWith('Grid '))).toEqual([]);
  const tools = layout.tools.slice(names.indexOf('Section view'));
  // A phone has no Measure.
  expect(tools.map(({ name }) => name)).toEqual(
    expect.arrayContaining(
      layout.isPhone
        ? ['Section view', 'Fit view', 'Viewer settings']
        : ['Section view', 'Measure', 'Fit view', 'Viewer settings'],
    ),
  );
  if (layout.isPhone) {
    expect(tools.map(({ name }) => name)).not.toContain('Measure');
  }
  const size = (layout.isPhone ? 36 : 28) * layout.scale;
  for (const tool of tools) {
    expect([tool.name, tool.box.height]).toEqual([tool.name, size]);
    if (tool.labelled) {
      expect(tool.box.width, tool.name).toBeGreaterThanOrEqual(size);
    } else {
      expect([tool.name, tool.box.width]).toEqual([tool.name, size]);
    }
  }
  // The bar opens out of the stage's corner, its line ending before the show and hide toggle beside it.
  expect(layout.group.right).toBeLessThanOrEqual(layout.toggle.left);
  expect(layout.group.left).toBeGreaterThanOrEqual(layout.frame.left - 0.5);
  expect(layout.group.right).toBeLessThanOrEqual(layout.frame.right + 0.5);
};

/**
 * The stage state: the model fills the screen under the floating top bar and nav with no blank band, the viewer bar is
 * whole.
 *
 * @param viewport - The phone's size.
 * @param inset - The bottom safe-area inset.
 */
const expectStage = async (viewport: Readonly<{ width: number }>, inset = 0): Promise<void> => {
  await expect.poll(async () => target.getAttribute(navButton('Model'), 'aria-current')).toBe('page');
  await target.expectCount(selectors.getByCss('[data-slot="mobile-surface"]'), 0);
  // A phone's bar starts closed behind its toggle.
  await openViewerTools();
  await expectTopBar(viewport);
  const nav = await expectNavigation(inset);
  const bar = await boxOf(topBar(), 'The project top bar');
  const frame = await boxOf(selectors.getByCss('[data-viewer-frame]').first(), 'The viewer stage');
  /* Floating chrome (2026-12-10): the stage runs the full height under the top controls and the nav, which float over
   * it, without a Dockview header (D1). */
  expect(frame.top).toBeLessThanOrEqual(0.5);
  expect(frame.bottom).toBeGreaterThanOrEqual((await target.evaluate(() => window.innerHeight)) - 0.5);
  expect(frame.left).toBeLessThanOrEqual(0.5);
  expect(frame.right).toBeGreaterThanOrEqual(viewport.width - 0.5);
  // Nothing blank between the bar and the nav: every point down the left edge, the middle and the right edge lands in
  // the stage's pane, never on the page behind it.
  const blanks = await target.evaluate(
    ({ from, to }) => {
      const misses: string[] = [];
      const width = document.documentElement.clientWidth;
      for (let y = from + 1; y < to - 1; y += 8) {
        for (const x of [1, width / 2, width - 1]) {
          const hit = document.elementFromPoint(x, y);
          if (!hit || hit === document.body || hit === document.documentElement) {
            misses.push(`${String(Math.round(x))},${String(Math.round(y))}`);
          }
        }
      }
      return misses;
    },
    { from: bar.bottom, to: nav.top },
  );
  expect(blanks, 'blank points between the bar and the nav').toEqual([]);
  await expectViewerBar();
  const visibleHeaders = await target.evaluate(
    () =>
      [...document.querySelectorAll<HTMLElement>('.dv-tabs-and-actions-container')].filter((header) =>
        header.checkVisibility(),
      ).length,
  );
  expect(visibleHeaders, 'D1: phones have no dock strip, Split or tab close').toBe(0);
  await expectWholeLayer('stage');
};

/**
 * Chat at Half: the grabber row and the header's grab strip are one target of 40px or more, and the drawer covers the
 * nav, which hides (OP50). The chat fills the drawer, a full-height box moved down to the detent, and its composer is the
 * drawer's bottom-pinned slot (OP79, OP83): the chat starts on screen, and the resting composer and Send are whole and
 * reachable, the composer's bottom its rest gap (`composerGap`) above the screen's bottom at most (floating chrome).
 *
 * @param viewport - The phone's size.
 * @param inset - The bottom safe-area inset the drawer docks on.
 */
const expectChatAtHalf = async (viewport: Readonly<{ width: number }>, inset = 0): Promise<void> => {
  await tapDestination('Chat');
  await target.expectVisible(composer(), 60_000);
  await expect.poll(detent).toBe(detents.half);
  await sheetSettled();
  await expectTopBar(viewport);
  expect(await target.isVisible(navigation()), 'OP50: the nav hides under an open workbench drawer').toBe(false);
  const floor = (await target.evaluate(() => window.innerHeight)) - (await composerGap(inset));
  const handle = await boxOf(grabber(), 'The grabber');
  const header = await boxOf(
    selectors.getByRole('region', { name: 'Chat', exact: true }).getByCss('[data-slot=floating-panel-content-header]'),
    'The chat header',
  );
  // The grabber row and the header under it, the grab strip, are one drag target with no row of space between them.
  expect(Math.abs(header.top - handle.bottom)).toBeLessThanOrEqual(1);
  expect(header.bottom - handle.top).toBeGreaterThanOrEqual(projectPhoneFloors.grabber);
  const chat = await boxOf(selectors.getByRole('region', { name: 'Chat', exact: true }), 'The chat surface');
  expect(chat.top, 'the chat starts on screen').toBeLessThan(floor);
  for (const [what, locator] of [
    ['The composer', composer()],
    ['Send', send()],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- each in turn.
    const box = await boxOf(locator, what);
    expect(box.bottom, `${what} should end its rest gap above the bottom`).toBeLessThanOrEqual(floor + 0.5);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.left).toBeGreaterThanOrEqual(-0.5);
    expect(box.right).toBeLessThanOrEqual(viewport.width + 0.5);
    // oxlint-disable-next-line no-await-in-loop -- each in turn.
    expect(await reachable(locator), `${what} should take a tap`).toBe(true);
  }
  await expectWholeLayer('Chat at Half');
};

/** All: its destinations fit across the sheet without sideways scroll, each one whole. */
const expectAllOpen = async (): Promise<void> => {
  // An open drawer hides the nav (OP50): All opens from the Model view.
  await closeOpenSheet();
  await target.click(navButton('All'), { touch: true });
  await target.expectVisible(allSheet());
  await motionSettled();
  const overflow = await target.evaluateLocator(allSheet(), (sheet) => sheet.scrollWidth - sheet.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expectWholeLayer('All open');
};

/** The project sheet: each row is a 40px target inside the viewport. */
const expectProjectSheetOpen = async (viewport: Readonly<{ width: number }>): Promise<void> => {
  await target.click(titleButton(), { touch: true });
  await target.expectVisible(projectSheet());
  await motionSettled();
  const rows = await target.evaluateLocator(projectSheet(), (sheet) =>
    [...sheet.querySelectorAll<HTMLElement>('[data-slot="project-sheet-row"]')].map((row) => {
      const { height, right } = row.getBoundingClientRect();
      return { height, right };
    }),
  );
  expect(rows.length).toBeGreaterThanOrEqual(3);
  for (const row of rows) {
    expect(row.height).toBeGreaterThanOrEqual(projectPhoneFloors.projectSheetRow);
    expect(row.right).toBeLessThanOrEqual(viewport.width + 0.5);
  }
  await expectWholeLayer('project sheet open');
};

/**
 * A view's actions in All: a responsive menu pushed as a page in the All sheet, titled with the view's file name, whose
 * rows are a group of buttons named for the page (the `menuitem` roles need a `menu` parent a drawer does not have).
 */
const viewActions = (fileName = 'touch-parameters.js'): Locator =>
  allSheet().getByRole('group', { name: fileName, exact: true });

/** Close whatever sheet or dialog is open with Escape and wait for it to leave. */
const dismiss = async (locator: Locator): Promise<void> => {
  await target.keyboardPress('Escape');
  await target.expectCount(locator, 0, 30_000);
  await motionSettled();
};

/** Return to the stage through Model (D8). */
const returnToStage = async (): Promise<void> => {
  await tapDestination('Model');
  await target.expectCount(selectors.getByCss('[data-slot="mobile-surface"]'), 0, 30_000);
  await motionSettled();
};

test.each(['hidden', 'clip', 'auto', 'scroll'] as const)(
  'audits vertically clipped controls with overflow %s',
  async (overflow) => {
    await target.setViewport({ width: 360, height: 780 });
    await target.evaluate((overflowY) => {
      document.body.replaceChildren();
      const clip = document.createElement('div');
      clip.style.cssText = 'position:fixed;top:40px;left:40px;width:100px;height:48px';
      clip.style.overflowY = overflowY;
      const button = document.createElement('button');
      button.textContent = 'Clipped action';
      button.style.cssText = 'display:block;width:80px;height:40px;margin-top:32px';
      clip.append(button);
      document.body.append(clip);
    }, overflow);
    const audit = await auditLayer();
    if (overflow === 'auto' || overflow === 'scroll') {
      expect(audit.problems).toEqual([]);
    } else {
      expect(audit.problems).toEqual(expect.arrayContaining([expect.stringContaining('Clipped action')]));
    }
  },
);

test.each([false, true])('audits a fixed action with a transformed containing ancestor: %s', async (transformed) => {
  await target.setViewport({ width: 360, height: 780 });
  await target.evaluate((hasTransform) => {
    document.body.replaceChildren();
    const clip = document.createElement('div');
    clip.style.cssText = 'position:absolute;top:0;left:0;width:200px;height:100px;overflow:hidden';
    if (hasTransform) {
      clip.style.transform = 'translateZ(0)';
    }
    const button = document.createElement('button');
    button.textContent = 'Fixed action';
    button.style.cssText = 'position:fixed;top:80px;left:40px;width:100px;height:40px';
    clip.append(button);
    document.body.append(clip);
  }, transformed);
  const audit = await auditLayer();
  if (transformed) {
    expect(audit.problems).toEqual(expect.arrayContaining([expect.stringContaining('Fixed action')]));
  } else {
    expect(await reachable(selectors.getByRole('button', { name: 'Fixed action' }))).toBe(true);
    expect(audit.problems).toEqual([]);
  }
});

test('reports a dialog action covered by page chrome', async () => {
  await target.setViewport({ width: 360, height: 780 });
  await target.evaluate(() => {
    document.body.replaceChildren();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.style.cssText = 'position:fixed;top:40px;left:40px;width:100px;height:48px';
    const button = document.createElement('button');
    button.textContent = 'Dialog action';
    button.style.cssText = 'width:80px;height:40px';
    dialog.append(button);
    const navigation = document.createElement('nav');
    navigation.textContent = 'Page navigation';
    navigation.style.cssText = 'position:fixed;top:40px;left:40px;width:100px;height:48px;z-index:2';
    document.body.append(dialog, navigation);
  });
  const audit = await auditLayer();
  expect(audit.problems).toEqual(expect.arrayContaining([expect.stringContaining('"Dialog action" is covered by')]));
});

describe('the phone shell across portrait widths', () => {
  test.each(portraitViewports)(
    'keeps the stage, Half, All and the project sheet whole at $width×$height',
    async (viewport) => {
      await openPhoneProject(viewport);

      await expectStage(viewport);
      if (viewport.width === 320) {
        await target.screenshot(undefined, `mobile-matrix-stage-${String(viewport.width)}.png`);
      }

      await expectChatAtHalf(viewport);
      if (viewport.width === 360) {
        await target.screenshot(undefined, `mobile-matrix-half-${String(viewport.width)}.png`);
      }

      await expectAllOpen();
      if (viewport.width === 390) {
        await target.screenshot(undefined, `mobile-matrix-all-${String(viewport.width)}.png`);
      }
      await dismiss(allSheet());

      await returnToStage();
      await expectProjectSheetOpen(viewport);
      if (viewport.width === 390) {
        await target.screenshot(undefined, `mobile-matrix-project-sheet-${String(viewport.width)}.png`);
      }
      await dismiss(projectSheet());
      await expectStage(viewport);
    },
  );
});

test('switches model files through phone Files actions without desktop tabs', async () => {
  await openPhoneProject(portraitViewports[1], '/__e2e/project-file-tree?main=touch-parameters');
  for (const file of ['box-corner.js', 'touch-parameters.js']) {
    // oxlint-disable-next-line no-await-in-loop -- each file switch uses the real phone navigation in sequence.
    await target.click(navButton('All'), { touch: true });
    // oxlint-disable-next-line no-await-in-loop -- the All sheet must open before its destination is tapped.
    await target.click(allSheet().getByRole('button', { name: 'Files', exact: true }), { touch: true });
    // oxlint-disable-next-line no-await-in-loop -- expand the parent directories before reaching the file action.
    await target.expectVisible(selectors.getByRole('tree', { name: 'Project files' }));
    for (const path of ['public', 'public/models']) {
      const folder = selectors.getByCss(`[data-file-tree-path="${path}"]`);
      // oxlint-disable-next-line no-await-in-loop -- open only closed ancestors of the file being selected.
      if ((await target.getAttribute(folder, 'aria-expanded')) !== 'true') {
        // oxlint-disable-next-line no-await-in-loop -- a child is reachable only after its parent opens.
        await target.click(folder, { touch: true, position: { x: 8, y: 14 } });
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- a touch-visible menu is the phone's file-view selection route.
    await target.click(
      selectors
        .getByCss(`[data-file-tree-path="public/models/${file}"]`)
        .getByRole('button', { name: `More actions for ${file}` }),
      {
        touch: true,
      },
    );
    // oxlint-disable-next-line no-await-in-loop -- choose the real viewer action, not a programmatic projection edit.
    await target.click(selectors.getByRole('menuitem', { name: 'Open in Viewer', exact: true }), { touch: true });
    const title = `public/models/${file}`;
    const selectedTab = selectors.getByCss(`.dv-tab.dv-active-tab[aria-label="${title}"]`);
    // oxlint-disable-next-line no-await-in-loop -- the tab component's accessible name carries the full entry path.
    await target.expectCount(selectedTab, 1);
    // oxlint-disable-next-line no-await-in-loop -- verify the selected view's durable file identity as well as its title.
    const selectedView = await target.getAttribute(selectedTab, 'data-tab-panel-id');
    // oxlint-disable-next-line no-await-in-loop -- wait for that selected view's persisted record.
    await expect
      .poll(async () => {
        const tree = await readWorkbenchTree();
        const bytes = tree[`/.tau/workbench/views/${selectedView}.json`];
        return bytes ? (JSON.parse(bytes) as { entryPath: string }).entryPath : undefined;
      })
      .toBe(`public/models/${file}`);
    // oxlint-disable-next-line no-await-in-loop -- the selected file must produce geometry before judging it.
    await waitForModelReady();
    // oxlint-disable-next-line no-await-in-loop -- return to Model after the newly selected canvas is ready for input.
    await tapDestination('Model');
    // oxlint-disable-next-line no-await-in-loop -- every selected model retains the phone composition.
    await expectStage(portraitViewports[1]);
  }
  await target.expectCount(selectors.getByCss('.dv-tab'), 2);
  await target.screenshot(undefined, 'mobile-matrix-file-switch-360.png');
});

test('keeps both ends of the All focus loop visible at 320px', async () => {
  await openPhoneProject(portraitViewports[0]);
  await target.click(navButton('All'), { touch: true });
  await motionSettled();
  const first = allSheet().getByRole('button', { name: 'Open file', exact: true });
  const last = allSheet().getByRole('button', { name: 'Console', exact: true });
  const focusedName = async (): Promise<string | undefined> =>
    target.evaluate(
      () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? undefined,
    );
  /* All rests at 50% with its lower rows laid out off screen below (OP79); a keyboard user reaches full with the
   * grabber's Expand button (WCAG 2.5.7, Rule 5), and the loop is checked there. */
  const expand = allSheet().getByRole('button', { name: 'Expand', exact: true });
  await target.focus(expand);
  await target.keyboardPress('Enter');
  await target.expectVisible(allSheet().getByRole('button', { name: 'Collapse', exact: true }));
  await motionSettled();
  await target.focus(last);
  /* The loop runs from the last surface through the sheet's grabber (Collapse at full) and its header's Close, at the
   * start (Rule 6a), to its first surface. */
  await target.keyboardPress('Tab');
  await expect.poll(focusedName).toBe('Collapse');
  await target.keyboardPress('Tab');
  await expect.poll(focusedName).toBe('Close');
  await target.keyboardPress('Tab');
  await expect.poll(focusedName).toBe('Open file');
  expect(await reachable(first)).toBe(true);
  const heading = await boxOf(allSheet().getByRole('heading', { name: 'Views', exact: true }), 'Views heading');
  const firstBox = await boxOf(first, 'Open file');
  expect(heading.bottom).toBeLessThanOrEqual(firstBox.top);
  expect(await reachable(allSheet().getByRole('heading', { name: 'Views', exact: true }))).toBe(true);
  await target.keyboardPress('Shift+Tab');
  await expect.poll(focusedName).toBe('Close');
  await target.keyboardPress('Shift+Tab');
  await expect.poll(focusedName).toBe('Collapse');
  await target.keyboardPress('Shift+Tab');
  await expect.poll(focusedName).toBe('Console');
  expect(await reachable(last)).toBe(true);
  await target.keyboardPress('Tab');
  await target.keyboardPress('Tab');
  await target.keyboardPress('Tab');
  expect(await reachable(first)).toBe(true);
});

test('reveals the exact nested viewer file when Files has never mounted', async () => {
  await openPhoneProject(
    portraitViewports[1],
    '/__e2e/project-file-tree?main=touch-parameters&workspace=phone-cold-file-reveal',
  );
  await target.expectCount(selectors.getByRole('tree'), 0);
  await target.click(navButton('All'), { touch: true });
  await target.click(
    allSheet()
      .getByRole('button', { name: /More actions/ })
      .first(),
    { touch: true },
  );
  /* The view's menu is a page pushed in the All sheet, which rests at 50%; its lower rows are reached by expanding the
   * sheet, as a person drags it up (Rule 5). */
  await target.click(selectors.getByRole('button', { name: 'Expand', exact: true }), { touch: true });
  await motionSettled();
  await target.click(viewActions().getByRole('button', { name: 'Reveal in Files', exact: true }), { touch: true });
  await motionSettled();
  const files = selectors.getByRole('region', { name: 'Files', exact: true });
  await target.expectVisible(files);
  await target.expectAttribute(files.getByRole('treeitem', { name: 'public', exact: true }), 'aria-expanded', 'true');
  await target.expectAttribute(files.getByRole('treeitem', { name: 'models', exact: true }), 'aria-expanded', 'true');
  const item = files.getByRole('treeitem', { name: 'touch-parameters.js', exact: true });
  await target.expectAttribute(item, 'aria-selected', 'true');
  expect(await reachable(item)).toBe(true);
  await target.screenshot(undefined, 'mobile-matrix-cold-file-reveal-360.png');
});

test('opens a fresh same-file view and keeps view actions reachable after closing every view', async () => {
  const viewport = portraitViewports[1];
  const workspace = 'phone-view-actions';
  const entryPath = 'public/models/touch-parameters.js';
  await openPhoneProject(viewport, `/__e2e/project-file-tree?main=touch-parameters&workspace=${workspace}`);
  const activeTab = selectors.getByCss('.dv-tab.dv-active-tab');
  const originalId = await target.getAttribute(activeTab, 'data-tab-panel-id');
  expect(originalId).toBeTruthy();
  const originalPath = `/.tau/workbench/views/${originalId}.json`;
  await expect
    .poll(
      async () => {
        const tree = await readWorkbenchTree(workspace);
        return tree[originalPath];
      },
      { timeout: 60_000 },
    )
    .toBeDefined();
  const before = await readWorkbenchTree(workspace);
  expect(before['/tau.json']).toBeDefined();

  await target.click(navButton('All'), { touch: true });
  const openFile = () => allSheet().getByRole('button', { name: 'Open file', exact: true });
  /* The picker is a page pushed in the All sheet, never a second drawer (Mobile UI Policy, Rule 5). */
  const picker = () => selectors.getByRole('region', { name: 'Open File', exact: true });
  await target.click(openFile(), { touch: true });
  await target.expectVisible(picker());
  await dismiss(picker());
  await target.expectVisible(allSheet());
  await expect
    .poll(async () =>
      target.evaluate(
        () =>
          document.activeElement instanceof HTMLElement && document.activeElement.dataset['openViewFile'] !== undefined,
      ),
    )
    .toBe(true);
  expect(await reachable(openFile())).toBe(true);

  const selectSameFile = async (): Promise<void> => {
    await target.click(openFile(), { touch: true });
    await target.expectVisible(picker());
    await target.fill(picker().getByCss('[cmdk-input]'), 'touch-parameters');
    await target.click(picker().getByCss(`[cmdk-item][data-value="${entryPath}"]`), { touch: true });
    await target.waitFor(() => document.querySelector('[role="dialog"][data-vaul-drawer]') === null, undefined, {
      timeout: 10_000,
    });
    await waitForModelReady();
    await expect
      .poll(async () =>
        target.evaluate(
          () =>
            document.activeElement?.textContent === 'Model' &&
            document.activeElement.closest('nav[aria-label="Workbench"]') !== null,
        ),
      )
      .toBe(true);
    expect(await reachable(navButton('Model'))).toBe(true);
    await expectStage(viewport);
  };
  await selectSameFile();
  await target.expectCount(selectors.getByCss('.dv-tab'), 2);
  const freshId = await target.getAttribute(activeTab, 'data-tab-panel-id');
  expect(freshId).toBeTruthy();
  expect(freshId).not.toBe(originalId);
  const freshPath = `/.tau/workbench/views/${freshId}.json`;
  await expect
    .poll(
      async () => {
        const tree = await readWorkbenchTree(workspace);
        const bytes = tree[freshPath];
        return bytes ? (JSON.parse(bytes) as { entryPath: string }).entryPath : undefined;
      },
      { timeout: 60_000 },
    )
    .toBe(entryPath);
  const created = await readWorkbenchTree(workspace);
  expect(created['/tau.json']).toBe(before['/tau.json']);
  expect(JSON.parse(created[originalPath]!)).toEqual(JSON.parse(before[originalPath]!));
  await target.reload();
  await waitForModelReady();
  await target.expectCount(selectors.getByCss('.dv-tab'), 2);
  await target.expectAttribute(activeTab, 'data-tab-panel-id', freshId!);
  await target.click(navButton('All'), { touch: true });
  await motionSettled();
  await expectWholeLayer('All view actions');
  await target.screenshot(undefined, 'mobile-matrix-view-actions-360.png');
  await target.click(
    allSheet()
      .getByCss(`[data-view-id="${freshId}"]`)
      .getByRole('button', { name: /More actions/ }),
    { touch: true },
  );
  await target.expectCount(viewActions().getByRole('button', { name: 'Split Right' }), 0);
  await target.screenshot(undefined, 'mobile-matrix-view-menu-360.png');
  await target.click(viewActions().getByRole('button', { name: 'Close view', exact: true }), { touch: true });
  await target.expectCount(selectors.getByCss('.dv-tab'), 1);
  await expect
    .poll(
      async () => {
        const tree = await readWorkbenchTree(workspace);
        return tree[freshPath];
      },
      { timeout: 60_000 },
    )
    .toBeUndefined();
  const afterClose = await readWorkbenchTree(workspace);
  expect(afterClose[originalPath]).toBeDefined();
  await expect
    .poll(async () =>
      target.evaluate(
        () =>
          document.activeElement instanceof HTMLElement && document.activeElement.dataset['openViewFile'] !== undefined,
      ),
    )
    .toBe(true);
  await target.click(
    allSheet()
      .getByCss(`[data-view-id="${originalId}"]`)
      .getByRole('button', { name: /More actions/ }),
    { touch: true },
  );
  await target.expectAttribute(
    viewActions().getByRole('button', { name: 'Close other views' }),
    'aria-disabled',
    'true',
  );
  await target.click(viewActions().getByRole('button', { name: 'Close view', exact: true }), { touch: true });
  await target.expectCount(selectors.getByCss('.dv-tab'), 0);
  await expect
    .poll(async () =>
      target.evaluate(
        () =>
          document.activeElement instanceof HTMLElement && document.activeElement.dataset['openViewFile'] !== undefined,
      ),
    )
    .toBe(true);
  expect(await reachable(openFile())).toBe(true);
  await target.screenshot(undefined, 'mobile-matrix-empty-view-actions-360.png');
  await selectSameFile();
  await target.expectCount(selectors.getByCss('.dv-tab'), 1);
  const afterReopen = await readWorkbenchTree(workspace);
  expect(afterReopen['/tau.json']).toBe(before['/tau.json']);
});

test('reselects same-file saved views through All after reload without changing their records', async () => {
  const workspace = 'phone-saved-views';
  await openPhoneProject(portraitViewports[1], `/__e2e/project-file-tree?main=touch-parameters&workspace=${workspace}`);
  const layoutPath = '/.tau/workbench/layout.json';
  const frontPath = '/.tau/workbench/views/phone-front.json';
  const rightPath = '/.tau/workbench/views/phone-right.json';
  await expect
    .poll(
      async () => {
        const tree = await readWorkbenchTree(workspace);
        return tree[layoutPath];
      },
      { timeout: 60_000 },
    )
    .toBeDefined();
  const initialTree = await readWorkbenchTree(workspace);
  const initial = JSON.parse(initialTree[layoutPath]!) as Record<string, unknown>;
  const entryPath = 'public/models/touch-parameters.js';
  const front = JSON.stringify({
    version: 1,
    entryPath,
    name: 'Front inspection',
    camera: { kind: 'preset', preset: 'front' },
    grid: { unit: 'mm' },
  });
  const right = JSON.stringify({
    version: 1,
    entryPath,
    name: 'Right inspection',
    camera: { kind: 'preset', preset: 'right' },
    grid: { unit: 'in' },
  });
  await writeWorkbenchFile(frontPath, front, workspace);
  await writeWorkbenchFile(rightPath, right, workspace);
  await writeWorkbenchFile(
    layoutPath,
    JSON.stringify({
      ...initial,
      viewer: {
        kind: 'group',
        tabs: [
          { kind: 'view', view: 'phone-front' },
          { kind: 'view', view: 'phone-right' },
        ],
        active: 0,
      },
    }),
    workspace,
  );
  await target.reload();
  await waitForModelReady();
  const cameras: number[][] = [];
  for (const [id, name, unit, keyboard] of [
    ['phone-right', 'Right inspection', 'in', false],
    ['phone-front', 'Front inspection', 'mm', true],
    ['phone-right', 'Right inspection', 'in', false],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- each saved view is selected from the existing All sheet.
    await target.click(navButton('All'), { touch: true });
    const choice = allSheet()
      .getByRole('region', { name: 'Views', exact: true })
      .getByRole('button', { name: `${name} · touch-parameters.js`, exact: true });
    // oxlint-disable-next-line no-await-in-loop -- every target must be visible and named before it is used.
    await target.expectVisible(choice);
    // oxlint-disable-next-line no-await-in-loop -- audit the settled drawer, as the other All cases do.
    await motionSettled();
    // oxlint-disable-next-line no-await-in-loop -- the distinguishing name must be visible, not only accessible.
    const visibleName = await target.evaluateLocator(choice, (button) => {
      const label = button.querySelector('span')!;
      const text = label.firstChild!;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, text.textContent!.indexOf(' · '));
      return { nameRight: range.getBoundingClientRect().right, labelRight: label.getBoundingClientRect().right };
    });
    expect(visibleName.nameRight).toBeLessThanOrEqual(visibleName.labelRight + 0.5);
    // oxlint-disable-next-line no-await-in-loop -- the added section must keep the existing target/clip audit whole.
    await expectWholeLayer('All with saved views');
    if (keyboard) {
      // oxlint-disable-next-line no-await-in-loop -- exercise the same choice through keyboard activation.
      await target.focus(choice);
      // oxlint-disable-next-line no-await-in-loop -- focus must remain visible before Enter.
      expect(await reachable(choice)).toBe(true);
      // oxlint-disable-next-line no-await-in-loop -- activate the focused saved view.
      await target.keyboardPress('Enter');
    } else {
      // oxlint-disable-next-line no-await-in-loop -- exercise real touch activation.
      await target.click(choice, { touch: true });
    }
    // oxlint-disable-next-line no-await-in-loop -- selection closes All and restores the Model destination.
    await target.waitFor(() => document.querySelector('[role="dialog"][data-vaul-drawer]') === null, undefined, {
      timeout: 10_000,
    });
    if (keyboard) {
      // oxlint-disable-next-line no-await-in-loop -- dismissal must restore a visible focus destination.
      await expect
        .poll(async () =>
          target.evaluate(
            () =>
              document.activeElement?.closest('nav[aria-label="Workbench"]') !== null &&
              document.activeElement?.textContent === 'Model',
          ),
        )
        .toBe(true);
      // oxlint-disable-next-line no-await-in-loop -- focus must land on a reachable Model button, not a hidden tab.
      expect(await reachable(navButton('Model'))).toBe(true);
    }
    // oxlint-disable-next-line no-await-in-loop -- the selected panel identity, not merely a file match, must change.
    await target.expectAttribute(selectors.getByCss(`.dv-tab[data-tab-panel-id="${id}"]`), 'aria-selected', 'true');
    // oxlint-disable-next-line no-await-in-loop -- wait for the selected record's geometry.
    await waitForModelReady();
    // oxlint-disable-next-line no-await-in-loop -- a phone's bar starts closed behind its toggle.
    await openViewerTools();
    // oxlint-disable-next-line no-await-in-loop -- its saved settings must be applied to the live viewer.
    await target.click(selectors.getByRole('button', { name: 'Viewer settings' }).last(), { touch: true });
    // On a phone the settings open in their drawer, not a menu.
    const settingsDrawer = selectors.getByRole('dialog', { name: 'Viewer settings' });
    // oxlint-disable-next-line no-await-in-loop -- the saved grid unit reads on the drawer's Grid & units row.
    await target.expectVisible(
      settingsDrawer.getByRole('button', { name: new RegExp(`^Grid & units, .* ${unit}(?:,|$)`, 'u') }),
    );
    // oxlint-disable-next-line no-await-in-loop -- close the drawer before the camera and screenshot.
    await target.keyboardPress('Escape');
    // oxlint-disable-next-line no-await-in-loop -- the drawer must be gone from the screenshot.
    await target.expectCount(settingsDrawer, 0);
    // oxlint-disable-next-line no-await-in-loop -- capture the rendered camera, not only the authored record.
    cameras.push(
      // oxlint-disable-next-line no-await-in-loop -- capture each selected live camera before switching away.
      await target.evaluate(() => [...globalThis.__TAU_SECTION_VIEW_TEST__!.getCamera().position]),
    );
    // oxlint-disable-next-line no-await-in-loop -- capture the selected geometry before All overlays the stage.
    await target.screenshot(undefined, `mobile-matrix-saved-view-${id}.png`);
    // oxlint-disable-next-line no-await-in-loop -- reload proves selection survives panel reconstruction.
    await target.reload();
    // oxlint-disable-next-line no-await-in-loop -- the same selected panel must be restored after reload.
    await target.expectAttribute(
      selectors.getByCss(`.dv-tab[data-tab-panel-id="${id}"]`),
      'aria-selected',
      'true',
      60_000,
    );
    // oxlint-disable-next-line no-await-in-loop -- settle each restored viewer before continuing.
    await waitForModelReady();
  }
  expect(cameras[0]).not.toEqual(cameras[1]);
  for (let axis = 0; axis < 3; axis++) {
    expect(cameras[2]![axis]).toBeCloseTo(cameras[0]![axis]!, 3);
  }
  const finalFiles = await readWorkbenchTree(workspace);
  expect(JSON.parse(finalFiles[frontPath]!)).toEqual(JSON.parse(front));
  expect(JSON.parse(finalFiles[rightPath]!)).toEqual(JSON.parse(right));
  await target.click(navButton('All'), { touch: true });
  expect(await seriousAxeViolations({ selector: '[role="dialog"]' })).toEqual([]);
  await target.screenshot(undefined, 'mobile-matrix-saved-views-360.png');
});

describe.each(themes)('the phone shell in %s', (theme) => {
  test('keeps the top bar, viewer bar, sheet and All whole and readable at 360×780', async () => {
    const viewport = portraitViewports[1];
    await openPhoneProject(viewport);
    await chooseTheme(theme);
    await waitForModelReady();
    await motionSettled();
    await expectStage(viewport);
    await expectChatAtHalf(viewport);
    expect(
      await seriousAxeViolations({ rules: ['color-contrast'], selector: '[data-slot="mobile-project-top-bar"]' }),
    ).toEqual([]);
    expect(await seriousAxeViolations({ rules: ['color-contrast'], selector: 'nav[aria-label="Workbench"]' })).toEqual(
      [],
    );
    await target.screenshot(undefined, `mobile-matrix-theme-${theme.replaceAll(' ', '-').toLowerCase()}-360.png`);
    await expectAllOpen();
    expect(await seriousAxeViolations({ rules: ['color-contrast'], selector: '[role="dialog"]' })).toEqual([]);
    await dismiss(allSheet());
  });
});

describe('the 743/744 touch breakpoint', () => {
  test('keeps the phone composition at 743px and the desktop one at 744px, an iPad mini held upright', async () => {
    const phone = { width: 743, height: 1024 };
    await openPhoneProject(phone);
    await expectStage(phone);
    await expectChatAtHalf(phone);
    await target.screenshot(undefined, 'mobile-matrix-breakpoint-743.png');

    await target.setViewport({ width: 744, height: 1024 });
    await target.expectCount(navigation(), 0, 30_000);
    await target.expectCount(topBar(), 0, 30_000);
    await target.expectVisible(chatLaneToggle(), 60_000);
    await waitForModelReady();
    await motionSettled();
    await expect.poll(measureHorizontalOverflow).toEqual({ document: 0, scroller: 0, offenders: [] });
    await expectWholeLayer('desktop at 744');
    await target.screenshot(undefined, 'mobile-matrix-breakpoint-744.png');
  });
});

/**
 * D12: from 768px up the layout is the desktop's, and a coarse pointer adds only I2, I3 and I7 — row actions shown
 * without hover, nothing under 24px, and no keyboard hints.
 *
 * @param state - The state's name.
 */
const expectCoarseDesktop = async (state: string): Promise<void> => {
  expect(await target.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
  await target.expectCount(navigation(), 0);
  await target.expectCount(topBar(), 0);
  await target.expectVisible(chatLaneToggle(), 60_000);
  // I7: the keyboard hints are in the page, and none of them shows.
  const hints = await target.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLElement>('[class~="pointer-coarse:hidden"]')];
    return { present: all.length, shown: all.filter((hint) => hint.checkVisibility()).length };
  });
  expect(hints.present).toBeGreaterThan(0);
  expect(hints.shown).toBe(0);
  await expect.poll(measureHorizontalOverflow).toEqual({ document: 0, scroller: 0, offenders: [] });
  // I3: the dock tab's close glyph (decorative to assistive technology, which closes with Delete) is a 24px target.
  const closes = await target.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.dv-tab .dv-default-tab-action')]
      .filter((glyph) => glyph.checkVisibility({ opacityProperty: true }))
      .map((glyph) => {
        const { width, height } = glyph.getBoundingClientRect();
        return { width, height };
      }),
  );
  expect(closes.length, 'the active dock tab should show its close glyph').toBeGreaterThan(0);
  for (const close of closes) {
    expect(close.width).toBeGreaterThanOrEqual(23.5);
    expect(close.height).toBeGreaterThanOrEqual(23.5);
  }
  await expectWholeLayer(state);
};

describe('the desktop composition under a coarse pointer', () => {
  /* 844×500 is the first height a coarse pointer 844 wide is a desktop: 390 tall is a phone held sideways (Rule 10). */
  test.each([
    { width: 768, height: 1024 },
    { width: 844, height: 500 },
  ])('keeps active tools reachable in a narrow desktop viewer at $width×$height', async (viewport) => {
    await target.commands.uiOpenTarget({ hasTouch: true });
    await prepareComposerPage();
    await target.setViewport(viewport);
    await target.navigate(seedRoute);
    await target.expectUrl(/\/w\/[^/]+\/[^/?]+/u, 120_000);
    await waitForModelReady();
    await motionSettled();
    await expectCoarseDesktop('narrow desktop before tools');
    const sidebarTrigger = selectors.getByRole('button', { name: 'Toggle Sidebar' }).first();
    await target.focus(sidebarTrigger);
    for (let step = 0; step < (viewport.width === 768 ? 4 : 8); step++) {
      // oxlint-disable-next-line no-await-in-loop -- resize through the sidebar's real keyboard control.
      await target.press(sidebarTrigger, 'ArrowRight');
    }
    await motionSettled();
    /* The narrow frame keeps the tools it can hold in the line and lists the rest under More tools (⋯); a tool is
     * started from wherever it is. */
    await waitForModelReady();
    await startViewerTool('Section view', { touch: true });
    await startViewerTool('Measure', { touch: true });
    await target.expectVisible(selectors.getByRole('group', { name: 'Measuring options' }));
    await target.expectVisible(selectors.getByRole('group', { name: 'Section view options' }));
    await motionSettled();
    const toolBounds = await target.evaluateLocator(viewerControls(), (element) => {
      const frame = element.closest('[data-viewer-frame]')!;
      const bounds = (node: Element): Box => {
        const { left, top, right, bottom, width, height } = node.getBoundingClientRect();
        return { left, top, right, bottom, width, height };
      };
      return {
        frame: bounds(frame),
        bar: bounds(element.closest('[data-slot="viewer-controls"]')!),
        controls: [...frame.querySelectorAll('button')].map((button) => ({
          name: button.getAttribute('aria-label') ?? button.textContent,
          box: bounds(button),
        })),
      };
    });
    expect(toolBounds.frame.width).toBeGreaterThanOrEqual(198);
    expect(toolBounds.frame.width).toBeLessThanOrEqual(212);
    expect(toolBounds.frame.right).toBeLessThanOrEqual(viewport.width);
    expect(toolBounds.bar.top).toBeGreaterThanOrEqual(toolBounds.frame.top);
    expect(toolBounds.bar.bottom).toBeLessThanOrEqual(toolBounds.frame.bottom);
    await target.screenshot(undefined, `mobile-matrix-active-tools-${String(viewport.width)}.png`);
    await expectWholeLayer(`narrow desktop with active tools ${JSON.stringify(toolBounds)}`);
    await target.focus(selectors.getByRole('button', { name: 'Done with measure' }));
    await expectWholeLayer('narrow desktop with the last tool action focused');
    await target.screenshot(undefined, `mobile-matrix-active-tools-scrolled-${String(viewport.width)}.png`);
    await target.click(selectors.getByRole('button', { name: 'Done with measure' }), { touch: true });
    await target.expectCount(selectors.getByRole('group', { name: 'Measuring options' }), 0);
    await target.click(selectors.getByRole('button', { name: 'Done with section' }), { touch: true });
    await target.expectCount(selectors.getByRole('group', { name: 'Section view options' }), 0);
    const actions = selectors.getByRole('group', { name: 'Workbench actions', exact: true });
    await target.click(actions.getByRole('button', { name: 'Share', exact: true }), { touch: true });
    await target.expectVisible(selectors.getByRole('region', { name: 'Share project', exact: true }));
    await target.click(actions.getByRole('button', { name: 'Export', exact: true }), { touch: true });
    await target.expectVisible(selectors.getByRole('region', { name: 'Export', exact: true }));
  });

  test('keeps a 1024×1366 touch tablet on the desktop layout with the coarse rules (D12)', async () => {
    await target.commands.uiOpenTarget({ hasTouch: true });
    await prepareComposerPage();
    await target.setViewport({ width: 1024, height: 1366 });
    await target.navigate(seedRoute);
    await target.expectUrl(/\/w\/[^/]+\/[^/?]+/u, 120_000);
    await waitForModelReady();
    await motionSettled();
    await expectCoarseDesktop('tablet 1024×1366');
    await target.screenshot(undefined, 'mobile-matrix-tablet-1024x1366.png');
  });

  test('draws a phone held sideways at 844×390 as the phone shell, with the composer and Send whole', async () => {
    const landscape = { width: 844, height: 390 };
    await openPhoneProject(landscape);
    await waitForModelReady();
    await motionSettled();
    /* Rule 10 (2026-12-13): a coarse pointer under 500px tall is a phone, so the docks, tabs and splits stay away. */
    await target.expectCount(chatLaneToggle(), 0);
    await expect.poll(async () => target.getAttribute(navButton('Model'), 'aria-current')).toBe('page');
    await tapDestination('Chat');
    await target.expectVisible(composer(), 60_000);
    await sheetSettled();
    for (const [what, locator] of [
      ['The composer', composer()],
      ['Send', send()],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each in turn.
      const box = await boxOf(locator, what);
      expect(box.bottom, `${what} should end inside the viewport`).toBeLessThanOrEqual(390.5);
      expect(box.right).toBeLessThanOrEqual(844.5);
      // oxlint-disable-next-line no-await-in-loop -- each in turn.
      expect(await reachable(locator), `${what} should take a tap`).toBe(true);
    }
    await target.screenshot(undefined, 'mobile-matrix-landscape-844x390.png');
  });
});

describe('the phone shell with a home-indicator inset', () => {
  test('floats the nav and the resting composer 20px above the bottom of a 34px inset at 390×844', async () => {
    const viewport = portraitViewports[2];
    const inset = 34;
    await openPhoneProject(viewport);
    await target.emulateSafeAreaInsets({ bottom: inset });
    try {
      // On a home-indicator phone the capsule stands 20px above the screen's bottom, as iOS 26's tab bar does.
      await expect
        .poll(async () => {
          const nav = await boxOf(navigation(), 'The workbench nav');
          return viewport.height - nav.bottom;
        })
        .toBeCloseTo(navGap(inset), 0);
      await expectStage(viewport, inset);
      await expectChatAtHalf(viewport, inset);
      await target.screenshot(undefined, 'mobile-matrix-safe-area-390.png');
    } finally {
      await target.emulateSafeAreaInsets(null);
    }
  });
});

describe('the phone shell at 200% text', () => {
  test('reflows the stage and Half without sideways scroll at 360×780', async () => {
    const viewport = portraitViewports[1];
    await openPhoneProject(viewport);
    await setTextZoom(200);
    try {
      await motionSettled();
      await expectStage(viewport);
      await expectChatAtHalf(viewport);
      await target.screenshot(undefined, 'mobile-matrix-text-200-360.png');
    } finally {
      await setTextZoom(100);
    }
  });
});

type MotionRecord = Readonly<{ what: string; duration: number }>;

/** Record every transition that starts inside a sheet from now on, with its duration in milliseconds. */
const recordSheetTransitions = async (): Promise<void> =>
  target.evaluate(() => {
    const scope = globalThis as typeof globalThis & { tauSheetTransitions?: MotionRecord[] };
    scope.tauSheetTransitions = [];
    document.addEventListener(
      'transitionrun',
      (event) => {
        if (!(event.target instanceof Element) || !event.target.closest('[data-slot="drawer-content"]')) {
          return;
        }
        for (const animation of event.target.getAnimations()) {
          scope.tauSheetTransitions?.push({
            what: `${(event.target instanceof HTMLElement ? event.target.dataset['slot'] : undefined) ?? event.target.tagName.toLowerCase()} ${event.propertyName}`,
            duration: Number(animation.effect?.getComputedTiming().duration ?? 0),
          });
        }
      },
      true,
    );
  });

const readSheetTransitions = async (): Promise<MotionRecord[]> =>
  target.evaluate(
    () => (globalThis as typeof globalThis & { tauSheetTransitions?: MotionRecord[] }).tauSheetTransitions ?? [],
  );

describe('the phone shell with reduced motion', () => {
  test('saves and moves the sheet without a slide at 390×844', async () => {
    const viewport = portraitViewports[2];
    await target.commands.uiOpenTarget({ hasTouch: true, isMobile: true });
    await target.emulateReducedMotion('reduce');
    await prepareComposerPage();
    await target.setViewport(viewport);
    await target.navigate('/__e2e/project-file-tree?main=touch-parameters');
    await target.expectUrl(/\/w\/[^/]+\/[^/?]+/u, 120_000);
    await target.expectVisible(titleButton(), 60_000);
    await waitForModelReady();
    expect(await target.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);

    // A real save: change Width, then Save from the project sheet's History.
    await tapDestination('Parameters');
    const width = selectors.getByRole('region', { name: 'Parameters', exact: true }).getByLabelText('Input for Width');
    await target.expectVisible(width.first(), 60_000);
    await target.fill(width.first(), '31');
    await target.press(width.first(), 'Enter');
    await target.expectValue(width.first(), '31', 30_000);
    await target.click(titleButton(), { touch: true });
    await target.click(projectSheet().getByRole('button', { name: 'History', exact: true }), { touch: true });
    const save = selectors
      .getByRole('region', { name: 'History', exact: true })
      .getByRole('region', { name: 'Where you are', exact: true })
      .getByRole('button', { name: 'Save', exact: true });
    await target.expectVisible(save, 60_000);
    await target.click(save, { touch: true });
    /* OP75: the title holds the name alone; the Saving glyph and its reduced-motion stop live in the project sheet's
     * status line (`mobile-project-top-bar.test.tsx`). */
    await target.expectCount(titleButton().getByCss('[data-slot="status-line"]'), 0);

    // The sheet moves between detents in one step: every transition it starts is the reduced-motion 0.01ms.
    await recordSheetTransitions();
    await moveSheet('End', detents.full);
    await moveSheet('ArrowDown', detents.half);
    const reduced = await readSheetTransitions();
    for (const transition of reduced) {
      expect(transition.duration, transition.what).toBeLessThanOrEqual(1);
    }

    // The same moves with motion allowed do slide, so the recorder sees the sheet's transitions.
    await target.emulateReducedMotion('no-preference');
    await recordSheetTransitions();
    await moveSheet('End', detents.full);
    await moveSheet('Home', detents.half);
    const allowed = await readSheetTransitions();
    expect(Math.max(0, ...allowed.map(({ duration }) => duration))).toBeGreaterThan(100);
    expect(reduced.length, 'the reduced moves should have started transitions too').toBeGreaterThan(0);
  });
});
