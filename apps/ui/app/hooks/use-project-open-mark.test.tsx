// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { ProjectOpenTimedSpan } from '@taucad/ui-core/lib/project-open-performance';
import {
  noteNavigationStart,
  projectOpenStartContext,
  useMainViewerOpenMarks,
  useProjectOpenMark,
  useProjectOpenStart,
} from '#hooks/use-project-open-mark.js';
import { createOpenWaitRecord, openWaitContext } from '#hooks/use-wait-start.js';

type GraphicsActor = Parameters<typeof useMainViewerOpenMarks>[0];

const recorded = vi.hoisted(() => [] as Array<readonly [string, ProjectOpenTimedSpan]>);
vi.mock('@taucad/ui-core/lib/project-open-performance', () => ({
  pageProjectOpenPerformance: () => ({
    record: (phase: string, span: ProjectOpenTimedSpan) => recorded.push([phase, span]),
  }),
}));

function Mark({ isReached, at }: { readonly isReached: boolean; readonly at?: number }): React.ReactNode {
  useProjectOpenMark('composer.usable', isReached, at);
  return undefined;
}

const opened = (startedAt: number | undefined, isReached: boolean, at?: number): React.JSX.Element => (
  <projectOpenStartContext.Provider value={startedAt}>
    <Mark isReached={isReached} at={at} />
  </projectOpenStartContext.Provider>
);

/* A workspace frame's opens, from their starts on the page's clock. */
const frame = { startedAt: 5000, isRevealed: false, record: createOpenWaitRecord() } as const;
/* The frame drawn for a destination while the page being left is still mounted under it. */
const pendingFrame = { startedAt: 100, isRevealed: false, record: createOpenWaitRecord() } as const;

afterEach(() => {
  recorded.length = 0;
  vi.restoreAllMocks();
});

describe('useProjectOpenMark', () => {
  it('should measure the mark once per open, from its start to the commit its fact first holds', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(900);
    const view = render(opened(100, false));
    expect(recorded).toEqual([]);
    view.rerender(opened(100, true));
    view.rerender(opened(100, false));
    view.rerender(opened(100, true));
    expect(recorded).toEqual([['composer.usable', { start: 100, end: 900, outcome: 'ok' }]]);

    now.mockReturnValue(2600);
    view.rerender(opened(2000, true));
    expect(recorded.at(-1)).toEqual(['composer.usable', { start: 2000, end: 2600, outcome: 'ok' }]);
    expect(recorded).toHaveLength(2);
  });

  it('should end at the fact’s own moment, and measure nothing for a fact before the open started', () => {
    render(opened(100, true, 50));
    expect(recorded).toEqual([]);
    render(opened(100, true, 740));
    expect(recorded).toEqual([['composer.usable', { start: 100, end: 740, outcome: 'ok' }]]);
  });

  it('should measure nothing outside a project open', () => {
    render(opened(undefined, true));
    expect(recorded).toEqual([]);
  });

  /* Home to a project: the frame is drawn for the destination while Home's composer is still mounted under it. */
  it('should measure nothing for a usable composer under a pending frame', () => {
    render(
      <openWaitContext.Provider value={pendingFrame}>
        <Mark isReached />
      </openWaitContext.Provider>,
    );
    expect(recorded).toEqual([]);
  });
});

describe('useProjectOpenStart', () => {
  function Start({ onStart }: { readonly onStart: (start: number | undefined) => void }): React.ReactNode {
    onStart(useProjectOpenStart());
    return undefined;
  }

  const started = (pathname: string): number | undefined => {
    let start: number | undefined;
    render(
      <MemoryRouter initialEntries={[pathname]}>
        <openWaitContext.Provider value={frame}>
          <Start
            onStart={(value) => {
              start = value;
            }}
          />
        </openWaitContext.Provider>
      </MemoryRouter>,
    );
    return start;
  };

  it('should count a client navigation from the router’s start, not the route’s commit', () => {
    noteNavigationStart('/w/home/b', 4200);
    expect(started('/w/home/b')).toBe(4200);
  });

  it('should keep the frame’s start for a navigation to another project or one that began after it', () => {
    noteNavigationStart('/w/home/c', 4200);
    expect(started('/w/home/b')).toBe(5000);
    noteNavigationStart('/w/home/b', 6000);
    expect(started('/w/home/b')).toBe(5000);
  });
});

describe('useMainViewerOpenMarks', () => {
  /* A viewer's graphics actor and its canvas child, as far as the hook reads them. */
  const viewer = () => {
    const listeners = new Set<() => void>();
    let state = 'ready';
    const observe = (observer: unknown) => {
      const next = typeof observer === 'function' ? observer : (observer as { next: () => void }).next;
      listeners.add(next as () => void);
      return { unsubscribe: () => listeners.delete(next as () => void) };
    };
    const canvas = { getSnapshot: () => ({ matches: (value: string) => value === state }), subscribe: observe };
    let snapshot: { context: { canvas: { ref: typeof canvas }; modelFrameAt?: number } } = {
      context: { canvas: { ref: canvas } },
    };
    const graphics = { getSnapshot: () => snapshot, subscribe: observe };
    return {
      graphics: graphics as unknown as GraphicsActor,
      present: () => {
        state = 'presented';
        for (const listener of listeners) {
          listener();
        }
      },
      modelFrame: (at: number) => {
        snapshot = { context: { ...snapshot.context, modelFrameAt: at } };
        for (const listener of listeners) {
          listener();
        }
      },
    };
  };

  function Viewer({ actor, isMain }: { readonly actor: GraphicsActor; readonly isMain: boolean }): React.ReactNode {
    useMainViewerOpenMarks(actor, isMain);
    return undefined;
  }

  it('should measure the canvas and the model from the main viewer only', () => {
    vi.spyOn(performance, 'now').mockReturnValue(1500);
    const other = viewer();
    const main = viewer();
    render(
      <projectOpenStartContext.Provider value={100}>
        <Viewer actor={other.graphics} isMain={false} />
        <Viewer actor={main.graphics} isMain />
      </projectOpenStartContext.Provider>,
    );
    act(() => {
      other.present();
      other.modelFrame(900);
    });
    expect(recorded).toEqual([]);

    /* The canvas's first frame draws the empty scene: it is no model rendered (STO-25 E4f). */
    act(() => {
      main.present();
    });
    expect(recorded).toEqual([['canvas.presented', { start: 100, end: 1500, outcome: 'ok' }]]);
    act(() => {
      main.modelFrame(1800);
    });
    /* A later model's first frame comes in a frame of its own. */
    act(() => {
      main.modelFrame(2400);
    });
    expect(recorded).toEqual([
      ['canvas.presented', { start: 100, end: 1500, outcome: 'ok' }],
      ['model.rendered', { start: 100, end: 1800, outcome: 'ok' }],
    ]);
  });
});
