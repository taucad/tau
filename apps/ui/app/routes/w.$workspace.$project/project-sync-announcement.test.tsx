/*
 * R7 (Brain research/new-project-viewer-stuck-downloading-blueprint.md, L9): a model surface gated past its bound
 * without progress, and a fill that failed, reach Sentry through the page's own error reporting. Once per wait: a
 * wait is one stretch of the selected checkout's model gate, which every new tree (a new write generation) opens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import type { LargeObjectsFacet, ProjectReadiness } from '@taucad/revisions';
import type { ModelAvailability, ProjectAvailability } from '#hooks/use-project-availability.js';
import { projectOpenStartContext } from '#hooks/use-project-open-mark.js';
import { ProjectOpenMarks, ProjectSyncAnnouncement } from '#routes/w.$workspace.$project/project-sync-placeholder.js';

/** The remote's or the sync's facet, as far as the watch reads it. */
type Facet = Readonly<{ phase?: string; state?: string; reason: string | undefined; error: string | undefined }>;

const mocks = vi.hoisted(() => {
  const facetOf = (value: Facet): Facet => value;
  return {
    model: 'ready' as ModelAvailability,
    project: 'ready' as ProjectAvailability,
    /* The availability of the surfaces the first view opens (tree, editor, chats); `undefined` follows `project`. */
    firstView: undefined as ProjectAvailability | undefined,
    surfaces: [] as Array<string | undefined>,
    firstViewShown: vi.fn(),
    modelRendered: vi.fn(),
    /* The open marks the page's timeline reported to the announcement's watch: its open start, and its reports. */
    marks: [] as Array<{
      openStart: number;
      report: { firstView: (ms: number) => void; modelRendered: (ms: number) => void };
    }>,
    facet: undefined as LargeObjectsFacet | undefined,
    status: { projectId: 'project-0', checkoutId: 'checkout-1', readiness: 'filled' as ProjectReadiness },
    remote: facetOf({ phase: 'connected', reason: undefined, error: undefined }),
    sync: facetOf({ state: 'idle', reason: undefined, error: undefined }),
    report: vi.fn(async (_error: unknown, _details?: unknown) => undefined),
  };
});

vi.mock('react-router', () => ({ useLocation: () => ({ pathname: '/w/x/p', search: '' }), Link: () => null }));
vi.mock('#hooks/use-project-availability.js', () => ({
  useLargeObjects: () => mocks.facet,
  useProjectAvailability: (surface?: string) => {
    mocks.surfaces.push(surface);
    return surface === undefined ? mocks.project : (mocks.firstView ?? mocks.project);
  },
  useModelAvailability: () => mocks.model,
}));
vi.mock('@taucad/ui-core/lib/project-open-performance', () => ({
  observeProjectOpenMarks: (
    openStart: number,
    report: { firstView: (ms: number) => void; modelRendered: (ms: number) => void },
  ) => {
    mocks.marks.push({ openStart, report });
    return () => undefined;
  },
}));
vi.mock('#hooks/use-revision-status.js', () => {
  const mocked = {
    useRevisionClient: () => currentClient,
    useRevisionCommands: () => ({ connectRemote: vi.fn(), syncNow: vi.fn() }),
    useRevisionStatus: () => ({ ...mocks.status, remote: mocks.remote, sync: mocks.sync, largeObjects: mocks.facet }),
  };
  return {
    ...mocked,
    /* A facet reads the projection the stand-in returns. */
    useRevisionStatusFacet: <Facet,>(select: (status: ReturnType<typeof mocked.useRevisionStatus>) => Facet): Facet =>
      select(mocked.useRevisionStatus()),
  };
});
vi.mock('#lib/error-reporting.js', () => ({ reportUiError: mocks.report }));
const client = { send: vi.fn(), firstViewShown: mocks.firstViewShown, modelRendered: mocks.modelRendered };
/* The client the revision host has; `undefined` while it has none. */
let currentClient: typeof client | undefined = client;

const facet = (changes: Partial<LargeObjectsFacet> = {}): LargeObjectsFacet => ({
  phase: 'fetching',
  paths: ['models/a.step'],
  objects: 1,
  totalObjects: 4,
  bytes: 1024,
  totalBytes: 4096,
  ...changes,
});

/** The reports made so far, as `[error name, tags]`. */
const reports = (): Array<readonly [string, unknown]> =>
  mocks.report.mock.calls.map(([error, details]) => [
    error instanceof Error ? error.name : String(error),
    (details as { tags?: unknown } | undefined)?.tags,
  ]);

const wait = (milliseconds: number): void => {
  act(() => {
    vi.advanceTimersByTime(milliseconds);
  });
};

describe('model wait reporting', () => {
  /* The cap is per project for the page, so each case opens a project of its own. */
  let projects = 0;
  let projectId = 'project-0';
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.report.mockClear();
    mocks.model = 'ready';
    mocks.project = 'ready';
    mocks.firstView = undefined;
    mocks.surfaces = [];
    mocks.firstViewShown.mockClear();
    mocks.modelRendered.mockClear();
    mocks.marks = [];
    mocks.facet = undefined;
    mocks.remote = { phase: 'connected', reason: undefined, error: undefined };
    mocks.sync = { state: 'idle', reason: undefined, error: undefined };
    projects += 1;
    projectId = `project-${String(projects)}`;
    mocks.status = { projectId, checkoutId: 'checkout-1', readiness: 'filled' };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports nothing while the model is ready', () => {
    render(<ProjectSyncAnnouncement />);
    wait(120_000);
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it('reports a model gate with no download that outlasts its bound, once for the wait', () => {
    mocks.model = 'filesChecking';
    mocks.status = { projectId, checkoutId: 'checkout-1', readiness: 'materialized' };
    const view = render(<ProjectSyncAnnouncement />);
    wait(29_999);
    expect(mocks.report).not.toHaveBeenCalled();
    wait(1);
    expect(reports()).toEqual([
      [
        'ModelWaitStalled',
        expect.objectContaining({ 'revisions.fill': 'checking', 'revisions.readiness': 'materialized' }),
      ],
    ]);
    view.rerender(<ProjectSyncAnnouncement />);
    wait(120_000);
    expect(mocks.report).toHaveBeenCalledOnce();
  });

  it('reports a download only once it stops making progress', () => {
    mocks.model = 'files';
    mocks.status = { projectId, checkoutId: 'checkout-1', readiness: 'materialized' };
    mocks.facet = facet();
    const view = render(<ProjectSyncAnnouncement />);
    for (let step = 2; step <= 6; step += 1) {
      wait(20_000);
      mocks.facet = facet({ objects: step % 4, bytes: 1024 * step });
      view.rerender(<ProjectSyncAnnouncement />);
    }
    expect(mocks.report).not.toHaveBeenCalled();
    wait(30_000);
    expect(reports()).toEqual([['ModelWaitStalled', expect.objectContaining({ 'revisions.fill': 'fetching' })]]);
  });

  it('reports a failed fill once for the wait, and again for the next wait', () => {
    mocks.model = 'filesFailed';
    mocks.status = { projectId, checkoutId: 'checkout-1', readiness: 'materialized' };
    mocks.facet = facet({ phase: 'failed', error: 'The remote https://tau.test/v1/git/p.git?x=1 did not answer.' });
    const view = render(<ProjectSyncAnnouncement />);
    expect(reports()).toEqual([['ModelFillFailure', expect.objectContaining({ 'revisions.fill': 'failed' })]]);
    const [, details] = mocks.report.mock.calls[0] ?? [];
    /* A reason is kept for diagnosis, without the address it names. */
    expect(JSON.stringify(details)).toContain('The remote <url> did not answer.');
    expect(JSON.stringify(details)).not.toContain('tau.test');
    /* The fill retries on its own and fails again: the same wait, not another report. */
    mocks.facet = facet({ phase: 'failed', bytes: 2048, error: 'The remote did not answer.' });
    view.rerender(<ProjectSyncAnnouncement />);
    expect(mocks.report).toHaveBeenCalledOnce();
    /* A new tree: the wait ends at filled, and the next one is its own. */
    mocks.model = 'ready';
    mocks.facet = undefined;
    mocks.status = { projectId, checkoutId: 'checkout-1', readiness: 'filled' };
    view.rerender(<ProjectSyncAnnouncement />);
    mocks.model = 'filesFailed';
    mocks.facet = facet({ phase: 'failed', error: 'The remote did not answer.' });
    mocks.status = { projectId, checkoutId: 'checkout-1', readiness: 'materialized' };
    view.rerender(<ProjectSyncAnnouncement />);
    expect(reports().map(([name]) => name)).toEqual(['ModelFillFailure', 'ModelFillFailure']);
  });

  it('sends at most three of a kind for a project, however often its watch is made again', () => {
    mocks.model = 'filesChecking';
    mocks.status = { projectId, checkoutId: 'checkout-1', readiness: 'materialized' };
    /* Four waits, each on a watch of its own, as a remount of the announcement makes one. */
    for (let remount = 0; remount < 4; remount += 1) {
      const view = render(<ProjectSyncAnnouncement />);
      wait(30_000);
      view.unmount();
    }
    expect(reports().map(([name]) => name)).toEqual(['ModelWaitStalled', 'ModelWaitStalled', 'ModelWaitStalled']);
    /* Another project has its own three. */
    mocks.status = { projectId: `${projectId}-other`, checkoutId: 'checkout-1', readiness: 'materialized' };
    const other = render(<ProjectSyncAnnouncement />);
    wait(30_000);
    other.unmount();
    expect(mocks.report).toHaveBeenCalledTimes(4);
  });

  it('starts a new wait when another checkout is selected', () => {
    mocks.model = 'filesChecking';
    mocks.status = { projectId, checkoutId: 'checkout-1', readiness: 'materialized' };
    const view = render(<ProjectSyncAnnouncement />);
    wait(30_000);
    mocks.status = { projectId, checkoutId: 'checkout-2', readiness: 'materialized' };
    view.rerender(<ProjectSyncAnnouncement />);
    wait(30_000);
    expect(mocks.report).toHaveBeenCalledTimes(2);
  });
  /* The staging open of 2026-11-12: the connect-time push was refused, the remote failed and the project placeholder
   * showed its failure before any file arrived. The model gate never closed, so the watch used to send nothing. */
  it('reports an open that fails on the project gate once per failure, with its class and phase as tags', () => {
    mocks.model = 'failed';
    mocks.remote = {
      phase: 'failed',
      reason: 'rejected',
      error: 'The remote refused refs/heads/main: [rejected] (non-fast-forward) at https://tau.test/v1/git/p.git?t=1',
    };
    const view = render(<ProjectSyncAnnouncement />);
    expect(reports()).toEqual([
      [
        'ProjectOpenFailure',
        {
          'revisions.open': 'failed',
          'revisions.reason': 'rejected',
          'revisions.remote': 'failed',
          'revisions.sync': 'idle',
        },
      ],
    ]);
    const [error, details] = mocks.report.mock.calls[0] ?? [];
    expect((error as Error).message).toBe('The project could not open (rejected)');
    expect(JSON.stringify(details)).toContain('[rejected] (non-fast-forward) at <url>');
    expect(JSON.stringify(details)).not.toContain('tau.test');
    expect(JSON.stringify(details)).not.toContain(projectId);
    /* The same failure re-rendered is not another report; Try again that fails again is. */
    view.rerender(<ProjectSyncAnnouncement />);
    expect(mocks.report).toHaveBeenCalledOnce();
    mocks.model = 'connecting';
    view.rerender(<ProjectSyncAnnouncement />);
    mocks.model = 'failed';
    view.rerender(<ProjectSyncAnnouncement />);
    expect(reports().map(([name]) => name)).toEqual(['ProjectOpenFailure', 'ProjectOpenFailure']);
  });

  it('announces a refused open as one, not as a download that did not finish', () => {
    mocks.model = 'failed';
    mocks.project = 'failed';
    mocks.remote = { phase: 'failed', reason: 'rejected', error: 'The remote refused refs/heads/main.' };
    const view = render(<ProjectSyncAnnouncement />);
    expect(view.container).toHaveTextContent('Couldn’t back up this project');
    expect(view.container).not.toHaveTextContent('Couldn’t open this project');
  });

  /* SP3-local 674f6460 gap 9: every pane was open at 7.5 s, but the status said "Preparing project files" until the
   * apply ended at 18.7 s. It speaks for the first view on screen, as the panes do. */
  it('says nothing once the first view is on screen, while the open still applies', () => {
    mocks.project = 'preparing';
    mocks.firstView = 'ready';
    const view = render(<ProjectSyncAnnouncement />);
    expect(view.container).toMatchTextContent(/^$/u);
    expect(mocks.surfaces).toContain('chats');
  });

  it('announces the open while its first view is still preparing', () => {
    mocks.project = 'preparing';
    mocks.firstView = 'preparing';
    const view = render(<ProjectSyncAnnouncement />);
    expect(view.container).toMatchTextContent(/^Opening project…$/u);
  });

  /* Progressive Loading Policy rules 18, 19 and 22: one label for the whole open, said once; no step, device sentence,
   * percentage or detail line. */
  it('says the open’s one label at every step, so the region does not speak again when a step changes', () => {
    mocks.facet = facet();
    const region = (): HTMLElement => document.querySelector<HTMLElement>('[role=status]')!;
    mocks.project = 'connecting';
    const view = render(<ProjectSyncAnnouncement />);
    const node = region().firstChild;
    expect(region()).toMatchTextContent(/^Opening project…$/u);

    for (const step of ['downloading', 'preparing'] as const) {
      mocks.project = step;
      view.rerender(<ProjectSyncAnnouncement />);
      expect(region(), step).toMatchTextContent(/^Opening project…$/u);
      expect(region().firstChild, step).toBe(node);
    }
    expect(region()).not.toMatchTextContent(/%|device|files|Downloading|Preparing/u);
  });

  it('is the one live region of the open, and says a failure in it', () => {
    mocks.project = 'downloading';
    const view = render(<ProjectSyncAnnouncement />);
    expect(view.container.querySelectorAll('[role=status], [role=alert], [aria-live]')).toHaveLength(1);

    mocks.model = 'failed';
    mocks.project = 'failed';
    mocks.remote = { phase: 'failed', reason: 'unknown', error: 'The download stopped.' };
    view.rerender(<ProjectSyncAnnouncement />);
    expect(view.container.querySelectorAll('[role=status], [role=alert], [aria-live]')).toHaveLength(1);
    expect(view.container).toHaveTextContent('Couldn’t open this project. The download didn’t finish. Try again.');
  });

  /* STO-25 E0: the open's marks are its page timeline's, from the open's start; the revision host is told each. */
  it('tells the revision host the open marks its timeline measures from the open start', () => {
    currentClient = client;
    render(
      <projectOpenStartContext.Provider value={1250}>
        <ProjectOpenMarks />
      </projectOpenStartContext.Provider>,
    );
    expect(mocks.marks.map(({ openStart }) => openStart)).toEqual([1250]);
    act(() => {
      mocks.marks[0]!.report.firstView(2400);
      mocks.marks[0]!.report.modelRendered(6100);
    });
    expect(mocks.firstViewShown).toHaveBeenCalledWith(2400);
    expect(mocks.modelRendered).toHaveBeenCalledWith(6100);
  });

  it('delivers a mark reached before the revision client arrives once it does', () => {
    currentClient = undefined;
    const view = render(
      <projectOpenStartContext.Provider value={1250}>
        <ProjectOpenMarks />
      </projectOpenStartContext.Provider>,
    );
    act(() => {
      mocks.marks[0]!.report.firstView(2400);
    });
    expect(mocks.firstViewShown).not.toHaveBeenCalled();
    currentClient = client;
    view.rerender(
      <projectOpenStartContext.Provider value={1250}>
        <ProjectOpenMarks />
      </projectOpenStartContext.Provider>,
    );
    expect(mocks.firstViewShown).toHaveBeenCalledTimes(1);
    expect(mocks.firstViewShown).toHaveBeenCalledWith(2400);
  });

  it('watches nothing outside a project open', () => {
    render(<ProjectOpenMarks />);
    expect(mocks.marks).toEqual([]);
  });
});
