import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { playwright } from '@vitest/browser-playwright';
import { mergeConfig } from 'vitest/config';
// oxlint-disable-next-line eslint/no-restricted-imports -- Config composition before aliases are installed; not product code.
import viewer from '../../graphics/three/viewer-resize.vitest.browser.config.js';
// oxlint-disable-next-line eslint/no-restricted-imports -- As above: the Node side of the bench, before aliases.
import { benchFiles, commandProcesses, sourceCommit } from './brep-gh-machine.js';

declare module 'vitest' {
  /** The bench's run choices, from the environment (BREP_GH_CLASS, BREP_GH_ONLY, BREP_GH_FIXTURES). */
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Module augmentation needs an interface.
  export interface ProvidedContext {
    brepGhClass: string;
    brepGhOnly: string;
    brepGhFixtures: string;
    /** The commit under test, with a digest of local changes. */
    brepGhCommit: string;
    brepGhBudgetMinutes: number;
    brepGhNewton: boolean;
    brepGhHierarchy: boolean;
    brepGhRetry: boolean;
  }
}

/*
 * The hardware bench kit of the BRep WGSL field rendering blueprint (W20, Gate GH), on the viewer-resize harness's
 * aliases and TAU_E2E_WEBGPU_PROFILE (`hardware` for the operator's session, `software` for the dry run on
 * SwiftShader). BREP_GH_CLASS names the device class (HC1 to HC4 on hardware, HC5 for the dry run; the bench refuses
 * to start without one); BREP_GH_ONLY and BREP_GH_FIXTURES narrow a run, BREP_GH_BUDGET_MINUTES bounds it and
 * BREP_GH_NEWTON=1 and BREP_GH_HIERARCHY=1 add the two techniques PA-4 rejects, and BREP_GH_RETRY=1 draws, last, the
 * rows left out (brep-gh-resume.ts). The `bench:brep-gh` targets run it; no CI
 * lane does.
 */
const software = process.env['TAU_E2E_WEBGPU_PROFILE'] === 'software';
// BREP_GH_CHROMIUM: an operator-only override for another Chromium executable (a container whose installed build
// differs from Playwright's pin, or a Chrome with the machine's own GPU flags). It keeps the managed full-Chromium
// channel (new headless mode); Playwright launches the given executable in its place.
const chromium = process.env['BREP_GH_CHROMIUM'];

const repositoryRoot = fileURLToPath(new URL('../../../../..', import.meta.url));
// BREP_GH_FORCE=1 turns the preflight's refusals (disk, memory) into warnings.
const files = benchFiles(join(repositoryRoot, 'out/reports/benchmarks/brep-gh'), {
  force: process.env['BREP_GH_FORCE'] === '1',
  command: commandProcesses(),
});
// Only Ctrl-C is the operator's stop. SIGHUP and SIGTERM also come when a login session or the machine goes down, which a
// hung GPU can cause: a row they end counts as one a crash ended.
process.prependOnceListener('SIGINT', () => {
  files.stop();
  // This listener replaced the signal's own effect: give it back where nobody else handles the signal.
  if (process.listenerCount('SIGINT') === 0) {
    process.kill(process.pid, 'SIGINT');
  }
});
/** The time a session may take before it stops with its results saved; the same command then goes on. */
const defaultBudgetMinutes = 20;
const budgetMinutes = Number(process.env['BREP_GH_BUDGET_MINUTES'] ?? defaultBudgetMinutes);
if (!(budgetMinutes > 0)) {
  throw new TypeError(`BREP_GH_BUDGET_MINUTES must be minutes above 0; got "${process.env['BREP_GH_BUDGET_MINUTES']}"`);
}

export default mergeConfig(
  {
    ...viewer,
    test: {
      ...viewer.test,
      include: [],
      browser: {
        ...viewer.test?.browser,
        locators: { exact: false },
        // BREP_GH_HEADED=1 opens a window: some drivers give headless Chromium no GPU.
        headless: process.env['BREP_GH_HEADED'] !== '1',
        provider: playwright({
          launchOptions: {
            channel: 'chromium',
            ...(chromium ? { executablePath: chromium } : {}),
            args: software
              ? [
                  '--enable-unsafe-webgpu',
                  '--use-webgpu-adapter=swiftshader',
                  '--use-angle=swiftshader',
                  '--enable-features=Vulkan',
                  '--use-vulkan=swiftshader',
                ]
              : ['--enable-unsafe-webgpu'],
          },
        }),
        instances: [{ browser: 'chromium' }],
        commands: {
          brepGhOpen: () => files.open(),
          brepGhLoad: (_context: unknown, name: string) => files.load(name),
          brepGhSave: (_context: unknown, name: string, text: string) => files.save(name, text),
          brepGhClose: () => {
            files.close();
          },
          brepGhProgress: (_context: unknown, line: string) => {
            process.stdout.write(`[brep-gh] ${line}\n`);
          },
        },
      },
    },
  },
  {
    cacheDir: '../../node_modules/.cache/viewer-brep-gh-browser',
    // The presenter's module, imported for its grids: optimized up front, not by a reload in the middle of a run.
    optimizeDeps: { include: ['three/tsl'] },
    test: {
      // The checks (planted pixels, CPU intersections, the verdict's reading) run first and take a second.
      include:
        process.env['BREP_GH_RECOVERY'] === '1'
          ? ['src/bench/brep-gh/brep-gh-recovery.browser.test.ts']
          : ['src/bench/brep-gh/brep-gh-checks.browser.test.ts', 'src/bench/brep-gh/brep-gh-bench.browser.test.ts'],
      provide: {
        brepGhClass: process.env['BREP_GH_CLASS'] ?? '',
        brepGhOnly: process.env['BREP_GH_ONLY'] ?? '',
        brepGhFixtures: process.env['BREP_GH_FIXTURES'] ?? '',
        brepGhCommit: sourceCommit(repositoryRoot),
        brepGhBudgetMinutes: budgetMinutes,
        brepGhNewton: process.env['BREP_GH_NEWTON'] === '1',
        brepGhHierarchy: process.env['BREP_GH_HIERARCHY'] === '1',
        brepGhRetry: process.env['BREP_GH_RETRY'] === '1',
      },
      retry: 0,
      browser: {
        viewport: { width: 1280, height: 800 },
        screenshotDirectory: '../../out/test-results/vitest-browser/viewer-brep-gh',
      },
    },
  },
);
