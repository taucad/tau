import '#styles/panes.browser.css';
import { useRef } from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { CadViewer } from '@taucad/viewer/cad/cad-viewer';
import { GraphicsProvider } from '@taucad/viewer/hooks/use-graphics';
import { useViewerShortcuts } from '@taucad/viewer/hooks/use-viewer-shortcuts';
import { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import { getModelInteractionUnitState } from '@taucad/viewer/machines/model-interaction.machine';
import { useViewerPartMenu } from '#component-menu/use-viewer-part-menu.jsx';
import { ModelPane } from '#model/model-pane.jsx';
import { ModelHost } from '#model/model.test-utils.jsx';
import { ViewerStage } from '#shell/viewer-stage.jsx';
// The JST programmer board's top side as the tscircuit PCB view draws it, carrying its electrical document.
import rawDrawing from 'viewer-fixtures/pcb-electrical.svg?raw';

// The runtime hands the viewer SVG text trimmed; graphics reads the drawing only when it matches the artifact.
const drawing = rawDrawing.trim();

type MouseOptions = { x?: number; y?: number; button?: 'left' | 'right' };

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    boardMouse(action: 'move' | 'down' | 'up', options?: MouseOptions): Promise<void>;
  }
}

/*
 * 2D inspect on a real board (electronics viewer charter W5): the stage, its hover label and part menu, the bar's keys
 * and the Model pane around the PCB view of the JST programmer, driven by the real mouse and keyboard in Chromium.
 */

type Graphics = Actor<typeof graphicsMachine>;
type Point = readonly [number, number];
type Shape = { type: string; at?: Point; size?: Point };
type Pad = { id: string; component: string; pin: string; name?: string; net?: string; shape: Shape };
type Document = {
  components: Array<{ id: string; refdes: string; at: Point; mpn?: string }>;
  pads: Pad[];
  traces: Array<{ id: string; net?: string; points: number[]; width: number }>;
  vias: Array<{ net?: string }>;
  pours: Array<{ net?: string }>;
};

const document_ = JSON.parse(/<metadata[^>]*>([^<]*)<\/metadata>/u.exec(drawing)![1]!) as Document;
const sourceFile = 'board.tsx';
const unitId = `file:${sourceFile}`;
const realToScreen = /data-real-to-screen-transform="matrix\(([^)]*)\)"/u.exec(drawing)![1]!.split(',').map(Number);

let graphics: Graphics | undefined;
afterEach(() => {
  cleanup();
  graphics?.stop();
  graphics = undefined;
});

/** The bar's keys, mounted inside the stage as the real bar is. */
function Keys(): React.JSX.Element {
  const barRef = useRef<HTMLDivElement>(null);
  useViewerShortcuts(barRef, () => undefined);
  return <div ref={barRef} />;
}

function Board({ graphicsRef }: Readonly<{ graphicsRef: Graphics }>): React.JSX.Element {
  const partMenu = useViewerPartMenu({ graphicsRef });
  return (
    <ViewerStage
      graphicsRef={graphicsRef}
      regionId='board-canvas'
      regionLabel='PCB view'
      partMenu={partMenu}
      controls={<Keys />}
      renderCanvas={({ onComponentSecondaryPointerCandidate }) => (
        <CadViewer
          artifact={{ mimeType: 'image/svg+xml', content: drawing }}
          enableGrid={false}
          enableAxes={false}
          onModelComponentSecondaryPointerCandidate={onComponentSecondaryPointerCandidate}
        />
      )}
    />
  );
}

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
    <ModelHost units={[{ entryPath: sourceFile, graphicsRef }]}>
      <GraphicsProvider graphicsRef={graphicsRef}>
        <KeyboardProvider>
          <div style={{ display: 'flex', width: 1200, height: 900 }}>
            <div style={{ width: 800, height: 900 }}>
              <Board graphicsRef={graphicsRef} />
            </div>
            <div style={{ width: 400, height: 900 }}>
              <ModelPane />
            </div>
          </div>
        </KeyboardProvider>
      </GraphicsProvider>
    </ModelHost>,
  );
  const host = await screen.findByTestId('svg-viewer-host');
  await vi.waitFor(() => {
    expect(host.shadowRoot?.querySelector('[data-slot="inspect"]')).not.toBeNull();
    expect(unit(graphicsRef).manifest?.electrical).toBeDefined();
  });
  return { graphicsRef, root: host.shadowRoot! };
};

const unit = (graphicsRef: Graphics) =>
  getModelInteractionUnitState(graphicsRef.getSnapshot().context.modelInteractionRef.getSnapshot().context, unitId);

/** The page point a board point is drawn at. */
const pagePoint = (root: ShadowRoot, [x, y]: Point): Point => {
  const [a = 0, b = 0, c = 0, d = 0, translateX = 0, translateY = 0] = realToScreen;
  const geometry = root.querySelector<SVGGElement>('[data-slot="geometry"]')!;
  const user = new DOMPoint(a * x + c * y + translateX, b * x + d * y + translateY).matrixTransform(
    geometry.getScreenCTM()!,
  );
  return [user.x, user.y];
};

const moveTo = async (root: ShadowRoot, point: Point): Promise<void> => {
  const [x, y] = pagePoint(root, point);
  await commands.boardMouse('move', { x, y });
};

const clickAt = async (root: ShadowRoot, point: Point, button: 'left' | 'right' = 'left'): Promise<void> => {
  await moveTo(root, point);
  await commands.boardMouse('down', { button });
  await commands.boardMouse('up', { button });
};

const badge = (): HTMLElement => screen.getByTestId('model-component-name-badge');
const status = (root: ShadowRoot): string => root.querySelector('[data-slot="inspect-status"]')?.textContent ?? '';

const u1 = document_.components.find(({ refdes }) => refdes === 'U1')!;
const gndPads = document_.pads.filter(({ net }) => net === 'net:GND');
/** A GND pad of U1 with a name: the pad the acceptance clicks. */
const gndPad = gndPads.find(({ component, name, shape }) => component === u1.id && name && shape.type === 'rect')!;
const gndTrace = document_.traces.find(({ net, points }) => net === 'net:GND' && points.length === 4)!;
const traceMiddle: Point = [
  (gndTrace.points[0]! + gndTrace.points[2]!) / 2,
  (gndTrace.points[1]! + gndTrace.points[3]!) / 2,
];

describe('board inspect in the PCB view (charter W5)', () => {
  it('labels U1 and a GND trace on hover, with the trace layer and width', async () => {
    const { root } = await mount();
    await moveTo(root, u1.at);
    await vi.waitFor(() => {
      expect(badge().textContent).toContain('U1');
    });
    expect(root.querySelector('[data-slot="inspect-hover"] [data-inspect-shape]')).not.toBeNull();

    await moveTo(root, traceMiddle);
    await vi.waitFor(() => {
      expect(badge().textContent).toBe(`GNDTop copper · ${gndTrace.width} mm`);
    });
  });

  it('selects a pad with its part, shows its pin, name and net, and highlights then clears the net by key', async () => {
    const { graphicsRef, root } = await mount();
    await clickAt(root, gndPad.shape.at!);
    await vi.waitFor(() => {
      expect(unit(graphicsRef)).toMatchObject({ selectedComponentIds: [u1.id], selectedFeatureId: gndPad.id });
    });
    const properties = screen.getByRole('group', { name: 'Properties' });
    const card = within(properties).getByRole('region', { name: 'Pad' });
    expect(card.textContent).toContain(`Pin${gndPad.pin}`);
    expect(card.textContent).toContain(`Name${gndPad.name}`);
    expect(within(card).getByRole('button', { name: 'Highlight net GND' })).toBeTruthy();
    expect(within(properties).getByRole('region', { name: 'Pins' })).toBeTruthy();

    await userEvent.keyboard('`');
    await vi.waitFor(() => {
      expect(unit(graphicsRef).highlightedNetIds).toEqual(['net:GND']);
    });
    // Every GND shape the document lists is outlined, and the rest of the board is dimmed.
    const drawn = gndPads.filter(({ shape }) => shape.type !== 'unknown').length;
    const listed = [document_.traces, document_.vias, document_.pours]
      .map((items) => items.filter(({ net }) => net === 'net:GND').length)
      .reduce((sum, count) => sum + count, drawn);
    expect(root.querySelectorAll('[data-slot="inspect-highlight"] [data-inspect-shape]')).toHaveLength(listed);
    expect(root.querySelector('[data-slot="inspect-dim"]')).not.toBeNull();
    expect(status(root)).toContain('Net GND highlighted');

    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => {
      expect(root.querySelector('[data-slot="inspect-highlight"]')).toBeNull();
    });
    expect(unit(graphicsRef).selectedFeatureId).toBe(gndPad.id);
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => {
      expect(unit(graphicsRef)).toMatchObject({ selectedComponentIds: [], selectedFeatureId: undefined });
    });
  });

  it('opens the part menu on a pad with Highlight net and none of the 3D verbs', async () => {
    const { graphicsRef, root } = await mount();
    await clickAt(root, gndPad.shape.at!, 'right');
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Highlight net GND' })).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: 'Hide' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: 'Focus on part' })).toBeNull();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Highlight net GND' }));
    await vi.waitFor(() => {
      expect(unit(graphicsRef).highlightedNetIds).toEqual(['net:GND']);
    });
  });

  it('selects a part and a net from the Model pane by keyboard, marks each on the canvas and announces it', async () => {
    const { root } = await mount();
    // The list is virtual: the filter brings U1's row into it, as a person would.
    const filter = screen.getByRole('searchbox', { name: 'Filter parts' });
    await userEvent.fill(filter, 'U1');
    const part = await screen.findByRole('button', { name: 'U1', pressed: false });
    act(() => {
      part.focus();
    });
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(root.querySelector(`[data-slot="inspect-selection"] [data-inspect-shape="${u1.id}"]`)).not.toBeNull();
    });
    expect(status(root)).toContain('U1');
    expect(status(root)).toContain('selected');

    await userEvent.fill(filter, '');
    const nets = screen.getByRole('button', { name: /^Nets/u });
    act(() => {
      nets.focus();
    });
    await userEvent.keyboard('{Enter}');
    const gnd = await screen.findByRole('button', { name: 'GND', pressed: false });
    act(() => {
      gnd.focus();
    });
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => {
      expect(root.querySelector('[data-slot="inspect-highlight"]')).not.toBeNull();
    });
    expect(status(root)).toContain('Net GND highlighted');
    expect(screen.getByRole('button', { name: 'GND', pressed: true })).toBeTruthy();
  });
});
