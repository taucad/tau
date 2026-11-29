/**
 * A daemon-served page (rung 1 of the transport ladder) and the folder its
 * daemon works in.
 *
 * The harness cannot be faked with a route interception: the browser loads the
 * document from the daemon's own origin and discovers it at
 * `/.well-known/tau-host`, whose descriptor names the served folder.
 *
 * What it proves today is the served page guard (served-folder work package
 * TS-0, launch audit PERF-3): a project stored in this browser is not the
 * folder the daemon serves, so a turn for it placed on that daemon is refused
 * before anything is admitted, with the served folder named, and the daemon's
 * disk is left as it was.
 *
 * The journeys that ran a turn on the daemon from such a project (the lost
 * client and its reattach, Stop after a reattach, the read that reattaches
 * after a daemon restart, the first turn seeded from the Home composer) are
 * that retired behaviour. They return with the served folder opened as the
 * project (TS-3, TS-4); their last form is this file at Tau `0d27459b`.
 *
 * Chromium only. The firefox and webkit legs are residue: the fixture spawns a
 * real daemon per session, and one browser is enough to prove the wire.
 */

import { describe, expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';

const composer = '[aria-label="Ask Tau to build anything..."]';
const proofFile = 'main.scad';

const ensureChatOpen = async (): Promise<void> => {
  try {
    await target.expectVisible(selectors.getByCss(composer), 10_000);
    return;
  } catch {
    // Lane genuinely closed — open it.
  }
  await target.expectVisible(selectors.getByCss('[aria-label="Toggle Chat lane"]'), 60_000);
  await target.click(selectors.getByCss('[aria-label="Toggle Chat lane"]'));
  await target.expectVisible(selectors.getByCss(composer), 60_000);
};

/**
 * Create a project through the real UI.
 *
 * The `__e2e` seed routes carry server loaders and are excluded from the serve
 * build (`apps/ui/serve/app/routes.ts`), so there is nothing to seed with —
 * which is the point: this drives what a user actually does.
 */
const createProject = async (origin: string): Promise<void> => {
  await target.navigate(`${origin}/projects/new`);
  await target.expectVisible(selectors.getByRole('button', { name: 'Create in Home' }), 90_000);
  await target.fill(selectors.getByLabelText('Project Name *'), 'Tau Host Project');
  await target.click(selectors.getByRole('button', { name: /Create Project/u }));
  await target.expectUrl(/\/w\/home\/[^/]+$/u, 60_000);
  await ensureChatOpen();
  await target.click(selectors.getByRole('button', { name: /^decline$/iu }), { timeout: 5000 }).catch(() => undefined);
};

const agentTrigger = selectors.getByRole('button', { name: /^Agent and model: /u });

const agentSettings = selectors.getByRole('dialog').getByRole('button', { name: /^Settings/u });

/** Open the agent sheet and its Settings, and wait for the daemon's segment under *Runs on*. */
const openRunsOn = async (workspace: string) => {
  await target.expectVisible(agentTrigger, 60_000);
  await target.click(agentTrigger);
  // Settings remembers whether it was open, so open it only when it is closed.
  await target.expectVisible(agentSettings, 10_000);
  if ((await target.getAttribute(agentSettings, 'aria-expanded')) !== 'true') {
    await target.click(agentSettings);
  }
  const descriptor = await target.evaluate(async () => {
    const response = await fetch('/.well-known/tau-host');
    if (!response.ok) {
      throw new Error(`Tau Host discovery failed (${String(response.status)}).`);
    }
    return (await response.json()) as { readonly label: string; readonly workspaceRoot: string };
  });
  expect(descriptor.workspaceRoot).toBe(workspace);
  const tauHostSegment = selectors
    .getByRole('tablist', { name: 'Runs on' })
    .getByRole('tab', { name: descriptor.label, exact: true });
  await target.expectVisible(tauHostSegment, 60_000);
  return tauHostSegment;
};

const selectTauHost = async (workspace: string): Promise<void> => {
  const tauHostSegment = await openRunsOn(workspace);
  await target.click(tauHostSegment);
  // The note names the directory the turn will write to — the one fact a user
  // needs before placing a turn there.
  await target.expectVisible(selectors.getByText(`In ${workspace}`, { exact: true }), 10_000);
  await target.keyboardPress('Escape');
};

/** Send the visible composer's first prompt, waiting for the send control to arm. */
const sendFirstPrompt = async (prompt: string): Promise<void> => {
  const editor = selectors.getByCss(composer).first();
  await target.type(editor, prompt);
  const submit = selectors.getByCss('button:has(svg.lucide-arrow-up)').first();
  // `isSubmitDisabled` also tracks the project-creation location, which resolves
  // asynchronously — clicking early would drop the click, not queue it.
  await expect.poll(async () => target.getAttribute(submit, 'disabled'), { timeout: 60_000 }).toBeNull();
  await target.click(submit);
};

/** The refusal as the chat shows it: the sentence that names the served folder. */
const refusalNaming = (workspace: string) =>
  selectors.getByText(`This Tau host works in ${workspace}, and this project is stored in this browser`).first();

/** Nothing reached the daemon: no chat log, no tool call's file, and no model request waiting at the gateway. */
const expectServedFolderUntouched = async (): Promise<void> => {
  expect(await target.listTauServeChats()).toEqual([]);
  expect(await target.readTauServeFile(proofFile)).toBeUndefined();
  expect(await target.isTauServeGatewayHeld()).toBe(false);
};

describe('daemon-served page guard (TS-0, rung 1)', () => {
  test('refuses a turn for a browser-storage project placed on the daemon, and writes nothing to the served folder', async () => {
    const { origin, workspace } = await target.startTauServeFixture();
    try {
      await target.setViewport({ width: 1440, height: 900 });
      await createProject(origin);
      await selectTauHost(workspace);
      await sendFirstPrompt('Create the Tau Host proof file.');

      await target.expectVisible(refusalNaming(workspace), 120_000);
      /* The refusal is the first thing admission does, so nothing later can have started; the settle gives a write
       * that should not exist time to land before its absence is read. */
      await target.delay(3000);
      await expectServedFolderUntouched();
    } finally {
      await target.stopTauServeFixture();
    }
  }, 300_000);

  /**
   * The PERF-3 reproduction: the Home composer creates a browser-storage
   * project and seeds its first turn with the daemon the chip names. The
   * project is still created, and the seeded turn is refused in it.
   */
  test('refuses the first turn of a project created from the home composer with the daemon chosen', async () => {
    const { origin, workspace } = await target.startTauServeFixture();
    try {
      await target.setViewport({ width: 1440, height: 900 });
      await target.navigate(`${origin}/`);
      await target.expectVisible(selectors.getByCss(composer).first(), 90_000);
      await selectTauHost(workspace);
      await sendFirstPrompt('Create the Tau Host proof file.');

      await target.expectUrl(/\/w\/home\/[^/]+$/u, 90_000);
      await ensureChatOpen();
      await target.expectVisible(refusalNaming(workspace), 120_000);
      await target.delay(3000);
      await expectServedFolderUntouched();
    } finally {
      await target.stopTauServeFixture();
    }
  }, 300_000);
});
