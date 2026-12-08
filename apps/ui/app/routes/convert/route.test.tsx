// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { GraphicsProvider } from '@taucad/viewer/hooks/use-graphics';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import { ConversionWarnings, ConverterExportPanel, ConverterViewer } from '#routes/convert/route.js';

vi.mock('@taucad/viewer/cad/cad-viewer', () => ({
  CadViewer: () => <div role='img' aria-label='Model' />,
}));
vi.mock('#components/geometry/cad/capture-view-control.js', () => ({
  CaptureViewControl: () => <button type='button' aria-label='Capture view to chat' />,
}));
vi.mock('@taucad/viewer/cad/viewer-settings', () => ({
  ViewerSettings: () => <button type='button' aria-label='Viewer settings' />,
}));

let activeActor: Actor<typeof graphicsMachine> | undefined;

afterEach(() => {
  activeActor?.stop();
  activeActor = undefined;
});

const renderViewer = (): void => {
  activeActor = createActor(
    graphicsMachine.provide({
      actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) },
    }),
    { input: {} },
  ).start();
  render(
    <KeyboardProvider>
      <TooltipProvider>
        <GraphicsProvider graphicsRef={activeActor}>
          <ConverterViewer
            glbData={new Uint8Array([0x67, 0x6c, 0x54, 0x46])}
            hash='bracket-hash'
            fileName='bracket.step'
          />
        </GraphicsProvider>
      </TooltipProvider>
    </KeyboardProvider>,
  );
};

describe('ConverterViewer', () => {
  it('should show the viewer bar without Capture, in the frame the shortcuts target', () => {
    renderViewer();

    const bar = screen.getByRole('group', { name: 'Viewer controls' });
    expect(
      within(bar)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label') ?? button.textContent),
    ).toEqual(['Section view', 'Measure', 'Fit view', 'Enter fullscreen', 'Viewer settings']);
    expect(bar.closest('[data-viewer-frame]')).toContainElement(screen.getByRole('img', { name: 'Model' }));
  });

  it('should centre the bar in a label container clear of the export panel from md up', () => {
    renderViewer();

    const surface = screen.getByRole('group', { name: 'Viewer controls' }).closest('[data-slot="viewer-controls"]')!;
    // The bar sits in its dock beside the show and hide toggle; the dock fills the strip.
    const dock = surface.parentElement!;
    const strip = dock.parentElement!;
    // Safe centring: a bar wider than the strip starts at its left edge rather than centring off the screen.
    expect(strip).toHaveClass(
      'pointer-events-none',
      'right-2',
      'md:right-84',
      'flex-col',
      'items-center-safe',
      '@container/viewer',
    );
    expect(strip).not.toHaveClass('items-center', 'right-84');
    expect(dock).toHaveAttribute('data-slot', 'viewer-controls-dock');
    expect(strip.lastElementChild).toBe(dock);
  });
});

describe('ConverterExportPanel', () => {
  it('should fold away below md behind an Export toggle, and stay open from md up', async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <ConverterExportPanel>
          <button type='button'>Export STEP</button>
        </ConverterExportPanel>
      </TooltipProvider>,
    );
    const toggle = screen.getByRole('button', { name: 'Export' });
    const panel = document.querySelector<HTMLElement>(`[id="${toggle.getAttribute('aria-controls')}"]`);

    expect(toggle).toHaveClass('md:hidden');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(panel).toHaveClass('max-md:hidden');
    expect(panel).not.toHaveClass('hidden');
    expect(panel).toContainElement(screen.getByRole('button', { name: 'Export STEP' }));

    await user.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(panel).not.toHaveClass('max-md:hidden');

    await user.click(toggle);

    expect(panel).toHaveClass('max-md:hidden');
  });
});

describe('ConversionWarnings', () => {
  it('should list every warning behind a count that says data did not carry over', async () => {
    const user = userEvent.setup();
    render(
      <ConversionWarnings messages={['Sketches were not imported', 'Sketches were not imported', 'PMI omitted']} />,
    );

    const summary = screen.getByText("3 warnings: some of the file's data didn't carry over");
    await user.click(summary);

    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Sketches were not imported',
      'Sketches were not imported',
      'PMI omitted',
    ]);
  });

  it('should render nothing when the file carried over whole', () => {
    const { container } = render(<ConversionWarnings messages={[]} />);

    expect(container).toBeEmptyDOMElement();
  });
});
