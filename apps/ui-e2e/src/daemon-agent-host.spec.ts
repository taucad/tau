/**
 * A page `tau serve` served, and the folder it serves: the served folder is the project (served-folder work, TS-0 to
 * TS-5 of the chat agent loop minimum fixes blueprint; launch audit PERF-3 and PERF-4).
 *
 * The harness cannot be faked with a route interception: the browser loads the document from the daemon's own origin,
 * the daemon names its folder at `/.well-known/tau-host/workspace`, the page reads and watches that folder over the
 * daemon's same-origin `files` socket, and its turns go over `/agent` with the project's root named on the upgrade.
 *
 * What it proves, in order: `/`, `/projects` and `/projects/new` open the served folder as the project, an empty
 * folder gaining its `tau.json` through the page's adoption path; a Tau turn runs on the daemon and its file appears in
 * the page's Files pane from the daemon's disk (PERF-3); the page survives losing its client mid-run and rebuilds the
 * transcript from the daemon's log; Stop reaches a run the page reattached to; the read reattaches by itself after a
 * daemon restart; and a cold browser context opens the chat's URL and reads the chat from the folder (PERF-4). The API
 * is never in the data path.
 *
 * Chromium only. The firefox and webkit legs are residue: the fixture spawns a real daemon per session, and one browser
 * is enough to prove the wire.
 */

import { describe, expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { openFilesPane, treeItem } from '#support/file-tree.js';
import { openServedProject } from '#support/served-project.js';

const composer = '[aria-label="Ask Tau to build anything..."]';
const partialText = 'Tau Host started the workspace change.';
const finalText = 'Tau Host completed the workspace change.';
const proofFile = 'main.scad';
const proofContent = 'cube(10);\n';

const ensureChatOpen = async (surface?: 'secondary'): Promise<void> => {
  try {
    await target.expectVisible(selectors.getByCss(composer), 10_000, surface);
    return;
  } catch {
    // Lane genuinely closed — open it.
  }
  await target.expectVisible(selectors.getByCss('[aria-label="Toggle Chat lane"]'), 60_000, surface);
  await target.click(selectors.getByCss('[aria-label="Toggle Chat lane"]'), undefined, surface);
  await target.expectVisible(selectors.getByCss(composer), 60_000, surface);
};

const durableLog = async (): Promise<string> => {
  const chats = await target.listTauServeChats();
  expect(chats).toHaveLength(1);
  return (await target.readTauServeFile(`.tau/chats/${chats[0]!}/events.jsonl`)) ?? '';
};

/** The durable log's events, one per line. */
const durableEvents = async (): Promise<Array<{ readonly type: string; readonly state?: string }>> => {
  const log = await durableLog();
  return log
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { readonly type: string; readonly state?: string });
};

/**
 * How many times the page renders one exact sentence.
 *
 * `innerText` is what a reader sees: nodes the transcript has not rendered, or hid, do not count. Scrolled-out ones do
 * — a duplicate below the fold is still a duplicate.
 */
const renderedCount = async (sentence: string, surface?: 'secondary'): Promise<number> =>
  target.evaluate(
    // oxlint-disable-next-line unicorn/prefer-dom-node-text-content -- `textContent` would also count text the transcript never rendered.
    (needle: string) => document.body.innerText.split(needle).length - 1,
    sentence,
    surface,
  );

/** Send the visible composer's prompt, waiting for the send control to arm. */
const sendPrompt = async (prompt: string): Promise<void> => {
  const submit = selectors.getByCss('button:has(svg.lucide-arrow-up)').last();
  await target.type(composer, prompt);
  // A click before the button arms is dropped, not queued.
  await expect.poll(async () => target.getAttribute(submit, 'disabled'), { timeout: 120_000 }).toBeNull();
  await target.click(submit);
};

/**
 * Send a prompt once the page takes it. After the daemon comes back the page rebuilds the project's file service on it
 * (served-folder TS-2), which replaces the composer; a send whose control went away under it never reached the page,
 * so it is typed and sent again. A click that landed is never repeated.
 */
const sendPromptOnceReady = async (prompt: string): Promise<void> => {
  const submit = selectors.getByCss('button:has(svg.lucide-arrow-up)').last();
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      /* Fill, not type: a composer rebuilt with the draft it kept must not hold the prompt twice. */
      // oxlint-disable-next-line no-await-in-loop -- one attempt at a time, until the page takes the send.
      await target.fill(composer, prompt);
      // oxlint-disable-next-line no-await-in-loop -- one attempt at a time, until the page takes the send.
      await expect.poll(async () => target.getAttribute(submit, 'disabled'), { timeout: 15_000 }).toBeNull();
      // oxlint-disable-next-line no-await-in-loop -- one attempt at a time, until the page takes the send.
      await target.click(submit);
      return;
    } catch (error) {
      if (Date.now() > deadline) {
        throw error;
      }
    }
  }
};

describe('the served folder as the project (served-folder TS-3 to TS-5)', () => {
  test('opens the served folder as the project from /, /projects and /projects/new, adopting an empty folder', async () => {
    const { origin, workspace } = await target.startTauServeFixture();
    try {
      await target.setViewport({ width: 1440, height: 900 });
      /* The fixture's folder is empty: the daemon gave it an identity at start and nothing else. */
      expect(await target.readTauServeFile('tau.json')).toBeUndefined();
      const identity = JSON.parse((await target.readTauServeFile('.tau/project.json')) ?? '{}') as { id?: string };

      await openServedProject(origin, '/');

      /* The page adopted the folder through its own adoption path: tau.json is on the daemon's disk, and the folder
       * kept the identity the daemon gave it, which is the id the daemon names to its page. */
      await expect.poll(async () => target.readTauServeFile('tau.json'), { timeout: 60_000 }).toBeDefined();
      const named = await target.evaluate(async () => {
        const response = await fetch('/.well-known/tau-host/workspace');
        return (await response.json()) as { readonly projectId: string; readonly directory: string };
      });
      expect(workspace.endsWith(`/${named.directory}`)).toBe(true);
      expect(JSON.stringify(identity)).toContain(named.projectId);

      /* No Home and no creation-location picker: the library and New project open the same project. */
      for (const path of ['/projects', '/projects/new']) {
        // oxlint-disable-next-line no-await-in-loop -- one navigation at a time.
        await openServedProject(origin, path);
      }
      expect(await target.isVisible(selectors.getByRole('button', { name: 'Create in Home' }))).toBe(false);
    } finally {
      await target.stopTauServeFixture();
    }
  }, 300_000);

  test('runs a Tau turn on the daemon, shows its file from the daemon’s disk, and survives losing its client', async () => {
    const { origin } = await target.startTauServeFixture();
    await target.setViewport({ width: 1440, height: 900 });
    await openServedProject(origin);

    /* No placement to choose: the daemon is this page's local host (N2), and the agent control names it. */
    await sendPrompt('Create the Tau Host proof file.');
    try {
      // The daemon admitted the run: its log directory exists before any pixel does.
      await expect
        .poll(
          async () => {
            const chats = await target.listTauServeChats();
            return chats.length;
          },
          { timeout: 60_000 },
        )
        .toBe(1);
      await target.expectVisible(selectors.getByText(partialText, { exact: true }), 120_000);
    } catch (error) {
      const { consoleMessages, pageErrors } = await target.events();
      // eslint-disable-next-line no-console -- the failure is only diagnosable from the page's own log.
      console.error(
        '[served-folder] page errors:',
        pageErrors,
        '\n[served-folder] daemon chats:',
        await target.listTauServeChats(),
        '\n[served-folder] console tail:',
        consoleMessages
          .map(({ type, text }) => `${type}: ${text.slice(0, 300)}`)
          .filter((line) => !line.includes('get-session') && !line.includes('ERR_FAILED'))
          .slice(-30),
      );
      throw error;
    }

    /* PERF-3: the tool call wrote the daemon's disk, and the page shows that file, read and watched over the daemon's
     * `files` socket through the node backend: the project the page shows is the folder the turn wrote. */
    await expect.poll(async () => target.readTauServeFile(proofFile), { timeout: 120_000 }).toBe(proofContent);
    await openFilesPane();
    await target.expectVisible(treeItem(proofFile), 60_000);

    /* Lose the client mid-run: the second turn is still held at the gateway, so the daemon is mid-flight when the
     * page's channel dies. */
    await target.reload();
    await target.releaseTauServeGateway();
    await ensureChatOpen();

    /* The reattach: the released turn's text was appended to the daemon's log while the page had no client at all,
     * so rendering it means the reloaded page attached to the daemon's log and projected what it had missed. */
    await target.expectVisible(selectors.getByText(finalText).first(), 120_000);
    const workedFold = selectors.getByRole('button', { name: /^Worked\b/u }).last();
    await target.expectVisible(workedFold, 60_000);
    await target.click(workedFold);
    await target.expectVisible(selectors.getByText(partialText).first(), 10_000);
    /* FIX-REATTACH-DUP: once each, not twice. */
    expect(await renderedCount(partialText)).toBe(1);
    expect(await renderedCount(finalText)).toBe(1);

    /* The run settled on the daemon, unattended: its own log is the authority. */
    await expect.poll(durableLog, { timeout: 120_000 }).toContain('"state":"completed"');
    const events = await durableEvents();
    expect(events.filter(({ type }) => type === 'message.appended')).toHaveLength(4);
    expect(events.filter(({ type }) => type === 'run.lifecycle').map(({ state }) => state)).toEqual([
      'admitted',
      'running',
      'completed',
    ]);

    /* A second run, then a second reload: the reattach rebuilds every run the log names, once each. */
    await sendPrompt('Describe the model.');
    await expect.poll(async () => renderedCount(finalText), { timeout: 120_000 }).toBe(2);
    await target.reload();
    await ensureChatOpen();
    await expect.poll(async () => renderedCount(finalText), { timeout: 120_000 }).toBe(2);
    /* ponytail: a fixed settle, because nothing the reattach does is observable once it is idempotent. */
    await target.delay(3000);
    expect(await renderedCount(finalText)).toBe(2);

    /* PH19: the API is absent from the data path; `runs/active` is the project-level probe every project polls. */
    const apiRequests = await target.readAgentHostApiRequests();
    expect(apiRequests.filter((path) => !path.endsWith('/runs/active'))).toEqual([]);

    await target.stopTauServeFixture();
  }, 300_000);

  test('stops a daemon run from the composer after reattaching to it', async () => {
    const { origin } = await target.startTauServeFixture();
    try {
      await target.setViewport({ width: 1440, height: 900 });
      await openServedProject(origin);
      await sendPrompt('Create the Tau Host proof file.');
      await target.expectVisible(selectors.getByText(partialText, { exact: true }), 120_000);
      await expect.poll(async () => target.readTauServeFile(proofFile), { timeout: 120_000 }).toBe(proofContent);

      /* The daemon is held on its second gateway request while the page dies. Only the reattached page's Stop gesture
       * may cancel that host run. */
      await target.reload();
      await ensureChatOpen();
      const stop = selectors.getByCss('button:has(svg.lucide-square)').last();
      await target.expectVisible(stop, 120_000);
      await expect.poll(target.isTauServeGatewayHeld, { timeout: 120_000 }).toBe(true);
      const beforeStop = await durableEvents();
      expect(beforeStop.filter(({ type }) => type === 'run.lifecycle').map(({ state }) => state)).toEqual([
        'admitted',
        'running',
      ]);
      await target.click(stop);
      await expect.poll(durableLog, { timeout: 120_000 }).toContain('"state":"cancelled"');
      const events = await durableEvents();
      expect(events.filter(({ type, state }) => type === 'run.lifecycle' && state === 'admitted')).toHaveLength(1);
      expect(events.filter(({ type, state }) => type === 'run.lifecycle' && state === 'cancelled')).toHaveLength(1);
      expect(await target.isVisible(selectors.getByText(finalText, { exact: true }))).toBe(false);
    } finally {
      await target.stopTauServeFixture();
    }
  }, 300_000);

  /**
   * Chat reconnect W2 (run G2): the daemon's gateway parks the closing turn inside its text block. A page that reloads
   * meanwhile is sent the block so far by the host's live tail (a few hundred bytes, inside its 49,152-byte budget),
   * before the gateway is released.
   */
  test('shows an open block’s text after a reload while the daemon holds the step inside it', async () => {
    const openText = 'Tau Host completed';
    const { origin } = await target.startTauServeFixture({ holdAfter: openText.length });
    try {
      await target.setViewport({ width: 1440, height: 900 });
      await openServedProject(origin);
      await sendPrompt('Create the Tau Host proof file.');
      await expect.poll(async () => target.readTauServeFile(proofFile), { timeout: 120_000 }).toBe(proofContent);
      await expect.poll(target.isTauServeGatewayHeld, { timeout: 120_000 }).toBe(true);
      const openBlock = selectors.getByText(openText, { exact: true }).first();
      await target.expectVisible(openBlock, 60_000);

      await target.reload();
      await ensureChatOpen();

      await target.expectVisible(openBlock, 60_000);
      expect(await target.isTauServeGatewayHeld()).toBe(true);
      await target.releaseTauServeGateway();
      await target.expectVisible(selectors.getByText(finalText, { exact: true }), 120_000);
    } finally {
      await target.stopTauServeFixture();
    }
  }, 300_000);

  /**
   * HA3: the daemon is unplugged and plugged back in under an open chat. Nothing here reloads: the follow-up turn's
   * answer can only render if the read loop reattached by itself.
   */
  test('reattaches the read by itself after the daemon restarts, with no reload and the transcript kept', async () => {
    const { origin } = await target.startTauServeFixture();
    try {
      await target.setViewport({ width: 1440, height: 900 });
      await openServedProject(origin);
      await sendPrompt('Create the Tau Host proof file.');
      await target.expectVisible(selectors.getByText(partialText, { exact: true }), 120_000);
      await target.releaseTauServeGateway();
      await expect.poll(async () => renderedCount(finalText), { timeout: 120_000 }).toBe(1);
      await expect.poll(durableLog, { timeout: 120_000 }).toContain('"state":"completed"');

      await target.restartTauServeFixture();

      expect(await renderedCount(finalText)).toBe(1);
      const failure =
        /couldn’t reach that computer|didn’t answer in time|agent host could not be reached|host attachment/iu;
      // oxlint-disable-next-line unicorn/prefer-dom-node-text-content -- what a reader sees.
      expect(await target.evaluate(() => document.body.innerText)).not.toMatch(failure);

      await sendPromptOnceReady('Describe the model.');
      await expect.poll(async () => renderedCount(finalText), { timeout: 120_000 }).toBe(2);
      const completedRuns = async (): Promise<number> => {
        const log = await durableLog();
        return log.split('\n').filter((line) => line.includes('"state":"completed"')).length;
      };
      await expect.poll(completedRuns, { timeout: 120_000 }).toBe(2);
      // oxlint-disable-next-line unicorn/prefer-dom-node-text-content -- what a reader sees.
      expect(await target.evaluate(() => document.body.innerText)).not.toMatch(failure);
    } finally {
      await target.stopTauServeFixture();
    }
  }, 300_000);

  /**
   * PERF-4: the chat's URL in a cold browser context. Nothing about the project or its chat is in that context's
   * storage: the workspace row comes back from the daemon, discovery finds the folder, the route resolves by slug, and
   * the chat is read from the folder's `.tau/chats` over the daemon.
   */
  test('opens a chat’s URL in a cold browser context and reads the chat from the folder', async () => {
    const { origin } = await target.startTauServeFixture();
    try {
      await target.setViewport({ width: 1440, height: 900 });
      await openServedProject(origin);
      await sendPrompt('Create the Tau Host proof file.');
      await target.expectVisible(selectors.getByText(partialText, { exact: true }), 120_000);
      await target.releaseTauServeGateway();
      await expect.poll(durableLog, { timeout: 120_000 }).toContain('"state":"completed"');
      await expect.poll(async () => target.currentUrl(), { timeout: 60_000 }).toMatch(/[?&]chat=/u);
      const chatUrl = await target.currentUrl();

      await target.openIsolatedSecondary(chatUrl);
      try {
        await expect
          .poll(async () => target.evaluate(() => location.href, undefined, 'secondary'), { timeout: 90_000 })
          .toBe(chatUrl);
        await ensureChatOpen('secondary');
        await target.expectVisible(selectors.getByText(finalText).first(), 120_000, 'secondary');
        expect(await renderedCount(finalText, 'secondary')).toBe(1);
      } finally {
        await target.closeSecondary();
      }
    } finally {
      await target.stopTauServeFixture();
    }
  }, 300_000);
});
