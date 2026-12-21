import '#styles/panes.browser.css';
import { useCallback } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { KernelIssue } from '@taucad/runtime/types';
import type { IssueMarkerId } from '@taucad/viewer/graphics/metadata/issue-marker';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { CadViewer } from '@taucad/viewer/cad/cad-viewer';
import { ViewerControls } from '@taucad/viewer/cad/viewer-controls';
import { GraphicsProvider, useOptionalGraphics, useOptionalGraphicsSelector } from '@taucad/viewer/hooks/use-graphics';
import { graphicsMachine, selectSvgMarkerIds } from '@taucad/viewer/machines/graphics.machine';
import { ModelLayersPaneviewPanel } from '#model/layers-section.jsx';
import { ViewerIssues } from '#shell/viewer-issues.jsx';
import { ViewerStage } from '#shell/viewer-stage.jsx';
// The JST programmer board's top side as the tscircuit PCB view draws it, carrying its electrical document.
import rawDrawing from 'viewer-fixtures/pcb-electrical.svg?raw';

/*
 * The board's check markers from the issues dock (electronics viewer charter W6): the JST programmer's PCB view with
 * the viewer bar's issues, wired as a host wires them, and the Layers section's Check markers switch, in Chromium.
 */

const drawing = rawDrawing.trim();

type Graphics = Actor<typeof graphicsMachine>;
type Marker = { id: string; severity: 'error' | 'warning'; code?: string; message: string; at: [number, number] };

const { markers } = JSON.parse(/<metadata[^>]*>([^<]*)<\/metadata>/u.exec(drawing)![1]!) as { markers: Marker[] };
const sourceFile = 'board.tsx';

/** The kernel's issues for the board: each check names its marker; a note about the build names none. */
const issues: KernelIssue[] = [
  ...markers.map(
    (marker): KernelIssue => ({
      message: marker.message,
      code: 'RUNTIME',
      severity: marker.severity,
      details: { marker: marker.id, center: { x: marker.at[0], y: marker.at[1] } },
    }),
  ),
  { message: 'Part U3 has no 3D model; a placeholder body is drawn.', code: 'RUNTIME', severity: 'warning' },
];

const noMarkers: ReadonlySet<IssueMarkerId> = new Set();

/** The viewer bar with the issues, wired as the app and the agent plugin wire "Show on board". */
function Bar(): React.JSX.Element {
  const graphics = useOptionalGraphics();
  const markerIds = useOptionalGraphicsSelector(selectSvgMarkerIds, noMarkers);
  const onShowMarker = useCallback(
    (markerId: IssueMarkerId) => {
      graphics?.send({ type: 'revealSvgMarker', markerId });
    },
    [graphics],
  );
  return (
    <ViewerIssues issues={issues} isFailed={false} markerIds={markerIds} onShowMarker={onShowMarker}>
      {({ segment, list }) => <ViewerControls leading={segment} aboveControls={list} />}
    </ViewerIssues>
  );
}

let graphics: Graphics | undefined;
afterEach(() => {
  cleanup();
  graphics?.stop();
  graphics = undefined;
});

const mount = async (): Promise<{ graphicsRef: Graphics; root: ShadowRoot }> => {
  await page.viewport(1200, 900);
  const graphicsRef = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: {} },
  ).start();
  graphics = graphicsRef;
  graphicsRef.send({
    type: 'updateArtifact',
    artifact: { mimeType: 'image/svg+xml', content: drawing },
    hash: 'pcb',
    sourceFile,
  });
  render(
    <GraphicsProvider graphicsRef={graphicsRef}>
      <KeyboardProvider>
        <TooltipProvider>
          <div style={{ display: 'flex', width: 1200, height: 900 }}>
            <div style={{ width: 860, height: 900 }}>
              <ViewerStage
                graphicsRef={graphicsRef}
                regionId='board-canvas'
                regionLabel='PCB view'
                controls={<Bar />}
                renderCanvas={() => (
                  <CadViewer
                    artifact={{ mimeType: 'image/svg+xml', content: drawing }}
                    enableGrid={false}
                    enableAxes={false}
                  />
                )}
              />
            </div>
            <div style={{ width: 340, height: 900 }}>
              <ModelLayersPaneviewPanel params={{ views: [{ title: 'PCB', graphicsRef }] }} />
            </div>
          </div>
        </TooltipProvider>
      </KeyboardProvider>
    </GraphicsProvider>,
  );
  const host = await screen.findByTestId('svg-viewer-host');
  await vi.waitFor(() => {
    expect(host.shadowRoot?.querySelector('[data-slot="check-markers"]')).not.toBeNull();
  });
  return { graphicsRef, root: host.shadowRoot! };
};

const glyphs = (root: ShadowRoot): Element[] => [
  ...root.querySelectorAll('[data-slot="check-markers"] [data-marker-id]'),
];

const openIssues = async (): Promise<HTMLElement> => {
  await userEvent.click(screen.getByRole('button', { name: /Issues:/u }));
  return screen.getByRole('region', { name: 'Issues' });
};

describe('Board check markers from the issues dock (charter W6)', () => {
  it('offers Show on board on each issue that names a drawn marker, and on no other', async () => {
    // The fixture's checks: the JST board's 13 clearance errors and its one trace-style warning.
    expect(markers.filter(({ code }) => code === 'pad-pad-clearance')).toHaveLength(13);
    await mount();
    const list = await openIssues();
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(issues.length);
    expect(within(list).getAllByRole('button', { name: 'Show on board' })).toHaveLength(markers.length);
    const note = rows.find((row) => row.textContent.includes('no 3D model'))!;
    expect(within(note).queryByRole('button', { name: 'Show on board' })).toBeNull();
  });

  it("frames and marks a row's marker, and announces it", async () => {
    const { root } = await mount();
    const target = markers.find(({ code }) => code === 'pad-pad-clearance')!;
    const list = await openIssues();
    const row = within(list)
      .getAllByRole('listitem')
      .find((item) => item.textContent.includes(target.message))!;
    await userEvent.click(within(row).getByRole('button', { name: 'Show on board' }));
    await vi.waitFor(() => {
      expect(root.querySelector<SVGGElement>('[data-revealed]')?.dataset['markerId']).toBe(target.id);
    });
    const view = root.querySelector('svg[aria-label="SVG view"]')!.getBoundingClientRect();
    await vi.waitFor(() => {
      const glyph = root.querySelector('[data-revealed]')!.getBoundingClientRect();
      expect(Math.abs(glyph.x + glyph.width / 2 - (view.x + view.width / 2))).toBeLessThan(2);
      expect(Math.abs(glyph.y + glyph.height / 2 - (view.y + view.height / 2))).toBeLessThan(2);
    });
    expect(root.querySelector('[data-slot="inspect-status"]')?.textContent).toContain(target.message);
  });

  it('hides every marker with the Check markers switch and shows them again', async () => {
    const { root } = await mount();
    expect(glyphs(root)).toHaveLength(markers.length);
    const toggle = screen.getByRole('switch', { name: `Check markers ${markers.length}` });
    await userEvent.click(toggle);
    await vi.waitFor(() => {
      expect(glyphs(root)).toHaveLength(0);
    });
    await userEvent.click(toggle);
    await vi.waitFor(() => {
      expect(glyphs(root)).toHaveLength(markers.length);
    });
  });
});
