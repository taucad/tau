import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';

/**
 * Metal morph loader backend evidence (`shader-policy.ts` site `metal-morph-loader`).
 *
 * The `/loader` route, which only a debug-routes build serves (`TAU_DEBUG_ROUTES=1`, set by this spec's tiers;
 * `apps/ui/app/lib/debug-routes-gate.ts`), exposes `__TAU_METAL_MORPH__` under `TAU_DEBUG`; the spec drives both node-renderer
 * backends through the `?graphicsBackend=` override, reads the generated shader stages, reads a frame back
 * through each backend for a chrome signature (independent of canvas presentation, which headless WebGPU
 * adapters may not provide), samples the presented WebGL canvas, and checks the loop keeps advancing without
 * WebGPU validation noise. A WebGPU request on an adapter that cannot present a WebGPU canvas falls back to WebGL; the
 * rows that prove WebGPU itself run in the WebGPU hardware qualification tier (see `presentsWebGpu`).
 */

type LoaderBackend = 'webgl' | 'webgpu';

/**
 * Whether a WebGPU canvas presents in this run, which it does in the WebGPU hardware qualification tier
 * (`ui-e2e:test:e2e:webgpu` with `TAU_E2E_WEBGPU_PROFILE=hardware`). On the software adapter the browser destroys the
 * device at the first presented frame, and the loader starts again on WebGL, as it would for a user on that browser
 * (`target.presentedGraphicsBackend`). The rows that exist to prove the WebGPU backend run where it presents.
 */
const presentsWebGpu = target.presentedGraphicsBackend('webgpu') === 'webgpu';

/** The loader state's name for the backend a canvas that asked for `backend` draws on in this run. */
const presentedLoaderBackend = (backend: LoaderBackend): LoaderState['backend'] =>
  target.presentedGraphicsBackend(backend) === 'webgpu' ? 'webgpu' : 'webgl2';

/** `test` for a row that proves `backend` itself: a WebGPU row runs where a WebGPU canvas presents. */
const backendProofTest = (backend: LoaderBackend): ReturnType<typeof test.runIf> =>
  test.runIf(backend === 'webgl' || presentsWebGpu);

type LoaderState = Readonly<{
  adaptiveLevel: number;
  backend: 'webgl2' | 'webgpu';
  currentShape: string;
  framesPerSecond: number;
  history: readonly string[];
  isBloomEnabled: boolean;
  isPlaying: boolean;
  nextShape: string;
  phase: 'morph' | 'rest';
  pixelRatio: number;
  status: 'failed' | 'pending' | 'ready';
  targetFrameRate: number;
  transitionCount: number;
  vertexCount: number;
}>;

type LoaderCapture = Readonly<{
  backend: 'webgl2' | 'webgpu';
  bodyContrast: number;
  bodyLuminance: number;
  cornerAlpha: number;
  coverage: number;
  distinctColors: number;
  highlightShare: number;
  shadowShare: number;
  size: number;
}>;

type SpinnerDiagnostics = Readonly<{
  activeCount: number;
  backend: string | undefined;
  isLooping: boolean;
  isFlat: boolean;
  rendererCount: number;
  sourceSize: number;
  subscriberCount: number;
}>;

type LoaderBridge = Readonly<{
  captureFrame: () => Promise<LoaderCapture>;
  getShaderSource: () => Promise<{ readonly fragmentShader: string; readonly vertexShader: string }>;
  getSpinnerDiagnostics: () => SpinnerDiagnostics;
  getState: () => LoaderState;
}>;

type LoaderWindow = typeof globalThis & { __TAU_METAL_MORPH__?: LoaderBridge };

/** Document-space rectangle of the stage inside a full-page screenshot. */
type StageRegion = Readonly<{
  height: number;
  width: number;
  x: number;
  y: number;
}>;

type StageStatistics = Readonly<{
  centreContrast: number;
  centreLuminance: number;
  cornerSpread: number;
  distinctBuckets: number;
  dominantShare: number;
  highlightShare: number;
  shadowShare: number;
}>;

const webgpuValidationPatterns: readonly RegExp[] = [
  /Vertex buffer slot \d+ required/,
  /Invalid CommandBuffer/,
  /depth-stencil format mismatch/,
  /uncaptured error/i,
  /shader compilation error/i,
];

const stageName = /liquid metal loader showcase/i;
/** Icosphere at detail 5: `10 * 4^5 + 2`. */
const expectedVertexCount = 40_962;
/** Spinners the showcase mounts before any toggle: the working chat-row sample. */
const chatRowSpinnerCount = 1;

const readState = async (): Promise<LoaderState | undefined> =>
  target.evaluate(() => (globalThis as LoaderWindow).__TAU_METAL_MORPH__?.getState());

const readField = async <Key extends keyof LoaderState>(key: Key): Promise<LoaderState[Key] | undefined> => {
  const state = await readState();
  return state?.[key];
};

/** Read the current pose back through the active backend and keep the statistics as a test artifact. */
const captureStage = async (name: string): Promise<LoaderCapture> => {
  const capture = await target.evaluate(async () => (globalThis as LoaderWindow).__TAU_METAL_MORPH__?.captureFrame());
  if (!capture) {
    throw new Error('The metal morph loader debug bridge is missing.');
  }
  await target.writeArtifact(`metal-morph-capture-${name}.json`, JSON.stringify(capture));
  return capture;
};

const readSpinnerDiagnostics = async (): Promise<SpinnerDiagnostics | undefined> =>
  target.evaluate(() => (globalThis as LoaderWindow).__TAU_METAL_MORPH__?.getSpinnerDiagnostics());

/** Share of covered pixels on the largest inline spinner, read from the 2D canvas the service paints. */
const sampleSpinnerCoverage = async (): Promise<number> =>
  target.evaluate(() => {
    const canvases = [...document.querySelectorAll<HTMLCanvasElement>('span[data-state] canvas')];
    const painted = canvases.toSorted((first, second) => second.width - first.width)[0];
    const context = painted?.getContext('2d');
    if (!painted || !context || painted.width === 0) {
      return 0;
    }
    const { data } = context.getImageData(0, 0, painted.width, painted.height);
    let covered = 0;
    for (let offset = 3; offset < data.length; offset += 4) {
      if ((data[offset] ?? 0) > 128) {
        covered += 1;
      }
    }
    return covered / (painted.width * painted.height);
  });

/** Milliseconds; software adapters prefilter the studio and compile the pipelines slowly. */
const readyTimeout = 120_000;
/** Milliseconds; two transitions at the default timing plus software-renderer slack. */
const sequenceTimeout = 90_000;
/** Milliseconds for a playback toggle to settle. */
const playbackTimeout = 15_000;

/**
 * The showcase frame loop's governor (`showcase-frame-loop.ts`): a statistics window whose average frame interval exceeds
 * the target interval by this ratio counts as slow, and two slow windows take one step.
 */
const governorSlowRatio = 1.35;
/** The governor's last step, `adaptiveLevels.frameRate`: higher pixel ratio, bloom and frame rate are all shed. */
const governorFloor = 3;
/** Frames per second the governor caps the loop to at its floor. */
const governorFrameRate = 30;
/** Milliseconds; at most three steps of two slow statistics windows, each at least five clamped frames. */
const governorTimeout = 90_000;
/** Milliseconds; the median frame interval a real GPU must hold (the hardware profile, run by the GPU smoke). */
const hardwareFrameIntervalBudget = 400;

/** Poll from the runner rather than `target.waitFor`: the command transport drops the optional timeout. */
const waitForReady = async (): Promise<LoaderState> => {
  await expect.poll(async () => readField('status'), { timeout: readyTimeout }).toBe('ready');
  const state = await readState();
  if (!state) {
    throw new Error('The metal morph loader debug bridge is missing.');
  }
  return state;
};

/**
 * Downsample the stage out of a page screenshot and describe its tonal signature. A page screenshot is used
 * because an element screenshot waits for the animating stage to hold still, which a software adapter never
 * manages inside the action budget.
 */
const analyseStage = async (pngBase64: string, region: StageRegion): Promise<StageStatistics> =>
  target.evaluate(
    async ({ encoded, stage: crop }) => {
      const image = new Image();
      const loaded = new Promise<void>((resolve, reject) => {
        image.addEventListener('load', () => {
          resolve();
        });
        image.addEventListener('error', () => {
          reject(new Error('Metal morph stage screenshot could not be decoded.'));
        });
      });
      image.src = `data:image/png;base64,${encoded}`;
      await loaded;

      const size = 64;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext('2d');
      if (!context) {
        throw new Error('2D canvas is unavailable for stage qualification.');
      }
      context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, size, size);
      const pixels = context.getImageData(0, 0, size, size).data;
      const histogram = new Map<number, number>();
      const centre: number[] = [];
      const corners: number[] = [];
      let highlights = 0;
      let shadows = 0;
      const cornerReach = 6;
      // The renderer badge sits over the top-left corner, so the page surface is sampled at the other three.
      const isBadgeCorner = (x: number, y: number): boolean => x < cornerReach && y < cornerReach;
      for (let index = 0; index < pixels.length; index += 4) {
        const luminance = (pixels[index]! * 0.2126 + pixels[index + 1]! * 0.7152 + pixels[index + 2]! * 0.0722) / 255;
        const bucket =
          Math.floor(pixels[index]! / 8) * 1024 +
          Math.floor(pixels[index + 1]! / 8) * 32 +
          Math.floor(pixels[index + 2]! / 8);
        histogram.set(bucket, (histogram.get(bucket) ?? 0) + 1);
        const pixelIndex = index / 4;
        const x = pixelIndex % size;
        const y = Math.floor(pixelIndex / size);
        const dx = x - (size - 1) / 2;
        const dy = y - (size - 1) / 2;
        if (dx * dx + dy * dy <= (size * 0.22) ** 2) {
          centre.push(luminance);
          if (luminance > 0.85) {
            highlights += 1;
          }
          if (luminance < 0.25) {
            shadows += 1;
          }
        }
        const nearCorner = (x < cornerReach || x >= size - cornerReach) && (y < cornerReach || y >= size - cornerReach);
        if (nearCorner && !isBadgeCorner(x, y)) {
          corners.push(luminance);
        }
      }
      const mean = centre.reduce((sum, value) => sum + value, 0) / centre.length;
      const variance = centre.reduce((sum, value) => sum + (value - mean) ** 2, 0) / centre.length;
      return {
        centreContrast: Math.sqrt(variance),
        centreLuminance: mean,
        cornerSpread: Math.max(...corners) - Math.min(...corners),
        distinctBuckets: histogram.size,
        dominantShare: Math.max(...histogram.values()) / (size * size),
        highlightShare: highlights / centre.length,
        shadowShare: shadows / centre.length,
      };
    },
    { encoded: pngBase64, stage: region },
  );

/**
 * Screenshot the page and locate the stage within it, in document coordinates. The stage is centred in the
 * viewport first: the app scrolls inside its own container, so a page screenshot is viewport sized.
 */
const screenshotStage = async (artifactName: string): Promise<{ png: string; region: StageRegion }> => {
  await target.evaluate(() => {
    document
      .querySelector('[role="img"][aria-label="Liquid metal loader showcase"]')
      ?.scrollIntoView({ block: 'center' });
  });
  await target.delay(300);
  const box = await target.boundingBox(selectors.getByRole('img', { name: stageName }));
  if (!box) {
    throw new Error('The metal morph stage has no bounding box.');
  }
  const scroll = await target.evaluate(() => ({ x: globalThis.scrollX, y: globalThis.scrollY }));
  const png = await target.screenshot(undefined, artifactName);
  return { png, region: { x: box.x + scroll.x, y: box.y + scroll.y, width: box.width, height: box.height } };
};

const hasSameShapePairRun = (history: readonly string[]): boolean => {
  for (let end = 4; end <= history.length; end += 1) {
    const run = history.slice(end - 4, end);
    if (new Set(run).size === 2 && run.every((shape, index) => index === 0 || shape !== run[index - 1])) {
      return true;
    }
  }
  return false;
};

/** Reduced motion holds the loop at its deterministic first frame, so both backends draw the same pose. */
const captureRestingStage = async (backend: LoaderBackend): Promise<LoaderCapture> => {
  await target.navigate(`/loader?graphicsBackend=${backend}`);
  const state = await waitForReady();
  expect(state.isPlaying).toBe(false);
  const capture = await captureStage(`resting-${backend}`);
  expect(capture.backend).toBe(backend === 'webgpu' ? 'webgpu' : 'webgl2');
  return capture;
};

const expectNoRendererNoise = async (pageErrorStart: number, consoleStart: number): Promise<void> => {
  const events = await target.events();
  expect(events.pageErrors.slice(pageErrorStart)).toEqual([]);
  const validationNoise = events.consoleMessages
    .slice(consoleStart)
    .filter((message) => webgpuValidationPatterns.some((pattern) => pattern.test(message.text)));
  expect(validationNoise).toEqual([]);
};

test.describe('metal morph loader', () => {
  for (const backend of ['webgpu', 'webgl'] as const satisfies readonly LoaderBackend[]) {
    backendProofTest(backend)(`compiles the liquid metal body through Three ${backend}`, async () => {
      const initial = await target.events();
      await target.navigate(`/loader?graphicsBackend=${backend}`);
      const state = await waitForReady();
      expect(state.backend).toBe(backend === 'webgpu' ? 'webgpu' : 'webgl2');

      const source = await target.evaluate(async () =>
        (globalThis as LoaderWindow).__TAU_METAL_MORPH__?.getShaderSource(),
      );
      expect(source?.vertexShader.length).toBeGreaterThan(1000);
      expect(source?.fragmentShader.length).toBeGreaterThan(1000);
      if (backend === 'webgpu') {
        expect(source?.vertexShader).toContain('@vertex');
        expect(source?.fragmentShader).toContain('@fragment');
      } else {
        expect(source?.vertexShader).toContain('#version 300 es');
        expect(source?.fragmentShader).toContain('#version 300 es');
      }
      expect(source?.vertexShader).toContain('shapeSample4');
      await expectNoRendererNoise(initial.pageErrors.length, initial.consoleMessages.length);
    });

    backendProofTest(backend)(`renders a chrome body with highlights and dark facets through ${backend}`, async () => {
      await target.navigate(`/loader?graphicsBackend=${backend}`);
      const state = await waitForReady();
      expect(state.backend).toBe(backend === 'webgpu' ? 'webgpu' : 'webgl2');

      const capture = await captureStage(`body-${backend}`);
      expect(capture.backend).toBe(state.backend);
      expect(capture.size).toBe(256);
      expect(capture.coverage, `${backend}: the body must fill a fair share of the stage`).toBeGreaterThan(0.08);
      expect(capture.coverage, `${backend}: the body must leave air around it`).toBeLessThan(0.75);
      expect(capture.distinctColors, `${backend}: chrome must carry a wide tonal range`).toBeGreaterThan(40);
      expect(
        capture.bodyContrast,
        `${backend}: fillets and flats must alternate highlights and shadows`,
      ).toBeGreaterThan(0.08);
      expect(
        capture.highlightShare + capture.shadowShare,
        `${backend}: chrome needs both bright and dark regions`,
      ).toBeGreaterThan(0.05);
    });

    backendProofTest(backend)(
      `keeps the transparent canvas clear outside the body silhouette through ${backend}`,
      async () => {
        await target.navigate(`/loader?graphicsBackend=${backend}`);
        await waitForReady();

        const capture = await captureStage(`corners-${backend}`);
        expect(
          capture.cornerAlpha,
          `${backend}: the readback corners must stay clear of the body and its halo`,
        ).toBeLessThan(0.05);
        if (backend === 'webgl') {
          // The presented canvas composites over the page; WebGL always presents, headless WebGPU may not.
          await target.delay(300);
          const { png, region } = await screenshotStage(`metal-morph-page-corners-${backend}.png`);
          const stage = await analyseStage(png, region);
          expect(stage.cornerSpread, 'the page surface must show through the canvas corners').toBeLessThan(0.08);
          expect(stage.distinctBuckets, 'the presented canvas must carry the chrome').toBeGreaterThan(40);
          expect(stage.centreContrast, 'the presented canvas must alternate highlights and shadows').toBeGreaterThan(
            0.08,
          );
        }
      },
    );

    test(`advances the sequence under the pair rule and holds when paused through ${backend}`, async () => {
      await target.navigate(`/loader?graphicsBackend=${backend}`);
      const state = await waitForReady();
      expect(state.backend).toBe(presentedLoaderBackend(backend));
      await expect
        .poll(async () => readField('transitionCount'), { timeout: sequenceTimeout })
        .toBeGreaterThanOrEqual(2);
      const advanced = await readState();
      expect(advanced?.history.length).toBeGreaterThanOrEqual(3);
      expect(hasSameShapePairRun(advanced?.history ?? [])).toBe(false);
      expect(new Set(advanced?.history).size).toBeGreaterThanOrEqual(2);

      await target.click(selectors.getByRole('button', { name: /pause loader animation/i }));
      await expect.poll(async () => readField('isPlaying'), { timeout: playbackTimeout }).toBe(false);
      const paused = await readState();
      await target.delay(400);
      const held = await readState();
      expect(held?.transitionCount).toBe(paused?.transitionCount);
      expect(held?.isPlaying).toBe(false);

      await target.click(selectors.getByRole('button', { name: /play loader animation/i }));
      await expect.poll(async () => readField('isPlaying'), { timeout: playbackTimeout }).toBe(true);
    });
  }

  test('renders one body of 40,962 vertices with the bloom chain enabled', async () => {
    await target.navigate('/loader?graphicsBackend=webgpu');
    const state = await waitForReady();
    expect(state.backend).toBe(presentedLoaderBackend('webgpu'));
    expect(state.vertexCount).toBe(expectedVertexCount);
    expect(state.isBloomEnabled).toBe(true);
    expect(state.history).toHaveLength(1);
  });

  /*
   * A frame interval in milliseconds is a real-GPU claim. On the software profile (SwiftShader) the browser rasterizes and
   * composites every frame on the CPU, so the median measured CI's CPU (416 to 750 ms on the timing-budget lane), not the
   * loader. The GPU smoke runs this row on the hardware profile, where the budget holds. On every profile the row asserts
   * the work the loop does when frames run long: its governor sheds the reduced pixel ratio, bloom and the frame rate in
   * turn, and the loop keeps drawing the sequence at that floor.
   */
  test('sustains the loop under a bounded frame interval', async () => {
    await target.navigate('/loader?graphicsBackend=webgpu');
    const ready = await waitForReady();
    await target.delay(500);
    const intervals = await target.evaluate(
      async () =>
        new Promise<number[]>((resolve) => {
          const samples: number[] = [];
          let previous = performance.now();
          const tick = (now: number): void => {
            samples.push(now - previous);
            previous = now;
            if (samples.length >= 90) {
              resolve(samples.slice(10));
              return;
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    const sorted = [...intervals].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
    const isSlow = median > (1000 / ready.targetFrameRate) * governorSlowRatio;
    if (isSlow) {
      await expect.poll(async () => readField('adaptiveLevel'), { timeout: governorTimeout }).toBe(governorFloor);
    }
    const state = await readState();
    await target.writeArtifact(
      'metal-morph-frame-timing.json',
      JSON.stringify({
        backend: state?.backend,
        median,
        p95,
        samples: sorted.length,
        framesPerSecond: state?.framesPerSecond,
        adaptiveLevel: state?.adaptiveLevel,
        targetFrameRate: state?.targetFrameRate,
        pixelRatio: state?.pixelRatio,
        isBloomEnabled: state?.isBloomEnabled,
      }),
    );
    expect(state?.backend).toBe(presentedLoaderBackend('webgpu'));
    if (isSlow) {
      expect(state?.isBloomEnabled, 'bloom is shed at the governor floor').toBe(false);
      expect(state?.targetFrameRate).toBe(Math.min(governorFrameRate, ready.targetFrameRate));
      expect(state?.pixelRatio).toBeLessThanOrEqual(ready.pixelRatio);
      // The loop still draws at its floor: the sequence keeps advancing rather than stalling.
      const transitionCount = state?.transitionCount ?? 0;
      await expect
        .poll(async () => readField('transitionCount'), { timeout: sequenceTimeout })
        .toBeGreaterThan(transitionCount);
      expect(await readField('isPlaying')).toBe(true);
    }
    if (target.currentWebGpuProfile() === 'hardware') {
      expect(median, 'median frame interval in milliseconds').toBeLessThan(hardwareFrameIntervalBudget);
    }
  });

  /**
   * Whether the inline spinners render a body for a page that asked for `backend`. The shared spinner renderer runs on
   * WebGPU, or on WebGL when the page asks for WebGL (`metal-morph-spinner-service.ts`): where a WebGPU canvas cannot
   * present, the page keeps its flat stand-ins rather than copying a WebGL frame into every spinner (UI Policy,
   * steady-state decorations).
   */
  const rendersSpinners = (backend: LoaderBackend): boolean => backend === 'webgl' || presentsWebGpu;

  /** Mount the 40 px and 96 px spinners beside the chat-row sample. */
  const mountSpinnerSizes = async (): Promise<void> => {
    // The showcase's working chat-row sample is a spinner of its own, mounted from the start.
    await expect
      .poll(async () => readSpinnerDiagnostics().then((diagnostics) => diagnostics?.subscriberCount))
      .toBe(chatRowSpinnerCount);
    // Toggle from the keyboard, as a keyboard user does. On a software adapter the stage keeps the GPU busy, and a
    // pointer click took 9 to 11 s locally; a forced click on the switch was lost in two runs of eight.
    await target.press(selectors.getByLabelText('Render 40 px and 96 px spinners'), 'Space');
  };

  for (const backend of ['webgpu', 'webgl'] as const satisfies readonly LoaderBackend[]) {
    const title = rendersSpinners(backend)
      ? `shares one renderer across the inline spinners through ${backend}`
      : `keeps the inline spinners flat, with no renderer, when the ${backend} canvas cannot present`;
    test(title, async () => {
      await target.navigate(`/loader?graphicsBackend=${backend}`);
      await waitForReady();
      await mountSpinnerSizes();

      if (!rendersSpinners(backend)) {
        // The service settles on its flat mode, a product state, so the row waits for it rather than for a renderer.
        await expect
          .poll(
            async () =>
              readSpinnerDiagnostics().then((diagnostics) => ({
                isFlat: diagnostics?.isFlat,
                rendererCount: diagnostics?.rendererCount,
                subscriberCount: diagnostics?.subscriberCount,
              })),
            { timeout: readyTimeout },
          )
          .toEqual({ isFlat: true, rendererCount: 0, subscriberCount: chatRowSpinnerCount + 2 });
        const flat = await target.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('span[data-state]')]
            .filter((spinner) => spinner.querySelector('canvas'))
            .map((spinner) => ({
              state: spinner.dataset['state'],
              hasStandIn: spinner.querySelector(':scope > span') !== null,
            })),
        );
        expect(flat).toEqual(
          Array.from({ length: chatRowSpinnerCount + 2 }, () => ({ state: 'pending', hasStandIn: true })),
        );
        const diagnostics = await readSpinnerDiagnostics();
        // No renderer, so no backend: the bridge's JSON drops the undefined field.
        expect(diagnostics?.backend).toBeUndefined();
        expect(diagnostics).toMatchObject({ frameCount: 0, isLooping: false });
        expect(await sampleSpinnerCoverage(), 'no frame is copied into a flat spinner').toBe(0);
        await target.writeArtifact(`metal-morph-spinner-diagnostics-${backend}.json`, JSON.stringify(diagnostics));
        return;
      }

      // Three spinners, one renderer: the count the browser's sixteen-context cap makes matter.
      await expect
        .poll(
          async () =>
            readSpinnerDiagnostics().then((diagnostics) => ({
              rendererCount: diagnostics?.rendererCount,
              subscriberCount: diagnostics?.subscriberCount,
            })),
          { timeout: readyTimeout },
        )
        .toEqual({ rendererCount: 1, subscriberCount: chatRowSpinnerCount + 2 });
      const diagnostics = await readSpinnerDiagnostics();
      expect(diagnostics?.isFlat).toBe(false);
      expect(diagnostics?.sourceSize).toBeGreaterThanOrEqual(32);
      expect(diagnostics?.backend).toBe(backend === 'webgpu' ? 'webgpu' : 'webgl2');

      // Pixel evidence read from a spinner's own 2D canvas, which needs no adapter that can present.
      await expect.poll(async () => sampleSpinnerCoverage(), { timeout: readyTimeout }).toBeGreaterThan(0.02);
      await target.writeArtifact(
        `metal-morph-spinner-diagnostics-${backend}.json`,
        JSON.stringify({ ...(await readSpinnerDiagnostics()), coverage: await sampleSpinnerCoverage() }),
      );
    });
  }

  test.runIf(presentsWebGpu)('renders the same resting silhouette on both backends', async () => {
    await target.emulateReducedMotion('reduce');
    try {
      const webgpu = await captureRestingStage('webgpu');
      const webgl = await captureRestingStage('webgl');
      expect(Math.abs(webgpu.coverage - webgl.coverage)).toBeLessThan(0.03);
      expect(Math.abs(webgpu.bodyLuminance - webgl.bodyLuminance)).toBeLessThan(0.12);
      expect(Math.abs(webgpu.bodyContrast - webgl.bodyContrast)).toBeLessThan(0.1);
      expect(Math.abs(webgpu.highlightShare - webgl.highlightShare)).toBeLessThan(0.15);
    } finally {
      await target.emulateReducedMotion('no-preference');
    }
  });
});
