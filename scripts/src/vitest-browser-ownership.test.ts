import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const omittedPrefixes = ['docs/reference/', 'docs/research/', 'repos/'];
const omittedFiles = new Set(['pnpm-lock.yaml']);

const repositoryFiles = (): readonly string[] => {
  const gitEnvironment = { ...process.env };
  gitEnvironment['GIT_CONFIG_GLOBAL'] = '/dev/null';
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: root,
    encoding: 'utf8',
    env: gitEnvironment,
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(
      (file) =>
        file.length > 0 && !omittedFiles.has(file) && !omittedPrefixes.some((prefix) => file.startsWith(prefix)),
    );
};

const textFiles = (): ReadonlyArray<readonly [path: string, source: string]> =>
  repositoryFiles().flatMap((path) => {
    const absolutePath = resolve(root, path);
    if (!existsSync(absolutePath) || !lstatSync(absolutePath).isFile()) {
      return [];
    }
    const source = readFileSync(absolutePath, 'utf8');
    return source.includes('\0') ? [] : [[path, source] as const];
  });

// Scan once before test timeouts start; every assertion uses the same complete Git inventory.
const sourceFiles = textFiles();

type ForbiddenPattern = readonly [pattern: string, label: string];

const findForbiddenViolations = (
  files: ReadonlyArray<readonly [path: string, source: string]>,
  forbidden: readonly ForbiddenPattern[],
): string[] =>
  files.flatMap(([path, source]) =>
    forbidden.flatMap(([pattern, label]) => (source.includes(pattern) ? [`${path}: ${label} (${pattern})`] : [])),
  );

const facadePatterns = (): readonly ForbiddenPattern[] => [
  [['@taucad/vitest', 'browser', 'test'].join('-'), 'shared facade package'],
  [['e2e', 'Dispatch'].join(''), 'generic dispatch command'],
  [['Locator', 'Step'].join(''), 'locator-step protocol'],
  [['Locator', 'Reference'].join(''), 'locator-reference protocol'],
  [['E2E', 'Action'].join(''), 'generic action protocol'],
  [['Browser', 'Test', 'Target'].join(''), 'facade target type'],
  [['Browser', 'Test', 'Command', 'Session'].join(''), 'facade session type'],
  [['Test', 'Info'].join(''), 'Playwright-shaped test metadata'],
];

const vitestPlaywrightConfigs = (): ReadonlyArray<readonly [path: string, source: string]> =>
  sourceFiles.filter(
    ([path, source]) =>
      // Match the provider call, not its import: configs may wrap `playwright()` to retype it for their Vitest copy.
      /vitest(?:\.[^.]+)*\.config\.ts$/u.test(path) && /provider:\s*playwright(?:Provider)?\(/u.test(source),
  );

describe('Vitest Browser test-runner ownership', () => {
  it('keeps removed runner packages, configs, commands, and artifacts out of the repository', () => {
    const driverName = ['play', 'wright'].join('');
    const forbidden = [
      [`@${driverName}/test`, 'runner package'],
      [`@nx/${driverName}`, 'Nx runner plugin'],
      [`@axe-core/${driverName}`, 'runner-specific Axe adapter'],
      [`${driverName}.config`, 'runner config'],
      [`${driverName} test`, 'runner command'],
      [`dist/.${driverName}`, 'runner artifact root'],
    ] as const;
    const violations = findForbiddenViolations(sourceFiles, forbidden);

    expect(violations).toEqual([]);
  });

  it('keeps the deleted facade protocol out of the repository', () => {
    const forbidden = facadePatterns();

    expect(findForbiddenViolations(sourceFiles, forbidden)).toEqual([]);
    for (const [pattern] of forbidden) {
      expect(findForbiddenViolations([['fixture.ts', pattern]], forbidden)).toHaveLength(1);
    }
  });

  it('requires browser specs to import test and expect from Vitest', () => {
    const supportRunnerImport = /import\s*\{[^}]*\b(?:expect|test)\b[^}]*\}\s*from\s*['"][^'"]*support[^'"]*['"]/su;
    const violations = sourceFiles
      .filter(([path, source]) => path.endsWith('.spec.ts') && supportRunnerImport.test(source))
      .map(([path]) => path);

    expect(violations).toEqual([]);
    expect(supportRunnerImport.test("import { expect, test } from './support/test';")).toBe(true);
  });

  it('keeps installed qualification behind disposable renderer-only loopback admission', () => {
    const source = readFileSync(resolve(root, 'apps/desktop-e2e/scripts/qualification-renderer.mts'), 'utf8');
    const guard = source.indexOf("process.env['TAU_QUALIFICATION_DISPOSABLE_HOST'] !== '1'");
    const connect = source.indexOf('chromium.connectOverCDP(`http://127.0.0.1:');

    expect(guard).toBeGreaterThanOrEqual(0);
    expect(connect).toBeGreaterThan(guard);
    expect(source).toContain("join(profile, 'DevToolsActivePort')");
    expect(source).not.toMatch(/_electron|electron\.launch|--inspect/u);
  });

  it('confines the direct browser driver and install command to privileged boundaries', () => {
    const allowedDriverFiles = new Set([
      '.agents/skills/audit-ui/scripts/axe-audit.mjs',
      // The SSR browser gate resolves the installed Chromium executable for Lighthouse.
      '.github/workflows/ci.yml',
      // The staging billing harness pays a hosted Stripe Checkout in headless Chromium, which Browser Mode cannot
      // host; its specs reach the driver only through this module.
      'apps/billing-e2e/src/support/checkout.ts',
      // The attach readiness proof launches a browser on its own debugging port, as the installed app is launched.
      'apps/desktop-e2e/scripts/qualification-cdp-ready.test.mts',
      // Installed release qualification attaches only to an explicitly disposable Electron renderer over loopback
      // CDP. Browser Mode cannot own the installed app across native installer/relaunch cycles.
      'apps/desktop-e2e/scripts/qualification-renderer.mts',
      'apps/desktop-e2e/src/desktop-assimp.spec.ts',
      // Boot recovery relaunches the built app over one profile, with switches and a missing client, and reads its
      // recovery window; the shared launcher signs in and always loads the app page.
      'apps/desktop-e2e/src/desktop-boot-recovery.spec.ts',
      'apps/desktop-e2e/src/desktop-build123d.spec.ts',
      'apps/desktop-e2e/src/desktop-chat-acp.spec.ts',
      'apps/desktop-e2e/src/desktop-chat-in-project.spec.ts',
      'apps/desktop-e2e/src/desktop-chat-reattach.spec.ts',
      'apps/desktop-e2e/src/desktop-community-preview.spec.ts',
      'apps/desktop-e2e/src/desktop-converter.spec.ts',
      'apps/desktop-e2e/src/desktop-ephemeral-isolation.spec.ts',
      // The AKS-3c kernel routing smokes drive a packaged or installed app and type their Page helpers.
      'apps/desktop-e2e/src/desktop-kernel-skills.spec.ts',
      'apps/desktop-e2e/src/desktop-kernel-utility-cap.spec.ts',
      'apps/desktop-e2e/src/desktop-lfs-packaged.spec.ts',
      'apps/desktop-e2e/src/desktop-machine-profiles.spec.ts',
      'apps/desktop-e2e/src/desktop-main-editor-kernels.spec.ts',
      'apps/desktop-e2e/src/desktop-native-payload.spec.ts',
      'apps/desktop-e2e/src/desktop-print-dry-run.spec.ts',
      'apps/desktop-e2e/src/desktop-voice.spec.ts',
      // Native projection scenarios and the launch-helper test stay inside the Electron driver boundary.
      'apps/desktop-e2e/src/filesystem-projection-observation.spec.ts',
      // Deletion qualification drives a completed Electron package beside disposable browser contexts.
      'apps/desktop-e2e/src/project-deletion.spec.ts',
      'apps/desktop-e2e/src/support/desktop-app.test.ts',
      'apps/desktop-e2e/src/support/desktop-app.ts',
      'apps/desktop-e2e/src/support/filesystem-projection-delivery.ts',
      'apps/desktop-e2e/src/support/filesystem-projection-fixture.test.ts',
      'apps/desktop-e2e/src/support/gateway-fixture.ts',
      'apps/desktop-e2e/src/support/kernel-routing-smoke.ts',
      'apps/desktop-e2e/src/support/revisions-pane.ts',
      'apps/desktop-e2e/src/support/scenario.ts',
      // Terminal qualification drives the production Electron surface and native process lifecycle.
      'apps/desktop-e2e/src/support/shell-qualification.ts',
      'apps/desktop-e2e/src/support/two-client/browser-client.ts',
      'apps/desktop-e2e/src/support/two-client/git-faults.test.ts',
      'apps/desktop-e2e/src/support/two-client/git-faults.ts',
      // Two Electron clients of one shared folder: the spec types the pages it reads each client's rows from.
      'apps/desktop-e2e/src/two-client-shared-folder.spec.ts',
      'apps/desktop-e2e/src/two-client.spec.ts',
      // Clean-host Mac acceptance downloads candidate bytes in a real browser so macOS applies its own quarantine,
      // which Browser Mode cannot host.
      'apps/desktop/scripts/qualification-browser-download.mts',
      // The DMG backdrop render rasterizes its SVG with the Geist faces into committed PNGs; it is a dev-only asset
      // render with no test runner, which Browser Mode does not host.
      'apps/desktop/scripts/render-dmg-background.mts',
      'apps/docs/scripts/verify-browser.mts',
      'apps/react-e2e/browser-command.ts',
      'apps/react-e2e/scripts/benchmark-bundler-products.mts',
      // The UI asset-integrity gate (ruling X31) serves the built client, tampers a WASM byte and times the loader in
      // a module worker in three engines, which Browser Mode cannot host.
      'apps/ui/scripts/check-asset-integrity.mts',
      'apps/ui-e2e/src/support/open-to-frame.ts',
      // The TAU-UI-6 deploy-skew check serves two deploys from Node and switches them under one page across a
      // document reload, which Browser Mode's iframe cannot host.
      'apps/ui-e2e/src/stale-deploy-recovery.test.ts',
      // The PL7 service worker checks install a worker, take the browser offline and switch deploys under one page
      // across document loads, which Browser Mode's iframe cannot host.
      'apps/ui-e2e/src/service-worker.test.ts',
      'apps/ui-e2e/src/service-worker-deploy.test.ts',
      // The same worker on the boot path: it also closes and reopens a persistent profile (a returning visitor) and
      // fails the worker's own requests on the server. Its harness (support/two-deploys.ts) takes the driver from it.
      'apps/ui-e2e/src/service-worker-boot.test.ts',
      // The Mobile UI Policy probe and desktop pixel diff serve the merge base's and this branch's UI builds from Node
      // and compare whole-page shots of both, which Browser Mode's iframe cannot host. Its harness types the driver.
      'apps/ui-e2e/src/mobile-ui-policy.test.ts',
      'apps/ui-e2e/src/desktop-pixel-diff.test.ts',
      'apps/ui-e2e/src/support/desktop-diff.ts',
      // The hosted staging observability gate owns isolated browser contexts and cross-document failure
      // scenarios, which Browser Mode's iframe cannot host.
      'apps/ui-e2e/src/observability.staging.test.ts',
      // The working-copies migration check seeds a pre-upgrade profile in a deployed origin's own storage and
      // reloads it across the upgrade, which Browser Mode's iframe cannot host.
      'apps/ui-e2e/src/working-copies-migration.staging.test.ts',
      // Its P2 delivery acceptance blocks the Sentry ingest host per context and drives the direct path (A1, A5, A10).
      'apps/ui-e2e/src/observability-delivery.staging.test.ts',
      // Its P2 SSR and API-correlation acceptance drives a staging page whose API call fails (A12).
      'apps/ui-e2e/src/observability-ssr.staging.test.ts',
      // Its A2/A6 acceptance watches PostHog requests per context across a hydration and a kernel worker kill.
      'apps/ui-e2e/src/observability-runtime.staging.test.ts',
      // The hosted gate's shared diagnostics use Page/request types; its offline privacy test stubs those emitters.
      // Neither helper owns another browser runner.
      'apps/ui-e2e/src/support/observability-staging.ts',
      'apps/ui-e2e/src/support/observability-staging.test.ts',
      // Composer and pane-resize acceptance emulate a coarse pointer through the browser session.
      'apps/ui/app/components/chat/chat-textarea.vitest.browser.config.ts',
      'apps/ui/app/components/panes/pane-resize.vitest.browser.config.ts',
      // The shared primitives' browser suite emulates a coarse pointer, forced colours and more contrast.
      'packages/ui/vitest.browser.config.ts',
      // Production SSR audits own isolated no-JavaScript contexts and graphics failure injection.
      'apps/www/scripts/tooling.ts',
      // The agent plugin's host suite serves the viewer page in a sandboxed host frame and drives `tau mcp` over
      // stdio beside it, which Browser Mode cannot host.
      'packages/agent-plugin/e2e/viewer-page.hosts.test.ts',
      'scripts/src/canvas-vite.config.test.ts',
      'scripts/src/check-pack-install.ts',
      // Native-dependency spikes S31 and S32 measure WASM integrity and loopback reachability across three engines,
      // which Browser Mode cannot host; both are dispatch-only and ship nothing.
      'scripts/spikes/native-deps/linux/s31/run.ts',
      'scripts/spikes/native-deps/linux/s32/run.ts',
      // The README hero capture drives the Electron desktop app, which Browser Mode cannot host.
      'scripts/src/readme-hero-capture.ts',
      'scripts/src/reference-html.test.ts',
      'scripts/src/reference-html.ts',
      // The GitHub highlighter check loads an unpacked extension over live github.com pages, which Browser Mode cannot
      // host.
      'tools/github-highlighter/scripts/check-github.mts',
    ]);
    const directDriverImport = /from\s+['"]playwright(?:\/test)?['"]/u;
    const driverFiles = sourceFiles
      .filter(([, source]) => directDriverImport.test(source))
      .map(([path]) => path)
      .sort();
    const installCommand = `${['play', 'wright'].join('')} install`;
    const installFiles = sourceFiles.filter(([, source]) => source.includes(installCommand)).map(([path]) => path);

    expect(driverFiles).toEqual([...allowedDriverFiles].sort());
    // The create-repo template is CI for generated repositories, not a Tau browser-driver site.
    // The docs deployment gate installs Chromium on the Netlify builder unless one is supplied.
    // The SSR browser gate and its README install the pinned Chromium used by production audits and Lighthouse.
    // The pkg.pr.new consumer leg, the publish workflow's release gate and the publish dry-run spike install Chromium
    // for check-pack-install's browser checks.
    // The S31 and S32 native-dependency spikes install the three engines they measure.
    // The UI asset-integrity workflow and its gate's usage note install the three engines the gate measures.
    // The hosted staging observability workflow installs Chromium and WebKit for its isolated contexts.
    // The clean-host Mac acceptance workflow installs the Chromium its browser download uses, and the Linux clean-host
    // guest installs the same Chromium for its consumer account's download.
    // The PicoGK browser archive workflow installs the one engine each parity leg measures the browser
    // runtime in, which Browser Mode cannot host.
    // The viewer parity workflow installs the Chromium its viewer-reference capture runs in (Vitest Browser Mode), and
    // its real-GPU check installs the same Chromium on the operator's Mac.
    // The release gate's end-to-end rows install the three engines `ci.yml`'s e2e-queue rows do (C2b).
    // The flake reproduction workflow installs the engines the target under stress selects (FQ-7).
    // The apt-install action installs the browsers' system dependencies those workflows used to fetch with
    // `--with-deps`, and its pinning test drives it (APT-1).
    expect(installFiles.sort()).toEqual(
      [
        '.agents/skills/create-repo/templates/ci.yml',
        '.github/actions/apt-install/action.yml',
        '.github/actions/apt-install/apt-install.sh',
        'scripts/src/apt-resilience.test.ts',
        '.github/workflows/ci.yml',
        '.github/workflows/desktop-route-vm-acceptance.yml',
        '.github/workflows/e2e-nightly.yml',
        '.github/workflows/flake-repro.yml',
        '.github/workflows/main-e2e.yml',
        '.github/workflows/observability-staging.yml',
        '.github/workflows/picogk-browser-archive.yml',
        '.github/workflows/preview-packages.yml',
        '.github/workflows/publish.yml',
        '.github/workflows/release-gate.yml',
        '.github/workflows/spike-publish-dry-run.yml',
        '.github/workflows/spike-s31.yml',
        '.github/workflows/spike-s32.yml',
        '.github/workflows/ui-asset-integrity.yml',
        '.github/workflows/viewer-parity.yml',
        'scripts/spikes/native-deps/linux/s31/run.ts',
        'apps/desktop/scripts/hosted-linux-qualification-guest.sh',
        'apps/docs/project.json',
        'apps/ui/scripts/check-asset-integrity.mts',
        'apps/www/README.md',
        'libs/tau-examples/scripts/viewer-parity-hardware.sh',
      ].sort(),
    );
  });

  it('documents every Browser Mode write-access requirement', () => {
    const allowWrite = ['allow', 'Write: true'].join('');
    const documentedAllowWrite = new RegExp(
      String.raw`// Artifact requirement: [^\n]+\n\s*api: \{ ${allowWrite.replace(' ', String.raw`\s*`)} \}`,
      'u',
    );
    const allowWriteFiles = sourceFiles.filter(([, source]) => source.includes(allowWrite));

    expect(allowWriteFiles.map(([path]) => path).sort()).toEqual(
      [
        'apps/react-e2e/vitest.config.ts',
        'apps/ui-e2e/src/filesystem-scenarios/vitest.config.ts',
        'apps/ui-e2e/vitest.config.ts',
        'packages/plugins/rolldown/vitest.browser.benchmark.config.ts',
      ].sort(),
    );
    for (const [, source] of allowWriteFiles) {
      expect(source).toMatch(documentedAllowWrite);
    }
  });

  it('keeps substring locator matching in every Playwright provider config', () => {
    // Vitest 5 made Browser Mode locators exact by default. Every provider config opts out until each project adopts
    // strict matching on its own; configs that merge a provider config inherit the setting.
    const configs = vitestPlaywrightConfigs();
    expect(configs.length).toBeGreaterThan(0);
    const missing = configs.filter(([, source]) => !/\n\s*locators: \{ exact: false \},\n/u.test(source));
    expect(missing.map(([path]) => path)).toEqual([]);
  });

  it('locks the Vitest family to one patched release', () => {
    const catalog = readFileSync(resolve(root, 'pnpm-workspace.yaml'), 'utf8');
    const lockfile = readFileSync(resolve(root, 'pnpm-lock.yaml'), 'utf8');
    const catalogEntries = [
      "  '@vitest/browser-playwright': 5.1.2",
      "  '@vitest/coverage-v8': 5.1.2",
      "  '@vitest/ui': 5.1.2",
      '  vitest: 5.1.2',
    ];
    const lockedVersions = [
      ...lockfile.matchAll(/^\s{2}'?(?:@vitest\/(?:browser-playwright|coverage-v8|ui)|vitest)@([^':(]+)'?:$/gmu),
    ].map((match) => match[1]);

    for (const entry of catalogEntries) {
      expect(catalog).toContain(entry);
    }
    expect(new Set(lockedVersions)).toEqual(new Set(['5.1.2']));
  });

  it('launches every Vitest Playwright Chromium instance through managed full Chromium', () => {
    // Headed on request: SwiftShader WebGPU presents only in headed Chromium (under Xvfb in CI). Headless loses the
    // device on its first present and the viewer falls back to WebGL2, which the parity capture refuses. The parity
    // gate's WASM pass runs headed only in the real-GPU check on macOS, beside the headed viewer capture.
    const headedConfigs = new Set([
      'libs/tau-examples/vitest.viewer-parity.config.ts',
      // Operator-only: BREP_GH_HEADED=1 opens a window where a driver gives headless Chromium no GPU.
      'packages/viewer/src/bench/brep-gh/brep-gh.vitest.browser.config.ts',
      'packages/viewer/src/graphics/three/viewer-parity-capture.vitest.browser.config.ts',
    ]);
    const configs = vitestPlaywrightConfigs();
    expect(configs.map(([path]) => path).sort()).toEqual(
      [
        'apps/libs/lsp/src/typescript-worker/vitest.browser.config.ts',
        'apps/react-e2e/vitest.bundlers.config.ts',
        'apps/react-e2e/vitest.config.ts',
        'apps/ui-e2e/src/filesystem-scenarios/vitest.config.ts',
        'apps/ui-e2e/vitest.config.ts',
        'apps/ui/app/components/chat/chat-message-queue.vitest.browser.config.ts',
        'apps/ui/app/components/chat/chat-textarea.vitest.browser.config.ts',
        'apps/ui/app/components/code/code-editor.vitest.browser.config.ts',
        'apps/ui/app/components/geometry/viewer-resize.vitest.browser.config.ts',
        'apps/ui/app/components/icons/svg-sprite.vitest.browser.config.ts',
        'apps/ui/app/components/panes/editor-layout.vitest.browser.config.ts',
        'apps/ui/app/components/panes/pane-resize.vitest.browser.config.ts',
        'apps/ui/app/components/printer/printer.vitest.browser.config.ts',
        'apps/ui/app/components/project-library/project-cloud-delete.vitest.browser.config.ts',
        'apps/ui/app/components/subject-has.vitest.browser.config.ts',
        'apps/ui/app/components/terminal/terminal-renderer.vitest.browser.config.ts',
        'apps/ui/app/hooks/attachment-image.vitest.browser.config.ts',
        'apps/ui/app/machines/parameter-lane.vitest.browser.config.ts',
        'apps/ui/app/machines/project-open.vitest.browser.config.ts',
        'apps/ui/app/offline/kernel-pack-store.vitest.browser.config.ts',
        'apps/ui/app/offline/precache-cache-lock.vitest.browser.config.ts',
        'apps/ui/app/routes/w.$workspace.$project/chat-activity-feed.vitest.browser.config.ts',
        'apps/ui/app/routes/w.$workspace.$project/chat-history.vitest.browser.config.ts',
        'apps/ui/app/routes/w.$workspace.$project/chat-pinned-lines.vitest.browser.config.ts',
        'apps/ui/app/routes/w.$workspace.$project/chat-print.vitest.browser.config.ts',
        'apps/ui/app/routes/w.$workspace.$project/chat-turn-group.vitest.browser.config.ts',
        'apps/ui/app/routes/w.$workspace.$project/chat-viewer.vitest.browser.config.ts',
        'apps/ui/app/routes/w.$workspace.$project/history-lanes.vitest.browser.config.ts',
        'apps/ui/app/routes/w.$workspace.$project/use-follow-latest-output.vitest.browser.config.ts',
        'apps/ui/app/routes/w.$workspace.$project/workspace-frame.vitest.browser.config.ts',
        'apps/ui/app/workers/agent-host.vitest.browser.config.ts',
        'apps/ui/chat-revision-marker.vitest.browser.config.ts',
        'libs/agent-observability/vitest.browser.config.ts',
        'libs/tau-examples/vitest.viewer-parity.config.ts',
        'packages/agent-host/vitest.browser.config.ts',
        'packages/core/bundler/vitest.browser.config.ts',
        'packages/core/field/vitest.browser.config.ts',
        'packages/plugins/openrscad/e2e/vitest.config.ts',
        'packages/plugins/rolldown/vitest.browser.benchmark.config.ts',
        'packages/plugins/rolldown/vitest.browser.config.ts',
        'packages/plugins/rolldown/vitest.browser.nonisolated.config.ts',
        'packages/plugins/tscircuit/vitest.browser.config.ts',
        'packages/ui/vitest.browser.config.ts',
        'packages/viewer/src/bench/brep-gh/brep-gh.vitest.browser.config.ts',
        'packages/viewer/src/graphics/svg/svg-viewer.vitest.browser.config.ts',
        'packages/viewer/src/graphics/three/utils/gltf-batches.vitest.browser.config.ts',
        'packages/viewer/src/graphics/three/viewer-parity-capture.vitest.browser.config.ts',
        'packages/viewer/src/graphics/three/viewer-resize.vitest.browser.config.ts',
        'packages/viewer/src/parameters/rjsf-theme.vitest.browser.config.ts',
        'packages/workbench-panes/src/styles/panes.vitest.browser.config.ts',
      ].sort(),
    );

    for (const [path, source] of configs) {
      const chromiumInstances = source.match(/browser:\s*['"]chromium['"]/gu)?.length ?? 0;
      const managedChannels = source.match(/channel:\s*['"]chromium['"]/gu)?.length ?? 0;
      expect(chromiumInstances, `${path} must declare at least one Chromium instance`).toBeGreaterThan(0);
      expect(managedChannels, `${path} must select managed full Chromium for every Chromium instance`).toBe(
        chromiumInstances,
      );
      expect(source, `${path} must keep headless ownership at the Vitest Browser level`).toMatch(
        headedConfigs.has(path) ? /browser:\s*\{[\s\S]*?headless:/u : /browser:\s*\{[\s\S]*?headless:\s*true/u,
      );
      expect(source, `${path} must not use ambient branded Chrome`).not.toMatch(/channel:\s*['"]chrome['"]/u);
      expect(source, `${path} must not put headless inside Playwright launchOptions`).not.toMatch(
        /launchOptions:\s*\{[^}]*headless:/u,
      );
    }
  });

  it('forbids capability skips in the required Chromium WebGPU cohort', () => {
    const requiredSpecs = new Set([
      'apps/ui-e2e/src/graphics-backend.spec.ts',
      'apps/ui-e2e/src/section-view-contour-fill.spec.ts',
      'apps/ui-e2e/src/section-view-control-restyle.spec.ts',
      'apps/ui-e2e/src/section-view-overlap-cap-shading.spec.ts',
      'apps/ui-e2e/src/section-view-overlap-performance-diagnostics.spec.ts',
      'apps/ui-e2e/src/shader-fixture.spec.ts',
      'apps/ui-e2e/src/user-project-thumbnail-generation.spec.ts',
    ]);
    const violations = sourceFiles
      .filter(([path]) => requiredSpecs.has(path))
      .flatMap(([path, source]) =>
        [
          source.includes('WebGPU is not available in this browser runtime.') ? `${path}: capability skip` : undefined,
          source.includes('isWebGpuAvailable') ? `${path}: property-presence helper` : undefined,
        ].filter((violation): violation is string => violation !== undefined),
      );

    expect(violations).toEqual([]);
  });
});
