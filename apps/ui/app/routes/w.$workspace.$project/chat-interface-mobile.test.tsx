// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ChatInterfaceMobile } from '#routes/w.$workspace.$project/chat-interface-mobile.js';
import { mobileDrawerOpenSnapPoint } from '@taucad/ui-core/constants/editor.constants';
import type { WorkbenchPanelId } from '#routes/w.$workspace.$project/project-workspace-context.panels.js';
import { mobilePanelByWorkbenchPanel } from '#routes/w.$workspace.$project/project-workspace-context.panels.js';
import { readPhoneFrameHint } from '#lib/frame-hint.js';

const state = vi.hoisted(() => ({
  drawerOpen: false,
  activeTab: 'viewer' as string,
  activeSnapPoint: 0.6 as number | string, // `mobileDrawerOpenSnapPoint`: a hoisted mock cannot read the import.
  listeners: new Set<() => void>(),
  flags: { machines: true, tauDebug: true },
  row: { attention: 0, conflicted: false, settings: 0, failed: 0 },
  isEditorReady: true,
  /* The viewer's wait, which a sheet at full covers and speaks for. */
  model: 'ready' as string,
  // Vaul resets its snap point 500ms after a close; a previous test's reset must not land in this one.
  generation: 0,
}));
const notify = (): void => {
  for (const listener of state.listeners) {
    listener();
  }
};
const setDrawerOpen = (open: boolean): void => {
  act(() => {
    state.drawerOpen = open;
    notify();
  });
};
const selectSurface = (id: string): void => {
  state.activeTab = id;
  state.drawerOpen = id !== 'viewer';
  notify();
};

vi.mock('#routes/w.$workspace.$project/use-chat-interface-state.js', () => ({
  useChatInterfaceState: () => {
    const snapshot = useSyncExternalStore(
      (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
      () =>
        `${state.activeTab}|${String(state.drawerOpen)}|${String(state.activeSnapPoint)}|${String(state.isEditorReady)}`,
    );
    const [activeTab, drawerOpen, , isEditorReady] = snapshot.split('|');
    const { generation } = state;
    return {
      isEditorReady: isEditorReady === 'true',
      isLayoutRestored: isEditorReady === 'true',
      activeTab,
      handleTabChange: selectSurface,
      drawerOpen: drawerOpen === 'true',
      handleDrawerChange: (open: boolean) => {
        if (!open) {
          selectSurface('viewer');
        }
      },
      snapPoints: [mobileDrawerOpenSnapPoint, 1],
      activeSnapPoint: state.activeSnapPoint,
      handleSnapChange: (point: number | string) => {
        if (generation !== state.generation) {
          return;
        }
        state.activeSnapPoint = point;
        notify();
      },
    };
  },
}));
// The shell only mounts on a phone, where a pane's Close is the sheet's own close.
vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => true }));
vi.mock('#hooks/use-project.js', () => ({ useProject: () => ({ projectId: 'project-1', viewRecords: new Map() }) }));
vi.mock('#hooks/use-sidebar-status.js', () => ({ useProjectSidebarRow: () => state.row }));
vi.mock('#hooks/use-project-availability.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useModelAvailability: () => state.model,
}));
/* The covering sheet's header status reads the session's open; the shell under test has no sessions provider. */
vi.mock('#hooks/use-sessions.js', () => ({
  useSessions: () => ({
    getSnapshot: () => ({ context: { status: {} } }),
    subscribe: () => ({ unsubscribe: () => undefined }),
  }),
}));
vi.mock('#hooks/use-revision-status.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRevisionStatus: () => undefined,
  useRevisionStatusFacet: <Facet,>(select: (status: undefined) => Facet): Facet => select(undefined),
  useRevisionClient: () => ({ send: vi.fn() }),
}));
vi.mock('#flags/use-feature.js', () => ({
  useFeature: (flag: 'machines' | 'tauDebug') => state.flags[flag],
}));
vi.mock('#routes/w.$workspace.$project/focused-chat-gate.js', () => ({
  ChatHistoryGate: ({ children }: { children: React.ReactNode }): React.ReactNode => children,
  ChatInterfaceSessionGate: ({ children }: { children: React.ReactNode }): React.ReactNode => (
    <div className='contents' data-testid='session-gate'>
      {children}
    </div>
  ),
}));
vi.mock('#components/panes/dockview-styles.js', () => ({
  DockviewStyles: () => <span data-testid='dockview-styles' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-viewer-dockview.js', () => ({
  ViewerDockview: () => <button type='button'>Viewer controls</button>,
}));
vi.mock('#routes/w.$workspace.$project/chat-history.js', async () => {
  const { useContext } = await import('react');
  const { handOffRevealContext } = await import('#components/hand-off/hand-off-store.js');
  return {
    ChatHistory: function ChatHistory() {
      /* Whether the composer may adopt the frame's native input yet (PL6). */
      const isRevealed = useContext(handOffRevealContext);
      return <textarea aria-label='Message' data-hand-off-revealed={String(isRevealed)} />;
    },
  };
});
vi.mock('#routes/w.$workspace.$project/chat-file-tree.js', () => ({ ChatFileTree: () => <p>File tree</p> }));
vi.mock('#routes/w.$workspace.$project/chat-parameters.js', () => ({ ChatParameters: () => <p>Parameter form</p> }));
vi.mock('#routes/w.$workspace.$project/chat-editor-layout.js', () => ({ ChatEditorLayout: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-details.js', () => ({ ChatDetails: () => <p>Project details</p> }));
vi.mock('#routes/w.$workspace.$project/chat-converter.js', () => ({ ChatConverter: () => <p>Export formats</p> }));
vi.mock('#routes/w.$workspace.$project/project-share-action.js', () => ({
  ProjectShareWorkbenchPanel: () => (
    <section aria-labelledby='share-frame-title'>
      <h2 id='share-frame-title' data-slot='share-pane-title'>
        Share project
      </h2>
      <p>Share settings</p>
    </section>
  ),
}));
vi.mock('#routes/w.$workspace.$project/chat-revisions.js', () => ({ ChatRevisions: () => <p>Revision list</p> }));
vi.mock('#routes/w.$workspace.$project/chat-explorer.js', () => ({ ModelPanelBody: () => <p>Component tree</p> }));
vi.mock('#routes/w.$workspace.$project/chat-kinematics.js', () => ({ KinematicsPanelBody: () => <p>Joint list</p> }));
vi.mock('#routes/w.$workspace.$project/chat-print.js', () => ({ PrintPanelBody: () => <p>Machine list</p> }));
vi.mock('#components/browser/browser-pane.js', () => ({ BrowserPane: () => <p>Browse in Tau desktop</p> }));
vi.mock('#routes/w.$workspace.$project/chat-agents.js', () => ({ AgentsPanelBody: () => <p>Agent list</p> }));
vi.mock('#routes/w.$workspace.$project/chat-jobs.js', () => ({ JobsPanelBody: () => <p>Job list</p> }));
vi.mock('#routes/w.$workspace.$project/chat-kernel.js', () => ({ TelemetryPanelContent: () => <p>Kernel spans</p> }));
vi.mock('#routes/w.$workspace.$project/chat-console.js', () => ({ ChatConsole: () => <p>Console log</p> }));
const terminal = vi.hoisted(() => ({ mounted: vi.fn(), closed: vi.fn() }));
vi.mock('#components/terminal/terminal-pane.js', () => ({
  ProjectTerminalPane: () => {
    const [input, setInput] = useState('');
    useEffect(() => {
      terminal.mounted();
      return terminal.closed;
    }, []);
    return (
      <label>
        Shell session
        <input
          value={input}
          onChange={(event) => {
            setInput(event.target.value);
          }}
        />
      </label>
    );
  },
}));
vi.mock('#routes/w.$workspace.$project/project-unavailable-overlay.js', () => ({
  ProjectUnavailableOverlay: () => null,
}));
vi.mock('#routes/w.$workspace.$project/project-manifest-issue-banner.js', () => ({
  ProjectManifestIssueBanner: () => null,
}));
vi.mock('#routes/w.$workspace.$project/project-held-copy-banner.js', () => ({ ProjectHeldCopyBanner: () => null }));
vi.mock('#routes/w.$workspace.$project/workspace-frame.js', () => ({
  WorkspaceOpening: () => <span role='status' aria-label='Opening project' />,
}));
/* The project top bar (W2) has its own suite; this shell suite only needs its slot. */
vi.mock('#routes/w.$workspace.$project/mobile-project-top-bar.js', () => ({ MobileProjectTopBar: () => null }));

const renderShell = (): ReturnType<typeof render> =>
  render(
    <TooltipProvider>
      <ChatInterfaceMobile />
    </TooltipProvider>,
  );

/** The length, in px, of a CSS length expression, with each `var()` read from the arbitrary properties in `classes`. */
function resolveLength(
  expression: string,
  classes: string,
  environment: {
    readonly viewportHeight: number;
    readonly safeAreaTop: number;
    readonly safeAreaBottom: number;
    readonly screenHeight?: number;
    readonly topBand?: number;
  },
): number {
  const variables = new Map<string, string>([
    ['--spacing', '4px'],
    ['--screen-height', `${environment.screenHeight ?? environment.viewportHeight}px`],
    ['--screen-top-band', `${environment.topBand ?? 0}px`],
  ]);
  for (const [, name, value] of classes.matchAll(/\[(--[\w-]+):([^\s\]]+(?:\([^\]]*\))?)\]/gu)) {
    variables.set(name!, value!.replaceAll('_', ' '));
  }
  let source = expression;
  for (let depth = 0; /var\(|env\(/u.test(source); depth++) {
    if (depth > 10) {
      throw new Error(`Unresolved length: ${source}`);
    }
    source = source
      .replaceAll(/var\((--[\w-]+)(?:, [\d.]+(?:dvh|px))?\)/gu, (_, name: string) => {
        const value = variables.get(name);
        if (value === undefined) {
          throw new Error(`Undefined ${name} in ${expression}`);
        }
        return `(${value})`;
      })
      .replaceAll('env(safe-area-inset-top)', `(${environment.safeAreaTop})`)
      .replaceAll('env(safe-area-inset-bottom)', `(${environment.safeAreaBottom})`);
  }
  source = source
    .replaceAll('calc(', '(')
    .replaceAll(/([\d.]+)dvh/gu, (_, amount: string) => `(${(Number(amount) * environment.viewportHeight) / 100})`)
    .replaceAll('px', '');
  return evaluate(source);
}

/** Evaluates + - * /, `min(a, b)` and parentheses over numbers. */
function evaluate(source: string): number {
  const tokens = source.match(/min|[\d.]+|[(),+\-*/]/gu) ?? [];
  let index = 0;
  const factor = (): number => {
    const token = tokens[index++];
    if (token === 'min') {
      index++;
      const first = sum();
      index++;
      const second = sum();
      index++;
      return Math.min(first, second);
    }
    if (token === '(') {
      const value = sum();
      index++;
      return value;
    }
    if (token === '-') {
      return -factor();
    }
    return Number(token);
  };
  const product = (): number => {
    let value = factor();
    while (tokens[index] === '*' || tokens[index] === '/') {
      value = tokens[index++] === '*' ? value * factor() : value / factor();
    }
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (tokens[index] === '+' || tokens[index] === '-') {
      value = tokens[index++] === '+' ? value + product() : value - product();
    }
    return value;
  };
  return sum();
}

/* Testing Library unmounts a test's tree after this file's `afterEach`, so a Terminal still mounted then reports its
 * close after the counters were cleared: clear them before each test too, so no test sees another's unmount. */
beforeEach(() => {
  terminal.mounted.mockClear();
  terminal.closed.mockClear();
});

afterEach(() => {
  state.drawerOpen = false;
  state.activeTab = 'viewer';
  state.activeSnapPoint = mobileDrawerOpenSnapPoint;
  state.flags = { machines: true, tauDebug: true };
  state.row = { attention: 0, conflicted: false, settings: 0, failed: 0 };
  state.isEditorReady = true;
  state.model = 'ready';
  state.listeners.clear();
  globalThis.history.replaceState(null, '', '/');
  state.generation += 1;
  vi.unstubAllGlobals();
  terminal.mounted.mockClear();
  terminal.closed.mockClear();
});

/* Vaul returns a closed drawer to its first snap point on a 500ms timer that outlives the test that closed it. Let the
 * last of those timers fire while the DOM environment is still up, or React's state update throws on a torn-down window. */
afterAll(async () => {
  await new Promise((resolve) => {
    setTimeout(resolve, 600);
  });
});

describe('ChatInterfaceMobile', () => {
  it('should preserve the Terminal across sheet hiding and surface switches until named Close', async () => {
    const viewport = Object.assign(new EventTarget(), {
      height: globalThis.innerHeight,
      offsetTop: 0,
      scale: 1,
    });
    vi.stubGlobal('visualViewport', viewport);
    const { unmount } = renderShell();
    expect(terminal.mounted).not.toHaveBeenCalled();
    act(() => {
      selectSurface('terminal');
    });
    const input = await screen.findByRole('textbox', { name: 'Shell session' });
    input.scrollIntoView = vi.fn();
    act(() => {
      input.focus();
      viewport.height = globalThis.innerHeight - 300;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByRole('dialog')).toHaveAttribute('data-keyboard', 'open');
    expect(screen.getByRole('dialog').style.getPropertyValue('--keyboard-frame-height')).toBe(`${viewport.height}px`);
    fireEvent.change(input, { target: { value: 'running shell state' } });
    expect(terminal.mounted).toHaveBeenCalledTimes(1);

    act(() => {
      screen.getByRole('region', { name: 'Terminal' }).focus();
    });
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-keyboard');
    fireEvent.keyDown(screen.getByRole('region', { name: 'Terminal' }), { key: 'Escape' });
    expect(state.drawerOpen).toBe(false);
    expect(screen.queryByRole('textbox', { name: 'Shell session' })).not.toBeInTheDocument();
    expect(terminal.closed).not.toHaveBeenCalled();
    act(() => {
      selectSurface('terminal');
    });
    expect(await screen.findByRole('textbox', { name: 'Shell session' })).toBe(input);
    expect(input).toHaveValue('running shell state');
    act(() => {
      input.focus();
    });
    expect(screen.getByRole('dialog')).toHaveAttribute('data-keyboard', 'open');

    act(() => {
      selectSurface('chat');
    });
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Shell session' })).not.toBeInTheDocument();
    expect(terminal.closed).not.toHaveBeenCalled();
    act(() => {
      selectSurface('terminal');
    });
    expect(await screen.findByRole('textbox', { name: 'Shell session' })).toBe(input);

    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal' }));
    expect(terminal.closed).toHaveBeenCalledTimes(1);
    expect(state.drawerOpen).toBe(false);
    act(() => {
      selectSurface('terminal');
    });
    expect(await screen.findByRole('textbox', { name: 'Shell session' })).toHaveValue('');
    expect(terminal.mounted).toHaveBeenCalledTimes(2);
    act(() => {
      selectSurface('viewer');
    });
    unmount();
    expect(terminal.closed).toHaveBeenCalledTimes(2);
  });

  it('should close a running Terminal on its named Close without asking', async () => {
    renderShell();
    act(() => {
      selectSurface('terminal');
    });
    const input = await screen.findByRole('textbox', { name: 'Shell session' });
    fireEvent.change(input, { target: { value: 'running shell state' } });

    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(terminal.closed).toHaveBeenCalledOnce();
    expect(state.drawerOpen).toBe(false);
    act(() => {
      selectSurface('terminal');
    });
    expect(await screen.findByRole('textbox', { name: 'Shell session' })).toHaveValue('');
    expect(terminal.mounted).toHaveBeenCalledTimes(2);
  });

  it('should name the open surface by its title, with no tab panel left pointing at a missing tab', async () => {
    state.drawerOpen = true;
    state.activeTab = 'revisions';
    renderShell();

    const surface = await screen.findByRole('region', { name: 'History' });
    expect(await within(surface).findByText('Revision list')).toBeInTheDocument();
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();
    for (const labelled of document.querySelectorAll('[aria-labelledby]')) {
      for (const id of labelled.getAttribute('aria-labelledby')!.split(' ')) {
        expect(
          document.querySelector(`[id="${id}"]`),
          `#${id} labels ${labelled.outerHTML.slice(0, 80)}`,
        ).not.toBeNull();
      }
    }
  });

  it.each([
    { width: 320, viewportHeight: 640, safeAreaTop: 0, safeAreaBottom: 0, snapPoint: mobileDrawerOpenSnapPoint },
    { width: 390, viewportHeight: 844, safeAreaTop: 0, safeAreaBottom: 34, snapPoint: mobileDrawerOpenSnapPoint },
    { width: 390, viewportHeight: 844, safeAreaTop: 0, safeAreaBottom: 34, snapPoint: 1 },
    { width: 320, viewportHeight: 640, safeAreaTop: 0, safeAreaBottom: 0, snapPoint: 0.25 },
    { width: 320, viewportHeight: 640, safeAreaTop: 0, safeAreaBottom: 0, snapPoint: 1 },
    // The installed iOS app: a 59px status bar above the viewport's top (G6).
    { width: 390, viewportHeight: 844, safeAreaTop: 59, safeAreaBottom: 34, snapPoint: mobileDrawerOpenSnapPoint },
    { width: 390, viewportHeight: 844, safeAreaTop: 59, safeAreaBottom: 34, snapPoint: 1 },
    // A browser tab: the viewport is short of the screen by Safari's bars, and half is half the screen.
    // Safari's top band is the screen less the page and its 97px bottom bar: 47px here (`browserTopBand`).
    {
      width: 390,
      viewportHeight: 700,
      safeAreaTop: 0,
      safeAreaBottom: 0,
      snapPoint: mobileDrawerOpenSnapPoint,
      screenHeight: 844,
      topBand: 47,
    },
  ])(
    'should end the open surface on the safe-area bottom over the hidden nav at $width×$viewportHeight (snap $snapPoint, insets $safeAreaTop/$safeAreaBottom px)',
    async ({ viewportHeight, safeAreaTop, safeAreaBottom, snapPoint, screenHeight = viewportHeight, topBand = 0 }) => {
      state.drawerOpen = true;
      state.activeTab = 'parameters';
      state.activeSnapPoint = snapPoint;
      renderShell();

      const surface = await screen.findByRole('region', { name: 'Parameters' });
      const drawer = surface.closest<HTMLElement>('[data-slot="drawer-content"]')!;
      const environment = { viewportHeight, safeAreaTop, safeAreaBottom, screenHeight, topBand };
      /* The sheet's box is the viewport capped by its `max-h`, standing on the screen bottom; vaul translates it down by
       * `(1 - snapPoint) × innerHeight`. Its 1px top border and the grabber row come first, then the surface. */
      const maxHeight = /data-\[vaul-drawer-direction=bottom\]:max-h-\[(\S+)\]/u.exec(drawer.className)?.[1];
      const box = Math.min(viewportHeight, resolveLength(maxHeight!, drawer.className, environment));
      /* Vaul takes the half detent moved up by the top inset's share (`useVaulSnapPoints`), which jsdom cannot measure,
       * so the test applies it here as the browser does. */
      const visibleHalf = Math.min(
        viewportHeight - (1 - snapPoint) * screenHeight + topBand,
        viewportHeight - safeAreaTop,
      );
      const vaulSnapPoint = snapPoint === 1 ? 1 : Math.min((visibleHalf + safeAreaTop) / viewportHeight, 0.9);
      const sheetTop = viewportHeight - box + (1 - vaulSnapPoint) * viewportHeight;
      const topBorder = drawer.classList.contains('data-[vaul-drawer-direction=bottom]:border-t') ? 1 : 0;
      const grabber = resolveLength('var(--drawer-handle-height)', drawer.className, environment);
      const surfaceBottom =
        sheetTop + topBorder + grabber + resolveLength(surface.style.height, drawer.className, environment);
      // OP50: the nav is hidden under the open drawer, which docks on the safe area.
      const safeAreaLine = viewportHeight - resolveLength('var(--nav-offset)', drawer.className, environment);

      // An 8px grabber row: its bar ends where the surface's header begins.
      expect(grabber).toBe(8);
      expect(topBorder).toBe(1);
      expect(surfaceBottom).toBeCloseTo(safeAreaLine);
      expect(safeAreaLine).toBe(viewportHeight - safeAreaBottom);
      // C2: at full the grabber is below the status bar; at a lower detent the sheet's top is at the same point on the
      // screen in a tab as in an installed app, and the sheet takes what remains.
      expect(sheetTop).toBeCloseTo(snapPoint === 1 ? safeAreaTop : viewportHeight - visibleHalf);
      // The viewer's padding is the sheet's visible height, so the two stay in step.
      const viewer = [...document.querySelectorAll<HTMLElement>('div')].find((element) =>
        element.style.paddingBottom.includes('dvh'),
      );
      expect(resolveLength(viewer!.style.paddingBottom, drawer.className, environment)).toBeCloseTo(
        viewportHeight - sheetTop,
      );
    },
  );

  /* OP26, OP50: the workbench drawer is docked, full width over the tab bar, which is hidden (not dimmed) while it is
   * open and shown again once it closes to the Model view. */
  it('should dock the open drawer over the hidden nav and show the nav again once it closes', async () => {
    state.drawerOpen = true;
    state.activeTab = 'parameters';
    renderShell();

    const surface = await screen.findByRole('region', { name: 'Parameters' });
    const drawer = surface.closest<HTMLElement>('[data-slot="drawer-content"]')!;
    expect(drawer).toHaveAttribute('data-placement', 'docked');
    expect(drawer.className).toContain('[--nav-height:0px]');
    expect(screen.queryByRole('navigation', { name: 'Workbench' })).toBeNull();
    expect(document.querySelector('nav[aria-label="Workbench"]')).toHaveAttribute('hidden');
    expect(document.querySelector('[data-slot="drawer-overlay"]')).toBeNull();

    act(() => {
      selectSurface('viewer');
    });
    await waitFor(() => {
      expect(screen.getByRole('navigation', { name: 'Workbench' })).toBeVisible();
    });
  });

  /* Only the grabber and the pane's header drag the workbench drawer, so the body's scrolling and gestures never move
   * it; and the drawer's own fill is the pane's surface, so the grabber row and header match the body. */
  it('should drag the workbench drawer from its header only and paint it the pane surface from the grabber down', async () => {
    state.drawerOpen = true;
    state.activeTab = 'chat';
    renderShell();

    const surface = await screen.findByRole('region', { name: 'Chat' });
    const drawer = surface.closest<HTMLElement>('[data-slot="drawer-content"]')!;
    // A handle-only drawer's grabber is the height slider; the pane's header is a grab strip of its own (`PaneHeader`).
    expect(within(drawer).getByRole('slider', { name: 'Drawer height' })).toHaveAttribute('data-slot', 'drawer-handle');
    expect(drawer).toHaveClass('[--drawer-surface:color-mix(in_srgb,var(--sidebar-background)_50%,var(--background))]');
    // The site's surface replaces the primitive's default ground, never both, and no pane swaps it for its own.
    expect(drawer).not.toHaveClass('[--drawer-surface:var(--drawer-ground)]');
    expect(drawer.className).not.toContain('parameters-panel-body');
    // Inside the drawer a pane's own grounds resolve to that surface, so header and content cannot differ (Rule 6a).
    expect(surface).toHaveClass('[--background:var(--drawer-surface)]', '[--sidebar-background:var(--drawer-surface)]');
  });

  /* OP83: the chat fills the drawer, so the composer's pinned slot holds the visible bottom; other surfaces take the
   * detent's visible height. */
  it('should give the chat the whole drawer for its pinned composer', async () => {
    state.drawerOpen = true;
    state.activeTab = 'chat';
    renderShell();

    const surface = await screen.findByRole('region', { name: 'Chat' });
    expect(surface.style.height).toBe('');
    expect(surface).toHaveClass('flex-1');
  });

  /* A stylesheet with a precedence suspends its nearest boundary until it loads. First rendered under the session gate
   * (the viewer's dock), it suspended the layout's boundary above the gate after the session was acquired, and the hide
   * disposed the session (docs/research/phone-open-chat-session-restart.md). The layout loads it itself, as the desktop
   * layout does, so it holds the layout's first render instead. */
  it('should load the docks’ stylesheet with the layout, outside the session gate', () => {
    renderShell();

    const sheet = screen.getByTestId('dockview-styles');
    expect(screen.getByTestId('session-gate').contains(sheet)).toBe(false);
  });

  /* OP11 and S1 of `docs/research/app-styling-performance.md`: the nav's own owner reads the soft keyboard and hides the
   * nav under it, so no rule on `:root` tests the drawers (I7). The keyboard covers the bar wherever the field is. */
  it('should hide the nav while a soft keyboard is up, whatever field has it, and bring it back once it goes', () => {
    const viewport = Object.assign(new EventTarget(), { height: globalThis.innerHeight, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    state.drawerOpen = false;
    state.activeTab = 'viewer';
    renderShell();

    const dock = document.querySelector('[data-slot="mobile-navigation-dock"]');
    expect(dock).not.toBeNull();
    expect(dock).toHaveClass('data-[keyboard=open]:hidden');
    expect(dock).not.toHaveAttribute('data-keyboard');
    act(() => {
      viewport.height = globalThis.innerHeight - 300;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(dock).toHaveAttribute('data-keyboard', 'open');
    expect(dock?.className).not.toContain(':has(');
    act(() => {
      viewport.height = globalThis.innerHeight;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(dock).not.toHaveAttribute('data-keyboard');
  });

  it('should run the model under the floating nav, lifting the viewer dock above it, while no surface is open', () => {
    state.drawerOpen = false;
    state.activeTab = 'viewer';
    renderShell();

    const viewerBox = screen.getByRole('button', { name: 'Viewer controls' }).parentElement!;
    expect(viewerBox.style.paddingBottom).toBe('0px');
    expect(viewerBox).toHaveClass('[&_[data-slot=viewer-controls-dock]]:mb-(--nav-offset)');
    expect(viewerBox.parentElement).toHaveClass('[--nav-offset:calc(var(--nav-height)_+_var(--nav-gap))]');
  });

  /* Progressive Loading Policy rules 17 and 21: a sheet at full covers the viewer, which is inert there, so the sheet
   * says the viewer's failure, whatever it shows: here the open chat, while the model's files failed. */
  it('should say the covered viewer’s failure over an open chat, and make the viewer inert', async () => {
    state.model = 'filesFailed';
    state.activeTab = 'chat';
    state.drawerOpen = true;
    state.activeSnapPoint = 1;
    renderShell();

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Couldn’t download model files');
    expect(within(notice).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument();
    expect(screen.getByText('Viewer controls').closest('[inert]')).not.toBeNull();
  });

  it('should leave the failure to the viewer while the sheet rests at half', async () => {
    state.model = 'filesFailed';
    state.activeTab = 'chat';
    state.drawerOpen = true;
    state.activeSnapPoint = mobileDrawerOpenSnapPoint;
    renderShell();

    await screen.findByRole('textbox', { name: 'Message' });
    expect(document.querySelector('[data-slot=covering-sheet-notice]')).toBeNull();
    expect(screen.getByText('Viewer controls').closest('[inert]')).toBeNull();
  });

  it('should keep the viewer accessible while the docked panel opens and closes', async () => {
    state.drawerOpen = false;
    renderShell();

    expect(screen.getByRole('button', { name: 'Viewer controls' })).toBeInTheDocument();

    setDrawerOpen(true);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Viewer controls' })).toBeInTheDocument();
    });
    expect(screen.getByText('Viewer controls').closest('[aria-hidden]')).toBeNull();
    expect(document.querySelector('[data-slot=drawer-overlay]')).toBeNull();

    setDrawerOpen(false);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Viewer controls' })).toBeInTheDocument();
    });
    expect(screen.getByText('Viewer controls').closest('[aria-hidden]')).toBeNull();
  });

  it('should move the viewer box in one step instead of animating its size through every frame', () => {
    // Every intermediate size reallocates the canvas and all of its render targets.
    state.drawerOpen = false;
    renderShell();

    const viewerBox = screen.getByRole('button', {
      name: 'Viewer controls',
    }).parentElement!;

    expect(viewerBox.className).not.toMatch(/(?:^|\s)transition(?:-|\s|$)/u);
    expect(viewerBox.style.transition).toBe('');
  });

  /** What each registry pane shows on a phone: its desktop title, and the body the desktop registers. */
  const paneBodies = {
    browser: 'Browse in Tau desktop',
    parameters: 'Parameter form',
    kinematics: 'Joint list',
    files: 'File tree',
    model: 'Component tree',
    print: 'Machine list',
    revisions: 'Revision list',
    agents: 'Agent list',
    jobs: 'Job list',
    export: 'Export formats',
    share: 'Share settings',
    details: 'Project details',
    kernel: 'Kernel spans',
    console: 'Console log',
    terminal: 'Shell session',
  } as const satisfies Record<WorkbenchPanelId, string>;
  const paneTitles = {
    browser: 'Browser',
    parameters: 'Parameters',
    kinematics: 'Kinematics',
    files: 'Files',
    model: 'Model tree',
    print: 'Print',
    revisions: 'History',
    agents: 'Agents',
    jobs: 'Jobs',
    export: 'Export',
    share: 'Share',
    details: 'Details',
    kernel: 'Telemetry',
    console: 'Console',
    terminal: 'Terminal',
  } as const satisfies Record<WorkbenchPanelId, string>;

  it.each(Object.keys(paneBodies) as WorkbenchPanelId[])(
    'should open the %s registry pane in the sheet with its own body (I1)',
    async (panel) => {
      state.drawerOpen = true;
      state.activeTab = mobilePanelByWorkbenchPanel[panel];
      renderShell();

      const surface = await screen.findByRole('region', { name: paneTitles[panel] });
      expect(await within(surface).findByText(paneBodies[panel])).toBeInTheDocument();
    },
  );

  it.each([
    ['model-tree', 'Model tree'],
    ['kinematics', 'Kinematics'],
    ['print', 'Print'],
    ['browser', 'Browser'],
    ['agents', 'Agents'],
    ['jobs', 'Jobs'],
    ['kernel', 'Telemetry'],
    ['console', 'Console'],
    ['share', 'Share'],
  ])(
    'should give the %s pane a title and a Close named after it that returns to the model (D4, I6)',
    async (id, title) => {
      state.drawerOpen = true;
      state.activeTab = id;
      renderShell();

      const surface = await screen.findByRole('region', { name: title });
      expect(within(surface).getByRole('heading', { name: title })).toBeInTheDocument();
      fireEvent.click(within(surface).getByRole('button', { name: `Close ${title}` }));

      await waitFor(() => {
        expect(screen.queryByRole('region', { name: title })).not.toBeInTheDocument();
      });
      expect(state.activeTab).toBe('viewer');
    },
  );

  it('should give the phone Share pane one visible title, hiding the share frame heading (PN-SHR-1)', async () => {
    state.drawerOpen = true;
    state.activeTab = 'share';
    renderShell();

    const surface = await screen.findByRole('region', { name: 'Share' });
    /* The share frame is a lazy chunk: wait for it, not only for the sheet's surface, which is there at once. */
    const frameTitle = await within(surface).findByRole('heading', { name: 'Share project' });
    // Jsdom applies no Tailwind; the wrapper's rule is what hides the frame heading on the phone.
    expect(frameTitle.closest('[class*="[&_[data-slot=share-pane-title]]:hidden"]')).not.toBeNull();
    expect(within(surface).getByRole('region', { name: 'Share project' })).toBeInTheDocument();
  });

  it('should show the desktop refusal for Telemetry and Console while debug mode is off', async () => {
    state.flags.tauDebug = false;
    state.drawerOpen = true;
    state.activeTab = 'console';
    renderShell();

    const surface = await screen.findByRole('region', { name: 'Console' });
    expect(within(surface).getByText('Console requires debug mode.')).toBeInTheDocument();
    expect(within(surface).queryByText('Console log')).not.toBeInTheDocument();
  });

  it('should move focus to the surface a person opens from the nav, and back to the Model when Escape closes it', async () => {
    renderShell();
    const navigation = screen.getByRole('navigation', { name: 'Workbench' });
    const parameters = within(navigation).getByRole('button', { name: 'Parameters' });
    parameters.focus();
    act(() => {
      fireEvent.click(parameters);
    });

    const surface = await screen.findByRole('region', { name: 'Parameters' });
    await waitFor(() => {
      expect(surface).toHaveFocus();
    });

    fireEvent.keyDown(surface, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Parameters' })).not.toBeInTheDocument();
    });
    expect(within(navigation).getByRole('button', { name: 'Model' })).toHaveFocus();
    expect(within(navigation).getByRole('button', { name: 'Model' })).toHaveAttribute('aria-current', 'page');
  });

  it('should hand focus to a surface chosen from All, not back to All', async () => {
    renderShell();
    const navigation = screen.getByRole('navigation', { name: 'Workbench' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'All' }));
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'All surfaces' })).getByRole('button', { name: 'Agents' }),
    );

    const surface = await screen.findByRole('region', { name: 'Agents' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'All surfaces' })).not.toBeInTheDocument();
    });
    expect(surface).toHaveFocus();
  });

  it('should not take focus for a surface restored from storage', async () => {
    state.drawerOpen = true;
    state.activeTab = 'agents';
    renderShell();

    const surface = await screen.findByRole('region', { name: 'Agents' });
    expect(surface).not.toHaveFocus();
  });

  it('should leave Escape in a text field to the field and keep the sheet open', async () => {
    state.drawerOpen = true;
    state.activeTab = 'chat';
    renderShell();

    const message = await screen.findByRole('textbox', { name: 'Message' });
    message.focus();
    fireEvent.keyDown(message, { key: 'Escape' });

    expect(screen.getByRole('region', { name: 'Chat' })).toBeInTheDocument();
    expect(state.activeTab).toBe('chat');
  });

  it('should raise the sheet from half when a decision makes the fixed rows outgrow it (I5)', async () => {
    const observers: Array<() => void> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        public constructor(callback: () => void) {
          observers.push(callback);
        }
        public observe(): void {
          // The test drives the callback itself.
        }
        public disconnect(): void {
          // Re-observing disconnects first; the callbacks stay registered for the test to drive.
        }
      },
    );
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = mobileDrawerOpenSnapPoint;
    renderShell();

    const surface = await screen.findByRole('region', { name: 'Jobs' });
    const content = surface.querySelector<HTMLElement>('[data-slot=floating-panel-content]')!;
    Object.defineProperty(content, 'clientHeight', { configurable: true, value: 120 });
    Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 120 });
    act(() => {
      for (const observer of observers) {
        observer();
      }
    });
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    // A surface that merely holds more than half shows scrolls there: it never raises itself.
    Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 260 });
    act(() => {
      for (const observer of observers) {
        observer();
      }
    });
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    // A decision lands above the composer: the fixed rows outgrow half.
    const approval = document.createElement('div');
    approval.dataset['decision'] = 'approval';
    approval.dataset['decisionId'] = 'approval-1';
    content.append(approval);
    act(() => {
      for (const observer of observers) {
        observer();
      }
    });
    expect(state.activeSnapPoint).toBe(1);
  });

  /** Stub the ResizeObserver and hand back a driver that runs every registered callback, as a content change would. */
  const driveableObservers = (): (() => void) => {
    const observing = new Set<() => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly #callback: () => void;
        public constructor(callback: () => void) {
          this.#callback = callback;
        }
        public observe(): void {
          // The test drives the callback itself, for observers still observing.
          observing.add(this.#callback);
        }
        public disconnect(): void {
          observing.delete(this.#callback);
        }
      },
    );
    return () => {
      act(() => {
        // oxlint-disable-next-line unicorn/no-useless-spread -- a callback re-observes, which re-adds it to the set mid-loop.
        for (const observer of [...observing]) {
          observer();
        }
      });
    };
  };
  const rect = (top: number, bottom: number): DOMRect =>
    DOMRect.fromRect({ x: 0, y: top, width: 300, height: bottom - top });
  /** A scroller in the open Jobs surface whose fixed rows fit; `scrolled` puts it away from where it rests. */
  const scrollerInSurface = async (
    options: Readonly<{ tray?: boolean; box: DOMRect; scrolled?: boolean }>,
  ): Promise<HTMLElement> => {
    const surface = await screen.findByRole('region', { name: 'Jobs' });
    const content = surface.querySelector<HTMLElement>('[data-slot=floating-panel-content]')!;
    Object.defineProperty(content, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 300 });
    const scroller = document.createElement(options.tray ? 'ul' : 'div');
    if (options.tray) {
      scroller.dataset['scrollRest'] = 'start';
    }
    scroller.style.overflowY = 'auto';
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: options.box.height });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: options.box.height + 400 });
    // The tray rests at its top, a transcript at its end.
    const rest = options.tray ? 0 : 400;
    scroller.scrollTop = options.scrolled ? (options.tray ? 200 : 100) : rest;
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(options.box);
    content.append(scroller);
    return scroller;
  };
  const decision = (
    scroller: HTMLElement,
    attributes: Readonly<Record<string, string>>,
    box: (snapPoint: number | string) => DOMRect,
  ): HTMLElement => {
    const element = document.createElement('div');
    for (const [name, value] of Object.entries(attributes)) {
      element.setAttribute(name, value);
    }
    element.textContent = 'Refused once.';
    vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() => box(state.activeSnapPoint));
    scroller.append(element);
    return element;
  };

  it('should raise the sheet from half when the resting transcript cuts off a run failure (I5, PN-CHAT-7)', async () => {
    const drive = driveableObservers();
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = mobileDrawerOpenSnapPoint;
    renderShell();
    const transcript = await scrollerInSurface({ box: rect(40, 140) });
    // At half the failure runs past the transcript's foot; at full the transcript holds it.
    decision(transcript, { 'data-decision': 'run-error', 'data-decision-id': 'run-error-1' }, (point) =>
      point === mobileDrawerOpenSnapPoint ? rect(100, 180) : rect(60, 120),
    );

    drive();
    expect(state.activeSnapPoint).toBe(1);
  });

  it('should re-check on a scroll, at most every 100ms, while a list settles at its end (I5)', async () => {
    driveableObservers();
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = mobileDrawerOpenSnapPoint;
    renderShell();
    // Still settling: the transcript is short of its end, so the failure below its foot is not the detent's doing.
    const transcript = await scrollerInSurface({ box: rect(40, 140), scrolled: true });
    decision(transcript, { 'data-decision': 'run-error', 'data-decision-id': 'run:r1:1' }, (point) =>
      point === mobileDrawerOpenSnapPoint ? rect(100, 180) : rect(60, 120),
    );
    await act(async () => {
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
    });
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // The list reaches its end over a few scrolls; the check runs once, 100ms after the first.
      transcript.scrollTop = 400;
      fireEvent.scroll(transcript);
      fireEvent.scroll(transcript);
      act(() => {
        vi.advanceTimersByTime(99);
      });
      expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(state.activeSnapPoint).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('should not count the closed sheet returning to its first detent as the person moving it (I5)', async () => {
    const drive = driveableObservers();
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = 1;
    renderShell();
    await scrollerInSurface({ box: rect(40, 140) });
    drive();

    // Closed with Escape, the sheet goes back to its first detent on Vaul's own timer: not a move the person made.
    fireEvent.keyDown(screen.getByRole('region', { name: 'Jobs' }), { key: 'Escape' });
    expect(state.drawerOpen).toBe(false);
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 600);
      });
    });

    // Reopened at half with a decision whose rows no longer fit there, which the person never chose: the sheet rises.
    act(() => {
      state.activeSnapPoint = mobileDrawerOpenSnapPoint;
      selectSurface('jobs');
    });
    const transcript = await scrollerInSurface({ box: rect(40, 140) });
    decision(transcript, { 'data-decision': 'approval', 'data-decision-id': 'approval-1' }, () => rect(60, 120));
    Object.defineProperty(transcript.parentElement!, 'scrollHeight', { configurable: true, value: 360 });
    drive();
    expect(state.activeSnapPoint).toBe(1);
  });

  it('should retire a settled approval only once no copy of it still waits (I5)', async () => {
    const drive = driveableObservers();
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = 1;
    renderShell();
    const grabber = screen.getByRole('slider', { name: 'Drawer height' });
    const tray = await scrollerInSurface({ tray: true, box: rect(200, 260) });
    const atHalf = (point: number | string): DOMRect =>
      point === mobileDrawerOpenSnapPoint ? rect(210, 330) : rect(205, 255);
    const waiting = { 'data-decision': 'approval', 'data-decision-id': 'approval:i1', 'data-decision-state': 'open' };
    const settled = { 'data-decision-id': 'approval:i1', 'data-decision-state': 'settled' };
    // The banner's copy and the message's copy of one approval.
    const banner = decision(tray, waiting, atHalf);
    const message = decision(tray, waiting, atHalf);
    drive();
    fireEvent.keyDown(grabber, { key: 'Home' });
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    // The message's copy settles first; the banner's still waits, still acknowledged.
    delete message.dataset['decision'];
    message.dataset['decisionState'] = 'settled';
    drive();
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    // Both settled: the identity retires, so the same approval waiting again is a new decision.
    banner.remove();
    message.remove();
    decision(tray, settled, () => rect(0, 0));
    drive();
    decision(tray, waiting, atHalf);
    drive();
    expect(state.activeSnapPoint).toBe(1);
  });

  it('should keep a detent chosen on Chat after the person moves the sheet on another surface (I5)', async () => {
    const drive = driveableObservers();
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = 1;
    renderShell();
    const grabber = screen.getByRole('slider', { name: 'Drawer height' });
    const tray = await scrollerInSurface({ tray: true, box: rect(200, 260) });
    const atHalf = (point: number | string): DOMRect =>
      point === mobileDrawerOpenSnapPoint ? rect(210, 330) : rect(205, 255);
    const question = decision(tray, { 'data-ask-id': 'ask-1', 'data-ask-state': 'open' }, atHalf);
    drive();
    fireEvent.keyDown(grabber, { key: 'Home' });
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    // Another surface, without the question: the person moves the sheet up and back down there.
    question.remove();
    fireEvent.keyDown(grabber, { key: 'End' });
    expect(state.activeSnapPoint).toBe(1);
    fireEvent.keyDown(grabber, { key: 'Home' });
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    // Back on Chat, the same question is still the one they moved the sheet below.
    decision(tray, { 'data-ask-id': 'ask-1', 'data-ask-state': 'open' }, atHalf);
    drive();
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);
  });

  it.each<Readonly<{ name: string; scrolled: boolean; attributes: Readonly<Record<string, string>>; box: DOMRect }>>([
    {
      // Scrolled up past the failure: it sits below the transcript's foot, but the person put it there.
      name: 'a failure the person scrolled past',
      scrolled: true,
      attributes: { 'data-decision': 'run-error', 'data-decision-id': 'run-error-1' },
      box: rect(150, 210),
    },
    {
      // At rest, but not displayed: a zero box is not cut off.
      name: 'a failure with no box',
      scrolled: false,
      attributes: { 'data-decision': 'run-error', 'data-decision-id': 'run-error-1' },
      box: rect(0, 0),
    },
    {
      // A job's outcome or a form error is a record a person scrolls through, never a reason to move the sheet.
      name: 'an alert that is no decision',
      scrolled: false,
      attributes: { role: 'alert' },
      box: rect(100, 200),
    },
  ])('should hold the detent for $name (I5)', async ({ scrolled, attributes, box }) => {
    const drive = driveableObservers();
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = mobileDrawerOpenSnapPoint;
    renderShell();
    const transcript = await scrollerInSurface({ box: rect(40, 140), scrolled });
    decision(transcript, attributes, () => box);

    drive();
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);
  });

  it('should keep a failure acknowledged while its text changes, and raise for the same words as a new failure (I5)', async () => {
    const drive = driveableObservers();
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = 1;
    renderShell();
    const transcript = await scrollerInSurface({ box: rect(40, 140) });
    const atHalf = (point: number | string): DOMRect =>
      point === mobileDrawerOpenSnapPoint ? rect(100, 180) : rect(60, 120);
    const failure = decision(transcript, { 'data-decision': 'run-error', 'data-decision-id': 'run-error-1' }, atHalf);
    failure.textContent = 'Rate limited. Retrying in 30s.';
    drive();
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Drawer height' }), { key: 'Home' });
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    // A countdown rewrites the card every second: still the failure the person moved the sheet below.
    failure.textContent = 'Rate limited. Retrying in 29s.';
    drive();
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    // Try again fails the same way: the same words, a new failure.
    failure.remove();
    const again = decision(transcript, { 'data-decision': 'run-error', 'data-decision-id': 'run-error-2' }, atHalf);
    again.textContent = 'Rate limited. Retrying in 29s.';
    drive();
    expect(state.activeSnapPoint).toBe(1);
  });

  it('should keep the fixed rows acknowledged when an empty failure marker has no box (I5)', async () => {
    const drive = driveableObservers();
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = 1;
    renderShell();
    const transcript = await scrollerInSurface({ box: rect(40, 140) });
    const content = transcript.parentElement!;
    Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 360 });
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Drawer height' }), { key: 'Home' });
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    decision(transcript, { 'data-decision': 'run-error', 'data-decision-id': 'run-error-1' }, () => rect(0, 0));
    drive();
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);
  });

  it('should raise the sheet from half to full when the resting tray cuts off a waiting question (I5, WB-09)', async () => {
    const drive = driveableObservers();
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = mobileDrawerOpenSnapPoint;
    renderShell();
    const tray = await scrollerInSurface({ tray: true, box: rect(200, 350) });
    // An answered question past the tray's foot is a record, not a decision.
    decision(tray, { 'data-ask-id': 'ask-0', 'data-ask-state': 'settled' }, () => rect(210, 420));
    drive();
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    // A waiting question's answers past the resting tray's foot: the sheet rises rather than scroll them away.
    decision(tray, { 'data-ask-id': 'ask-1', 'data-ask-state': 'open' }, (point) =>
      point === 1 ? rect(210, 340) : rect(210, 420),
    );
    drive();
    expect(state.activeSnapPoint).toBe(1);
  });

  it('should hold the detent while one copy of a waiting question is wholly shown (I5)', async () => {
    const drive = driveableObservers();
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = mobileDrawerOpenSnapPoint;
    renderShell();
    // The transcript, resting at its end, cuts off the question's card; the tray shows the same question whole.
    const transcript = await scrollerInSurface({ box: rect(40, 140) });
    const tray = await scrollerInSurface({ tray: true, box: rect(150, 300) });
    // Both copies land together, as one render puts them on screen.
    decision(transcript, { 'data-ask-id': 'ask-1', 'data-ask-state': 'open' }, () => rect(100, 200));
    const trayCopy = decision(tray, { 'data-ask-id': 'ask-1', 'data-ask-state': 'open' }, () => rect(160, 280));
    drive();
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    // Both copies cut off: the question is folded away, and the sheet rises.
    vi.mocked(trayCopy.getBoundingClientRect).mockImplementation(() =>
      state.activeSnapPoint === 1 ? rect(160, 280) : rect(160, 340),
    );
    drive();
    expect(state.activeSnapPoint).toBe(1);
  });

  it('should hold a detent the person chooses below a waiting question, until a new decision arrives (I5)', async () => {
    const drive = driveableObservers();
    state.drawerOpen = true;
    state.activeTab = 'jobs';
    state.activeSnapPoint = 1;
    renderShell();
    const tray = await scrollerInSurface({ tray: true, box: rect(200, 260) });
    decision(tray, { 'data-ask-id': 'ask-1', 'data-ask-state': 'open' }, (point) =>
      point === 1 ? rect(205, 255) : rect(210, 330),
    );
    drive();
    expect(state.activeSnapPoint).toBe(1);

    // The person takes the sheet down to half: the question no longer fits, and the sheet stays where they put it.
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Drawer height' }), { key: 'Home' });
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);
    drive();
    drive();
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    // A second question arrives and is cut off: that one has not been seen, so the sheet rises for it.
    decision(tray, { 'data-ask-id': 'ask-2', 'data-ask-state': 'open' }, (point) =>
      point === mobileDrawerOpenSnapPoint ? rect(240, 320) : rect(205, 255),
    );
    drive();
    expect(state.activeSnapPoint).toBe(1);
  });

  it.each([
    [{ attention: 1, conflicted: false, settings: 0, failed: 0 }, 'A chat needs you'],
    [{ attention: 3, conflicted: true, settings: 0, failed: 0 }, '2 chats need you'],
    [{ attention: 0, conflicted: false, settings: 0, failed: 1 }, 'A chat failed'],
  ])('should cue Chat from the project status %o while another surface has the sheet', (row, description) => {
    state.row = row;
    state.drawerOpen = true;
    state.activeTab = 'parameters';
    renderShell();

    // The open drawer hides the nav (OP50); the cue is there for when it closes to the Model view.
    const chat = document.querySelector<HTMLElement>('nav[aria-label="Workbench"] [data-destination="chat"]')!;
    expect(chat.closest('nav')).toHaveAttribute('hidden');
    expect(document.querySelector(`#${CSS.escape(chat.getAttribute('aria-describedby')!)}`)).toHaveTextContent(
      description,
    );
  });

  it('should not cue Chat for a checkout conflict or settings issue alone, which the status line owns (I4)', () => {
    state.row = { attention: 2, conflicted: true, settings: 1, failed: 0 };
    renderShell();

    const chat = within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'Chat' });
    expect(chat).not.toHaveAccessibleDescription();
  });

  it('should leave the height alone when the pane title is tapped; only the grabber changes detent (T1)', async () => {
    state.drawerOpen = true;
    state.activeTab = 'agents';
    state.activeSnapPoint = mobileDrawerOpenSnapPoint;
    renderShell();

    const surface = await screen.findByRole('region', { name: 'Agents' });
    fireEvent.click(within(surface).getByRole('heading', { name: 'Agents' }));
    fireEvent.click(within(surface).getByRole('heading', { name: 'Agents' }));
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);

    const grabber = screen.getByRole('slider', { name: 'Drawer height' });
    fireEvent.keyDown(grabber, { key: 'End' });
    expect(state.activeSnapPoint).toBe(1);
    fireEvent.keyDown(grabber, { key: 'Home' });
    expect(state.activeSnapPoint).toBe(mobileDrawerOpenSnapPoint);
    expect(screen.getByRole('region', { name: 'Agents' })).toBeInTheDocument();
  });
});

/**
 * Records the sheet's first frame. A browser first styles the sheet with the attributes it was inserted with: Radix's
 * Presence reads its style in an effect before vaul writes the sheet's detent inline, so a transition then runs from
 * that first position. Flushing every effect under `act` would hide that frame from the DOM, but mutation records keep
 * each attribute's value before its first change, so the frame is rebuilt from them.
 */
function watchSheetFrames(): { readonly firstFrame: () => string; readonly restingFrame: () => string } {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => {
    records.push(...batch);
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true });
  const sheet = (): HTMLElement => {
    const element = document.querySelector<HTMLElement>('[data-vaul-drawer]');
    if (!element) {
      throw new Error('No sheet on screen');
    }
    return element;
  };
  return {
    firstFrame(): string {
      records.push(...observer.takeRecords());
      observer.disconnect();
      const element = sheet();
      const inserted = records.findLastIndex((record) =>
        [...record.addedNodes].some((node) => node === element || node.contains(element)),
      );
      const frame = element.cloneNode(false) as HTMLElement;
      const restored = new Set<string>();
      for (const record of records.slice(inserted + 1)) {
        const name = record.attributeName;
        if (record.target !== element || name === null || restored.has(name)) {
          continue;
        }
        restored.add(name);
        if (record.oldValue === null) {
          frame.removeAttribute(name);
        } else {
          frame.setAttribute(name, record.oldValue);
        }
      }
      element.parentElement!.append(frame);
      const transform = sheetOffset(frame);
      frame.remove();
      return transform;
    },
    restingFrame: () => sheetOffset(sheet()),
  };
}

/** The sheet's vertical offset as its styles paint it, with each `var()` read from its inline custom properties. */
function sheetOffset(element: HTMLElement): string {
  let { transform } = getComputedStyle(element);
  for (let depth = 0; transform.includes('var('); depth++) {
    if (depth > 10) {
      throw new Error(`Unresolved transform: ${transform}`);
    }
    transform = transform.replace(
      /var\((--[\w-]+)(?:,\s*([^()]*))?\)/u,
      (_, name: string, fallback?: string) => element.style.getPropertyValue(name) || (fallback ?? ''),
    );
  }
  const offset = /translate3d\(\s*0\s*,\s*([^,]+?)\s*,/u.exec(transform)?.[1];
  if (offset === undefined) {
    throw new Error(`No vertical offset in ${transform}`);
  }
  return offset;
}

describe('ChatInterfaceMobile on load', () => {
  it('should paint the workspace in its final state with no fade-in (U9)', () => {
    state.drawerOpen = true;
    state.activeTab = 'chat';
    renderShell();

    const shell = screen.getByRole('button', { name: 'Viewer controls' }).parentElement!.parentElement!;
    expect(shell.className).not.toMatch(/(?:^|\s)(?:animate-in|fade-in[\w-]*)(?:\s|$)/u);
  });

  it.each([
    ['open as the workspace mounts', true],
    ['restored from storage after the workspace mounts', false],
  ])(
    'should paint a sheet %s where it rests, with no slide up from below the screen (M3)',
    async (_, isOpenAtMount) => {
      const frames = watchSheetFrames();
      state.drawerOpen = isOpenAtMount;
      state.activeTab = isOpenAtMount ? 'chat' : 'viewer';
      renderShell();
      if (!isOpenAtMount) {
        act(() => {
          state.activeTab = 'chat';
          state.drawerOpen = true;
          notify();
        });
      }

      await screen.findByRole('textbox', { name: 'Message' });
      const resting = frames.restingFrame();
      expect(resting).toMatch(/^\d+(?:\.\d+)?px$/u);
      expect(frames.firstFrame()).toBe(resting);
    },
  );

  it('should still slide up a sheet the person opens after it closes, keeping the typed draft until then (H-I2)', async () => {
    state.drawerOpen = true;
    state.activeTab = 'chat';
    renderShell();
    const composer = await screen.findByRole('textbox', { name: 'Message' });
    fireEvent.change(composer, { target: { value: 'half-typed draft' } });

    expect(composer).toHaveValue('half-typed draft');

    act(() => {
      selectSurface('viewer');
    });
    const frames = watchSheetFrames();
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'Chat' }),
    );

    await screen.findByRole('textbox', { name: 'Message' });
    expect(frames.restingFrame()).toMatch(/^\d+(?:\.\d+)?px$/u);
    expect(frames.firstFrame()).toBe('100%');
  });

  it('should slide up the first sheet the person opens from the model', async () => {
    renderShell();
    const frames = watchSheetFrames();
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Workbench' })).getByRole('button', { name: 'Chat' }),
    );

    await screen.findByRole('textbox', { name: 'Message' });
    expect(frames.restingFrame()).toMatch(/^\d+(?:\.\d+)?px$/u);
    expect(frames.firstFrame()).toBe('100%');
  });

  // A15c: the phone frame's hint and its hand-over to the live sheet.
  it('should remember the surface for the next load once the editor state has loaded, not before', () => {
    globalThis.history.replaceState(null, '', '/w/home/one');
    globalThis.localStorage.clear();
    state.isEditorReady = false;
    state.activeTab = 'chat';
    state.drawerOpen = true;
    const { container } = renderShell();
    const workspace = (): Element => container.querySelector('[data-mobile-workspace]')!;

    expect(readPhoneFrameHint('home/one')).toBeUndefined();
    expect(workspace()).toHaveAttribute('data-mobile-workspace', 'opening');
    /* Drawn at the default surface but not shown: the phone frame stands in until the stored layout is read. */
    expect(workspace().className).toContain('data-[mobile-workspace=opening]:invisible');
    /* Beside the hidden workspace, not in it, so assistive technology hears it. */
    expect(workspace()).not.toContainElement(screen.getByRole('status', { name: 'Opening project' }));

    /* The frame's composer box keeps the text until the shown workspace's composer adopts it (Staging QA 2026-11-27). */
    expect(workspace()).not.toHaveAttribute('data-mobile-tab');
    const composer = screen.queryByRole('textbox', { name: 'Message' });
    if (composer !== null) {
      expect(composer).toHaveAttribute('data-hand-off-revealed', 'false');
    }

    act(() => {
      state.isEditorReady = true;
      notify();
    });
    expect(readPhoneFrameHint('home/one')).toEqual({ tab: 'chat', snap: mobileDrawerOpenSnapPoint });
    expect(workspace()).toHaveAttribute('data-mobile-workspace', 'ready');
    expect(workspace()).toHaveAttribute('data-mobile-tab', 'chat');
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAttribute('data-hand-off-revealed', 'true');
    expect(screen.queryByRole('status', { name: 'Opening project' })).toBeNull();

    act(() => {
      selectSurface('editor');
    });
    expect(readPhoneFrameHint('home/one')).toEqual({ tab: 'editor', snap: mobileDrawerOpenSnapPoint });
    expect(workspace()).toHaveAttribute('data-mobile-tab', 'editor');
  });
});
