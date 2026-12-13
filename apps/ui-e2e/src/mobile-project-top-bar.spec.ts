import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import type { Locator } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { prepareComposerPage, readHomeJson } from '#support/chat-attachments.js';
import { answerIfAsked, createBranchHere, pickBranchVerb, switchToBranch } from '#support/revision-session.js';
import { waitForStageReady } from '#support/viewer-stage.js';
import { tapDestination } from '#support/phone-shell.js';

/**
 * W2 on a real phone route (D2, D3, EQ2 = H1; canvas HDR-03, HDR-07, HDR-08; Rule 6, OP27, OP35, OP75): the project's
 * top bar is one 52px `HeaderBar` of three 44px chrome controls — the sidebar circle, the title capsule holding the
 * project's name alone, the Share circle — with no horizontal overflow at 320px and 390px. The status line lives in
 * the project sheet. The title opens the project sheet, where History, Export and Details live once and
 * open their surfaces; the viewer's dock strip no longer carries Share, Export or the revision trigger.
 */

const topBar = (): Locator => selectors.getByCss('[data-slot="mobile-project-top-bar"]');
const titleButton = (): Locator => selectors.getByCss('[data-slot="project-title-button"]');
const projectSheet = (): Locator => selectors.getByCss('[data-slot="project-sheet"]');

type BarGeometry = {
  readonly bar: { readonly top: number; readonly height: number; readonly left: number; readonly right: number };
  readonly overflow: number;
  readonly documentOverflow: number;
  readonly controls: ReadonlyArray<{
    readonly name: string;
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
    readonly width: number;
    readonly height: number;
  }>;
  /** Text lines inside the title capsule: the name alone, one line high (OP35, OP75). */
  readonly titleLines: ReadonlyArray<{ readonly height: number; readonly scrollWidth: number; readonly width: number }>;
  readonly statusText: string;
};

const readBar = async (): Promise<BarGeometry> =>
  target.evaluateLocator(topBar(), (bar) => {
    const box = bar.getBoundingClientRect();
    const controls = [...bar.querySelectorAll<HTMLElement>('button')].map((button) => {
      const rect = button.getBoundingClientRect();
      return {
        name: button.getAttribute('aria-label') ?? button.textContent.trim(),
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        width: rect.width,
        height: rect.height,
      };
    });
    const title = bar.querySelector<HTMLElement>('[data-slot="project-title-button"]');
    const titleLines = title
      ? [...title.querySelectorAll<HTMLElement>(':scope > span')].map((line) => {
          const rect = line.getBoundingClientRect();
          return { height: rect.height, scrollWidth: line.scrollWidth, width: line.clientWidth };
        })
      : [];
    return {
      bar: { top: box.top, height: box.height, left: box.left, right: box.right },
      overflow: bar.scrollWidth - bar.clientWidth,
      documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
      controls,
      titleLines,
      statusText: title?.textContent.trim() ?? '',
    };
  });

/** Open the seeded project on a touch phone and wait for its stage to draw before the first tap or screenshot. */
const openPhoneProject = async (viewport: { readonly width: number; readonly height: number }): Promise<void> => {
  await target.commands.uiOpenTarget({ hasTouch: true, isMobile: true });
  await prepareComposerPage();
  await target.setViewport(viewport);
  await target.navigate('/__e2e/chat-attachments');
  await target.expectUrl(/\/w\/[^/]+\/[^/?]+\?/u, 60_000);
  await waitForStageReady();
};

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])('fits three 44px chrome controls in one 52px project bar at $width×$height', async (viewport) => {
  await openPhoneProject(viewport);
  await target.expectVisible(topBar(), 60_000);
  // The capsule names the project once it has loaded.
  await expect
    .poll(
      async () => {
        const bar = await readBar();
        return bar.statusText;
      },
      { timeout: 60_000 },
    )
    .not.toBe('');

  const geometry = await readBar();
  expect(geometry.bar.top).toBeLessThanOrEqual(0.5);
  expect(geometry.bar.height).toBeGreaterThanOrEqual(51.5);
  expect(geometry.bar.height).toBeLessThanOrEqual(53.5);
  expect(geometry.bar.right).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(geometry.overflow).toBeLessThanOrEqual(0);
  expect(geometry.documentOverflow).toBeLessThanOrEqual(0);

  // At most three controls (D2): sidebar, title, Share, left to right, none overlapping.
  expect(geometry.controls).toHaveLength(3);
  const [sidebar, title, share] = geometry.controls;
  expect(sidebar?.name).toBe('Open sidebar');
  expect(share?.name).toBe('Share');
  for (const control of geometry.controls) {
    expect(control.height).toBeGreaterThanOrEqual(43.5);
    expect(control.height).toBeLessThanOrEqual(44.5);
    expect(control.top).toBeGreaterThanOrEqual(geometry.bar.top - 0.5);
    expect(control.bottom).toBeLessThanOrEqual(geometry.bar.top + geometry.bar.height + 0.5);
  }
  expect(sidebar!.width).toBeGreaterThanOrEqual(43.5);
  expect(share!.width).toBeGreaterThanOrEqual(43.5);
  expect(sidebar!.right).toBeLessThanOrEqual(title!.left + 0.5);
  expect(title!.right).toBeLessThanOrEqual(share!.left + 0.5);
  // The capsule holds one line, the name, which truncates first (OP35, OP75).
  expect(geometry.titleLines).toHaveLength(1);
  for (const line of geometry.titleLines) {
    expect(line.height).toBeLessThanOrEqual(20.5);
  }

  // The dock strip no longer repeats the project's controls (I4).
  await target.expectCount(selectors.getByCss('[data-slot="revision-trigger"]'), 0);
  await target.expectCount(selectors.getByRole('button', { name: 'Export', exact: true }), 0);
  await target.expectCount(selectors.getByRole('button', { name: 'Share', exact: true }), 1);
  await target.screenshot(undefined, `mobile-project-top-bar-${String(viewport.width)}.png`);
});

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])('opens the project sheet from the title and each destination once at $width×$height', async (viewport) => {
  await openPhoneProject(viewport);
  await target.expectVisible(titleButton(), 60_000);

  await target.click(titleButton(), { touch: true });
  await target.expectVisible(projectSheet());
  await target.expectAttribute(titleButton(), 'aria-expanded', 'true');
  const rows = await target.evaluateLocator(projectSheet(), (sheet) =>
    [...sheet.querySelectorAll<HTMLElement>('[data-slot="project-sheet-row"]')].map((row) => {
      const rect = row.getBoundingClientRect();
      // The row is named by its label alone; the meta beside it describes it.
      const label = row.querySelector('span[id]');
      return {
        name: (label ?? row).textContent.trim(),
        height: rect.height,
        right: rect.right,
      };
    }),
  );
  const names = rows.map((row) => row.name);
  for (const name of ['History', 'Export', 'Details']) {
    expect(names.filter((candidate) => candidate === name)).toHaveLength(1);
  }
  expect(names).not.toContain('Share');
  for (const row of rows) {
    expect(row.height).toBeGreaterThanOrEqual(40);
    expect(row.right).toBeLessThanOrEqual(viewport.width + 0.5);
  }
  await target.screenshot(undefined, `mobile-project-sheet-${String(viewport.width)}.png`);

  await target.click(projectSheet().getByRole('button', { name: 'Export', exact: true }), { touch: true });
  await target.expectVisible(selectors.getByRole('region', { name: 'Export', exact: true }), 60_000);
  await target.expectCount(projectSheet(), 0);
});

/*
 * HDR-05 and HDR-06 on the real route: each state is reached through the real stores — a write the store refuses, a
 * chat placed on a branch — never by painting the DOM. The refusal is S19's fault (`routes/[__e2e].project-file-tree`):
 * another holder takes a project file's exclusive handle, as a second tab or a full disk would.
 */

/** The project sheet's status line (OP75: the title capsule holds the name alone). */
const sheetStatusLine = (): Locator => projectSheet().getByCss('[data-slot="status-line"]');

/**
 * Read the project sheet's status line, opening the sheet from the title when it is closed and closing it again, so a
 * caller finds the page as it left it.
 *
 * @returns The line's words.
 */
const readSheetStatus = async (): Promise<string> => {
  const wasOpen = await target.isVisible(projectSheet());
  if (!wasOpen) {
    await target.click(titleButton(), { touch: true });
    await target.expectVisible(projectSheet());
  }
  const words = ((await target.textContent(sheetStatusLine())) ?? '').trim();
  if (!wasOpen) {
    await target.keyboardPress('Escape');
    await target.expectCount(projectSheet(), 0);
  }
  return words;
};

/** The title capsule holds the project's name and no status line, word or glyph (OP75). */
const expectTitleOnly = async (): Promise<void> => {
  await target.expectCount(titleButton().getByCss('[data-slot="status-line"]'), 0);
  await target.expectCount(titleButton().getByCss('svg'), 0);
};
/** Wait for the sheet's status line to read `words`, whole, while the title holds the name alone. */
const expectStatus = async (words: string, timeout = 60_000): Promise<void> => {
  await expect.poll(readSheetStatus, { timeout }).toBe(words);
  await expectTitleOnly();
};
/** Wait for the sheet's status line to stop mentioning `words`. */
const expectStatusWithout = async (words: string): Promise<void> => {
  await expect.poll(readSheetStatus, { timeout: 60_000 }).not.toContain(words);
};
/** The sheet's status glyph, named for what its colour says to a person who does not see it. */
const attentionGlyph = (): Locator => projectSheet().getByRole('img', { name: 'Needs attention', exact: true });

const holdProjectFile = async (path: string): Promise<void> =>
  target.evaluate(async (held) => {
    const hold = (globalThis as typeof globalThis & { __tauE2eHoldProjectFile?: (path: string) => Promise<void> })
      .__tauE2eHoldProjectFile;
    if (!hold) {
      throw new Error('The project-file-tree fixture did not install its hold.');
    }
    await hold(held);
  }, path);

const releaseProjectFile = async (path: string): Promise<void> =>
  target.evaluate(async (held) => {
    const release = (globalThis as typeof globalThis & { __tauE2eReleaseProjectFile?: (path: string) => Promise<void> })
      .__tauE2eReleaseProjectFile;
    if (!release) {
      throw new Error('The project-file-tree fixture did not install its release.');
    }
    await release(held);
  }, path);

/**
 * Release a held project file and press the project sheet's *Retry save* in the same page task.
 *
 * A refused settings write is not only retried by the button: the record store tries it again on its own clock
 * (`retryDelay` in `record-sync.machine.ts`, 250 ms doubling to 8 s). Released first and tapped in a later command,
 * the store's own retry can land the save in between and take the button away before the tap reaches it
 * (taucad/tau#2967). Here the release resolves and the button is pressed before any timer can run, and the store's
 * flush reaches its machine synchronously, so the save that recovers is the one the button started.
 *
 * @param path - The held project-relative path.
 */
const releaseProjectFileAndPressSaveInSheet = async (path: string): Promise<void> =>
  target.evaluate(async (held) => {
    const release = (globalThis as typeof globalThis & { __tauE2eReleaseProjectFile?: (path: string) => Promise<void> })
      .__tauE2eReleaseProjectFile;
    if (!release) {
      throw new Error('The project-file-tree fixture did not install its release.');
    }
    await release(held);
    const saveButton = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="project-sheet"] button')].find(
      (button) => button.textContent.trim() === 'Retry save',
    );
    if (!saveButton) {
      throw new Error('The project sheet offers no Retry save once the file is released.');
    }
    saveButton.click();
  }, path);

const openTouchPhone = async (viewport: { width: number; height: number }, route: string): Promise<void> => {
  await target.commands.uiOpenTarget({ hasTouch: true, isMobile: true });
  await prepareComposerPage();
  await target.setViewport(viewport);
  await target.navigate(route);
  await target.expectUrl(/\/w\/[^/]+\/[^/?]+/u, 120_000);
  await target.expectVisible(titleButton(), 60_000);
  // A tap needs a stable target, which needs compositor frames: wait until the stage has drawn its first frame.
  await waitForStageReady();
};

/** The project's directory in Home, which the fixture names after the URL's last segment. */
const projectDirectory = async (): Promise<string> => target.evaluate(() => location.pathname.split('/').pop() ?? '');

/** Open a destination from the project sheet, as the person does from the title. */
const openFromProjectSheet = async (name: 'History' | 'Export' | 'Details'): Promise<void> => {
  await target.click(titleButton(), { touch: true });
  await target.expectVisible(projectSheet());
  await target.click(projectSheet().getByRole('button', { name, exact: true }), { touch: true });
  await target.expectVisible(selectors.getByRole('region', { name, exact: true }), 60_000);
  await target.expectCount(projectSheet(), 0);
};

const revisionsStrip = (): Locator =>
  selectors
    .getByRole('region', { name: 'History', exact: true })
    .getByRole('region', { name: 'Where you are', exact: true });

/** Change the seed's Width parameter, which lives in versioned `.tau/parameters`, so the files differ from the head. */
const editWidth = async (value: string): Promise<void> => {
  // An open drawer hides the nav (OP50): the shell closes it to the Model view first.
  await tapDestination('Parameters');
  const width = selectors.getByRole('region', { name: 'Parameters', exact: true }).getByLabelText('Input for Width');
  await target.expectVisible(width.first(), 60_000);
  await target.fill(width.first(), value);
  await target.press(width.first(), 'Enter');
  await target.expectValue(width.first(), value, 30_000);
};

/**
 * Save from the History strip, reached through the project sheet. After a save the store refused, the strip's verb is
 * *Try again* (`selectStripVerbs`: an unconfirmed record outranks unsaved changes), which saves the same way.
 *
 * @param verb - The strip's saving verb.
 */
const saveRevisionFromSheet = async (verb: 'Save' | 'Try again' = 'Save'): Promise<void> => {
  await openFromProjectSheet('History');
  const save = revisionsStrip().getByRole('button', { name: verb, exact: true });
  await target.expectVisible(save, 60_000);
  await target.click(save, { touch: true });
};

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])(
  'says Couldn’t confirm the save when the store refuses a settings save, and Retry save in the sheet recovers at $width×$height (HDR-05)',
  async (viewport) => {
    await openTouchPhone(viewport, '/__e2e/project-file-tree');
    await expectStatusWithout('Couldn’t confirm the save');
    const directory = await projectDirectory();
    let viewId: string | undefined;
    await expect
      .poll(
        async () => {
          const layout = await readHomeJson<{ viewer?: { tabs?: ReadonlyArray<{ view?: string }> } }>(
            `/${directory}/.tau/workbench/layout.json`,
          );
          viewId = layout?.viewer?.tabs?.[0]?.view;
          return viewId;
        },
        { timeout: 60_000 },
      )
      .toBeTruthy();
    const viewRecord = `.tau/workbench/views/${viewId!}.json`;
    const sectionActive = async (): Promise<boolean | undefined> => {
      const view = await readHomeJson<{ section?: { active?: boolean } }>(`/${directory}/${viewRecord}`);
      return view?.section?.active;
    };
    expect(await sectionActive()).not.toBe(true);

    // The view record's write is refused: turning the section on is a change the store cannot confirm.
    await holdProjectFile(viewRecord);
    // A phone's viewer bar starts closed behind its toggle.
    await target.click(selectors.getByRole('button', { name: 'Show viewer tools' }), { touch: true });
    await target.click(
      selectors
        .getByRole('group', { name: 'Viewer controls' })
        .getByRole('button', { name: 'Section view', exact: true }),
      { touch: true },
    );
    await expectStatus('Couldn’t confirm the save · 1 issue', 60_000);
    // Still three controls: the record issues have no trigger of their own on a phone (I4).
    await target.expectCount(topBar().getByRole('button'), 3);

    // The title opens the project sheet, which carries the line and the recovery.
    await target.click(titleButton(), { touch: true });
    await target.expectVisible(projectSheet());
    await target.expectVisible(attentionGlyph());
    await target.screenshot(undefined, `mobile-status-save-not-confirmed-${String(viewport.width)}.png`);
    const retry = projectSheet().getByRole('button', { name: 'Retry save', exact: true });
    await target.expectVisible(retry, 30_000);
    await target.screenshot(undefined, `mobile-project-sheet-retry-save-${String(viewport.width)}.png`);

    await releaseProjectFileAndPressSaveInSheet(viewRecord);
    await expectStatusWithout('Couldn’t confirm the save');
    await expectStatusWithout('issue');
    await target.expectCount(projectSheet().getByRole('button', { name: 'Retry save', exact: true }), 0);
    await expect.poll(sectionActive, { timeout: 30_000 }).toBe(true);
  },
);

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])(
  'says Couldn’t confirm the save when the store refuses a revision, and keeps where you are at $width×$height (HDR-05, S19)',
  async (viewport) => {
    await openTouchPhone(viewport, '/__e2e/project-file-tree?main=touch-parameters');
    await editWidth('31');
    await saveRevisionFromSheet();
    await expectStatus('Saved', 120_000);

    // The branch ref's update is refused by the store itself.
    await holdProjectFile('.git/refs/heads/main');
    await editWidth('32');
    await saveRevisionFromSheet();
    await expectStatus('Couldn’t confirm the save', 120_000);
    // The project sheet names the branch it still holds: main, never *Setting up*.
    await target.click(titleButton(), { touch: true });
    await target.expectVisible(projectSheet());
    await target.expectVisible(attentionGlyph());
    await target.expectContainingText(
      projectSheet().getByRole('button', { name: 'History', exact: true }),
      'main',
      30_000,
    );
    await target.screenshot(undefined, `mobile-status-revision-not-confirmed-${String(viewport.width)}.png`);
    await target.keyboardPress('Escape');
    await target.expectCount(projectSheet(), 0);

    // Released, Try again lands the save and the line rests on Saved again.
    await releaseProjectFile('.git/refs/heads/main');
    await saveRevisionFromSheet('Try again');
    await expectStatus('Saved', 120_000);
  },
);

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])(
  'names the branch only off main and says Switch to the branch as a fact, with the verb in the sheet at $width×$height (HDR-06)',
  async (viewport) => {
    const branch = 'fillet-exploration';
    await openTouchPhone(viewport, '/__e2e/project-file-tree?main=touch-parameters&chat=1');
    await editWidth('31');
    await saveRevisionFromSheet();
    await expectStatus('Saved', 120_000);

    /* #1906 (C2, D3): the History header's branch chip is the branch menu, New branch… its last item, and a branch's
     * verbs sit on its chip's ⋮ in History's lanes, where *Run this chat here* places the chat in focus. */
    await openFromProjectSheet('History');
    await createBranchHere(branch, { touch: true });
    // On main the line names no branch.
    await expectStatus('Saved');

    // The chat in focus is placed on the branch: the line says so as a fact, and the bar gains no control.
    await pickBranchVerb(branch, 'Run this chat here', { click: { touch: true } });
    await expectStatus(`Saved · Switch to ${branch}`, 60_000);
    await target.expectCount(topBar().getByRole('button'), 3);

    // Following is the sheet's verb; the workbench then works on the branch, which the line names.
    await target.click(titleButton(), { touch: true });
    await target.expectVisible(projectSheet());
    await target.click(projectSheet().getByRole('button', { name: `Switch to ${branch}`, exact: true }), {
      touch: true,
    });
    await expectStatus(`Saved · on ${branch}`, 60_000);
    await target.screenshot(undefined, `mobile-status-on-branch-${String(viewport.width)}.png`);
  },
);

/** Put the workbench on `name` from the History header's branch chip, which switches at once (C7). */
const switchTo = async (name: string): Promise<void> => {
  await openFromProjectSheet('History');
  await switchToBranch(name, { touch: true });
};

test.each([
  { width: 320, height: 640 },
  { width: 390, height: 844 },
])(
  'says Conflict for a merge that waits on a decision, keeps three controls, and the sheet offers it at $width×$height (HDR-05, S7)',
  async (viewport) => {
    const branch = 'fillet-exploration';
    await openTouchPhone(viewport, '/__e2e/project-file-tree?main=touch-parameters');
    // A base both lines share, then the same parameter changed differently on each: a merge must ask (S7).
    await editWidth('31');
    await saveRevisionFromSheet();
    await expectStatus('Saved', 120_000);
    await openFromProjectSheet('History');
    await createBranchHere(branch, { touch: true });
    await switchTo(branch);
    await expectStatus(`Saved · on ${branch}`, 60_000);
    await editWidth('41');
    await saveRevisionFromSheet();
    await expectStatus(`Saved · on ${branch}`, 120_000);
    await switchTo('main');
    await editWidth('51');
    await saveRevisionFromSheet();
    await expectStatus('Saved', 120_000);

    await openFromProjectSheet('History');
    await pickBranchVerb(branch, 'Merge into main', { click: { touch: true } });
    const files = selectors.getByRole('list', { name: `Files to resolve in ${branch}` });
    await answerIfAsked('Merge branch', files, 120_000);

    // D3: one word, and the colour is the glyph's alone (I4: the line stays muted).
    await expectStatus('Conflict', 60_000);
    // Still three controls: the decision has no trigger of its own in the bar (D2, I4).
    await target.expectCount(topBar().getByRole('button'), 3);
    const conflictBar = await readBar();
    expect(conflictBar.documentOverflow).toBeLessThanOrEqual(0);
    await target.screenshot(undefined, `mobile-status-conflict-${String(viewport.width)}.png`);

    // The project sheet moves History first as the decision, once, and it opens where the decision is made (I4, I5).
    await target.click(titleButton(), { touch: true });
    await target.expectVisible(projectSheet());
    const decide = projectSheet()
      .getByRole('list', { name: 'Decision', exact: true })
      .getByRole('button', { name: 'History', exact: true });
    await target.expectVisible(decide, 30_000);
    const glyph = sheetStatusLine().getByCss('[data-slot="status-line-icon"]');
    await target.expectAttribute(glyph, 'aria-label', 'Warning');
    await target.expectClass(glyph, /\btext-warning\b/u);
    await target.expectClass(sheetStatusLine(), /\btext-muted-foreground\b/u);
    await target.expectCount(projectSheet().getByRole('button', { name: 'History', exact: true }), 1);
    await target.expectAccessibleDescription(decide, 'Needs your decision on main');
    await target.screenshot(undefined, `mobile-project-sheet-conflict-${String(viewport.width)}.png`);
    await target.click(decide, { touch: true });
    await target.expectCount(projectSheet(), 0);
    await target.expectVisible(files, 60_000);
    await target.expectCount(files.getByRole('button', { name: /^Keep .+ in /u }), 2);
  },
);
