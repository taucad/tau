import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';
import type { StyleRecalcSummary } from '#support/style-recalc-trace.js';
import { waitForStageReady } from '#support/viewer-stage.js';

/*
 * Editor layout performance R6 (I1–I4): the chat/viewer divider drag, the account menu and the sidebar toggle each
 * restyle only the subtree they change. Chromium's `devtools.timeline` trace counts the elements every style
 * recalculation (`UpdateLayoutTree`) resolved; the counts depend on the DOM and the stylesheets, not on runner speed.
 *
 * Before taucad/tau#3484 (same probe, iPad Pro 11 landscape, Chromium): divider drag 5,773 elements, menu open 4,641,
 * sidebar toggle 6,712, because each wrote to an ancestor of the whole editor (`--x` custom properties, a scroll-lock
 * <style>, `pointer-events` on <body>) or resized a query container. Each budget below is the count measured on `main`
 * after #3484 plus about 20 %; the measurements and their date are beside each budget. A budget counts elements, not
 * time, so a slower runner does not move it; a change to the editor's DOM or CSS can, and then the new count is
 * measured and written here with its date.
 */

const route = '/__e2e/chat-attachments';
const accountTrigger =
  '#app-sidebar [data-slot="sidebar-footer"] [data-slot="dropdown-menu-trigger"]:not([aria-label])';
const sidebarTrigger = selectors.getByRole('button', { name: 'Toggle Sidebar' }).first();
/** The divider drag's pointer steps, each followed by two animation frames so each step restyles once. */
const dragSteps = 30;

type Budget = Readonly<{ elements: number; largest: number }>;

/**
 * Element budgets per interaction. `elements` sums every recalculation of the interaction; `largest` bounds the
 * widest single recalculation, the scope one invalidation reached. Measured on `main` at 464e936b on 2026-12-09 in
 * Chromium, ten runs on the development server and three on `ui:build` (Tau Brain
 * `editor-layout-performance/runs/2026-12-09-executor/lanes/p3`).
 */
const budgets = {
  /* 30 pointer steps and back: 18,652–19,252 elements (about 540 per step: the two lanes), largest 538–550. */
  divider: { elements: 23_000, largest: 660 },
  /* 230 elements in every run, largest 48: the menu and its trigger. */
  menuOpen: { elements: 280, largest: 60 },
  /* 56–63 elements, largest 47. */
  menuClose: { elements: 75, largest: 60 },
  /* Closed and opened again: 8,686–10,131 elements, largest 1,541–1,543 (the sidebar and the lanes it resizes). */
  sidebarToggle: { elements: 12_500, largest: 1850 },
} as const satisfies Record<string, Budget>;

/** Two animation frames: whatever a step invalidated has been recalculated. */
const settleFrames = async (): Promise<void> =>
  target.evaluate(
    async () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );

const measure = async (interaction: () => Promise<void>): Promise<StyleRecalcSummary> => {
  await settleFrames();
  await target.startStyleRecalcTrace();
  await interaction();
  await settleFrames();
  return target.stopStyleRecalcTrace();
};

const expectWithin = (name: keyof typeof budgets, summary: StyleRecalcSummary): void => {
  const budget = budgets[name];
  const detail = `${name}: ${JSON.stringify(summary)}`;
  expect.soft(summary.recalcs, detail).toBeGreaterThan(0);
  expect.soft(summary.elements, detail).toBeLessThanOrEqual(budget.elements);
  expect.soft(summary.largest, detail).toBeLessThanOrEqual(budget.largest);
};

const openEditor = async (): Promise<void> => {
  await target.commands.uiOpenTarget({ deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await target.setViewport({ width: 1194, height: 834 });
  await target.navigate(route);
  await target.expectUrl(/\/w\/[^/]+\/[^/?]+\?/u, 60_000);
  await target.expectVisible(selectors.getByTestId('cad-viewer-canvas-region').getByCss('canvas').first(), 60_000);
  await waitForStageReady();
  /* The account row is a skeleton until the session check settles. */
  await target.waitFor(
    (selector) => document.querySelector(selector)?.closest('[aria-busy="true"]') === null,
    accountTrigger,
    { timeout: 30_000 },
  );
  await target.evaluate(async () => document.fonts.ready.then(() => undefined));
};

/** The center of the sash between the chat lane and the viewer lane. */
const lanesSash = async (): Promise<{ x: number; y: number }> =>
  target.evaluate(() => {
    const chat = document.querySelector('[data-project-workspace] .split-view-container')?.children[0];
    if (!chat) {
      throw new Error('The chat lane is not mounted.');
    }
    const chatRight = chat.getBoundingClientRect().right;
    const sash = [...document.querySelectorAll('[data-project-workspace] .sash-vertical')]
      .map((element) => element.getBoundingClientRect())
      .filter((bounds) => bounds.width > 0)
      .toSorted((first, second) => Math.abs(first.x - chatRight) - Math.abs(second.x - chatRight))[0];
    if (!sash) {
      throw new Error('The lanes have no sash.');
    }
    return { x: sash.x + sash.width / 2, y: sash.y + sash.height / 2 };
  });

const dragDivider = async (): Promise<void> => {
  const sash = await lanesSash();
  await target.mouseMove(sash.x, sash.y);
  await target.mouseDown();
  for (let step = 1; step <= dragSteps; step += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one pointer step per frame, as a hand drags.
    await target.mouseMove(sash.x + Math.round(Math.sin((step / dragSteps) * Math.PI) * 120), sash.y);
    // oxlint-disable-next-line no-await-in-loop -- one pointer step per frame, as a hand drags.
    await settleFrames();
  }
  await target.mouseMove(sash.x, sash.y);
  await target.mouseUp();
};

const openAccountMenu = async (): Promise<void> => {
  await target.click(selectors.getByCss(accountTrigger));
  await target.expectVisible(selectors.getByRole('menu'), 10_000);
};

const closeAccountMenu = async (): Promise<void> => {
  await target.keyboardPress('Escape');
  await target.waitFor(() => document.querySelector('[role="menu"]') === null, undefined, { timeout: 10_000 });
};

/** Close the sidebar and open it again, each once its transition has ended. */
const toggleSidebar = async (): Promise<void> => {
  await target.click(sidebarTrigger);
  await target.expectAttribute(sidebarTrigger, 'data-open', 'false');
  await target.delay(600);
  await target.click(sidebarTrigger);
  await target.expectAttribute(sidebarTrigger, 'data-open', 'true');
  await target.delay(600);
};

test('should restyle only the subtree each editor interaction changes', async () => {
  await openEditor();
  await target.emulateReducedMotion('reduce');

  /* A warm-up of each: the first time also mounts what later times reuse. */
  await dragDivider();
  await openAccountMenu();
  await closeAccountMenu();
  await target.expectAttribute(sidebarTrigger, 'data-open', 'true');
  await toggleSidebar();

  const results = {
    divider: await measure(dragDivider),
    menuOpen: await measure(openAccountMenu),
    menuClose: await measure(closeAccountMenu),
    sidebarToggle: await measure(toggleSidebar),
  };
  console.log(`R6-MEASURE ${JSON.stringify(results)}`);
  for (const [name, summary] of Object.entries(results)) {
    expectWithin(name as keyof typeof budgets, summary);
  }
});
