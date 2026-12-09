import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';
import type { StyleRecalcSummary } from '#support/style-recalc-trace.js';
import { waitForStageReady } from '#support/viewer-stage.js';

/*
 * Editor layout performance R6 (I1–I4): the chat/viewer divider drag, the shell's sidebar divider drag, the account
 * menu and the sidebar toggle each restyle only the subtree they change. Chromium's `devtools.timeline` trace counts the
 * elements every style recalculation (`UpdateLayoutTree`) resolved; the counts depend on the DOM and the stylesheets,
 * not on runner speed.
 *
 * What this spec reports when the regressions it guards against are injected into the page (2026-12-09, Tau Brain
 * `editor-layout-performance/runs/2026-12-09-executor/lanes/p3`, `r6-fix-regression-*.log`): a `--x` custom property
 * written on the shell per pointer move takes the divider drag to 40,371 elements (largest 696); a scroll-lock
 * `<style>` while the menu is open takes menu open to 2,507 (largest 1,579) and menu close to 1,603 (largest 1,540); a
 * `--sidebar-panel-width` written on the shell per divider step takes the sidebar divider drag to 23,194 (largest 696).
 * Each fails its budget below. None of them reaches the sidebar toggle (8,986 elements with all three), whose budget
 * guards against a restyle of the whole shell, such as a resized query container. Each budget is the count measured after taucad/tau#3484 plus about 20 %; the
 * measurements and their date are beside each budget. A budget counts elements, not time, so a slower runner does not
 * move it; a change to the editor's DOM or CSS can, and then the new count is measured and written here with its date.
 */

const route = '/__e2e/chat-attachments';
const accountTrigger =
  '#app-sidebar [data-slot="sidebar-footer"] [data-slot="dropdown-menu-trigger"]:not([aria-label])';
const sidebarTrigger = selectors.getByRole('button', { name: 'Toggle Sidebar' }).first();
/** Each divider drag's pointer steps, each followed by two animation frames so each step restyles once. */
const dragSteps = 30;

type Budget = Readonly<{ elements: number; largest: number }>;

/**
 * Element budgets per interaction. `elements` sums every recalculation of the interaction; `largest` bounds the
 * widest single recalculation, the scope one invalidation reached. Each trace runs from an idle page until the page
 * is idle again (`measure`). Measured at 07f2b6e0 on 2026-12-09 in Chromium, eight runs on the development server
 * (Tau Brain `editor-layout-performance/runs/2026-12-09-executor/lanes/p3`, `r6-fix-run*.log`).
 */
const budgets = {
  /* 30 pointer steps and back: 18,700–19,829 elements (about 540 per step: the two lanes), largest 538–549. */
  divider: { elements: 23_000, largest: 660 },
  /*
   * The shell's sidebar divider, 30 steps and back: 4,603–6,770 elements, largest 677. The lanes restyle on 6 to 10
   * of the steps, which sets the spread. `elements` is the guard against an inherited custom property written on the
   * shell per step (Finding 5, `--sidebar-panel-width`): such a write restyles about 700 elements a step, so it
   * multiplies the sum but barely moves `largest`.
   */
  sidebarDivider: { elements: 8100, largest: 810 },
  /* 230 elements in every run, largest 48: the menu and its trigger. */
  menuOpen: { elements: 280, largest: 60 },
  /* 56–63 elements, largest 47. */
  menuClose: { elements: 75, largest: 60 },
  /* Closed and opened again: 6,955–8,565 elements, largest 1,540–1,542 (the sidebar and the lanes it resizes). */
  sidebarToggle: { elements: 10_300, largest: 1850 },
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

/**
 * The page has finished what the last interaction started: no viewer canvas is still stretched by its resize hold
 * (`canvasResizeSettle`, 150 ms after the last resize of a burst), then two frames have run and the main thread has
 * been idle once. Debounced work then lands in the interaction that caused it, never in the next one's trace.
 */
const settleIdle = async (): Promise<void> => {
  await target.waitFor(
    () =>
      [...document.querySelectorAll('canvas')].every(
        (canvas) => !(canvas.style.objectFit === 'cover' && canvas.style.width === '100%'),
      ),
    undefined,
    { timeout: 10_000 },
  );
  await target.evaluate(
    async () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            requestIdleCallback(
              () => {
                resolve();
              },
              { timeout: 1000 },
            );
          });
        });
      }),
  );
};

/** Trace one interaction, from an idle page until the page is idle again; the trace stops even when it fails. */
const measure = async (interaction: () => Promise<void>): Promise<StyleRecalcSummary> => {
  await settleIdle();
  await target.startStyleRecalcTrace();
  try {
    await interaction();
    await settleIdle();
  } catch (error) {
    /* The interaction's error is the one to report; the trace still stops, so the browser does not keep recording. */
    await target.stopStyleRecalcTrace().catch(() => undefined);
    throw error;
  }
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

/**
 * Drag the sash between the sidebar and the content 60 px to the right and back, one step per two frames, and return
 * how far the sidebar pane grew. In the iPad emulation the content pane stacks over this sash, so a real pointer
 * cannot grab it; the pointer events go to the sash and to `window`, where Allotment listens during a drag.
 */
const dragSidebarDivider = async (): Promise<number> =>
  target.evaluate(async (steps) => {
    const shell = document.querySelector('[data-slot="application-shell"]');
    const sidebar = document.querySelector('#app-sidebar');
    const sash = [...(shell?.querySelectorAll('.sash-vertical') ?? [])].find(
      (element) => !element.closest('[data-project-workspace]') && element.getBoundingClientRect().width > 0,
    );
    if (!sash || !sidebar) {
      throw new Error('The sidebar divider is not mounted.');
    }
    const bounds = sash.getBoundingClientRect();
    const start = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    const pointer = (type: string, x: number): PointerEvent =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        isPrimary: true,
      });
    const frame = async (): Promise<void> =>
      new Promise((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    const startWidth = sidebar.getBoundingClientRect().width;
    let widest = startWidth;
    sash.dispatchEvent(pointer('pointerdown', start));
    for (let step = 1; step <= steps; step += 1) {
      globalThis.dispatchEvent(pointer('pointermove', start + Math.round(Math.sin((step / steps) * Math.PI) * 60)));
      // oxlint-disable-next-line no-await-in-loop -- one pointer step per frame, as a hand drags.
      await frame();
      // oxlint-disable-next-line no-await-in-loop -- one pointer step per frame, as a hand drags.
      await frame();
      widest = Math.max(widest, sidebar.getBoundingClientRect().width);
    }
    globalThis.dispatchEvent(pointer('pointermove', start));
    globalThis.dispatchEvent(pointer('pointerup', start));
    return widest - startWidth;
  }, dragSteps);

const openAccountMenu = async (): Promise<void> => {
  await target.click(selectors.getByCss(accountTrigger));
  await target.expectVisible(selectors.getByRole('menu'), 10_000);
};

const closeAccountMenu = async (): Promise<void> => {
  await target.keyboardPress('Escape');
  await target.waitFor(() => document.querySelector('[role="menu"]') === null, undefined, { timeout: 10_000 });
};

/**
 * The shell's content pane has reached the toggled sidebar's geometry: the whole shell when the sidebar is closed,
 * the rest beside the sidebar's published width when it is open.
 */
const waitForSidebarLayout = async (open: boolean): Promise<void> =>
  target.waitFor(
    (isOpen) => {
      const shell = document.querySelector<HTMLElement>('[data-slot="application-shell"]');
      const content = document.querySelector('[data-project-workspace]')?.closest('.split-view-view');
      if (!shell || !content) {
        return false;
      }
      const left = content.getBoundingClientRect().left - shell.getBoundingClientRect().left;
      const sidebarWidth = document.querySelector('#app-sidebar')?.getBoundingClientRect().width ?? 0;
      if (!isOpen) {
        return left === 0 && sidebarWidth === 0;
      }
      const width = Number.parseFloat(shell.style.getPropertyValue('--sidebar-panel-width'));
      return width > 0 && left === width && sidebarWidth === width;
    },
    open,
    { timeout: 10_000 },
  );

/** Close the sidebar and open it again, each once the shell has laid out the new geometry and settled. */
const toggleSidebar = async (): Promise<void> => {
  await target.click(sidebarTrigger);
  await target.expectAttribute(sidebarTrigger, 'data-open', 'false');
  await waitForSidebarLayout(false);
  await settleIdle();
  await target.click(sidebarTrigger);
  await target.expectAttribute(sidebarTrigger, 'data-open', 'true');
  await waitForSidebarLayout(true);
};

test('should restyle only the subtree each editor interaction changes', async () => {
  await openEditor();
  await target.emulateReducedMotion('reduce');

  /* A warm-up of each: the first time also mounts what later times reuse. */
  await dragDivider();
  expect(await dragSidebarDivider(), 'the synthetic drag moves the sidebar divider').toBeGreaterThanOrEqual(50);
  await openAccountMenu();
  await closeAccountMenu();
  await target.expectAttribute(sidebarTrigger, 'data-open', 'true');
  await toggleSidebar();

  let sidebarGrowth = 0;
  const results = {
    divider: await measure(dragDivider),
    sidebarDivider: await measure(async () => {
      sidebarGrowth = await dragSidebarDivider();
    }),
    menuOpen: await measure(openAccountMenu),
    menuClose: await measure(closeAccountMenu),
    sidebarToggle: await measure(toggleSidebar),
  };
  console.log(`R6-MEASURE ${JSON.stringify(results)}`);
  expect(sidebarGrowth, 'the measured drag moves the sidebar divider').toBeGreaterThanOrEqual(50);
  for (const [name, summary] of Object.entries(results)) {
    expectWithin(name as keyof typeof budgets, summary);
  }
});
