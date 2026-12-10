/**
 * HA0 regression harness, e2e tier (Brain research/host-attachment-reliability-blueprint.md, "Regression harness
 * (HA0)"). The unit rows live in `apps/ui/app/services/chat-session-store.reattach.regression.test.ts`; a row is here
 * only when it needs a real placement. HA0 deferred row 9 to HA5, which adds the R1 line and its actions. The other
 * e2e rows (1, 4, 13, 14) and why each is covered elsewhere are in Brain
 * `artifacts/host-attachment-reliability/ha0-results.md`. Rows 12 and 17 need the page and `tau serve` to share one
 * folder on disk, which a browser cannot do under automation, so they run in Tau Desktop
 * (`apps/desktop-e2e/src/desktop-chat-reattach.spec.ts`).
 *
 * Chromium only: the rows start a real `tau serve` per test, as `daemon-agent-host.spec.ts` does.
 */

import { describe, expect, it } from 'vitest';
import { page as selectors, server } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { openServedProject } from '#support/served-project.js';
import { queueFollowUps } from '#support/chat-admission.js';

const composer = '[aria-label="Ask Tau to build anything..."]';
const partialText = 'Tau Host started the workspace change.';
const queuedPrompt = 'Then describe the model.';

/** The daemon's own log of the chat, the authority on which runs it admitted. */
const durableLog = async (): Promise<string> => {
  const chats = await target.listTauServeChats();
  expect(chats).toHaveLength(1);
  return (await target.readTauServeFile(`.tau/chats/${chats[0]!}/events.jsonl`)) ?? '';
};

/** How many runs the daemon admitted, as its log records them. */
const admissions = (log: string): number =>
  log.split('\n').filter((line) => line.includes('"type":"run.lifecycle"') && line.includes('"state":"admitted"'))
    .length;

/** How many times the page renders a sentence. */
const renderedCount = async (sentence: string): Promise<number> =>
  target.evaluate(
    // oxlint-disable-next-line unicorn/prefer-dom-node-text-content -- `textContent` would also count text the transcript never rendered.
    (needle: string) => document.body.innerText.split(needle).length - 1,
    sentence,
  );

const send = async (prompt: string): Promise<void> => {
  const submit = selectors.getByCss('button:has(svg.lucide-arrow-up)').last();
  await target.type(composer, prompt);
  /* A click before the button arms is dropped (daemon-agent-host.spec.ts), so wait until it is there and enabled. */
  await target.expectVisible(submit, 120_000);
  await expect.poll(async () => target.getAttribute(submit, 'disabled'), { timeout: 120_000 }).toBeNull();
  await target.click(submit);
};

/* While a turn runs the button is Stop, so a follow-up is queued with Enter; the strip shows it once it is queued. */
const queue = async (prompt: string): Promise<void> => {
  await target.type(composer, prompt);
  await target.keyboardPress('Enter');
  await target.expectVisible(selectors.getByRole('region', { name: 'Queued messages' }), 30_000);
};

const runs = it.runIf(server.browser === 'chromium');

describe('host attachment regression harness, e2e', () => {
  /* Row 9 (U8, U19): a message queued behind a live daemon turn is pinned to that daemon and is never sent anywhere
   * else. A page `tau serve` served has nowhere else to send it (served-folder ruling Q1, N2): its project runs only on
   * that daemon, so R1's *Send here instead*, which belongs to a page with a computer of its own, is not offered there.
   * When the daemon is unplugged under the turn and plugged back in, the turn it lost is settled as interrupted, the
   * chat pauses with the message still queued, and the message is sent once, on the daemon, when the person resumes. */
  runs(
    'row 9: keeps a message pinned to the daemon queued through its restart, and sends it once on Resume',
    async () => {
      const { origin } = await target.startTauServeFixture();
      try {
        await target.setViewport({ width: 1440, height: 900 });
        /* Queueing is a setting, off by default; with it off the follow-up would interrupt the turn instead. */
        await queueFollowUps();
        /* The served folder is the project, and its turns run on the daemon that served the page (served-folder TS-4). */
        await openServedProject(origin);
        await send('Create the Tau Host proof file.');
        await target.expectVisible(selectors.getByText(partialText, { exact: true }), 120_000);
        expect(await target.isTauServeGatewayHeld()).toBe(true);
        await queue(queuedPrompt);

        // The page stays loaded; the computer it placed the chat on goes away under the turn and comes back.
        await target.restartTauServeFixture();

        await target.expectVisible(selectors.getByRole('button', { name: 'Resume', exact: true }), 120_000);
        await target.expectVisible(
          selectors.getByRole('region', { name: 'Queued messages' }).getByText(queuedPrompt, { exact: true }),
          10_000,
        );
        expect(await target.isVisible(selectors.getByRole('button', { name: 'Send here instead' }))).toBe(false);
        expect(admissions(await durableLog())).toBe(1);

        await target.releaseTauServeGateway();
        await target.click(selectors.getByRole('button', { name: 'Resume', exact: true }));

        await expect.poll(async () => admissions(await durableLog()), { timeout: 120_000 }).toBe(2);
        await expect.poll(durableLog, { timeout: 120_000 }).toContain('"state":"completed"');
        /* Sent once: the queued strip is gone and the transcript shows the message a single time. */
        await expect.poll(async () => renderedCount(queuedPrompt), { timeout: 60_000 }).toBe(1);
        /* PH19: the API is absent from the data path; `runs/active` is the project-level probe every project polls. */
        const apiRequests = await target.readAgentHostApiRequests();
        expect(apiRequests.filter((path) => !path.endsWith('/runs/active'))).toEqual([]);
      } finally {
        await target.stopTauServeFixture().catch(() => undefined);
      }
    },
    300_000,
  );
});
