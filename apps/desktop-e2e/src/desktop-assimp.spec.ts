/* eslint-disable @typescript-eslint/naming-convention -- Environment variables retain their wire names. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';
import process from 'node:process';
import type { Page } from 'playwright';
import { afterEach, expect, test } from 'vitest';
import type { RuntimeClient } from '@taucad/runtime';
import { getBoundingBoxFromInspect, getInspectReport, glbToDocument, validateGlbData } from '@taucad/runtime-testing';
import { workbenchPaths, workbenchRecords } from '@taucad/workbench';
import type { ViewerNode } from '@taucad/workbench';

import { authenticatePackagedDesktop, launchDesktopApp } from '#support/desktop-app.js';
import type { DesktopSession } from '#support/desktop-app.js';
import { desktopE2EPackagedExecutable } from '#support/config.js';
import { gatewayFixtureFinalText, gatewayFixtureModelName, startGatewayFixture } from '#support/gateway-fixture.js';
import type { GatewayFixture } from '#support/gateway-fixture.js';
import { deleteTauTestUser, seedTauTestUser, tauTestAccount } from '#support/tau-account.js';
import {
  connectPickedFolder,
  ensureFilesPane,
  expectCount,
  expectRenderCycleSince,
  expectSignedIn,
  expectVisible,
  fileTreeItemOf,
  filterConsoleLogs,
  renderCycleCount,
  selectChatModel,
  selectKernel,
  submitPrompt,
  waitForProjectOnDisk,
} from '#support/scenario.js';

const modelEntry = 'model.obj';
const blockedMaterialEntry = 'materials/blocked.mtl';
const lifecycleModelEntry = 'lifecycle.obj';
const lifecycleBlockedMaterialEntry = 'materials/lifecycle-blocked.mtl';
const recoveredMaterialEntry = 'materials/recovered.mtl';
const finalMaterialEntry = 'materials/final.mtl';
const nativeBackendLog = 'libassimp backend=native addon=darwin-arm64-napi8';

type AssimpDocument = ReturnType<RuntimeClient['open']>;
type AssimpView = ReturnType<AssimpDocument['view']>;
/** The page's lifecycle client once it holds a utility, before it opens the held source. */
type AssimpLifecycleClient = {
  client: RuntimeClient;
  utilityPids: Set<number>;
};
type AssimpLifecycleState = AssimpLifecycleClient & {
  document: AssimpDocument;
  view: AssimpView;
  first: ReturnType<AssimpView['rendering']>;
  second?: ReturnType<AssimpView['rendering']>;
};

const materialSource = `newmtl TauBlue
Ka 0 0 0
Kd 0 0 1
Ks 0 0 0
d 1
illum 1
`;

const objectSource = (size: number, material: string): string => `mtllib ${material}
o TauTriangle
usemtl TauBlue
v 0 0 0
v ${String(size)} 0 0
v 0 ${String(size)} 0
vn 0 0 1
f 1//1 2//1 3//1
`;

const openInViewer = async (page: Page, entryPath: string): Promise<void> => {
  await ensureFilesPane(page);
  const segments = entryPath.split('/');
  for (let index = 1; index < segments.length; index += 1) {
    const folder = fileTreeItemOf(page, segments.slice(0, index).join('/'));
    // oxlint-disable-next-line no-await-in-loop -- Nested folders must be expanded in order.
    await expectVisible(folder, 60_000);
    // oxlint-disable-next-line no-await-in-loop -- Each child is unavailable until its parent expands.
    if ((await folder.getAttribute('aria-expanded')) !== 'true') {
      // oxlint-disable-next-line no-await-in-loop -- React must publish each folder before the next lookup.
      await folder.click({ position: { x: 8, y: 14 } });
    }
  }

  const item = fileTreeItemOf(page, entryPath);
  await expectVisible(item, 60_000);
  await item.hover();
  await page.getByRole('button', { name: `More actions for ${basename(entryPath)}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open in Viewer', exact: true }).click();
  await expectVisible(page.locator(`.dv-tab[aria-label="${entryPath}"]`), 60_000);
};

type ExportExtension = 'glb' | 'ply';

const exportToProject = async (
  page: Page,
  projectRoot: string,
  options: Readonly<{ sourceEntry: string; extension: ExportExtension }>,
): Promise<string> => {
  const { extension, sourceEntry } = options;
  const exportRoot = join(projectRoot, 'exports');
  const fingerprint = (path: string): string =>
    `${String(statSync(path).mtimeMs)}:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
  const previous = new Map(
    existsSync(exportRoot)
      ? readdirSync(exportRoot)
          .filter((name) => name.endsWith(`.${extension}`))
          .map((name) => {
            const path = join(exportRoot, name);
            return [path, fingerprint(path)] as const;
          })
      : [],
  );

  const exportButton = page.getByRole('button', { name: 'Export', exact: true });
  if (await exportButton.isVisible().catch(() => false)) {
    await exportButton.click();
  }
  const source = page.getByRole('region', { name: 'Source' });
  await expectVisible(source, 30_000);
  const sourceSelector = source.getByRole('button').first();
  const selectedSource = await sourceSelector.textContent();
  if (!selectedSource?.includes(sourceEntry)) {
    await sourceSelector.click();
    /* A model file's option leads with its format badge, an image named by the extension (#1005). */
    const escaped = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\/]/gu, String.raw`\$&`);
    const badge = sourceEntry.slice(sourceEntry.lastIndexOf('.') + 1);
    await page.getByRole('option', { name: new RegExp(`^${escaped(badge)}\\s*${escaped(sourceEntry)}$`, 'u') }).click();
    await expect.poll(async () => sourceSelector.textContent()).toContain(sourceEntry);
  }

  const formats = page.getByRole('region', { name: 'Format' });
  await expectVisible(formats, 30_000);
  await formats.getByRole('button', { name: 'Export format' }).click();
  await page.locator('[cmdk-list]').first().waitFor();
  const requestedFormat = page.locator(`[cmdk-item][data-value="${extension}"]`);
  if (!(await requestedFormat.isVisible())) {
    await page.getByRole('button', { name: /^More formats/u }).click();
  }
  await requestedFormat.click();

  const download = page.getByLabel('Download to disk');
  if (await download.isChecked()) {
    await download.click();
  }
  const save = page.getByLabel('Save to project');
  if (!(await save.isChecked())) {
    await save.click();
  }
  await page.getByRole('button', { name: `Export ${extension.toUpperCase()}`, exact: true }).click();

  let path = '';
  await expect
    .poll(
      () => {
        path = existsSync(exportRoot)
          ? (readdirSync(exportRoot)
              .filter((name) => name.endsWith(`.${extension}`))
              .map((name) => join(exportRoot, name))
              .find((candidate) => previous.get(candidate) !== fingerprint(candidate)) ?? '')
          : '';
        return path;
      },
      { timeout: 120_000 },
    )
    .not.toBe('');
  return path;
};

const openPendingFifoWriter = async (path: string): Promise<number> => {
  let descriptor: number | undefined;
  await expect
    .poll(
      () => {
        try {
          // oxlint-disable-next-line no-bitwise -- POSIX open flags are a bitmask.
          descriptor = openSync(path, constants.O_WRONLY | constants.O_NONBLOCK);
          return true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENXIO') {
            return false;
          }
          throw error;
        }
      },
      { interval: 50, timeout: 120_000 },
    )
    .toBe(true);
  if (descriptor === undefined) {
    throw new Error(`Assimp never opened its filesystem sidecar: ${path}`);
  }
  return descriptor;
};

const expectTriangleGlb = async (path: string, size: number, color?: readonly number[]): Promise<void> => {
  const bytes = Uint8Array.from(readFileSync(path));
  validateGlbData(bytes);
  const document = await glbToDocument(bytes);
  const meshes = document.getRoot().listMeshes();
  expect(meshes).toHaveLength(1);
  const primitives = meshes[0]!.listPrimitives();
  expect(primitives).toHaveLength(1);
  const primitive = primitives[0]!;
  expect(primitive.getAttribute('POSITION')?.getCount()).toBe(3);
  expect(primitive.getIndices()?.getCount() ?? primitive.getAttribute('POSITION')?.getCount()).toBe(3);
  if (color !== undefined) {
    expect(primitive.getMaterial()?.getBaseColorFactor()).toEqual(color);
  }
  expect(getBoundingBoxFromInspect(await getInspectReport(bytes))).toEqual({
    size: [size, size, 0],
    center: [size / 2, size / 2, 0],
  });
};

const openConsole = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const search = page.getByPlaceholder('Search projects, chats, and actions…');
  await search.fill('Open console');
  await page.getByText('Open console', { exact: true }).click();
};

const expectLiveRuntime = async (page: Page): Promise<void> => {
  await expectCount(page.getByText('RuntimeClient has been terminated.', { exact: true }), 0);
  await expectCount(
    page.getByText(
      'The isolated runtime host did not recover from an operation timeout and was terminated. Create a new RuntimeClient before issuing more work.',
      { exact: true },
    ),
    0,
  );
  await expectCount(page.getByRole('alert', { name: 'CAD runtime error' }), 0, 120_000);
};

const utilityProcesses = async (desktopSession: DesktopSession): Promise<ReadonlySet<number>> =>
  new Set(
    await desktopSession.application.evaluate(({ app }) =>
      app
        .getAppMetrics()
        .filter((metric) => metric.type === 'Utility' && metric.name === 'tau-kernel-host')
        .map((metric) => metric.pid),
    ),
  );

const packagedRendererChunkUrl = (app: string, prefix: string, diagnostic: string): string => {
  const assets = join(app, 'Contents/Resources/ui/client/assets');
  const matches = readdirSync(assets).filter(
    (entry) =>
      entry.startsWith(prefix) &&
      entry.endsWith('.js') &&
      readFileSync(join(assets, entry), 'utf8').includes(diagnostic),
  );
  expect(matches, `unique packaged ${prefix} chunk containing ${diagnostic}`).toHaveLength(1);
  return `app://tau/assets/${matches[0]!}`;
};

let session: DesktopSession | undefined;
let fixture: GatewayFixture | undefined;
let seededEmail: string | undefined;
let fifoWriter: number | undefined;

const closeFifoWriter = (): void => {
  if (fifoWriter === undefined) {
    return;
  }
  closeSync(fifoWriter);
  fifoWriter = undefined;
};

afterEach(async () => {
  closeFifoWriter();
  await session?.close();
  session = undefined;
  await fixture?.close();
  fixture = undefined;
  if (seededEmail) {
    await deleteTauTestUser(seededEmail);
    seededEmail = undefined;
  }
});

test.skipIf(process.platform !== 'darwin' || process.arch !== 'arm64')(
  '[completed-artifact] should keep packaged Assimp alive across async sidecar cancellation, native exports, and reconnect',
  async () => {
    const account = tauTestAccount('assimp');
    seededEmail = account.email;
    const token = await seedTauTestUser(account);
    fixture = await startGatewayFixture();
    session = await launchDesktopApp({
      token,
      packaged: true,
      env: {
        PATH: '/usr/bin:/bin',
        TAU_E2E_KEEP_PATH: '1',
        TAU_DEBUG: 'true',
        TAU_E2E_DISABLE_CREDENTIAL_PERSISTENCE: '1',
      },
    });
    const { page } = session;
    await fixture.routeThrough(page);

    try {
      await expectVisible(page.locator('[aria-label="Ask Tau to build anything..."]'), 120_000);
      await authenticatePackagedDesktop(session, token);
      await expectSignedIn(page);
      await selectKernel(page, 'OpenSCAD');
      await connectPickedFolder(session);
      await selectChatModel(page, gatewayFixtureModelName);

      const slug = await submitPrompt(page, 'Create the project used for the packaged Assimp regression.');
      const scaffoldPath = await waitForProjectOnDisk(session.pickedDirectory, slug, { extension: '.scad' });
      const projectRoot = dirname(scaffoldPath);
      await expectVisible(page.getByText(gatewayFixtureFinalText, { exact: true }), 420_000);

      const materialsRoot = join(projectRoot, 'materials');
      const modelPath = join(projectRoot, modelEntry);
      const blockedMaterialPath = join(projectRoot, blockedMaterialEntry);
      const lifecycleModelPath = join(projectRoot, lifecycleModelEntry);
      const lifecycleBlockedMaterialPath = join(projectRoot, lifecycleBlockedMaterialEntry);
      mkdirSync(materialsRoot);
      writeFileSync(join(projectRoot, recoveredMaterialEntry), materialSource, 'utf8');
      writeFileSync(join(projectRoot, finalMaterialEntry), materialSource, 'utf8');
      const fifo = spawnSync('/usr/bin/mkfifo', [blockedMaterialPath], { encoding: 'utf8' });
      expect(fifo.status, fifo.stderr).toBe(0);
      writeFileSync(modelPath, objectSource(1, blockedMaterialEntry), 'utf8');
      const lifecycleFifo = spawnSync('/usr/bin/mkfifo', [lifecycleBlockedMaterialPath], { encoding: 'utf8' });
      expect(lifecycleFifo.status, lifecycleFifo.stderr).toBe(0);
      writeFileSync(lifecycleModelPath, objectSource(1, lifecycleBlockedMaterialEntry), 'utf8');

      // Retain the original public view rendering Promise in the packaged renderer.
      // Its preload bridge reaches main's registered broker and a separate
      // kernel utility, so the page remains responsive while Assimp blocks.
      // The client takes its utility here and opens the held source only once
      // the pool has settled: the held read is a bridge `readFile`, which fails
      // with BRIDGE_CALL_TIMEOUT 35 s after it starts (`readFileDeadline` plus
      // `readFileGrace` in @taucad/fs-bridge). Waiting out unrelated utility
      // churn while it is held let that deadline pass before the supersession,
      // so the first render failed instead of being superseded.
      const app = resolvePath(dirname(desktopE2EPackagedExecutable()), '../..');
      const clientUrl = packagedRendererChunkUrl(app, 'client-', 'createRuntimeClient: `transport` is required');
      const rendererUrl = packagedRendererChunkUrl(
        app,
        'renderer-',
        'requestElectronRuntimePort: preload relay omitted the runtime host ID',
      );
      const utilitiesBefore = await utilityProcesses(session);
      await page.evaluate(
        async ({ clientUrl, projectRoot, rendererUrl }) => {
          type Callable = (...arguments_: unknown[]) => unknown;
          // Keep this import page-native: Vitest rewrites syntactic dynamic imports
          // to its SSR helper, which does not exist in the packaged renderer.
          // oxlint-disable-next-line eslint/no-new-func -- The string keeps import() native to the packaged page.
          const importModule = new Function('specifier', 'return import(specifier)') as (
            specifier: string,
          ) => Promise<Record<string, unknown>>;
          const clientModule = await importModule(clientUrl);
          const rendererModule = await importModule(rendererUrl);
          const callables = (module: Record<string, unknown>): Callable[] =>
            Object.values(module).filter((value): value is Callable => typeof value === 'function');
          const unique = (values: Callable[], label: string): Callable => {
            if (values.length !== 1) {
              throw new Error(`Expected one packaged ${label} export, received ${String(values.length)}`);
            }
            return values[0]!;
          };
          const createRuntimeClient = unique(
            callables(clientModule).filter((value) =>
              value.toString().includes('createRuntimeClient: `transport` is required'),
            ),
            'createRuntimeClient',
          );
          // `@taucad/runtime/electron/renderer` is dynamically imported, so the
          // chunk exposes it as a namespace object whose keys keep source names.
          const electronRenderer = Object.values(rendererModule).find(
            (value): value is { createElectronClientOptions: Callable } =>
              typeof value === 'object' &&
              value !== null &&
              typeof (value as { createElectronClientOptions?: unknown }).createElectronClientOptions === 'function',
          );
          if (!electronRenderer) {
            throw new Error('Expected a packaged @taucad/runtime/electron/renderer namespace export');
          }
          const environment = (globalThis as typeof globalThis & { ENV: Record<string, string> }).ENV;
          const provideClientOptions = electronRenderer.createElectronClientOptions({
            config: {
              tauApiUrl: environment['TAU_API_URL'],
              tauWebSocketUrl: environment['TAU_WEBSOCKET_URL'],
            },
            context: { definition: 'default', projectRoot },
          }) as () => Promise<unknown>;
          const client = createRuntimeClient(await provideClientOptions()) as RuntimeClient;
          const utilityPids = new Set<number>();
          client.on('telemetry', ({ origin }) => {
            const match = origin.label === 'utility' ? /^pid-(\d+)-/u.exec(origin.instance) : null;
            const pid = match?.[1] === undefined ? undefined : Number(match[1]);
            if (pid !== undefined && Number.isSafeInteger(pid) && pid > 0) {
              utilityPids.add(pid);
            }
          });
          (
            globalThis as typeof globalThis & { __tauAssimpLifecycleClient?: AssimpLifecycleClient }
          ).__tauAssimpLifecycleClient = { client, utilityPids };
        },
        { clientUrl, projectRoot, rendererUrl },
      );
      /* The replacement spare is the one new utility that stays. The page can open an ephemeral client of its own
       * meanwhile (a project thumbnail), which forks outside the pool and exits once it has rendered, so wait for that
       * rather than taking the first sample. */
      let replacementSparePid: number | undefined;
      await expect
        .poll(
          async () => {
            const added = [...(await utilityProcesses(session!))].filter((pid) => !utilitiesBefore.has(pid));
            replacementSparePid = added.length === 1 ? added[0] : undefined;
            return added.length;
          },
          { timeout: 60_000 },
        )
        .toBe(1);

      await page.evaluate((entryPath) => {
        const state = globalThis as typeof globalThis & {
          __tauAssimpLifecycleClient?: AssimpLifecycleClient;
          __tauAssimpLifecycle?: AssimpLifecycleState;
        };
        const lifecycleClient = state.__tauAssimpLifecycleClient;
        if (!lifecycleClient) {
          throw new Error('Packaged Assimp lifecycle client is unavailable');
        }
        const document = lifecycleClient.client.open({ source: { path: entryPath }, watch: false });
        const view = document.view('model');
        state.__tauAssimpLifecycle = { ...lifecycleClient, document, view, first: view.rendering() };
      }, lifecycleModelEntry);
      fifoWriter = await openPendingFifoWriter(lifecycleBlockedMaterialPath);
      writeFileSync(lifecycleModelPath, objectSource(2, recoveredMaterialEntry), 'utf8');
      const first = await page.evaluate(async () => {
        const state = (
          globalThis as typeof globalThis & {
            __tauAssimpLifecycle?: AssimpLifecycleState;
          }
        ).__tauAssimpLifecycle;
        if (!state) {
          throw new Error('Packaged Assimp lifecycle client is unavailable');
        }
        state.second = state.document
          .update({})
          .then(async (outcome) => (outcome.superseded ? { superseded: true } : state.view.rendering()));
        return Promise.race([
          state.first,
          new Promise((_resolve, reject) => {
            setTimeout(() => {
              reject(new Error('Superseded render did not settle'));
            }, 10_000);
          }),
        ]);
      });
      expect(first).toEqual({ superseded: true });

      closeFifoWriter();
      unlinkSync(lifecycleBlockedMaterialPath);
      const second = await page.evaluate(async () => {
        const state = (
          globalThis as typeof globalThis & {
            __tauAssimpLifecycle?: AssimpLifecycleState;
          }
        ).__tauAssimpLifecycle;
        if (!state?.second) {
          throw new Error('Packaged Assimp successor render is unavailable');
        }
        try {
          const outcome = await Promise.race([
            state.second,
            new Promise<never>((_resolve, reject) => {
              setTimeout(() => {
                reject(new Error('Successor render did not settle'));
              }, 120_000);
            }),
          ]);
          if (outcome.superseded || !outcome.rendering.success) {
            return { success: false, issues: outcome.superseded ? [] : outcome.rendering.issues };
          }
          const { artifact, hash } = outcome.rendering;
          if (artifact.mimeType !== 'model/gltf-binary' || !(artifact.content instanceof Uint8Array)) {
            return { success: false, mimeType: artifact.mimeType };
          }
          const header = new DataView(
            artifact.content.buffer,
            artifact.content.byteOffset,
            artifact.content.byteLength,
          );
          return {
            success: true,
            mimeType: artifact.mimeType,
            hash,
            byteLength: artifact.content.byteLength,
            magic: header.getUint32(0, true),
            version: header.getUint32(4, true),
            declaredLength: header.getUint32(8, true),
            utilityPids: [...state.utilityPids],
          };
        } finally {
          state.view.close();
          state.document.close();
          state.client.terminate();
        }
      });
      expect(second).toMatchObject({ mimeType: 'model/gltf-binary', success: true, magic: 0x46_54_6c_67, version: 2 });
      expect(second.hash).toMatch(/^[a-f0-9]{64}$/u);
      expect(second.byteLength).toBeGreaterThan(0);
      expect(second.declaredLength).toBe(second.byteLength);
      expect(second.utilityPids).toHaveLength(1);
      const lifecyclePid = second.utilityPids?.[0];
      expect(lifecyclePid).toBeDefined();
      expect(utilitiesBefore.has(lifecyclePid!)).toBe(true);
      expect(lifecyclePid).not.toBe(replacementSparePid);
      await expect
        .poll(
          async () => {
            const processes = await utilityProcesses(session!);
            return processes.has(lifecyclePid!);
          },
          { timeout: 30_000 },
        )
        .toBe(false);
      const utilitiesAfterTermination = await utilityProcesses(session);
      expect(utilitiesAfterTermination.has(replacementSparePid!)).toBe(true);

      await openInViewer(page, modelEntry);
      // A nonblocking FIFO writer succeeds only after Tau's Node filesystem has
      // opened the read side. Keeping it open with no bytes holds that Promise.
      fifoWriter = await openPendingFifoWriter(blockedMaterialPath);

      const beforeRecovery = await renderCycleCount(page);
      // Watcher supersession aborts the held conversion. The new render and
      // export must complete while the cancelled filesystem read is still held.
      writeFileSync(modelPath, objectSource(2, recoveredMaterialEntry), 'utf8');
      await expectRenderCycleSince(page, beforeRecovery);

      const recoveredGlbPath = await exportToProject(page, projectRoot, {
        sourceEntry: modelEntry,
        extension: 'glb',
      });
      expect(recoveredGlbPath).toBe(join(projectRoot, 'exports/model.glb'));
      await expectTriangleGlb(recoveredGlbPath, 2, [0, 0, 1, 1]);
      const firstPlyPath = await exportToProject(page, projectRoot, {
        sourceEntry: modelEntry,
        extension: 'ply',
      });
      // Libassimp 0.4 names an output after its input's stem (`model.glb` gives `model.ply`), no longer `result.<ext>`.
      expect(firstPlyPath).toBe(join(projectRoot, 'exports/model.ply'));
      const firstPly = readFileSync(firstPlyPath);

      // EOF now settles the cancelled resolver late. The next conversion proves
      // that settlement neither resumes stale work nor poisons the client.
      closeFifoWriter();
      unlinkSync(blockedMaterialPath);
      const beforeRepeat = await renderCycleCount(page);
      writeFileSync(modelPath, objectSource(3, finalMaterialEntry), 'utf8');
      await expectRenderCycleSince(page, beforeRepeat);
      const repeatedPlyPath = await exportToProject(page, projectRoot, {
        sourceEntry: modelEntry,
        extension: 'ply',
      });
      expect(repeatedPlyPath).toBe(firstPlyPath);
      expect(readFileSync(repeatedPlyPath)).not.toEqual(firstPly);
      await expectLiveRuntime(page);

      await openConsole(page);
      const modelConsole = page.getByRole('button', { name: modelEntry, exact: true });
      await expectVisible(modelConsole, 60_000);
      if ((await modelConsole.getAttribute('aria-expanded')) !== 'true') {
        await modelConsole.click();
      }
      const modelLog = page.getByRole('log', { name: `Console logs for ${modelEntry}` });
      await expectVisible(modelLog, 60_000);
      await filterConsoleLogs(page, nativeBackendLog);
      await expectCount(modelLog.getByText(nativeBackendLog, { exact: true }), 1);
      await filterConsoleLogs(page, 'Transcoding glb -> ply');
      await expectCount(modelLog.getByText('Transcoding glb -> ply', { exact: true }), 2);
      await filterConsoleLogs(page, 'Successfully transcoded to ply');
      await expectCount(modelLog.getByText('Successfully transcoded to ply', { exact: true }), 2);
      await filterConsoleLogs(page, '');

      // A nested export renders through the same project runtime as its source.
      const beforePlyOpen = await renderCycleCount(page);
      await openInViewer(page, 'exports/model.ply');
      await expectRenderCycleSince(page, beforePlyOpen);
      const hasDurablePlyView = (node: ViewerNode): boolean => {
        if (node.kind === 'split') {
          return node.children.some(hasDurablePlyView);
        }
        const active = node.tabs[node.active ?? node.tabs.length - 1];
        if (!active) {
          return false;
        }
        const viewPath = join(projectRoot, workbenchPaths.view(active.view));
        if (!existsSync(viewPath)) {
          return false;
        }
        const view = workbenchRecords.view.read(new Uint8Array(readFileSync(viewPath)));
        return view.status === 'current' && view.record.entryPath === 'exports/model.ply';
      };
      await expect
        .poll(
          () => {
            const layoutPath = join(projectRoot, workbenchPaths.layout);
            if (!existsSync(layoutPath)) {
              return false;
            }
            const layout = workbenchRecords.layout.read(new Uint8Array(readFileSync(layoutPath)));
            return layout.status === 'current' && hasDurablePlyView(layout.record.viewer);
          },
          { timeout: 60_000 },
        )
        .toBe(true);
      await page.reload();
      await expectVisible(page.locator('.dv-tab[aria-label="exports/model.ply"]'), 60_000);
      await expectVisible(page.getByTestId('cad-viewer-canvas-region').locator('canvas').first(), 120_000);
      const roundTripGlbPath = await exportToProject(page, projectRoot, {
        sourceEntry: 'exports/model.ply',
        extension: 'glb',
      });
      expect(roundTripGlbPath).toBe(join(projectRoot, 'exports/model.glb'));
      await expectTriangleGlb(roundTripGlbPath, 3);

      await expectLiveRuntime(page);
      expect(session.application.windows()).toHaveLength(1);
      await session.capture('assimp-packaged-success');
    } catch (error) {
      await session.capture('assimp-packaged-failure');
      throw error;
    }
  },
  900_000,
);
