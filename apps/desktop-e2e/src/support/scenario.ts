/* oxlint-disable no-await-in-loop -- UI steps are intentionally sequential. */
import { chatIdSchema } from '@taucad/project-core/chat-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import { basename, join } from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers/promises';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { expect } from 'vitest';
import type { Locator, Page } from 'playwright';
import type { DesktopSession } from '#support/desktop-app.js';

/**
 * The shared Z scenario (work items Z3 and Z4).
 *
 * Both tiers drive the same path — connect a folder, pick a kernel, pick a
 * model, submit a prompt — and differ only in which model runs and how tight
 * the assertions are afterwards. It is written against the desktop shell's own
 * affordances rather than `ui-e2e`'s cookie seeding. Desktop product
 * preferences are localStorage-backed and its renderer is cookie-free.
 */

const composerSelector = '[aria-label="Ask Tau to build anything..."]';

/**
 * Vitest's `expect` carries no Playwright matchers (`toBeVisible` and friends
 * ship with the separate Playwright test runner, which this suite does not use). Two helpers
 * over `locator.waitFor` and `expect.poll` cover everything the specs assert.
 */
export const expectVisible = async (locator: Locator, timeout = 30_000): Promise<void> => {
  // A match that is on screen, not merely the first in the DOM: the workspace keeps hidden, inert copies of its labels
  // mounted (the phone tab bar frame drawn from first paint, #2348), so `Parameters` or `Files` first resolves to a
  // `display: none` span while the desktop pane that shows the same label is visible.
  await locator.filter({ visible: true }).first().waitFor({ state: 'visible', timeout });
};

/** Assert a locator settles on an exact match count. */
export const expectCount = async (locator: Locator, count: number, timeout = 30_000): Promise<void> => {
  await expect.poll(async () => locator.count(), { timeout }).toBe(count);
};

/** The composer editor, on the home page and inside a project alike. */
export const composerOf = (page: Page): Locator => page.locator(composerSelector).first();

/**
 * The composer, on screen. Under 1120 px a project shows one auxiliary lane
 * (V2 §1, `resolveCompactAuxiliary`), so a new project's Parameters or an
 * opened History leaves the chat lane's composer mounted but hidden; a person
 * presses *Toggle Chat lane*, which makes chat the auxiliary. The home page
 * has no lanes and its composer is already visible.
 *
 * A hidden lane is a 0-width Allotment view (`width: 0px`), not `display: none`, and the composer and agent trigger
 * overflowing it keep a non-empty box, so Playwright still calls them visible while other panes cover them. The lane
 * counts as shown only when the project workspace does not report `data-chat-lane="hidden"`. Pages with no lanes have
 * no such attribute.
 *
 * @param page - The renderer page.
 * @returns The visible composer.
 */
export const revealComposer = async (page: Page): Promise<Locator> => {
  const composer = composerOf(page);
  const hiddenLane = page.locator('[data-chat-lane="hidden"]');
  const toggle = page
    .getByRole('button', { name: 'Toggle Chat lane', exact: true, pressed: false })
    .filter({ visible: true })
    .first();
  await expect
    .poll(
      async () => {
        if ((await composer.isVisible()) && (await hiddenLane.count()) === 0) {
          return true;
        }
        if (await toggle.isVisible()) {
          await toggle.click({ timeout: 5000 }).catch(() => undefined);
        }
        return false;
      },
      { message: 'The chat composer must be on screen', timeout: 60_000 },
    )
    .toBe(true);
  return composer;
};

/**
 * Turn on Settings → Agent → Testing tools for this profile, then reload so the composer reads it. The setting is off by
 * default (#3803), and with it off the host refuses `test_model` (`TOOL_DISABLED`), so a spec whose turn runs GeoSpec
 * tests turns it on first, as a person would.
 *
 * @param page - The renderer page, with the composer on screen.
 */
export const enableTestingTools = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    localStorage.setItem('tau-chat-testing-enabled', 'true');
  });
  await page.reload();
  await expectVisible(composerOf(page), 120_000);
};

/** The chat's stop button — present exactly while a run is in flight. */
export const stopButtonOf = (page: Page): Locator => page.getByRole('button', { name: 'Stop', exact: true }).last();

const filesPaneOf = (page: Page): Locator => page.getByRole('region', { name: /^Files for /u }).first();

/** One file-tree row, addressed by its project-relative path. */
export const fileTreeItemOf = (page: Page, path: string): Locator =>
  filesPaneOf(page).locator(`[data-testid="file-tree-item"][data-file-tree-path="${path}"]`);

/** Proves a fresh Electron profile contains no website privacy or footer surface. */
export const expectDesktopSurfaceBoundary = async (session: DesktopSession): Promise<void> => {
  const { page } = session;
  await expectCount(page.getByRole('button', { name: /^Decline$/iu }), 0);
  await expectCount(page.locator('footer'), 0);
  await expectCount(page.getByRole('link', { name: /^(?:Cookies|Legal)$/iu }), 0);
  expect(await page.evaluate(() => document.cookie)).toBe('');
  expect(await page.context().cookies()).toEqual([]);
  expectNoDesktopAnalytics(session);
};

/** Desktop never sends analytics; the recorder has run since launch. Call again at scenario end. */
export const expectNoDesktopAnalytics = (session: DesktopSession): void => {
  expect(session.analyticsRequests).toEqual([]);
};

/**
 * Assert the shell resolved its credential into a real session.
 *
 * Read `/v1/account/session`, the route the desktop renderer's own `useSession` reads (#2981, Principal ruling P2).
 * A packaged build holds an OAuth access token, which no Better Auth route accepts, so `/v1/auth/get-session`
 * answers `null` there even when the app is signed in; the account route answers a seeded development token too.
 */
export const expectSignedIn = async (page: Page): Promise<void> => {
  const session = await page.evaluate(async () => {
    const environment = (globalThis as unknown as { ENV: Record<string, string> }).ENV;
    const response = await fetch(`${environment['TAU_API_URL']!}/v1/account/session`);
    const body = await response.text();
    return { body: body.slice(0, 200), ok: response.ok, status: response.status };
  });
  /* `ok` first: a CORS rejection or a 5xx body is neither `'null'` nor a
   * session, and asserting only "not null" passed both. */
  expect(session.ok, `account session answered HTTP ${String(session.status)}: ${session.body}`).toBe(true);
  expect(session.body, 'the desktop shell is not authenticated').not.toBe('null');
};

/** Whether keyboard focus is in a composer's editor, where the + menu hands it back once its work is done. */
const isComposerEditorFocused = async (page: Page): Promise<boolean> =>
  page.evaluate((selector) => (document.activeElement?.closest(selector) ?? null) !== null, composerSelector);

/** Wait for the + menu's hand-back of focus to the composer's editor, which runs a frame after the menu is done. */
const expectComposerEditorFocused = async (page: Page, timeout = 30_000): Promise<void> => {
  await expect
    .poll(async () => isComposerEditorFocused(page), {
      message: 'The + menu must hand focus back to the composer',
      timeout,
    })
    .toBe(true);
};

/** The composer frame on screen, on the home page and inside a project alike. */
const composerFrameOf = (page: Page): Locator =>
  page.locator('[class*="group/chat-textarea"]').filter({ visible: true }).first();

/**
 * The composer's + (#2902): it holds attachments and context, and opens the Kernel and, on Home, Location views. It is
 * named "Add context" since #3333 and "Add" before it. Both names match, because T-REH.2's producer is the newest
 * published staging release, which can predate #3333 while these helpers drive it.
 */
const composerAddButton = (page: Page): Locator =>
  composerFrameOf(page).getByRole('button', { name: /^Add(?: context)?$/u });

/**
 * Which generation of the composer's kernel and location pickers a build draws.
 *
 * - `add-menu`: the + menu's Kernel and Location views (#2902), what every build since draws.
 * - `pills`: the bar's `Kernel: …` pill and `Create in …` location chip that #2902 replaced.
 *
 * Only T-REH.2's producer can be on `pills`: it is the newest published staging release, built at its own commit, and
 * that commit can predate #2902 while the helpers driving it are the candidate's. Every other launch is the build
 * under test, so the helpers default to `add-menu` and never fall back on their own.
 */
export type ComposerPickers = 'add-menu' | 'pills';

/**
 * Read which pickers this build draws. Both generations draw the + in the composer's bar, and a `pills` build draws
 * its kernel pill in that same bar in the same render, so once the + is on screen the pill's absence is an answer.
 *
 * @param page - The renderer, on Home, with the composer on screen.
 * @returns The build's picker generation.
 */
export const detectComposerPickers = async (page: Page): Promise<ComposerPickers> => {
  await expectVisible(composerAddButton(page));
  return (await composerFrameOf(page).locator('[data-slot="kernel-pill"]').count()) > 0 ? 'pills' : 'add-menu';
};

/** The `pills` generation's location chip, named `Create in <location>`. */
const locationChipOf = (page: Page): Locator => page.getByRole('button', { name: /^Create in /u }).first();

const escapeRegExp = (text: string): string => text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

/**
 * A test_model card's headline for a run of `total` requirements (#3451): `Passed 1 requirement`, `Passed all 3
 * requirements`, `1 of 3 requirements failed`, `3 requirements` while undecided, or `No tests ran`. A detail such as
 * ` · 1 inconclusive` may follow it.
 *
 * @param total - The requirements GeoSpec selected.
 * @returns The headline's pattern, anchored at its start.
 */
export const testRunHeadline = (total: number): RegExp =>
  total === 0
    ? /^No tests ran\b/u
    : new RegExp(
        `^(?:Passed ${total === 1 ? '' : 'all '}${String(total)} requirements?|\\d+ of ${String(total)} requirements? failed|${String(total)} requirements?)\\b`,
        'u',
      );

/**
 * A screenshot card's headline for `count` images of `file` (#3451): one image is named by its view, such as
 * `Captured isometric view of main.scad`, and several by their count, `Captured 3 views of main.scad`.
 *
 * @param count - The images the capture returned.
 * @param file - The captured file's name.
 * @returns The headline's pattern.
 */
export const capturedHeadline = (count: number, file: string): RegExp =>
  new RegExp(`Captured ${count === 1 ? '.+' : `${String(count)} views`} of ${escapeRegExp(file)}`, 'u');

/** A setting's row in the + menu, named by the setting and, when given, exactly what it is set to. */
const addMenuSettingRow = (page: Page, name: 'Kernel' | 'Location', value?: string): Locator => {
  const setTo = value === undefined ? '' : `\\s*${escapeRegExp(value)}$`;
  return page.getByRole('option', { name: new RegExp(`^${name}${setTo}`, 'u') });
};

/** Close the + menu with Escape and wait until it has handed focus back to the editor. */
const closeAddMenu = async (page: Page): Promise<void> => {
  await page.keyboard.press('Escape');
  await expectComposerEditorFocused(page);
};

/** Open one of the + menu's views, Kernel or Location, as a person does: +, then the setting's row. */
const openAddMenuView = async (page: Page, name: 'Kernel' | 'Location', timeout = 30_000): Promise<void> => {
  await composerAddButton(page).click();
  const row = addMenuSettingRow(page, name);
  await expectVisible(row, timeout);
  await row.first().click();
  await expectVisible(page.getByRole('option', { name: /^Back/u }));
};

/**
 * Read what the + menu says a setting is set to, with the menu opened and closed again.
 *
 * @param page - The renderer page.
 * @param name - The setting.
 * @returns The setting's value as the menu shows it, e.g. `Auto`, `Auto · OpenSCAD` or `Home`.
 */
export const readComposerSetting = async (page: Page, name: 'Kernel' | 'Location'): Promise<string> => {
  await composerAddButton(page).click();
  try {
    const row = addMenuSettingRow(page, name).first();
    await expectVisible(row);
    const text = (await row.textContent()) ?? '';
    return text.replace(new RegExp(`^${name}`, 'u'), '').trim();
  } finally {
    await closeAddMenu(page);
  }
};

/**
 * Expect the + menu to say the composer creates in this location, then close it again.
 *
 * @param page - The renderer, on Home.
 * @param label - The location's name, e.g. `Home` or a folder's name.
 * @param options - How the location is read.
 * @param options.settleTimeout - How long the location may take to settle, in milliseconds.
 * @param options.pickers - The build's picker generation (`detectComposerPickers`); the build under test is `add-menu`.
 */
export const expectComposerLocation = async (
  page: Page,
  label: string,
  options: { readonly settleTimeout?: number; readonly pickers?: ComposerPickers } = {},
): Promise<void> => {
  const { settleTimeout = 30_000, pickers = 'add-menu' } = options;
  if (pickers === 'pills') {
    await expect
      .poll(async () => locationChipOf(page).getAttribute('aria-label'), { timeout: settleTimeout })
      .toBe(`Create in ${label}`);
    return;
  }
  await composerAddButton(page).click();
  await expectVisible(addMenuSettingRow(page, 'Location', label), settleTimeout);
  await closeAddMenu(page);
};

/**
 * Connect a folder from the `pills` generation's location chip. Its picker stays open while the connect runs and
 * closes when it finishes, then queues its request to focus the composer for the next frame; a picker opened before
 * that request ran would be closed under the click. So this waits for the picker to close and two frames to pass.
 */
const connectFolderFromLocationChip = async (page: Page): Promise<void> => {
  const connect = page.getByRole('button', { name: /Connect a folder/u });
  await locationChipOf(page).click();
  await connect.first().click();
  await expect.poll(async () => connect.count(), { timeout: 60_000 }).toBe(0);
  await page.evaluate(
    async () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
};

/**
 * Connect a folder from the + menu's Location view. The native dialog is answered by `TAU_E2E_PICK_DIRECTORY`, so the
 * folder is registered without a modal. The menu closes on the choice and the connect hands focus back to the editor
 * when it finishes, so that hand-back is what this waits for: a + opened before it would be closed under the click.
 *
 * @param page - The renderer, on Home.
 * @param pickers - The build's picker generation (`detectComposerPickers`); the build under test is `add-menu`.
 */
export const connectFolderFromComposer = async (page: Page, pickers: ComposerPickers = 'add-menu'): Promise<void> => {
  await parkPointer(page);
  if (pickers === 'pills') {
    await connectFolderFromLocationChip(page);
    return;
  }
  await openAddMenuView(page, 'Location');
  await page.getByRole('option', { name: /^Connect a folder/u }).click();
  await expectComposerEditorFocused(page, 60_000);
};

/**
 * Point the composer's creation location at the picked folder.
 *
 * @param session - The launched app.
 * @returns Nothing.
 */
export const connectPickedFolder = async (session: DesktopSession): Promise<void> => {
  const { page } = session;
  await connectFolderFromComposer(page);
  await expectComposerLocation(page, basename(session.pickedDirectory), { settleTimeout: 60_000 });
};

/** The agents the sheet's Agent row opens. */
const agentList = (page: Page): Locator => page.locator('[data-slot="agent-list"]');

/**
 * Select a chat model by name through the composer's own selector.
 *
 * @param page - The renderer page.
 * @param modelName - The catalog name, e.g. `Haiku 5.5`.
 * @returns Nothing.
 */
export const selectChatModel = async (page: Page, modelName: string): Promise<void> => {
  await parkPointer(page);
  const composer = await revealComposer(page);
  await composer.click();
  /* The shortcut opens the agent sheet. With a choice of agents, Tau's models are
   * reached through its Agent row, from whichever agent the chat is on. */
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Slash' : 'Control+Slash');
  const agentRow = page.getByRole('button', { name: /^Agent: .*\. Change$/u });
  if (await agentRow.isVisible()) {
    await agentRow.click();
    await agentList(page).getByRole('option', { name: /^Tau/u }).click();
  } else {
    await page.getByRole('button', { name: /^Model: .*\. Change$/u }).click();
  }
  /* The selected row carries its level after the name ("Haiku 5.5High"), so
   * match the name as the option's leading text, not the exact string. */
  const escaped = modelName.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);
  await page
    .getByRole('option', { name: new RegExp(`^${escaped}`, 'u') })
    .first()
    .click();
  await page.keyboard.press('Escape');
};

/**
 * Open the agent sheet's agent list and read back the agents it offers.
 *
 * @param page - The desktop page.
 * @returns Every agent row's name, in order — e.g. `Codex` or `Claude Code, unavailable`.
 */
export const openAgentList = async (page: Page): Promise<readonly string[]> => {
  await parkPointer(page);
  await page
    .getByRole('button', { name: /^Agent and model: /u })
    .first()
    .click();
  await page.getByRole('button', { name: /^Agent: .*\. Change$/u }).click();
  const rows = agentList(page).getByRole('option');
  await expectVisible(rows.first());
  return rows.evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label') ?? ''));
};

/**
 * Place the chat on one of an agent's models, from the agent sheet.
 *
 * @param page - The desktop page.
 * @param agentName - The agent's row name, e.g. `Codex`.
 * @param modelName - The agent's own model name; absent takes the agent's first row.
 * @returns The trigger's accessible name once the agent is placed — `Agent and model: Codex, <model>…`.
 */
export const selectAgent = async (page: Page, agentName: string, modelName?: string): Promise<string> => {
  const row = agentList(page).getByRole('option', { name: new RegExp(`^${agentName}`, 'u') });
  if (!(await row.isVisible())) {
    await openAgentList(page);
  }
  await row.click();
  const options = page.getByRole('option');
  await (modelName === undefined ? options : options.filter({ hasText: modelName })).first().click();
  /* Choosing a model returns to the sheet; the trigger then names the placed agent and model. */
  await expectVisible(page.getByRole('button', { name: /^Model: .*\. Change$/u }));
  await page.keyboard.press('Escape');
  const trigger = page.getByRole('button', { name: new RegExp(`^Agent and model: ${agentName}\\b`, 'u') }).first();
  await expectVisible(trigger);
  return (await trigger.getAttribute('aria-label')) ?? '';
};

/**
 * Park the pointer in a dead corner.
 *
 * The kernel buttons open a hover card on hover, and a Radix popper left open
 * over the composer swallows the next click. Escape alone is not enough — the
 * card reopens while the pointer still rests on its trigger.
 */
export const parkPointer = async (page: Page): Promise<void> => {
  await page.mouse.move(4, 4);
  await page.keyboard.press('Escape');
  await expectCount(
    page.locator('[data-radix-popper-content-wrapper]:not(:has([data-slot="tooltip-content"]))'),
    0,
    15_000,
  );
};

/**
 * Open the workbench Model tree with its Ctrl+A shortcut, as a person does from outside text.
 *
 * Ctrl+A keeps Select All inside editable text (#1189), so pressing it while a parameter field
 * or the composer still has focus selects that text and opens nothing. Focus leaves the text
 * first; the shortcut itself is what is exercised.
 *
 * @param page - The renderer, on a project route.
 */
export const pressModelTreeShortcut = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== document.body) {
      focused.blur();
    }
  });
  await page.keyboard.press('Control+a');
};

/**
 * Choose the CAD kernel on *New project (from code)* (`/projects/new`). With no concrete kernel remembered on the
 * device the page preselects Replicad, since Auto became every device's default in #1982 (blueprint E5), so a row
 * whose project must hold an OpenSCAD `main.scad` picks that kernel before *Create Project*.
 *
 * A browser client's page is server-rendered, and its kernel radios are buttons with no handler until React hydrates:
 * a click on a cold load lands before then and is lost, so the page stays on Replicad. The name field adopts what was
 * typed before hydration, which is what enables *Create Project*, so an enabled *Create Project* is the page's own
 * sign that it now answers clicks. The call waits for it, so the caller fills the name first.
 *
 * Only locator waits, no `expect.poll`: suites call this from `beforeAll`, where vitest refuses `expect.poll`.
 *
 * @param page - The renderer, on `/projects/new`, with *Project Name* filled.
 * @param kernelName - The kernel's display name, such as `OpenSCAD`.
 */
export const chooseNewProjectKernel = async (page: Page, kernelName: string): Promise<void> => {
  await expectVisible(page.getByRole('button', { name: /^Create Project/u, disabled: false }), 60_000);
  await page.getByRole('radio', { name: kernelName, exact: true }).click();
  await expectVisible(page.getByRole('radio', { name: kernelName, exact: true, checked: true }), 15_000);
};

/**
 * Choose the CAD kernel from the + menu's Kernel view (#2902). Home starts on Auto. The view lists the host's featured
 * kernels and keeps the rest, such as JSCAD and Manifold on the desktop, behind *More kernels* (#3333), so a kernel that
 * is not featured is found through the view's search. Each row leads with the kernel's name (a badge and its one-line summary follow with no space), so the
 * row is matched by that leading name. On the `pills` generation the kernel pill opens a searchable list instead, so
 * the search narrows it to that kernel before the row is chosen.
 *
 * @param page - The renderer page.
 * @param kernelName - The kernel's name, e.g. `OpenSCAD`.
 * @param pickers - The build's picker generation (`detectComposerPickers`); the build under test is `add-menu`.
 */
export const selectKernel = async (
  page: Page,
  kernelName: string,
  pickers: ComposerPickers = 'add-menu',
): Promise<void> => {
  if (pickers === 'pills') {
    await composerFrameOf(page).locator('[data-slot="kernel-pill"]').first().click();
    await page.getByPlaceholder('Search kernels…').fill(kernelName);
  } else {
    await openAddMenuView(page, 'Kernel');
  }
  const row = page
    .getByRole('option', { name: new RegExp(`^${escapeRegExp(kernelName)}`, 'u') })
    .filter({ visible: true })
    .first();
  if (pickers === 'add-menu' && (await row.count()) === 0) {
    /* The *More kernels* row can sit below a short window's edge, out of reach of a click, so the view's search finds
     * the kernel instead: it lists each sub-view's matches below its own. */
    await page.getByPlaceholder('Search', { exact: true }).filter({ visible: true }).last().fill(kernelName);
  }
  await row.click();
  await parkPointer(page);
};

/**
 * Type a prompt into whichever composer is on screen and submit it.
 *
 * Deliberately does **not** assert that a run started: whether the server
 * dispatches one is residual R1's business, and coupling every caller to it
 * made tests fail for a reason they do not test. The callers that need a live
 * run say so themselves; the ones that only need the project created assert
 * the project.
 */
export const sendPrompt = async (page: Page, prompt: string): Promise<void> => {
  await parkPointer(page);
  /* A chat refuses a message while its run is in flight ("Stop it before
   * sending another message"), and a run stays in flight until the host has
   * recorded its revision — longer than the bytes its tools wrote take to land
   * on disk, which is what most callers just waited for. */
  await expectCount(stopButtonOf(page), 0, 120_000);
  const composer = await revealComposer(page);
  await composer.click();
  await composer.fill(prompt);
  await page.keyboard.press('Enter');
};

/** Submit from the home page, which also creates the project, and route into it. */
export const submitPrompt = async (page: Page, prompt: string): Promise<string> => {
  await sendPrompt(page, prompt);
  await page.waitForURL(/\/w\/[^/]+\/[^/?]+/u, { timeout: 120_000 });
  const { pathname } = new URL(page.url());
  return pathname.slice(pathname.lastIndexOf('/') + 1);
};

/**
 * Stop the in-flight run, if one started, and wait for the chat to be idle.
 *
 * The wait for the stop button to *appear* lives here rather than in
 * {@link sendPrompt}, because this is the only caller it earns anything for: a
 * cancel that samples before the run has bound would find nothing, return
 * immediately, and let the run proceed underneath the test. Every other caller
 * has its own real signal (a routed URL, bytes on disk, a rendered transcript)
 * and only paid latency for it — 60 s per home-composer submit, since the home
 * page never renders a stop button at all.
 */
export const cancelRun = async (page: Page, settled?: () => boolean): Promise<void> => {
  /* Strict where it can be: a live run must render its stop button, so a moved
   * selector fails here instead of turning this cancel and `sendPrompt`'s
   * idle-wait into silent no-ops (6-review C3). A turn this short can also
   * settle before the button ever renders (desktop-chat-in-project.spec.ts),
   * so the caller's own completion signal is the other way out (7-review M1). */
  const stop = stopButtonOf(page);
  await expect.poll(async () => settled?.() === true || (await stop.count()) > 0, { timeout: 15_000 }).toBe(true);
  if (settled?.() !== true && (await stop.count()) > 0) {
    /* The run can settle between the count and the click, taking the button
     * with it; that is the idle state this cancel waits for below, so only a
     * button that is still there makes a failed click a failure. */
    await stop.click({ timeout: 10_000 }).catch(async (error: unknown) => {
      if ((await stop.count()) > 0) {
        throw error;
      }
    });
  }
  await expectCount(stop, 0, 120_000);
};

/**
 * N6 — assert the kernel utility bound the **N-API addon**, not the fallback.
 *
 * The engine version never crosses the runtime wire — and since one engine
 * release ships both payloads under one version, it would not distinguish them
 * anyway. The witness is the `kernel.engine` line the utility appends to the
 * shell's rotating log when OpenRSCAD initializes (main names the directory through
 * `TAU_DESKTOP_LOG_DIR`), produced inside the process that loaded the engine,
 * with `native` derived from the engine's own `backend` export. A packaged app
 * whose platform package went missing renders through WebAssembly and fails
 * here rather than passing quietly.
 *
 * @param logPath - `<userData>/logs/desktop.log`.
 * @returns The resolved engine version, e.g. `0.11.0-beta.4`.
 */
export const expectNativeKernelEngine = async (logPath: string): Promise<string> => {
  let engine: { readonly native?: boolean; readonly backend?: string; readonly version?: string } | undefined;
  await expect
    .poll(
      () => {
        const line = (existsSync(logPath) ? readFileSync(logPath, 'utf8') : '')
          .split('\n')
          .findLast((entry) => entry.includes('kernel.engine'));
        engine = line ? (JSON.parse(line.slice(line.indexOf('{'))) as typeof engine) : undefined;
        return engine?.native;
      },
      { timeout: 180_000 },
    )
    .toBe(true);
  expect(engine?.backend).toBe('native');
  return engine!.version!;
};

/**
 * Whether a person could use the Files pane: present, and the topmost element at its centre. A pane in a squeezed
 * editor group is still "visible" to Playwright while the viewer covers it, and only *Open files* gives the workbench
 * room (`openPanel` opens it with `compactAuxiliary: 'workbench'`).
 */
const isFilesPaneUsable = async (page: Page): Promise<boolean> => {
  try {
    return await filesPaneOf(page).evaluate(
      (pane) => {
        const box = pane.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return box.width > 0 && box.height > 0 && hit !== null && pane.contains(hit);
      },
      undefined,
      { timeout: 1000 },
    );
  } catch {
    /* No pane yet. */
    return false;
  }
};

/** Open the Files pane through the command palette when it is not already up. */
export const ensureFilesPane = async (page: Page): Promise<void> => {
  if (!(await isFilesPaneUsable(page))) {
    await page
      .getByRole('button', { name: /Search/u })
      .first()
      .click();
    await page.getByPlaceholder('Search projects, chats, and actions…').fill('Open files');
    await page.getByText('Open files', { exact: true }).first().click();
  }
  await expectVisible(filesPaneOf(page), 30_000);
  await expect
    .poll(async () => isFilesPaneUsable(page), {
      message: 'the Files pane never took room in the workbench',
      timeout: 30_000,
    })
    .toBe(true);
};

/**
 * Open the viewer bar's issues list and return it. The list is closed by default (`ViewerIssuesContent`); its segment
 * reads `Issues: …`, prefixed `Build failed. ` when the build failed, and appears once there is an issue to show.
 *
 * @param page - The renderer.
 * @returns The open `Issues` region.
 */
export const openViewerIssues = async (page: Page): Promise<Locator> => {
  const segment = page.getByRole('button', { name: /^(?:Build failed\. )?Issues: /u }).first();
  await expectVisible(segment, 120_000);
  if ((await segment.getAttribute('aria-expanded')) !== 'true') {
    await segment.click();
  }
  const list = page.getByRole('region', { name: 'Issues', exact: true });
  await expectVisible(list, 30_000);
  return list;
};

/**
 * Narrow the console to the lines containing `query` (an empty query shows them all). The console is a virtualised
 * list pinned to its newest line, so an older line is in the DOM only while the list is short enough to render it;
 * filtering by the line's own text keeps a witness of an early log independent of how much was logged after it.
 *
 * @param page - The renderer, with the console open.
 * @param query - The text to filter by.
 * @returns Nothing.
 */
export const filterConsoleLogs = async (page: Page, query: string): Promise<void> => {
  await page.getByLabel('Filter logs', { exact: true }).fill(query);
};

/** One viewer bridge's camera state, for the framing assertion and its report. */
type ViewerBridgeState = {
  readonly actorError: string | undefined;
  readonly actorStatus: string;
  readonly framed: boolean;
};

const viewerBridgeStates = async (page: Page): Promise<ViewerBridgeState[]> =>
  page.evaluate(() => {
    const bridges = globalThis.__TAU_SECTION_VIEW_TEST_BRIDGES__ ?? [];
    return bridges.map((bridge) => ({
      actorError: bridge.getCamera().actorError,
      actorStatus: bridge.getCamera().actorStatus,
      framed: bridge.isGeometryFramed(),
    }));
  });

/**
 * Wait until a viewer bridge reports a framed camera.
 *
 * `ui-e2e` requires *every* bridge to be framed; the desktop workbench mounts
 * viewer bridges that never receive geometry (the file browser's preview, a
 * second editor group), so this asserts at least one framed bridge and no
 * bridge in an error state — the same guarantee for the viewport under test.
 *
 * @param page - The renderer page.
 * @param timeout - How long the render may take.
 * @returns Nothing.
 */
export const expectGeometryFramed = async (page: Page, timeout = 120_000): Promise<void> => {
  try {
    await expect
      .poll(
        async () => {
          const states = await viewerBridgeStates(page);
          return states.some((state) => state.framed) && states.every((state) => state.actorError === undefined);
        },
        { timeout },
      )
      .toBe(true);
  } catch (error) {
    throw new Error(`Geometry did not reach a framed camera state: ${JSON.stringify(await viewerBridgeStates(page))}`, {
      cause: error,
    });
  }
};

/**
 * One page-wide render-lifecycle sample: whether any viewer is busy, and how
 * many busy → idle transitions the counter has recorded since it was installed.
 */
const renderCycleState = async (page: Page): Promise<{ readonly busy: boolean; readonly completed: number }> =>
  page.evaluate(() => {
    const scope = globalThis as typeof globalThis & {
      __tauRenderCycles?: { busy: boolean; completed: number };
    };
    const installed = scope.__tauRenderCycles;
    if (installed) {
      return { busy: installed.busy, completed: installed.completed };
    }

    /* `ChatViewerStatus` draws a running build as a `WaitIndicator` pill whose label
     * reads "Rendering…" (one U+2026), one per open viewer pane (#2832, #2857). When
     * a build that showed its pill ends, the pill turns `data-state="holding"` and
     * keeps the words in the DOM, hidden by CSS, until the next build starts. So
     * only a `waiting` pill is a running build: a held one is a finished build. */
    const isBusy = (): boolean =>
      [
        ...document.querySelectorAll(
          '[data-slot="wait-indicator"][data-state="waiting"] [data-slot="wait-indicator-label"]',
        ),
      ].some((element) => /^(?:buffering|connecting|rendering)…$/u.test(element.textContent.trim().toLowerCase()));
    const state = { busy: isBusy(), completed: 0 };
    const observer = new MutationObserver(() => {
      const busy = isBusy();
      if (busy === state.busy) {
        return;
      }
      state.busy = busy;
      if (!busy) {
        state.completed += 1;
      }
    });
    /* A build that ends while its pill shows moves `waiting` → `holding` in place, which is an attribute change. */
    observer.observe(document.body, {
      attributeFilter: ['data-state'],
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    scope.__tauRenderCycles = state;
    return { busy: state.busy, completed: state.completed };
  });

/**
 * Snapshot the viewer's completed render count, once nothing is rendering.
 *
 * Pair it with {@link expectRenderCycleSince} around a write: the pair replaces
 * the `.tau/cache/compute/v1` action-digest snapshot both packaged specs used
 * to poll. 5608f5051 deleted that CAS along with `createRetainedSceneStore`,
 * and `createProjectComputeStores` has had no product caller since, so those
 * polls could only ever run out their timeout.
 *
 * The surviving witness is the CAD machine's own lifecycle: `buffering`,
 * `connecting` and `rendering` are tagged `cad-loading`
 * (`apps/ui/app/machines/cad.machine.ts:675`, `:793`, `:841`), and
 * `ChatViewerStatus` paints that phase into the DOM as a "Rendering…" pill that
 * is `waiting` while the build runs (`apps/ui/app/routes/w.$workspace.$project/chat-viewer-status.tsx`). A
 * watcher-driven re-render therefore takes the page busy and back to idle
 * exactly once. A `MutationObserver` records that transition even when it is
 * shorter than a poll interval, which a plain locator poll cannot do — the same
 * technique `desktop-build123d.spec.ts` already uses for PicoGK's multi-step
 * lifecycle row.
 *
 * @param page - The renderer.
 * @param timeout - How long the viewer may stay busy before the snapshot fails.
 * @returns The completed render count to pass to {@link expectRenderCycleSince}.
 */
export const renderCycleCount = async (page: Page, timeout = 120_000): Promise<number> => {
  let completed = 0;
  await expect
    .poll(
      async () => {
        const state = await renderCycleState(page);
        completed = state.completed;
        return state.busy;
      },
      { timeout },
    )
    .toBe(false);
  return completed;
};

/**
 * Wait until the viewer has completed a further render cycle.
 *
 * A barrier, not a content assertion: it proves the bytes the caller just wrote
 * reached the kernel and settled, so the row's own witness — an export's
 * geometry, the Parameters pane, the absence of a runtime error — reads the new
 * render rather than the previous one.
 *
 * @param page - The renderer.
 * @param before - The count {@link renderCycleCount} returned before the write.
 * @param timeout - How long the render may take.
 * @returns Nothing.
 */
export const expectRenderCycleSince = async (page: Page, before: number, timeout = 120_000): Promise<void> => {
  await expect
    .poll(
      async () => {
        const state = await renderCycleState(page);
        return state.completed;
      },
      { timeout },
    )
    .toBeGreaterThan(before);
};

/** Wait for the run to finish — the stop button is the liveness signal. */
export const waitForRunToSettle = async (page: Page, settleTimeout: number): Promise<void> => {
  await expectCount(stopButtonOf(page), 0, settleTimeout);
};

/** How long a source file may take to appear before the wait is a failure. */
const waitForProjectTimeout = 180_000;
/**
 * How long the route is allowed to settle before an empty transcript counts as
 * evidence. The shell renders the seeded turn's own user message within a
 * second or two of the navigation; anything still empty this late is not
 * mid-render.
 */
const lostSeedGrace = 30_000;

/**
 * Whether the composer holds a prompt that no message in the transcript answers.
 *
 * The signature of a seeded first turn the shell dropped: the loader restored
 * the prompt as a draft and no run was ever dispatched, so waiting out the full
 * {@link waitForProjectTimeout} only delays the same failure.
 *
 * @param page - The renderer.
 * @returns True when the transcript is empty and the composer is not.
 */
const seedIsBackInComposer = async (page: Page): Promise<boolean> => {
  const composer = composerOf(page);
  if ((await page.locator('article').count()) > 0 || (await composer.count()) === 0) {
    return false;
  }
  return ((await composer.textContent({ timeout: 5000 })) ?? '').trim() !== '';
};

/**
 * Poll the real filesystem for the project directory the shell wrote.
 *
 * The strongest assertion this suite can make and no browser suite can: the
 * bytes are on disk, in the folder the native dialog handed the renderer.
 *
 * @param directory - The picked workspace root.
 * @param slug - The project slug taken from the URL.
 * @param options - What counts as the source.
 * @param options.extension - The source extension the kernel owns.
 * @param options.page - The renderer, when the caller drives a seeded first
 * turn. With it, a turn the shell dropped is reported the moment it is
 * diagnosable instead of at the 180 s timeout.
 * @param options.writtenAfter - Milliseconds (`mtimeMs`). Only a source last
 * written after this instant counts. Pass the seed's mtime when the turn
 * under test follows a seeded one, so the seed's own bytes cannot satisfy the
 * wait. Never truncate the seed instead: a harness write into the workspace
 * is captured faithfully as an empty base revision and reads as a Tau defect.
 * @returns The absolute path of the non-empty source file on disk.
 */
export const waitForProjectOnDisk = async (
  directory: string,
  slug: string,
  options: { readonly extension: string; readonly page?: Page; readonly writtenAfter?: number },
): Promise<string> => {
  const { extension, page, writtenAfter = Number.NEGATIVE_INFINITY } = options;
  const projectRoot = join(directory, slug);
  const isFreshSource = (entry: string): boolean => {
    if (!entry.endsWith(extension)) {
      return false;
    }
    const stat = statSync(join(projectRoot, entry));
    return stat.size > 0 && stat.mtimeMs > writtenAfter;
  };
  /* Non-empty, not merely present: project creation scaffolds a zero-byte
   * source file and the chat's `create_file` tool fills it afterwards, so an
   * existence check passes ~2 s after submit and proves nothing about the run. */
  const freshSource = (): string | undefined =>
    existsSync(projectRoot) ? readdirSync(projectRoot).find((entry) => isFreshSource(entry)) : undefined;
  /* Hand-rolled rather than `expect.poll`: the poll retries a callback that
   * throws until its own timeout, so the diagnosis below could never cut the
   * wait short from inside one. */
  const deadline = Date.now() + waitForProjectTimeout;
  const diagnoseAfter = Date.now() + lostSeedGrace;
  for (;;) {
    const found = freshSource();
    if (found !== undefined) {
      return join(projectRoot, found);
    }
    if (page !== undefined && Date.now() > diagnoseAfter && (await seedIsBackInComposer(page))) {
      throw new Error(
        `The seeded turn was lost: the transcript is empty and the prompt is back in the composer, so no ${extension} source will ever reach ${projectRoot}.`,
      );
    }
    if (Date.now() > deadline) {
      throw new Error(
        `No non-empty ${extension} source appeared in ${projectRoot} within ${String(waitForProjectTimeout / 1000)} s.`,
      );
    }
    await setTimeout(250);
  }
};

/**
 * Edit a project file from outside the app and restore it afterwards.
 *
 * @param filePath - The file to rewrite.
 * @param mutate - Produces the new contents from the old.
 * @returns A restore function.
 */
export const externalEdit = (filePath: string, mutate: (source: string) => string): (() => void) => {
  const original = readFileSync(filePath, 'utf8');
  writeFileSync(filePath, mutate(original), 'utf8');
  return () => {
    writeFileSync(filePath, original, 'utf8');
  };
};

/**
 * The blueprint's strict "a model got built" set, shared by both replay tiers.
 *
 * Everything here is asserted after the run has produced its source: the
 * transcript's final line, exactly one published revision, a live viewer with
 * framed geometry, the native engine witness, and the file tree. The
 * two-authorities-one-disk external edit is deliberately **not** here — it is
 * its own test, because it is red for a reason unrelated to the chat run.
 *
 * @param options - The scripted closing line, the page, the shell log to read
 *   N6 from, and the source on disk.
 * @returns Nothing.
 */
export const expectModelBuilt = async (options: {
  readonly finalText: string;
  readonly logPath: string;
  readonly page: Page;
  readonly sourcePath: string;
}): Promise<void> => {
  const { finalText, logPath, page, sourcePath } = options;

  /* The scripted transcript ends with this line — `ui-e2e` budgets 180 s for
   * it in a browser; a cold Electron launch and an out-of-process OpenSCAD
   * render ride on top of that here. */
  await expectVisible(page.getByText(finalText, { exact: true }), 420_000);

  /* The turn's own marker, not `Current`: the transcript shows the one-line
   * `ChatRevisionMarker`, which never says "Current" (C5). Its live region is
   * the part that is always rendered. */
  const turnMarker = page.getByRole('status', { name: 'Save status' }).last();
  await expectVisible(turnMarker, 60_000);
  await expect.poll(async () => (await turnMarker.textContent()) ?? '', { timeout: 60_000 }).toMatch(/^Saved/u);
  await expectCount(page.getByText(/ROOT_UNAVAILABLE/u), 0);
  await expectCount(page.getByText('File not found', { exact: true }), 0);
  await expectCount(page.getByRole('status', { name: 'Waiting for geometry' }), 0, 120_000);
  await expectVisible(page.getByTestId('cad-viewer-canvas-region').locator('canvas'), 60_000);
  /* Before the Files pane opens: the file browser mounts viewer bridges of its
   * own that never receive geometry. */
  await expectGeometryFramed(page);
  const engineVersion = await expectNativeKernelEngine(logPath);
  await ensureFilesPane(page);
  await expectVisible(fileTreeItemOf(page, 'main.scad'), 60_000);
  expect(readFileSync(sourcePath, 'utf8').length).toBeGreaterThan(0);
  console.info(`[desktop-e2e] kernel engine: ${engineVersion}`);
};

/**
 * Assert the kernel re-parsed the bytes an external writer just put on disk.
 *
 * The witness is the Parameters pane. Its inputs are built from the kernel's own
 * customizer parse of the file the utility watches through
 * `fromNodeFs(projectRoot)`, so a declaration that exists *only* in the new
 * bytes cannot be listed unless that write crossed the shell's second watcher
 * and reached the kernel (charter acceptance 5, "two authorities, one disk").
 * Pair it with {@link expectGeometryFramed}, which covers the render half — the
 * viewer can be framed from the previous geometry, so framing alone proves
 * nothing about the new bytes.
 *
 * The two previous witnesses read `.tau/cache/compute/v1`. 5608f5051 deleted
 * that CAS from the product along with `createRetainedSceneStore`, and
 * `createProjectComputeStores` has had no product caller since, so both polls
 * could only ever run out their timeout.
 *
 * `.tau/parameters/<source>.json` is deliberately **not** the witness: that
 * file is the renderer's parameter *value* store (`{activeGroup, groups}`),
 * written only when a user changes a value, and never carries the source's
 * declarations.
 *
 * @param page - The renderer.
 * @param parameterLabel - The pane's label for a declaration present only in the
 *   new bytes, as `formatFieldLabel` shows it: a kernel that titles a
 *   declaration with its own name keeps that name (OpenSCAD's `tauSmokeDepth`).
 * @returns Nothing.
 */
export const expectKernelReparsed = async (page: Page, parameterLabel: string): Promise<void> => {
  await page
    .getByRole('button', { name: /Search/u })
    .first()
    .click();
  await page.getByPlaceholder('Search projects, chats, and actions…').fill('Open parameters');
  await page.getByText('Open parameters', { exact: true }).first().click();
  /* 60 s, not the usual 180: a watched re-parse either lands within a few
   * seconds or the write never reached the kernel at all. */
  await expectVisible(page.getByLabel(`Input for ${parameterLabel}`).first(), 60_000);
};

/** The chat id the project route carries, which names the durable log's directory. */
export const activeChatId = (page: Page): ChatId => {
  const url = page.url();
  const chatId = new URL(url).searchParams.get('chat');
  expect(chatId, `the project route carries no chat id: ${url}`).toBeTruthy();
  return chatIdSchema.parse(chatId);
};

/**
 * The two witnesses that a turn ran in launcher 2 — the services utility.
 *
 * Every desktop turn is launcher 2 since D18 removed the browser placement row,
 * so every chat spec is entitled to this, not just the launcher spec:
 *
 * - `services.agent-host-served` is written inside the process that ran the
 *   agent, so the renderer cannot produce it.
 * - the durable log is on real disk under the project root; a browser-host turn
 *   would leave its runs in OPFS or IndexedDB instead.
 *
 * @param logPath - The shell's rotating diagnostics log.
 * @param projectRoot - The project's absolute directory.
 * @param chatId - The chat whose durable log must exist.
 * @returns Nothing.
 */
export const expectLauncher2Turn = async (logPath: string, projectRoot: string, chatId: string): Promise<void> => {
  await expect
    .poll(() => (existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''), { timeout: 180_000 })
    .toContain('services.agent-host-served');
  const eventsPath = join(projectRoot, '.tau/chats', chatId, 'events.jsonl');
  await expect.poll(() => existsSync(eventsPath), { timeout: 180_000 }).toBe(true);
  expect(readFileSync(eventsPath, 'utf8').trim().length).toBeGreaterThan(0);
};
