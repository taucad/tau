/**
 * Viewer parity gate helpers (Tau Brain `research/nanoraster-viewer-parity-charter.md`, W6, metric D2): the fixture
 * manifest, the viewer references, the nanoraster builds under test, the model coverage mask and the mean absolute RGB
 * difference over model pixels. Model pixels come from geometry coverage alone, never from distance to a background
 * colour: the backdrop gradient, the ground and a light source's glow all differ from any one colour without being
 * model (Tau Brain `research/nanoraster-scene-presentation-parity-blueprint.md`, Finding 10). Node only; the options
 * and render call both builds share are in `viewer-parity-render.ts`.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { viewerParityReferenceName } from '#scripts/viewer-parity-files.js';
import type { ViewerParityBackend, ViewerParityFrame } from '#scripts/viewer-parity-files.js';
import type { ViewerParityCameraState, ViewerParityNanorasterModule } from '#scripts/viewer-parity-render.js';

/** D2: every fixture under this mean absolute RGB difference, percent of full scale. */
export const viewerParityThresholdPercent = 1;
/** Native and WASM D2 further apart than this, in percentage points, is reported as a backend difference. */
export const viewerParityBackendTolerancePoints = 0.05;
/** The page behind the viewer canvas, `#242424`, one channel: what a coverage frame is flattened on. */
const backgroundChannel = 0x24;
/** Coverage above this alpha, in either renderer's coverage frame, is a model pixel. */
const coverageAlpha = 8;
/** AO correlation counts only pixels both renderers cover fully. */
const aoCoverageAlpha = 250;

/** One parity fixture. @public */
export type ViewerParityFixture = Readonly<{
  /** Stable name: the reference directory and the test title. */
  name: string;
  /** GLB path, relative to the workspace root unless absolute. */
  glb: string;
  /** Where the GLB came from: `<kernel>/<example>` for tau-examples exports. */
  source: string;
  /** Geometry class (D3). */
  class: string;
  /** Why the fixture is in the set (D3). */
  rationale: string;
  /** Set while the fixture is known to fail D2: the reason and its owner. The gate then expects it to fail. */
  knownFailure?: string;
}>;

/** The parity fixture manifest. @public */
export type ViewerParityManifest = Readonly<{ fixtures: readonly ViewerParityFixture[] }>;

/** A viewer reference written by `packages/viewer` `viewer-parity-capture.browser.test.tsx`. @public */
export type ViewerParityReference = Readonly<{
  /** The captured frame, a PNG with the canvas's own alpha: the viewer's coverage. */
  png: string;
  /**
   * The frame as the page shows it, an opaque PNG: the canvas's premultiplied bytes composited on `#242424`, which a
   * scene frame (opaque, over its backdrop) leaves unchanged. The gate compares against this, not the straight-alpha
   * frame flattened, whose antialiased silhouettes clamp dark.
   */
  composited: string;
  camera: ViewerParityCameraState;
  /** The model's bounding-sphere radius in metres, as the viewer measured it: the model-relative AO radius's base. */
  modelRadius: number;
  /** The AO radius the viewer drew with, in world units and CSS pixels at the camera target; absent with AO off. */
  aoRadius?: Readonly<{ world: number; cssPixels: number }>;
  size: readonly [number, number];
  isWebGPUBackend: boolean;
  adapter: unknown;
}>;

/**
 * Read the fixture manifest.
 *
 * @param manifestPath - `fixtures.json` path.
 * @returns The manifest.
 */
export const readViewerParityManifest = (manifestPath: string): ViewerParityManifest =>
  JSON.parse(readFileSync(manifestPath, 'utf8')) as ViewerParityManifest;

/**
 * A fixture's GLB path.
 *
 * @param workspaceRoot - The Tau checkout.
 * @param fixture - The fixture.
 * @returns The absolute GLB path.
 */
export const resolveFixturePath = (workspaceRoot: string, fixture: ViewerParityFixture): string =>
  isAbsolute(fixture.glb) ? fixture.glb : resolve(workspaceRoot, fixture.glb);

/**
 * SHA-256 of bytes, hex.
 *
 * @param bytes - The bytes.
 * @returns The digest.
 */
export const sha256 = (bytes: Uint8Array<ArrayBuffer>): string => createHash('sha256').update(bytes).digest('hex');

/**
 * Read one viewer reference.
 *
 * @param viewerDirectory - The capture output directory.
 * @param name - The fixture name.
 * @param frame - The reference frame.
 * @returns The reference, or undefined when it was not captured.
 */
export const readViewerParityReference = (
  viewerDirectory: string,
  name: string,
  frame: ViewerParityFrame,
): ViewerParityReference | undefined => {
  const json = join(viewerDirectory, name, viewerParityReferenceName(frame));
  const png = json.replace(/\.json$/u, '.png');
  if (!existsSync(png) || !existsSync(json)) {
    return undefined;
  }
  const meta = JSON.parse(readFileSync(json, 'utf8')) as Omit<ViewerParityReference, 'png'>;
  if (typeof meta.composited !== 'string' || !existsSync(join(dirname(json), meta.composited))) {
    throw new Error(
      `${json} names no page composite; recapture the viewer references with viewer:capture:viewer-parity`,
    );
  }
  return { ...meta, png, composited: join(dirname(json), meta.composited) };
};

/** The nanoraster module under test and where it came from. @public */
export type ViewerParityRenderer = Readonly<{
  module: ViewerParityNanorasterModule;
  /** `package nanoraster@<version>`. */
  source: string;
}>;

/** Where one nanoraster build's entry point is. @public */
export type ViewerParityNanorasterEntry = Readonly<{
  /** Absolute path of the entry module. */
  entry: string;
  /** `package nanoraster@<version>`. */
  source: string;
}>;

/**
 * The first nanoraster release that declares every viewer-parity option (charter D10): 0.11, which draws the viewer's
 * environment, light sources, ground and backdrop.
 */
const parityReleaseMajorMinor = [0, 11] as const;

const declaresParityOptions = (version: string): boolean => {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return (
    major > parityReleaseMajorMinor[0] || (major === parityReleaseMajorMinor[0] && minor >= parityReleaseMajorMinor[1])
  );
};

/**
 * Locate the nanoraster under test for one build: the package `@taucad/image` installs, which must be the parity
 * release (0.11.0) or later; an older one cannot accept the viewer-parity options.
 *
 * The native build is the Node entry (`index.node`), which installs the addon. The WASM build is the universal entry
 * (`index`), the one a browser bundle such as the web app's image worker resolves: it has no addon and renders through
 * the WASM artifact on the page's WebGPU.
 *
 * @param input - The Tau checkout and the build.
 * @param input.workspaceRoot - The Tau checkout.
 * @param input.backend - The nanoraster build.
 * @returns The entry module and its source.
 */
export const resolveViewerParityNanorasterEntry = ({
  workspaceRoot,
  backend,
}: Readonly<{
  workspaceRoot: string;
  backend: ViewerParityBackend;
}>): ViewerParityNanorasterEntry => {
  // `require.resolve('nanoraster')` returns the CommonJS stub that throws; locate the ESM builds by path.
  const requireFromImage = createRequire(join(workspaceRoot, 'packages', 'plugins', 'image', 'package.json'));
  const packageJsonPath = requireFromImage.resolve('nanoraster/package.json');
  const { version } = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version: string };
  if (!declaresParityOptions(version)) {
    throw new Error(
      `The installed nanoraster ${version} predates the viewer-parity options (0.11.0); install the catalog's nanoraster with \`pnpm install\``,
    );
  }
  return {
    entry: join(dirname(packageJsonPath), 'dist', backend === 'native' ? 'index.node.mjs' : 'index.mjs'),
    source: `package nanoraster@${version}`,
  };
};

/**
 * Load nanoraster's native build for the Node gate.
 *
 * @param workspaceRoot - The Tau checkout.
 * @returns The module and its source.
 */
export const loadViewerParityRenderer = async (workspaceRoot: string): Promise<ViewerParityRenderer> => {
  const { entry, source } = resolveViewerParityNanorasterEntry({ workspaceRoot, backend: 'native' });
  const module = (await import(pathToFileURL(entry).href)) as ViewerParityNanorasterModule;
  return { module, source };
};

/** Raw RGB flattened on the page colour; an opaque image (a scene frame, a page composite) is unchanged. */
export const flattenedRgb = async (image: string | Uint8Array<ArrayBuffer>): Promise<ArrayLike<number>> =>
  sharp(image)
    .flatten({ background: { r: backgroundChannel, g: backgroundChannel, b: backgroundChannel } })
    .removeAlpha()
    .raw()
    .toBuffer();

/** The alpha channel of a coverage frame (the viewer's canvas or nanoraster's transparent render). */
export const coverage = async (image: string | Uint8Array<ArrayBuffer>): Promise<ArrayLike<number>> =>
  sharp(image).ensureAlpha().extractChannel(3).raw().toBuffer();

/** Both renderers' coverage of one frame: each one's coverage-frame alpha. @public */
export type ViewerParityCoverage = Readonly<{ viewer: ArrayLike<number>; rendered: ArrayLike<number> }>;

/**
 * The model mask: a pixel either renderer covers (alpha above 8 in its coverage frame). The union keeps a pixel one
 * renderer drew and the other missed, so a missing or misplaced part counts against parity.
 *
 * @param alpha - Both renderers' coverage.
 * @returns 1 for a model pixel, 0 elsewhere.
 */
export const modelMask = (alpha: ViewerParityCoverage): Uint8Array<ArrayBuffer> => {
  const mask = new Uint8Array(alpha.viewer.length);
  for (let index = 0; index < mask.length; index++) {
    mask[index] = alpha.viewer[index]! > coverageAlpha || alpha.rendered[index]! > coverageAlpha ? 1 : 0;
  }
  return mask;
};

/** One D2 measurement. @public */
export type ViewerParityDifference = Readonly<{
  /** Mean absolute RGB difference over the measured pixels, percent of full scale. */
  percent: number;
  /** Measured pixels. */
  pixels: number;
}>;

/**
 * D2 (coordinator run, metric of record): the mean absolute RGB difference over the masked pixels, in percent of full
 * scale. With the model mask these are the model pixels; with no mask, every pixel of the frame (the scene metric:
 * backdrop, ground and glow as well as the model).
 *
 * @param rendered - nanoraster RGB.
 * @param viewer - Viewer RGB as the page shows it.
 * @param mask - 1 for a measured pixel; every pixel when omitted.
 * @returns The difference.
 */
export const meanAbsoluteRgbDifference = (
  rendered: ArrayLike<number>,
  viewer: ArrayLike<number>,
  mask?: ArrayLike<number>,
): ViewerParityDifference => {
  let sum = 0;
  let pixels = 0;
  const pixelCount = viewer.length / 3;
  for (let index = 0; index < pixelCount; index++) {
    if (mask?.[index] === 0) {
      continue;
    }
    const offset = index * 3;
    pixels++;
    sum +=
      Math.abs(rendered[offset]! - viewer[offset]!) +
      Math.abs(rendered[offset + 1]! - viewer[offset + 1]!) +
      Math.abs(rendered[offset + 2]! - viewer[offset + 2]!);
  }
  return { percent: pixels === 0 ? 0 : (100 * sum) / (pixels * 3 * 255), pixels };
};

const luminance = (rgb: ArrayLike<number>, index: number): number =>
  (rgb[index * 3]! + rgb[index * 3 + 1]! + rgb[index * 3 + 2]!) / 3;

/**
 * Agreement of the two renderers' ambient occlusion alone: the Pearson correlation of each one's AO-off minus AO-on
 * luminance over pixels both cover fully. NaN when neither darkens anything (no AO to compare).
 *
 * @param frames - Viewer and nanoraster RGB with AO on and off, and both renderers' coverage.
 * @returns The correlation.
 */
export const ambientOcclusionCorrelation = (
  frames: Readonly<{
    viewerOn: ArrayLike<number>;
    viewerOff: ArrayLike<number>;
    renderedOn: ArrayLike<number>;
    renderedOff: ArrayLike<number>;
    alpha: ViewerParityCoverage;
  }>,
): number => {
  let sumX = 0;
  let sumY = 0;
  let sumXx = 0;
  let sumYy = 0;
  let sumXy = 0;
  let count = 0;
  const pixelCount = frames.alpha.viewer.length;
  for (let index = 0; index < pixelCount; index++) {
    if (frames.alpha.viewer[index]! <= aoCoverageAlpha || frames.alpha.rendered[index]! <= aoCoverageAlpha) {
      continue;
    }
    const viewerAo = luminance(frames.viewerOff, index) - luminance(frames.viewerOn, index);
    const renderedAo = luminance(frames.renderedOff, index) - luminance(frames.renderedOn, index);
    sumX += viewerAo;
    sumY += renderedAo;
    sumXx += viewerAo * viewerAo;
    sumYy += renderedAo * renderedAo;
    sumXy += viewerAo * renderedAo;
    count++;
  }
  return (count * sumXy - sumX * sumY) / Math.sqrt((count * sumXx - sumX * sumX) * (count * sumYy - sumY * sumY));
};
