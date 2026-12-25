// @vitest-environment jsdom
/**
 * E2c-2 (`admissionOrder` flag): the page admits the heavy units one at a time behind the urgent lanes' commit, and a
 * failed viewer chunk shows the viewer's failure, not a blank pane. The transcript lane and the workbench lane are stand-
 * ins that report as the real ones do; the viewer pane is the real one, and its canvas's first presented frame (the
 * runtime's facts child, `project-runtime.admission.test.ts`) ends its unit, not its mount.
 */
import { useMemo } from 'react';
import { act, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import type { DockviewApi, IDockviewPanelProps } from 'dockview-react';
import { admissionLogic, selectAdmissionOutputs, urgentKey } from '#machines/admission.logic.js';
import type { AdmissionContext, AdmissionFacts, AdmissionUnit } from '#machines/admission.logic.js';
import { admissionKitOf } from '#runtime/project-runtime.admission.js';
import type { AdmissionRef } from '#runtime/project-runtime.admission.js';
import { admissionRefContext, useAdmissionCommitRef, useAdmissionGate } from '#hooks/use-admission.js';
import {
  ViewerPanel,
  dockShowsViewer,
  useDockShowsViewer,
  useEmptyDockCommitRef,
} from '#routes/w.$workspace.$project/chat-viewer-dockview.js';
import { ProjectWorkspaceContext } from '#routes/w.$workspace.$project/project-workspace-context.js';
import type { ProjectWorkspaceContextValue } from '#routes/w.$workspace.$project/project-workspace-context.js';
import { workbenchLane } from '#routes/w.$workspace.$project/chat-interface-desktop.js';
import { codeNotOnDeviceCopy, offlineRetryLabel } from '#lib/offline-copy.js';
import type { ViewerPanelParameters } from '#routes/w.$workspace.$project/chat-viewer-dockview.js';

/* The page's admission context over a bare fold, as the project's provider gives it. */
function FoldProvider({
  fold,
  children,
}: {
  readonly fold: AdmissionRef | undefined;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const kit = useMemo(() => (fold === undefined ? undefined : admissionKitOf(fold)), [fold]);
  return <admissionRefContext.Provider value={kit}>{children}</admissionRefContext.Provider>;
}

vi.mock('#routes/w.$workspace.$project/chat-viewer.js', () => ({ ChatViewer: () => <div>Model</div> }));

/* The one panel the viewer pane is given: always visible, laid out 640 px wide; `dimensionListeners` resize it. */
const dimensionListeners = new Set<(event: { width: number; height: number }) => void>();
const panel = {
  params: { viewId: 'view_1', entryPath: 'main.ts' },
  api: {
    isVisible: true,
    width: 640,
    onDidVisibilityChange: () => ({ dispose: () => undefined }),
    onDidDimensionsChange: (listener: (event: { width: number; height: number }) => void) => {
      dimensionListeners.add(listener);
      return { dispose: () => dimensionListeners.delete(listener) };
    },
  },
} as unknown as IDockviewPanelProps<ViewerPanelParameters>;

const workbenchUnit = ['workbench'] as const;
const layoutUnits = ['other'] as const;
const noUnits = [] as const;

/* The transcript lane: it reports the urgent outputs from its own commit, as `ChatHistoryGate` does. */
function TranscriptLane(): React.JSX.Element | undefined {
  const urgentRef = useAdmissionCommitRef(noUnits, 'transcript', true);
  return urgentRef === undefined ? undefined : <span hidden ref={urgentRef} />;
}

function Layout({ hasTranscript = true }: { readonly hasTranscript?: boolean }): React.JSX.Element {
  const layoutRef = useAdmissionCommitRef(layoutUnits, 'layout');
  const workbench = useAdmissionGate('workbench');
  const workbenchRef = useAdmissionCommitRef(workbenchUnit, 'workbench.pane');
  return (
    <>
      {layoutRef === undefined ? null : <span hidden ref={layoutRef} />}
      {hasTranscript ? <TranscriptLane /> : null}
      {workbench === 'open' ? <div>Workbench</div> : null}
      {workbenchRef === undefined ? null : <span hidden ref={workbenchRef} />}
      <ViewerPanel properties={panel} profile='editor' />
    </>
  );
}

const renderWith = (admission: AdmissionRef | undefined, element: React.JSX.Element) =>
  render(<FoldProvider fold={admission}>{element}</FoldProvider>);

const running = (context: AdmissionContext): AdmissionUnit[] =>
  (['viewer', 'workbench', 'other'] as const).filter((unit) => context.units[unit] === 'running');

/* Every snapshot the fold produced: no two units ran at once, and each start was behind the committed urgent outputs. */
const follow = (admission: AdmissionRef) => {
  const trace = { starts: [] as AdmissionUnit[], violations: [] as string[] };
  let previous = admission.getSnapshot().context;
  admission.subscribe((snapshot) => {
    const { context } = snapshot;
    if (running(context).length > 1) {
      trace.violations.push(`ran together: ${running(context).join(', ')}`);
    }
    for (const unit of running(context)) {
      if (previous.units[unit] !== 'running') {
        trace.starts.push(unit);
        if (context.committed !== urgentKey(selectAdmissionOutputs(context))) {
          trace.violations.push(`${unit} started ahead of the urgent outputs`);
        }
      }
    }
    previous = context;
  });
  return trace;
};

/* The project's workspace, as far as the viewer dock reads it: its layout controller. */
const workspaceWith = (
  layoutController: Pick<ProjectWorkspaceContextValue['layoutController'], 'subscribe' | 'viewerArranged'>,
): ProjectWorkspaceContextValue => ({ layoutController }) as unknown as ProjectWorkspaceContextValue;

const report = (admission: AdmissionRef, facts: Partial<AdmissionFacts>): void => {
  act(() => {
    admission.send({ type: 'admission.facts', facts });
  });
};

describe('admission order (E2c)', () => {
  it('should admit the units one at a time, each only behind the committed urgent outputs', async () => {
    const admission = createActor(admissionLogic).start();
    const trace = follow(admission);
    report(admission, { route: 'ok', chunk: 'loading', checkout: 'c1', readiness: 'entryReady' });
    /* The entry is readable, but no urgent outputs are on screen yet: nothing starts. */
    expect(running(admission.getSnapshot().context)).toEqual([]);

    renderWith(admission, <Layout />);
    /* The transcript lane's commit reported the urgent outputs; the workbench ran and its commit ended it; `other`
     * followed. */
    expect(screen.getByText('Workbench')).toBeDefined();
    expect(admission.getSnapshot().context.units).toEqual({
      viewer: 'waiting',
      workbench: 'committed',
      other: 'committed',
    });
    expect(screen.queryByText('Model')).toBeNull();

    report(admission, { chunk: 'ready' });
    expect(await screen.findByText('Model')).toBeDefined();
    /* The pane mounted, but the scene has not reached the screen: its canvas's first frame ends the unit. */
    expect(admission.getSnapshot().context.units.viewer).toBe('running');
    act(() => {
      admission.send({ type: 'admission.unitCommitted', unit: 'viewer' });
    });
    expect(admission.getSnapshot().context.units.viewer).toBe('committed');
    expect(trace.starts).toEqual(['workbench', 'other', 'viewer']);
    expect(trace.violations).toEqual([]);
  });

  it('should start no unit while the transcript lane has not committed the urgent outputs', () => {
    const admission = createActor(admissionLogic).start();
    report(admission, { route: 'ok', chunk: 'ready', checkout: 'c1', readiness: 'entryReady' });
    renderWith(admission, <Layout hasTranscript={false} />);
    expect(running(admission.getSnapshot().context)).toEqual([]);
    expect(screen.queryByText('Workbench')).toBeNull();
  });

  it('should show the viewer failure when its chunk failed, and go on with the other units', () => {
    const admission = createActor(admissionLogic).start();
    report(admission, { route: 'ok', chunk: 'failed', checkout: 'c1', readiness: 'entryReady' });

    renderWith(admission, <Layout />);
    expect(screen.getByRole('alert').textContent).toContain("Couldn't load the viewer");
    expect(screen.getByRole('button', { name: 'Reload' })).toBeDefined();
    expect(admission.getSnapshot().context.units).toEqual({
      viewer: 'chunkFailed',
      workbench: 'committed',
      other: 'committed',
    });
  });

  it('should say the viewer is not on this device offline with a disabled Try again, then Reload once online (WP4)', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...globalThis.location, reload });
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: false });
    try {
      const admission = createActor(admissionLogic).start();
      report(admission, { route: 'ok', chunk: 'failed', checkout: 'c1', readiness: 'entryReady' });

      renderWith(admission, <Layout />);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(codeNotOnDeviceCopy.join(''));
      expect(alert).not.toHaveTextContent('Reload the page');
      expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
      // Offline a new realm would load nothing new, so Try again waits for the network.
      expect(screen.getByRole('button', { name: offlineRetryLabel })).toBeDisabled();
      act(() => {
        screen.getByRole('button', { name: offlineRetryLabel }).click();
      });
      expect(reload).not.toHaveBeenCalled();

      vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
      act(() => {
        globalThis.dispatchEvent(new Event('online'));
      });
      expect(alert).toHaveTextContent("Couldn't load the viewerReload the page to try again.");
      expect(alert).not.toHaveTextContent(codeNotOnDeviceCopy[0]);
      act(() => {
        screen.getByRole('button', { name: 'Reload' }).click();
      });
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should draw the workbench frame, busy and named, until the workbench unit is admitted', () => {
    render(<>{workbenchLane({ admission: 'waiting', commitRef: undefined, onApiChange: () => undefined })}</>);
    const body = screen.getByRole('group', { name: 'Workbench' });
    expect(body.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('group', { name: 'Workbench tabs' })).toBeDefined();
  });

  it('should leave the viewer unit to a shown view, and end it from an empty dock only', () => {
    const viewer = (isVisible: boolean) => ({ params: { viewId: 'v', entryPath: 'main.ts' }, api: { isVisible } });
    const launcher = { params: { mode: 'launcher' }, api: { isVisible: true } };
    const dock = (panels: readonly unknown[]) => ({ panels }) as unknown as Pick<DockviewApi, 'panels'>;
    expect(dockShowsViewer(dock([launcher, viewer(true)]))).toBe(true);
    /* A viewer behind the launcher in its group draws nothing, so the launcher ends the unit. */
    expect(dockShowsViewer(dock([launcher, viewer(false)]))).toBe(false);
    expect(dockShowsViewer(dock([]))).toBe(false);
  });

  it("should read the dock again when its panels change, so a layout restore's view is seen", () => {
    const listeners = new Set<() => void>();
    const viewer = { params: { viewId: 'v', entryPath: 'main.ts' }, api: { isVisible: true } };
    const panels: unknown[] = [{ params: { mode: 'launcher' }, api: { isVisible: true } }];
    const api = {
      get panels() {
        return panels;
      },
      onDidLayoutChange: (listener: () => void) => {
        listeners.add(listener);
        return {
          dispose: () => {
            listeners.delete(listener);
          },
        };
      },
    } as unknown as Pick<DockviewApi, 'panels' | 'onDidLayoutChange'>;
    const admission = createActor(admissionLogic).start();
    const { result, unmount } = renderHook(() => useDockShowsViewer(api), {
      wrapper: ({ children }) => <FoldProvider fold={admission}>{children}</FoldProvider>,
    });
    expect(result.current).toBe(false);
    act(() => {
      panels.push(viewer);
      for (const listener of listeners) {
        listener();
      }
    });
    expect(result.current).toBe(true);
    unmount();
    expect(listeners.size).toBe(0);

    /* Without a fold (the flag off) it follows nothing. */
    renderHook(() => useDockShowsViewer(api));
    expect(listeners.size).toBe(0);
  });

  it('should end the viewer unit from an empty dock only once the layout arranged that dock', () => {
    const admission = createActor(admissionLogic).start();
    report(admission, { route: 'ok', chunk: 'ready', checkout: 'c1', readiness: 'entryReady' });
    act(() => {
      admission.send({
        type: 'admission.urgentCommitted',
        outputs: urgentKey(selectAdmissionOutputs(admission.getSnapshot().context)),
      });
    });
    expect(admission.getSnapshot().context.units.viewer).toBe('running');

    /* The layout's controller: the record's arrangement has not landed in the dock yet. */
    let arranged = false;
    const listeners = new Set<() => void>();
    const workspace = workspaceWith({
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      viewerArranged: () => arranged,
    });
    const emptyDock = {
      panels: [],
      onDidLayoutChange: () => ({ dispose: () => undefined }),
    } as unknown as Pick<DockviewApi, 'panels' | 'onDidLayoutChange'>;
    function EmptyDock(): React.JSX.Element | undefined {
      const commitRef = useEmptyDockCommitRef(emptyDock, 'dock.empty');
      return commitRef === undefined ? undefined : <span hidden ref={commitRef} />;
    }
    render(
      <ProjectWorkspaceContext.Provider value={workspace}>
        <FoldProvider fold={admission}>
          <EmptyDock />
        </FoldProvider>
      </ProjectWorkspaceContext.Provider>,
    );
    /* An empty dock before the layout's apply: the canvas follower alone may end the unit. */
    expect(admission.getSnapshot().context.units.viewer).toBe('running');

    act(() => {
      arranged = true;
      for (const listener of listeners) {
        listener();
      }
    });
    /* The layout landed an arrangement with no view: the dock's empty state ends the unit. */
    expect(admission.getSnapshot().context.units.viewer).toBe('committed');
  });

  it('should mount every pane at once and report nothing without a fold (the flag off)', async () => {
    const { container } = renderWith(undefined, <Layout />);
    expect(screen.getByText('Workbench')).toBeDefined();
    expect(await screen.findByText('Model')).toBeDefined();
    expect(container.querySelector('span[hidden]')).toBeNull();
  });

  /* R2, I3: the stage is no query container; its pane publishes its width tier from the panel's layout sizes, and
   * writes again only when a resize crosses a tier boundary. */
  it('should publish the viewer pane width tier from the panel layout, writing only when the tier changes', async () => {
    renderWith(undefined, <Layout />);
    const model = await screen.findByText('Model');
    const pane = model.parentElement!;
    expect(pane).toHaveAttribute('data-viewer-width', 'xl');
    /* Each write's previous tier: one record per write. */
    const replaced: Array<string | undefined> = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        replaced.push(record.oldValue ?? undefined);
      }
    });
    observer.observe(pane, { attributeFilter: ['data-viewer-width'], attributeOldValue: true });
    act(() => {
      for (const width of [600, 577, 575, 521, 519, 321, 319]) {
        for (const listener of dimensionListeners) {
          listener({ width, height: 400 });
        }
      }
    });
    await Promise.resolve();
    observer.disconnect();
    expect(replaced).toEqual(['xl', 'lg', 'md', 'sm']);
    expect(pane).toHaveAttribute('data-viewer-width', 'xs');
  });

  it("should hold every heavy pane and report nothing while the fold's own chunk loads", () => {
    const { container } = render(
      <admissionRefContext.Provider value='pending'>
        <Layout />
      </admissionRefContext.Provider>,
    );
    expect(screen.queryByText('Workbench')).toBeNull();
    expect(screen.queryByText('Model')).toBeNull();
    expect(container.querySelector('span[hidden]')).toBeNull();
  });
});
