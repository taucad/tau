/**
 * The desktop pixel diff (Mobile UI Policy Rule 10; blueprint A8): every surface state of `support/mobile-surfaces/`
 * shot in the merge base's UI build and in this branch's at 1440×900 and 1024×768 under a fine pointer, at rest, with
 * each swept control hovered and with each focused from the keyboard. Outside the regions a manifest names in
 * `intendedDesktopChanges` (a moved region compared after its `shift`), no pixel may differ.
 *
 * It needs two builds: this branch's `apps/ui/build` (`nx run ui:build`) and the merge base's, built the same way in
 * another checkout, named by `TAU_E2E_BASE_UI_BUILD`. Both are built with the self-host env fixture of `test:e2e`
 * (`TAU_CLOUD_ENABLED=false` and the local `TAU_*_URL`s). Run from the workspace root:
 *
 * `TAU_E2E_BASE_UI_BUILD=<base>/apps/ui/build vitest run --config apps/ui-e2e/vitest.node.config.ts --dir apps/ui-e2e
 * apps/ui-e2e/src/desktop-pixel-diff.test.ts --environment=node`
 *
 * The shots of every differing state and a JSON report are written under `out/test-results/mobile-ui/desktop-diff/`.
 * `TAU_E2E_CHROMIUM_EXECUTABLE` points at a Chromium other than Playwright's pinned revision.
 */
// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// oxlint-disable no-restricted-imports -- The Node-only suite runs without browser aliases.
import {
  compareShots,
  nextFrames,
  openState,
  regionsOf,
  startBuildServer,
  markSweep,
  sweepExemptBoxes,
  sweptControl,
} from './support/desktop-diff.ts';
import type { BuildServer, DiffRegion, ShotDiff, ShotPair } from './support/desktop-diff.ts';
import type { IntendedDesktopChange, MobileSurface, SurfaceState } from './support/mobile-probe.ts';
import { withButtonRadiusChanges } from './support/mobile-surfaces/button-radius.ts';
import { withFieldScaleChanges } from './support/mobile-surfaces/field-scale.ts';
import { projectCardsSurface } from './support/mobile-surfaces/cards.ts';
import { commandPaletteSurface } from './support/mobile-surfaces/command-palette.ts';
import { composerSurface } from './support/mobile-surfaces/composer.ts';
import { dialogSurface } from './support/mobile-surfaces/dialog.ts';
import { withCloseGlyphChanges } from './support/mobile-surfaces/glyphs.ts';
import { homeSurface, withHomeDesktopChanges } from './support/mobile-surfaces/home.ts';
import {
  openTriggersHomeSurface,
  openTriggersPanesSurface,
  openTriggersProjectSurface,
  openTriggersSettingsSurface,
} from './support/mobile-surfaces/open-triggers.ts';
import { projectSurface } from './support/mobile-surfaces/project.ts';
import { communitySurface, newProjectSurface, notFoundSurface } from './support/mobile-surfaces/pages.ts';
import { projectsSurface } from './support/mobile-surfaces/projects.ts';
import { settingsSurface } from './support/mobile-surfaces/settings.ts';
import { sidebarSurface, withSidebarDesktopChanges } from './support/mobile-surfaces/sidebar.ts';
import { routeSurfaces } from './support/mobile-surfaces/routes.ts';
import { viewerSurface } from './support/mobile-surfaces/viewer.ts';
// oxlint-enable no-restricted-imports

const surfaces: readonly MobileSurface[] = [
  homeSurface,
  sidebarSurface,
  projectsSurface,
  projectCardsSurface,
  settingsSurface,
  commandPaletteSurface,
  composerSurface,
  projectSurface,
  openTriggersHomeSurface,
  openTriggersProjectSurface,
  openTriggersPanesSurface,
  openTriggersSettingsSurface,
  dialogSurface,
  communitySurface,
  newProjectSurface,
  notFoundSurface,
  viewerSurface,
  ...routeSurfaces,
].map((surface) =>
  withFieldScaleChanges(
    withButtonRadiusChanges(withCloseGlyphChanges(withHomeDesktopChanges(withSidebarDesktopChanges(surface)))),
  ),
);
const viewports = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
] as const;
/* `TAU_E2E_BRANCH_UI_BUILD` names another build in place of this branch's, such as the base again to prove the diff is
   deterministic (every row 0). */
const branchBuild = resolve(process.env['TAU_E2E_BRANCH_UI_BUILD'] ?? resolve(import.meta.dirname, '../../ui/build'));
const outputRoot = resolve(import.meta.dirname, '../../../out/test-results/mobile-ui/desktop-diff');

type Viewport = (typeof viewports)[number];
type Pair = Readonly<{ base: Page; branch: Page; close: () => Promise<void> }>;
type Row = Readonly<
  {
    surface: string;
    state: string;
    viewport: string;
    shot: string;
    retried: number;
    /** Per intended change, the pixels that differ only because its regions are exempt. */
    byChange?: Readonly<Record<string, number>>;
  } & ShotDiff
>;
/** An exempt region and the intended change it belongs to. */
type ChangeRegion = DiffRegion & Readonly<{ id: string }>;
/** A region the diff exempts or shifts, with its change when it has one. */
type TaggedRegion = DiffRegion & Readonly<{ id?: string }>;

describe('the desktop pixel diff against the merge base (Rule 10)', () => {
  let browser: Browser | undefined;
  let base: BuildServer | undefined;
  let branch: BuildServer | undefined;
  let decoder: Page | undefined;
  const rows: Row[] = [];

  beforeAll(async () => {
    const baseBuild = process.env['TAU_E2E_BASE_UI_BUILD'];
    if (baseBuild === undefined || baseBuild === '') {
      throw new Error("TAU_E2E_BASE_UI_BUILD must name the merge base's built apps/ui/build (see this file's header).");
    }
    mkdirSync(outputRoot, { recursive: true });
    /* One at a time, so a server that started is assigned before the next can fail, and afterAll closes it. */
    base = await startBuildServer(resolve(baseBuild));
    branch = await startBuildServer(branchBuild);
    browser = await chromium.launch({
      executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'],
      /* A repaint of part of a tile rasterizes a rounded corner's anti-aliasing a level or two off a whole-tile
         raster, so two pages of one build could differ by where each last repainted. Every stage runs, whole, before
         a shot is drawn. */
      args: [
        '--disable-partial-raster',
        '--disable-skia-runtime-opts',
        '--disable-threaded-animation',
        '--disable-threaded-scrolling',
        '--disable-checker-imaging',
        '--run-all-compositor-stages-before-draw',
        '--force-color-profile=srgb',
      ],
    });
    decoder = await browser.newPage();
  }, 120_000);

  afterAll(async () => {
    /* Each release in its own `finally`, so a report that fails to write still closes the browser and the servers. */
    try {
      writeFileSync(join(outputRoot, 'report.json'), JSON.stringify(rows, undefined, 2));
    } finally {
      try {
        await browser?.close();
      } finally {
        await Promise.all([base?.close(), branch?.close()]);
      }
    }
  });

  const newContext = async (viewport: Viewport): Promise<BrowserContext> =>
    browser!.newContext({
      viewport,
      deviceScaleFactor: 1,
      hasTouch: false,
      serviceWorkers: 'block',
      colorScheme: 'light',
      reducedMotion: 'reduce',
    });

  /** The state open in both builds, each in a fresh context. */
  const openPair = async (surface: MobileSurface, state: SurfaceState, viewport: Viewport): Promise<Pair> => {
    const contexts = await Promise.all([newContext(viewport), newContext(viewport)]);
    const [basePage, branchPage] = await Promise.all(contexts.map(async (context) => context.newPage()));
    /* One build at a time, so neither page's timing depends on the other's load. */
    await openState(basePage!, base!.origin, { surface, state });
    await openState(branchPage!, branch!.origin, { surface, state });
    return {
      base: basePage!,
      branch: branchPage!,
      close: async () => {
        await Promise.all(contexts.map(async (context) => context.close()));
      },
    };
  };

  /**
   * An intended change is exempt wherever it is drawn in either build: a control or popover the branch moves or
   * resizes leaves its old place in the base as part of the same change. A shifted region is the branch's alone, as it
   * is compared after its shift.
   */
  const exemptRegions = async (pair: Pair, changes: readonly IntendedDesktopChange[]): Promise<ChangeRegion[]> => {
    const regions: ChangeRegion[] = [];
    for (const change of changes) {
      // oxlint-disable-next-line no-await-in-loop -- one change at a time, in both builds.
      const [inBranch, inBase] = await Promise.all([
        regionsOf(pair.branch, [change]),
        change.shift === undefined ? regionsOf(pair.base, [change]) : [],
      ]);
      regions.push(...[...inBranch, ...inBase].map((region) => ({ ...region, id: change.id })));
    }
    return regions;
  };

  /**
   * How many pixels each intended change exempts in one pair of shots: the shot compared without that change's
   * regions, less the shot compared with all of them. Skipped when the shots differ nowhere, exempt or not.
   */
  const attribute = async (
    shots: ShotPair,
    regions: readonly TaggedRegion[],
    differing: number,
  ): Promise<Record<string, number> | undefined> => {
    const ids = [
      ...new Set(
        regions.flatMap((region) => (region.shift === undefined && region.id !== undefined ? [region.id] : [])),
      ),
    ];
    if (ids.length === 0) {
      return undefined;
    }
    const unexempt = await compareShots(decoder!, shots, []);
    if (unexempt.differing === differing) {
      return undefined;
    }
    const byChange: Record<string, number> = {};
    for (const id of ids) {
      // oxlint-disable-next-line no-await-in-loop -- one change at a time.
      const without = await compareShots(
        decoder!,
        shots,
        regions.filter((region) => region.id !== id),
      );
      if (without.differing > differing) {
        byChange[id] = without.differing - differing;
      }
    }
    return byChange;
  };

  /**
   * Shoots both pages, compares them and records the row; the shots are kept when they differ. A state that differs is
   * shot again, up to twice, after two more frames (the pointer and focus stay where they are), and the row records
   * how many re-shots it took, so a repaint that had not landed is told from a real change.
   */
  const compare = async (
    pair: Pair,
    regions: readonly TaggedRegion[],
    key: Omit<Row, keyof ShotDiff | 'retried'>,
  ): Promise<ShotDiff> => {
    let retried = 0;
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- a re-shot waits for the frames the last shot missed.
      await Promise.all([nextFrames(pair.base), nextFrames(pair.branch)]);
      // oxlint-disable-next-line no-await-in-loop -- one pair of shots at a time.
      const [before, after] = await Promise.all(
        [pair.base, pair.branch].map(
          async (page) => new Uint8Array(await page.screenshot({ animations: 'disabled', caret: 'hide' })),
        ),
      );
      // oxlint-disable-next-line no-await-in-loop -- one pair of shots at a time.
      const diff = await compareShots(decoder!, { before: before!, after: after! }, regions);
      if (diff.differing === 0 || retried === 2) {
        // oxlint-disable-next-line no-await-in-loop -- once, as the loop returns.
        const byChange = await attribute({ before: before!, after: after! }, regions, diff.differing);
        rows.push({ ...key, ...diff, retried, ...(byChange === undefined ? {} : { byChange }) });
        if (diff.differing > 0) {
          const stem = `${key.surface}-${key.state}-${key.viewport}-${key.shot}`.replaceAll(/[^\w.-]+/gu, '-');
          writeFileSync(join(outputRoot, `${stem}.base.png`), before!);
          writeFileSync(join(outputRoot, `${stem}.branch.png`), after!);
        }
        return diff;
      }
      retried += 1;
    }
  };

  describe.each(viewports)('at $width×$height', (viewport) => {
    /* A surface is shot only at the widths its manifest describes, as the phone probe reads them. */
    const cases = surfaces
      .filter(
        (surface) =>
          viewport.width >= (surface.widths?.min ?? 0) &&
          viewport.width <= (surface.widths?.max ?? Number.POSITIVE_INFINITY),
      )
      .flatMap((surface) => surface.states.map((state) => ({ surface, state })));

    it.each(cases)(
      'should draw $surface.id ($state.name) as the merge base does, at rest, hovered and focused',
      async ({ surface, state }) => {
        const pair = await openPair(surface, state, viewport);
        try {
          const label = `${viewport.width}x${viewport.height}`;
          const key = { surface: surface.id, state: state.name, viewport: label };
          const regions = await exemptRegions(pair, surface.intendedDesktopChanges);

          const rest = await compare(pair, regions, { ...key, shot: 'rest' });
          expect(rest.compared, 'the rest shot compared no pixels').toBeGreaterThan(0);
          expect(rest.differing, `rest: ${JSON.stringify(rest.bounds)}`).toBe(0);

          const exempt = await sweepExemptBoxes(pair.branch, surface);
          const count = await markSweep(pair.branch, surface, exempt);
          expect(await markSweep(pair.base, surface, exempt), 'both builds draw the same controls').toBe(count);
          expect(count, `${surface.id} swept controls`).toBeGreaterThanOrEqual(surface.sweep.minSweep);

          const differing: string[] = [];
          for (let index = 0; index < count; index += 1) {
            // oxlint-disable-next-line no-await-in-loop -- one control at a time, in both builds.
            const present = await Promise.all(
              [pair.base, pair.branch].map(async (page) => sweptControl(page, index).count()),
            );
            if (present[0] !== present[1]) {
              differing.push(`control ${index}: ${present[0]} in the base, ${present[1]} in the branch`);
            }
            if (present[0] === 0 || present[1] === 0) {
              /* A virtualized list dropped it in a build once an earlier hover scrolled the list. */
              continue;
            }
            for (const shot of ['hover', 'focus'] as const) {
              // oxlint-disable-next-line no-await-in-loop -- one control and one state at a time, in both builds.
              await Promise.all(
                [pair.base, pair.branch].map(async (page) => {
                  const control = sweptControl(page, index);
                  if (shot === 'hover') {
                    await control.hover({ force: true });
                  } else {
                    await control.page().mouse.move(1, viewport.height - 1);
                    await control.focus();
                  }
                }),
              );
              /* Resolved again as shot: a trigger that opens its surface on hover (the Workbench lane's tab list)
                 is an open trigger now, and its intended change is exempt like any other. */
              // oxlint-disable-next-line no-await-in-loop -- one control and one state at a time, in both builds.
              const shotRegions = await exemptRegions(pair, surface.intendedDesktopChanges);
              // oxlint-disable-next-line no-await-in-loop -- one control and one state at a time, in both builds.
              const diff = await compare(pair, shotRegions, { ...key, shot: `${shot}-${index}` });
              if (diff.differing > 0) {
                differing.push(`${shot} ${index}: ${diff.differing} px in ${JSON.stringify(diff.bounds)}`);
              }
            }
          }
          expect(differing).toEqual([]);
        } finally {
          await pair.close();
        }
      },
      600_000,
    );
  });

  it('should compare a modal dialog over a background change, and exempt the background it leaves visible', async () => {
    const context = await newContext(viewports[0]);
    try {
      const [basePage, branchPage] = await Promise.all([context.newPage(), context.newPage()]);
      /* A background change behind a modal (aria-hidden), and a dialog whose top bar is drawn over it, its rounded
         corners showing the background. */
      const html = (background: string, bar: string): string => `<body style="margin:0">
        <main aria-hidden="true"><div data-change style="position:absolute;left:0;top:0;width:600px;height:400px;background:${background}"></div></main>
        <div role="dialog" style="position:absolute;left:100px;top:100px;width:300px;height:200px;border-radius:12px;overflow:hidden;background:#fff">
          <div style="height:20px;background:${bar}"></div>
        </div></body>`;
      const change: IntendedDesktopChange = { id: 'D0', selector: '[data-change]' };
      const shoot = async (page: Page): Promise<Uint8Array<ArrayBuffer>> =>
        new Uint8Array(await page.screenshot({ animations: 'disabled', caret: 'hide' }));
      const diffWith = async (branchBackground: string, branchBar: string): Promise<ShotDiff> => {
        await basePage.setContent(html('#ddd', '#888'));
        await branchPage.setContent(html(branchBackground, branchBar));
        const regions = [...(await regionsOf(branchPage, [change])), ...(await regionsOf(basePage, [change]))];
        const [before, after] = await Promise.all([shoot(basePage), shoot(branchPage)]);
        return compareShots(decoder!, { before, after }, regions);
      };

      /* The background's change is exempt where it shows, its pixels in the dialog's corners included. */
      const backgroundOnly = await diffWith('#c00', '#888');
      expect(backgroundOnly.differing).toBe(0);
      /* The dialog's bar over the change is compared to its edges: all but the two 12px corner squares. */
      const barToo = await diffWith('#c00', '#00c');
      expect(barToo.differing).toBe((300 - 2 * 12) * 12 + 300 * (20 - 12));
    } finally {
      await context.close();
    }
  }, 120_000);

  it('should fail a sabotaged Recents row: a tint or an opacity change on one row', async () => {
    const state = sidebarSurface.states[0]!;
    const pair = await openPair(sidebarSurface, state, viewports[0]);
    try {
      const row = '[data-slot="sidebar"] [data-sidebar="menu-item"]:has(a[href*="chat-attachments-e2e"])';
      expect(await pair.branch.locator(row).count(), 'a Recents row to sabotage').toBeGreaterThan(0);
      const key = { surface: 'sidebar', state: 'sabotaged', viewport: '1440x900' };
      await pair.branch.addStyleTag({ content: `${row} { opacity: 0.6 !important; }` });
      const faded = await compare(pair, [], { ...key, shot: 'opacity' });
      expect(faded.differing).toBeGreaterThan(0);

      /* Even when the row is declared as moved, its content is compared, so a moved and faded row still fails. */
      const shifted = await regionsOf(pair.branch, [{ id: 'D3', selector: row, shift: { dx: 0, dy: 0 } }]);
      const moved = await compare(pair, shifted, { ...key, shot: 'opacity-shifted' });
      expect(moved.differing).toBeGreaterThan(0);
    } finally {
      await pair.close();
    }
  }, 300_000);
});
