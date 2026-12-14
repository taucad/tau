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
 * The Rule 14 check (one thing at a time: no tabs, no splits) runs inside the same pass at each phone viewport, over the
 * whole page, and on its own over the project a desktop arranged (`support/mobile-surfaces/arrangement.ts`). A
 * surface that still draws a tab, a split or a section stack lists what it draws in `pendingOneThing` with the change
 * that removes it: at 390×844 its violations must equal that list exactly, so a fix fails here until its entry goes,
 * and at the other phone widths they must stay within it. The source half is `apps/ui/app/no-tabs.policy.node.test.ts`.
 *
 * The device boundary probe (Rule 10) opens the same arranged project with touch at 844×390, 932×430 and 667×375 (a
 * phone held sideways: the phone shell, one thing at a time) and at 1024×768, 768×1024 and 744×1133 (a touch tablet:
 * the compact desktop with its docks), and holds the component tree and the CSS to the same answer. The source half is
 * `apps/ui/app/phone-viewport.policy.node.test.ts`.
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
import type { MobileSurface, ProbeViewport, SurfaceState } from './support/mobile-probe.ts';
import { projectCardsSurface } from './support/mobile-surfaces/cards.ts';
import { commandPaletteSurface } from './support/mobile-surfaces/command-palette.ts';
import { composerSurface } from './support/mobile-surfaces/composer.ts';
import { dialogSurface } from './support/mobile-surfaces/dialog.ts';
import { drawerMenuSurface, drawerPickerSurface } from './support/mobile-surfaces/drawer.ts';
import { homeSurface } from './support/mobile-surfaces/home.ts';
import { panesModelSurface, panesParametersSurface } from './support/mobile-surfaces/panes.ts';
import { projectSurface } from './support/mobile-surfaces/project.ts';
import { communitySurface, newProjectSurface, notFoundSurface } from './support/mobile-surfaces/pages.ts';
import { desktopArrangementSurface } from './support/mobile-surfaces/arrangement.ts';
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

/** What Rule 14 forbids under `md`, one kind per check of its **Check**. */
type OneThingViolation = 'tab' | 'tab-strip' | 'pane-header' | 'groups' | 'sash' | 'segmented' | 'layout-written';

/**
 * The Rule 14 check, run in the page: every element that draws a tab, a strip, a section header, a second dock group,
 * an enabled sash or an oversized segmented group, by kind, each with what it is for the report.
 */
const probeOneThing = (): Array<{ kind: OneThingViolation; what: string }> => {
  const found: Array<{ kind: OneThingViolation; what: string }> = [];
  const hasBox = (element: Element): boolean => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && element.checkVisibility({ visibilityProperty: true });
  };
  const nameOf = (element: Element): string =>
    (element.getAttribute('aria-label') ?? element.textContent).trim().slice(0, 40);
  const drawn = (selector: string, kind: OneThingViolation): void => {
    for (const element of document.querySelectorAll(selector)) {
      if (hasBox(element)) {
        found.push({ kind, what: nameOf(element) });
      }
    }
  };
  const docks = (): void => {
    for (const dock of document.querySelectorAll('.dv-dockview')) {
      const groups = [...dock.querySelectorAll('.dv-groupview')].filter(
        (group) => group.closest('.dv-dockview') === dock && hasBox(group),
      );
      if (hasBox(dock) && groups.length !== 1) {
        found.push({ kind: 'groups', what: `${String(groups.length)} groups` });
      }
    }
  };
  const sashes = (): void => {
    for (const sash of document.querySelectorAll('.sash, .dv-sash, [data-slot="resizable-handle"]')) {
      const disabled = sash.matches('.sash-disabled, .dv-disabled, [aria-disabled="true"]');
      if (!disabled && getComputedStyle(sash).pointerEvents !== 'none' && hasBox(sash)) {
        found.push({ kind: 'sash', what: sash.getAttribute('aria-label') ?? 'sash' });
      }
    }
  };
  /* A segmented control (`ToggleGroup`): at most five options, no wider than its row and no row scrolling it. */
  const segmented = (): void => {
    for (const group of document.querySelectorAll('[data-slot="toggle-group"]')) {
      const count = [...group.querySelectorAll('[data-slot="toggle-group-item"]')].filter((item) =>
        hasBox(item),
      ).length;
      const row = group.parentElement ?? group;
      const rowScrolls = row.scrollWidth > row.clientWidth + 1 && getComputedStyle(row).overflowX !== 'visible';
      const wider = group.getBoundingClientRect().width > row.getBoundingClientRect().width + 1;
      if (hasBox(group) && (count > 5 || group.scrollWidth > group.clientWidth + 1 || wider || rowScrolls)) {
        found.push({ kind: 'segmented', what: `${nameOf(group)} (${String(count)} options)` });
      }
    }
  };
  drawn('[role="tab"], [role="tablist"]', 'tab');
  drawn('.dv-tabs-and-actions-container', 'tab-strip');
  drawn('.dv-pane-header', 'pane-header');
  docks();
  sashes();
  segmented();
  return found;
};

/**
 * Surfaces that still draw what Rule 14 forbids, by `<surface id>/<state>`: each kind with the change that removes it.
 * At 390×844 a surface's violation kinds equal its entry's exactly, so the change that fixes one fails here until it
 * deletes its kind; at the other phone widths they stay within it.
 */
const pendingOneThing: Readonly<Record<string, Readonly<Partial<Record<OneThingViolation, string>>>>> = {};

/** The violation kinds a probe found, sorted and unique. */
const kindsOf = (found: ReadonlyArray<{ kind: OneThingViolation }>): OneThingViolation[] =>
  [...new Set(found.map(({ kind }) => kind))].toSorted();

/** Holds one phone probe to Rule 14: exact at 390 px, within the pending entry elsewhere. */
const expectOneThing = (
  key: string,
  viewport: ProbeViewport,
  found: ReadonlyArray<{ kind: OneThingViolation; what: string }>,
): void => {
  const pending = pendingOneThing[key] ?? {};
  const allowed = (Object.keys(pending) as OneThingViolation[]).toSorted();
  const kinds = kindsOf(found);
  const message = `Rule 14 on ${key}: ${JSON.stringify(found)}; pending ${JSON.stringify(pending)}`;
  if (viewport.width === 390) {
    expect(kinds, message).toEqual(allowed);
  } else {
    expect(
      kinds.filter((kind) => !allowed.includes(kind)),
      message,
    ).toEqual([]);
  }
};

/** Phone viewports Rule 14 is checked at. */
const isRule14Viewport = (viewport: ProbeViewport): boolean => viewport.touch && viewport.width < 768;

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
        if (isRule14Viewport(viewport)) {
          expectOneThing(`${surface.id}/${state.name}`, viewport, await page.evaluate(probeOneThing));
        }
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

describe('one thing at a time on a desktop arrangement (Mobile UI Policy, Rule 14)', () => {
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

  const cases = desktopArrangementSurface.states.flatMap((state) =>
    probeViewports.filter((viewport) => isRule14Viewport(viewport)).map((viewport) => ({ state, viewport })),
  );

  it.each(cases)(
    'should show one thing of $state.name at $viewport.width×$viewport.height and keep the saved layout',
    async ({ state, viewport }) => {
      const context = await browser!.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1,
        hasTouch: true,
        isMobile: true,
        serviceWorkers: 'block',
        colorScheme: 'light',
        reducedMotion: 'reduce',
      });
      try {
        const page = await context.newPage();
        await openState(page, server!.origin, { surface: desktopArrangementSurface, state });
        const found = await page.evaluate(probeOneThing);
        /* The saved arrangement is the desktop's: a phone visit reads it and never writes it. */
        const layout = await page.evaluate(async () => {
          const seeded = (globalThis as { __tauE2eSeededLayout?: string }).__tauE2eSeededLayout;
          const root = await navigator.storage.getDirectory();
          const project = await root.getDirectoryHandle(globalThis.location.pathname.split('/').at(-1)!);
          const tau = await project.getDirectoryHandle('.tau');
          const workbench = await tau.getDirectoryHandle('workbench');
          const handle = await workbench.getFileHandle('layout.json');
          const file = await handle.getFile();
          return { seeded, saved: await file.text() };
        });
        expect(layout.seeded, 'the seed route recorded the bytes it wrote').toBeDefined();
        const stem = `rule14-${state.name}-${viewport.width}x${viewport.height}`;
        writeFileSync(join(outputRoot, `${stem}.json`), JSON.stringify({ found, layout }, undefined, 2));
        writeFileSync(join(outputRoot, `${stem}.png`), await page.screenshot({ animations: 'disabled' }));
        expectOneThing(
          `${desktopArrangementSurface.id}/${state.name}`,
          viewport,
          layout.saved === layout.seeded ? found : [...found, { kind: 'layout-written', what: 'layout.json' }],
        );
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

/**
 * The device boundary (Mobile UI Policy, Rule 10): a coarse pointer is a phone under 744 px wide or under 500 px tall,
 * so a phone held sideways mounts the phone shell, and a touch tablet, whose shorter side is 744 px or more, keeps the
 * compact touch desktop in either orientation. The component tree (`useIsMobile`) and the CSS (`max-md:`, here the
 * phone's sheet row text, `--text-row`) must agree at each, on the project a desktop arranged.
 */
const deviceBoundaryViewports = [
  { width: 844, height: 390, phone: true },
  { width: 932, height: 430, phone: true },
  { width: 667, height: 375, phone: true },
  { width: 1024, height: 768, phone: false },
  { width: 768, height: 1024, phone: false },
  { width: 744, height: 1133, phone: false },
] as const;

/** The arranged project opened as a desktop: its docks drawn, with their strips. */
const arrangedDesktopState: SurfaceState = {
  name: 'desktop',
  steps: [{ waitFor: '.dv-tabs-and-actions-container' }],
  ready: '.dv-groupview',
};

describe('the device boundary (Mobile UI Policy, Rule 10)', () => {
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

  it.each(deviceBoundaryViewports)(
    'should draw $width×$height with touch as a phone: $phone',
    async (viewport) => {
      const context = await browser!.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1,
        hasTouch: true,
        isMobile: viewport.phone,
        serviceWorkers: 'block',
        colorScheme: 'light',
        reducedMotion: 'reduce',
      });
      try {
        const page = await context.newPage();
        const state = viewport.phone ? desktopArrangementSurface.states[0]! : arrangedDesktopState;
        await openState(page, server!.origin, { surface: desktopArrangementSurface, state });
        const drawn = await page.evaluate(() => {
          const hasBox = (element: Element | undefined): boolean => {
            const box = element?.getBoundingClientRect();
            return box !== undefined && box.width > 0 && box.height > 0;
          };
          return {
            phoneShell: hasBox(document.querySelector('[data-slot="mobile-navigation-dock"]') ?? undefined),
            tabStrips: [...document.querySelectorAll('.dv-tabs-and-actions-container')].filter((strip) => hasBox(strip))
              .length,
            rowText: getComputedStyle(document.documentElement).getPropertyValue('--text-row').trim(),
          };
        });
        const found = await page.evaluate(probeOneThing);
        const stem = `device-boundary-${String(viewport.width)}x${String(viewport.height)}-touch`;
        writeFileSync(join(outputRoot, `${stem}.json`), JSON.stringify({ drawn, found }, undefined, 2));
        writeFileSync(join(outputRoot, `${stem}.png`), await page.screenshot({ animations: 'disabled' }));

        expect(drawn.phoneShell, 'the phone shell (useIsMobile)').toBe(viewport.phone);
        expect(drawn.rowText, 'the sheet row text (max-md:)').toBe(viewport.phone ? '1.0625rem' : '0.875rem');
        if (viewport.phone) {
          /* One thing at a time: no tab, no strip, no second group and no sash (Rule 14). */
          expect(found).toEqual([]);
        } else {
          /* The compact touch desktop keeps its docks and their strips. */
          expect(drawn.tabStrips).toBeGreaterThan(1);
          expect(found.some(({ kind }) => kind === 'tab')).toBe(true);
        }
      } finally {
        await context.close();
      }
    },
    180_000,
  );
});
