import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';

/**
 * A phone opens a new project with one chat session (T4, docs/research/phone-open-chat-session-restart.md).
 *
 * The viewer's dock used to render Dockview's precedence stylesheet for the first time under the session gate, after
 * the session was acquired: the layout's boundary suspended again, its hide released the session's last view, the
 * store disposed it and a second one followed, and the reveal waited out React's 300 ms fallback throttle. The composer
 * then adopted the frame's input into the disposed session's stopped draft, until #3017's `canAdopt` held it back.
 *
 * A recorder installed before the app's first script types into the frame's native input as soon as it is drawn,
 * before any composer can adopt it, and times the frame and the reveal. The TAU_DEBUG probes count the sessions the
 * focused chat's views were handed.
 */

type OpenRecord = {
  /** `performance.now()` when the create was pressed, after which the times below count. */
  armedAt: number | undefined;
  /** When the phone frame was first drawn after the create. */
  frameAt: number | undefined;
  /** When the phone workspace was shown (`data-mobile-workspace=ready`). */
  revealAt: number | undefined;
  /** When the frame's native input was typed into, and whether that was before the reveal. */
  typedAt: number | undefined;
  typedBeforeReveal: boolean;
};

const typed = 'Make a hinge';

const recordOpen = (text: string): void => {
  const record: OpenRecord = {
    armedAt: undefined,
    frameAt: undefined,
    revealAt: undefined,
    typedAt: undefined,
    typedBeforeReveal: false,
  };
  const sample = (): void => {
    if (record.armedAt === undefined) {
      return;
    }
    const now = performance.now();
    if (record.frameAt === undefined && document.querySelector('[data-slot="workspace-frame-phone"]') !== null) {
      record.frameAt = now;
    }
    const isRevealed = document.querySelector('[data-mobile-workspace="ready"]') !== null;
    if (record.revealAt === undefined && isRevealed) {
      record.revealAt = now;
    }
    const input = document.querySelector<HTMLTextAreaElement>('[data-slot="workspace-frame-composer"] textarea');
    if (record.typedAt === undefined && input !== null) {
      /* The served input records an `input` event; the live composer adopts what it holds (PL6). */
      input.value = text;
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      record.typedAt = now;
      record.typedBeforeReveal = !isRevealed;
    }
  };
  new MutationObserver(sample).observe(document, { subtree: true, childList: true, attributes: true });
  Object.defineProperty(globalThis, '__TAU_PHONE_OPEN__', { value: record });
};

const readOpen = async (): Promise<OpenRecord> =>
  target.evaluate(() => (globalThis as typeof globalThis & { __TAU_PHONE_OPEN__: OpenRecord }).__TAU_PHONE_OPEN__);

const composer = selectors.getByRole('region', { name: 'Chat composer' });

test('a phone opens a new project with one chat session, keeping text typed into the frame', async () => {
  await target.setViewport({ width: 390, height: 844 });
  await target.addInitScript(recordOpen, typed);
  await target.navigate('/projects/new');
  await target.fill(selectors.getByCss('input#project-name'), 'Phone open session');
  await target.evaluate(() => {
    (globalThis as typeof globalThis & { __TAU_PHONE_OPEN__: OpenRecord }).__TAU_PHONE_OPEN__.armedAt =
      performance.now();
  });
  await target.click(selectors.getByRole('button', { name: /Create Project/u }));
  await target.expectUrl(/\/w\/[^/]+\/[^/?]+/u, 60_000);

  /* Shown, and the frame's input adopted by the live composer. */
  await target.waitFor(
    () =>
      document.querySelector('[data-mobile-workspace="ready"]') !== null &&
      document.querySelector('[data-slot="workspace-frame-composer"] textarea') === null,
    undefined,
    { timeout: 120_000 },
  );
  await target.expectVisible(composer, 60_000);
  /* Long enough for a late second session to have been handed to the views. */
  await target.delay(1500);

  const record = await readOpen();
  expect(record.typedAt, 'the frame drew its native input').toBeDefined();
  expect(record.typedBeforeReveal, 'the text was typed before a composer could adopt it').toBe(true);
  await expect.poll(async () => target.evaluateLocator(composer, (region) => region.textContent)).toContain(typed);
  const counts = await target.evaluate(
    () =>
      (
        globalThis as typeof globalThis & { __tauChatSessionCounts?: () => Record<string, number> }
      ).__tauChatSessionCounts?.() ?? {},
  );
  expect(Object.values(counts), 'one session for the focused chat').toEqual([1]);

  /* C1: the frame-to-reveal time, before and after the fix, for the research record. */
  console.info(
    `[phone-open-session] frame-to-reveal ${Math.round((record.revealAt ?? Number.NaN) - (record.frameAt ?? Number.NaN))} ms`,
  );
});
