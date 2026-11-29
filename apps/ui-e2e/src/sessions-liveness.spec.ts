/**
 * S48(16) and S48(18) — real browser liveness and policy-close evidence (V21).
 *
 * Dedicated workers come from Playwright, not product instrumentation. The
 * basename Vite gives the project kernel entry counts. A project's editor and,
 * once a turn is admitted, its agent's runtime each run one (WP-12 step 7).
 *
 * Needs: the self-host tier `test:e2e` starts (UI only). Runs answer from the agent-host gateway stand-in
 * (`installAgentHostGatewayFixture`), as every other chat spec's do, so no row signs in or reaches a Tau API: a
 * self-host build has no credit fence (#2288).
 */

/* oxlint-disable eslint/no-await-in-loop -- projects and sidebar pages must open in browser-observed order. */

import { describe, expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { backupLine } from '#support/revision-session.js';

const seedRoute = '/__e2e/project-file-tree';
const liveProjectBudget = 8;
const projectUrlPattern = /\/w\/[^/]+\/[^/]+/u;
const projectKernelBasename = /^runtime(?:-debug)?\.worker(?:-[A-Za-z0-9_-]+)?\.(?:js|ts)$/u;
const composer = '[aria-label="Ask Tau to build anything..."]';

/** Every run parks on its one provider response. */
const concurrentRunScript = [
  {
    text: 'The liveness run is waiting at its deterministic gate.',
    gated: true,
    usage: { inputTokens: 20, outputTokens: 8 },
  },
] as const;

type WorkerFact = Awaited<ReturnType<typeof target.workers>>[number];
type WorkerSet = Readonly<{ kernels: readonly WorkerFact[] }>;

const classifyWorkers = async (): Promise<WorkerSet> => {
  const running = await target.workers();
  const matches = (worker: WorkerFact, pattern: RegExp): boolean => {
    const basename = new URL(worker.url).pathname.split('/').at(-1) ?? '';
    return pattern.test(basename);
  };
  const kernels = running.filter((worker) => matches(worker, projectKernelBasename));
  return { kernels };
};

/** The project kernels the agent-host worker started: its agent runtimes (WP-12 step 7). Install the probe first. */
const agentRuntimes = async (): Promise<readonly WorkerFact[]> => {
  const nested = await target.agentHostNestedWorkers(false);
  return nested.filter((worker) => {
    const basename = new URL(worker.url).pathname.split('/').at(-1) ?? '';
    return projectKernelBasename.test(basename);
  });
};

/** Whether `worker` is one of `set`, by its stable instance identity. */
const isAmong = (worker: WorkerFact, set: readonly WorkerFact[]): boolean =>
  set.some(({ identity }) => identity === worker.identity);

const waitForKernelCount = async (count: number): Promise<WorkerSet> => {
  await expect
    .poll(
      async () => {
        const workers = await classifyWorkers();
        return workers.kernels.length;
      },
      { timeout: 120_000 },
    )
    .toBe(count);
  return classifyWorkers();
};

const currentPath = async (): Promise<string> => {
  const url = await target.currentUrl();
  return new URL(url).pathname;
};

const seedProject = async (): Promise<string> => {
  await target.navigate(seedRoute);
  await target.expectUrl(projectUrlPattern, 180_000);
  /* URL arrival alone used to pass even when the sole slug resolver rendered
   * Project Not Found. This surface requires the project revision client, so
   * it proves that creation has reached a resolved project route. */
  await target.expectVisible(selectors.getByRole('button', { name: /^Open History\./u }), 120_000);
  return target.currentUrl();
};

/** Page the sidebar until it has no next page, waiting on the list itself. */
const expandSidebar = async (): Promise<void> => {
  for (let page = 0; page < 8; page += 1) {
    const result = await target.evaluate(() => {
      const button = [...document.querySelectorAll('button')].find(
        (entry) => entry.textContent.trim() === 'Show more projects',
      );
      const before = document.querySelectorAll('a[href^="/w/"]').length;
      button?.click();
      return { clicked: Boolean(button), before };
    });
    if (!result.clicked) {
      return;
    }
    await expect
      .poll(
        async () =>
          target.evaluate(
            (before) =>
              document.querySelectorAll('a[href^="/w/"]').length > before ||
              ![...document.querySelectorAll('button')].some(
                (entry) => entry.textContent.trim() === 'Show more projects',
              ),
            result.before,
          ),
        { timeout: 60_000 },
      )
      .toBe(true);
  }
};

const openFromSidebar = async (path: string): Promise<void> => {
  const listed = async (): Promise<boolean> =>
    target.evaluate((href) => Boolean(document.querySelector(`a[href="${href}"]`)), path);
  await expect
    .poll(
      async () => {
        if (await listed()) {
          return true;
        }
        await expandSidebar();
        return listed();
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  await target.evaluate((href) => {
    document.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)?.click();
  }, path);
  await expect.poll(currentPath, { timeout: 120_000 }).toBe(path);
};

/* The row's sentence for a live project with nothing running (sidebar v2 D12); a
 * run that finished while its chat was not in view adds its rollup. */
const liveAndIdle = /^Live(?: · \d+ chats? finished while you were away)?$/u;

const projectRowDescription = async (path: string): Promise<string> =>
  target.evaluate((href) => {
    const link = document.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
    return (link?.getAttribute('aria-describedby') ?? '')
      .split(/\s+/u)
      .map((id) => document.querySelector<HTMLElement>(`#${id}`)?.textContent ?? '')
      .join(' ');
  }, path);

/** Wait until the real Backup and project-row surfaces say this fresh project is closable. */
const waitForCurrentProjectToSettle = async (path: string): Promise<void> => {
  /* The viewer header's revision action opens the Revisions panel whether or
   * not the restored workbench layout already carries its tab (a reopened
   * project restores its own layout; the panel title also gains a marker). The
   * action renders once the revision projection has arrived, which a reopened
   * project delivers well after its route settles. */
  const openRevisions = selectors.getByRole('button', {
    name: /^Open History\./u,
  });
  await target.expectVisible(openRevisions, 120_000);
  await target.click(openRevisions);
  /* No remote: the pane's Backup line reads *This device only* (C2, C4, dbee175fd2), and with no remote nothing is
   * being checked against one. */
  await target.expectContainingText(backupLine(), 'This device only', 60_000);
  await target.expectHidden(selectors.getByText('Checking for changes…', { exact: true }), 120_000);
  /* A seeded project has unsaved edits until a revision records its files
   * (I24: a dirty checkout is never policy-closable), so save one the way a
   * person does — `Mod+S` is the checkout's own save cut. The Revisions pane
   * owns that fact; the sidebar no longer repeats it (sidebar v2 D4). */
  if (await target.isVisible(selectors.getByText(/^(Nothing saved yet|Unsaved changes)/u))) {
    const saveShortcut = await target.evaluate(() => {
      const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform;
      return /mac/i.test(platform ?? navigator.userAgent) ? 'Meta+s' : 'Control+s';
    });
    await target.keyboardPress(saveShortcut);
  }
  await target.expectVisible(selectors.getByText('Saved on this device', { exact: true }), 120_000);
  await expect.poll(async () => projectRowDescription(path), { timeout: 120_000 }).toMatch(liveAndIdle);
};

const rowHasBudgetReason = async (path: string): Promise<boolean> =>
  (await projectRowDescription(path)) === 'Closed · memory budget · reopen any time';

/* Row actions show on hover or focus (sidebar v2 D7), so reach them the way a
 * pointer does before opening the menu. */
const openProjectMenu = async (path: string): Promise<void> => {
  await expandSidebar();
  await target.hover(selectors.getByCss(`a[href="${path}"]`));
  const moreId = await target.evaluate((href) => {
    const trigger = document
      .querySelector<HTMLAnchorElement>(`a[href="${href}"]`)
      ?.closest<HTMLElement>('[data-slot="project-trigger"]');
    const more = [...(trigger?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((button) =>
      button.ariaLabel?.startsWith('More actions for '),
    );
    return more?.id;
  }, path);
  expect(moreId).toBeTypeOf('string');
  await target.click(selectors.getByCss(`#${moreId!}`));
};

const waitForGatewayRequestCount = async (count: number): Promise<void> => {
  try {
    await expect
      .poll(
        async () => {
          const requests = await target.readAgentHostGatewayRequests();
          return requests.length;
        },
        { timeout: 120_000 },
      )
      .toBe(count);
  } catch (error) {
    throw new Error(
      `Gateway request count did not reach ${String(count)}: ${JSON.stringify({
        events: await target.events(),
        liveness: await readLivenessSnapshot(),
        path: await currentPath(),
      })}`,
      { cause: error },
    );
  }
};

type LivenessSnapshot = Readonly<{
  projects: Readonly<Record<string, readonly string[]>>;
  chats: Readonly<
    Record<
      string,
      Readonly<{
        projectId?: string;
        status: string;
        phase?: string;
        machineState?: unknown;
        activeRunId?: string;
        pendingSettlement?: unknown;
      }>
    >
  >;
}>;

const readLivenessSnapshot = async (): Promise<LivenessSnapshot> =>
  target.evaluate(() => {
    const snapshot = (
      globalThis as typeof globalThis & {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- fixed debug bridge exposed by the UI.
        __TAU_CHAT_SESSION_LIVENESS__?: () => LivenessSnapshot;
      }
    ).__TAU_CHAT_SESSION_LIVENESS__;
    if (snapshot === undefined) {
      throw new Error('TAU_DEBUG chat-session liveness snapshot is unavailable.');
    }
    return snapshot();
  });

const closeRunningProject = async (path: string): Promise<void> => {
  await openProjectMenu(path);
  const close = selectors.getByRole('menuitem', { name: /^Close /u });
  await target.expectVisible(close, 30_000);
  await target.click(close);
  try {
    await target.expectVisible(selectors.getByRole('heading', { name: /^Stop 1 run and close /u }), 30_000);
  } catch (error) {
    throw new Error(
      `Running-project close confirmation did not open: ${JSON.stringify({
        liveness: await readLivenessSnapshot(),
        path,
        row: await projectRowDescription(path),
        visibleDialogs: await target.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[role="alertdialog"], [role="dialog"]')]
            .filter((element) => element.getClientRects().length > 0)
            .map((element) => element.textContent),
        ),
      })}`,
      { cause: error },
    );
  }
  await target.click(selectors.getByRole('button', { name: 'Stop and close' }));
};

/**
 * Close a project that has no run in flight, straight from its sidebar row.
 *
 * `closeRunningProject` above waits for the stop-the-agent confirmation; an
 * idle project has no such dialog and closes on the menu item itself.
 */
const closeIdleProject = async (path: string): Promise<void> => {
  await openProjectMenu(path);
  const close = selectors.getByRole('menuitem', { name: /^Close /u });
  await target.expectVisible(close, 30_000);
  await target.click(close);
};

const expectProjectBusy = async (path: string): Promise<void> => {
  await expect.poll(async () => projectRowDescription(path), { timeout: 120_000 }).toMatch(/^Live, busy/u);
};

const expectProjectIdle = async (path: string): Promise<void> => {
  try {
    await expect.poll(async () => projectRowDescription(path), { timeout: 120_000 }).toMatch(liveAndIdle);
  } catch (error) {
    throw new Error(`Project did not become idle: ${JSON.stringify(await readLivenessSnapshot())}`, {
      cause: error,
    });
  }
};

const expectProjectClosed = async (path: string): Promise<void> => {
  await expect.poll(async () => projectRowDescription(path), { timeout: 120_000 }).toMatch(/^Closed/u);
};

/** Start a real browser-host run against the already-installed gateway. */
const startAgent = async (projectMarker: string): Promise<void> => {
  /* The lane's own state, not the composer's visibility: the composer mounts after the lane opens, so reading it
   * too early toggled an open lane shut. */
  const toggle = '[aria-label="Toggle Chat lane"]';
  await target.expectVisible(selectors.getByCss(toggle), 60_000);
  const isOpen = await target.evaluate(
    (selector) => document.querySelector(selector)?.getAttribute('aria-pressed') === 'true',
    toggle,
  );
  if (!isOpen) {
    await target.click(selectors.getByCss(toggle));
  }
  await target.expectVisible(selectors.getByCss(composer), 60_000);
  await target.type(composer, `Keep ${projectMarker} live while I inspect another project.`);
  await target.click(selectors.getByCss('button:has(svg.lucide-arrow-up)').last());
  await target.expectVisible(selectors.getByCss('button:has(svg.lucide-square)').last(), 60_000);
};

describe('liveness across navigation (S48(16), V21)', () => {
  test('keeps two running projects live, settles one, and releases the other on manual Close', async () => {
    await target.setViewport({ width: 1440, height: 900 });
    const first = await seedProject();
    const second = await seedProject();
    expect(second).not.toBe(first);
    const firstPath = new URL(first).pathname;
    const secondPath = new URL(second).pathname;
    await waitForKernelCount(1);
    await openFromSidebar(firstPath);
    const kernels = await waitForKernelCount(2);

    /* Watch the workers the agent-host worker starts before any turn is admitted, so each agent runtime is counted. */
    await target.agentHostNestedWorkers(true);
    expect(await agentRuntimes()).toHaveLength(0);
    await target.installAgentHostGatewayFixture(concurrentRunScript);
    await startAgent('project-one');
    await waitForGatewayRequestCount(1);
    await expectProjectBusy(firstPath);
    await openFromSidebar(secondPath);
    await startAgent('project-two');
    await waitForGatewayRequestCount(2);
    await expectProjectBusy(secondPath);
    await expectProjectBusy(firstPath);
    /* An admitted turn starts its project's agent runtime, the second copy of the kernels the agent's tools run on, and
     * a started one stays while the tab is visible (WP-12 step 7, HP-15, #2906): each running project holds its editor
     * kernel and its agent's, and neither run replaced an editor kernel. */
    const running = await waitForKernelCount(4);
    expect(running.kernels).toEqual(expect.arrayContaining([...kernels.kernels]));
    const agentKernels = running.kernels.filter((kernel) => !isAmong(kernel, kernels.kernels));
    expect(agentKernels).toHaveLength(2);
    expect(await agentRuntimes(), 'the agent-host worker started one runtime per running project').toHaveLength(2);

    await openFromSidebar(firstPath);
    const away = await waitForKernelCount(4);
    expect(away.kernels, 'navigation away replaced a live project kernel').toEqual(running.kernels);
    await expectProjectBusy(firstPath);
    await expectProjectBusy(secondPath);
    await openFromSidebar(secondPath);
    const returned = await waitForKernelCount(4);
    expect(returned.kernels, 'navigation back replaced a live project kernel').toEqual(running.kernels);

    const gatewayRequests = await target.readAgentHostGatewayRequests();
    expect(JSON.stringify(gatewayRequests[1]), 'the released gateway request must be project two').toContain(
      'project-two',
    );
    const beforeRelease = await readLivenessSnapshot();
    expect(Object.values(beforeRelease.projects).filter((runs) => runs.length > 0)).toHaveLength(2);
    expect(
      Object.values(beforeRelease.chats).filter(({ status, phase }) => status === 'streaming' && phase === 'running'),
    ).toHaveLength(2);

    await target.releaseAgentHostGatewayFixture();
    await target.expectHidden(selectors.getByCss('button:has(svg.lucide-square)').last(), 120_000);
    await expect
      .poll(
        async () => {
          const snapshot = await readLivenessSnapshot();
          return Object.values(snapshot.chats).filter(({ status }) => status === 'ready').length;
        },
        { timeout: 120_000 },
      )
      .toBeGreaterThan(0);
    const afterRelease = await readLivenessSnapshot();
    expect(afterRelease, 'authoritative liveness facts after releasing project two').toBeDefined();
    await expectProjectIdle(secondPath);
    await expectProjectBusy(firstPath);
    await closeRunningProject(firstPath);
    await expectProjectClosed(firstPath);
    let afterClose: WorkerSet;
    try {
      afterClose = await waitForKernelCount(2);
    } catch (error) {
      throw new Error(
        `Closed project retained a kernel: ${JSON.stringify({
          liveness: await readLivenessSnapshot(),
          workers: await classifyWorkers(),
        })}`,
        { cause: error },
      );
    }
    /* The closed project's editor kernel and its agent runtime both went with it; project two keeps one of each. */
    expect(afterClose.kernels.filter((kernel) => isAmong(kernel, kernels.kernels))).toHaveLength(1);
    expect(afterClose.kernels.filter((kernel) => isAmong(kernel, agentKernels))).toHaveLength(1);
    expect(await agentRuntimes(), 'the closed project released its agent runtime').toHaveLength(1);
    await expectProjectIdle(secondPath);
  }, 900_000);
});

type BudgetResult = Readonly<{
  baseline: WorkerSet;
  samples: readonly WorkerSet[];
  victimPath: string;
}>;

const openPastTheBudget = async (): Promise<BudgetResult> => {
  await target.setViewport({ width: 1440, height: 900 });
  const paths: string[] = [];
  for (let index = 0; index <= liveProjectBudget; index += 1) {
    const url = await seedProject();
    paths.push(new URL(url).pathname);
  }

  const victim = paths.at(-1) ?? '';
  await target.navigate(victim);
  await expect.poll(currentPath, { timeout: 120_000 }).toBe(victim);
  await expandSidebar();
  await waitForCurrentProjectToSettle(victim);

  const baseline = await waitForKernelCount(1);
  const samples: WorkerSet[] = [];
  for (const [index, path] of paths.slice(0, liveProjectBudget).entries()) {
    await openFromSidebar(path);
    samples.push(await waitForKernelCount(Math.min(index + 2, liveProjectBudget)));
    await waitForCurrentProjectToSettle(path);
  }
  return { baseline, samples, victimPath: victim };
};

describe('the budget closes a project, and the row says why (S48(16), S48(18), P47)', () => {
  test('never adds more project kernels than the live-project budget', async () => {
    const result = await openPastTheBudget();
    const counts = result.samples.map(({ kernels }) => kernels.length);
    const delta = Math.max(...counts) - result.baseline.kernels.length;
    expect(delta, `project-kernel delta after each open: ${counts.join(', ')}`).toBeLessThanOrEqual(
      liveProjectBudget - 1,
    );
    expect(result.samples.at(-1)?.kernels).toHaveLength(liveProjectBudget);
  }, 1_800_000);

  test('names the memory-budget reason on the project the policy closed', async () => {
    const { victimPath } = await openPastTheBudget();
    await expandSidebar();
    await expect.poll(async () => rowHasBudgetReason(victimPath), { timeout: 60_000 }).toBe(true);
  }, 1_800_000);
});

/**
 * The blueprint's first finding, in a real browser: closing the project on
 * screen used to leave a bare page with no sidebar and no way to navigate on.
 */
describe('a closed project keeps the app shell and reopens from its notice (W2, W3, W8)', () => {
  test('closes the focused project to a notice inside the shell, and reopens from it', async () => {
    await target.setViewport({ width: 1440, height: 900 });
    const url = await seedProject();
    const path = new URL(url).pathname;
    await waitForKernelCount(1);
    await expandSidebar();
    /* No `waitForCurrentProjectToSettle` here on purpose: a user Close of an
     * idle project has no confirmation to satisfy — the only close dialog is
     * the running-agent one — so this case does not need the revisions panel. */

    await closeIdleProject(path);
    await expectProjectClosed(path);

    /* The notice, and the shell it no longer replaces. */
    await target.expectVisible(selectors.getByRole('heading', { name: 'Project closed' }), 60_000);
    await target.expectVisible(selectors.getByRole('complementary', { name: 'Application sidebar' }), 30_000);
    expect(await target.isVisible(selectors.getByRole('button', { name: 'Search' })), 'sidebar search survived').toBe(
      true,
    );
    expect(await currentPath(), 'closing must not navigate the person away').toBe(path);

    /* Its resources really went with the session. */
    await waitForKernelCount(0);

    await target.click(selectors.getByRole('button', { name: 'Reopen project' }));
    await target.expectVisible(selectors.getByRole('button', { name: /^Open History\./u }), 120_000);
    await waitForKernelCount(1);
    await expect.poll(async () => projectRowDescription(path), { timeout: 120_000 }).toMatch(liveAndIdle);
  }, 900_000);
});
