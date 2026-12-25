import * as THREE from 'three';
import { WebGPUBackend, WebGPURenderer as ThreeWebGPURenderer } from 'three/webgpu';
import type { ResolvedGraphicsBackend } from '#graphics/graphics-settings.js';
import { reversedDepthTransparentSort } from '#graphics/three/reversed-depth-transparent-sort.js';
import { installLogarithmicGeometryDepth } from '#graphics/three/logarithmic-depth.js';
import { syncGltfSurfaceDepthBias } from '#graphics/three/materials/gltf-surface-depth-bias.js';
import { installWebGpuDepthSampling } from '#graphics/three/webgpu-depth-sampling.js';
import { installInstanceAttributes } from '#graphics/three/instance-attribute-state.js';
import { installWebGlClearState } from '#graphics/three/webgl-clear-state.js';
import { installWebGpuStencilState } from '#graphics/three/webgpu-stencil-state.js';
import { WebGpuInitializationError } from '#graphics/three/webgpu-initialization-error.js';
import { renderOnDemand } from '#graphics/three/render-on-demand.js';
import { createTransmissionLayering, transmissionLayerings } from '#graphics/three/transmission-layering.js';
import {
  GraphicsContextUnavailableError,
  reportWebGpuCanvasLoss,
  webGpuFallbackReason,
} from '#graphics/graphics-backend.js';

/**
 * WebGL renderer instantiated by Tau helpers.
 *
 * @public
 */
export type WebGlRenderer = THREE.WebGLRenderer;

/**
 * WebGPU renderer instantiated by Tau helpers.
 *
 * @public
 */
export type WebGpuRenderer = InstanceType<typeof ThreeWebGPURenderer>;

/**
 * Union returned from {@link createRenderer}.
 *
 * @public
 */
export type RendererInstance = WebGlRenderer | WebGpuRenderer;

/**
 * Tau-owned renderer presets for disparate surfaces:
 *
 * - **`viewport`** — Interactive CAD `<Canvas>`: the node pipeline uses single-sample targets with GTAO and reversed-Z (WebGPU) or logarithmic depth (WebGL2);
 *   classic WebGL retains MSAA, log-depth + N8AO and `powerPreference: 'high-performance'` (matches @react-three/fiber defaults
 *   for object-form `gl` props; factory `gl` must set it explicitly). TRAA/temporal AA is intentionally absent because the viewport runs
 *   `frameloop='demand'` (see `docs/policy/graphics-backend-policy.md`) and temporal effects cannot
 *   converge while the scene is idle. Single-frame edge quality remains a qualification gate for the lean candidate.
 * - **`offscreen`** — Shared/doc bitmap path: MSAA + log-depth + stencil; WebGL omits preserve-buffer (bitmap transfer).
 * - **`showcase`** — Brand surfaces built on TSL node materials (the metal morph loader): always Three's node
 *   renderer so one TSL graph serves both GPU APIs. `backend: 'webgpu'` uses the WebGPU backend and lets Three
 *   fall back to its WebGL 2 backend when no adapter exists; `backend: 'webgl'` pins the WebGL 2 backend through
 *   `forceWebGL`. MSAA and a transparent framebuffer are on; reversed-Z, stencil and log-depth are off because
 *   a single continuously animated object has no depth-fighting risk. `powerPreference` forwards the adapter
 *   hint: spinners ask for the low-power adapter, hero surfaces for the high-performance one. A `presented` WebGPU
 *   canvas presents one frame before creation resolves, as a viewport's does, and reports a canvas the browser
 *   cannot present as a canvas loss.
 *
 * @see `docs/policy/graphics-backend-policy.md`
 * @public
 */
export type RendererUseCase = 'viewport' | 'offscreen' | 'showcase';

/**
 * A showcase canvas together with its adapter hint.
 *
 * @public
 */
export type ShowcaseRendererTarget = Readonly<{
  canvas: HTMLCanvasElement | OffscreenCanvas;
  powerPreference?: 'high-performance' | 'low-power';
  /**
   * The canvas's frames are shown, on the page or copied from it. A presented WebGPU `HTMLCanvasElement` presents one
   * cleared frame before creation resolves, as a viewport's canvas does: where the browser destroys the device instead
   * (Chromium on a software adapter), the creation reports a canvas loss and rejects, and the caller starts again on a
   * fresh canvas, where the backend resolves to WebGL. A renderer that only reads its render targets back leaves it
   * off.
   */
  presented?: boolean;
}>;

/**
 * A canvas together with per-surface choices: the showcase adapter hint, or a readable WebGL canvas.
 *
 * @public
 */
export type RendererTarget = ShowcaseRendererTarget &
  Readonly<{
    /** Keep each WebGL frame readable after it is shown (`canvas.toDataURL`); the WebGPU backends ignore it. */
    preserveDrawingBuffer?: boolean;
    /** Use shared node materials/composition for a viewport, including forced WebGL2 execution. */
    nodePipeline?: boolean;
  }>;

const isShowcaseTarget = (surface: HTMLCanvasElement | OffscreenCanvas | RendererTarget): surface is RendererTarget =>
  'canvas' in surface;

/**
 * Whether a showcase renderer on `backend` must present its first frame: a WebGPU document canvas its caller shows.
 * @param backend - The requested backend.
 * @param surface - The canvas, or the canvas with its showcase choices.
 * @returns Whether to run the first-frame check.
 */
const presentsShowcaseCanvas = (
  backend: ResolvedGraphicsBackend,
  surface: HTMLCanvasElement | OffscreenCanvas | RendererTarget,
): boolean =>
  backend === 'webgpu' &&
  isShowcaseTarget(surface) &&
  surface.presented === true &&
  typeof HTMLCanvasElement !== 'undefined' &&
  surface.canvas instanceof HTMLCanvasElement;

async function initWebGpuIfNeeded(renderer: WebGpuRenderer): Promise<void> {
  await renderer.init();
  installWebGpuDepthSampling(renderer);
  installWebGpuStencilState(renderer);
  installWebGlClearState(renderer);
  installInstanceAttributes(renderer);
}

/**
 * Whether a node renderer's start failed because its WebGL 2 backend got no context. Three's WebGL 2 backend (forced,
 * or the fallback from a WebGPU start) keeps the `null` that `getContext('webgl2')` answered and then reads extensions
 * from it, so the start rejects with an unrelated `TypeError` (`reading 'getSupportedExtensions'`).
 * @param renderer - The node renderer whose start failed.
 * @returns Whether it ended on a WebGL 2 backend without a context.
 */
const lacksWebGlContext = (renderer: WebGpuRenderer): boolean => {
  // Three owns these properties; the published Backend declaration omits them.
  const backend = renderer.backend as unknown as Readonly<{ isWebGLBackend?: boolean; gl?: unknown }>;
  return backend.isWebGLBackend === true && (backend.gl === null || backend.gl === undefined);
};

/** The start of the messages Three's classic `WebGLRenderer` throws when `getContext('webgl2')` answers `null`. */
const webGlContextCreationFailure = 'Error creating WebGL context';

/**
 * Start a node renderer, reporting a WebGL 2 backend that got no context as {@link GraphicsContextUnavailableError}.
 * @param renderer - The node renderer to start.
 * @throws {GraphicsContextUnavailableError} When the browser gave its canvas no WebGL 2 context.
 */
async function initNodeRenderer(renderer: WebGpuRenderer): Promise<void> {
  try {
    await initWebGpuIfNeeded(renderer);
  } catch (error) {
    throw lacksWebGlContext(renderer) ? new GraphicsContextUnavailableError({ cause: error }) : error;
  }
}

/**
 * Construct Three's classic `WebGLRenderer`, reporting a canvas that got no WebGL 2 context as
 * {@link GraphicsContextUnavailableError}.
 * @param options - Canvas, antialiasing, depth and power choices for the classic pipeline.
 * @returns A classic renderer holding the canvas's WebGL 2 context.
 * @throws {GraphicsContextUnavailableError} When the browser gave the canvas no WebGL 2 context.
 */
function createClassicWebGlRenderer(options: THREE.WebGLRendererParameters): THREE.WebGLRenderer {
  try {
    return new THREE.WebGLRenderer(options);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(webGlContextCreationFailure)) {
      throw new GraphicsContextUnavailableError({ cause: error });
    }
    throw error;
  }
}

const destroyAllocatedDevice = (backend: WebGpuRenderer['backend']): void => {
  if (backend instanceof WebGPUBackend) {
    // Three owns this property; the published Backend declaration omits it.
    const gpuBackend = backend as WebGPUBackend & {
      readonly device?: { destroy: () => void };
    };
    gpuBackend.device?.destroy();
  }
};

/** The parts of Three's WebGPU backend a presentation check uses; the published Backend declaration omits them. */
type PresentableWebGpuBackend = Readonly<{
  device?: Readonly<{
    lost: Promise<Readonly<{ reason: string; message: string }>>;
    createCommandEncoder: () => {
      beginRenderPass: (descriptor: unknown) => { end: () => void };
      finish: () => unknown;
    };
    queue: Readonly<{ submit: (buffers: unknown[]) => void; onSubmittedWorkDone: () => Promise<void> }>;
  }>;
  context?: Readonly<{ getCurrentTexture: () => { createView: () => unknown } }>;
}>;

/**
 * The longest wait for the first presented frame's work to finish. A clear completes within milliseconds, a software
 * adapter's within a few; the bound only keeps a stalled queue from holding the renderer's creation. Milliseconds.
 * @public
 */
export const firstCanvasFrameTimeout = 2000;

/** How long a failed first frame waits for the device loss that usually follows it. Milliseconds. */
const firstCanvasFrameLossGrace = 100;

const delay = async (milliseconds: number): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });

/**
 * Present one cleared frame and report whether the device survived it. A browser that cannot allocate the canvas's
 * swap chain (Chromium on a software adapter, whose compositor has no backing to share with the WebGPU canvas)
 * destroys the device within milliseconds of the first presented texture. Checking here, before the scene compiles a
 * single pipeline, lets the viewer start on WebGL at once; found later, the scene's pipeline builds hold the GPU
 * process for tens of seconds on a software adapter before anything can draw again.
 * @param renderer - The initialized renderer, on Three's WebGPU backend.
 * @returns The loss's message when the device was lost, otherwise `undefined`.
 * @throws {WebGpuInitializationError} When the frame could not be presented though the device was not lost: an
 * ordinary failed start, which says nothing about later WebGPU starts on the page.
 */
async function presentFirstCanvasFrame(renderer: WebGpuRenderer): Promise<string | undefined> {
  const backend = renderer.backend as unknown as PresentableWebGpuBackend;
  const { device, context } = backend;
  if (device === undefined || context === undefined) {
    return undefined;
  }
  let lossMessage: string | undefined;
  // Settles only if the device is lost; a healthy device leaves it pending with nothing to release.
  const loss = (async (): Promise<void> => {
    const info = await device.lost;
    lossMessage = info.message || info.reason;
  })();
  let failure: unknown;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const encoder = device.createCommandEncoder();
    encoder
      .beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
          },
        ],
      })
      .end();
    device.queue.submit([encoder.finish()]);
    const stalled = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, firstCanvasFrameTimeout);
    });
    await Promise.race([device.queue.onSubmittedWorkDone(), loss, stalled]);
  } catch (error) {
    // A dropped device rejects the work-done promise; only the device's own loss says the canvas cannot present.
    failure = error;
  } finally {
    clearTimeout(timer);
  }
  // The loss is delivered as its own task; let it land before answering.
  await (failure === undefined ? delay(0) : Promise.race([loss, delay(firstCanvasFrameLossGrace)]));
  if (lossMessage !== undefined) {
    return lossMessage;
  }
  if (failure !== undefined) {
    throw new WebGpuInitializationError(
      `The WebGPU canvas could not present its first frame: ${failure instanceof Error ? failure.message : JSON.stringify(failure)}`,
      { cause: failure },
    );
  }
  return undefined;
}

/**
 * Present the first frame of a WebGPU canvas ({@link presentFirstCanvasFrame}) and release the renderer when it cannot.
 * A device the browser destroyed is reported as a canvas loss, so every later backend resolution on the page answers
 * WebGL.
 * @param renderer - The initialized renderer, on Three's WebGPU backend.
 * @param requestedBackend - The backend whose device the renderer allocated, released on failure.
 * @throws {WebGpuInitializationError} When the canvas could not present its first frame.
 */
async function requireCanvasPresentation(
  renderer: WebGpuRenderer,
  requestedBackend: WebGpuRenderer['backend'],
): Promise<void> {
  let lossMessage: string | undefined;
  try {
    lossMessage = await presentFirstCanvasFrame(renderer);
  } catch (error) {
    renderer.dispose();
    destroyAllocatedDevice(requestedBackend);
    throw error;
  }
  if (lossMessage !== undefined) {
    renderer.dispose();
    destroyAllocatedDevice(requestedBackend);
    reportWebGpuCanvasLoss();
    throw new WebGpuInitializationError(`The WebGPU canvas could not present a frame: ${lossMessage}`);
  }
}

/**
 * The longest a WebGL start waits for the browser's GPU channel to come back after this page's WebGPU device was
 * destroyed by a canvas loss. Chromium tears the channel down with the device and rebuilds it within tens of
 * milliseconds (about 20 on SwiftShader); until then `getContext('webgl2')` answers `null` ("BindToCurrentSequence
 * failed"), the same answer a browser with no WebGL 2 gives for good. Milliseconds.
 * @public
 */
export const webGlContextRecoveryTimeout = 2000;

/** How often a WebGL start asks again for its context while the GPU channel comes back. Milliseconds. */
const webGlContextRecoveryInterval = 25;

/**
 * Instantiate a Tau-normalised Three.js renderer for the given GPU backend and UI surface.
 *
 * @param useCase - Viewport, offscreen or showcase preset (see {@link RendererUseCase}).
 * @param backend - `'webgl'` or `'webgpu'`.
 * @param surface - Backing canvas (`OffscreenCanvas` callers rely on the same cast path as upstream Three.js typings),
 *   or, for the showcase preset, the canvas together with its adapter power hint.
 * @public
 */
export async function createRenderer(
  useCase: 'showcase',
  backend: ResolvedGraphicsBackend,
  surface: HTMLCanvasElement | OffscreenCanvas | ShowcaseRendererTarget,
): Promise<WebGpuRenderer>;
/**
 * Instantiate a Tau-normalised Three.js renderer for any use case.
 *
 * @param useCase - Viewport, offscreen or showcase preset (see {@link RendererUseCase}).
 * @param backend - `'webgl'` or `'webgpu'`.
 * @param surface - Backing canvas, or the canvas together with per-surface choices (the showcase adapter hint, a
 *   readable WebGL canvas).
 * @returns The initialised renderer.
 * @public
 */
export async function createRenderer(
  useCase: RendererUseCase,
  backend: ResolvedGraphicsBackend,
  surface: HTMLCanvasElement | OffscreenCanvas | RendererTarget,
): Promise<RendererInstance>;
/**
 * Implementation of the {@link createRenderer} overloads. A WebGL start that gets no context right after a WebGPU canvas
 * loss on this page is the GPU channel restarting, not a browser without WebGL 2: it asks again, on the same canvas (a
 * canvas that answered `null` has no context), until the channel answers or {@link webGlContextRecoveryTimeout} runs
 * out. Without a canvas loss, no context means no WebGL 2, and the start rejects at once.
 *
 * @param useCase - Viewport, offscreen or showcase preset.
 * @param backend - `'webgl'` or `'webgpu'`.
 * @param surface - Backing canvas, or the canvas with its per-surface choices.
 * @returns The initialised renderer.
 * @public
 */
export async function createRenderer(
  useCase: RendererUseCase,
  backend: ResolvedGraphicsBackend,
  surface: HTMLCanvasElement | OffscreenCanvas | RendererTarget,
): Promise<RendererInstance> {
  for (let waited = 0; ; waited += webGlContextRecoveryInterval) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- each start waits for the GPU channel the one before it found down.
      return await createRendererOnce(useCase, backend, surface);
    } catch (error) {
      const isChannelRestarting =
        error instanceof GraphicsContextUnavailableError && webGpuFallbackReason() === 'canvas-loss';
      if (!isChannelRestarting || waited >= webGlContextRecoveryTimeout) {
        throw error;
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- see above.
    await delay(webGlContextRecoveryInterval);
  }
}

/**
 * One start of {@link createRenderer}.
 *
 * @param useCase - Viewport, offscreen or showcase preset.
 * @param backend - `'webgl'` or `'webgpu'`.
 * @param surface - Backing canvas, or the canvas with its per-surface choices.
 * @returns The initialised renderer.
 */
async function createRendererOnce(
  useCase: RendererUseCase,
  backend: ResolvedGraphicsBackend,
  surface: HTMLCanvasElement | OffscreenCanvas | RendererTarget,
): Promise<RendererInstance> {
  const target = isShowcaseTarget(surface) ? surface : { canvas: surface };
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- Offscreen-backed bitmap path matches upstream typing
  const backingCanvas = target.canvas as HTMLCanvasElement;

  if (useCase === 'showcase') {
    const renderer = new ThreeWebGPURenderer({
      canvas: backingCanvas,
      alpha: true,
      antialias: true,
      depth: true,
      stencil: false,
      logarithmicDepthBuffer: false,
      reversedDepthBuffer: false,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- three.js constructor option name
      forceWebGL: backend === 'webgl',
      powerPreference: isShowcaseTarget(surface) ? surface.powerPreference : undefined,
    });
    await initNodeRenderer(renderer);
    // A presented showcase canvas meets the viewport's browser limit, and reports it the same way: the caller then
    // starts again on a fresh canvas, where the backend resolves to WebGL.
    if (presentsShowcaseCanvas(backend, surface)) {
      await requireCanvasPresentation(renderer, renderer.backend);
    }
    return renderer;
  }

  if (backend === 'webgpu' || (useCase === 'viewport' && target.nodePipeline)) {
    const options: ConstructorParameters<typeof ThreeWebGPURenderer>[0] = {
      canvas: backingCanvas,
      alpha: true,
    };

    if (useCase === 'viewport') {
      Object.assign(options, {
        antialias: false,
        samples: 0,
        reversedDepthBuffer: backend === 'webgpu',
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Three constructor option.
        forceWebGL: backend === 'webgl',
        logarithmicDepthBuffer: backend === 'webgl',
        stencil: true,
      } satisfies Partial<ConstructorParameters<typeof ThreeWebGPURenderer>[0]>);
    } else {
      Object.assign(options, {
        antialias: true,
        logarithmicDepthBuffer: true,
        stencil: true,
      } satisfies Partial<ConstructorParameters<typeof ThreeWebGPURenderer>[0]>);
    }

    const renderer = new ThreeWebGPURenderer(options);
    const requestedBackend = renderer.backend;
    try {
      await initWebGpuIfNeeded(renderer);
    } catch (error) {
      // Three.dispose() calls init again through setAnimationLoop when init never completed.
      // This factory supplied no external device: release any partially allocated one directly.
      destroyAllocatedDevice(requestedBackend);
      if (lacksWebGlContext(renderer)) {
        // Not a WebGPU failure: a WebGL retry would meet the same missing context.
        throw new GraphicsContextUnavailableError({ cause: error });
      }
      throw new WebGpuInitializationError(error instanceof Error ? error.message : String(error), { cause: error });
    }
    if (backend === 'webgpu' && renderer.coordinateSystem !== THREE.WebGPUCoordinateSystem) {
      renderer.dispose();
      destroyAllocatedDevice(requestedBackend);
      throw new WebGpuInitializationError('WebGPU initialization did not select a native WebGPU backend');
    }

    if (useCase === 'viewport' && backend === 'webgpu') {
      await requireCanvasPresentation(renderer, requestedBackend);
    }

    if (useCase === 'viewport') {
      // NodeRenderer does not invoke Material.onBeforeRender. Use its supported
      // draw callback for renderer-dependent surface bias and transmission layering, without per-draw arrays.
      const layering = createTransmissionLayering(renderer);
      transmissionLayerings.set(renderer, layering);
      // oxlint-disable-next-line max-params -- Three draw callback signature; avoid a rest-array allocation per draw.
      renderer.setRenderObjectFunction((object, scene, camera, geometry, material, group, lights, clipping, passId) => {
        if (renderer.logarithmicDepthBuffer) {
          installLogarithmicGeometryDepth(material);
        }
        syncGltfSurfaceDepthBias.call(material, renderer);
        layering.beforeDraw(object, scene, camera, material, passId === 'backSide');
        renderer.renderObject(object, scene, camera, geometry, material, group, lights, clipping, passId);
      });

      // Compensates for `reversedDepthBuffer: true` flipping clip-space Z direction:
      // upstream `reversePainterSortStable` (`node_modules/three/src/renderers/common/RenderList.js`)
      // assumes "larger clip-z = farther", which is INVERTED under reversed-Z and silently sorts
      // transparent geometry front-to-back. See docs/research/webgpu-reversed-z-transparent-sort-inversion.md.
      if (renderer.reversedDepthBuffer) {
        renderer.setTransparentSort(reversedDepthTransparentSort);
      }
    }

    // Viewport and offscreen surfaces render on demand; Three's own loop would request a frame every vsync.
    renderOnDemand(renderer);
    return renderer;
  }

  const webGlOptions: THREE.WebGLRendererParameters = {
    canvas: backingCanvas,
    // Premultiplied, like WebGPU's canvas: overlays alpha-blend onto a transparent clear, which
    // leaves premultiplied pixels; a straight-alpha canvas darkens every fractional-alpha pixel.
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
    ...(isShowcaseTarget(surface) && surface.preserveDrawingBuffer === true ? { preserveDrawingBuffer: true } : {}),
  };

  Object.assign(webGlOptions, {
    stencil: true,
    logarithmicDepthBuffer: true,
  } satisfies THREE.WebGLRendererParameters);

  return createClassicWebGlRenderer(webGlOptions);
}
