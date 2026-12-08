import { createCallbackLogic } from 'xstate';
import type { CanvasHostCommand } from '@taucad/viewer/machines/canvas.machine';
import { hardwareRenderTier } from '@taucad/viewer/graphics/three/render-tier';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { CadViewer } from '@taucad/viewer/cad/cad-viewer';
import { GraphicsProvider } from '@taucad/viewer/hooks/use-graphics';
import type { ModelComponentActionMenuData } from '#component-menu/component-action-menu.jsx';
import { useViewerPartMenu } from '#component-menu/use-viewer-part-menu.jsx';
import { ViewerStage } from '#shell/viewer-stage.jsx';
import type { ViewerStageCanvasProps, ViewerStageProps } from '#shell/viewer-stage.jsx';
import {
  createViewerGraphics,
  firePointer,
  gearComponentId,
  hoverViewerComponent,
  showViewerModel,
  viewerUnitId,
} from '#shell/viewer-graphics.test-utils.js';
import type { ViewerGraphics } from '#shell/viewer-graphics.test-utils.js';

let graphics: ViewerGraphics | undefined;
afterEach(() => {
  graphics?.stop();
  graphics = undefined;
});

const canvas: { props?: ViewerStageCanvasProps } = {};

const renderCanvas = (props: ViewerStageCanvasProps): React.ReactNode => {
  canvas.props = props;
  return <div data-testid='canvas' />;
};

type StageOptions = Omit<ViewerStageProps, 'graphicsRef' | 'regionId' | 'renderCanvas' | 'partMenu'> & {
  readonly hasPartMenu?: boolean;
};

function Stage({ graphicsRef, hasPartMenu = true, ...props }: StageOptions & { readonly graphicsRef: ViewerGraphics }) {
  const partMenu = useViewerPartMenu({ graphicsRef });
  return (
    <ViewerStage
      graphicsRef={graphicsRef}
      regionId='viewer-canvas-test'
      renderCanvas={renderCanvas}
      partMenu={hasPartMenu ? partMenu : undefined}
      {...props}
    />
  );
}

const renderStage = (options: StageOptions = {}) => {
  graphics = createViewerGraphics();
  const graphicsRef = graphics;
  const view = render(
    <KeyboardProvider>
      <TooltipProvider>
        <GraphicsProvider graphicsRef={graphicsRef}>
          <Stage graphicsRef={graphicsRef} {...options} />
        </GraphicsProvider>
      </TooltipProvider>
    </KeyboardProvider>,
  );
  const region = screen.getByRole('application', { name: 'CAD canvas' });
  const layout = region.closest<HTMLElement>('[data-slot="viewer-stage"]')!;
  return { ...view, graphicsRef, region, layout };
};

const boxOf = (element: Element, box: { left: number; top: number; width: number; height: number }): void => {
  element.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: box.left, y: box.top, width: box.width, height: box.height });
};

describe('ViewerStage', () => {
  describe('canvas region', () => {
    it('should hand the canvas its region as event source and view cube container', () => {
      const { region } = renderStage();

      expect(region).toHaveAttribute('id', 'viewer-canvas-test');
      expect(region).toHaveAttribute('tabindex', '0');
      expect(canvas.props?.gizmoContainer).toBe('#viewer-canvas-test');
      expect(canvas.props?.eventSource.current).toBe(region);
      expect(canvas.props?.onComponentSecondaryPointerCandidate).toBeTypeOf('function');
    });

    it('should take no focus and offer no part menu without one', () => {
      const { region } = renderStage({ hasPartMenu: false });

      expect(region).not.toHaveAttribute('tabindex');
      expect(canvas.props?.onComponentSecondaryPointerCandidate).toBeUndefined();
      expect(canvas.props?.eventSource.current).toBe(region);
    });

    it('should open the part menu on a right press that stays on a part', () => {
      const { region } = renderStage();
      showViewerModel(graphics!, 'model-1');

      firePointer(region, 'pointerdown', { button: 2, pointerId: 3, clientX: 50, clientY: 50 });
      act(() => {
        canvas.props?.onComponentSecondaryPointerCandidate?.({ unitId: viewerUnitId, componentId: gearComponentId });
      });
      firePointer(region, 'pointerup', { button: 2, pointerId: 3, clientX: 51, clientY: 50 });

      expect(screen.getByRole('menu')).toBeInTheDocument();
    });
  });

  describe('readiness', () => {
    it('should keep the canvas region busy from a Three canvas mounting until its first frame is on screen', () => {
      const { region, graphicsRef } = renderStage();
      // The stub canvas draws no frames, so nothing is awaited until a Three canvas declares itself.
      expect(region).not.toHaveAttribute('aria-busy');

      const canvasOf = () => graphicsRef.getSnapshot().context.canvas?.ref;
      const hostCanvas = (): void => {
        canvasOf()?.send({
          type: 'hostCreated',
          backend: 'webgpu',
          tier: hardwareRenderTier('webgpu'),
          surface: { width: 800, height: 600, pixelRatio: 1 },
          domElement: document.createElement('canvas'),
          host: createCallbackLogic<CanvasHostCommand, undefined>(() => undefined),
        });
      };
      act(() => {
        graphicsRef.send({ type: 'canvasAttached', canvasId: 'stage', kind: 'canvas' });
      });
      expect(region).toHaveAttribute('aria-busy', 'true');
      act(hostCanvas);
      expect(region).toHaveAttribute('aria-busy', 'true');
      act(() => {
        canvasOf()?.send({ type: 'framePresented' });
      });
      expect(region).not.toHaveAttribute('aria-busy');

      // A replacement canvas (a backend switch or a retry) is busy again until it presents.
      act(() => {
        graphicsRef.send({ type: 'canvasAttached', canvasId: 'replacement', kind: 'canvas' });
        graphicsRef.send({ type: 'canvasDetached', canvasId: 'stage' });
      });
      expect(region).toHaveAttribute('aria-busy', 'true');
      // A canvas that loses its context shows a fallback that draws nothing, and a canvas that goes away leaves
      // nothing to wait for.
      act(() => {
        hostCanvas();
        canvasOf()?.send({ type: 'contextLost' });
      });
      expect(region).not.toHaveAttribute('aria-busy');
      act(() => {
        graphicsRef.send({ type: 'canvasDetached', canvasId: 'replacement' });
      });
      expect(region).not.toHaveAttribute('aria-busy');
    });

    it('should never report busy for an SVG stage, which draws no frames', async () => {
      graphics = createViewerGraphics();
      const graphicsRef = graphics;
      render(
        <KeyboardProvider>
          <TooltipProvider>
            <GraphicsProvider graphicsRef={graphicsRef}>
              <ViewerStage
                graphicsRef={graphicsRef}
                regionId='viewer-canvas-svg'
                renderCanvas={() => (
                  <CadViewer
                    artifact={{
                      mimeType: 'image/svg+xml',
                      content: '<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>',
                    }}
                  />
                )}
              />
            </GraphicsProvider>
          </TooltipProvider>
        </KeyboardProvider>,
      );
      const region = screen.getByRole('application', { name: 'CAD canvas' });
      expect(await screen.findByTestId('svg-viewer-host')).toBeInTheDocument();
      expect(region).not.toHaveAttribute('aria-busy');
      expect(graphicsRef.getSnapshot().context.canvas).toBeUndefined();
    });

    it('should not report busy when the host draws no canvas', () => {
      graphics = createViewerGraphics();
      const graphicsRef = graphics;
      render(
        <KeyboardProvider>
          <TooltipProvider>
            <GraphicsProvider graphicsRef={graphicsRef}>
              <ViewerStage graphicsRef={graphicsRef} regionId='viewer-canvas-none' renderCanvas={() => null} />
            </GraphicsProvider>
          </TooltipProvider>
        </KeyboardProvider>,
      );
      expect(screen.getByRole('application', { name: 'CAD canvas' })).not.toHaveAttribute('aria-busy');
    });
  });

  describe('hover label', () => {
    it('should name the hovered part beside the pointer and hide it when the pointer leaves', () => {
      const { region, layout } = renderStage();
      boxOf(layout, { left: 0, top: 0, width: 800, height: 600 });
      showViewerModel(graphics!, 'model-1');
      hoverViewerComponent(graphics!, gearComponentId);

      firePointer(region, 'pointermove', { clientX: 120, clientY: 80 });

      const badge = screen.getByTestId('model-component-name-badge');
      expect(badge).toHaveTextContent('Herringbone gear');
      expect(badge.style.translate).toBe('128px 90px');

      fireEvent.pointerLeave(region);

      expect(screen.queryByTestId('model-component-name-badge')).not.toBeInTheDocument();
    });

    it('should place the label by its own translate and write no inherited property on the stage', () => {
      const { region, layout } = renderStage();
      boxOf(layout, { left: 0, top: 0, width: 800, height: 600 });
      showViewerModel(graphics!, 'model-1');
      hoverViewerComponent(graphics!, gearComponentId);

      firePointer(region, 'pointermove', { clientX: 120, clientY: 80 });
      firePointer(region, 'pointermove', { clientX: 140, clientY: 90 });

      /* An inherited custom property on the stage restyles every element under it, at every move (WebKit). */
      expect(layout.getAttribute('style')).toBeNull();
      expect(screen.getByTestId('model-component-name-badge').style.translate).toBe('148px 100px');
    });

    it('should read and write nothing in the document for a pointer move while no label is drawn', () => {
      const { region, layout } = renderStage();
      const read = vi.fn(() => DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 600 }));
      layout.getBoundingClientRect = read;
      showViewerModel(graphics!, 'model-1');

      firePointer(region, 'pointermove', { clientX: 120, clientY: 80 });
      firePointer(region, 'pointermove', { clientX: 140, clientY: 90 });

      expect(screen.queryByTestId('model-component-name-badge')).not.toBeInTheDocument();
      expect(read).not.toHaveBeenCalled();
      expect(layout.getAttribute('style')).toBeNull();
    });

    it('should take a move with a button held as a drag: the label hides and keeps its place', () => {
      const { region, layout } = renderStage();
      boxOf(layout, { left: 0, top: 0, width: 800, height: 600 });
      showViewerModel(graphics!, 'model-1');
      hoverViewerComponent(graphics!, gearComponentId);
      firePointer(region, 'pointermove', { clientX: 120, clientY: 80 });
      const badge = screen.getByTestId('model-component-name-badge');

      firePointer(region, 'pointermove', { buttons: 1, clientX: 300, clientY: 300 });
      firePointer(region, 'pointermove', { buttons: 1, clientX: 320, clientY: 310 });

      expect(badge.style.visibility).toBe('hidden');
      expect(badge.style.translate).toBe('128px 90px');

      firePointer(region, 'pointermove', { clientX: 330, clientY: 320 });

      expect(badge.style.visibility).toBe('');
      expect(badge.style.translate).toBe('338px 330px');
    });

    it('should never draw the label for a touch, whose every move is a drag', () => {
      const { region, layout } = renderStage();
      boxOf(layout, { left: 0, top: 0, width: 800, height: 600 });
      showViewerModel(graphics!, 'model-1');
      hoverViewerComponent(graphics!, gearComponentId);

      firePointer(region, 'pointermove', { pointerType: 'touch', buttons: 1, clientX: 120, clientY: 80 });
      firePointer(region, 'pointermove', { pointerType: 'touch', buttons: 1, clientX: 140, clientY: 90 });

      expect(screen.queryByTestId('model-component-name-badge')).not.toBeInTheDocument();
      expect(layout.getAttribute('style')).toBeNull();
    });

    it('should flip the label above the pointer near the bottom controls', () => {
      const { region, layout, container } = renderStage({ controls: <div>Controls</div> });
      boxOf(layout, { left: 0, top: 0, width: 800, height: 600 });
      boxOf(container.querySelector('[data-slot="viewer-controls"]')!, { left: 0, top: 540, width: 800, height: 60 });
      showViewerModel(graphics!, 'model-1');
      hoverViewerComponent(graphics!, gearComponentId);

      firePointer(region, 'pointermove', { clientX: 120, clientY: 500 });

      expect(screen.getByTestId('model-component-name-badge').style.translate).toBe('128px calc(500px - 100% - 10px)');
    });

    it('should hide the label while the part menu is open', () => {
      const { region } = renderStage();
      showViewerModel(graphics!, 'model-1');
      hoverViewerComponent(graphics!, gearComponentId);
      firePointer(region, 'pointermove', { clientX: 50, clientY: 50 });
      expect(screen.getByTestId('model-component-name-badge')).toBeInTheDocument();

      firePointer(region, 'pointerdown', { button: 2, pointerId: 3, clientX: 50, clientY: 50 });
      act(() => {
        canvas.props?.onComponentSecondaryPointerCandidate?.({ unitId: viewerUnitId, componentId: gearComponentId });
      });
      firePointer(region, 'pointerup', { button: 2, pointerId: 3, clientX: 50, clientY: 50 });

      expect(screen.getByRole('menu')).toBeInTheDocument();
      expect(screen.queryByTestId('model-component-name-badge')).not.toBeInTheDocument();
    });

    it('should follow the host on whether a model is drawn', () => {
      const { region } = renderStage({ isModelShown: false });
      showViewerModel(graphics!, 'model-1');
      hoverViewerComponent(graphics!, gearComponentId);

      firePointer(region, 'pointermove', { clientX: 50, clientY: 50 });

      expect(screen.queryByTestId('model-component-name-badge')).not.toBeInTheDocument();
    });

    it('should show no label while no model is drawn', () => {
      const { region } = renderStage();
      hoverViewerComponent(graphics!, gearComponentId);

      firePointer(region, 'pointermove', { clientX: 50, clientY: 50 });

      expect(screen.queryByTestId('model-component-name-badge')).not.toBeInTheDocument();
    });
  });

  describe('decoratePartMenu', () => {
    it('should hand the open menu the host decoration', () => {
      const decoratePartMenu = vi.fn((data: ModelComponentActionMenuData) => data);
      const { region } = renderStage({ decoratePartMenu });
      showViewerModel(graphics!, 'model-1');

      firePointer(region, 'pointerdown', { button: 2, pointerId: 3, clientX: 50, clientY: 50 });
      act(() => {
        canvas.props?.onComponentSecondaryPointerCandidate?.({ unitId: viewerUnitId, componentId: gearComponentId });
      });
      firePointer(region, 'pointerup', { button: 2, pointerId: 3, clientX: 50, clientY: 50 });

      expect(decoratePartMenu).toHaveBeenCalledWith(expect.objectContaining({ unitId: viewerUnitId }));
    });
  });

  describe('status', () => {
    it('should centre the loading pill while no model is drawn and raise it over a model', () => {
      const { container } = renderStage({ status: { kind: 'loading', label: 'Loading gear.glb', progress: 0.42 } });

      expect(screen.getByRole('status')).toHaveTextContent('Loading gear.glb…42%');
      const slot = container.querySelector('[data-slot="viewer-status"]');
      expect(slot).toHaveClass('top-1/2');

      showViewerModel(graphics!, 'model-1');

      expect(slot).toHaveClass('top-[clamp(5rem,16%,8rem)]');
      expect(slot).not.toHaveClass('top-1/2');
    });

    it('should draw a failure as the runtime error overlay inside the region', () => {
      const { region } = renderStage({ status: { kind: 'failed', message: 'Invalid GLB header' } });

      const alert = screen.getByRole('alert', { name: 'CAD runtime error' });
      expect(alert).toHaveTextContent('Invalid GLB header');
      expect(region).toContainElement(alert);
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('should draw a failure with an action as one alert holding what failed, what it means and the action', () => {
      const onRetry = vi.fn();
      const { region } = renderStage({
        status: {
          kind: 'failed',
          summary: 'Couldn’t download model files',
          message: 'Your files are open; the model needs the rest of them to render.',
          action: (
            <button type='button' onClick={onRetry}>
              Try again
            </button>
          ),
        },
      });

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Couldn’t download model files');
      expect(alert).toHaveTextContent('Your files are open; the model needs the rest of them to render.');
      expect(region).toContainElement(alert);
      expect(region).toContainElement(screen.getByTestId('canvas'));
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(onRetry).toHaveBeenCalledOnce();
    });

    it('should draw a failure another live region announces as a group named by its summary, not a second alert', () => {
      const { region } = renderStage({
        status: {
          kind: 'failed',
          summary: 'Couldn’t open this project',
          message: 'The download didn’t finish. Try again.',
          action: <button type='button'>Try again</button>,
          live: false,
        },
      });

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      const group = screen.getByRole('group', { name: 'Couldn’t open this project' });
      expect(group).toHaveTextContent('The download didn’t finish. Try again.');
      expect(region).toContainElement(group);
      expect(group).toContainElement(screen.getByRole('button', { name: 'Try again' }));
    });

    it('should centre a failure with an action where the status pill sits while no model is drawn, and keep it at the top over one', () => {
      const status = {
        kind: 'failed',
        summary: 'Couldn’t open this project',
        message: 'The download didn’t finish. Try again.',
        action: <button type='button'>Try again</button>,
      } as const;
      const { rerender, graphicsRef } = renderStage({ status, isModelShown: false });

      expect(screen.getByRole('alert')).toHaveClass('top-1/2', '-translate-y-1/2');
      expect(screen.getByRole('alert')).not.toHaveClass('top-4');

      rerender(
        <KeyboardProvider>
          <TooltipProvider>
            <GraphicsProvider graphicsRef={graphicsRef}>
              <Stage graphicsRef={graphicsRef} status={status} isModelShown />
            </GraphicsProvider>
          </TooltipProvider>
        </KeyboardProvider>,
      );
      expect(screen.getByRole('alert')).toHaveClass('top-4');
      expect(screen.getByRole('alert')).not.toHaveClass('top-1/2');
    });

    it('should keep the canvas region busy while the host waits for what it will draw (A15e)', () => {
      const { region, rerender, graphicsRef } = renderStage({
        isWaiting: true,
      });
      expect(region).toHaveAttribute('aria-busy', 'true');

      rerender(
        <KeyboardProvider>
          <TooltipProvider>
            <GraphicsProvider graphicsRef={graphicsRef}>
              <Stage graphicsRef={graphicsRef} isWaiting={false} />
            </GraphicsProvider>
          </TooltipProvider>
        </KeyboardProvider>,
      );
      expect(region).not.toHaveAttribute('aria-busy');
    });

    it('should draw the host status content in the status slot', () => {
      renderStage({ statusExtra: <p>Upgrade to keep building</p> });

      expect(screen.getByText('Upgrade to keep building').closest('[data-slot="viewer-status"]')).not.toBeNull();
    });
  });

  describe('slots', () => {
    it('should draw host overlays in the region and the controls over its bottom', () => {
      const { region, container } = renderStage({
        controls: <button type='button'>Fit</button>,
        children: <p>Empty</p>,
      });

      expect(region).toContainElement(screen.getByText('Empty'));
      expect(container.querySelector('[data-slot="viewer-controls"]')).toContainElement(
        screen.getByRole('button', { name: 'Fit' }),
      );
    });
  });

  describe('before the host has a graphics actor', () => {
    function LateStage({
      graphicsRef,
      status,
    }: {
      readonly graphicsRef: ViewerGraphics | undefined;
      readonly status?: ViewerStageProps['status'];
    }): React.JSX.Element {
      const partMenu = useViewerPartMenu({ graphicsRef });
      return (
        <ViewerStage
          graphicsRef={graphicsRef}
          regionId='viewer-canvas-test'
          renderCanvas={renderCanvas}
          partMenu={partMenu}
          status={status}
          statusExtra={<span data-testid='wait-pill' />}
        />
      );
    }
    const renderLate = (ui: React.ReactElement): React.ReactElement => (
      <KeyboardProvider>
        <TooltipProvider>{ui}</TooltipProvider>
      </KeyboardProvider>
    );

    it('should lay out the stage with its status and failure, open no part menu, and keep it when the actor arrives', () => {
      const failed: ViewerStageProps['status'] = {
        kind: 'failed',
        summary: 'You’re offline',
        message: 'Go online, then try again.',
        action: <button type='button'>Try again</button>,
      };
      const view = render(
        renderLate(
          <GraphicsProvider graphicsRef={undefined}>
            <LateStage graphicsRef={undefined} status={failed} />
          </GraphicsProvider>,
        ),
      );
      const region = screen.getByRole('application', { name: 'CAD canvas' });
      const layout = region.closest<HTMLElement>('[data-slot="viewer-stage"]')!;
      expect(screen.getByTestId('wait-pill')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('You’re offline');
      firePointer(region, 'pointerdown', { button: 2, pointerId: 3, clientX: 50, clientY: 50 });
      firePointer(region, 'pointerup', { button: 2, pointerId: 3, clientX: 50, clientY: 50 });
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();

      graphics = createViewerGraphics();
      view.rerender(
        renderLate(
          <GraphicsProvider graphicsRef={graphics}>
            <LateStage graphicsRef={graphics} />
          </GraphicsProvider>,
        ),
      );
      expect(screen.getByRole('application', { name: 'CAD canvas' }).closest('[data-slot="viewer-stage"]')).toBe(
        layout,
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });
});
