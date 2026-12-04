/* oxlint-disable no-await-in-loop -- the warm opens run one after another, as a person reloading would. */
import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { composerSelector, pdfModelName, selectModel } from '#support/chat-attachments.js';
import { renderCountBudget as budget } from '#support/render-count-budget.js';

/**
 * The render-count gate (UI state-to-render review U1; STO-25 E0, gate G7: it never loosens). From navigation start
 * to the open's first view, the page's own `tau.load.first.view` measure (the later of composer usable and canvas,
 * `projectOpenMarkPhases`), it counts React commits and component renders on a warm reopen of a project, and holds
 * their medians to `renderCountBudget` (`#support/render-count-budget.ts`), for the whole page (a coarse guard) and for
 * the focused project's subtree (`FocusedProjectView` and below, found by its `ProjectOpenStart` context provider):
 *
 * - a count over its budget by more than the tolerance fails;
 * - a count under its budget by more than the ratchet margin fails too, until the budget is lowered, so a gain is
 *   kept. Raising a budget is a one-line change that names its reason in the commit.
 *
 * The counter is the review's DevTools-hook probe, installed before any page script: on each commit it walks the
 * committed tree from its root, descending into a fiber's children only when the child list changed, and counts a
 * component fiber that performed work as rendered (with no alternate, as mounted). It stops at the first view's
 * measure, which it hears through a buffered observer: no timer and no polling decide when.
 */

type Counts = Readonly<{ commits: number; renders: number; mounts: number }>;
/* The whole page's counts, and the focused project's subtree's (`FocusedProjectView` and below) within them. */
type RenderCount = Counts & Readonly<{ project: Counts }>;

/* The DevTools hook as React reads it, and the counts it keeps on the page. Runs before any page script. */
const installRenderCounter = (): void => {
  /* React keeps `null` where a fiber has no relative; both read as absent here. */
  type Fiber = {
    tag: number;
    flags: number;
    type?: { displayName?: string; _context?: { displayName?: string } };
    child?: Fiber;
    sibling?: Fiber;
    alternate?: Fiber;
  };
  /* Function, class, forward-ref, memo and simple-memo components. */
  const componentTags = new Set([0, 1, 11, 14, 15]);
  /* `PerformedWork` is React's lowest flag bit. */
  const hasPerformedWork = (fiber: Fiber): boolean => fiber.flags % 2 === 1;
  /* The provider `FocusedProjectView` renders first (`projectOpenStartContext`): its subtree is the project's. */
  const isProjectRoot = (fiber: Fiber): boolean =>
    fiber.tag === 10 && (fiber.type?.displayName ?? fiber.type?._context?.displayName) === 'ProjectOpenStart';
  const counts = { commits: 0, renders: 0, mounts: 0 };
  const project = { commits: 0, renders: 0, mounts: 0 };
  let isCounting = true;
  const reached = Promise.withResolvers<RenderCount>();
  /* Walks one commit; returns whether any component of the project's subtree rendered in it. */
  const walk = (start: Fiber | undefined): boolean => {
    const stack: Array<readonly [Fiber, boolean]> = start ? [[start, false]] : [];
    let isProjectWorked = false;
    while (stack.length > 0) {
      const [fiber, isInProject] = stack.pop()!;
      if (componentTags.has(fiber.tag) && hasPerformedWork(fiber)) {
        const isMount = !fiber.alternate;
        counts.renders += 1;
        counts.mounts += isMount ? 1 : 0;
        if (isInProject) {
          isProjectWorked = true;
          project.renders += 1;
          project.mounts += isMount ? 1 : 0;
        }
      }
      if (fiber.sibling) {
        stack.push([fiber.sibling, isInProject]);
      }
      /* An unchanged child list was not worked on. */
      if (fiber.child && fiber.child !== fiber.alternate?.child) {
        stack.push([fiber.child, isInProject || isProjectRoot(fiber)]);
      }
    }
    return isProjectWorked;
  };
  let renderers = 0;
  Object.defineProperty(globalThis, '__REACT_DEVTOOLS_GLOBAL_HOOK__', {
    value: {
      supportsFiber: true,
      renderers: new Map(),
      inject: () => ++renderers,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- React's DevTools hook contract names it.
      checkDCE: () => undefined,
      onScheduleFiberRoot: () => undefined,
      onCommitFiberUnmount: () => undefined,
      onPostCommitFiberRoot: () => undefined,
      onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
        if (isCounting) {
          counts.commits += 1;
          project.commits += walk(root.current.child) ? 1 : 0;
        }
      },
    },
  });
  new PerformanceObserver((list) => {
    if (isCounting && list.getEntriesByName('tau.load.first.view', 'measure').length > 0) {
      isCounting = false;
      reached.resolve({ ...counts, project: { ...project } });
    }
  }).observe({ type: 'measure', buffered: true });
  Object.defineProperty(globalThis, '__TAU_RENDER_COUNT__', { value: reached.promise });
};

/* Resolves when the page measured its first view, with the counts up to it. */
const readRenderCount = async (): Promise<RenderCount> =>
  target.evaluate(
    async () => (globalThis as typeof globalThis & { __TAU_RENDER_COUNT__: Promise<RenderCount> }).__TAU_RENDER_COUNT__,
  );

const median = (values: readonly number[]): number =>
  values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)]!;

test('should hold commits and renders to the first view of a warm reopen within their budget (U1, G7)', async () => {
  /* The models catalog: with no model the composer refuses Send, so it is never usable. */
  await target.installAgentHostGatewayFixture([]);
  await target.setViewport({ width: 1440, height: 960 });
  await target.navigate('/projects/new');
  await target.expectVisible(selectors.getByLabelText('Project Name *'), 60_000);
  await target.fill(selectors.getByLabelText('Project Name *'), 'Render count');
  await target.click(selectors.getByRole('button', { name: /Create Project/u }));
  await target.expectUrl(/\/w\/home\/[^/?]+\?chat=[^&]+$/u, 60_000);
  await target.expectVisible(selectors.getByCss(composerSelector).first(), 60_000);
  await selectModel(pdfModelName);
  const projectUrl = await target.evaluate(() => `${location.pathname}${location.search}`);

  await target.addInitScript(installRenderCounter);
  const runs: RenderCount[] = [];
  for (let run = 0; run < budget.runs; run += 1) {
    await target.navigate(projectUrl);
    runs.push(await readRenderCount());
  }

  const measured = {
    commits: median(runs.map((count) => count.commits)),
    renders: median(runs.map((count) => count.renders)),
  };
  const measuredProject = {
    commits: median(runs.map((count) => count.project.commits)),
    renders: median(runs.map((count) => count.project.renders)),
    mounts: median(runs.map((count) => count.project.mounts)),
  };
  console.info('render-count gate, warm reopen:', JSON.stringify({ measured, measuredProject, runs }));
  for (const key of ['commits', 'renders'] as const) {
    const held = budget.warm[key];
    expect(measured[key], `${key} past the budget of ${String(held)}`).toBeLessThanOrEqual(
      Math.floor(held * (1 + budget.tolerance)),
    );
    expect(measured[key], `${key} under the budget of ${String(held)}: lower it`).toBeGreaterThanOrEqual(
      Math.ceil(held * (1 - budget.ratchetMargin)),
    );
  }
  for (const key of ['commits', 'renders', 'mounts'] as const) {
    const held = budget.project[key];
    expect(measuredProject[key], `project ${key} past the budget of ${String(held.budget)}`).toBeLessThanOrEqual(
      Math.floor(held.budget * (1 + held.tolerance)),
    );
    expect(
      measuredProject[key],
      `project ${key} under the budget of ${String(held.budget)}: lower it`,
    ).toBeGreaterThanOrEqual(Math.ceil(held.budget * (1 - held.ratchetMargin)));
  }
});
