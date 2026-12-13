import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';
import type { GatewayScriptTurn } from '#support/agent-host-gateway-script.js';
import { expectFinalizedTurns, reply } from '#support/chat-admission.js';
import { pdfModelName, prepareComposerPage, seededChatIds, selectModel, sendDraft } from '#support/chat-attachments.js';
import { dismissIosKeyboard, installIosKeyboard, iosViewport, openIosKeyboard } from '#support/ios-keyboard.js';
import { openPhoneSearch, phoneSearchField } from '#support/phone-search.js';
import type { StyleRecalcSummary } from '#support/style-recalc-trace.js';
import { waitForStageReady } from '#support/viewer-stage.js';

/*
 * Editor layout performance R6 (I1–I4) and app styling performance S10 (I7–I12): each editor interaction restyles only
 * the subtree it changes, and writes nothing at document level. Chromium's `devtools.timeline` trace counts the
 * elements every style recalculation (`UpdateLayoutTree`) resolved; the counts depend on the DOM and the stylesheets,
 * not on runner speed.
 *
 * Every row also runs three document guards (Tau Brain `research/app-styling-performance.md`, Invariants):
 * - root writes (I8): a `MutationObserver` on `<html>` and `<body>` records no class, attribute or inline style write,
 *   except the row's named exception (the sidebar toggle's `data-sidebar-closed`, a theme change's class);
 * - stylesheet set (I9): no `<style>` or stylesheet `<link>` enters or leaves `<head>`, and `document.fonts.size` holds;
 * - listeners (I10): no non-passive `wheel` or `touchmove` listener is added to or removed from `document`, `window` or
 *   `<body>`.
 * The idle row adds I11 (two idle seconds recalculate almost no style and run no infinite animation on a hidden element), and
 * the sprite read adds I12 (no single-colour symbol is reachable by a style pass).
 *
 * The rows run on a seeded transcript of four replies (B3), each with a paragraph, a list, a highlighted code block and
 * a table: an empty chat under-counts every row that reaches the chat lane.
 *
 * What the R6 rows reported when their regressions were injected (2026-12-09, Tau Brain
 * `editor-layout-performance/runs/2026-12-09-executor/lanes/p3`, `r6-fix-regression-*.log`): a `--x` custom property
 * written on the shell per pointer move takes the divider drag to 40,371 elements (largest 696); a scroll-lock
 * `<style>` while the menu is open takes menu open to 2,507 (largest 1,579) and menu close to 1,603 (largest 1,540); a
 * `--sidebar-panel-width` written on the shell per divider step takes the sidebar divider drag to 23,194 (largest 696).
 * A budget counts elements, not time, so a slower runner does not move it; a change to the editor's DOM or CSS can, and
 * then the new count is measured and written here with its date.
 */

const route = '/__e2e/chat-attachments';
const accountTrigger =
  '#app-sidebar [data-slot="sidebar-footer"] [data-slot="dropdown-menu-trigger"]:not([aria-label])';
const sidebarTrigger = selectors.getByRole('button', { name: 'Toggle Sidebar' }).first();
const chatLaneToggle = (place: 'lane' | 'viewer'): string => `[data-slot="chat-lane-toggle"][data-place="${place}"]`;
/** Each divider drag's pointer steps, each followed by two animation frames so each step restyles once. */
const dragSteps = 30;
/** How long the idle row records. Milliseconds. */
const idleTrace = 2000;
const transcriptTurns = 4;

/**
 * A reply in the shape the transcript rows need: a paragraph, a list, a highlighted code block and a table, so each
 * kind of block the chat renders is in the transcript the rows restyle.
 *
 * @param turn - The reply's number, which keeps each reply's text distinct.
 * @returns The reply's markdown.
 */
const transcriptReply = (turn: number): string =>
  [
    `Reply ${turn}: the bracket keeps a 3 mm wall and a 2 mm fillet on every inside edge, so it prints without supports.`,
    '',
    '- Base plate 40 × 30 mm',
    '- Two M4 clearance holes',
    '- One gusset under the arm',
    '',
    '```ts',
    `export const bracket${turn} = (wall: number): number => wall * 2 + ${turn};`,
    '```',
    '',
    '| Part | Width | Depth |',
    '| --- | --- | --- |',
    `| Plate | 40 | ${30 + turn} |`,
    '| Arm | 12 | 8 |',
  ].join('\n');

const transcriptScript: readonly GatewayScriptTurn[] = Array.from({ length: transcriptTurns }, (_, index) =>
  reply(transcriptReply(index + 1)),
);

type Budget = Readonly<{ elements: number; largest: number }>;

/**
 * Element budgets per interaction. `elements` sums every recalculation of the interaction; `largest` bounds the widest
 * single recalculation, the scope one invalidation reached. Each trace runs from an idle page until the page is idle
 * again (`measure`). Measured on 2026-12-10 in Chromium on the development server, with the seeded transcript, at
 * `origin/main` f52f740f with the open fixes of app styling performance merged (taucad/tau#3563, #3564, #3565, #3567
 * and #3568), and with each of them left out in turn: each budget is the largest run with every fix plus 10–20 %.
 * "Before" is the same row at f52f740f alone, or at the commit before the fix it names. A row whose fix has not merged
 * fails until it has.
 */
const budgets = {
  /*
   * 30 pointer steps and back: 3,240–3,392 elements, largest 807–814 (the chat lane and its transcript). Before the
   * `:has()` conversions 6,375, largest 854; without taucad/tau#3568 alone 4,303.
   */
  divider: { elements: 4200, largest: 1000 },
  /*
   * The shell's sidebar divider, 30 steps and back: 3,022–3,061 elements, largest 973. `elements` is the guard against
   * an inherited custom property written on the shell per step (Finding 5, `--sidebar-panel-width`): such a write
   * restyles about 700 elements a step, so it multiplies the sum but barely moves `largest`.
   */
  sidebarDivider: { elements: 3700, largest: 1170 },
  /* The menu and its trigger: 273 elements, largest 73. */
  menuOpen: { elements: 330, largest: 90 },
  /* 92–99 elements, largest 75. */
  menuClose: { elements: 155, largest: 90 },
  /*
   * S3 (I10): the command palette, a modal dialog, opened (1,295–1,354 elements, largest 330) and closed (668–937,
   * largest 311–326). Its scroll lock's `wheel` and `touchmove` listeners belong on the overlay root; before
   * taucad/tau#3557 they were added to and removed from `document`.
   */
  paletteOpen: { elements: 1650, largest: 400 },
  paletteClose: { elements: 1130, largest: 400 },
  /*
   * Closed and opened again: the sidebar and the lanes it resizes. 5,905–6,189 elements, largest 1,849–1,850; with one
   * of the `:has()` conversions left out, at most 6,963. Before them 10,118 (B3: the R6 budget of 10,300 was measured
   * on an empty chat).
   */
  sidebarToggle: { elements: 7400, largest: 2250 },
  /*
   * S1 (I7): one element appended to the transcript's last message and removed, and a `data-state` set and cleared on
   * a lane button. 453 elements, largest 176: the message's own row, whose subject `:has()` is allowed (form 3). Before
   * the `:has()` conversions, a non-subject `:has()` anchored on the frame restyled the frame for each: 3,424, largest
   * 855; without taucad/tau#3568 alone 1,233, largest 362. The research expected a `largest` of 60, measured on a page
   * without a transcript.
   */
  frameMutation: { elements: 550, largest: 220 },
  /*
   * S7 (I8): another tab writes the facts this one already holds. Nothing on `<html>` changes: 0 elements. Before
   * taucad/tau#3560 the theme class was removed and added again: 1,859 elements, largest 1,852.
   */
  factWrite: { elements: 60, largest: 60 },
  /*
   * S4 (I9): the chat lane collapsed and expanded; its composer unmounts and mounts again. 3,100–3,600 elements,
   * largest 489. Before the `:has()` conversions 12,054, largest 861; without taucad/tau#3565 alone 4,437, without
   * #3568 alone 5,721. Before taucad/tau#3558 tiptap's `<style>` left and entered `<head>`.
   */
  chatLane: { elements: 4100, largest: 600 },
  /*
   * A theme change restyles the document: 11,454–12,195 elements, largest 1,853. Before the `:has()` conversions
   * 13,829–14,741. The sprite's share is read by I12 below.
   */
  themeToggle: { elements: 13_500, largest: 2250 },
} as const satisfies Record<string, Budget>;

type Row = keyof typeof budgets;

/** Rows whose interaction may restyle nothing at all. */
const quietRows: ReadonlySet<Row> = new Set(['factWrite']);

/**
 * The `<html>` and `<body>` writes a row may make (I8): the person's own sidebar or theme choice, and one write no fix
 * has removed yet: a modal dialog's dismissable layer sets `pointer-events: none` on `<body>` while it is open.
 */
const allowedRootWrites: Partial<Record<Row, readonly string[]>> = {
  sidebarToggle: ['html data-sidebar-closed'],
  themeToggle: ['html class'],
  paletteOpen: ['body style'],
  paletteClose: ['body style'],
};

/**
 * Two idle seconds under reduced motion (I11): the account row may settle once (36 elements while the session check
 * retries with no API), and nothing else recalculates. A spinner is caught by the hidden-animation read, which runs
 * with motion.
 */
const idleBudget = { recalcs: 12, elements: 60 } as const;

/**
 * S2: a keyboard cycle with the search surface open. 212–416 elements, largest 106; before the `:has()` conversions
 * 10,068, largest 1,256; without taucad/tau#3565 alone 519, without #3567 alone 8,824, without #3568 alone 1,007.
 * Before taucad/tau#3556 the variables were written on `<html>`.
 */
const keyboardBudget = { elements: 480, largest: 130 } as const;

/** What the document guards saw over one interaction. */
type DocumentGuards = Readonly<{
  /** `<html>` and `<body>` attribute writes, as `html class`. */
  rootWrites: readonly string[];
  /** `<style>` and stylesheet `<link>` elements that entered or left `<head>`. */
  sheets: readonly string[];
  /** `document.fonts.size` before and after. */
  fonts: readonly [number, number];
  /** Non-passive `wheel` and `touchmove` listeners added to or removed from `document`, `window` or `<body>`. */
  listeners: readonly string[];
}>;

type Measurement = StyleRecalcSummary & Readonly<{ guards: DocumentGuards }>;

/**
 * Record, from the page's first script on, every non-passive `wheel` or `touchmove` listener added to or removed from
 * `document`, `window` or `<body>` (I10). Chromium makes these targets' listeners passive unless the caller passes
 * `passive: false`, so only an explicit `false` is recorded.
 */
const installListenerRecorder = async (): Promise<void> =>
  target.addInitScript(() => {
    const records: string[] = [];
    const nonPassive = new WeakSet<EventListenerOrEventListenerObject>();
    const name = (eventTarget: EventTarget): string | undefined => {
      if (eventTarget === globalThis) {
        return 'window';
      }
      if (eventTarget === document) {
        return 'document';
      }
      return eventTarget === document.body ? 'body' : undefined;
    };
    const watched = (type: string): boolean => type === 'wheel' || type === 'touchmove';
    const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
    EventTarget.prototype.addEventListener = function addEventListener(type, listener, options) {
      const where = name(this);
      if (where && watched(type) && listener && typeof options === 'object' && options.passive === false) {
        nonPassive.add(listener);
        records.push(`add ${where} ${type}`);
      }
      add.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function removeEventListener(type, listener, options) {
      const where = name(this);
      if (where && watched(type) && listener && nonPassive.has(listener)) {
        records.push(`remove ${where} ${type}`);
      }
      remove.call(this, type, listener, options);
    };
    Object.defineProperty(globalThis, '__tauListenerRecords', { configurable: true, value: records });
  });

/** Start the root-write and stylesheet guards, and drop the listener records so far. */
const startGuards = async (): Promise<void> => {
  await target.evaluate(() => {
    const listeners = (globalThis as unknown as { __tauListenerRecords: string[] }).__tauListenerRecords;
    listeners.splice(0);
    const rootWrites: string[] = [];
    const sheets: string[] = [];
    const describeSheet = (node: Node): string | undefined => {
      if (node instanceof HTMLStyleElement) {
        const marker = node.getAttributeNames().find((attribute) => attribute.startsWith('data-'));
        return marker === undefined ? 'style' : `style[${marker}]`;
      }
      return node instanceof HTMLLinkElement && node.relList.contains('stylesheet')
        ? `link ${new URL(node.href).pathname}`
        : undefined;
    };
    const record = (mutations: readonly MutationRecord[]): void => {
      for (const mutation of mutations) {
        if (mutation.type === 'attributes') {
          rootWrites.push(`${(mutation.target as Element).localName} ${mutation.attributeName ?? ''}`);
          continue;
        }
        for (const node of mutation.addedNodes) {
          const sheet = describeSheet(node);
          if (sheet !== undefined) {
            sheets.push(`added ${sheet}`);
          }
        }
        for (const node of mutation.removedNodes) {
          const sheet = describeSheet(node);
          if (sheet !== undefined) {
            sheets.push(`removed ${sheet}`);
          }
        }
      }
    };
    const observer = new MutationObserver(record);
    observer.observe(document.documentElement, { attributes: true });
    observer.observe(document.body, { attributes: true });
    observer.observe(document.head, { childList: true });
    const fonts = document.fonts.size;
    const stop = (): DocumentGuards => {
      record(observer.takeRecords());
      observer.disconnect();
      return { rootWrites, sheets, fonts: [fonts, document.fonts.size], listeners: listeners.splice(0) };
    };
    Object.defineProperty(globalThis, '__tauDocumentGuards', { configurable: true, value: stop });
  });
};

const stopGuards = async (): Promise<DocumentGuards> =>
  target.evaluate(() => (globalThis as unknown as { __tauDocumentGuards: () => DocumentGuards }).__tauDocumentGuards());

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

/** What a row reports when its trace lost events: more than any budget. */
const overflowed: StyleRecalcSummary = {
  recalcs: Number.MAX_SAFE_INTEGER,
  elements: Number.MAX_SAFE_INTEGER,
  largest: Number.MAX_SAFE_INTEGER,
  counts: [],
  reasons: ['the trace buffer overflowed'],
};

/**
 * Trace one interaction and guard the document over it, from an idle page until the page is idle again; the trace and
 * the guards stop even when the interaction fails.
 */
const measure = async (interaction: () => Promise<void>): Promise<Measurement> => {
  await settleIdle();
  await startGuards();
  await target.startStyleRecalcTrace();
  try {
    await interaction();
    await settleIdle();
  } catch (error) {
    /* The interaction's error is the one to report; the trace still stops, so the browser does not keep recording. */
    await target.stopStyleRecalcTrace().catch(() => undefined);
    await stopGuards().catch(() => undefined);
    throw error;
  }
  const summary = await target.stopStyleRecalcTrace().catch((error: unknown) => {
    /* A trace that overflowed its buffer recorded more style work than any budget allows: the row fails, the rest run. */
    if (error instanceof Error && error.message.includes('overflowed')) {
      return overflowed;
    }
    throw error;
  });
  return { ...summary, guards: await stopGuards() };
};

/** Assert the document guards of one row (I8, I9, I10). */
const expectGuards = (name: string, guards: DocumentGuards, allowed: readonly string[] = []): void => {
  const detail = `${name}: ${JSON.stringify(guards)}`;
  expect
    .soft(
      guards.rootWrites.filter((write) => !allowed.includes(write)),
      `${detail} (I8)`,
    )
    .toEqual([]);
  expect.soft(guards.sheets, `${detail} (I9)`).toEqual([]);
  expect.soft(guards.fonts[1], `${detail} (I9)`).toBe(guards.fonts[0]);
  expect.soft(guards.listeners, `${detail} (I10)`).toEqual([]);
};

const expectWithin = (name: Row, measurement: Measurement): void => {
  const budget = budgets[name];
  const { guards, ...summary } = measurement;
  const detail = `${name}: ${JSON.stringify(summary)}`;
  if (!quietRows.has(name)) {
    expect.soft(summary.recalcs, detail).toBeGreaterThan(0);
  }
  expect.soft(summary.elements, detail).toBeLessThanOrEqual(budget.elements);
  expect.soft(summary.largest, detail).toBeLessThanOrEqual(budget.largest);
  expectGuards(name, guards, allowedRootWrites[name]);
};

const openEditor = async (): Promise<void> => {
  await target.commands.uiOpenTarget({ deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await installListenerRecorder();
  await prepareComposerPage();
  await target.installAgentHostGatewayFixture(transcriptScript);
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

/** Send the transcript's turns through the composer, each once the last has settled, as a person would (B3). */
const seedTranscript = async (): Promise<void> => {
  await selectModel(pdfModelName);
  const {
    chatIds: [chatId],
  } = await seededChatIds();
  if (chatId === undefined) {
    throw new Error('The chat fixture seeded no chat.');
  }
  for (let turn = 1; turn <= transcriptTurns; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another, as a person sends them.
    await sendDraft(`Describe the bracket, part ${turn}.`);
    // oxlint-disable-next-line no-await-in-loop -- the next turn waits for this one to settle.
    await expectFinalizedTurns(chatId, turn);
  }
  /* The transcript does not follow new replies; bring the last one into view, as a reader would. */
  await target
    .click(selectors.getByRole('button', { name: /scroll to (?:bottom|latest)/iu }), { timeout: 5000 })
    .catch(() => undefined);
  await target.expectVisible(selectors.getByText(`Reply ${transcriptTurns}:`, { exact: false }).last(), 30_000);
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

/** Open the command palette from the sidebar's Search row: a modal dialog, which locks scrolling while open (S3). */
const openPalette = async (): Promise<void> => {
  await target.click(selectors.getByCss('#app-sidebar').getByRole('button', { name: 'Search', exact: true }));
  await target.expectVisible(selectors.getByRole('dialog'), 10_000);
};

const closePalette = async (): Promise<void> => {
  await target.keyboardPress('Escape');
  await target.waitFor(() => document.querySelector('[role="dialog"]') === null, undefined, { timeout: 10_000 });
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

/**
 * What a streamed chunk and a lane's own controls do inside the workspace frame (S1): one element appended to the
 * transcript's last message and removed again, and a `data-state` set and cleared on the chat lane's toggle, each
 * followed by two frames.
 */
const mutateFrame = async (): Promise<void> => {
  await target.evaluate(async (toggleSelector) => {
    const message = [...document.querySelectorAll('[data-project-workspace] article')].at(-1);
    const toggle = document.querySelector<HTMLElement>(toggleSelector);
    if (!message || !toggle) {
      throw new Error('The transcript or the chat lane toggle is not mounted.');
    }
    const frames = async (): Promise<void> =>
      new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      });
    const chunk = document.createElement('span');
    chunk.textContent = ' streamed';
    message.append(chunk);
    await frames();
    chunk.remove();
    await frames();
    toggle.dataset['state'] = 'on';
    await frames();
    delete toggle.dataset['state'];
    await frames();
  }, chatLaneToggle('lane'));
};

/** Another tab writes the client facts this one already holds: its `storage` event re-applies them (S7). */
const writeSameFacts = async (): Promise<void> => {
  await target.evaluate(() => {
    globalThis.dispatchEvent(new StorageEvent('storage', { key: 'tau-client-facts' }));
  });
};

/** Collapse the chat lane from its header and expand it again from the viewer (S4): the composer unmounts and mounts. */
const toggleChatLane = async (): Promise<void> => {
  await target.click(selectors.getByCss(chatLaneToggle('lane')));
  await target.waitFor(() => document.querySelector('[data-project-workspace] .tiptap') === null, undefined, {
    timeout: 10_000,
  });
  await settleIdle();
  await target.click(selectors.getByCss(chatLaneToggle('viewer')));
  await target.waitFor(() => document.querySelector('[data-project-workspace] .tiptap') !== null, undefined, {
    timeout: 10_000,
  });
};

/** The operating system's scheme flips to light and back, and the default `system` theme follows it. */
const toggleTheme = async (): Promise<void> => {
  await target.emulateColorScheme('light');
  await target.waitFor(() => document.documentElement.classList.contains('light'), undefined, { timeout: 10_000 });
  await settleIdle();
  await target.emulateColorScheme('dark');
  await target.waitFor(() => document.documentElement.classList.contains('dark'), undefined, { timeout: 10_000 });
};

/**
 * The sprite as a style pass sees it (I12): its elements, those with no `display: none` ancestor inside it, and the
 * single-colour symbols (no paint server) among those.
 */
const readSprite = async (): Promise<{ elements: number; styled: number; monoStyled: readonly string[] }> =>
  target.evaluate(() => {
    const sprite = document.querySelector('#tau-svg-sprite');
    if (!sprite) {
      throw new Error('The icon sprite is not in the document.');
    }
    const isHidden = (element: Element): boolean => {
      let node: Element | undefined = element;
      while (node && node !== sprite) {
        if (getComputedStyle(node).display === 'none') {
          return true;
        }
        node = node.parentElement ?? undefined;
      }
      return false;
    };
    const elements = [...sprite.querySelectorAll('*')];
    const paintServer = /url\(#|<(?:linearGradient|radialGradient|mask|clipPath|pattern|filter)\b/u;
    return {
      elements: elements.length,
      styled: elements.filter((element) => !isHidden(element)).length,
      monoStyled: [...sprite.querySelectorAll('symbol')]
        .filter((symbol) => !paintServer.test(symbol.outerHTML) && !isHidden(symbol))
        .map((symbol) => symbol.id),
    };
  });

/** Infinite animations running on an element that draws nothing (I11), as `animation on slot`. */
const hiddenInfiniteAnimations = async (): Promise<readonly string[]> =>
  target.evaluate(() =>
    document.getAnimations().flatMap((animation) => {
      const effect = animation.effect instanceof KeyframeEffect ? animation.effect : undefined;
      const element = effect?.target;
      if (
        animation.playState !== 'running' ||
        effect?.getTiming().iterations !== Number.POSITIVE_INFINITY ||
        !(element instanceof Element) ||
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      ) {
        return [];
      }
      const name = animation instanceof CSSAnimation ? animation.animationName : animation.id;
      return [`${name} on ${element.closest<HTMLElement>('[data-slot]')?.dataset['slot'] ?? element.localName}`];
    }),
  );

test('should restyle only the subtree each editor interaction changes', async () => {
  await openEditor();
  await target.emulateReducedMotion('reduce');
  await seedTranscript();

  /* A warm-up of each: the first time also mounts what later times reuse. */
  await dragDivider();
  expect(await dragSidebarDivider(), 'the synthetic drag moves the sidebar divider').toBeGreaterThanOrEqual(50);
  await openAccountMenu();
  await closeAccountMenu();
  await openPalette();
  await closePalette();
  await target.expectAttribute(sidebarTrigger, 'data-open', 'true');
  await toggleSidebar();
  await toggleChatLane();
  await toggleTheme();

  let sidebarGrowth = 0;
  const results = {
    divider: await measure(dragDivider),
    sidebarDivider: await measure(async () => {
      sidebarGrowth = await dragSidebarDivider();
    }),
    menuOpen: await measure(openAccountMenu),
    menuClose: await measure(closeAccountMenu),
    paletteOpen: await measure(openPalette),
    paletteClose: await measure(closePalette),
    sidebarToggle: await measure(toggleSidebar),
    frameMutation: await measure(mutateFrame),
    factWrite: await measure(writeSameFacts),
    chatLane: await measure(toggleChatLane),
    themeToggle: await measure(toggleTheme),
  } satisfies Record<Row, Measurement>;
  const idle = await measure(async () => target.delay(idleTrace));
  /*
   * Reduced motion runs every animation once, so a hidden spinner is only seen spinning with motion (I11). The idle
   * trace above stays under reduced motion: with motion the account row's skeleton pulses while the session check
   * retries with no API (B4), which is visible and allowed.
   */
  await target.emulateReducedMotion('no-preference');
  await settleFrames();
  const animations = await hiddenInfiniteAnimations();
  const sprite = await readSprite();
  console.log(`R6-MEASURE ${JSON.stringify({ ...results, idle, animations, sprite })}`);

  expect(sidebarGrowth, 'the measured drag moves the sidebar divider').toBeGreaterThanOrEqual(50);
  for (const [name, measurement] of Object.entries(results)) {
    expectWithin(name as Row, measurement);
  }
  /* I11 (S6): an idle editor recalculates almost no style, and nothing hidden keeps animating. */
  expect.soft(idle.recalcs, `idle: ${JSON.stringify(idle)}`).toBeLessThanOrEqual(idleBudget.recalcs);
  expect.soft(idle.elements, `idle: ${JSON.stringify(idle)}`).toBeLessThanOrEqual(idleBudget.elements);
  expectGuards('idle', idle.guards);
  expect.soft(animations, 'I11: infinite animations on hidden elements').toEqual([]);
  /* I12 (S5 step one): no single-colour symbol of the sprite is reachable by a style pass. */
  expect.soft(sprite.monoStyled, `I12: ${JSON.stringify({ ...sprite, monoStyled: undefined })}`).toEqual([]);
});

test('should write the visual-viewport variables on the open search surface alone', async () => {
  await target.commands.uiOpenTarget({ hasTouch: true, isMobile: true });
  await installListenerRecorder();
  await installIosKeyboard();
  await target.setViewport(iosViewport);
  await target.navigate(route);
  await target.expectUrl(/\/w\/[^/]+\/[^/?]+\?/u, 60_000);
  await target.emulateReducedMotion('reduce');
  await target.click(selectors.getByRole('button', { name: 'Open sidebar', exact: true }), { touch: true });
  await openPhoneSearch(selectors.getByRole('dialog', { name: 'Sidebar' }).getByRole('button', { name: 'Search' }));

  /* A warm-up: the first keyboard also lays out what later ones reuse. */
  await openIosKeyboard();
  await dismissIosKeyboard();
  await target.focus(phoneSearchField());

  /* S2 (I8): a modelled keyboard cycle writes the variables on the search surface, never on `<html>`. */
  const keyboard = await measure(async () => {
    await openIosKeyboard();
    await settleFrames();
    await target.evaluate(() => {
      (globalThis as unknown as { __iosKeyboard: { close: () => void } }).__iosKeyboard.close();
    });
  });
  console.log(`R6-MEASURE ${JSON.stringify({ keyboard })}`);
  const { guards, ...summary } = keyboard;
  expect.soft(summary.recalcs, `keyboard: ${JSON.stringify(summary)}`).toBeGreaterThan(0);
  expect.soft(summary.elements, `keyboard: ${JSON.stringify(summary)}`).toBeLessThanOrEqual(keyboardBudget.elements);
  expect.soft(summary.largest, `keyboard: ${JSON.stringify(summary)}`).toBeLessThanOrEqual(keyboardBudget.largest);
  expectGuards('keyboard', guards);
});
