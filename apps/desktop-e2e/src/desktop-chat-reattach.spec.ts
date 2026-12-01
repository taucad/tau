import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { deliverDesktopDeepLink, launchDesktopApp } from '#support/desktop-app.js';
import type { DesktopSession } from '#support/desktop-app.js';
import { deleteTauTestUser, seedTauTestUser, tauTestAccount } from '#support/tau-account.js';
import {
  connectPickedFolder,
  expectSignedIn,
  expectVisible,
  parkPointer,
  revealComposer,
  stopButtonOf,
} from '#support/scenario.js';
/* eslint-disable @nx/enforce-module-boundaries -- One `tau serve` fixture for both e2e harnesses; no production dependency is introduced. */
/* oxlint-disable no-restricted-imports -- The daemon fixture is harness-only code both hosts drive. */
import { startTauServeFixture, tauServeFinalText } from '../../ui-e2e/src/support/tau-serve-fixture.ts';
/* oxlint-enable no-restricted-imports -- Restore the import rule after the harness-only import. */
/* eslint-enable @nx/enforce-module-boundaries -- Restore the boundary rule after the harness-only import. */

/**
 * Host attachment regression harness, rows 12 and 17 (Brain `research/host-attachment-reliability-blueprint.md`,
 * "Regression harness (HA0)"): a chat placed on a `tau serve` that shares the project folder with Tau Desktop.
 *
 * Only a shared folder puts both writers on one log: the page reads the daemon's `events.jsonl` as its own segment
 * (HA-I1), and its in-page settler (HA-I5) can claim a run the daemon left. A browser cannot share a disk folder under
 * automation (Chromium aborts the directory picker and refuses write access to a dropped folder), so these rows run in
 * Tau Desktop, whose projects are folders on disk: the daemon serves the project's own folder, and `tau open
 * --desktop`'s `tau://host` link hands it to the app (rung 5, X54).
 *
 * Every process runs with `TAU_E2E_RUN_TIMING_SCALE` (agent-host `log/run-timing.ts`), which shrinks the heartbeat
 * and the staleness bound alike, so a dead writer goes stale in 30 s rather than 10 min and the ratio a live writer
 * relies on is kept.
 */

/** The run liveness factor: a 3 s heartbeat and a 30 s staleness bound. */
const runTimingScale = '0.05';
/** The environment that gives a process the factor: the app (its renderer and services utility) and the daemon. */
// eslint-disable-next-line @typescript-eslint/naming-convention -- an environment variable name.
const runTimingEnvironment = { TAU_E2E_RUN_TIMING_SCALE: runTimingScale };
/** The scaled XD3 bound plus the settler's two-heartbeat span: past it, a stale own run is claimed. Milliseconds. */
const settleBound = (10 * 60_000 + 2 * 60_000) * Number(runTimingScale);

let session: DesktopSession | undefined;
let daemon: Awaited<ReturnType<typeof startTauServeFixture>> | undefined;
let seededEmail: string | undefined;

afterEach(async () => {
  await daemon?.dispose();
  daemon = undefined;
  await session?.close();
  session = undefined;
  if (seededEmail) {
    await deleteTauTestUser(seededEmail);
    seededEmail = undefined;
  }
});

/** Launch the app with the run timing factor, create a project in the picked folder, and route into it. */
const openProject = async (label: string): Promise<{ readonly page: Page; readonly root: string }> => {
  const account = tauTestAccount(label);
  seededEmail = account.email;
  const token = await seedTauTestUser(account);
  session = await launchDesktopApp({ token, env: runTimingEnvironment });
  const { page } = session;
  await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
  await expectSignedIn(page);
  await page.goto('app://tau/projects/new', { waitUntil: 'domcontentloaded' });
  await connectPickedFolder(session);
  await page.locator('#project-name').fill('Reattach Project');
  const create = page.getByRole('button', { name: /^Create Project/u }).first();
  await expect.poll(async () => create.isEnabled(), { timeout: 60_000 }).toBe(true);
  await create.click();
  await page.waitForURL(/\/w\/[^/]+\/[^/?]+/u, { timeout: 120_000 });
  const { pathname } = new URL(page.url());
  return { page, root: join(session.pickedDirectory, pathname.slice(pathname.lastIndexOf('/') + 1)) };
};

/** Serve the project's own folder with `tau serve` and hand it to the app; returns the daemon's *Runs on* label. */
const handOffDaemon = async (root: string): Promise<{ readonly label: string; readonly workspaceRoot: string }> => {
  daemon = await startTauServeFixture({
    workspace: root,
    handOff: 'desktop',
    /* The first turn runs through; the second turn's one request is held, so that run stays live and quiet. */
    heldRequest: 2,
    env: runTimingEnvironment,
  });
  expect(daemon.handOff, 'tau serve printed no tau://host link').toMatch(/^tau:\/\/host\//u);
  await deliverDesktopDeepLink(session!, daemon.handOff!);
  const response = await fetch(new URL('/.well-known/tau-host', daemon.origin));
  return (await response.json()) as { readonly label: string; readonly workspaceRoot: string };
};

/**
 * Open the agent sheet's *Runs on* row and pick one placement by its tab name.
 *
 * The trigger sits in the chat lane, which a narrow window (CI's 1279x996) hides behind a new project's Parameters
 * until *Toggle Chat lane* is pressed, so the composer is revealed first.
 */
const pickRunsOn = async (page: Page, tab: string | RegExp): Promise<void> => {
  await revealComposer(page);
  await parkPointer(page);
  const trigger = page.getByRole('button', { name: /^Agent and model: /u }).first();
  await expectVisible(trigger, 60_000);
  await trigger.click();
  const settings = page.getByRole('dialog').getByRole('button', { name: /^Settings/u });
  await expectVisible(settings, 10_000);
  if ((await settings.getAttribute('aria-expanded')) !== 'true') {
    await settings.click();
  }
  const runsOn = page.getByRole('tablist', { name: 'Runs on' });
  const segment = runsOn.getByRole('tab', typeof tab === 'string' ? { name: tab, exact: true } : { name: tab });
  await expectVisible(segment, 60_000);
  await segment.click();
  /* Settings replaces the agent menu with its own panel (Back returns), so each Escape closes one level; close them all. */
  await expect
    .poll(
      async () => {
        if ((await runsOn.isVisible()) || (await settings.isVisible())) {
          await page.keyboard.press('Escape');
          return false;
        }
        return true;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
};

/** Send one prompt from the chat's composer. */
const send = async (page: Page, prompt: string): Promise<void> => {
  const composer = await revealComposer(page);
  await composer.click();
  await composer.fill(prompt);
  await page.keyboard.press('Enter');
};

/**
 * Run one turn on the daemon to the end, reopen the chat, then start a second turn and wait until it is live and quiet
 * (its one model request is held).
 *
 * The reopen is what makes the chat local: the page decides a `tau serve` placement shares its folder only when it
 * already holds rows of the chat's log as it starts observing the chat (`#startOwnSource`), and a brand-new chat holds
 * none. A chat that has run there before, as in these rows, is read from the shared file.
 */
const startHeldTurn = async (page: Page): Promise<void> => {
  await send(page, 'Create the Tau Host proof file.');
  await expectVisible(page.getByText(tauServeFinalText, { exact: true }), 120_000);
  await expect.poll(async () => stopButtonOf(page).count(), { timeout: 60_000 }).toBe(0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  /* A settled turn folds its working text under *Worked*, so its closing text is what shows again. */
  await expectVisible(page.getByText(tauServeFinalText, { exact: true }), 120_000);
  await send(page, 'Then describe the model.');
  await expect.poll(() => daemon!.secondRequestHeld(), { timeout: 60_000 }).toBe(true);
  await expectVisible(stopButtonOf(page), 30_000);
};

/** Every log row of the project's one chat, as text. */
const chatLog = async (root: string): Promise<string> => {
  const chats = await readdir(join(root, '.tau', 'chats'));
  expect(chats).toHaveLength(1);
  return readFile(join(root, '.tau', 'chats', chats[0]!, 'events.jsonl'), 'utf8');
};

describe('host attachment regression harness, desktop rows', () => {
  /* Row 12 (H51, HA-I7): the chat runs on a `tau serve` sharing the folder, and the composer is switched to this
   * computer while the run is live. The pick is deferred: the run's executor stays the daemon, nothing claims its live
   * run, and its turn finishes streaming from the daemon. */
  it('row 12: keeps a live tau serve run when the composer is switched to this computer', async () => {
    const { page, root } = await openProject('reattach-row-12');
    try {
      const descriptor = await handOffDaemon(root);
      await pickRunsOn(page, descriptor.label);
      await startHeldTurn(page);

      await pickRunsOn(page, 'This computer');
      /* Past the scaled bound and span twice over: a wrong route would have claimed the run by now. */
      await page.waitForTimeout(2 * settleBound);
      expect(daemon!.secondRequestHeld(), 'the daemon lost its live run').toBe(true);
      await expectVisible(stopButtonOf(page), 10_000);
      expect(await page.getByText('Chat paused', { exact: true }).count()).toBe(0);
      expect(await chatLog(root)).not.toContain('RUN_ABANDONED');

      daemon!.release();
      await expect
        .poll(async () => page.getByText(tauServeFinalText, { exact: true }).count(), { timeout: 120_000 })
        .toBe(2);
      await expect.poll(async () => stopButtonOf(page).count(), { timeout: 60_000 }).toBe(0);
      expect(await page.getByText('Chat paused', { exact: true }).count()).toBe(0);
      expect(await chatLog(root)).not.toContain('RUN_ABANDONED');
    } catch (error) {
      await session?.capture('reattach-row-12');
      throw error;
    }
  });

  /* Row 17 (AR4-2, AR5-1): the daemon is killed mid-run with the chat open, and no pick is made. The page's own
   * settler sees the run go stale, sends `attach` to this computer's host, which takes the dead writer's marker over
   * and records the run abandoned: R5 ("Chat paused", Resume), with no reload, within the bound plus a poll. */
  it('row 17: settles a run to R5 when its tau serve is killed, with no reload', async () => {
    const { page, root } = await openProject('reattach-row-17');
    try {
      const descriptor = await handOffDaemon(root);
      await pickRunsOn(page, descriptor.label);
      await startHeldTurn(page);

      const killedAt = Date.now();
      await daemon!.kill();
      await expectVisible(page.getByText('Chat paused', { exact: true }), settleBound + 90_000);
      console.info(`[desktop-e2e] reattach row 17: settled ${String(Date.now() - killedAt)} ms after the kill`);
      await expectVisible(page.getByRole('button', { name: 'Resume', exact: true }), 10_000);
      expect(await chatLog(root)).toContain('RUN_ABANDONED');
    } catch (error) {
      await session?.capture('reattach-row-17');
      throw error;
    }
  });
});
