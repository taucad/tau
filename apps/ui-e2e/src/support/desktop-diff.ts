/**
 * The desktop pixel diff (A8, Rule 10): the merge base's UI build served beside the branch's, each surface state of
 * `mobile-surfaces/` shot in both at a desktop viewport under a fine pointer, at rest, with each swept control hovered
 * and with each focused from the keyboard, and the two shots compared pixel for pixel.
 *
 * Outside the regions a manifest names in `intendedDesktopChanges` no pixel may differ. A region whose content only
 * moves carries a `shift`: the branch's pixels in it are compared with the base's at the shifted place, never exempted,
 * so a moved list that also changed (a tint, an opacity) still fails. A region with no shift is exempt for one pull
 * request; once it merges the change is the new baseline.
 *
 * Each build is served as `apps/ui-e2e/production-server.ts` serves one (cross-origin isolated, the client's assets,
 * the server bundle for documents), in this process on a free port. The shots are decoded and compared in a page of
 * the same browser, so the harness needs no image library.
 */
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { createRequestHandler } from '@react-router/express';
import { coiMiddleware } from '@taucad/runtime/cross-origin-isolation/express';
import type { Locator, Page } from 'playwright';
import type { IntendedDesktopChange, MobileSurface, SurfaceState, SurfaceStep } from '#support/mobile-probe.js';

export type BuildServer = Readonly<{ origin: string; close: () => Promise<void> }>;

/** The env fixture `test:e2e` builds and serves the UI with (`apps/ui-e2e/project.json`). */
/* eslint-disable @typescript-eslint/naming-convention -- environment variable names carry their own casing. */
const selfHostEnvironment = {
  TAU_CLOUD_ENABLED: 'false',
  TAU_API_URL: 'http://localhost:4000',
  TAU_WEBSOCKET_URL: 'ws://localhost:4001',
  TAU_FRONTEND_URL: 'http://localhost:3000',
  /* The `[__e2e]` seed routes answer only a debug server. */
  TAU_DEBUG: 'true',
} as const;
/* eslint-enable @typescript-eslint/naming-convention -- back to camelCase. */

/**
 * Serves one UI build (the directory holding `client/` and `server/`) on a free local port.
 *
 * @param buildRoot - The build directory.
 * @returns Its origin and a close function.
 */
export const startBuildServer = async (buildRoot: string): Promise<BuildServer> => {
  /* The server bundle reads its origins when it loads: the self-host fixture of `test:e2e`, unless the run sets them. */
  for (const [name, value] of Object.entries(selfHostEnvironment)) {
    process.env[name] ??= value;
  }
  const build = (await import(pathToFileURL(resolve(buildRoot, 'server/index.js')).href)) as Parameters<
    typeof createRequestHandler
  >[0]['build'];
  const app = express();
  app.disable('x-powered-by');
  app.use(coiMiddleware());
  app.use('/assets', express.static(resolve(buildRoot, 'client/assets'), { immutable: true, maxAge: '1y' }));
  app.use(express.static(resolve(buildRoot, 'client'), { maxAge: '1h' }));
  app.all('*splat', createRequestHandler({ build }));
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: async () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
};

/** Stills what would otherwise differ between two shots of one build: motion, the caret, and masked elements. */
const freezeStyle = (masks: readonly string[]): string =>
  [
    '*, *::before, *::after { transition: none !important; animation: none !important; caret-color: transparent !important; }',
    /* The boot watchdog's strip shows on a timer, not on what either build draws. */
    '#tau-boot-strip { display: none !important; }',
    /* The account row shows a skeleton while each session check runs, and with no API to answer, the checks repeat on
       a timer: its pixels say when the shot was taken, not what the build draws. */
    '[data-slot="sidebar-footer"] [data-slot="dropdown-menu-trigger"]:not([aria-label]) > * { visibility: hidden !important; }',
    ...masks.map((mask) => `${mask} { visibility: hidden !important; }`),
  ].join('\n');

/** Waits two frames, so a hover or focus the last act set has been painted. */
export const nextFrames = async (page: Page): Promise<void> => {
  await page.evaluate(
    async () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
};

/**
 * Waits for fonts, the network, the sidebar's account row (a skeleton until the session check settles, which it does
 * on a timer when no API answers) and two frames, so a shot is of a settled page.
 */
export const settle = async (page: Page): Promise<void> => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.evaluate(async () => document.fonts.ready.then(() => undefined));
  await page
    .waitForFunction(
      () => {
        /* Before the footer renders there is nothing busy to see, so a page with a sidebar waits for its footer too. */
        const footer = document.querySelector('[data-slot="sidebar-footer"]');
        if (footer === null) {
          /* The closed phone sidebar (inert) renders no footer until it opens, so it has none to wait for. */
          return document.querySelector('[data-slot="sidebar"]:not([inert])') === null;
        }
        return footer.querySelector('[aria-busy="true"]') === null;
      },
      undefined,
      { timeout: 30_000 },
    )
    .catch(() => undefined);
  await nextFrames(page);
};

const runStep = async (page: Page, step: SurfaceStep): Promise<void> => {
  if ('click' in step) {
    if (step.ifPresent === true && (await page.locator(step.click).count()) === 0) {
      return;
    }
    await page
      .locator(step.click)
      .first()
      .click(step.button === undefined ? undefined : { button: step.button });
  } else if ('press' in step) {
    await page.keyboard.press(step.press);
  } else if ('hover' in step) {
    await page.locator(step.hover).first().hover();
  } else {
    await page.locator(step.waitFor).first().waitFor({ state: 'visible', timeout: 60_000 });
  }
};

/** A surface and the state of it to open. */
export type SurfaceTarget = Readonly<{ surface: MobileSurface; state: SurfaceState }>;

/**
 * Opens a surface state on a page: the seed route if the surface has one, its path, its steps, then the freeze.
 *
 * @param page - A page of a fresh context on one build.
 * @param origin - The build's origin.
 * @param target - The surface and the state to reach.
 */
export const openState = async (page: Page, origin: string, { surface, state }: SurfaceTarget): Promise<void> => {
  /* The first-visit analytics banner stays out, as in every spec (`browser-command.ts`): Do Not Track suppresses it
     and changes nothing else. On a phone it covers the bottom nav and capsule, so a step's tap would land on it. */
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
  });
  if (surface.localStorage !== undefined) {
    await page.addInitScript((entries) => {
      for (const [key, value] of Object.entries(entries)) {
        globalThis.localStorage.setItem(key, value);
      }
    }, surface.localStorage);
  }
  if (surface.signedOut === true) {
    await page.route('**/v1/auth/get-session*', async (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: 'null' }),
    );
  }
  if (surface.seed !== undefined) {
    await page.goto(`${origin}${surface.seed}`);
    /* A seed route may carry a query (`?main=…`): it has landed once the path differs from the seed's own. */
    const seedPath = new URL(surface.seed, origin).pathname;
    await page.waitForURL((url) => url.pathname !== seedPath, { timeout: 120_000 });
    await settle(page);
  }
  if (surface.path !== undefined) {
    await page.goto(`${origin}${surface.path}`);
  }
  /* Steps wait for what they act on (Playwright's actionability), so the page settles under them. */
  for (const step of state.steps) {
    // oxlint-disable-next-line no-await-in-loop -- each step acts on the state the last one left.
    await runStep(page, step);
  }
  /* The scope is awaited after the steps: a drawer or dialog surface's scope exists only once a step opens it. */
  await page.locator(surface.scope).locator('visible=true').first().waitFor({ timeout: 120_000 });
  await page.locator(state.ready).locator('visible=true').first().waitFor({ timeout: 60_000 });
  await page.addStyleTag({ content: freezeStyle(surface.masks ?? []) });
  /* The pointer rests outside every control, in both builds alike. */
  await page.mouse.move(1, 899);
  await settle(page);
};

/**
 * Marks the controls a surface's sweep hovers and focuses, in document order, as they are at rest, and counts them. A
 * virtualized list (the command palette's) renders other rows once a hover scrolls it, so the sweep names each control
 * by this mark rather than by its place in a live query.
 *
 * @param page - A page with the surface state open.
 * @param surface - The surface whose sweep selector to mark.
 * @param exempt - The branch's exempt region boxes ({@link sweepExemptBoxes}); a control centred in one is left out.
 * @returns How many controls were marked.
 */
export const markSweep = async (
  page: Page,
  surface: MobileSurface,
  exempt: readonly SweepBox[] = [],
): Promise<number> =>
  page
    .locator(`${surface.scope} :is(${surface.sweep.selector})`)
    .locator('visible=true')
    .evaluateAll((elements: HTMLElement[], boxes: readonly SweepBox[]) => {
      const inside = (element: HTMLElement): boolean => {
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        return boxes.some(
          (box) => x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height,
        );
      };
      const swept = elements.filter((element) => !inside(element));
      for (const [index, element] of swept.entries()) {
        element.dataset['diffSweep'] = String(index);
      }
      return swept.length;
    }, exempt);

/** A box in CSS pixels of the page, as `getBoundingClientRect` gives it. */
export type SweepBox = Readonly<{ left: number; top: number; width: number; height: number }>;

/**
 * The boxes of a surface's exempt regions (an intended change with no shift) in the branch's page. A control whose
 * centre lies in one is left out of the sweep in both builds: its pixels are not compared, and the change may replace
 * its controls, as one Filter replaces Sort and View mode (D10). The boxes are read once, in the branch, because a
 * region's selector names the branch's markup (the base may not carry its slot), and the two builds lay out alike
 * outside the regions. Locators resolve Playwright's own pseudo-classes (`:text-matches`), which `closest` cannot.
 *
 * @param page - The branch's page with the surface state open.
 * @param surface - The surface whose regions to read.
 * @returns The regions' boxes.
 */
export const sweepExemptBoxes = async (page: Page, surface: MobileSurface): Promise<SweepBox[]> => {
  const boxes: SweepBox[] = [];
  for (const change of surface.intendedDesktopChanges.filter(
    (candidate) => candidate.shift === undefined && candidate.keepsSweep !== true,
  )) {
    // oxlint-disable-next-line no-await-in-loop -- one region's elements at a time.
    const found = await page.locator(change.selector).evaluateAll((elements) =>
      elements
        /* A region behind a modal dialog (hidden from assistive technology, or inert) owns no control in front of it:
           the dialog's controls over its box stay in the sweep. A decorative element's own `aria-hidden` (a glyph,
           D26) does not put it behind anything: only an ancestor's does. */
        .filter(
          (element) =>
            !element.matches('[inert]') &&
            (element.parentElement?.closest('[aria-hidden="true"], [inert]') ?? null) === null,
        )
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        }),
    );
    boxes.push(...found);
  }
  return boxes;
};

/** The control {@link markSweep} marked at an index; it matches nothing once a virtualized list has dropped it. */
export const sweptControl = (page: Page, index: number): Locator => page.locator(`[data-diff-sweep="${index}"]`);

/** A region of a shot, in device pixels, with the shift its content takes in the branch. */
export type DiffRegion = Readonly<{
  left: number;
  top: number;
  width: number;
  height: number;
  shift?: Readonly<{ dx: number; dy: number }>;
}>;

/**
 * Resolves a surface's intended desktop changes to regions of the branch's page.
 *
 * @param page - The branch's page, in the state shot.
 * @param changes - The surface's intended desktop changes.
 * @returns The regions, one per matched element.
 */
export const regionsOf = async (page: Page, changes: readonly IntendedDesktopChange[]): Promise<DiffRegion[]> => {
  const regions: DiffRegion[] = [];
  /* Vacated bands go after every region: the first region holding a pixel decides it, so a band reaching into the next
     moved row (rows closer than the shift) must not exempt that row's top strip from its shifted comparison. */
  const vacated: DiffRegion[] = [];
  /* A region behind a modal dialog (hidden from assistive technology, or inert) is exempt only where it shows: the
     dialog drawn over it is compared, so its pixels never fall in a background change's region. Only the four
     corner squares as large as its radius are left out, as its rounded corners show the background: the box inset
     by the radius across, full height, and inset by it down, full width. */
  const foreground = await page.locator('[role="dialog"], [role="alertdialog"]').evaluateAll((elements) =>
    elements
      .filter((element) => element.closest('[aria-hidden="true"], [inert]') === null)
      .flatMap((element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const radius = Math.max(
          ...[
            style.borderTopLeftRadius,
            style.borderTopRightRadius,
            style.borderBottomLeftRadius,
            style.borderBottomRightRadius,
          ].map((value) => Number.parseFloat(value) || 0),
        );
        return [
          { left: left + radius, top, width: width - 2 * radius, height },
          { left, top: top + radius, width, height: height - 2 * radius },
        ];
      }),
  );
  const outside = (box: DiffRegion): DiffRegion[] => {
    let pieces: DiffRegion[] = [box];
    for (const cover of foreground) {
      pieces = pieces.flatMap((piece) => {
        const right = piece.left + piece.width;
        const bottom = piece.top + piece.height;
        const coverRight = cover.left + cover.width;
        const coverBottom = cover.top + cover.height;
        if (cover.left >= right || coverRight <= piece.left || cover.top >= bottom || coverBottom <= piece.top) {
          return [piece];
        }
        const bandTop = Math.max(piece.top, cover.top);
        const bandBottom = Math.min(bottom, coverBottom);
        const leftEnd = Math.max(cover.left, piece.left);
        const rightStart = Math.min(right, coverRight);
        return [
          { ...piece, height: bandTop - piece.top },
          { ...piece, top: bandBottom, height: bottom - bandBottom },
          { ...piece, top: bandTop, height: bandBottom - bandTop, width: leftEnd - piece.left },
          { ...piece, top: bandTop, height: bandBottom - bandTop, left: rightStart, width: right - rightStart },
        ].filter((rest) => rest.width > 0 && rest.height > 0);
      });
    }
    return pieces;
  };
  for (const change of changes) {
    // oxlint-disable-next-line no-await-in-loop -- one selector at a time.
    const boxes = await page.locator(change.selector).evaluateAll((elements) =>
      elements.map((element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        /* Behind a modal dialog: under an ancestor hidden from assistive technology, or inert. A decorative element's
           own `aria-hidden` (a glyph inside the dialog, D26) does not make it background. */
        const background =
          element.matches('[inert]') ||
          (element.parentElement?.closest('[aria-hidden="true"], [inert]') ?? null) !== null;
        return { left, top, width, height, background };
      }),
    );
    const outset = change.outset ?? 0;
    for (const { left, top, width, height, background } of boxes) {
      const clip = (region: DiffRegion): DiffRegion[] => (background ? outside(region) : [region]);
      const box = { left: left - outset, top: top - outset, width: width + 2 * outset, height: height + 2 * outset };
      if (change.shift === undefined) {
        regions.push(...clip(box));
        continue;
      }
      regions.push(...clip({ ...box, shift: change.shift }));
      /* The place the content moved from: its old pixels are compared after the shift, so the band it vacates, as
         wide as the move, is the base's content in the branch's empty space (a hover on its last row, say). */
      const { dx, dy } = change.shift;
      if (dy !== 0) {
        vacated.push(
          ...clip({
            left: box.left,
            top: dy < 0 ? box.top + box.height : box.top - dy,
            width: box.width,
            height: Math.abs(dy),
          }),
        );
      }
      if (dx !== 0) {
        vacated.push(
          ...clip({
            left: dx < 0 ? box.left + box.width : box.left - dx,
            top: box.top,
            width: Math.abs(dx),
            height: box.height,
          }),
        );
      }
    }
  }
  return [...regions, ...vacated];
};

/** How two shots of one state differ. */
export type ShotDiff = Readonly<{
  /** Pixels that differ outside every exempt region, moved regions compared after their shift. */
  differing: number;
  /** The pixels compared. */
  compared: number;
  /** The bounding box of the differing pixels, for the report. */
  bounds: DiffRegion | undefined;
}>;

/** Two PNG shots of one state: the merge base's and the branch's. */
export type ShotPair = Readonly<{ before: Uint8Array<ArrayBuffer>; after: Uint8Array<ArrayBuffer> }>;

/**
 * Compares two PNG shots of the same size in a page of the browser (`decoder`, any page, such as `about:blank`).
 *
 * @param decoder - A page to decode and compare in.
 * @param shots - The base build's shot and the branch's.
 * @param regions - The intended regions: exempt, or compared after their shift.
 * @returns The difference.
 */
export const compareShots = async (
  decoder: Page,
  { before, after }: ShotPair,
  regions: readonly DiffRegion[],
): Promise<ShotDiff> =>
  decoder.evaluate(
    async ({ beforeData, afterData, areas }) => {
      const pixels = async (data: string): Promise<ImageData> => {
        const response = await fetch(`data:image/png;base64,${data}`);
        const bitmap = await createImageBitmap(await response.blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d', { willReadFrequently: true })!;
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [base, branch] = await Promise.all([pixels(beforeData), pixels(afterData)]);
      if (base.width !== branch.width || base.height !== branch.height) {
        return {
          differing: Math.max(base.width * base.height, branch.width * branch.height),
          compared: 0,
          bounds: undefined,
        };
      }
      const { width, height } = branch;
      const regionAt = (x: number, y: number) =>
        areas.find(
          (area) => x >= area.left && x < area.left + area.width && y >= area.top && y < area.top + area.height,
        );
      /* Whether the branch's pixel at (x, y) equals the base's shifted back by (dx, dy). */
      const samePixel = (x: number, y: number, shift: Readonly<{ dx: number; dy: number }>): boolean => {
        const sourceX = x - shift.dx;
        const sourceY = y - shift.dy;
        if (sourceX < 0 || sourceY < 0 || sourceX >= width || sourceY >= height) {
          return false;
        }
        const at = (y * width + x) * 4;
        const from = (sourceY * width + sourceX) * 4;
        /* A moved translucent fill dithers by its place on the screen, one level per channel at most; a tint or an
           opacity change on moved content differs by far more, so it still fails. Unmoved pixels match exactly. */
        const tolerance = shift.dx === 0 && shift.dy === 0 ? 0 : 1;
        return [0, 1, 2, 3].every(
          (channel) => Math.abs(branch.data[at + channel]! - base.data[from + channel]!) <= tolerance,
        );
      };
      let differing = 0;
      let compared = 0;
      const bounds = { minX: width, minY: height, maxX: -1, maxY: -1 };
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const area = regionAt(x, y);
          if (area?.shift === undefined && area !== undefined) {
            continue;
          }
          compared += 1;
          if (!samePixel(x, y, area?.shift ?? { dx: 0, dy: 0 })) {
            differing += 1;
            bounds.minX = Math.min(bounds.minX, x);
            bounds.minY = Math.min(bounds.minY, y);
            bounds.maxX = Math.max(bounds.maxX, x);
            bounds.maxY = Math.max(bounds.maxY, y);
          }
        }
      }
      return {
        differing,
        compared,
        bounds:
          differing === 0
            ? undefined
            : {
                left: bounds.minX,
                top: bounds.minY,
                width: bounds.maxX - bounds.minX + 1,
                height: bounds.maxY - bounds.minY + 1,
              },
      };
    },
    {
      beforeData: Buffer.from(before).toString('base64'),
      afterData: Buffer.from(after).toString('base64'),
      areas: regions,
    },
  );
