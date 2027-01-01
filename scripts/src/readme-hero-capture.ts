/**
 * Capture a desktop hero: the Tau desktop app open on a showcase project, taken as a native macOS window screenshot
 * with its shadow, once per theme. `--subject` picks the project:
 *   - `gear` (default): the README hero (`docs/assets/tau-desktop-{light,dark}.webp`), the Planetary Gear System
 *     example with its showcase chat, Parameters above Motion and the sun joint posed.
 *   - `drone`: the homepage's workspace capture (`docs/assets/tau-desktop-wren-85-{light,dark}.webp`), the Wren 85
 *     Micro Drone example in its own split-pane workbench (assembly beside the board, schematic and PCB views), with
 *     the chat lane closed.
 *
 * One-time setup for `gear` (see `scripts/src/readme-hero-chat.ts` for the chat):
 *   1. Launch the desktop app on a fresh, signed-out userData folder and create the project through the app: Build from
 *      code, name "Planetary Gear System", kernel Replicad, then save (Mod+S) and quit.
 *   2. Copy `main.ts`, `main.geospec.ts` and `DESIGN.md` from
 *      `libs/tau-examples/src/kernels/replicad/planetary-gear-system` into the project, then write the showcase chat
 *      into the chat the app created ("Initial design"):
 *        node --import @oxc-node/core/register scripts/src/readme-hero-chat.ts --project <dir> --chat-id <chat id>
 *   The script itself puts Parameters above Motion in the project's saved workbench layout before launching.
 *
 * One-time setup for `drone`:
 *   1. In the same kind of profile, create the project through the app: Build from code, name "Wren 85 Micro Drone",
 *      kernel Replicad, then save (Mod+S) and quit.
 *   2. Export the assembly parts once: `TAU=<tau CLI> libs/tau-examples/src/kernels/replicad/wren-85-micro-drone/
 *      assembly/build.sh` (the USDC files are build outputs, not sources).
 *   The script itself copies the example's sources, the exported parts and its workbench records into the project
 *   before launching, so the capture always shows the example as it is on this checkout.
 *
 * Both:
 *   3. Build the desktop main process (`cd apps/desktop && npx electron-vite build`) and start a desktop renderer dev
 *      server on --renderer-url (from `apps/ui/desktop`, `react-router dev --config vite.config.ts --port 3002` with
 *      the variables in `apps/ui/.env`).
 *
 * Usage:
 *   node scripts/src/readme-hero-capture.ts --profile "$HOME/Library/Application Support/Tau-hero" [--write-assets]
 *     [--subject gear|drone] [--renderer-url http://localhost:3002] [--api-url https://api.taucad.dev]
 *
 * Writes `out/screenshots/readme-hero/<asset>-{light,dark}.png`; `--write-assets` also encodes them into
 * `docs/assets/` with cwebp (alpha kept, so the shadow sits on either theme).
 *
 * Constraints learned the hard way:
 *   - Never reload the renderer or call `page.goto`: the desktop services broker quiesces and the viewer hangs on
 *     "Loading runtime formats…". Themes switch through the app's client-facts record.
 *   - Never scroll the home page: the community gallery runs live kernel previews and can crash the renderer. The
 *     project opens through its sidebar chat link only.
 *   - The API only allows the packaged `app://tau` origin, so a dev renderer's model-catalog fetch fails and the
 *     composer shows a raw model id. The catalog is fetched here and served to the renderer.
 *   - A fresh launch does not apply the view record's display flags, so Axes is set in the viewer menu and verified.
 *   - The window is focused for coloured traffic lights and ignores real mouse events from launch, so a pointer
 *     neither hovers, orbits the camera nor seeks the clip.
 *   - Saved lane widths and window state survive between runs, so both are reset before the project opens.
 *   - TAU_DEBUG is dropped from the app's environment: any value, `false` included, shows the FPS readout.
 *   - The terminal running this needs macOS Screen Recording permission; without it the capture has no contents.
 *
 * Exit codes: 0 success, 1 bad arguments or an unexpected app state, 2 network failure, 3 missing dependency.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';

import { _electron as electron } from 'playwright';
import type { ElectronApplication, Page } from 'playwright';

import { heroEffort, latestOpus } from '#readme-hero-model.js';

const repoRoot = resolve(import.meta.dirname, '../..');
const desktopDirectory = join(repoRoot, 'apps/desktop');
const outputDirectory = join(repoRoot, 'out/screenshots/readme-hero');
const chatName = 'Initial design';
const sunJoint = 'Sun';
const sunAngle = '30';
const windowWidth = 1728;
const windowHeight = 1080;
const themes = ['light', 'dark'] as const;
/** Parameters above Motion in the workbench lane (weights are relative). */
const gearWorkbenchLayout = {
  kind: 'split',
  direction: 'column',
  children: [
    { kind: 'group', size: 0.32, tabs: [{ kind: 'pane', pane: 'parameters' }] },
    { kind: 'group', size: 0.68, tabs: [{ kind: 'pane', pane: 'motion' }] },
  ],
};
/** The gear capture's viewer tab, on `main.ts`. */
const heroView = 'hero';
const droneExample = join(repoRoot, 'libs/tau-examples/src/kernels/replicad/wren-85-micro-drone');
/** Parts the drone's assembly references; `assembly/build.sh` exports them. */
const droneParts = [
  'frame',
  'canopy',
  'motor',
  'propeller-cw',
  'propeller-ccw',
  'battery',
  'screw',
  'flight-controller',
] as const;

/** What one capture subject opens and how it stages the window. */
type Subject = {
  projectName: string;
  projectSlug: string;
  /** Output and asset base name, before `-{theme}`. */
  asset: string;
  /** The lanes in the editor's saved desktop layout: widths in CSS pixels and whether the chat lane is open. */
  laneWidths: { chatWidth: number; workbenchWidth: number; chatOpen: boolean; workbenchOpen: boolean };
  /** Put the project's files and workbench records in place before launch; may check the profile. */
  prepare: (projectDirectory: string, catalog: string) => void;
  /** Zoom in past Fit view, for a model that leaves the viewer half empty when fitted. */
  zoomIn: boolean;
  /** Stage the open project before the viewer settings and the capture. */
  stage: (page: Page) => Promise<void>;
};
/** A window capture smaller than this is the frame without contents (no Screen Recording permission). */
const minimumCaptureBytes = 200_000;
type Theme = (typeof themes)[number];

class UsageError extends Error {}
class NetworkError extends Error {}
class MissingDependencyError extends Error {}

const { values } = parseArgs({
  options: {
    profile: { type: 'string' },
    'renderer-url': { type: 'string', default: 'http://localhost:3002' },
    'api-url': { type: 'string', default: 'https://api.taucad.dev' },
    'write-assets': { type: 'boolean', default: false },
    subject: { type: 'string', default: 'gear' },
  },
});

/**
 * Pause the page clock.
 *
 * @param page - The app page.
 * @param duration - Milliseconds to wait.
 */
const sleep = async (page: Page, duration: number): Promise<void> => {
  await page.waitForTimeout(duration);
};

/**
 * Read `apps/ui/.env` the way the desktop dev task passes it to Electron.
 *
 * @returns The file's variables, or nothing when the file is absent.
 */
const readUiEnvironment = (): Record<string, string> => {
  const file = join(repoRoot, 'apps/ui/.env');
  if (!existsSync(file)) {
    return {};
  }
  const entries: Array<[string, string]> = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = /^\s*([\w.]+)\s*=\s*(.*?)\s*$/u.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      entries.push([match[1], match[2].replace(/^(['"])(.*)\1$/u, '$2')]);
    }
  }
  return Object.fromEntries(entries);
};

/**
 * Fetch the public model catalog the composer resolves its label from.
 *
 * @param apiUrl - The API origin.
 * @returns The catalog body as JSON text.
 */
const fetchCatalog = async (apiUrl: string): Promise<string> => {
  const response = await fetch(`${apiUrl.replace(/\/$/u, '')}/v1/models`, {
    signal: AbortSignal.timeout(30_000),
  }).catch((error: unknown) => {
    throw new NetworkError(`Model catalog unreachable: ${String(error)}`);
  });
  if (!response.ok) {
    throw new NetworkError(`Model catalog answered ${String(response.status)}.`);
  }
  const body = await response.text();
  if (!Array.isArray(JSON.parse(body))) {
    throw new TypeError('Model catalog is not a list.');
  }
  return body;
};

/**
 * Put Parameters above Motion in the project's saved workbench layout and the viewer on `main.ts`; the app reads
 * both when the project opens.
 *
 * @param projectDirectory - The hero project inside the profile's home.
 */
const writeGearWorkbenchLayout = (projectDirectory: string): void => {
  const file = join(projectDirectory, '.tau/workbench/layout.json');
  if (!existsSync(file)) {
    throw new UsageError(`No ${file}; open the project once in the app, then rerun.`);
  }
  const layout = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  mkdirSync(join(projectDirectory, '.tau/workbench/views'), {
    recursive: true,
  });
  writeFileSync(
    join(projectDirectory, `.tau/workbench/views/${heroView}.json`),
    `${JSON.stringify({ version: 1, entryPath: 'main.ts' }, undefined, 2)}\n`,
  );
  const viewer = { kind: 'group', tabs: [{ kind: 'view', view: heroView }] };
  writeFileSync(file, `${JSON.stringify({ ...layout, viewer, workbench: gearWorkbenchLayout }, undefined, 2)}\n`);
};

/**
 * Copy the drone example into the project: its sources, the exported assembly parts and its workbench records, with the
 * chat and workbench lanes closed so the split-pane viewer takes the window. A lane closes only when both the record's
 * `lanes` and the editor's saved lanes (`laneWidths`) say so.
 *
 * @param projectDirectory - The drone project inside the profile's home.
 */
const syncDroneProject = (projectDirectory: string): void => {
  const missing = droneParts.filter((part) => !existsSync(join(droneExample, 'assembly', `${part}.usdc`)));
  if (missing.length > 0) {
    throw new UsageError(
      `Missing exported parts (${missing.join(', ')}); run the example's assembly/build.sh first (setup step 2).`,
    );
  }
  if (!existsSync(join(projectDirectory, '.tau/workbench'))) {
    throw new UsageError(`No ${projectDirectory}/.tau/workbench; open the project once in the app, then rerun.`);
  }
  for (const entry of readdirSync(droneExample)) {
    if (entry !== 'workbench' && entry !== 'tau.json' && entry !== 'example.json') {
      cpSync(join(droneExample, entry), join(projectDirectory, entry), {
        recursive: true,
      });
    }
  }
  cpSync(join(droneExample, 'workbench/views'), join(projectDirectory, '.tau/workbench/views'), { recursive: true });
  const layout = JSON.parse(readFileSync(join(droneExample, 'workbench/layout.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  writeFileSync(
    join(projectDirectory, '.tau/workbench/layout.json'),
    `${JSON.stringify({ ...layout, lanes: { chat: false, workbench: false } }, undefined, 2)}\n`,
  );
};

/**
 * Refuse a showcase chat recorded with an older model: the hero always shows the newest Opus at medium effort.
 *
 * @param projectDirectory - The hero project inside the profile's home.
 * @param catalog - The model catalog body.
 */
const assertLatestModel = (projectDirectory: string, catalog: string): void => {
  const expected = latestOpus(JSON.parse(catalog));
  const chatsDirectory = join(projectDirectory, '.tau/chats');
  const records = existsSync(chatsDirectory)
    ? readdirSync(chatsDirectory)
        .map((entry) => join(chatsDirectory, entry, 'chat.json'))
        .filter((file) => existsSync(file))
        .map((file) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)
    : [];
  const chat = records.find((record) => record['name'] === chatName);
  const execution = chat?.['activeExecution'] as { model?: unknown; effort?: unknown } | undefined;
  if (execution?.model !== expected.id || execution.effort !== heroEffort) {
    throw new UsageError(
      `The "${chatName}" chat was recorded with ${String(execution?.model)} at ${String(execution?.effort)}; ` +
        `rerun scripts/src/readme-hero-chat.ts so it shows ${expected.id} at ${heroEffort}.`,
    );
  }
};

/**
 * Clear a saved maximized or full-screen window: the app restores it after launch, over the capture's window size.
 *
 * @param profile - The Electron userData directory.
 */
const resetWindowState = (profile: string): void => {
  const file = join(profile, 'window-state.json');
  if (existsSync(file)) {
    const state = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, `${JSON.stringify({ ...state, maximized: false, fullScreen: false }, undefined, 2)}\n`);
  }
};

/**
 * Parse a URL flag before anything launches.
 *
 * @returns The parsed URL.
 */
const parseUrlFlag = (flag: string, value: string): URL => {
  try {
    return new URL(value);
  } catch {
    throw new UsageError(`--${flag} must be an absolute URL, got "${value}".`);
  }
};

/** Switch the app theme in place: native chrome plus the app's client-facts record, never a reload. */
const setTheme = async (app: ElectronApplication, page: Page, theme: Theme): Promise<void> => {
  await app.evaluate(({ nativeTheme }, next) => {
    nativeTheme.themeSource = next;
  }, theme);
  // The theme is a fact in the app's client-facts record; a `storage` event is how another tab's write reaches it.
  await page.evaluate((next) => {
    const key = 'tau-client-facts';
    const record = JSON.parse(localStorage.getItem(key) ?? '{"v":1}') as Record<string, unknown>;
    localStorage.setItem(key, JSON.stringify({ ...record, theme: next }));
    globalThis.dispatchEvent(new StorageEvent('storage', { key }));
  }, theme);
  await sleep(page, 3500);
};

/**
 * Pin the lane widths and open lanes in every saved editor row before the project opens; a resize in an earlier run
 * (a maximized window, say) is saved there and would reframe the capture.
 */
/* oxlint-disable tau-lint/no-direct-indexeddb -- The capture resets its own hero profile from outside the app. */
const setLaneWidths = async (page: Page, laneWidths: Subject['laneWidths']): Promise<void> => {
  const updated = await page.evaluate(async (widths) => {
    const request = async (target: IDBRequest): Promise<unknown> =>
      new Promise((resolve, reject) => {
        target.addEventListener('success', () => {
          resolve(target.result);
        });
        target.addEventListener('error', () => {
          reject(target.error ?? new Error('IndexedDB request failed.'));
        });
      });
    let count = 0;
    for (const { name } of await indexedDB.databases()) {
      if (name === undefined) {
        continue;
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- a profile holds one or two databases.
      const database = (await request(indexedDB.open(name))) as IDBDatabase;
      if (database.objectStoreNames.contains('editor')) {
        const store = database.transaction('editor', 'readwrite').objectStore('editor');
        // oxlint-disable-next-line eslint/no-await-in-loop -- see above.
        const rows = (await request(store.getAll())) as Array<{
          panelState?: { desktopLayout?: Record<string, unknown> };
        }>;
        for (const row of rows) {
          const panelState = row.panelState ?? {};
          store.put({
            ...row,
            panelState: {
              ...panelState,
              desktopLayout: { ...panelState.desktopLayout, ...widths },
            },
          });
          count += 1;
        }
      }
      database.close();
    }
    return count;
  }, laneWidths);
  console.log(`→ lane widths set in ${updated} editor row(s)`);
};
/* oxlint-enable tau-lint/no-direct-indexeddb -- End of the hero profile reset. */

/** Open the project's chat from the sidebar, expanding the sidebar and the project row when needed. */
const openProject = async (page: Page, { projectName, projectSlug }: Subject): Promise<void> => {
  await page.keyboard.press('Escape');
  // The toggle names its project exactly ("Wren 85 Micro Drone" is not "Wren 85 Micro Drone (fork)") and controls
  // that project's chat list, so the chat link is looked up there: every project has an "Initial design" chat.
  const toggle = page
    .getByRole('button', { name: `Expand ${projectName}`, exact: true })
    .or(page.getByRole('button', { name: `Collapse ${projectName}`, exact: true }));
  if (!(await toggle.isVisible())) {
    await page.locator('[data-sidebar="trigger"]').first().click();
    await sleep(page, 800);
  }
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
    await sleep(page, 800);
  }
  const chatList = page.locator(`[id="${String(await toggle.getAttribute('aria-controls'))}"]`);
  const chatLink = chatList.getByRole('link', { name: chatName, exact: true });
  // The URL still proves which project opened.
  await chatLink.first().click({ noWaitAfter: true });
  await page.waitForURL(new RegExp(`/w/[^/]+/${projectSlug}(?:[/?]|$)`, 'u'), {
    timeout: 60_000,
  });
  await sleep(page, 25_000);
  await page.keyboard.press('Escape');
  if (/[?&]settings=/u.test(page.url())) {
    throw new UsageError(`A settings dialog is open: ${page.url()}`);
  }
};

/** Collapse the sidebar when the chat link still shows in it. */
const collapseSidebar = async (page: Page): Promise<void> => {
  if (await page.getByRole('link', { name: chatName, exact: true }).first().isVisible()) {
    await page
      .getByRole('button', { name: /toggle sidebar/iu })
      .first()
      .click();
    await sleep(page, 1500);
  }
};

/** Pose the driver joint, show its followers and collapse the sidebar. */
const stageMotion = async (page: Page): Promise<void> => {
  const angle = page.getByRole('spinbutton', { name: sunJoint });
  await angle.fill(sunAngle);
  await angle.press('Enter');
  await sleep(page, 2500);
  if (!(await page.getByText('Planet 1', { exact: true }).isVisible())) {
    await page.getByText('Followers', { exact: true }).first().click();
    await sleep(page, 1200);
  }
  await collapseSidebar(page);
};

/**
 * Wait for the drone's four views to draw (the board GLB and the assembly's parts load last), then collapse the
 * sidebar.
 */
const stageDrone = async (page: Page): Promise<void> => {
  // A view tab shows its file, not the view's name; the PCB view's kernel-view picker names it.
  await page.getByText('PCB', { exact: true }).first().waitFor({ timeout: 60_000 });
  await sleep(page, 20_000);
  await collapseSidebar(page);
};

const subjects = {
  gear: {
    projectName: 'Planetary Gear System',
    projectSlug: 'planetary-gear-system',
    asset: 'tau-desktop',
    laneWidths: { chatWidth: 360, workbenchWidth: 420, chatOpen: true, workbenchOpen: true },
    prepare: (projectDirectory, catalog) => {
      assertLatestModel(projectDirectory, catalog);
      writeGearWorkbenchLayout(projectDirectory);
    },
    zoomIn: true,
    stage: stageMotion,
  },
  drone: {
    projectName: 'Wren 85 Micro Drone',
    projectSlug: 'wren-85-micro-drone',
    asset: 'tau-desktop-wren-85',
    laneWidths: { chatWidth: 360, workbenchWidth: 340, chatOpen: false, workbenchOpen: false },
    prepare: syncDroneProject,
    zoomIn: false,
    stage: stageDrone,
  },
} satisfies Record<string, Subject>;

/** Set Axes off in the viewer menu and verify it, then fit every 3D view. */
const stageViewer = async (page: Page, zoomIn: boolean): Promise<void> => {
  const openMenu = async (): Promise<void> => {
    if (!(await page.getByRole('menuitem').filter({ hasText: 'Axes' }).first().isVisible())) {
      await page.getByRole('button', { name: 'Viewer settings' }).first().focus();
      await page.keyboard.press('Enter');
      await sleep(page, 900);
    }
  };
  const switchState = async (label: string): Promise<string | undefined> =>
    page
      .getByRole('menuitem')
      .filter({ has: page.getByText(label, { exact: true }) })
      .first()
      .locator('[data-state="checked"], [data-state="unchecked"]')
      .first()
      .evaluate((element: HTMLElement) => element.dataset['state']);
  const ensure = async (label: string, wanted: 'checked' | 'unchecked'): Promise<void> => {
    await openMenu();
    if ((await switchState(label)) !== wanted) {
      await page.getByText(label, { exact: true }).last().click();
      await sleep(page, 1500);
      await openMenu();
    }
    if ((await switchState(label)) !== wanted) {
      throw new UsageError(`Viewer setting "${label}" did not become ${wanted}.`);
    }
  };
  // Ambient occlusion is always on, so Axes is the only display flag to set.
  await ensure('Axes', 'unchecked');
  await page.keyboard.press('Escape');
  await sleep(page, 800);
  const fitViews = await page.getByRole('button', { name: 'Fit view' }).all();
  for (const fitView of fitViews) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one view at a time.
    await fitView.click();
  }
  await sleep(page, 3000);
  const box = zoomIn ? await fitViews[0]?.boundingBox() : undefined;
  if (box !== undefined && box !== null) {
    await page.mouse.move(box.x + box.width / 2, 540);
    await page.mouse.wheel(0, -50);
    await sleep(page, 2000);
  }
  // Park the pointer on the empty tab strip: over the model it holds a hover tooltip, over the chat message actions.
  await page.mouse.move(770, 18);
  await sleep(page, 1000);
};

/**
 * Screenshot the app window as macOS draws it, shadow included.
 *
 * @returns The PNG path.
 */
const captureWindow = async (
  { app, page }: { app: ElectronApplication; page: Page },
  theme: Theme,
  asset: string,
): Promise<string> => {
  await setTheme(app, page, theme);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
  const sourceId = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const [appWindow] = BrowserWindow.getAllWindows();
    if (appWindow === undefined) {
      throw new Error('No app window.');
    }
    electronApp.focus({ steal: true });
    appWindow.moveTop();
    appWindow.focus();
    return appWindow.getMediaSourceId();
  });
  await sleep(page, 1200);
  const windowNumber = sourceId.split(':')[1] ?? '';
  if (!/^\d+$/u.test(windowNumber)) {
    throw new UsageError(`Unexpected window source id "${sourceId}".`);
  }
  const file = join(outputDirectory, `${asset}-${theme}.png`);
  execFileSync('/usr/sbin/screencapture', ['-x', `-l${windowNumber}`, file]);
  // ponytail: a size floor catches the content-less frame macOS returns without Screen Recording permission.
  if (!existsSync(file) || statSync(file).size < minimumCaptureBytes) {
    throw new MissingDependencyError(
      `${file} is missing or empty; grant Screen Recording to this terminal in System Settings, then rerun.`,
    );
  }
  return file;
};

const main = async (): Promise<void> => {
  if (values.profile === undefined) {
    throw new UsageError('Pass --profile <Electron userData directory that holds the hero project>.');
  }
  if (process.platform !== 'darwin') {
    throw new MissingDependencyError('The capture uses macOS screencapture.');
  }
  const subjectName = values.subject;
  if (subjectName !== 'gear' && subjectName !== 'drone') {
    throw new UsageError(`--subject must be gear or drone, got "${subjectName}".`);
  }
  const subject: Subject = subjects[subjectName];
  const { projectSlug } = subject;
  const profile = resolve(values.profile);
  const projectDirectory = join(profile, 'home', projectSlug);
  if (!existsSync(join(projectDirectory, 'tau.json'))) {
    throw new UsageError(`No ${projectSlug} project in ${profile}/home; follow the setup steps in this file's header.`);
  }
  const rendererUrl = values['renderer-url'];
  const apiUrl = values['api-url'];
  const { origin } = parseUrlFlag('renderer-url', rendererUrl);
  parseUrlFlag('api-url', apiUrl);
  const catalog = await fetchCatalog(apiUrl);
  subject.prepare(projectDirectory, catalog);
  resetWindowState(profile);
  mkdirSync(outputDirectory, { recursive: true });

  // The `electron` package's main export is the path of its binary.
  const electronPath: unknown = createRequire(join(desktopDirectory, 'package.json'))('electron');
  if (typeof electronPath !== 'string') {
    throw new MissingDependencyError('Electron is not installed; run pnpm install.');
  }
  // Any TAU_DEBUG value, `false` included, turns on the viewer's FPS readout in a dev renderer; the hero has none.
  const environment = Object.fromEntries(
    Object.entries({
      ...readUiEnvironment(),
      ...process.env,
      /* eslint-disable @typescript-eslint/naming-convention -- Environment names are SCREAMING_SNAKE. */
      TAU_API_URL: apiUrl,
      ELECTRON_RENDERER_URL: rendererUrl,
      /* eslint-enable @typescript-eslint/naming-convention -- End of the environment names. */
    }).filter(([name]) => name !== 'TAU_DEBUG'),
  );
  const app = await electron.launch({
    executablePath: electronPath,
    args: [desktopDirectory, `--user-data-dir=${profile}`],
    cwd: desktopDirectory,
    env: environment,
    timeout: 120_000,
  });
  try {
    await app.context().route('**/v1/models', async (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: catalog,
        headers: {
          'access-control-allow-origin': origin,
          'access-control-allow-credentials': 'true',
        },
      }),
    );
    const page = await app.firstWindow({ timeout: 120_000 });
    await page.waitForLoadState('domcontentloaded');
    await app.evaluate(
      ({ BrowserWindow }, size) => {
        const [appWindow] = BrowserWindow.getAllWindows();
        // A pointer or trackpad over the window would orbit the camera or seek the clip; Playwright's input still lands.
        appWindow?.setIgnoreMouseEvents(true);
        appWindow?.setFullScreen(false);
        appWindow?.unmaximize();
        appWindow?.setContentSize(size.width, size.height);
        appWindow?.center();
      },
      { width: windowWidth, height: windowHeight },
    );
    await sleep(page, 6000);
    await setLaneWidths(page, subject.laneWidths);
    console.log('→ opening the project');
    await openProject(page, subject);
    await subject.stage(page);
    await stageViewer(page, subject.zoomIn);
    for (const theme of themes) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one window, so the themes are captured one after another.
      console.log(`✓ ${await captureWindow({ app, page }, theme, subject.asset)}`);
    }
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setIgnoreMouseEvents(false);
    });
    await setTheme(app, page, 'light');
  } finally {
    // A close failure must not hide the step that failed.
    await app.close().catch((error: unknown) => {
      console.error('closing the app failed:', error);
    });
  }

  if (values['write-assets']) {
    for (const theme of themes) {
      const target = join(repoRoot, 'docs/assets', `${subject.asset}-${theme}.webp`);
      const source = join(outputDirectory, `${subject.asset}-${theme}.png`);
      try {
        execFileSync('cwebp', ['-quiet', '-q', '90', '-alpha_q', '100', '-exact', source, '-o', target]);
      } catch (error) {
        throw new MissingDependencyError(`cwebp failed (brew install webp): ${String(error)}`);
      }
      console.log(`✓ ${target}`);
    }
  }
};

try {
  await main();
} catch (error) {
  console.error('readme-hero-capture failed:', error instanceof Error ? error.message : error);
  if (error instanceof NetworkError) {
    process.exit(2);
  }
  process.exit(error instanceof MissingDependencyError ? 3 : 1);
}
