// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from '@testing-library/user-event';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';
import { phoneLineToolCount, ViewerControls } from '#cad/viewer-controls.jsx';
import type { ViewerControlsProps } from '#cad/viewer-controls.jsx';
import { ViewerToolButton } from '#cad/section-view-control.jsx';
import { CommentPinsProvider } from '#cad/comment-pins.jsx';
import type { CommentPinsHost } from '#cad/comment-pins.jsx';

const mocks = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => mocks.isMobile }));
vi.mock('#cad/viewer-settings.jsx', () => ({
  ViewerSettings: () => <button type='button' aria-label='Viewer settings' />,
}));

let actor: Actor<typeof graphicsMachine> | undefined;

afterEach(() => {
  actor?.stop();
  actor = undefined;
  mocks.isMobile = false;
});

function renderBar(
  mobileAction?: React.ReactNode,
  props?: Omit<ViewerControlsProps, 'mobileAction'>,
  host?: CommentPinsHost,
): void {
  actor = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: {} },
  ).start();
  render(
    <KeyboardProvider>
      <TooltipProvider>
        <GraphicsProvider graphicsRef={actor}>
          <CommentPinsProvider host={host}>
            <ViewerControls mobileAction={mobileAction} {...props} />
          </CommentPinsProvider>
        </GraphicsProvider>
      </TooltipProvider>
    </KeyboardProvider>,
  );
}

const controlNames = (): string[] =>
  within(screen.getByRole('group', { name: 'Viewer controls' }))
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? button.textContent);

const arAction = <button type='button' aria-label='View in your space' />;

describe('ViewerControls controls line', () => {
  it('starts with Section and holds no grid readout: the grid size and units are in Viewer settings', () => {
    renderBar();
    const names = controlNames();
    expect(names[0]).toBe('Section view');
    expect(names.filter((name) => /grid|\bmm\b/iu.test(name))).toEqual([]);
    expect(names.at(-1)).toBe('Viewer settings');
  });
});

describe('ViewerControls board readout', () => {
  const board = { size: [0.026, 0.042], isBoardExtent: true, zoom: 2 } as const;

  it('shows no board readout until the view reports a board frame', () => {
    renderBar();
    expect(screen.queryByRole('group', { name: 'Board coordinates' })).toBeNull();
  });

  it('shows the pointer, the board size and the zoom before Fit view when the view has a board frame', () => {
    renderBar();
    act(() => {
      actor?.send({ type: 'svgBoardChanged', board });
    });
    const readout = screen.getByRole('group', { name: 'Board coordinates' });
    expect(readout).toHaveTextContent('Board size 26.00 × 42.00 mm');
    expect(readout).toHaveTextContent('Zoom 200%');
    const names = controlNames();
    expect(names.indexOf('Pointer: No pointer position yet')).toBe(names.indexOf('Fit view') - 1);
  });

  it('leaves the board readout off a phone, which has no pointer to read', () => {
    mocks.isMobile = true;
    renderBar();
    act(() => {
      actor?.send({ type: 'svgBoardChanged', board });
    });
    expect(screen.queryByRole('group', { name: 'Board coordinates' })).toBeNull();
  });
});

describe('ViewerControls 2D measure (charter W8)', () => {
  const board = { size: [0.026, 0.042], isBoardExtent: true, zoom: 1 } as const;
  const showDrawing = (): void => {
    act(() => {
      actor?.send({
        type: 'updateArtifact',
        artifact: { mimeType: 'image/svg+xml', content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
        hash: 'svg',
        sourceFile: 'board.tsx',
      });
    });
  };

  it('offers no Measure for a drawing that declares no board frame', () => {
    renderBar();
    showDrawing();
    expect(controlNames()).not.toContain('Measure');
    expect(controlNames()).not.toContain('Section view');
  });

  it('measures a board drawing: the row says what to click, then the distance, Δx and Δy in the display unit', async () => {
    renderBar();
    showDrawing();
    act(() => {
      actor?.send({ type: 'svgBoardChanged', board });
    });
    expect(controlNames()).not.toContain('Section view');
    await userEvent.click(screen.getByRole('button', { name: 'Measure' }));
    expect(actor?.getSnapshot().context.isMeasureActive).toBe(true);
    const readout = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot="svg-measure-readout"]')!;
    expect(readout()).toHaveTextContent('Click the first point');

    act(() => {
      actor?.send({ type: 'svgMeasurePointPlaced', point: { point: [-0.0107, 0.007], snap: 'D_VBUS pin 1' } });
    });
    expect(within(readout()).getByRole('status')).toHaveTextContent(
      'First point placed at D_VBUS pin 1. Click the second point.',
    );
    act(() => {
      actor?.send({ type: 'svgMeasurePointPlaced', point: { point: [0.007, 0.00599], snap: 'C_ADC pin 1' } });
    });
    expect(within(readout()).getByRole('status')).toHaveTextContent(
      'Distance 17.729 mm from D_VBUS pin 1 to C_ADC pin 1: \u0394x 17.700, \u0394y \u22121.010 mm.',
    );
    expect(readout().querySelector('[data-slot="svg-measure-result"]')).toHaveTextContent(
      '\u0394x 17.700\u0394y \u22121.010Distance 17.729mm',
    );

    act(() => {
      actor?.send({ type: 'setGridUnit', payload: { unit: 'mil' } });
    });
    expect(within(readout()).getByRole('status')).toHaveTextContent('Distance 697.98 mil');

    await userEvent.click(screen.getByRole('button', { name: 'Done with measure' }));
    expect(actor?.getSnapshot().context).toMatchObject({ isMeasureActive: false, svgMeasurement: undefined });
  });
});

describe('ViewerControls host action', () => {
  it('shows the host action after Fullscreen in the desktop layout, as an iPad gets it', () => {
    renderBar(arAction);
    const names = controlNames();
    expect(names.slice(names.indexOf('Fit view'), names.indexOf('Fit view') + 3)).toEqual([
      'Fit view',
      'Enter fullscreen',
      'View in your space',
    ]);
  });

  it('adds nothing to the desktop bar when the host action renders nothing', () => {
    renderBar(null);
    expect(controlNames()).not.toContain('View in your space');
    expect(controlNames()).toContain('Enter fullscreen');
  });

  it('shows the host action in place of Fullscreen on a phone', () => {
    mocks.isMobile = true;
    renderBar(arAction);
    const names = controlNames();
    expect(names).not.toContain('Enter fullscreen');
    expect(names[names.indexOf('Fit view') + 1]).toBe('View in your space');
  });
});

describe('ViewerControls navigation keys', () => {
  it('adds no camera button group beside the gizmo with the navigation keys on', () => {
    renderBar(undefined, { navigationKeys: true });
    expect(screen.queryByRole('group', { name: 'Camera' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Fit view' })).toHaveLength(1);
  });
});

describe('ViewerControls measurement readiness', () => {
  it('should show preparing until input is ready without admitting measurement actions', () => {
    renderBar();
    act(() => {
      actor!.send({ type: 'setMeasureActive', payload: true });
    });

    expect(screen.getByRole('status', { name: 'Preparing measurement' })).toHaveTextContent('Preparing measurement…');
    expect(screen.queryByRole('group', { name: 'Measuring options' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Targets:/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Measure' })).toHaveAttribute('aria-busy', 'true');
    const done = screen.getByRole('button', { name: 'Done with measure' });
    done.focus();

    act(() => {
      actor!.send({ type: 'setMeasureInputReady', ready: true });
    });

    expect(screen.queryByRole('status', { name: 'Preparing measurement' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Measuring options' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Targets:/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Measure' })).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByRole('button', { name: 'Done with measure' })).toBe(done);
    expect(done).toHaveFocus();
    const targets = screen.getByRole('button', { name: /^Targets:/ });
    targets.focus();
    act(() => {
      actor!.send({ type: 'setMeasureInputReady', ready: false });
      actor!.send({ type: 'setMeasureInputReady', ready: true });
    });
    expect(screen.getByRole('button', { name: /^Targets:/ })).toBe(targets);
    expect(targets).toHaveFocus();
  });

  it('should cancel preparation and require readiness again when reopened', async () => {
    renderBar();
    const user = userEvent.setup();
    act(() => {
      actor!.send({ type: 'setMeasureActive', payload: true });
    });
    await user.click(screen.getByRole('button', { name: 'Done with measure' }));
    expect(actor!.getSnapshot().context.isMeasureActive).toBe(false);
    expect(screen.queryByRole('status', { name: 'Preparing measurement' })).not.toBeInTheDocument();
    act(() => {
      actor!.send({ type: 'setMeasureInputReady', ready: true });
      actor!.send({ type: 'setMeasureActive', payload: true });
    });
    expect(screen.getByRole('status', { name: 'Preparing measurement' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Targets:/ })).not.toBeInTheDocument();
  });
});

describe('ViewerControls toolbar surface (WP8)', () => {
  it('should draw every tool on the toolbar surface: a 36 px round control at phone width', () => {
    renderBar(arAction);
    const tools = within(screen.getByRole('group', { name: 'Viewer controls' })).getAllByRole('button');
    for (const name of ['Section view', 'Measure', 'Fit view', 'Enter fullscreen']) {
      const tool = tools.find((button) => button.getAttribute('aria-label') === name);
      expect(tool).toHaveClass('max-md:size-(--control-size)', 'max-md:shape-round', 'max-md:bg-transparent');
    }
  });

  it('should change nothing when a host still passes enableTouchTargets', () => {
    renderBar(arAction);
    const compact = screen.getByRole('group', { name: 'Viewer controls' }).outerHTML;
    actor?.stop();
    document.body.innerHTML = '';
    renderBar(arAction, { enableTouchTargets: true });
    expect(screen.getByRole('group', { name: 'Viewer controls' }).outerHTML).toBe(compact);
  });
});

describe('ViewerControls phone overflow (WP8)', () => {
  const capture = vi.fn();
  const launchAr = vi.fn();
  const hostCapture = <ViewerToolButton name='Capture view to chat' icon={<span />} onSelect={capture} />;
  const hostAr = <ViewerToolButton name='View in your space' icon={<span />} onSelect={launchAr} />;

  /** Lays the bar out in a frame of `width` CSS pixels, on a phone. */
  const renderPhoneBar = (width: number): void => {
    mocks.isMobile = true;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
    renderBar(hostAr, { capture: hostCapture });
  };

  beforeEach(() => {
    capture.mockClear();
    launchAr.mockClear();
    // Vaul reads the media query when a drawer opens; jsdom has none.
    vi.stubGlobal(
      'matchMedia',
      (query: string): MediaQueryList =>
        ({
          matches: false,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('should keep seven tools from a 414 px frame, five from 375 px and four below, beside the toggle', () => {
    expect(phoneLineToolCount(414)).toBe(7);
    expect(phoneLineToolCount(390)).toBe(5);
    expect(phoneLineToolCount(375)).toBe(5);
    expect(phoneLineToolCount(360)).toBe(4);
    expect(phoneLineToolCount(320)).toBe(4);
    expect(phoneLineToolCount(undefined)).toBe(7);
  });

  it('should keep every tool in the line, with no More tools and no Measure, in a 414 px frame', () => {
    renderPhoneBar(414);
    expect(controlNames()).toEqual([
      'Section view',
      'Fit view',
      'View in your space',
      'Capture view to chat',
      'Viewer settings',
    ]);
  });

  it('should keep AR and Capture in the line at 390 px, where Measure no longer takes a place', () => {
    renderPhoneBar(390);
    expect(controlNames()).toEqual([
      'Section view',
      'Fit view',
      'View in your space',
      'Capture view to chat',
      'Viewer settings',
    ]);
  });

  it('should draw no More tools when the line holds every tool', () => {
    renderPhoneBar(414);
    expect(controlNames()).not.toContain('More tools');
  });

  it('should draw the one tool that left the line at 320 px in place of More tools, and run it from there', () => {
    renderPhoneBar(320);
    expect(controlNames()).toEqual([
      'Section view',
      'Fit view',
      'View in your space',
      'Viewer settings',
      'Capture view to chat',
    ]);
    // A toolbar button like the rest of the line, named and tooltipped as the tool, not a menu of one.
    const lone = screen.getByRole('button', { name: 'Capture view to chat' });
    expect(lone).not.toHaveAttribute('aria-haspopup');
    expect(lone).toHaveAttribute('data-size', 'icon-dense');

    fireEvent.click(lone);
    expect(capture).toHaveBeenCalledOnce();
    expect(launchAr).not.toHaveBeenCalled();
  });

  it('should list two or more tools that left the line in the More tools drawer, and run one chosen there', async () => {
    mocks.isMobile = true;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(320);
    renderBar(hostAr, { capture: hostCapture }, { pins: [], onPlace: vi.fn() });
    expect(controlNames()).toEqual(['Section view', 'Comment', 'Fit view', 'Viewer settings', 'More tools']);

    // Vaul's drag handlers need pointer capture, which jsdom lacks: the drawer is driven by clicks.
    fireEvent.click(screen.getByRole('button', { name: 'More tools' }));
    const drawer = await screen.findByRole('dialog', { name: 'More tools' });
    const rows = within(drawer.querySelector<HTMLElement>('[data-slot=dropdown-menu-drawer-items]')!)
      .getAllByRole('button')
      .map((row) => row.textContent);
    expect(rows).toEqual(['View in your space', 'Capture view to chat']);

    fireEvent.click(within(drawer).getByRole('button', { name: 'Capture view to chat' }));
    expect(capture).toHaveBeenCalledOnce();
    expect(launchAr).not.toHaveBeenCalled();
  });
});

describe('ViewerControls show and hide toggle', () => {
  const bar = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot=viewer-controls]')!;

  it('should keep the desktop bar always open, with no toggle', () => {
    renderBar();
    expect(bar()).toHaveAttribute('data-state', 'open');
    expect(screen.queryByRole('button', { name: /viewer tools/u })).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot=viewer-controls-dock]')).toBeNull();
  });

  it('should start closed on a phone, open on a tap, and keep the choice for the next bar', () => {
    mocks.isMobile = true;
    renderBar();
    expect(bar()).toHaveAttribute('data-state', 'closed');
    expect(bar()).toHaveClass('hidden');

    fireEvent.click(screen.getByRole('button', { name: 'Show viewer tools' }));
    expect(bar()).toHaveAttribute('data-state', 'open');

    actor?.stop();
    document.body.innerHTML = '';
    renderBar();
    expect(bar()).toHaveAttribute('data-state', 'open');
    // Leave the phone's choice where it started for the tests after this one.
    fireEvent.click(screen.getByRole('button', { name: 'Hide viewer tools' }));
    expect(bar()).toHaveAttribute('data-state', 'closed');
  });

  it('should open a closed bar when a tool starts from its key, so its row and Done are in view', () => {
    mocks.isMobile = true;
    renderBar();
    expect(bar()).toHaveAttribute('data-state', 'closed');
    act(() => {
      actor?.send({ type: 'setSectionViewActive', payload: true });
    });
    expect(bar()).toHaveAttribute('data-state', 'open');
    expect(screen.getByRole('button', { name: 'Hide viewer tools' })).toBeInTheDocument();

    // Hidden again while Section runs, the bar opens for Measure too.
    fireEvent.click(screen.getByRole('button', { name: 'Hide viewer tools' }));
    expect(bar()).toHaveAttribute('data-state', 'closed');
    act(() => {
      actor?.send({ type: 'setMeasureActive', payload: true });
    });
    expect(bar()).toHaveAttribute('data-state', 'open');
    // Leave the phone's choice where it started for the tests after this one.
    fireEvent.click(screen.getByRole('button', { name: 'Hide viewer tools' }));
  });

  it('should name the bar the phone toggle hides, and put the toggle first in the tab order', () => {
    mocks.isMobile = true;
    renderBar();
    fireEvent.click(screen.getByRole('button', { name: 'Show viewer tools' }));
    const toggle = screen.getByRole('button', { name: 'Hide viewer tools' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAttribute('aria-controls', bar().id);
    const tabbable = [...document.querySelectorAll<HTMLElement>('button')];
    expect(tabbable.indexOf(toggle)).toBeLessThan(
      tabbable.indexOf(screen.getByRole('button', { name: 'Section view' })),
    );
    // Leave the phone's choice where it started for the tests after this one.
    fireEvent.click(toggle);
  });
});

describe('ViewerControls desktop line fitted to its frame', () => {
  const hostCapture = <ViewerToolButton name='Capture view to chat' icon={<span />} onSelect={vi.fn()} />;
  const hostAr = <ViewerToolButton name='View in your space' icon={<span />} onSelect={vi.fn()} />;

  /** Lays the desktop bar out in a frame of `width` CSS pixels, where each visible button takes 40 px. */
  const renderDesktopBar = (width: number): void => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const group = this.querySelector<HTMLElement>('[role=group][aria-label="Viewer controls"]');
      const buttons = group ? within(group).queryAllByRole('button').length : 0;
      return new DOMRect(0, 0, buttons * 40, 36);
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(32);
    renderBar(hostAr, { capture: hostCapture });
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should keep every tool in the line, with no More tools, when the frame holds them', () => {
    renderDesktopBar(1200);
    expect(controlNames()).not.toContain('More tools');
    expect(controlNames()).toContain('Capture view to chat');
  });

  it('should move the lowest-priority tools into More tools, keeping Viewer settings, when the frame is narrow', () => {
    renderDesktopBar(1200);
    const wide = controlNames();
    cleanup();
    actor?.stop();
    renderDesktopBar(wide.length * 40 - 40);
    const narrow = controlNames();
    expect(narrow).toContain('More tools');
    expect(narrow).toContain('Viewer settings');
    expect(narrow[0]).toBe('Section view');
    expect(narrow.length * 40).toBeLessThanOrEqual(wide.length * 40 - 40 - 16);
  });

  it('should bring every tool back once the frame widens to hold the full line again', () => {
    const resized: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        public constructor(callback: ResizeObserverCallback) {
          resized.push(callback);
        }

        public observe(): void {
          // The test fires the callback itself.
        }

        public disconnect(): void {
          // Nothing to release.
        }
      },
    );
    renderDesktopBar(1200);
    const full = controlNames().length * 40;
    cleanup();
    actor?.stop();
    resized.length = 0;
    renderDesktopBar(full - 40);
    expect(controlNames()).toContain('More tools');

    // Exactly the full line's width plus the bar's inset on each side.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(full + 16);
    act(() => {
      for (const callback of resized) {
        callback([], {} as ResizeObserver);
      }
    });
    expect(controlNames()).not.toContain('More tools');
    vi.unstubAllGlobals();
  });
});

describe('ViewerControls earlier comments', () => {
  it("should say in the bar's row that an earlier message's comments are shown, and hide them from it", async () => {
    const user = userEvent.setup();
    const onHide = vi.fn();
    renderBar(undefined, undefined, { pins: [], onPlace: vi.fn(), earlier: { count: 2, onHide } });
    expect(screen.getByText('Showing 2 comments from an earlier message')).toHaveAttribute('role', 'status');
    await user.click(screen.getByRole('button', { name: 'Hide earlier comments' }));
    expect(onHide).toHaveBeenCalledOnce();
  });

  it("should add no row while the pins are the draft's", () => {
    renderBar(undefined, undefined, { pins: [], onPlace: vi.fn() });
    expect(screen.queryByRole('button', { name: 'Hide earlier comments' })).not.toBeInTheDocument();
  });
});

describe('ViewerControls field clock', () => {
  it('offers Play and Reset only for a clocked field, plays when pressed and resets to rest', async () => {
    renderBar();
    expect(controlNames()).not.toContain('Play clock');
    const clockRef = actor!.getSnapshot().context.fieldClockRef;
    act(() => {
      clockRef.send({ type: 'declare', time: { default: 0.5, loop: 4 } });
    });
    const names = controlNames();
    // First in the line, ahead of Section: the one control that reaches a moving model with the pane closed.
    expect(names.slice(0, 3)).toEqual(['Play clock', 'Reset clock', 'Section view']);
    // Nothing plays until asked (Q16), and a clock at rest has nothing to reset.
    expect(clockRef.getSnapshot().value).toBe('stopped');
    expect(screen.getByRole('button', { name: 'Reset clock' })).toHaveAttribute('aria-disabled', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'Play clock' }));
    expect(clockRef.getSnapshot().value).toBe('playing');
    await userEvent.click(screen.getByRole('button', { name: 'Pause clock' }));
    expect(clockRef.getSnapshot().value).toBe('paused');
    await userEvent.click(screen.getByRole('button', { name: 'Reset clock' }));
    expect(clockRef.getSnapshot().value).toBe('stopped');

    act(() => {
      clockRef.send({ type: 'declare', time: undefined });
    });
    expect(controlNames()).not.toContain('Play clock');
  });
});
