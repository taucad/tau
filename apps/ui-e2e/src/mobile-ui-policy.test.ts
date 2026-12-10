/**
 * The Mobile UI Policy probe over every surface (blueprint A8): each manifest of `support/mobile-surfaces/` opened on
 * this branch's UI build at 320×640, 360×800, 375×812, 390×844, 768×1024 and 1024×768 with touch, and at 600×800 and
 * 1440×900 with a fine pointer, and probed (`support/mobile-probe.ts`). A `migrated` surface passes the checks of
 * Rules 1–3 at a touch viewport; a `legacy` one holds the numbers its manifest records for today, so it does not get
 * worse until its package migrates it. Every surface reports at least one control, so no check passes on an empty
 * report.
 *
 * The Button size table probe (Page Composition Policy, Rule 9, `support/button-probe.ts`) runs over the same surfaces at
 * 1440×900, 1024×768 with touch and 390×844 with touch: every Button draws the height, width, radius and glyph of its
 * `data-size` row.
 *
 * Each probe's report and a screenshot are written under `out/test-results/mobile-ui/probe/`. Needs a built UI (`nx run
 * ui:build`); run from the workspace root:
 *
 * `vitest run --config apps/ui-e2e/vitest.node.config.ts --dir apps/ui-e2e apps/ui-e2e/src/mobile-ui-policy.test.ts
 * --environment=node`
 */
// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// oxlint-disable no-restricted-imports -- The Node-only suite runs without browser aliases.
import { openState, startBuildServer } from './support/desktop-diff.ts';
import type { BuildServer } from './support/desktop-diff.ts';
import { buttonGlyphs, buttonRadiusRows, buttonSizeRows, probeButtons } from './support/button-probe.ts';
import { probeControls, probeViewports, ruleViolations, unmetExpectations } from './support/mobile-probe.ts';
import type { MobileSurface, ProbeViewport } from './support/mobile-probe.ts';
import { projectCardsSurface } from './support/mobile-surfaces/cards.ts';
import { commandPaletteSurface } from './support/mobile-surfaces/command-palette.ts';
import { composerSurface } from './support/mobile-surfaces/composer.ts';
import { dialogSurface } from './support/mobile-surfaces/dialog.ts';
import { drawerMenuSurface, drawerPickerSurface } from './support/mobile-surfaces/drawer.ts';
import { homeSurface } from './support/mobile-surfaces/home.ts';
import { panesModelSurface, panesParametersSurface } from './support/mobile-surfaces/panes.ts';
import { projectSurface } from './support/mobile-surfaces/project.ts';
import { communitySurface, newProjectSurface, notFoundSurface } from './support/mobile-surfaces/pages.ts';
import { projectsFilterSurface, projectsSurface } from './support/mobile-surfaces/projects.ts';
import { settingsSurface } from './support/mobile-surfaces/settings.ts';
import { sidebarPhoneSurface, sidebarSearchSurface, sidebarSurface } from './support/mobile-surfaces/sidebar.ts';
import { tabBarSurface } from './support/mobile-surfaces/tab-bar.ts';
import { routeSurfaces } from './support/mobile-surfaces/routes.ts';
import { viewerSurface } from './support/mobile-surfaces/viewer.ts';
// oxlint-enable no-restricted-imports

const surfaces: readonly MobileSurface[] = [
  homeSurface,
  sidebarSurface,
  sidebarPhoneSurface,
  sidebarSearchSurface,
  projectsSurface,
  projectCardsSurface,
  projectsFilterSurface,
  settingsSurface,
  commandPaletteSurface,
  composerSurface,
  projectSurface,
  panesParametersSurface,
  panesModelSurface,
  drawerMenuSurface,
  drawerPickerSurface,
  dialogSurface,
  communitySurface,
  newProjectSurface,
  notFoundSurface,
  tabBarSurface,
  viewerSurface,
  ...routeSurfaces,
];
const buildRoot = resolve(import.meta.dirname, '../../ui/build');
const outputRoot = resolve(import.meta.dirname, '../../../out/test-results/mobile-ui/probe');

/** Where an expectation applies: a phone is under 768px with touch, a desktop 1440px with a fine pointer. */
const tierOf = (viewport: ProbeViewport): 'phone' | 'desktop' | undefined => {
  if (viewport.touch && viewport.width < 768) {
    return 'phone';
  }
  return !viewport.touch && viewport.width >= 1440 ? 'desktop' : undefined;
};

const drawnAt = (surface: MobileSurface, viewport: ProbeViewport): boolean =>
  viewport.width >= (surface.widths?.min ?? 0) && viewport.width <= (surface.widths?.max ?? Number.POSITIVE_INFINITY);

describe('the Mobile UI Policy probe (A8)', () => {
  let browser: Browser | undefined;
  let server: BuildServer | undefined;

  beforeAll(async () => {
    server = await startBuildServer(buildRoot);
    browser = await chromium.launch({ executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'] });
    mkdirSync(outputRoot, { recursive: true });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  const cases = surfaces.flatMap((surface) =>
    surface.states.flatMap((state) =>
      probeViewports.filter((viewport) => drawnAt(surface, viewport)).map((viewport) => ({ surface, state, viewport })),
    ),
  );

  it.each(cases)(
    'should hold $surface.id ($state.name, $surface.status) at $viewport.width×$viewport.height, touch $viewport.touch',
    async ({ surface, state, viewport }) => {
      const context = await browser!.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1,
        hasTouch: viewport.touch,
        isMobile: viewport.touch && viewport.width < 768,
        serviceWorkers: 'block',
        colorScheme: 'light',
        reducedMotion: 'reduce',
      });
      try {
        const page = await context.newPage();
        await openState(page, server!.origin, { surface, state });
        const selectors = surface.expectations.map((expectation) => expectation.selector);
        const report = await page.evaluate(probeControls, {
          scope: surface.scope,
          selectors,
          exclude: surface.probeExclude,
        });
        const stem = `${surface.id}-${state.name}-${viewport.width}x${viewport.height}${viewport.touch ? '-touch' : ''}`;
        writeFileSync(join(outputRoot, `${stem}.json`), JSON.stringify(report, undefined, 2));
        writeFileSync(join(outputRoot, `${stem}.png`), await page.screenshot({ animations: 'disabled' }));

        expect(report.controls.length, 'controls probed').toBeGreaterThan(0);
        const tier = tierOf(viewport);
        if (tier !== undefined) {
          expect(unmetExpectations(report, surface.expectations, tier)).toEqual([]);
        }
        if (surface.status === 'migrated' && viewport.touch) {
          const sizes = surface.phoneOnlySizes !== true || viewport.width < 768;
          expect(ruleViolations(report, { sizes })).toEqual([]);
        }
      } finally {
        await context.close();
      }
    },
    180_000,
  );
});

/** The viewports of the Button size table probe: desktop, a touch tablet and a phone. */
const buttonViewports = probeViewports.filter(
  (viewport) =>
    (viewport.width === 1440 && !viewport.touch) ||
    (viewport.width === 1024 && viewport.touch) ||
    (viewport.width === 390 && viewport.touch),
);

describe('the Button size table probe (Page Composition Policy, Rule 9)', () => {
  let browser: Browser | undefined;
  let server: BuildServer | undefined;

  beforeAll(async () => {
    server = await startBuildServer(buildRoot);
    browser = await chromium.launch({ executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'] });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  const cases = surfaces.flatMap((surface) =>
    buttonViewports
      .filter((viewport) => drawnAt(surface, viewport))
      .map((viewport) => ({ surface, state: surface.states[0]!, viewport })),
  );

  it.each(cases)(
    'should draw every Button of $surface.id at its size row at $viewport.width×$viewport.height, touch $viewport.touch',
    async ({ surface, state, viewport }) => {
      const context = await browser!.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1,
        hasTouch: viewport.touch,
        isMobile: viewport.touch && viewport.width < 768,
        serviceWorkers: 'block',
        colorScheme: 'light',
        reducedMotion: 'reduce',
      });
      try {
        const page = await context.newPage();
        await openState(page, server!.origin, { surface, state });
        const report = await page.evaluate(probeButtons, {
          scope: surface.scope,
          rows: buttonSizeRows,
          radii: buttonRadiusRows,
          glyphs: [...buttonGlyphs],
        });
        expect(report.mismatches).toEqual([]);
      } finally {
        await context.close();
      }
    },
    180_000,
  );
});
