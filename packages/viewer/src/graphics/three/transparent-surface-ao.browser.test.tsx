import '#test/browser.css';
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { RootState } from '@react-three/fiber';
import { WebGLBackend } from 'three/webgpu';
import { createActor, createAsyncLogic } from 'xstate';
import { afterEach, expect, inject, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { defaultViewerEnvironment, ViewerEnvironmentProvider } from '#environment/viewer-environment.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';
import { ThreeCanvasInstance } from '#graphics/three/three-canvas-instance.jsx';
import { isViewportWebGpu } from '#graphics/three/viewport-cad-renderer.js';
import type { PostProcessingSettings } from '#graphics/three/post-processing-settings.js';
import type * as rendererModule from '#graphics/three/renderer.js';
import {
  captureRendererOutput as captureInstalledRendererOutput,
  disposeRendererOutput as disposeInstalledRendererOutput,
  installRendererOutput,
} from '@taucad/runtime-testing/browser/three-renderer-output';

const mode = vi.hoisted(() => ({ forceNodeWebGl2: false }));

vi.mock('#graphics/three/renderer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof rendererModule>();
  return {
    ...actual,
    createRenderer: async (...args: Parameters<typeof actual.createRenderer>) => {
      const [useCase, backend, target] = args;
      const renderer =
        mode.forceNodeWebGl2 && 'canvas' in target
          ? await actual.createRenderer('viewport', 'webgl', { canvas: target.canvas, nodePipeline: true })
          : await actual.createRenderer(useCase, backend, target);
      installRendererOutput(renderer, inject('webGpuProfile'));
      return renderer;
    },
  };
});

const captureRendererOutput = async (renderer: rendererModule.RendererInstance): Promise<Uint8ClampedArray> => {
  if (isViewportWebGpu(renderer) && renderer.backend instanceof WebGLBackend) {
    const copy = document.createElement('canvas');
    copy.width = renderer.domElement.width;
    copy.height = renderer.domElement.height;
    const context = copy.getContext('2d');
    if (!context) {
      throw new Error('Node WebGL2 reference requires Canvas2D');
    }
    context.drawImage(renderer.domElement, 0, 0);
    return context.getImageData(0, 0, copy.width, copy.height).data;
  }
  return captureInstalledRendererOutput(renderer);
};

afterEach(() => {
  cleanup();
  mode.forceNodeWebGl2 = false;
});

type Capture = Readonly<{ pixels: Uint8ClampedArray; width: number; height: number }>;

/**
 * Render one frame of a lit floor, a block resting on it and a tilted glass pane in front of both.
 * The pane blends with the surfaces behind it and faces a different way, as window glazing does.
 */
const captureGlassScene = async (displayMode: PostProcessingSettings['displayMode']): Promise<Capture> => {
  await page.viewport(600, 500);
  const actor = createActor(
    graphicsMachine.provide({
      actors: { probeWebGpu: createAsyncLogic({ run: async () => true }) },
    }),
    {
      input: {
        camera: {
          cameraFovAngle: 0,
          cameraView: {
            frameId: 'tau:root',
            target: [0, 0, 0],
            direction: [0, 0, 1],
            up: [0, 1, 0],
            verticalSpan: 4,
            perspectiveZoom: 1,
          },
        },
      },
    },
  ).start();
  let state: RootState | undefined;
  let pending: Promise<void> | undefined;
  let pixels: Uint8ClampedArray | undefined;
  let captureError: Error | undefined;
  let captured = 0;
  let retired = false;
  const Probe = (): ReactNode => {
    state = useThree();
    useFrame((current) => {
      state = current;
      if (!pending && !retired) {
        pending = (async () => {
          try {
            pixels = await captureRendererOutput(current.gl);
            captured++;
          } catch (error) {
            captureError = error instanceof Error ? error : new Error(String(error));
          } finally {
            pending = undefined;
          }
        })();
      }
    }, 4);
    return null;
  };
  try {
    render(
      <div style={{ width: 256, height: 256 }}>
        {/* A software adapter turns AO off; run it there too, as this is what the suite exercises. */}
        <ViewerEnvironmentProvider
          value={{ ...defaultViewerEnvironment, renderTierOverride: { features: { ambientOcclusion: true } } }}
        >
          <GraphicsProvider graphicsRef={actor}>
            <ThreeCanvasInstance
              graphicsBackend='webgpu'
              upDirection='y'
              postProcessingSettings={{ displayMode, radiusCssPixels: 24 }}
              onRetry={() => undefined}
            >
              <mesh>
                <planeGeometry args={[4, 4]} />
                <meshBasicMaterial color={0xff_ff_ff} />
              </mesh>
              <mesh position={[0, 0.5, 0.2]}>
                <boxGeometry args={[3, 1, 0.4]} />
                <meshBasicMaterial color={0xff_ff_ff} />
              </mesh>
              {/* Rows 0.27 to 0.73 of the frame, across the contact line and tilted 50 degrees from the floor. */}
              <mesh position={[0, 0, 1.2]} rotation={[-0.9, 0, 0]}>
                <planeGeometry args={[6, 3]} />
                <meshBasicMaterial color={0x33_66_cc} transparent opacity={0.35} depthWrite={false} />
              </mesh>
              <Probe />
            </ThreeCanvasInstance>
          </GraphicsProvider>
        </ViewerEnvironmentProvider>
      </div>,
    );
    await vi.waitFor(
      () => {
        if (!pending && captured < 4) {
          state?.advance(performance.now(), true);
        }
        if (captureError) {
          throw captureError;
        }
        expect(captured).toBeGreaterThanOrEqual(4);
      },
      { timeout: 45_000 },
    );
    retired = true;
    await pending;
    const { width, height } = state!.gl.domElement;
    return { pixels: new Uint8ClampedArray(pixels!), width, height };
  } finally {
    retired = true;
    await pending;
    if (state) {
      await disposeInstalledRendererOutput(state.gl);
    }
    cleanup();
    actor.stop();
  }
};

/** Mean and row-detrended RMS of each channel over a rectangle given in fractions of the frame. */
const measureRegion = (
  { pixels, width, height }: Capture,
  region: Readonly<{ x0: number; x1: number; y0: number; y1: number }>,
): { mean: number[]; noise: number } => {
  const sums = [0, 0, 0];
  let count = 0;
  let squared = 0;
  let residualCount = 0;
  for (let y = Math.ceil(height * region.y0); y < Math.floor(height * region.y1); y++) {
    for (const channel of [0, 1, 2]) {
      const values: number[] = [];
      for (let x = Math.ceil(width * region.x0); x < Math.floor(width * region.x1); x++) {
        values.push(pixels[(y * width + x) * 4 + channel]!);
      }
      const rowMean = values.reduce((sum, value) => sum + value, 0) / values.length;
      sums[channel]! += rowMean * values.length;
      for (const value of values) {
        squared += (value - rowMean) ** 2;
      }
      residualCount += values.length;
      if (channel === 0) {
        count += values.length;
      }
    }
  }
  return { mean: sums.map((sum) => sum / count), noise: Math.sqrt(squared / residualCount) };
};

// The floor behind these rows is flat and beyond the AO radius from the block's contact line at row 0.5,
// so ambient occlusion has nothing to darken there.
const glassOverFlatFloor = { x0: 0.25, x1: 0.75, y0: 0.64, y1: 0.7 } as const;
// The contact shading itself, seen through the pane.
const glassOverContact = { x0: 0.25, x1: 0.75, y0: 0.5, y1: 0.56 } as const;

it.each(['webgpu', 'node-webgl2'] as const)(
  'should leave blended surfaces out of ambient occlusion: %s',
  async (execution) => {
    mode.forceNodeWebGl2 = execution === 'node-webgl2';
    const withAo = await captureGlassScene('combined');
    const withoutAo = await captureGlassScene('no-ao');
    const contact = measureRegion(withAo, glassOverContact);
    const unoccludedContact = measureRegion(withoutAo, glassOverContact);
    const ao = measureRegion(withAo, glassOverFlatFloor);
    const reference = measureRegion(withoutAo, glassOverFlatFloor);
    const diagnostic = JSON.stringify({ execution, ao, reference, contact, unoccludedContact });
    // The pane really is drawn over this region: it tints the white floor blue.
    expect(reference.mean[2]! - reference.mean[0]!, diagnostic).toBeGreaterThan(20);
    // AO derived from the blended pane's normal over the floor's depth adds grain and false darkening.
    expect(ao.noise, diagnostic).toBeLessThan(0.75);
    expect(contact.noise, diagnostic).toBeLessThan(0.75);
    // The opaque contact behind the pane keeps its shading: AO is not simply switched off under glass.
    expect(unoccludedContact.mean[0]! - contact.mean[0]!, diagnostic).toBeGreaterThan(8);
    for (const channel of [0, 1, 2]) {
      expect(Math.abs(ao.mean[channel]! - reference.mean[channel]!), diagnostic).toBeLessThan(1.5);
    }
  },
);
