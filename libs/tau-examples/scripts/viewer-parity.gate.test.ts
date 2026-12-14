/**
 * Viewer parity gate (Tau Brain `research/nanoraster-viewer-parity-charter.md`, W6, D2): each fixture's nanoraster
 * capture, rendered from the options Tau sends for the viewer's camera, is within 1% mean absolute RGB difference of
 * the production viewer's frame over model pixels, with ambient occlusion on and off, through both nanoraster builds
 * Tau ships: the native addon (desktop, the CLI, the MCP host) rendered here, and the WASM build (the web app's image
 * worker) that `viewer-parity.wasm.browser.test.ts` rendered in Chromium just before. Both frames draw the whole scene,
 * backdrop and ground included; model pixels are those either renderer covers in its coverage frame (the viewer's
 * transparent canvas without the ground, nanoraster's transparent render without it, from the build being scored). The
 * whole-frame difference, the scene metric, is recorded beside each result and not yet gated: its threshold comes from
 * measured runs.
 *
 * Run by `pnpm nx run tau-examples:test:viewer-parity` after `export-parity-fixtures.mts` has generated the fixture
 * GLBs and `pnpm nx run viewer:capture:viewer-parity` has written the viewer references from those same files (the
 * `viewer-parity` workflow does all three on software GPUs). Each GLB's size and SHA-256 are recorded in results.json,
 * not pinned. Both builds are the installed nanoraster package, 0.11.0 or later. Inputs:
 *   PARITY_VIEWER_OUT      viewer references (default: out/test-results/viewer-parity/viewer)
 *   PARITY_OUT             nanoraster renders and results.json (default: out/test-results/viewer-parity/nanoraster)
 *   PARITY_FIXTURES        comma-separated fixture names (default: every fixture)
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ambientOcclusionCorrelation,
  coverage,
  flattenedRgb,
  loadViewerParityRenderer,
  meanAbsoluteRgbDifference,
  modelMask,
  readViewerParityManifest,
  readViewerParityReference,
  resolveFixturePath,
  sha256,
  viewerParityBackendTolerancePoints,
  viewerParityThresholdPercent,
} from '#scripts/viewer-parity.js';
import type { ViewerParityCoverage, ViewerParityDifference, ViewerParityFixture } from '#scripts/viewer-parity.js';
import {
  viewerParityBackends,
  viewerParityCoverageRenderName,
  viewerParityRenderName,
  viewerParityWasmRecordName,
} from '#scripts/viewer-parity-files.js';
import type { ViewerParityBackend } from '#scripts/viewer-parity-files.js';
import {
  buildViewerParityImageOptions,
  renderViewerParityImage,
  viewerParitySize,
} from '#scripts/viewer-parity-render.js';
import type { ViewerParityImageOptions } from '#scripts/viewer-parity-render.js';

const workspaceRoot = fileURLToPath(new URL('../../..', import.meta.url));
const manifest = readViewerParityManifest(
  fileURLToPath(new URL('../fixtures/viewer-parity/fixtures.json', import.meta.url)),
);
const viewerDirectory = resolve(
  workspaceRoot,
  process.env['PARITY_VIEWER_OUT'] ?? 'out/test-results/viewer-parity/viewer',
);
const outDirectory = resolve(workspaceRoot, process.env['PARITY_OUT'] ?? 'out/test-results/viewer-parity/nanoraster');
const only = new Set((process.env['PARITY_FIXTURES'] ?? '').split(',').filter(Boolean));
const fixtures = manifest.fixtures.filter((fixture) => only.size === 0 || only.has(fixture.name));
const renderer = await loadViewerParityRenderer(workspaceRoot);
const nativeAdapter = await renderer.module.describeAdapter();

/** One build's D2 on one fixture. */
type BackendResult = Readonly<{
  aoOn: ViewerParityDifference;
  aoOff: ViewerParityDifference;
  aoCorrelation: number;
  /** The scene metric over every pixel of the frame: recorded, not gated. */
  frame: Readonly<{ aoOn: ViewerParityDifference; aoOff: ViewerParityDifference }>;
  pass: boolean;
}>;

/** What the WASM pass recorded beside its renders. */
type WasmRecord = Readonly<{ nanoraster: string; adapter: unknown; userAgent: string }>;

type FixtureResult = Readonly<{
  fixture: string;
  /**
   * The GLB both the viewer and nanoraster drew, generated for this run: a record, not a pin, because some kernels'
   * exports differ in bytes from run to run while rendering the same.
   */
  glb: Readonly<{ bytes: number; sha256: string }>;
  native: BackendResult;
  wasm: BackendResult;
  /** WASM D2 minus native D2, percentage points. */
  backendGapPoints: Readonly<{ aoOn: number; aoOff: number }>;
  /** The AO-on image options, as the transcoder receives them. */
  options: ViewerParityImageOptions;
  knownFailure?: string;
}>;
const results: FixtureResult[] = [];
let wasmRecord: WasmRecord | undefined;

const score = async (
  frames: Readonly<{
    /** Both renderers' coverage. */
    alpha: ViewerParityCoverage;
    /** The viewer's scene frames as the page shows them. */
    viewerOn: string;
    viewerOff: string;
    renderedOn: Uint8Array<ArrayBuffer> | string;
    renderedOff: Uint8Array<ArrayBuffer> | string;
  }>,
): Promise<BackendResult> => {
  const { alpha } = frames;
  const mask = modelMask(alpha);
  const [viewerOn, viewerOff, renderedOn, renderedOff] = await Promise.all(
    [frames.viewerOn, frames.viewerOff, frames.renderedOn, frames.renderedOff].map(async (image) =>
      flattenedRgb(image),
    ),
  );
  const aoOn = meanAbsoluteRgbDifference(renderedOn!, viewerOn!, mask);
  const aoOff = meanAbsoluteRgbDifference(renderedOff!, viewerOff!, mask);
  return {
    aoOn,
    aoOff,
    frame: {
      aoOn: meanAbsoluteRgbDifference(renderedOn!, viewerOn!),
      aoOff: meanAbsoluteRgbDifference(renderedOff!, viewerOff!),
    },
    aoCorrelation: ambientOcclusionCorrelation({
      viewerOn: viewerOn!,
      viewerOff: viewerOff!,
      renderedOn: renderedOn!,
      renderedOff: renderedOff!,
      alpha,
    }),
    pass: aoOn.percent < viewerParityThresholdPercent && aoOff.percent < viewerParityThresholdPercent,
  };
};

const measure = async (fixture: ViewerParityFixture): Promise<FixtureResult> => {
  const glbPath = resolveFixturePath(workspaceRoot, fixture);
  if (!existsSync(glbPath)) {
    throw new Error(
      `${fixture.name}: no GLB at ${glbPath}; generate the fixtures first (libs/tau-examples/scripts/export-parity-fixtures.mts)`,
    );
  }
  const glb = new Uint8Array(readFileSync(glbPath));
  const [on, off, covered] = (['ao-on', 'ao-off', 'coverage'] as const).map((frame) =>
    readViewerParityReference(viewerDirectory, fixture.name, frame),
  );
  if (!on || !off || !covered) {
    throw new Error(
      `${fixture.name}: no viewer reference in ${viewerDirectory}; run viewer:capture:viewer-parity first`,
    );
  }
  for (const reference of [on, off, covered]) {
    expect(reference.size, `${fixture.name}: viewer frame size`).toEqual([
      viewerParitySize.width,
      viewerParitySize.height,
    ]);
    expect(reference.isWebGPUBackend, `${fixture.name}: viewer reference fell back to WebGL2`).toBe(true);
  }
  const directory = join(outDirectory, fixture.name);
  mkdirSync(directory, { recursive: true });
  const options = buildViewerParityImageOptions({ camera: on.camera, modelRadius: on.modelRadius, frame: 'ao-on' });
  // The capture resolves the viewer's model-relative AO radius itself; it must land on the radius the viewer drew.
  expect(on.aoRadius, `${fixture.name}: the viewer reference records no AO radius`).toBeDefined();
  expect(options.ao?.radiusPixels, `${fixture.name}: AO radius in pixels, capture against viewer`).toBeCloseTo(
    on.aoRadius!.cssPixels,
    3,
  );
  const [nativeOn, nativeOff, nativeCoverage] = await Promise.all(
    [
      [options, viewerParityRenderName('native', true)],
      [
        buildViewerParityImageOptions({ camera: off.camera, modelRadius: off.modelRadius, frame: 'ao-off' }),
        viewerParityRenderName('native', false),
      ],
      [
        buildViewerParityImageOptions({
          camera: covered.camera,
          modelRadius: covered.modelRadius,
          frame: 'coverage',
        }),
        viewerParityCoverageRenderName('native'),
      ],
    ].map(async ([imageOptions, name]) => {
      const png = await renderViewerParityImage(renderer.module, glb, imageOptions as ViewerParityImageOptions);
      writeFileSync(join(directory, name as string), png);
      return png;
    }),
  );
  const [wasmOn, wasmOff] = [true, false].map((ao) => join(directory, viewerParityRenderName('wasm', ao)));
  const wasmCoverage = join(directory, viewerParityCoverageRenderName('wasm'));
  const record = join(directory, viewerParityWasmRecordName);
  if (!existsSync(wasmOn!) || !existsSync(wasmOff!) || !existsSync(wasmCoverage) || !existsSync(record)) {
    throw new Error(`${fixture.name}: no WASM render in ${directory}; the wasm project renders it before the gate`);
  }
  wasmRecord ??= JSON.parse(readFileSync(record, 'utf8')) as WasmRecord;
  // Viewer colour from the scene frames as the page shows them; coverage from each renderer's coverage frame, each
  // build masked with its own so geometry only one build draws counts against that build.
  const [viewerAlpha, nativeAlpha, wasmAlpha] = await Promise.all([
    coverage(covered.png),
    coverage(nativeCoverage!),
    coverage(new Uint8Array(readFileSync(wasmCoverage))),
  ]);
  const viewer = { viewerOn: on.composited, viewerOff: off.composited };
  const [native, wasm] = await Promise.all([
    score({
      ...viewer,
      alpha: { viewer: viewerAlpha, rendered: nativeAlpha },
      renderedOn: nativeOn!,
      renderedOff: nativeOff!,
    }),
    score({
      ...viewer,
      alpha: { viewer: viewerAlpha, rendered: wasmAlpha },
      renderedOn: wasmOn!,
      renderedOff: wasmOff!,
    }),
  ]);
  return {
    fixture: fixture.name,
    glb: { bytes: glb.byteLength, sha256: sha256(glb) },
    native,
    wasm,
    backendGapPoints: {
      aoOn: wasm.aoOn.percent - native.aoOn.percent,
      aoOff: wasm.aoOff.percent - native.aoOff.percent,
    },
    options,
    ...(fixture.knownFailure === undefined ? {} : { knownFailure: fixture.knownFailure }),
  };
};

// One measurement per fixture, shared by its native and WASM tests.
const measurements = new Map<string, Promise<FixtureResult>>();
const measured = async (fixture: ViewerParityFixture): Promise<FixtureResult> => {
  let measurement = measurements.get(fixture.name);
  if (!measurement) {
    measurement = measure(fixture);
    measurements.set(fixture.name, measurement);
    results.push(await measurement);
  }
  return measurement;
};

const describeResult = (result: FixtureResult): string => {
  const verdict = (backend: BackendResult) =>
    backend.pass ? 'PASS' : result.knownFailure === undefined ? 'FAIL' : 'KNOWN FAILURE';
  const gap = Math.max(Math.abs(result.backendGapPoints.aoOn), Math.abs(result.backendGapPoints.aoOff));
  return [
    ...viewerParityBackends.map((backend) => {
      const scored = result[backend];
      return (
        `${result.fixture.padEnd(32)} ${backend.padEnd(6)} ao-on ${scored.aoOn.percent.toFixed(3)}%  ` +
        `ao-off ${scored.aoOff.percent.toFixed(3)}%  ao corr ${scored.aoCorrelation.toFixed(3)}  ` +
        `frame ${scored.frame.aoOn.percent.toFixed(3)}%/${scored.frame.aoOff.percent.toFixed(3)}%  ${verdict(scored)}`
      );
    }),
    ...(gap > viewerParityBackendTolerancePoints ? [`${''.padEnd(32)} native/WASM gap ${gap.toFixed(3)} points`] : []),
  ].join('\n');
};

describe(`viewer parity against nanoraster ${renderer.source}`, () => {
  afterAll(() => {
    const scored = results.length;
    const passed = results.filter((result) => result.native.pass && result.wasm.pass).length;
    const max = Math.max(
      0,
      ...results.flatMap((result) =>
        viewerParityBackends.flatMap((backend) => [result[backend].aoOn.percent, result[backend].aoOff.percent]),
      ),
    );
    const gap = Math.max(
      0,
      ...results.flatMap((result) => [Math.abs(result.backendGapPoints.aoOn), Math.abs(result.backendGapPoints.aoOff)]),
    );
    const summary =
      `parity: ${passed}/${scored} under ${viewerParityThresholdPercent}% (max ${max.toFixed(3)}%) ` +
      `on native and WASM; native/WASM gap max ${gap.toFixed(3)} points`;
    mkdirSync(outDirectory, { recursive: true });
    writeFileSync(
      join(outDirectory, 'results.json'),
      `${JSON.stringify(
        {
          nanoraster: { native: renderer.source, wasm: wasmRecord?.nanoraster },
          adapters: { native: nativeAdapter, wasm: wasmRecord?.adapter },
          browser: wasmRecord?.userAgent,
          viewerDirectory,
          summary,
          results,
        },
        undefined,
        2,
      )}\n`,
    );
    // oxlint-disable-next-line eslint/no-console -- The gate's one-line verdict, read by people and the real-GPU ping.
    console.info([...results.map((result) => describeResult(result)), summary].join('\n'));
  });

  for (const fixture of fixtures) {
    for (const backend of viewerParityBackends) {
      const title =
        `should render ${fixture.name} through nanoraster ${backend} within ${viewerParityThresholdPercent}% ` +
        'of the viewer with AO on and off';
      // A known failure is still rendered and measured; the test fails once the fixture passes, so its entry is
      // removed.
      const test = fixture.knownFailure === undefined ? it : it.fails;
      test(title, { timeout: 300_000 }, async () => {
        const measurement = await measured(fixture);
        const result = measurement[backend];
        const name = `${fixture.name} (${backend satisfies ViewerParityBackend})`;
        expect(result.aoOn.percent, `${name}: D2 with AO on`).toBeLessThan(viewerParityThresholdPercent);
        expect(result.aoOff.percent, `${name}: D2 with AO off`).toBeLessThan(viewerParityThresholdPercent);
      });
    }
  }
});
