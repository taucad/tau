import '#test/browser.css';
/*
 * Viewer parity capture (charter `nanoraster-viewer-parity-charter`, W6, metric D2): mounts the production CadViewer
 * (dark scheme, grid, axes and gizmo off, 768x576) for each parity fixture, settles it, and writes three frames, each as
 * a PNG with the canvas's own alpha, as the page composites it on `#242424`, and with its camera, adapter and backend:
 * the scene with ambient occlusion on and off (the page backdrop and the ground shadow drawn, as the viewer shows them
 * by default, so the canvas is opaque), and the coverage frame (no page backdrop and no ground, so the canvas's alpha is
 * the model's coverage). `libs/tau-examples` renders nanoraster at the same camera and compares the scene over the
 * pixels either renderer covers (`pnpm nx run tau-examples:test:viewer-parity`). Configured by
 * viewer-parity-capture.vitest.browser.config.ts.
 */
import { cleanup, render } from '@testing-library/react';
import { useFrame } from '@react-three/fiber';
import type { RootState } from '@react-three/fiber';
import type { ComponentProps, ReactNode } from 'react';
import { Vector2 } from 'three';
import { createActor, createAsyncLogic } from 'xstate';
import { afterEach, expect, inject, it, vi } from 'vitest';
import { commands } from 'vitest/browser';
import type { Artifact } from '@taucad/runtime';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import {
  captureRendererOutput,
  disposeRendererOutput,
  installRendererOutput,
  premultipliedRendererOutput,
} from '@taucad/runtime-testing/browser/three-renderer-output';
import { CadViewer } from '#cad/cad-viewer.jsx';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';
import type * as threeContextModule from '#graphics/three/three-context.jsx';
import type { ThreeProvider } from '#graphics/three/three-context.jsx';
import type * as rendererModule from '#graphics/three/renderer.js';
import type * as pageBackgroundModule from '#graphics/three/react/page-background.jsx';
import { rendererUsesSoftwareRasterizer } from '#graphics/three/utils/software-rasterizer.js';
import { renderTierFeatures } from '#graphics/three/render-tier.js';
import type { RenderTierOverride } from '#graphics/three/render-tier.js';
import { getGraphicsCameraState } from '#graphics/graphics-camera.js';
import { defaultPostProcessingSettings } from '#graphics/three/post-processing-settings.js';
import { defaultViewerEnvironment, ViewerEnvironmentProvider } from '#environment/viewer-environment.jsx';

type ParityBackend = 'webgpu' | 'webgl';
type ParityCaptureConfig = {
  outDir: string;
  fixtures: Array<{ name: string; glb: string }>;
  backends: ParityBackend[];
};

declare module 'vitest' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Vitest's ProvidedContext is augmented through interface merging.
  interface ProvidedContext {
    parity: ParityCaptureConfig;
  }
}

/*
 * I2: THE ONLY ALTERATIONS OF THE PRODUCTION VIEWER PIPELINE.
 *
 * Software profile: on a software adapter (SwiftShader in CI) the render tier turns off GTAO, FXAA and speculative
 * camera preparation (post-processing.tsx) and drops the environment cubemap from 512 to 64 (react/lights.tsx). The
 * tier's test-only override (`renderTierOverride`) makes the software GPU run the hardware features: AO on, FXAA on,
 * 512 environment. The hardware profile (a real GPU, charter D7) keeps the production tier, and the capture refuses a
 * frame that tier calls software.
 *
 * Both profiles: the ground shadow's overhead self-shadow (ground/ground-self-shadow.ts) is viewer-only. nanoraster
 * has no counterpart yet, so the capture turns it off and the gate compares the shared pipeline. Remove this once
 * nanoraster draws the self-shadow.
 */
const renderTierOverride: RenderTierOverride =
  inject('webGpuProfile') === 'software'
    ? { features: { ...renderTierFeatures('webgpu', 'hardware'), selfShadow: 'off' } }
    : { features: { selfShadow: 'off' } };

let state: RootState | undefined;
let frames = 0;
let captureFrame: (() => Promise<void>) | undefined;

// Capture plumbing, not a pixel change: installs the readback of the final presented frame.
vi.mock('#graphics/three/renderer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof rendererModule>();
  return {
    ...actual,
    createRenderer: async (...args: Parameters<typeof actual.createRenderer>) => {
      const renderer = await actual.createRenderer(...args);
      installRendererOutput(renderer, inject('webGpuProfile'));
      return renderer;
    },
  };
});

function FrameProbe(): undefined {
  useFrame((current) => {
    state = current;
    frames += 1;
    const requested = captureFrame;
    captureFrame = undefined;
    if (requested) {
      void requested();
    }
  }, 4);
  return undefined;
}

// Capture plumbing: a frame counter inside the production ThreeProvider.
vi.mock('#graphics/three/three-context.jsx', async (importOriginal) => {
  const actual = await importOriginal<typeof threeContextModule>();
  return {
    ...actual,
    ThreeProvider: (props: ComponentProps<typeof ThreeProvider>) => (
      <actual.ThreeProvider {...props}>
        {props.children}
        <FrameProbe />
      </actual.ThreeProvider>
    ),
  };
});

/** Whether the mounted viewer draws its page backdrop: the scene frames do; the coverage frame keeps it transparent. */
let drawsPage = true;

// Capture plumbing: the coverage frame takes the model's coverage from the canvas's own alpha, so it leaves the page
// out and the canvas transparent; the scene frames draw the production page backdrop. Set once per mount.
vi.mock('#graphics/three/react/page-background.jsx', async (importOriginal) => {
  const actual = await importOriginal<typeof pageBackgroundModule>();
  return {
    ...actual,
    PageBackgroundProvider: ({ children }: { readonly children: ReactNode }): ReactNode =>
      drawsPage ? <actual.PageBackgroundProvider>{children}</actual.PageBackgroundProvider> : children,
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- `drawsPage` is fixed for the life of a mount.
    usePageBackground: () => (drawsPage ? actual.usePageBackground() : undefined),
  };
});

afterEach(async () => {
  if (state) {
    await disposeRendererOutput(state.gl);
  }
  cleanup();
  state = undefined;
  frames = 0;
});

const config = inject('parity');
const webGpuProfile = inject('webGpuProfile');
const width = 768;
const height = 576;
const settleInvalidations = 20;
/** Milliseconds between settle invalidations. */
const settleInterval = 250;
const captureSamples = 4;
/** The dark-scheme page behind the viewer canvas (D2), one channel of `#242424`. */
const pageBackgroundChannel = 0x24;

const sleep = async (milliseconds: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
};

/** Reads a fixture through the Vite server, which the config allows to serve the fixture directories. */
const readFixture = async (path: string): Promise<Uint8Array<ArrayBuffer>> => {
  const response = await fetch(`/@fs${path}`);
  if (!response.ok) {
    throw new Error(`Cannot read parity fixture ${path}: HTTP ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
};

/**
 * The frame as the page shows it: the canvas's premultiplied bytes blended source-over onto the page background in the
 * encoded domain, as the compositor does, `min(255, c + b·(255 − a)/255)`. Flattening the straight-alpha PNG instead
 * darkens antialiased silhouettes, whose encoded colour can exceed their alpha and clamp when un-premultiplied.
 */
const compositeOnPage = (premultiplied: Uint8ClampedArray): Uint8ClampedArray => {
  const composited = new Uint8ClampedArray(premultiplied.length);
  for (let index = 0; index < premultiplied.length; index += 4) {
    const uncovered = (255 - premultiplied[index + 3]!) / 255;
    for (let channel = 0; channel < 3; channel++) {
      composited[index + channel] = Math.round(premultiplied[index + channel]! + pageBackgroundChannel * uncovered);
    }
    composited[index + 3] = 255;
  }
  return composited;
};

/** A PNG of packed RGBA rows. */
const encodePng = async (pixels: Uint8ClampedArray, size: Vector2): Promise<Blob> => {
  const canvas = new OffscreenCanvas(size.x, size.y);
  canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(pixels), size.x, size.y), 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
};

/** Base64 of a blob, for `commands.writeFile`. */
const blobToBase64 = async (blob: Blob): Promise<string> => {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      resolve(reader.result as string);
    });
    reader.addEventListener('error', () => {
      reject(reader.error ?? new Error('FileReader failed'));
    });
    reader.readAsDataURL(blob);
  });
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
};

const requireState = (): RootState => {
  if (!state) {
    throw new Error('The viewer has not rendered a frame');
  }
  return state;
};

/** Captures the next presented frame. Frames are captured one after another, never concurrently. */
const captureNextFrame = async (renderer: RootState['gl']): Promise<Uint8ClampedArray> => {
  const done = Promise.withResolvers<Uint8ClampedArray>();
  captureFrame = async () => {
    try {
      done.resolve(await captureRendererOutput(renderer));
    } catch (error) {
      done.reject(error);
    }
  };
  requireState().invalidate();
  return done.promise;
};

/** A reference frame: the scene with AO on or off, or the coverage frame. */
type ParityFrame = 'ao-on' | 'ao-off' | 'coverage';
const parityFrames: readonly ParityFrame[] = ['ao-on', 'ao-off', 'coverage'];

const cases = config.fixtures.flatMap((fixture) =>
  config.backends.flatMap((backend) => parityFrames.map((frame) => [fixture.name, backend, frame] as const)),
);

it.each(cases)('should capture the viewer frame of %s on %s: %s', async (name, backend, frame) => {
  const fixture = config.fixtures.find((candidate) => candidate.name === name);
  if (!fixture) {
    throw new Error(`Unknown parity fixture ${name}`);
  }
  const isCoverage = frame === 'coverage';
  const ao = frame !== 'ao-off';
  // The AO-off reference: the production settings object with AO disabled, as the viewer's settings toggle does.
  (defaultPostProcessingSettings as { aoEnabled: boolean }).aoEnabled = ao;
  drawsPage = !isCoverage;
  document.documentElement.classList.add('dark');
  const actor = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => backend === 'webgpu' }) } }),
    // The scene frames keep the production Shadows default (on); the coverage frame draws the model alone.
    { input: { enableShadows: !isCoverage } },
  ).start();
  if (backend === 'webgpu') {
    await vi.waitFor(() => {
      expect(actor.getSnapshot().context.webGpuAvailable).toBe(true);
    });
  }
  const bytes = await readFixture(fixture.glb);
  const artifact: Artifact = { mimeType: 'model/gltf-binary', content: bytes };
  // A host that renders a GLB sends it to graphics too, which hands it to the mesh's presentation (G11b).
  actor.send({
    type: 'updateArtifact',
    artifact: { mimeType: 'model/gltf-binary', content: bytes },
    hash: name,
    sourceFile: 'main.ts',
  });
  render(
    <div role='application' aria-label='CAD canvas' style={{ width, height, position: 'relative' }}>
      <ViewerEnvironmentProvider
        value={{ ...defaultViewerEnvironment, colorScheme: 'dark', graphicsBackend: backend, renderTierOverride }}
      >
        <KeyboardProvider>
          <GraphicsProvider graphicsRef={actor}>
            <CadViewer
              enableGrid={false}
              enableAxes={false}
              enableGizmo={false}
              artifact={artifact}
              artifactHash={name}
              sourceFile='main.ts'
            />
          </GraphicsProvider>
        </KeyboardProvider>
      </ViewerEnvironmentProvider>
    </div>,
  );
  // The renderer draws on demand and may stop after its first frames with nothing left to request another (manifold-logo
  // with AO off stopped at two). Invalidate while waiting for three frames, then drive it until it settles.
  await vi.waitFor(
    () => {
      state?.invalidate();
      expect(frames).toBeGreaterThan(2);
    },
    { timeout: 240_000, interval: 200 },
  );
  for (let invalidation = 0; invalidation < settleInvalidations; invalidation++) {
    requireState().invalidate();
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each invalidation must present before the next one.
    await sleep(settleInterval);
  }
  const renderer = requireState().gl;
  // React Three Fiber types `gl` as a WebGLRenderer; the viewer's renderer is three's WebGPU/WebGL2 node renderer.
  const backendInfo = (
    renderer as unknown as {
      backend: {
        isWebGPUBackend?: boolean;
        device?: { adapterInfo?: { vendor?: string; architecture?: string; description?: string; device?: string } };
        gl?: WebGL2RenderingContext;
      };
    }
  ).backend;
  const isWebGpuBackend = backendInfo.isWebGPUBackend === true;
  if (backend === 'webgpu') {
    // A WebGPU capture that fell back to WebGL2 is not a WebGPU reference.
    expect(isWebGpuBackend, 'WebGPU capture fell back to WebGL2').toBe(true);
  }
  // The adapter's own answer, whatever the override runs.
  const softwareAdapter = rendererUsesSoftwareRasterizer(renderer);
  if (webGpuProfile === 'hardware') {
    expect(softwareAdapter, 'the hardware profile rendered on a software adapter').toBe(false);
  }
  let pixels: Uint8ClampedArray = new Uint8ClampedArray();
  for (let sample = 0; sample < captureSamples; sample++) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Frames are captured one after another; the last one is kept.
    pixels = await captureNextFrame(renderer);
  }
  const size = renderer.getDrawingBufferSize(new Vector2());
  expect([size.x, size.y]).toEqual([width, height]);
  const premultiplied = premultipliedRendererOutput(pixels);
  if (!premultiplied) {
    throw new Error('The renderer capture kept no premultiplied bytes');
  }
  if (!isCoverage) {
    // A scene frame is drawn over the page backdrop; a transparent pixel means the backdrop never drew.
    const transparent = pixels.findIndex((value, index) => index % 4 === 3 && value !== 255);
    expect(transparent, 'the scene frame left a pixel without the page backdrop').toBe(-1);
  }
  const stem = `${config.outDir}/${name}/viewer.${backend}.${frame}`;
  // The straight-alpha frame keeps the canvas's coverage; the composite is what the page shows on `#242424` (a scene
  // frame, already opaque, is unchanged by it).
  await commands.writeFile(`${stem}.png`, await blobToBase64(await encodePng(pixels, size)), 'base64');
  await commands.writeFile(
    `${stem}.composited.png`,
    await blobToBase64(await encodePng(compositeOnPage(premultiplied), size)),
    'base64',
  );
  const camera = getGraphicsCameraState(actor);
  const info = backendInfo.device?.adapterInfo;
  const { gl } = backendInfo;
  const debug = gl?.getExtension('WEBGL_debug_renderer_info');
  const adapter = info
    ? { vendor: info.vendor, architecture: info.architecture, description: info.description, device: info.device }
    : { renderer: debug ? (gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL) as string) : undefined };
  await commands.writeFile(
    `${stem}.json`,
    JSON.stringify(
      {
        fixture: name,
        glb: fixture.glb,
        backend,
        ao,
        frame,
        shadows: !isCoverage,
        camera,
        // The model's bounding-sphere radius in metres, as graphics measured it: the model-relative AO radius's base.
        modelRadius: actor.getSnapshot().context.geometryRadius,
        // The AO radius the frame drew with, in world units and CSS pixels at the camera target; absent with AO off.
        aoRadius: requireState().scene.userData['aoRadius'] as unknown,
        size: [size.x, size.y],
        composited: `viewer.${backend}.${frame}.composited.png`,
        devicePixelRatio: globalThis.devicePixelRatio,
        coarsePointer: globalThis.matchMedia('(pointer: coarse)').matches,
        settings: defaultPostProcessingSettings,
        adapter,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Three's own flag name, read by the gate.
        isWebGPUBackend: isWebGpuBackend,
        profile: webGpuProfile,
        softwareAdapter,
        softwareRasterizerGate:
          webGpuProfile === 'software'
            ? 'render tier override: hardware features, self-shadow off (I2)'
            : 'production, self-shadow off (I2)',
        userAgent: navigator.userAgent,
      },
      undefined,
      2,
    ),
  );
  expect(camera).toBeDefined();
  actor.stop();
});
