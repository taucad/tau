import { describe, expect, test } from 'vitest';
import { page as selectors, server } from 'vitest/browser';
import * as target from '#support/external-target.js';
import {
  checkoutTreeBasePath,
  readOpfsTree,
  readProjectCheckoutTree,
  readProjectStorageState,
  readProjectTree,
} from '#support/project-storage-state.js';
import type { StoredProjectConfig } from '#support/project-storage-state.js';
import { settlementTypes } from '#support/chat-admission-log.js';
import { continueAction } from '#support/chat-admission.js';
import type { GatewayScriptTurn } from '#support/agent-host-gateway-script.js';
import { placeChatOnNewBranch } from '#support/chat-branch.js';
import { editComposerSelector } from '#support/chat-attachments.js';

type TestBackend = 'indexeddb' | 'opfs' | 'webaccess';
/**
 * `'home'` = whichever Home backend this browser session actually pinned.
 *
 * OPFS is a *session* capability, not a browser API: WebKit exposes
 * `navigator.storage.getDirectory` everywhere but rejects it with `UnknownError`
 * in an ephemeral (private-browsing) session — and `browser.newContext()`, which
 * this harness opens per test, is exactly that. Home then pins to IndexedDB, so
 * a vertical that is not *about* OPFS must follow the pin instead of naming a
 * backend that will never exist on that browser.
 */
type ActiveBackend = TestBackend | 'home';

/** OPFS subdirectory that stands in for a picked local folder (headless has no picker). */
const workspaceFixture = 'browser-host-workspace';
const seedRoute = '/__e2e/project-file-tree';
const composer = '[aria-label="Ask Tau to build anything..."]';
const partialText = 'Browser host started the workspace change.';
const finalText = 'Browser host completed the workspace change.';
/** The one prompt this spec sends, and the accessible name of its user bubble. */
const seedPrompt = 'Create the browser-host proof file.';

const ensureChatOpen = async (): Promise<void> => {
  // Give hydration a moment to restore a persisted-open chat lane first —
  // toggling too early flips an open (but not-yet-rendered) lane closed.
  try {
    await target.expectVisible(selectors.getByCss(composer), 10_000);
    return;
  } catch {
    // Lane genuinely closed (e.g. the seed's chatOpen: false) — open it.
  }
  await target.expectVisible(selectors.getByCss('[aria-label="Toggle Chat lane"]'), 60_000);
  await target.click(selectors.getByCss('[aria-label="Toggle Chat lane"]'));
  await target.expectVisible(selectors.getByCss(composer), 60_000);
};

const openSeededProject = async (backend: ActiveBackend): Promise<void> => {
  await target.navigate(backend === 'webaccess' ? `${seedRoute}?workspace=${workspaceFixture}` : seedRoute);
  await target.expectUrl(/\/w\/[^/]+\/[^/]+/u, 60_000);
  // The project-file-tree seed opens with the chat lane closed (chatOpen: false).
  await ensureChatOpen();
  await target.click(selectors.getByRole('button', { name: /^decline$/iu }), { timeout: 5000 }).catch(() => undefined);
};

/**
 * Why this session has no origin-private filesystem, or `undefined` when it has one.
 *
 * A presence check is not enough: `getDirectory` is a function in every WebKit
 * session and only the call itself distinguishes a persistent profile (full OPFS,
 * worker `createSyncAccessHandle` included) from Playwright's ephemeral context.
 * Must run on the app's own origin — `about:blank` is opaque and carries no
 * `navigator.storage` in any engine, which would read as "no OPFS" everywhere.
 */
const opfsSessionFailure = async (): Promise<string | undefined> =>
  target.evaluate(async () => {
    try {
      await navigator.storage.getDirectory();
      return undefined;
    } catch (error) {
      return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
  });

/** Skip an OPFS-specific vertical on a session that has no OPFS at all, with the platform's own reason. */
const requireOpfsSession = async (
  skip: (condition: boolean, note: string) => void,
  backend: ActiveBackend,
): Promise<void> => {
  if (backend !== 'opfs') {
    return;
  }
  const failure = await opfsSessionFailure();
  skip(failure !== undefined, `This browser session has no origin-private filesystem (${failure}).`);
};

const prepareBrowserHost = async (backend: ActiveBackend, script?: readonly GatewayScriptTurn[]): Promise<void> => {
  await target.addInitScript((selectedBackend) => {
    if (selectedBackend === 'indexeddb') {
      Object.defineProperty(navigator.storage, 'getDirectory', { configurable: true, value: undefined });
    }
  }, backend);
  await target.installAgentHostGatewayFixture(script);
  await target.setViewport({ width: 1440, height: 900 });
  await openSeededProject(backend);
  // No flag and no placement pick: the browser host IS the Tau placement.
  // The absent "Tau (Browser)" row is what proves the API placement is gone —
  // a surviving row would mean the split still exists.
  // (`ensureChatOpen` already waited on the composer, so the row is rendered.)
  expect(await target.isVisible(selectors.getByText('Tau (Browser)', { exact: true }))).toBe(false);
};

const submitAndWaitForPartial = async (): Promise<void> => {
  await target.type(composer, seedPrompt);
  await target.click(selectors.getByCss('button:has(svg.lucide-arrow-up)').last());
  await target.expectVisible(selectors.getByText(partialText, { exact: true }), 120_000);
  await expect.poll(readGatewayRequestCount, { timeout: 30_000 }).toBe(1);
  expect(await target.isVisible(selectors.getByText(finalText, { exact: true }))).toBe(false);
};

const readGatewayRequestCount = async (): Promise<number> => {
  const requests = await target.readAgentHostGatewayRequests();
  return requests.length;
};

const parkedGatewayCount = async (): Promise<number> => {
  const state = await target.readAgentHostGatewayState();
  return state.parked.length;
};

const activeProjectConfig = async (backend: ActiveBackend): Promise<StoredProjectConfig | undefined> => {
  const state = await readProjectStorageState();
  return state.configs.find((config) =>
    backend === 'home' ? config.backend !== 'webaccess' : config.backend === backend,
  );
};

const readActiveProjectTree = async (backend: ActiveBackend): Promise<Readonly<Record<string, string>>> => {
  const project = await activeProjectConfig(backend);
  if (!project) {
    return {};
  }
  return backend === 'webaccess'
    ? readOpfsTree(`${workspaceFixture}/${project.providerBasePath}`)
    : readProjectTree(project);
};

/**
 * This project's materialized linked checkouts, read where they actually live.
 *
 * Beside the project on its own storage root, at `.tau/checkouts/<projectId>/<checkoutId>`
 * — never inside the project tree and with no `tree/` segment. The reader this
 * replaced filtered `readProjectTree`'s keys for `/.tau/checkouts/<id>/tree/`,
 * which a project's flat base path can never contain, so it answered `[]`
 * whatever the product did (T1 row 12).
 */
const readActiveCheckoutTree = async (backend: ActiveBackend): Promise<Readonly<Record<string, string>>> => {
  const project = await activeProjectConfig(backend);
  if (!project) {
    return {};
  }
  return backend === 'webaccess'
    ? readOpfsTree(checkoutTreeBasePath(project, workspaceFixture))
    : readProjectCheckoutTree(project);
};

/**
 * Settled turns, as the chat's own durable log records them.
 *
 * There is no publication file. A settlement is a `turn.finalized` record in
 * `.tau/chats/<id>/events.jsonl` carrying the revision it recorded and the
 * paths it changed (`agent-host-event-projection.ts:288`), which is the same
 * fact the retired `.tau/workspaces/publications/<id>.json` used to hold.
 */
const settledTurns = (tree: Readonly<Record<string, string>>): readonly LogEvent[] =>
  eventLog(tree).filter((event) => event.type === 'turn.finalized');

/**
 * Every settlement the chat's log holds, oldest first — attempts included.
 *
 * A run can settle more than once now: an attempt settles, and a later attempt
 * of the same run settles again (I1). `settledTurns` only counts the finalised
 * ones, which cannot tell a run that was recorded as abandoned and then resumed
 * from one that simply completed.
 */
const settlementTypesOf = (tree: Readonly<Record<string, string>>): readonly string[] =>
  eventLog(tree)
    .map(({ type }) => type)
    .filter((type) => settlementTypes.has(type));

const waitForPublishedTree = async (
  backend: ActiveBackend,
  minimumPublications = 1,
): Promise<Readonly<Record<string, string>>> => {
  let tree: Readonly<Record<string, string>> = {};
  await expect
    .poll(
      async () => {
        tree = await readActiveProjectTree(backend);
        return (
          tree['/browser-host-proof.txt'] === 'created by the browser agent host\n' &&
          settledTurns(tree).length >= minimumPublications
        );
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  return tree;
};

/** A default ("Locally") turn publishes without ever materializing a checkout tree. */
const waitForLocalPublishedTree = async (
  backend: ActiveBackend,
  minimumPublications = 1,
): Promise<Readonly<Record<string, string>>> => {
  const tree = await waitForPublishedTree(backend, minimumPublications);
  expect(await readActiveCheckoutTree(backend)).toEqual({});
  return tree;
};

type LogEvent = {
  readonly type: string;
  readonly runId?: string;
  readonly state?: string;
  readonly storageDurability?: string;
  /** `turn.finalized` only: the revision the settlement recorded, and its paths. */
  readonly revisionId?: string;
  readonly changedPaths?: readonly string[];
  readonly detail?: { readonly message?: string; readonly code?: string; readonly status?: number };
};

const eventLog = (tree: Readonly<Record<string, string>>): readonly LogEvent[] => {
  const logPath = Object.keys(tree).find((path) => /^\/\.tau\/chats\/[^/]+\/events\.jsonl$/u.test(path));
  expect(logPath).toBeDefined();
  return tree[logPath!]!.trim()
    .split('\n')
    .map((line) => JSON.parse(line) as LogEvent);
};

/** The durable reason left by the browser Worker that died with its document. */
const durableFailureReason = async (): Promise<string | undefined> => {
  const events = eventLog(await readActiveProjectTree('home'));
  const last = events.findLast((event) => event.type === 'run.lifecycle');
  return last?.state === 'failed' ? last.detail?.message : undefined;
};

/** A dead browser Worker fails its run and settles its first placed attempt exactly once. */
const waitForAbandonedSettlement = async (backend: ActiveBackend): Promise<LogEvent> => {
  await expect
    .poll(
      async () => {
        const events = eventLog(await readActiveProjectTree(backend));
        return {
          failures: events.filter(
            (event) =>
              event.type === 'run.lifecycle' && event.state === 'failed' && event.detail?.code === 'RUN_ABANDONED',
          ).length,
          settlements: events.filter((event) => settlementTypes.has(event.type)).length,
        };
      },
      { timeout: 120_000 },
    )
    .toEqual({ failures: 1, settlements: 1 });
  const events = eventLog(await readActiveProjectTree(backend));
  const admitted = events.filter((event) => event.type === 'run.lifecycle' && event.state === 'admitted');
  const failed = events.filter(
    (event) => event.type === 'run.lifecycle' && event.state === 'failed' && event.detail?.code === 'RUN_ABANDONED',
  );
  const settlements = events.filter((event) => settlementTypes.has(event.type));
  expect(admitted).toHaveLength(1);
  expect(failed).toHaveLength(1);
  expect(settlements).toHaveLength(1);
  expect(admitted[0]?.runId).toBe(failed[0]?.runId);
  expect(settlements[0]?.runId).toBe(failed[0]?.runId);
  return settlements[0]!;
};

/** A resumed attempt must settle after the abandoned attempt, even if both rows are `turn.finalized`. */
const waitForResumedPublication = async (
  backend: ActiveBackend,
  abandoned: LogEvent,
): Promise<Readonly<Record<string, string>>> => {
  await waitForLocalPublishedTree(backend, abandoned.type === 'turn.finalized' ? 2 : 1);
  await expect
    .poll(async () => settlementTypesOf(await readActiveProjectTree(backend)).length, { timeout: 120_000 })
    .toBe(2);
  return readActiveProjectTree(backend);
};

/**
 * The turn was recorded authoritatively — S7's layout, not the retired one.
 *
 * The old assertion read `.tau/workspaces/publications/<id>.json` and checked
 * its `publication.status === 'updated'` against `headRevisionId`; that file
 * has no writer. What carries the same guarantee now is the settlement record
 * in the chat's durable log: a revision id (the cut was recorded and the branch
 * head moved to it) and the paths that turn changed.
 */
const assertPublication = (tree: Readonly<Record<string, string>>): void => {
  const settled = settledTurns(tree).at(-1);
  expect(settled).toBeDefined();
  expect(settled?.revisionId).toBeDefined();
  expect(settled?.changedPaths).toContain('browser-host-proof.txt');
};

const streamingFadeScript: readonly GatewayScriptTurn[] = [
  {
    reasoningChunks: ['Inspecting', ' the model.'],
    textChunks: ['The response', ' is smooth', ' and ready.'],
    gateChunks: true,
    usage: { inputTokens: 10, outputTokens: 8 },
  },
];

const readFadeStyle = async (text: string) =>
  target.evaluate((expected) => {
    const element = [...document.querySelectorAll<HTMLElement>('[data-chat-streaming-fade]')].find(
      (candidate) => candidate.textContent === expected,
    );
    if (!element) {
      return undefined;
    }
    const style = getComputedStyle(element);
    return {
      animationDelay: style.animationDelay,
      animationDuration: style.animationDuration,
      animationName: style.animationName,
      display: style.display,
      transform: style.transform,
    };
  }, text);

const sampleFade = async (text: string) =>
  target.evaluate((expected) => {
    const element = [...document.querySelectorAll<HTMLElement>('[data-chat-streaming-fade]')].find(
      (candidate) => candidate.textContent === expected,
    );
    const animation = element?.getAnimations()[0];
    if (!element || !animation) {
      return undefined;
    }
    animation.pause();
    const sampleAt = (milliseconds: number) => {
      animation.currentTime = milliseconds;
      const bounds = element.getBoundingClientRect();
      return {
        height: bounds.height,
        opacity: Number.parseFloat(getComputedStyle(element).opacity),
        width: bounds.width,
        x: bounds.x,
        y: bounds.y,
      };
    };
    const result = {
      end: sampleAt(150),
      middle: sampleAt(75),
      start: sampleAt(0),
      wrapperCount: document.querySelectorAll('[data-chat-streaming-fade]').length,
    };
    animation.currentTime = 75;
    element.style.opacity = String(result.middle.opacity);
    animation.cancel();
    return result;
  }, text);

// Playwright WebKit buffers the intercepted open SSE response until it closes,
// so the first gated delta never reaches Tau. Chromium and Firefox exercise the
// real open-stream path; WebKit remains covered by the shared renderer/CSS.
const streamingFadeTest = server.browser === 'webkit' ? test.skip : test;

const activityUxScript: readonly GatewayScriptTurn[] = [
  {
    reasoningBlocks: [
      '**Confirming test completion and readiness**',
      'The source is intact, so I will verify the current model before reporting the result.',
    ],
    gateChunks: true,
    toolCalls: [{ name: 'read_file', args: { targetFile: 'public/models/honeycomb.js' } }],
    usage: { inputTokens: 12, outputTokens: 18 },
  },
  {
    text: 'The model is ready.',
    usage: { inputTokens: 18, outputTokens: 6 },
  },
];

/*
 * The reasoning disclosure, as the product renders it today: one trigger
 * `Button` named by the thought and one `role='region'` body named
 * `<label> details` (`chat-message-reasoning.tsx`). The label is `Thinking`
 * while the last block is still streaming; once it has ended it is the title
 * the thought wrote for itself (`reasoningTitle`), else `Thought briefly` /
 * `Thought for N seconds`. While it is the live line, a titled thought is named
 * by that title too, so the locators admit every spelling.
 */
const thoughtTitle = 'Confirming test completion and readiness';
const reasoningTrigger = selectors.getByRole('button', {
  name: new RegExp(`^(?:Thinking|${thoughtTitle}|Thought (?:briefly|for \\d+ seconds?))$`, 'u'),
});
const reasoningBody = selectors.getByRole('region', {
  name: new RegExp(`^(?:Thinking|${thoughtTitle}|Thought (?:briefly|for \\d+ seconds?)) details$`, 'u'),
});
/* A streaming thought rests closed until the reader opens it (#2816: only the reader opens a transcript disclosure),
 * so its live text is read through this line. As the live turn's trailing group its line is the live line, named by
 * the title the thought wrote for itself when it has one (`reasoningTitle`, as Claude does), else `Thinking`; its elapsed time is a timer, which
 * never contributes to the button's name. */
const liveReasoningTrigger = selectors.getByRole('button', {
  name: new RegExp(`^(?:Thinking|${thoughtTitle})$`, 'u'),
});

/** Wait for the streaming thought's closed line, then open it as a reader does. */
const openLiveReasoning = async (): Promise<void> => {
  await target.expectVisible(liveReasoningTrigger, 120_000);
  await target.expectCount(reasoningBody, 0);
  await target.click(liveReasoningTrigger);
  await target.expectAttribute(liveReasoningTrigger, 'aria-expanded', 'true');
};

/* Its own top-level block, so a shadow row can select it with Vitest's `-t` (testing policy § 16.6). */
describe('live reasoning and activity', () => {
  streamingFadeTest('presents sequential reasoning and semantic activity through completion and reload', async () => {
    await prepareBrowserHost('indexeddb', activityUxScript);
    await target.type(composer, 'Inspect the current model.');
    await target.click(selectors.getByCss('button:has(svg.lucide-arrow-up)').last());

    /* Opening a line while the turn runs keeps the turn unfolded until the next request (#2860), so the settled
     * group below stays in view until the reload. */
    await openLiveReasoning();
    /* The line names the thought by the same title, so the body's copy is the later one in the page. */
    const firstReasoning = selectors.getByText(thoughtTitle, { exact: true }).last();
    await target.expectVisible(firstReasoning, 30_000);
    expect(
      await target.evaluateLocator(firstReasoning, (element) => {
        const style = getComputedStyle(element);
        return { fontStyle: style.fontStyle, fontWeight: style.fontWeight };
      }),
    ).toEqual({ fontStyle: 'italic', fontWeight: '400' });
    /* Both reasoning blocks share one disclosure: one trigger `Button` named by
     * the thought, one `region` body named `<label> details`. The retired
     * `role='group'` named `Collapse thought` went with the second toggle
     * (`df777801e`); `chat-message-reasoning.tsx:78-101` is the whole surface. */
    await target.expectCount(reasoningBody, 1);

    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(
      selectors.getByText('The source is intact, so I will verify the current model before reporting the result.', {
        exact: true,
      }),
      30_000,
    );
    await target.expectCount(reasoningBody, 1);

    await target.click(reasoningTrigger);
    await target.expectCount(reasoningBody, 0);
    await target.expectFocused(reasoningTrigger, 30_000);

    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(selectors.getByText('The model is ready.', { exact: true }), 120_000);
    /* Exact: once the turn folds, its `Worked for … · read files` line also holds these words. */
    const activityTrigger = selectors.getByRole('button', { name: 'Read files', exact: true });
    await target.expectVisible(activityTrigger, 60_000);
    /* A thought beside a tool call is a row of that call's activity group
     * (`groupAssistantParts`, `f09daf114`), and a settled group collapses and
     * unmounts its rows: the thought is reachable only through `Read files`. */
    await target.expectCount(reasoningBody, 0);
    await target.click(activityTrigger);
    await target.expectVisible(selectors.getByText(/Read honeycomb\.js/u), 30_000);
    /* A settled thought behind a message that has content stays collapsed. */
    await target.expectCount(reasoningBody, 0);

    /* Settled, the thought reads the title it wrote for itself. */
    const thoughtTrigger = selectors.getByRole('button', { name: thoughtTitle, exact: true });
    await target.expectVisible(thoughtTrigger, 30_000);
    await target.click(thoughtTrigger);
    await target.expectVisible(reasoningBody, 30_000);
    await target.press(thoughtTrigger, 'Enter');
    await target.expectCount(reasoningBody, 0);
    await target.press(thoughtTrigger, 'Space');
    await target.expectVisible(reasoningBody, 30_000);

    await target.setViewport({ width: 430, height: 820 });
    /* A phone opens a project on the model (`mobileActiveTab: 'viewer'`, 4ea155f0b), and opening the desktop chat lane
     * does not choose the phone's surface, so the narrow tree reaches the transcript through its Chat destination. */
    await target.click(
      selectors.getByRole('navigation', { name: 'Workbench' }).getByRole('button', { name: 'Chat', exact: true }),
    );
    const alignment = await target.evaluateLocator(activityTrigger, (element) => {
      const icon = element.querySelector('svg');
      const label = element.querySelector('span');
      if (!icon || !label) {
        return undefined;
      }
      const iconBounds = icon.getBoundingClientRect();
      const labelBounds = label.getBoundingClientRect();
      return {
        centerDelta: Math.abs(iconBounds.y + iconBounds.height / 2 - (labelBounds.y + labelBounds.height / 2)),
        usesExactToken: icon.classList.contains('size-3.5'),
      };
    });
    expect(alignment?.usesExactToken).toBe(true);
    expect(alignment?.centerDelta).toBeLessThanOrEqual(1);

    /* The narrow viewport mounts the mobile chat tree (`chat-interface.tsx`), so both disclosures start over. */
    await target.click(activityTrigger);
    await target.expectVisible(selectors.getByText(/Read honeycomb\.js/u), 30_000);
    await target.click(thoughtTrigger);
    await target.expectVisible(reasoningBody, 30_000);
    await target.screenshot(selectors.getByCss('body'), 'agent-activity-exact-light-narrow.png');
    await target.emulateColorScheme('dark');
    await target.screenshot(selectors.getByCss('body'), 'agent-activity-exact-dark-narrow.png');

    await target.reload();
    await ensureChatOpen();
    await target.expectVisible(selectors.getByText('The model is ready.', { exact: true }), 60_000);
    /* The reloaded transcript is the durable log's: its thought is still there, inside its group. A reload rests the
     * finished turn folded behind its `Worked …` line (#2860), with the group in its working narrative. */
    const workedFold = selectors.getByRole('button', { name: /^Worked\b/u });
    await target.expectVisible(workedFold, 60_000);
    await target.click(workedFold);
    await target.expectAttribute(workedFold, 'aria-expanded', 'true');
    await target.expectVisible(activityTrigger, 60_000);
    await target.click(activityTrigger);
    await target.expectVisible(thoughtTrigger, 60_000);
  });

  streamingFadeTest('fades live reasoning and prose chunks without retaining wrappers', async () => {
    await prepareBrowserHost('indexeddb', streamingFadeScript);
    await target.type(composer, 'Show the streaming fade.');
    await target.click(selectors.getByCss('button:has(svg.lucide-arrow-up)').last());

    /* The open body mounts on the chunk already there, so that chunk is not an arrival and carries no fade. */
    await openLiveReasoning();
    await target.expectVisible(selectors.getByText('Inspecting', { exact: true }), 30_000);
    expect(await readFadeStyle('Inspecting')).toBeUndefined();

    await target.releaseAgentHostGatewayFixture();
    await expect
      .poll(async () => readFadeStyle(' the model.'), { timeout: 30_000 })
      .toMatchObject({
        animationDelay: '0s',
        animationDuration: '0.15s',
        animationName: 'chat-streaming-fade',
        display: 'inline',
        transform: 'none',
      });
    const fadeSample = await sampleFade(' the model.');
    expect(fadeSample?.start.opacity).toBe(0);
    expect(fadeSample?.middle.opacity).toBeGreaterThan(0);
    expect(fadeSample?.middle.opacity).toBeLessThan(1);
    expect(fadeSample?.end.opacity).toBe(1);
    expect(fadeSample?.start).toMatchObject({
      height: fadeSample?.middle.height,
      width: fadeSample?.middle.width,
      x: fadeSample?.middle.x,
      y: fadeSample?.middle.y,
    });
    expect(fadeSample?.end).toMatchObject({
      height: fadeSample?.middle.height,
      width: fadeSample?.middle.width,
      x: fadeSample?.middle.x,
      y: fadeSample?.middle.y,
    });
    expect(fadeSample?.wrapperCount).toBe(1);
    await target.screenshot(selectors.getByCss('body'), 'chat-streaming-fade-reasoning-midpoint.png');

    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(selectors.getByText('The response', { exact: true }), 30_000);
    expect(await readFadeStyle('The response')).toBeUndefined();

    await target.releaseAgentHostGatewayFixture();
    await expect
      .poll(async () => readFadeStyle(' is smooth'), { timeout: 30_000 })
      .toMatchObject({
        animationDelay: '0s',
        animationDuration: '0.15s',
        animationName: 'chat-streaming-fade',
        display: 'inline',
        transform: 'none',
      });
    const proseFadeSample = await sampleFade(' is smooth');
    expect(proseFadeSample?.start.opacity).toBe(0);
    expect(proseFadeSample?.middle.opacity).toBeGreaterThan(0);
    expect(proseFadeSample?.middle.opacity).toBeLessThan(1);
    expect(proseFadeSample?.end.opacity).toBe(1);
    expect(proseFadeSample?.wrapperCount).toBe(1);
    await target.screenshot(selectors.getByCss('body'), 'chat-streaming-fade-prose-midpoint.png');

    await target.emulateReducedMotion('reduce');
    await target.releaseAgentHostGatewayFixture();
    await expect
      .poll(async () => readFadeStyle(' and ready.'), { timeout: 30_000 })
      .toMatchObject({
        animationDelay: '0s',
        animationName: 'chat-streaming-fade',
        display: 'inline',
        transform: 'none',
      });
    const reducedMotionStyle = await readFadeStyle(' and ready.');
    expect(Number.parseFloat(reducedMotionStyle?.animationDuration ?? '1')).toBeLessThanOrEqual(0.00001);

    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(selectors.getByText('The response is smooth and ready.', { exact: true }), 30_000);
    await expect
      .poll(async () => target.evaluate(() => document.querySelectorAll('[data-chat-streaming-fade]').length), {
        timeout: 30_000,
      })
      .toBe(0);
  });
});

describe.each([
  { backend: 'opfs', durability: 'exclusive-append' },
  { backend: 'indexeddb', durability: 'transactional-rewrite' },
  { backend: 'webaccess', durability: 'stream-append' },
] as const)('$backend browser agent host', ({ backend, durability }) => {
  // The webaccess fixture needs a structured-cloneable OPFS handle accepted as a
  // workspace; only Chromium ships the full File System Access surface.
  const runs = backend === 'webaccess' && server.browser !== 'chromium' ? test.skip : test;

  runs('streams incrementally, publishes an authoritative revision, and reloads the transcript', async ({ skip }) => {
    await prepareBrowserHost(backend);
    await requireOpfsSession(skip, backend);
    await submitAndWaitForPartial();
    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(selectors.getByText(finalText, { exact: true }), 120_000);

    const tree = await waitForLocalPublishedTree(backend);
    const events = eventLog(tree);
    expect(events.map(({ type }) => type)).toContain('turn.history-projection-committed');
    expect(events.map(({ type }) => type)).toContain('message.appended');
    expect(events.filter(({ type }) => type === 'run.lifecycle').map(({ state }) => state)).toEqual([
      'admitted',
      'running',
      'completed',
    ]);
    expect(
      events.find((event) => event.type === 'run.lifecycle' && event.state === 'admitted')?.storageDurability,
    ).toBe(durability);
    assertPublication(tree);

    await target.reload();
    await ensureChatOpen();
    await target.expectVisible(selectors.getByText(finalText, { exact: true }), 60_000);
    /* Since #2860 a finished turn rests folded behind its "Worked …" line, and
     * the reply's partial text before its tool call is that turn's working
     * narrative, unmounted until the reader opens it. A reload rests it folded. */
    const workedFold = selectors.getByRole('button', { name: /^Worked\b/u }).last();
    await target.expectVisible(workedFold, 60_000);
    await target.click(workedFold);
    await target.expectAttribute(workedFold, 'aria-expanded', 'true');
    const narrative = selectors.getByRole('region', { name: 'Working narrative', exact: true }).last();
    await target.expectVisible(narrative.getByText(partialText, { exact: true }), 60_000);
  });

  runs('records an orphan after reload and resumes only on the person’s gesture', async ({ skip }) => {
    await prepareBrowserHost(backend);
    await requireOpfsSession(skip, backend);
    await submitAndWaitForPartial();
    await target.reload();
    await ensureChatOpen();
    const abandoned = await waitForAbandonedSettlement(backend);
    expect(await readGatewayRequestCount()).toBe(1);
    await target.expectVisible(continueAction, 60_000);
    await target.click(continueAction);
    await expect.poll(readGatewayRequestCount, { timeout: 120_000 }).toBe(2);
    await expect.poll(parkedGatewayCount, { timeout: 120_000 }).toBe(2);
    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(selectors.getByText(finalText, { exact: true }), 120_000);
    const tree = await waitForResumedPublication(backend, abandoned);
    assertPublication(tree);
    expect(settlementTypesOf(tree)).toEqual([abandoned.type, 'turn.finalized']);
    expect(eventLog(tree).filter((event) => event.type === 'run.lifecycle' && event.state === 'admitted')).toHaveLength(
      1,
    );
    expect(new Set(eventLog(tree).map((event) => event.runId)).size).toBe(1);
  });

  /* The host has already written the terminal row before the page reloads. Reattaching
   * reads that same durable answer; it does not create a second page-owned settlement. */
  runs('keeps one host settlement and no new provider ask after reloading a completed run', async ({ skip }) => {
    await prepareBrowserHost(backend);
    await requireOpfsSession(skip, backend);
    await submitAndWaitForPartial();
    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(selectors.getByText(finalText, { exact: true }), 120_000);

    const before = await waitForLocalPublishedTree(backend);
    const settlement = settledTurns(before);
    expect(settlement).toHaveLength(1);
    assertPublication(before);
    const requests = await readGatewayRequestCount();

    await target.reload();
    await ensureChatOpen();
    await target.expectVisible(selectors.getByText(finalText, { exact: true }), 60_000);

    const after = await readActiveProjectTree(backend);
    expect(settlementTypesOf(after)).toEqual(['turn.finalized']);
    expect(settledTurns(after)).toEqual(settlement);
    expect(await readGatewayRequestCount()).toBe(requests);
  });

  /*
   * The rewind, through the affordance that still exists.
   *
   * This row used to click `button:has(svg.lucide-refresh-cw)` and then pick a
   * model from the retry menu. Both went with the per-message retry verb
   * (`be3d0eb6e`, ruled deliberate), so the model-switch-on-retry contract has
   * no owner and is dropped with them (ruling E4). What survives is the edit:
   * `chat-message.tsx:828-831` makes a user bubble a `role='button'` named by
   * its own text, clicking it swaps in an edit composer (`:795-816`), and its
   * submit calls `cadChat.edit`, which is a rewinding trigger — so the host
   * appends `history.rewound` (`tau-agent-host.ts:2149-2162`) and runs the turn
   * again.
   */
  runs('rewinds a durable history through an edit and publishes the fresh workspace', async ({ skip }) => {
    await prepareBrowserHost(backend);
    await requireOpfsSession(skip, backend);
    await submitAndWaitForPartial();
    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(selectors.getByText(finalText, { exact: true }), 120_000);
    await waitForLocalPublishedTree(backend);

    await target.click(selectors.getByRole('button', { name: /Create the browser-host proof file/u }).first());
    const editComposer = selectors.getByCss(editComposerSelector).first();
    await target.expectVisible(editComposer, 30_000);
    await target.type(editComposer, ' Again.');
    await target.press(editComposer, 'Enter');

    /* The edited text is a turn the script walk has not seen, so it replays the
     * default script from its start: the gated tool turn, then the closing one
     * (`agent-host-gateway-script.ts` `createGatewayScriptWalk`). */
    await expect.poll(readGatewayRequestCount, { timeout: 120_000 }).toBe(3);
    await target.releaseAgentHostGatewayFixture();
    await expect.poll(readGatewayRequestCount, { timeout: 120_000 }).toBe(4);

    const tree = await waitForLocalPublishedTree(backend, 2);
    const events = eventLog(tree);
    expect(events.map(({ type }) => type)).toContain('history.rewound');
    expect(events.filter((event) => event.type === 'run.lifecycle' && event.state === 'completed')).toHaveLength(2);
  });
});

/**
 * The storage ladder, asserted on the rung this browser session actually reaches.
 *
 * A session with an origin-private filesystem pins Home to OPFS and admits with
 * `exclusive-append`; a session without one degrades to the IndexedDB provider
 * log and admits with `transactional-rewrite` — and must still run the browser
 * host end to end. Without this, the three OPFS verticals polled an empty tree
 * for 60-120 s each on WebKit, which read as "the durable host is broken on
 * Safari" rather than "this Playwright session has no OPFS".
 */
describe('storage ladder', () => {
  test('runs the durable host on the storage class this browser session can provide', async ({ annotate }) => {
    await prepareBrowserHost('home');
    const failure = await opfsSessionFailure();
    // The one line that says which rung this run is proving, and why.
    await annotate(`navigator.storage.getDirectory(): ${failure ?? 'resolved'}`);
    const expected =
      failure === undefined
        ? { pin: 'opfs', durability: 'exclusive-append' }
        : { pin: 'indexeddb', durability: 'transactional-rewrite' };
    const state = await readProjectStorageState();
    expect(state.pin).toBe(expected.pin);

    await submitAndWaitForPartial();
    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(selectors.getByText(finalText, { exact: true }), 120_000);

    const events = eventLog(await waitForLocalPublishedTree('home'));
    expect(
      events.find((event) => event.type === 'run.lifecycle' && event.state === 'admitted')?.storageDurability,
    ).toBe(expected.durability);
  });
});

/**
 * The lease the seeded chat's turn holds while it runs (S7).
 *
 * The retired `.tau/workspaces/claims/<id>.json` is written by nothing. Its
 * successor is the turn's lease at `.tau/runs/<runId>.json` — taken before the
 * turn is allowed to run and retired once it settles — so polling this to
 * `undefined` asserts what the claim assertion asserted: the seeded turn
 * finished and left nothing held.
 *
 * The record is a `TurnLease` (`packages/revisions/src/revision-effects.ts:201-212`,
 * written at `:2242-2251`). It has no `mode` and no `admitted`: those were the
 * retired claim's fields, and a lease exists only because the turn *was*
 * admitted, so its presence is the admission.
 */
type SeededLease = Readonly<{
  runId: string;
  turnId: string;
  chatId: string;
  checkoutId: string;
  attempt: number;
  startedAt: number;
  holder?: string;
}>;

const seededLease = async (): Promise<SeededLease | undefined> => {
  const tree = await readActiveProjectTree('home');
  const lease = Object.entries(tree).find(([path]) => /^\/\.tau\/runs\/[^/]+\.json$/u.test(path));
  return lease === undefined ? undefined : (JSON.parse(lease[1]) as SeededLease);
};

describe('seeded first turn', () => {
  test('starts the seeded turn once across a page reload', async () => {
    // "New project → first prompt" seeds one durable startup intent. The host
    // accepts it once and the revisions root writes its attempt lease before
    // execution. A reload must not silently admit it again.
    await target.installAgentHostGatewayFixture();
    await target.setViewport({ width: 1440, height: 900 });
    await target.navigate(`${seedRoute}?prompt=${encodeURIComponent(seedPrompt)}`);
    await target.expectUrl(/\/w\/[^/]+\/[^/]+/u, 60_000);
    await ensureChatOpen();
    // No submit: the seeded turn dispatches itself.
    // The lease is the host-placed attempt's evidence, not a page claim.
    await expect.poll(seededLease, { timeout: 60_000, interval: 250 }).toMatchObject({
      chatId: expect.any(String) as unknown,
      checkoutId: expect.any(String) as unknown,
      turnId: expect.any(String) as unknown,
      attempt: 1,
      holder: expect.any(String) as unknown,
    });
    // A lease alone proves no provider call; the seeded intent must reach the gateway.
    await expect.poll(readGatewayRequestCount, { timeout: 60_000 }).toBe(1);
    // The sender's run id (`run_` and 21 letters or digits) is the durable run id for this attempt.
    await expect.poll(seededLease, { timeout: 60_000, interval: 250 }).toMatchObject({
      runId: expect.stringMatching(/^run_[0-9A-Za-z]{21}$/u) as unknown,
    });
    await target.expectVisible(selectors.getByText(partialText, { exact: true }), 120_000);
    await target.reload();
    await ensureChatOpen();
    const abandoned = await waitForAbandonedSettlement('home');
    expect(await readGatewayRequestCount()).toBe(1);
    await target.expectVisible(continueAction, 60_000);
    await target.click(continueAction);
    await expect.poll(readGatewayRequestCount, { timeout: 120_000 }).toBe(2);
    await expect.poll(parkedGatewayCount, { timeout: 120_000 }).toBe(2);
    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(selectors.getByText(finalText, { exact: true }), 120_000);

    const tree = await waitForResumedPublication('home', abandoned);
    expect(tree['/browser-host-proof.txt']).toBe('created by the browser agent host\n');
    assertPublication(tree);
    expect(
      eventLog(tree)
        .filter(({ type }) => type === 'run.lifecycle')
        .map(({ state }) => state),
    ).toEqual(['admitted', 'running', 'failed', 'running', 'completed']);
    // The new attempt retires the lease; the page's remount did not admit again.
    await expect.poll(seededLease, { timeout: 60_000, interval: 250 }).toBeUndefined();
    expect(settlementTypesOf(tree)).toEqual([abandoned.type, 'turn.finalized']);
    expect(eventLog(tree).filter((event) => event.type === 'run.lifecycle' && event.state === 'admitted')).toHaveLength(
      1,
    );
  });
});

describe('a second page of a running chat', () => {
  /*
   * Chat reconnect charter G1 and W3 (D7): the second page's worker does not hold the chat, so it relays the holder's
   * frames and asks the holder for its tail. Before W3 a page opened while the step was parked mid-block showed none of
   * the block until the step's rows were durable.
   */
  test("shows the parked step's text on a page opened while the step is parked inside it", async () => {
    await prepareBrowserHost('home');
    await submitAndWaitForPartial();
    const url = new URL(await target.currentUrl());
    await target.openSecondary(`${url.pathname}${url.search}`);
    try {
      try {
        await target.expectVisible(selectors.getByCss(composer), 60_000, 'secondary');
      } catch {
        await target.click(selectors.getByCss('[aria-label="Toggle Chat lane"]'), undefined, 'secondary');
        await target.expectVisible(selectors.getByCss(composer), 60_000, 'secondary');
      }
      /* The durable user message shows the second page reads this chat. */
      await target.expectVisible(selectors.getByText(seedPrompt, { exact: true }).first(), 60_000, 'secondary');
      await target.expectVisible(selectors.getByText(partialText, { exact: true }).first(), 30_000, 'secondary');
      /* Still parked: neither page shows the step's final text yet. */
      expect(await target.isVisible(selectors.getByText(finalText, { exact: true }))).toBe(false);
      expect(await target.isVisible(selectors.getByText(finalText, { exact: true }).first(), 'secondary')).toBe(false);

      await target.releaseAgentHostGatewayFixture();
      await target.expectVisible(selectors.getByText(finalText, { exact: true }), 120_000);
      await target.expectVisible(selectors.getByText(finalText, { exact: true }).first(), 60_000, 'secondary');
    } finally {
      await target.closeSecondary();
    }
  });
});

/**
 * A browser Worker dies with its document. Reattachment observes its orphan
 * from the durable log, records its failure, and never silently spends another
 * provider ask. A later Resume is a separate person-owned gesture.
 */
describe('durable log reattach after a reload', () => {
  const assertNoApiRunCalls = async (): Promise<void> => {
    const apiRequests = await target.readAgentHostApiRequests();
    // `/v1/chat/projects/<id>/runs/active` is the project-wide active-run poll
    // and is not a resume; what must never appear is this chat's own run being
    // read or streamed from the API.
    expect(apiRequests.filter((path) => /^\/v1\/chat\/(?!projects\/)[^/]+\/runs\//u.test(path))).toEqual([]);
  };

  test('should keep one host-written abandoned settlement across reloads before the person continues', async () => {
    await prepareBrowserHost('home');
    // The run is durably admitted and parked at the gateway gate; reloading here
    // kills its worker mid-run, leaving a non-terminal log behind.
    await submitAndWaitForPartial();
    await target.reload();
    await ensureChatOpen();

    // The host records the orphan's failed lifecycle and one settlement, and
    // does not ask the provider again without the person's continuation.
    await expect
      .poll(durableFailureReason, { timeout: 120_000 })
      .toBe('The host executing this run is gone. Resume the turn to continue it.');
    const firstSettlement = await waitForAbandonedSettlement('home');
    expect(await readGatewayRequestCount()).toBe(1);
    await assertNoApiRunCalls();
    const abandoned = eventLog(await readActiveProjectTree('home')).filter((event) => settlementTypes.has(event.type));
    expect(abandoned).toHaveLength(1);

    // Reopening a terminal log may refresh the view, but may not settle the
    // dead document's turn a second time or re-ask the provider.
    await target.reload();
    await ensureChatOpen();
    await target.expectVisible(continueAction, 60_000);
    expect(eventLog(await readActiveProjectTree('home')).filter((event) => settlementTypes.has(event.type))).toEqual(
      abandoned,
    );
    expect(await readGatewayRequestCount()).toBe(1);

    /* The person's gesture is what spends. `RUN_ABANDONED` presents a resumable
     * card, and Resume opens a second attempt of the same durable run. */
    await target.expectVisible(continueAction, 60_000);
    await target.click(continueAction);
    /* The document that died left *its* request parked at the stream gate, and
     * the fixture outlives the page. Waiting for a gate answered that stale one
     * the instant it was asked, and the release below then took it (newest
     * first) instead of the continuation's, which parked forever. The
     * continuation is this turn's second ask, so wait for the ask before
     * waiting for its gate. */
    await expect.poll(readGatewayRequestCount, { timeout: 120_000 }).toBe(2);
    await expect.poll(parkedGatewayCount, { timeout: 120_000 }).toBe(2);
    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(selectors.getByText(finalText, { exact: true }), 120_000);

    const tree = await waitForResumedPublication('home', firstSettlement);
    assertPublication(tree);
    expect(settlementTypesOf(tree)).toEqual([abandoned[0]?.type, 'turn.finalized']);
    expect(settledTurns(tree).at(-1)?.runId).toBe(abandoned[0]?.runId);
    expect(eventLog(tree).filter((event) => event.type === 'run.lifecycle' && event.state === 'admitted')).toHaveLength(
      1,
    );
    await expect.poll(seededLease, { timeout: 60_000, interval: 250 }).toBeUndefined();
    await assertNoApiRunCalls();
  });

  test('shows the durable abandonment reason and accepts a new turn', async () => {
    await prepareBrowserHost('home');
    await submitAndWaitForPartial();
    await target.reload();
    await ensureChatOpen();
    await expect
      .poll(durableFailureReason, { timeout: 120_000 })
      .toBe('The host executing this run is gone. Resume the turn to continue it.');
    /* The card names the pause and promises the saved turn; the host's diagnostic sentence stays out of the copy
     * (deb4672073). */
    await target.expectVisible(selectors.getByText('Chat paused', { exact: true }), 60_000);
    await target.expectVisible(selectors.getByText('Everything up to here is saved.', { exact: true }), 60_000);
    expect(await readGatewayRequestCount()).toBe(1);
    await assertNoApiRunCalls();
    const firstSettlement = await waitForAbandonedSettlement('home');
    const abandoned = eventLog(await readActiveProjectTree('home'));
    expect(settlementTypesOf(await readActiveProjectTree('home'))).toEqual([firstSettlement.type]);
    expect(abandoned.filter((event) => event.type === 'run.lifecycle' && event.state === 'admitted')).toHaveLength(1);

    // A settled failure leaves the chat submittable again — the wedge this
    // vertical exists for was a chat that accepted no further turn. A fresh
    // send, not the card's continuation: this half is about the *next* turn.
    const previousRunId = eventLog(await readActiveProjectTree('home')).find(
      (event) => event.type === 'run.lifecycle' && event.state === 'admitted',
    )?.runId;
    const priorRequests = await readGatewayRequestCount();
    await target.type(composer, `${seedPrompt} Again.`);
    await target.click(selectors.getByCss('button:has(svg.lucide-arrow-up)').last());
    await expect.poll(readGatewayRequestCount, { timeout: 120_000 }).toBe(priorRequests + 1);
    await expect
      .poll(async () => settlementTypesOf(await readActiveProjectTree('home')), { timeout: 120_000 })
      .toEqual([firstSettlement.type, 'turn.finalized']);
    // The second run can finish before a lease poll sees it; its log rows are durable.
    await expect
      .poll(
        async () => {
          const events = eventLog(await readActiveProjectTree('home'));
          const runId = events.find(
            (event) => event.type === 'run.lifecycle' && event.state === 'admitted' && event.runId !== previousRunId,
          )?.runId;
          return runId === undefined
            ? undefined
            : {
                runId,
                states: events
                  .filter((event) => event.runId === runId && event.type === 'run.lifecycle')
                  .map((event) => event.state),
                settlements: events
                  .filter((event) => event.runId === runId && settlementTypes.has(event.type))
                  .map((event) => event.type),
              };
        },
        { timeout: 60_000 },
      )
      .toEqual({
        runId: expect.stringMatching(/^run_[0-9A-Za-z]{21}$/u) as unknown,
        states: ['admitted', 'running', 'completed'],
        settlements: ['turn.finalized'],
      });
  });
});

describe('branch revision mode', () => {
  test('materializes an isolated run tree for a chat placed on a new branch', async () => {
    await prepareBrowserHost('home');
    /* The composer offers no branch (C3): the Revisions pane makes it by name,
       and its row places this chat there. */
    await placeChatOnNewBranch('isolated-run');
    await submitAndWaitForPartial();

    await expect
      .poll(async () => Object.keys(await readActiveCheckoutTree('home')).length, { timeout: 60_000 })
      .toBeGreaterThan(0);

    await target.releaseAgentHostGatewayFixture();
    await target.expectVisible(selectors.getByText(finalText, { exact: true }), 120_000);

    /* Isolated is two facts, not one: the work is in the branch's own files and
       the branch's own revision, and the project's files never saw it. The log
       stays with the project — a chat is not a branch's. */
    let tree: Readonly<Record<string, string>> = {};
    await expect
      .poll(
        async () => {
          tree = await readActiveProjectTree('home');
          return settledTurns(tree).length;
        },
        { timeout: 60_000 },
      )
      .toBe(1);
    assertPublication(tree);
    expect(settledTurns(tree)[0]).toMatchObject({ branch: 'isolated-run' });
    expect(tree['/browser-host-proof.txt']).toBeUndefined();
    const proofs = Object.entries(await readActiveCheckoutTree('home')).filter(([path]) =>
      path.endsWith('/browser-host-proof.txt'),
    );
    expect(proofs.map(([, content]) => content)).toEqual(['created by the browser agent host\n']);
  });
});
