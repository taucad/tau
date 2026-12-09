import '#styles/global.css';
import 'dockview-react/dist/styles/dockview.css';
import 'allotment/dist/style.css';
import { cleanup, render } from '@testing-library/react';
import { useFrame, useThree } from '@react-three/fiber';
import type { RootState } from '@react-three/fiber';
import { StrictMode, useLayoutEffect, useState } from 'react';
import { createActor, createAsyncLogic } from 'xstate';
import { afterEach, describe, expect, inject, it, vi } from 'vitest';
import { page, commands, userEvent } from 'vitest/browser';
import { Allotment } from '#components/panes/allotment.js';
import { Dockview } from '#components/panes/dockview.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { flushSync } from 'react-dom';
import { GraphicsProvider, useCameraRig } from '@taucad/viewer/hooks/use-graphics';
import { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import { ThreeCanvasInstance } from '@taucad/viewer/graphics/three/three-canvas-instance';
import type * as RendererModule from '@taucad/viewer/graphics/three/renderer';
import type { RendererInstance } from '@taucad/viewer/graphics/three/renderer';
import {
  captureRendererOutput,
  createRendererOutputCanvas,
  disposeRendererOutput,
  installRendererOutput,
} from '@taucad/runtime-testing/browser/three-renderer-output';
import type { RendererOutputProfile } from '@taucad/runtime-testing/browser/three-renderer-output';

declare module 'vitest' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augment the browser fixture's injected profile.
  interface ProvidedContext {
    webGpuProfile: RendererOutputProfile;
  }
}

const renderers = vi.hoisted(() => new Map<HTMLCanvasElement, RendererInstance>());
vi.mock('@taucad/viewer/graphics/three/renderer', async (importOriginal) => {
  const original = await importOriginal<typeof RendererModule>();
  return {
    ...original,
    createRenderer: async (...args: Parameters<typeof original.createRenderer>) => {
      const renderer = await original.createRenderer(...args);
      installRendererOutput(renderer, inject('webGpuProfile'));
      renderers.set(renderer.domElement, renderer);
      return renderer;
    },
  };
});

/** Preserve UI framing while showing completed final GPU output in the explicit software lane. */
const capture = async (canvas: HTMLCanvasElement, backend: string, label: string): Promise<void> => {
  const renderer = renderers.get(canvas);
  if (!renderer) {
    throw new Error('Resize fixture renderer is unavailable');
  }
  const isTargetReadback = backend === 'webgpu' && inject('webGpuProfile') === 'software';
  let snapshot: HTMLCanvasElement | undefined;
  try {
    if (isTargetReadback) {
      const pixels = await captureRendererOutput(renderer);
      expect(pixels).toHaveLength(canvas.width * canvas.height * 4);
      expect(
        pixels.some((value) => value !== 0),
        'the real final viewport has visible pixels',
      ).toBe(true);
      snapshot = createRendererOutputCanvas({ renderer, pixels });
      snapshot.style.zIndex = 'auto';
      canvas.after(snapshot);
    }
    await page.screenshot({
      path: `../../../../../out/test-results/vitest-browser/viewer-resize/${isTargetReadback ? 'target-readback-' : ''}${backend}-${label}.png`,
    });
  } finally {
    snapshot?.remove();
  }
};

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augment Vitest's command interface.
  interface BrowserCommands {
    recordViewerResize(backend: string, evidence: string): Promise<void>;
  }
}

/** Milliseconds the viewer's canvas holds a resize before it presents: `canvasResizeSettle` in `@taucad/viewer`. */
const resizeSettle = 150;

const frame = async (): Promise<void> =>
  new Promise((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
const actors: Array<{ stop: () => void }> = [];
afterEach(async () => {
  await Promise.all(Array.from(renderers.values(), async (renderer) => disposeRendererOutput(renderer)));
  renderers.clear();
  vi.restoreAllMocks();
  cleanup();
  for (const actor of actors.splice(0)) {
    actor.stop();
  }
});

describe('rendered viewer resize', () => {
  it.each(['webgl', 'webgpu'] as const)(
    'should stretch every resize of a %s drag, the first included, and present the settled size once',
    async (backend) => {
      await page.viewport(1280, 800);
      const actor = createActor(
        graphicsMachine.provide({
          actors: {
            probeWebGpu: createAsyncLogic({
              run: async () => backend === 'webgpu',
            }),
          },
        }),
        { input: {} },
      ).start();
      actors.push(actor);
      let state: RootState | undefined;
      let renderedWidth = 0;
      let renders = 0;
      let renderedAspect = 0;
      let rig: ReturnType<typeof useCameraRig> | undefined;
      const Probe = (): undefined => {
        const get = useThree((value) => value.get);
        const cameraRig = useCameraRig();
        useLayoutEffect(() => {
          state = get();
          rig = cameraRig;
        }, [get, cameraRig]);
        useFrame((value) => {
          renderedWidth = value.size.width;
          renderedAspect = value.camera.projectionMatrix.elements[5] / value.camera.projectionMatrix.elements[0];
          renders += 1;
        }, 4);
        return undefined;
      };
      const view = render(
        <div data-testid='viewer-frame' style={{ width: 900, height: 550 }}>
          <GraphicsProvider graphicsRef={actor}>
            <ThreeCanvasInstance graphicsBackend={backend} onRetry={() => undefined}>
              <mesh>
                <cylinderGeometry args={[1, 0.7, 2, 24]} />
                <meshStandardMaterial color='#16aaa4' />
              </mesh>
              <Probe />
            </ThreeCanvasInstance>
          </GraphicsProvider>
        </div>,
      );
      await vi.waitFor(
        () => {
          expect(renderedWidth).toBe(900);
        },
        { timeout: 45_000 },
      );
      await frame();
      await frame();
      /* Start the drag from a still layout, past the settle window of the mount's own resize. */
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });
      const root = view.getByTestId('viewer-frame');
      const renderer = state!.gl;
      const sizeSpy = vi.spyOn(renderer, 'setSize');
      const cameraBefore = rig!.actorRef.getSnapshot().context.view;
      const samples: Array<{
        expected: number;
        aspect: number;
        rendered: number;
        buffer: number;
        box: number;
        at: number;
        sizeCalls: number;
        frames: number;
        milliseconds: number;
      }> = [];
      /* oxlint-disable eslint/no-await-in-loop -- Each sample observes a distinct displayed frame during one drag. */
      for (const width of [880, 840, 800, 760, 720, 680, 640, 600, 660, 720, 780, 840, 860]) {
        await frame();
        const start = performance.now();
        const beforeRenders = renders;
        const beforeSizes = sizeSpy.mock.calls.length;
        const at = performance.now();
        root.style.width = `${width}px`;
        await frame();
        samples.push({
          at,
          expected: width,
          aspect: renderedAspect,
          rendered: renderedWidth,
          buffer: renderer.domElement.width / renderer.getPixelRatio(),
          box: renderer.domElement.getBoundingClientRect().width,
          sizeCalls: sizeSpy.mock.calls.length - beforeSizes,
          frames: renders - beforeRenders,
          milliseconds: performance.now() - start,
        });
      }
      /* oxlint-enable eslint/no-await-in-loop */
      await commands.recordViewerResize(
        backend,
        JSON.stringify(
          {
            backend,
            webGpuProfile: inject('webGpuProfile'),
            output:
              backend === 'webgpu' && inject('webGpuProfile') === 'software' ? 'target readback' : 'presented canvas',
            userAgent: navigator.userAgent,
            dpr: renderer.getPixelRatio(),
            samples,
          },
          null,
          2,
        ),
      );
      /*
       * The first step of a drag stretches the frame presented at the mount's size over the new layout box: no buffer
       * reallocation or draw lands inside the delivery that starts the drag. Only a step slower than the settle window
       * lets a held size present within it.
       */
      const [first, ...held] = samples;
      expect(first!.box).toBe(880);
      if (first!.milliseconds < resizeSettle) {
        expect(first).toMatchObject({ rendered: 900, buffer: 900, sizeCalls: 0 });
        expect(first!.aspect).toBeCloseTo(900 / 550, 6);
      }
      /*
       * Each step keeps the last presented buffer, its frame stretched over the new layout box. When a slow frame let
       * the layout settle, one resize presents a size the drag has already reached, and the next step stretches that.
       */
      const reached = new Set([900, first!.expected]);
      let presented = first!.buffer;
      const strays = held.filter((sample) => {
        reached.add(sample.expected);
        const isHeld = sample.buffer === presented && sample.sizeCalls === 0;
        const isSettled = reached.has(sample.buffer) && sample.sizeCalls <= 1;
        if (isSettled && !isHeld) {
          presented = sample.buffer;
        }
        return sample.box !== sample.expected || !(isHeld || isSettled);
      });
      expect(strays).toEqual([]);
      /* A resize that follows the last well inside the settle window must be held; a slow runner may never do so. */
      const isPrompt = held.some((sample, index) => sample.at - samples[index]!.at < 100);
      if (isPrompt) {
        expect(held.some((sample) => sample.sizeCalls === 0 && sample.buffer !== sample.expected)).toBe(true);
      }
      /* Once the layout is still, the last size presents with its own aspect, in one resize. */
      const beforeSettle = sizeSpy.mock.calls.length;
      await vi.waitFor(() => {
        expect(renderedWidth).toBe(860);
      });
      expect(renderer.domElement.width / renderer.getPixelRatio()).toBe(860);
      /* The stretch is off: the canvas shows its own buffer at its own size. */
      expect(renderer.domElement.style).toMatchObject({ width: '860px', objectFit: '' });
      expect(renderedAspect).toBeCloseTo(860 / 550, 6);
      expect(sizeSpy.mock.calls.length - beforeSettle).toBeLessThanOrEqual(1);
      const cameraAfter = rig!.actorRef.getSnapshot().context.view;
      expect(cameraAfter.target).toEqual(cameraBefore.target);
      expect(cameraAfter.verticalSpan).toBe(cameraBefore.verticalSpan);
      root.style.display = 'none';
      await frame();
      await frame();
      root.style.width = '700px';
      root.style.display = '';
      await vi.waitFor(() => {
        expect(renderedWidth).toBe(700);
      });
      expect(view.container.querySelector('canvas')).toBe(renderer.domElement);
      await capture(renderer.domElement, backend, 'resized');
      sizeSpy.mockRestore();
    },
  );
  it.each(['webgl', 'webgpu'] as const)(
    'should settle nested sidebar and workbench changes with a retained %s viewer',
    async (backend) => {
      await page.viewport(1280, 800);
      const actor = createActor(
        graphicsMachine.provide({
          actors: {
            probeWebGpu: createAsyncLogic({
              run: async () => backend === 'webgpu',
            }),
          },
        }),
        { input: {} },
      ).start();
      actors.push(actor);
      let renderedWidth = 0;
      let state: RootState | undefined;
      const Probe = (): undefined => {
        const get = useThree((value) => value.get);
        useLayoutEffect(() => {
          state = get();
        }, [get]);
        useFrame((value) => {
          renderedWidth = value.size.width;
        }, 4);
        return undefined;
      };
      const Viewer = (): React.JSX.Element => (
        <GraphicsProvider graphicsRef={actor}>
          <ThreeCanvasInstance graphicsBackend={backend} enableGizmo onRetry={() => undefined}>
            <mesh rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[1, 0.7, 2, 32]} />
              <meshStandardMaterial color='#16aaa4' />
            </mesh>
            <Probe />
          </ThreeCanvasInstance>
        </GraphicsProvider>
      );
      const components = { viewer: Viewer };
      const Fixture = (): React.JSX.Element => {
        const [workbench, setWorkbench] = useState(true);
        return (
          <TooltipProvider>
            <button
              type='button'
              onClick={() => {
                setWorkbench(!workbench);
              }}
            >
              Toggle workbench
            </button>
            <div data-testid='pane-frame' style={{ width: 1200, height: 650 }}>
              <Allotment paneLabels={['Sidebar', 'Viewer', 'Workbench']} proportionalLayout={false}>
                <Allotment.Pane preferredSize={200} minSize={120}>
                  <div className='p-4'>Projects</div>
                </Allotment.Pane>
                <Allotment.Pane minSize={250}>
                  <Dockview
                    components={components}
                    onReady={({ api }) => {
                      api.addPanel({
                        id: 'model',
                        component: 'viewer',
                        title: 'Resize regression model',
                      });
                    }}
                  />
                </Allotment.Pane>
                <Allotment.Pane preferredSize={300} minSize={180} visible={workbench}>
                  <div className='p-4'>Parameters</div>
                </Allotment.Pane>
              </Allotment>
            </div>
          </TooltipProvider>
        );
      };
      const view = render(
        <StrictMode>
          <Fixture />
        </StrictMode>,
      );
      await vi.waitFor(
        () => {
          expect(renderedWidth).toBeGreaterThan(0);
        },
        { timeout: 45_000 },
      );
      await frame();
      await frame();
      const root = view.getByTestId('pane-frame');
      const canvas = state!.gl.domElement;
      /*
       * Each change covers the viewer at once, its held frame stretched over the canvas's box, and presents at that
       * size once the layout is still.
       */
      const check = async (): Promise<void> => {
        const container = canvas.parentElement!.getBoundingClientRect().width;
        expect(canvas.getBoundingClientRect().width).toBeCloseTo(container, 0);
        expect(root.querySelector('canvas')).toBe(canvas);
        await vi.waitFor(() => {
          const expected = canvas.getBoundingClientRect().width;
          expect(renderedWidth).toBeCloseTo(expected, 0);
          expect(canvas.width / state!.gl.getPixelRatio()).toBeCloseTo(expected, 0);
        });
      };
      /* oxlint-disable eslint/no-await-in-loop -- Sample each prepaint resize before applying the next. */
      for (const width of [1100, 1000, 1150, 950, 1200]) {
        await frame();
        root.style.width = `${width}px`;
        await frame();
        await check();
      }
      for (let index = 0; index < 2; index += 1) {
        await frame();
        flushSync(() => {
          view.getByRole('button', { name: 'Toggle workbench' }).click();
        });
        await frame();
        await check();
      }
      for (const name of ['Resize Sidebar and Viewer panes', 'Resize Viewer and Workbench panes']) {
        const sash = await view.findByRole('separator', { name });
        const rectangle = sash.getBoundingClientRect();
        const before = renderedWidth;
        await userEvent.dragAndDrop(sash, root, {
          sourcePosition: { x: rectangle.width / 2, y: 120 },
          targetPosition: {
            x: rectangle.left - root.getBoundingClientRect().left - 60,
            y: 120,
          },
        });
        await frame();
        await check();
        expect(renderedWidth).not.toBe(before);
      }
      /* oxlint-enable eslint/no-await-in-loop */
      await capture(canvas, backend, 'panes');
    },
  );
});
