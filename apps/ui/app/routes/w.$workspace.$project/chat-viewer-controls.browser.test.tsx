import '#styles/global.css';
import { cleanup, render, screen, within } from '@testing-library/react';
import { page, userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { GraphicsProvider } from '@taucad/viewer/hooks/use-graphics';
import { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import { ViewerStage } from '@taucad/workbench-panes/shell/viewer-stage';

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
          <div data-testid='stage' style={{ width: '100%', height }}>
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
  }
  await expect.poll(() => screen.queryByRole('button', { name: 'Hide viewer tools' })).not.toBeNull();
};
/** The bar opens out of the corner: it ends 8 px before the toggle, which sits 8 px in from the stage's right edge. */
const expectDocked = (): void => {
  const stage = box(frame());
  const toggleBox = box(toggle());
  expect(stage.right - toggleBox.right).toBeCloseTo(8, 0);
  expect(toggleBox.left - box(bar()).right).toBeCloseTo(8, 0);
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
 * The phone line at each frame width (WP8), beside the show and hide toggle: every tool from 414 px, five from 375 px
 * (390 too), four below, the rest as rows of the trailing More tools drawer. The route has no Comment tool here, so six
 * tools take part.
 */
const phoneLines = [
  {
    width: 414,
    height: 896,
    sections: [
      ['Section view', 'Measure'],
      ['Fit view', 'View in your space'],
      ['Capture view to chat'],
      ['Viewer settings'],
    ],
    overflow: [],
  },
  {
    width: 390,
    height: 844,
    sections: [['Section view', 'Measure'], ['Fit view', 'View in your space'], ['Viewer settings'], ['More tools']],
    overflow: ['Capture view to chat'],
  },
  {
    width: 375,
    height: 812,
    sections: [['Section view', 'Measure'], ['Fit view', 'View in your space'], ['Viewer settings'], ['More tools']],
    overflow: ['Capture view to chat'],
  },
  {
    width: 360,
    height: 800,
    sections: [['Section view', 'Measure'], ['Fit view'], ['Viewer settings'], ['More tools']],
    overflow: ['View in your space', 'Capture view to chat'],
  },
  {
    width: 320,
    height: 640,
    sections: [['Section view', 'Measure'], ['Fit view'], ['Viewer settings'], ['More tools']],
    overflow: ['View in your space', 'Capture view to chat'],
  },
] as const;

/** The hit area along the line, from the reach the line's gap gives each tool (`touch-gap-*`, Rule 1). */
const reachInline = (button: HTMLElement): number =>
  Number.parseFloat(getComputedStyle(button).getPropertyValue('--touch-reach-inline')) || 0;

describe('Viewer controls on phones in Chromium', () => {
  it.each(phoneLines)(
    'opens one line of 36px toolbar tools beside its toggle at $width px, the rest in More tools',
    async ({ width, height, sections: expected, overflow }) => {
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

      // Every tool not in the line is a row of the More tools drawer.
      if (overflow.length > 0) {
        await userEvent.click(screen.getByRole('button', { name: 'More tools' }));
        const drawer = await screen.findByRole('dialog', { name: 'More tools' });
        const rows = within(drawer.querySelector<HTMLElement>('[data-slot=dropdown-menu-drawer-items]')!)
          .getAllByRole('button')
          .map((row) => row.textContent);
        expect(rows).toEqual(overflow);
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

    // Four tools keep the line at 320px; Capture is the More tools drawer's only row, since AR lists nothing.
    await expect
      .poll(() => controlNames())
      .toEqual(['Section view', 'Measure', 'Fit view', 'Viewer settings', 'More tools']);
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
      await userEvent.click(screen.getByRole('button', { name: 'Measure' }));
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
    renderStage({ height: 260, aboveControls: issuesList });
    await openBar();
    await userEvent.click(screen.getByRole('button', { name: 'Section view' }));
    await userEvent.click(screen.getByRole('button', { name: 'Measure' }));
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

describe('Viewer controls on desktop in Chromium', () => {
  it('keeps the compact controls and the real fullscreen, with the host action after it (D12)', async () => {
    await page.viewport(1280, 800);
    renderStage({ height: 480, mobileAction: <ArControl onActivate={() => undefined} /> });
    await openBar();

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

  it('docks the open bar beside its toggle and hides it behind the toggle', async () => {
    await page.viewport(1280, 800);
    renderStage({ height: 480 });
    await openBar();
    expectDocked();

    await userEvent.click(screen.getByRole('button', { name: 'Hide viewer tools' }));
    expect(screen.queryByRole('group', { name: 'Viewer controls' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show viewer tools' }));
    expect(screen.getByRole('group', { name: 'Viewer controls' })).toBeVisible();
  });

  it('opens Viewer settings above the bar, 8 px over it, inside the pane', async () => {
    await page.viewport(1280, 800);
    renderStage({ height: 480 });
    await openBar();
    // Found before the menu opens, which hides the rest of the page from assistive technology.
    const barElement = bar();
    const pane = frame();

    await userEvent.click(screen.getByRole('button', { name: 'Viewer settings' }));
    const menu = await screen.findByRole('menu');
    // The bar sits in the corner beside its toggle, so the menu never fits beside it: it opens above the gear.
    const gear = within(barElement).getByRole('button', { name: 'Viewer settings', hidden: true });
    await expect.poll(() => box(menu).bottom).toBeLessThanOrEqual(box(gear).top);
    expect(box(menu).right).toBeLessThanOrEqual(box(pane).right);

    // A sub-view row's value sits against its chevron at the row's 8 px gap, not mid-row.
    const grid = within(menu).getByRole('menuitem', { name: /^Grid & units, /u });
    const chevron = grid.lastElementChild!;
    expect(box(chevron).left - box(chevron.previousElementSibling!).right).toBeCloseTo(8, 0);
    expect(box(grid).right - box(chevron).right).toBeCloseTo(12, 0);
  });

  it('keeps one Reset viewer settings in the same place, disabled at defaults and enabled after a change (OP17)', async () => {
    await page.viewport(1280, 800);
    // Tall enough for the whole menu above the docked bar, so it does not scroll.
    renderStage({ height: 760 });
    await openBar();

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
    await openBar();

    const gear = screen.getByRole('button', { name: 'Viewer settings' });
    const gearBox = box(gear);
    // The bar's right edge, the gap, the 288 px menu and the gap pass the pane's right edge.
    expect(box(bar()).right + 8 + 288 + 8).toBeGreaterThan(box(frame()).right);
    await userEvent.click(gear);
    const menu = await screen.findByRole('menu');
    await expect.poll(() => box(menu).bottom).toBeLessThanOrEqual(gearBox.top);
  });
});
