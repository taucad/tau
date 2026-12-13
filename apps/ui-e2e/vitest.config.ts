import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { resolve } from 'node:path';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
// oxlint-disable-next-line no-restricted-imports -- Vitest config bootstraps this server-side command before test aliases exist.
import { uiBrowserCommands } from './src/support/browser-command.ts';
// oxlint-disable-next-line no-restricted-imports -- Vitest config owns the browser launch profile before aliases exist.
import { resolveRequiredWebGpuProfile, webGpuLaunchArguments } from './src/support/webgpu-profile.ts';
// oxlint-disable-next-line no-restricted-imports -- Vitest config reads which live GitHub variables are set before aliases exist.
import { missingLiveGithubVariables } from './src/support/github-identity.ts';
// oxlint-disable-next-line no-restricted-imports -- Vitest config resolves the run's flag state before aliases exist.
import { flagStateVariable, resolveFlagState } from './src/support/flag-state.ts';

const requiredWebGpuProfile = resolveRequiredWebGpuProfile(process.env['TAU_E2E_WEBGPU_PROFILE']);
const chromiumArguments = webGpuLaunchArguments(requiredWebGpuProfile);
const chromiumDisabledArguments = webGpuLaunchArguments('disabled');
/*
 * The default `expect.poll` budget of a software-profile run (taucad/tau#3117). Vitest 5 fails a poll at its deadline
 * even while a read of the target is in flight, and under CI's software renderer (SwiftShader) the target answers a
 * read slowly while the viewer works, so Vitest's 1 s default cuts short polls that are on their way to passing. Every
 * poll that names no timeout takes this one; the `expect*` helpers keep their own 10 s default, and a wait that needs
 * longer than either names its own measured budget. A hardware-profile run keeps Vitest's 1 s default.
 *
 * Timeout-budget: p99 2.05 s over 1,070 polls that name no timeout (p50 0.09 s, max 2.70 s), four journey rows on CI's
 * software profile, flake-repro runs 46503368734, 46503112513, 46517416618 and 46517596619. 5 s is about 1.85x the max
 * and 2.4x the p99: room for a busier merge-queue runner, and still half the helpers' 10 s.
 */
const softwarePollTimeout = 5000;
/** The opt-in specs that spend real provider credit; excluded from every default run. */
const liveProviderSpecs = ['src/gemini-browser-agent-host.live.spec.ts', 'src/provider-switch.live.spec.ts'];
const liveProvidersEnabled = process.env['TAU_E2E_LIVE_GEMINI'] === 'true';
/**
 * The agent-host specs run only in `test:e2e:browser-host` and `test:e2e:daemon-host`, which set
 * `TAU_E2E_HOST_TIER`, so each spec runs in exactly one CI target (north star P7).
 */
const hostSpecs = [
  'src/browser-agent-host.spec.ts',
  'src/chat-isolated-workspace.spec.ts',
  'src/chat-reattach.spec.ts',
  'src/chat-questions.spec.ts',
  'src/chat-todo-list.spec.ts',
  'src/chat-file-delivery.spec.ts',
  'src/daemon-agent-host.spec.ts',
];
const hostExcluded = process.env['TAU_E2E_HOST_TIER'] === 'true' ? [] : hostSpecs;
/**
 * The PicoGK browser consumer spec needs a prepared bundle (`PICOGK_BROWSER_ASSETS_ROOT`) that only
 * `picogk-browser-host.yml` can build, so it runs only in `test:e2e:picogk`, which sets
 * `TAU_E2E_PICOGK_TIER` and is given the bundle by `picogk-browser-archive.yml` (north star P7). The
 * tier marker, not the bundle variable, admits the spec, so that tier without a bundle still fails.
 */
const picogkExcluded = process.env['TAU_E2E_PICOGK_TIER'] === 'true' ? [] : ['src/picogk-browser.spec.ts'];
/**
 * The timing-budget specs (CI decomposition ruling D-DC17, operator Q3 option B) measure runner speed as much as the
 * product, so they run only in `test:e2e:timing-budgets` (ring 2: e2e-nightly.yml's `test:e2e:nightly` row, each spec
 * sampled several times against a rolling baseline, non-gating), never in the `test:e2e` nightly shards.
 * `TAU_E2E_TIMING_BUDGET_SPECS=true` admits them: that target sets it, and so do the two tiers that name one of them for a different purpose (`test:e2e:webgpu` on real WebGPU
 * hardware, `test:e2e:cloud-load` for home-load-gate's cloud-only rows), each passing its own file list.
 * `test:e2e:timing-budgets`' command lists the same files (scripts/src/timing-budgets-workflow.test.ts).
 */
const timingBudgetSpecs = [
  'src/glass-prism-loader.spec.ts',
  'src/headless-chat-image-capture.performance.spec.ts',
  'src/home-load-gate.spec.ts',
  'src/metal-morph-loader.spec.ts',
  'src/mobile-stability.spec.ts',
  'src/parameters-pane.performance.spec.ts',
  'src/project-load-frames.spec.ts',
  'src/revision-latency.spec.ts',
  'src/user-project-thumbnail-generation.spec.ts',
];
const timingBudgetExcluded = process.env['TAU_E2E_TIMING_BUDGET_SPECS'] === 'true' ? [] : timingBudgetSpecs;
/* Only the snapshot production server honours TAU_E2E_DISABLE_COI (`production-server.ts`): the
 * development server and `apps/ui/server.ts` stay isolated, so the specs would assert a
 * non-isolated page against an isolated one. Refuse the combination instead. */
const disableCoi = process.env['TAU_E2E_DISABLE_COI'] === 'true';
const snapshotServer =
  process.env['TAU_E2E_SERVER_MODE'] !== 'development' && process.env['TAU_E2E_UI_SNAPSHOT'] === 'true';
if (disableCoi && !snapshotServer) {
  throw new Error(
    'TAU_E2E_DISABLE_COI=true needs the snapshot production server: set TAU_E2E_UI_SNAPSHOT=true and leave TAU_E2E_SERVER_MODE unset.',
  );
}
/* DP18: the exact STL and GLB bytes every host must export for `picovoxel.sphere-minus-beams`, read
 * from the pins tau-examples owns (runtime-e2e asserts the same pins in Node). */
type ExactPin = { readonly sha256: string; readonly bytes: number };
const picovoxelExactPins = (
  JSON.parse(
    readFileSync(resolve(import.meta.dirname, '../../libs/tau-examples/src/kernels/picovoxel/exact-pins.json'), 'utf8'),
  ) as { readonly 'sphere-minus-beams': { readonly stl: ExactPin; readonly glb: ExactPin } }
)['sphere-minus-beams'];

/* PicoVoxel compute reuse (BP-0): the facade calls each reuse-off edit step runs, `lane:main+kernel` per delivered
 * build, read from the pins runtime-e2e asserts in Node (`qualification-baselines.json` `picovoxelModels`). */
type PicovoxelModelPins = {
  readonly off: { readonly edits: ReadonlyArray<{ readonly token: string }> };
  readonly counts: {
    readonly off: { readonly edits: ReadonlyArray<{ readonly work: { readonly calls: readonly string[] } }> };
  };
};
const picovoxelReuseOffCalls = Object.fromEntries(
  Object.entries(
    (
      JSON.parse(
        readFileSync(
          resolve(import.meta.dirname, '../runtime-e2e/src/compute-baseline/qualification-baselines.json'),
          'utf8',
        ),
      ) as { readonly picovoxelModels: Readonly<Record<string, PicovoxelModelPins>> }
    ).picovoxelModels,
  ).map(([model, pins]) => [
    model,
    Object.fromEntries(pins.off.edits.map(({ token }, index) => [token, pins.counts.off.edits[index]!.work.calls])),
  ]),
);

/** One file of the prepared PicoGK browser bundle, as its own manifest records it. */
type PicogkBundleFile = { readonly path: string; readonly sha256: string; readonly byteLength: number };
/*
 * T15: the prepared PicoGK browser bundle this UI build embedded, when one is staged. The browser
 * consumer spec fetches these back out of the running build and compares bytes, so the kernel it
 * exercises is provably the staged package's bundle and not some other prepared tree. `ui:build`
 * declares `PICOGK_BROWSER_ASSETS_ROOT` as an input, so the build can never be a reused one made
 * against a different bundle.
 */
const picogkBundle = ((stage: string | undefined) => {
  if (!stage) {
    return undefined;
  }
  const bytes = readFileSync(resolve(stage, 'assets-manifest.json'));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const receipt = JSON.parse(readFileSync(resolve(stage, 'assets-receipt.json'), 'utf8')) as {
    readonly sha256: string;
  };
  if (receipt.sha256 !== sha256) {
    throw new Error('The staged PicoGK bundle receipt does not match its own manifest');
  }
  const manifest = JSON.parse(bytes.toString('utf8')) as {
    readonly single: {
      readonly runtimeFiles: readonly PicogkBundleFile[];
      readonly references: readonly PicogkBundleFile[];
    };
  };
  /* A sample, not the whole inventory: the compiler and library the kernel cannot run without. */
  const witnessed = /(?:^|\/)(?:PicoGK|dotnet|Microsoft\.CodeAnalysis)[\w.]*\.(?:wasm|js|dll)$/u;
  return {
    sha256,
    files: [...manifest.single.runtimeFiles, ...manifest.single.references].filter((file) => witnessed.test(file.path)),
  };
})(process.env['PICOGK_BROWSER_ASSETS_ROOT']);

export default defineConfig({
  root: import.meta.dirname,
  optimizeDeps: { include: ['axe-core', 'jszip', 'zod', 'esbuild'] },
  resolve: {
    alias: [
      {
        find: /^#support\/(.*)\.js$/u,
        replacement: `${resolve(import.meta.dirname, 'src/support')}/$1.ts`,
      },
    ],
  },
  test: {
    reporters: testReporters('default'),
    attachmentsDir: resolve(import.meta.dirname, '../../out/test-results/vitest-browser/apps/ui-e2e/attachments'),
    coverage: {
      reportsDirectory: '../../out/reports/coverage/apps/ui-e2e',
    },
    include: ['src/**/*.spec.ts'],
    exclude: ['src/global-setup-preflight.spec.ts'],
    globalSetup: [resolve(import.meta.dirname, 'global-setup.ts')],
    setupFiles: [resolve(import.meta.dirname, 'src/support/test-lifecycle.ts')],
    testTimeout: 300_000,
    hookTimeout: 300_000,
    expect: requiredWebGpuProfile === 'software' ? { poll: { timeout: softwarePollTimeout } } : {},
    retry: testRetry(),
    fileParallelism: false,
    provide: {
      crossOriginIsolation: !disableCoi,
      /* FL4: the run's flag state, so a spec can declare the states it runs in (`#support/flag-state-test.js`). */
      flagState: resolveFlagState(process.env[flagStateVariable]),
      picovoxelExactPins,
      picovoxelReuseOffCalls,
      /* Names only: the live GitHub rows skip naming what is missing (R17). */
      picogkBundle,
      liveGithubMissing: {
        c10: missingLiveGithubVariables(['first', 'second']),
        a4: missingLiveGithubVariables(['second']),
      },
    },
    // Artifact requirement: browser-side evidence writes and child-context trace attachments need Vitest write access.
    api: { allowWrite: true },
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright({ actionTimeout: 10_000 }),
      commands: uiBrowserCommands,
      screenshotFailures: false,
      screenshotDirectory: resolve(
        import.meta.dirname,
        '../../out/test-results/vitest-browser/apps/ui-e2e/screenshots',
      ),
      instances: [
        {
          browser: 'chromium',
          name: 'chromium',
          exclude: [
            'src/headless-chat-image-capture.no-webgpu.spec.ts',
            ...(liveProvidersEnabled ? [] : liveProviderSpecs),
            ...hostExcluded,
            ...picogkExcluded,
            ...timingBudgetExcluded,
          ],
          provider: playwright({
            actionTimeout: 10_000,
            launchOptions: {
              args: [...chromiumArguments],
              channel: 'chromium',
            },
          }),
          provide: {
            webGpuProfile: requiredWebGpuProfile,
            acpLiveEnabled: process.env['TAU_ACP_LIVE_TESTS'] === 'true',
          },
        },
        {
          browser: 'chromium',
          name: 'chromium-no-webgpu',
          include: ['src/headless-chat-image-capture.no-webgpu.spec.ts'],
          provider: playwright({
            actionTimeout: 10_000,
            launchOptions: {
              args: [...chromiumDisabledArguments],
              channel: 'chromium',
            },
          }),
          provide: { webGpuProfile: 'disabled' },
        },
        {
          browser: 'chromium',
          name: 'chromium-touch',
          include: ['src/revision-ux-visual-matrix.spec.ts'],
          provider: playwright({
            actionTimeout: 10_000,
            contextOptions: { hasTouch: true, isMobile: true },
            launchOptions: {
              args: [...chromiumArguments],
              channel: 'chromium',
            },
          }),
          provide: { webGpuProfile: requiredWebGpuProfile },
        },
        {
          browser: 'firefox',
          name: 'firefox',
          include: [
            'src/browser-agent-host.spec.ts',
            'src/chat-isolated-workspace.spec.ts',
            'src/picovoxel-multi.spec.ts',
            'src/remote-host.spec.ts',
            'src/viewer-trackpad-pinch.spec.ts',
          ],
          exclude: hostExcluded,
        },
        {
          browser: 'webkit',
          name: 'webkit-smoke',
          include: [
            'src/preview.spec.ts',
            'src/browser-agent-host.spec.ts',
            'src/project-creation-location-unsupported.spec.ts',
            'src/chat-isolated-workspace.spec.ts',
            'src/picovoxel-multi.spec.ts',
            'src/remote-host.spec.ts',
            'src/viewer-trackpad-pinch.spec.ts',
          ],
          exclude: hostExcluded,
        },
      ],
    },
  },
});
