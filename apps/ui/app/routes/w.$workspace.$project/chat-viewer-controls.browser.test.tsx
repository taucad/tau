import '#styles/global.css';
import { cleanup, render, screen, within } from '@testing-library/react';
import { page, userEvent } from 'vitest/browser';
import type { KernelIssue } from '@taucad/runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { GraphicsProvider } from '@taucad/viewer/hooks/use-graphics';
import { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import { ViewerHeaderActions } from '@taucad/workbench-panes/shell/viewer-header-actions';
import { ViewerIssues } from '@taucad/workbench-panes/shell/viewer-issues';
import { ViewerStage } from '@taucad/workbench-panes/shell/viewer-stage';
import { observeViewerWidth, publishViewerWidth } from '@taucad/workbench-panes/shell/viewer-width';

const editorRef = vi.hoisted(() => ({
  getSnapshot: () => ({ context: { focusedChatId: 'chat-browser' } }),
  subscribe: () => ({ unsubscribe: () => undefined }),
}));
vi.mock('#hooks/use-project.js', () => ({ useProject: () => ({ editorRef }) }));
/* The session gate's provider has the chat's session in scope (STO-25 E2b). */
vi.mock('#hooks/active-chat-provider.js', () => ({ useChatSessionInScope: () => true }));
// The shared Capture button as the app renders it, without the chat draft and headless renderer behind it.
vi.mock('#components/geometry/cad/capture-view-control.js', async () => {
  const { CaptureViewControl } = await import('@taucad/workbench-panes/shell/capture-view-control');
  return {
    CaptureViewControl: () => (
      <CaptureViewControl label='Capture view to chat' doneLabel='Added to chat' onCapture={async () => true} />
    ),
  };
});

const { ChatViewerControls } = await import('#routes/w.$workspace.$project/chat-viewer-controls.js');
const { ArButton, ArControl } = await import('#components/cad/ar-button.js');

type GraphicsActor = Actor<typeof graphicsMachine>;
type Box = Readonly<{ left: number; top: number; right: number; bottom: number; width: number; height: number }>;

const actors: GraphicsActor[] = [];

/** The stage's host publishes its width tier: at once, so the first assertion sees it, then from its observer. */
// oxlint-disable-next-line no-restricted-types -- React's ref callback type admits null.
const publishStageWidth = (element: HTMLElement | null): (() => void) | undefined => {
  if (element !== null) {
    publishViewerWidth(element, element.clientWidth);
  }
  return observeViewerWidth(element);
};

afterEach(() => {
  cleanup();
  for (const actor of actors.splice(0)) {
    actor.stop();
  }
});

const startGraphics = (): GraphicsActor => {
  const actor = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: {} },
  ).start();
  actor.send({ type: 'sceneRadiusUpdated', radius: 0.1, centerMeters: [0, 0, 0] });
  // A drawn model, so Capture is live as it is over a real part.
  actor.send({
    type: 'updateArtifact',
    artifact: { mimeType: 'model/gltf-binary', content: new Uint8Array() },
    hash: 'browser-model',
  });
  actors.push(actor);
  return actor;
};

/**
 * The project viewer's stage as the route draws it: the canvas region with a model image inside, and the bar in the
 * stage's bottom slot. `mobileAction` is what the route hands the bar for AR.
 */
const renderStage = ({
  height,
  mobileAction,
  aboveControls,
}: {
  readonly height: number;
  readonly mobileAction?: React.ReactNode;
  readonly aboveControls?: React.ReactNode;
}): GraphicsActor => {
  const actor = startGraphics();
  render(
    <KeyboardProvider>
      <TooltipProvider>
        <GraphicsProvider graphicsRef={actor}>
          {/* The host publishes the stage's width tier, as the project viewer's dock panel does. */}
          <div ref={publishStageWidth} data-testid='stage' style={{ width: '100%', height }}>
            <ViewerStage
              graphicsRef={actor}
              regionId='browser-viewer-canvas'
              renderCanvas={() => <div role='img' aria-label='3D model preview' className='size-full' />}
              controls={<ChatViewerControls mobileAction={mobileAction} aboveControls={aboveControls} />}
            />
          </div>
        </GraphicsProvider>
      </TooltipProvider>
    </KeyboardProvider>,
  );
  return actor;
};

const box = (element: Element): Box => {
  const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
  return { left, top, right, bottom, width, height };
};
const controlsGroup = (): HTMLElement => screen.getByRole('group', { name: 'Viewer controls' });
const controlButtons = (): HTMLElement[] => within(controlsGroup()).getAllByRole('button');
const controlNames = (): string[] => controlButtons().map((button) => button.getAttribute('aria-label') ?? '');
const frame = (): HTMLElement => screen.getByTestId('stage').querySelector<HTMLElement>('[data-viewer-frame]')!;
const bar = (): HTMLElement => controlsGroup().closest<HTMLElement>('[data-slot="viewer-controls"]')!;
const toggle = (): HTMLElement =>
  screen.getByTestId('stage').querySelector<HTMLElement>('[data-slot="viewer-controls-toggle"]')!;
/** A phone's bar starts closed behind its toggle in the stage's corner (a later bar keeps the last choice). */
const openBar = async (): Promise<void> => {
  const show = screen.queryByRole('button', { name: 'Show viewer tools' });
  if (show) {
    await userEvent.click(show);
    await expect.poll(() => screen.queryByRole('button', { name: 'Hide viewer tools' })).not.toBeNull();
  }
};
/**
 * The bar opens out of the corner: it ends 4 px before the toggle (a drawer header's button gap), which sits 16 px in
 * from the stage's right edge (12 px under 330 px), centred over a drawer header's Close.
 */
const expectDocked = (): void => {
  const stage = box(frame());
  const toggleBox = box(toggle());
  expect(stage.right - toggleBox.right).toBeCloseTo(stage.width < 330 ? 12 : 16, 0);
  expect(toggleBox.left - box(bar()).right).toBeCloseTo(4, 0);
  expect(box(bar()).bottom).toBeCloseTo(toggleBox.bottom, 0);
};
/** The bar's sections as its visible hairlines divide them, each a list of button names. */
const sections = (): string[][] => {
  const result: string[][] = [[]];
  for (const element of controlsGroup().querySelectorAll('button, [data-orientation="vertical"]')) {
    if (element.tagName === 'BUTTON') {
      result.at(-1)!.push(element.getAttribute('aria-label') ?? '');
    } else if (getComputedStyle(element).display !== 'none') {
      result.push([]);
    }
  }
  return result.filter((section) => section.length > 0);
};

const phoneWidths = [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
] as const;

/**
 * The phone line at each frame width (WP8), beside the show and hide toggle: a phone has no Measure, so every tool from
 * 375 px, four below with Capture, the one tool that left the line, drawn in the trailing place of More tools (a menu
 * of one is no menu). The route has no Comment tool here, so five tools take part.
 */
const phoneLines = [
  {
    width: 414,
    height: 896,
    sections: [['Section view'], ['Fit view', 'View in your space'], ['Capture view to chat'], ['Viewer settings']],
  },
  {
    width: 390,
    height: 844,
    sections: [['Section view'], ['Fit view', 'View in your space'], ['Capture view to chat'], ['Viewer settings']],
  },
  {
    width: 375,
    height: 812,
    sections: [['Section view'], ['Fit view', 'View in your space'], ['Capture view to chat'], ['Viewer settings']],
  },
  {
    width: 360,
    height: 800,
    sections: [['Section view'], ['Fit view', 'View in your space'], ['Viewer settings'], ['Capture view to chat']],
  },
  {
    width: 320,
    height: 640,
    sections: [['Section view'], ['Fit view', 'View in your space'], ['Viewer settings'], ['Capture view to chat']],
  },
] as const;

/** The hit area along the line, from the reach the line's gap gives each tool (`touch-gap-*`, Rule 1). */
const reachInline = (button: HTMLElement): number =>
  Number.parseFloat(getComputedStyle(button).getPropertyValue('--touch-reach-inline')) || 0;

describe('Viewer controls on phones in Chromium', () => {
  it.each(phoneLines)(
    'opens one line of 36px toolbar tools beside its toggle at $width px, with no More tools of one',
    async ({ width, height, sections: expected }) => {
      await page.viewport(width, height);
      renderStage({ height: 360, mobileAction: <ArControl onActivate={() => undefined} /> });
      await openBar();

      await expect.poll(() => sections()).toEqual(expected);
      expect(controlNames()).not.toContain('Enter fullscreen');
      for (const button of controlButtons()) {
        const { width: buttonWidth, height: buttonHeight } = box(button);
        expect([button.getAttribute('aria-label'), buttonWidth, buttonHeight]).toEqual([
          button.getAttribute('aria-label'),
          36,
          36,
        ]);
      }

      // One line beside the toggle, inside the stage, with nothing scrolling sideways.
      const group = box(controlsGroup());
      const stage = box(frame());
      expectDocked();
      expect(group.height).toBeLessThanOrEqual(40);
      expect(group.left).toBeGreaterThanOrEqual(stage.left);
      expect(group.right).toBeLessThanOrEqual(stage.right);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      // Tools sit 8px apart, each reaching 4px toward its neighbours: 44px hit areas that never overlap, across a
      // hairline too.
      const buttons = controlButtons();
      for (const [index, button] of buttons.entries()) {
        expect(reachInline(button)).toBe(4);
        const next = buttons[index + 1];
        if (next) {
          expect(box(next).left - box(button).right).toBeGreaterThanOrEqual(8 - 0.5);
        }
      }
    },
  );

  it('names AR, its tooltip and its accessible name alike, "View in your space"', async () => {
    await page.viewport(390, 844);
    renderStage({ height: 360, mobileAction: <ArControl onActivate={() => undefined} /> });
    await openBar();

    const ar = screen.getByRole('button', { name: 'View in your space' });
    // Icon only: the glyph's "AR" mark is drawn, not typeset (#2137), inside the hidden SVG, so the button has no text
    // and its name is the label.
    const glyph = ar.querySelector('svg');
    expect(glyph).toHaveAttribute('aria-hidden', 'true');
    expect(glyph?.querySelector('[data-slot=ar-letters]')).not.toBeNull();
    expect(ar.textContent).toBe('');
    expect(ar).toHaveAccessibleName('View in your space');
    await userEvent.hover(ar);
    expect(await screen.findByRole('tooltip', { name: 'View in your space' })).toBeInTheDocument();
  });

  it('leaves AR out where it cannot launch, keeping the rest docked and without fullscreen', async () => {
    await page.viewport(320, 640);
    // The route's own AR button: Chromium has no Quick Look and there is no runtime document to export from.
    renderStage({ height: 360, mobileAction: <ArButton artifact={undefined} /> });
    await openBar();

    // Four tools keep the line at 320px; Capture, the only tool left out, takes the place of More tools, and AR draws
    // nothing.
    await expect
      .poll(() => controlNames())
      .toEqual(['Section view', 'Fit view', 'Viewer settings', 'Capture view to chat']);
    expectDocked();
  });

  it.each(phoneWidths)(
    'keeps running tool rows inside a short stage, scrolling them above a whole controls line, at $width px',
    async ({ width, height }) => {
      await page.viewport(width, height);
      // A stage squeezed by the sheet: too short for both tool rows and the controls line.
      const actor = renderStage({ height: 180, mobileAction: <ArControl onActivate={() => undefined} /> });
      await openBar();
      await userEvent.click(screen.getByRole('button', { name: 'Section view' }));
      // A phone's line has no Measure; a tool still runs from its key, as the M key starts it.
      actor.send({ type: 'setMeasureActive', payload: true });
      // The stage draws no canvas, so stand in for the measure tool reporting its input ready, as the viewer's does.
      actor.send({ type: 'setMeasureInputReady', ready: true });
      const sectionRow = screen.getByRole('group', { name: 'Section view options' });
      const measuringRow = await screen.findByRole('group', { name: 'Measuring options' });

      const stage = box(frame());
      await expect.poll(() => box(bar()).top).toBeGreaterThanOrEqual(stage.top + 8 - 0.5);
      expect(box(bar()).bottom).toBeLessThanOrEqual(stage.bottom);
      // The controls line stays whole below the rows.
      const group = box(controlsGroup());
      expect(group.top).toBeGreaterThanOrEqual(stage.top);
      expect(group.bottom).toBeLessThanOrEqual(stage.bottom);
      for (const button of controlButtons()) {
        expect(box(button).height).toBe(36);
      }

      // The rows scroll within the space left, never sideways, and each row's Done can be scrolled to and pressed.
      const rows = sectionRow.closest<HTMLElement>('[data-slot="viewer-tool-rows"]')!;
      expect(rows.scrollHeight).toBeGreaterThan(rows.clientHeight);
      expect(rows.scrollWidth).toBeLessThanOrEqual(rows.clientWidth);
      expect(getComputedStyle(rows).overflowY).toBe('auto');
      const measureDone = within(measuringRow).getByRole('button', { name: 'Done with measure' });
      measureDone.scrollIntoView({ block: 'nearest' });
      const reachable = box(measureDone);
      expect(reachable.top).toBeGreaterThanOrEqual(box(rows).top - 0.5);
      expect(reachable.bottom).toBeLessThanOrEqual(box(rows).bottom + 0.5);
      expect(reachable.height).toBeGreaterThanOrEqual(24);
      await userEvent.click(measureDone);
      expect(screen.queryByRole('group', { name: 'Measuring options' })).not.toBeInTheDocument();
      within(sectionRow).getByRole('button', { name: 'Done with section' }).scrollIntoView({ block: 'nearest' });
      await userEvent.click(within(sectionRow).getByRole('button', { name: 'Done with section' }));
      expect(screen.queryByRole('group', { name: 'Section view options' })).not.toBeInTheDocument();
    },
  );
});

/** An open issues list as `ViewerIssues` hands it to the bar: a region whose list scrolls past its own cap. */
const issuesList = (
  <div role='region' aria-label='Issues' className='flex w-full flex-col border-b pb-1'>
    <ul className='max-h-[min(16rem,40svh)] divide-y overflow-y-auto'>
      {Array.from({ length: 12 }, (_, index) => (
        <li key={index} className='py-1.5 pl-2 text-xs'>
          Issue {index + 1}
        </li>
      ))}
    </ul>
  </div>
);

describe('Viewer controls with the issues list on phones in Chromium', () => {
  it('shares a short stage between the issues list and the tool rows, keeping both and the controls line', async () => {
    await page.viewport(320, 640);
    const actor = renderStage({ height: 260, aboveControls: issuesList });
    await openBar();
    await userEvent.click(screen.getByRole('button', { name: 'Section view' }));
    // A phone's line has no Measure; it still runs from its key.
    actor.send({ type: 'setMeasureActive', payload: true });
    const rows = screen
      .getByRole('group', { name: 'Section view options' })
      .closest<HTMLElement>('[data-slot="viewer-tool-rows"]')!;
    const issues = screen.getByRole('region', { name: 'Issues' });

    const stage = box(frame());
    await expect.poll(() => box(bar()).top).toBeGreaterThanOrEqual(stage.top + 8 - 0.5);
    // Nothing spills out of the bar: its sections end inside it, and the controls line is whole below them.
    const barBox = box(bar());
    const group = box(controlsGroup());
    expect(group.bottom).toBeLessThanOrEqual(barBox.bottom);
    expect(box(issues).top).toBeGreaterThanOrEqual(barBox.top);
    expect(box(rows).top).toBeGreaterThanOrEqual(barBox.top);
    for (const button of controlButtons()) {
      expect(box(button).height).toBe(36);
    }
    // Both shrink and scroll; neither is squeezed out.
    expect(rows.clientHeight).toBeGreaterThanOrEqual(28);
    expect(issues.querySelector('ul')!.clientHeight).toBeGreaterThanOrEqual(28);
    expect(rows.scrollHeight + issues.querySelector('ul')!.scrollHeight).toBeGreaterThan(
      rows.clientHeight + issues.querySelector('ul')!.clientHeight,
    );
  });
});

/** A board's issues as a phone opens them: long messages that wrap, each with its Fix in chat. */
const boardIssues: readonly KernelIssue[] = [
  ...[1, 2, 3].map(
    (index): KernelIssue => ({
      message: `Trace [.R${index} > .pin2 to .LED${index} > .pin2] is not connected (it has no PCB trace)`,
      code: 'INVALID_REFERENCE',
      severity: 'error',
    }),
  ),
  ...[1, 2, 3].map(
    (index): KernelIssue => ({
      message: `Port pin${index} on LED${index} is missing a trace`,
      code: 'INVALID_REFERENCE',
      severity: 'warning',
    }),
  ),
  {
    message: 'Unresolved import @taucad/circuits/components/passives/resistors/through-hole-axial-resistor-0207',
    code: 'BUNDLER_FAILED',
    severity: 'error',
    location: { fileName: 'circuits/traffic-light/main.circuit.tsx', startLineNumber: 12, startColumn: 3 },
    stackFrames: [
      {
        functionName: 'TrafficLight',
        fileName: 'circuits/traffic-light/main.circuit.tsx',
        lineNumber: 12,
        columnNumber: 3,
        context: 'user',
      },
    ],
  },
];

type IssuesHost = Readonly<{
  onFix: ReturnType<typeof vi.fn>;
  onOpenLocation: ReturnType<typeof vi.fn>;
}>;

/** The stage with the real issues segment and list in its bar, as the route places them. */
const renderIssues = (height: number): IssuesHost => {
  const actor = startGraphics();
  const host = { onFix: vi.fn(), onOpenLocation: vi.fn() };
  render(
    <KeyboardProvider>
      <TooltipProvider>
        <GraphicsProvider graphicsRef={actor}>
          <div ref={publishStageWidth} data-testid='stage' style={{ width: '100%', height }}>
            <ViewerIssues issues={boardIssues} isFailed={false} onFix={host.onFix} onOpenLocation={host.onOpenLocation}>
              {({ segment, list }) => (
                <ViewerStage
                  graphicsRef={actor}
                  regionId='browser-viewer-canvas'
                  renderCanvas={() => <div role='img' aria-label='3D model preview' className='size-full' />}
                  controls={<ChatViewerControls leading={segment} aboveControls={list} />}
                />
              )}
            </ViewerIssues>
          </div>
        </GraphicsProvider>
      </TooltipProvider>
    </KeyboardProvider>,
  );
  return host;
};

const openIssues = async (): Promise<HTMLElement> => {
  await openBar();
  await userEvent.click(screen.getByRole('button', { name: /^Issues:/ }));
  return screen.findByRole('dialog', { name: 'Issues' });
};

describe('The issues sheet on phones in Chromium', () => {
  it.each([...phoneWidths, { width: 430, height: 932 }])(
    'opens the issues as a sheet of severity cards with 44px rows, leaving the bar its controls, at $width px',
    async ({ width, height }) => {
      await page.viewport(width, height);
      renderIssues(height - 160);
      const sheet = await openIssues();

      // Nothing unfolds in the bar: the issues are the sheet's (which hides the page from the accessibility tree).
      const viewerBar = document.querySelector<HTMLElement>('[data-slot="viewer-controls"]')!;
      expect(viewerBar.querySelector('[role="region"][aria-label="Issues"]')).toBeNull();
      expect(viewerBar.querySelector('[aria-label^="Issues:"]')).toHaveAttribute('aria-expanded', 'true');
      const list = within(sheet).getByRole('region', { name: 'Issues' });
      expect(
        within(list)
          .getAllByRole('heading')
          .map((heading) => heading.textContent),
      ).toEqual(['4 errors', '3 warnings']);
      const rows = list.querySelectorAll<HTMLElement>('[data-drawer-row]');
      expect(rows).toHaveLength(boardIssues.length);
      for (const row of rows) {
        expect(box(row).height).toBeGreaterThanOrEqual(44);
        expect(box(row).right).toBeLessThanOrEqual(box(sheet).right + 0.5);
      }
      expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
      // Close at the start and the action on every issue at the end, both 44px chrome circles.
      for (const name of ['Close', 'Fix all 7 in chat']) {
        const action = within(sheet).getByRole('button', { name });
        expect([name, box(action).width, box(action).height]).toEqual([name, 44, 44]);
      }
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    },
  );

  it('hands every issue to the chat from the header and closes the sheet', async () => {
    await page.viewport(390, 844);
    const host = renderIssues(684);
    const sheet = await openIssues();

    await userEvent.click(within(sheet).getByRole('button', { name: 'Fix all 7 in chat' }));
    // Errors first, then warnings, as the sheet lists them.
    const [r1, r2, r3, p1, p2, p3, unresolved] = boardIssues;
    expect(host.onFix).toHaveBeenCalledWith({ issues: [r1, r2, r3, unresolved, p1, p2, p3] });
    await expect.poll(() => screen.queryByRole('dialog', { name: 'Issues' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Issues:/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it("pushes an issue's page with its whole message, its location and stack, and its Fix in chat", async () => {
    await page.viewport(390, 844);
    const host = renderIssues(684);
    const sheet = await openIssues();
    const unresolved = boardIssues.at(-1)!;

    await userEvent.click(within(sheet).getByRole('button', { name: /^Unresolved import/ }));
    const issuePage = await screen.findByRole('region', { name: 'Error' });
    expect(within(issuePage).getByText(unresolved.message)).toBeVisible();
    expect(within(issuePage).getByRole('heading', { name: 'Stack trace' })).toBeVisible();
    expect(within(issuePage).getByText('TrafficLight')).toBeVisible();

    // Back returns to the list, with every card.
    await userEvent.click(within(issuePage).getByRole('button', { name: 'Back to issues' }));
    await expect.poll(() => screen.queryByRole('region', { name: 'Error' })).toBeNull();
    expect(within(sheet).getByRole('heading', { name: '4 errors' })).toBeVisible();

    // Open in editor opens the location and closes the sheet.
    await userEvent.click(within(sheet).getByRole('button', { name: /^Unresolved import/ }));
    await userEvent.click(
      within(await screen.findByRole('region', { name: 'Error' })).getByRole('button', { name: /^Open in editor/ }),
    );
    expect(host.onOpenLocation).toHaveBeenCalledWith({
      fileName: 'circuits/traffic-light/main.circuit.tsx',
      lineNumber: 12,
      column: 3,
    });
    await expect.poll(() => screen.queryByRole('dialog', { name: 'Issues' })).toBeNull();

    // Fix in chat, the page's primary capsule, hands that one issue over.
    const again = await openIssues();
    // Below the half sheet's fold: the sheet, longer than half the screen, reaches full to show it.
    await userEvent.click(within(again).getByRole('button', { name: 'Expand' }));
    const warningRow = await within(again).findByRole('button', { name: /^Port pin2 on LED2/ });
    await expect.poll(() => box(warningRow).bottom).toBeLessThanOrEqual(window.innerHeight);
    await userEvent.click(warningRow);
    const warningPage = await screen.findByRole('region', { name: 'Warning' });
    const fix = within(warningPage).getByRole('button', { name: 'Fix in chat' });
    expect(box(fix).height).toBe(44);
    await userEvent.click(fix);
    expect(host.onFix).toHaveBeenLastCalledWith({ issues: [boardIssues[4]] });
    await expect.poll(() => screen.queryByRole('dialog', { name: 'Issues' })).toBeNull();
  });
});

describe('The issues list on desktop in Chromium', () => {
  it('unfolds the list inside the bar, above the controls line, with no sheet', async () => {
    await page.viewport(1280, 800);
    renderIssues(640);
    await userEvent.click(screen.getByRole('button', { name: /^Issues:/ }));
    const issues = await within(bar()).findByRole('region', { name: 'Issues' });

    expect(screen.queryByRole('dialog', { name: 'Issues' })).not.toBeInTheDocument();
    expect(box(issues).right).toBeLessThanOrEqual(box(bar()).right);
    expect(box(issues).bottom).toBeLessThanOrEqual(box(controlsGroup()).top);
    expect(within(issues).getAllByRole('button', { name: 'Fix in chat' })).toHaveLength(boardIssues.length);
  });
});

describe('Viewer controls on desktop in Chromium', () => {
  it('keeps the compact controls and the real fullscreen, with the host action after it (D12)', async () => {
    await page.viewport(1280, 800);
    renderStage({ height: 480, mobileAction: <ArControl onActivate={() => undefined} /> });

    expect(controlNames()).toEqual([
      'Section view',
      'Measure',
      'Fit view',
      'Enter fullscreen',
      'View in your space',
      'Capture view to chat',
      'Viewer settings',
    ]);
    for (const button of controlButtons()) {
      expect(box(button).height).toBe(28);
    }
    // Desktop bars are not bounded by the phone measurement.
    expect(bar().style.maxHeight).toBe('');
  });

  it('opens Viewer settings to the right of the bar, 8 px from it with the bottom edges aligned, when the pane has room', async () => {
    await page.viewport(1280, 800);
    // Tall enough for the whole menu above the bar's bottom edge, Shadows row included.
    renderStage({ height: 560 });
    // Found before the menu opens, which hides the rest of the page from assistive technology.
    const barElement = bar();
    const pane = frame();

    await userEvent.click(screen.getByRole('button', { name: 'Viewer settings' }));
    const menu = await screen.findByRole('menu');
    // The menu snaps to whole pixels; a centred bar's edge may not.
    await expect.poll(() => Math.abs(box(menu).left - (box(barElement).right + 8))).toBeLessThanOrEqual(1);
    expect(Math.abs(box(menu).bottom - box(barElement).bottom)).toBeLessThanOrEqual(1);
    expect(box(menu).right).toBeLessThanOrEqual(box(pane).right);

    // A sub-view row's value sits against its chevron at the row's 8 px gap, not mid-row.
    const grid = within(menu).getByRole('menuitem', { name: /^Grid & units, /u });
    const chevron = grid.lastElementChild!;
    expect(box(chevron).left - box(chevron.previousElementSibling!).right).toBeCloseTo(8, 0);
    expect(box(grid).right - box(chevron).right).toBeCloseTo(12, 0);
  });

  it('keeps one Reset viewer settings in the same place, disabled at defaults and enabled after a change (OP17)', async () => {
    await page.viewport(1280, 800);
    renderStage({ height: 480 });

    await userEvent.click(screen.getByRole('button', { name: 'Viewer settings' }));
    const menu = await screen.findByRole('menu');
    const reset = within(menu).getByRole('menuitem', { name: 'Reset viewer settings' });
    expect(within(menu).getAllByRole('menuitem', { name: /reset/iu })).toHaveLength(1);
    expect(reset).toHaveAttribute('aria-disabled', 'true');
    const before = box(reset);

    await userEvent.click(within(menu).getByRole('switch', { name: 'Axes' }));
    await expect.poll(() => reset.getAttribute('aria-disabled')).toBeNull();
    expect(box(reset)).toEqual(before);

    await userEvent.click(reset);
    await expect.poll(() => reset.getAttribute('aria-disabled')).toBe('true');
    expect(box(reset)).toEqual(before);
  });

  it('opens Viewer settings above the gear when the menu would not fit beside the bar', async () => {
    await page.viewport(800, 800);
    renderStage({ height: 480 });

    const gear = screen.getByRole('button', { name: 'Viewer settings' });
    const gearBox = box(gear);
    // The bar's right edge, the gap, the 288 px menu and the gap pass the pane's right edge.
    expect(box(bar()).right + 8 + 288 + 8).toBeGreaterThan(box(frame()).right);
    await userEvent.click(gear);
    const menu = await screen.findByRole('menu');
    await expect.poll(() => box(menu).bottom).toBeLessThanOrEqual(gearBox.top);
  });
});

/*
 * Lane size classes (editor layout performance R2): the viewer reads its width tier from the attribute its layout owner
 * publishes, not from a query container. Each row sets a lane width one pixel either side of a tier boundary, publishes
 * it as the workspace does (from the number, not a DOM read), and checks the layout the container queries gave: the
 * controls line wraps below 20rem, the tool labels show from 520 px, the header labels from 36rem.
 */
const tierRows = [
  { width: 319, isWrapped: true, hasToolLabels: false, hasHeaderLabels: false },
  { width: 321, isWrapped: false, hasToolLabels: false, hasHeaderLabels: false },
  { width: 519, isWrapped: false, hasToolLabels: false, hasHeaderLabels: false },
  { width: 521, isWrapped: false, hasToolLabels: true, hasHeaderLabels: false },
  { width: 575, isWrapped: false, hasToolLabels: true, hasHeaderLabels: false },
  { width: 577, isWrapped: false, hasToolLabels: true, hasHeaderLabels: true },
] as const;

describe('Viewer width tiers in Chromium', () => {
  it.each(tierRows)(
    'lays out a $width px viewer lane at its tier',
    async ({ width, isWrapped, hasToolLabels, hasHeaderLabels }) => {
      await page.viewport(1280, 800);
      const actor = startGraphics();
      render(
        <KeyboardProvider>
          <TooltipProvider>
            <GraphicsProvider graphicsRef={actor}>
              <div
                ref={(element) => {
                  if (element) {
                    publishViewerWidth(element, width);
                  }
                }}
                data-testid='lane'
                className='flex flex-col bg-background'
                style={{ width, height: 480 }}
              >
                <div className='flex h-9 items-center border-b'>
                  <ViewerHeaderActions onOpenPane={() => undefined} />
                </div>
                <div className='min-h-0 flex-1'>
                  <ViewerStage
                    graphicsRef={actor}
                    regionId='browser-viewer-canvas'
                    renderCanvas={() => <div role='img' aria-label='3D model preview' className='size-full' />}
                    controls={<ChatViewerControls />}
                  />
                </div>
              </div>
            </GraphicsProvider>
          </TooltipProvider>
        </KeyboardProvider>,
      );
      const lane = screen.getByTestId('lane');
      expect(lane.dataset['viewerWidth']).toBe(
        width < 320 ? 'xs' : width < 420 ? 'sm' : width < 520 ? 'md' : width < 576 ? 'lg' : 'xl',
      );
      const section = controlsGroup().querySelector<HTMLElement>('[data-tool="section"]')!;
      // The controls line: the row the tools sit on.
      let line = section.parentElement!;
      while (getComputedStyle(line).display !== 'flex' || getComputedStyle(line).flexDirection !== 'row') {
        line = line.parentElement!;
      }
      expect(getComputedStyle(line).flexWrap).toBe(isWrapped ? 'wrap' : 'nowrap');
      const sectionLabel = section.querySelector<HTMLElement>('span')!;
      expect(getComputedStyle(sectionLabel).display !== 'none').toBe(hasToolLabels);
      for (const name of ['Share', 'Export']) {
        const label = screen.getByRole('button', { name }).querySelector('span')!;
        expect(getComputedStyle(label).display !== 'none').toBe(hasHeaderLabels);
      }
      await page.screenshot({
        element: lane,
        path: `../../../../../out/test-results/vitest-browser/viewer-width-tiers/lane-${String(width)}.png`,
      });
    },
  );
});

describe('Viewer width tier in fullscreen in Chromium', () => {
  it('lays out a fullscreen stage at the screen width, not its narrow lane, and returns to the lane on exit', async () => {
    await page.viewport(1280, 800);
    const actor = startGraphics();
    render(
      <KeyboardProvider>
        <TooltipProvider>
          <GraphicsProvider graphicsRef={actor}>
            {/* A narrow lane, as a dock panel publishes it: its tier holds the tool labels back. */}
            <div
              ref={(element) => {
                if (element) {
                  publishViewerWidth(element, 300);
                }
              }}
              data-testid='lane'
              style={{ width: 300, height: 480 }}
            >
              <ViewerStage
                graphicsRef={actor}
                regionId='browser-viewer-canvas'
                renderCanvas={() => <div role='img' aria-label='3D model preview' className='size-full' />}
                controls={<ChatViewerControls />}
              />
            </div>
          </GraphicsProvider>
        </TooltipProvider>
      </KeyboardProvider>,
    );
    const stage = screen.getByTestId('lane').querySelector<HTMLElement>('[data-viewer-frame]')!;
    const sectionLabel = (): HTMLElement =>
      controlsGroup().querySelector<HTMLElement>('[data-tool="section"]')!.querySelector<HTMLElement>('span')!;
    expect(getComputedStyle(sectionLabel()).display).toBe('none');

    await userEvent.click(screen.getByRole('button', { name: 'Enter fullscreen' }));
    await expect.poll(() => document.fullscreenElement).toBe(stage);
    // The stage fills the 1280 px screen, so it publishes the widest tier over the lane's and the labels show.
    await expect.poll(() => stage.dataset['viewerWidth']).toBe('xl');
    await expect.poll(() => getComputedStyle(sectionLabel()).display).not.toBe('none');

    await userEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }));
    await expect.poll(() => document.fullscreenElement).toBeNull();
    // Out of fullscreen the stage publishes nothing, so the lane decides again.
    await expect.poll(() => stage.dataset['viewerWidth']).toBeUndefined();
    await expect.poll(() => getComputedStyle(sectionLabel()).display).toBe('none');
  });
});
