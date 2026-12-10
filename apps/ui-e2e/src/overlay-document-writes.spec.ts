import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';
import { waitForStageReady } from '#support/viewer-stage.js';

/*
 * R1 (I4, I5): opening and closing the sidebar's account menu writes nothing at document level and draws no viewer
 * frame. A modal menu used to append a scroll-lock <style> to <head> (which WebKit answers with `document.fonts`
 * "loading", which redraws the view cube) and write `pointer-events: none` on <body>; each restyled the whole page.
 */

const seedRoute = '/__e2e/project-file-tree';
const seedProjectRoute = '/w/home/sgenoud-models-file-tree-e2e';
const accountTrigger =
  '#app-sidebar [data-slot="sidebar-footer"] [data-slot="dropdown-menu-trigger"]:not([aria-label])';

type DocumentWrites = Readonly<{
  styles: number;
  bodyStyle: string | undefined;
  bodyChildren: number;
  writes: string[];
}>;

const openSeededProject = async (): Promise<void> => {
  await target.navigate(seedRoute);
  try {
    await target.expectUrl(/\/w\/[^/]+\/[^/]+/u, 10_000);
  } catch {
    await target.navigate(seedProjectRoute);
    await target.expectUrl(/\/w\/[^/]+\/[^/]+/u, 60_000);
  }
  await target.expectVisible(selectors.getByTestId('cad-viewer-canvas-region').getByCss('canvas').first(), 60_000);
  await waitForStageReady();
  await target.click(selectors.getByRole('button', { name: /^decline$/iu }), { timeout: 5000 }).catch(() => undefined);
  /* The account row is a skeleton until the session check settles. */
  await target.waitFor(
    (selector) => {
      const trigger = document.querySelector(selector);
      return trigger?.closest('[aria-busy="true"]') === null;
    },
    accountTrigger,
    { timeout: 30_000 },
  );
};

/** Start recording writes to <head> and <body> themselves, and the viewer's render submissions. */
const startRecording = async (): Promise<void> => {
  await target.evaluate(() => {
    const api = globalThis.__TAU_SECTION_VIEW_TEST__;
    if (!api) {
      throw new Error('Section view e2e bridge is not installed.');
    }
    const writes: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const node = record.target as Element;
        writes.push(`${node.tagName.toLowerCase()} ${record.type} ${record.attributeName ?? ''}`.trim());
      }
    });
    observer.observe(document.head, { childList: true, attributes: true });
    observer.observe(document.body, { childList: true, attributes: true });
    Object.assign(globalThis, {
      __overlayDocumentWrites: {
        styles: document.head.querySelectorAll('style').length,
        bodyChildren: document.body.children.length,
        stop() {
          writes.push(...observer.takeRecords().map((record) => `${record.type}`));
          observer.disconnect();
          return writes;
        },
      },
    });
    api.startRenderLoopCapture();
  });
};

const stopRecording = async (): Promise<{ before: DocumentWrites; after: DocumentWrites; submissions: number }> =>
  target.evaluate(() => {
    const api = globalThis.__TAU_SECTION_VIEW_TEST__;
    const recording = (globalThis as unknown as Record<string, unknown>)['__overlayDocumentWrites'] as
      | { styles: number; bodyChildren: number; stop: () => string[] }
      | undefined;
    if (!api || !recording) {
      throw new Error('Recording was not started.');
    }
    const capture = api.finishRenderLoopCapture();
    const writes = recording.stop();
    return {
      before: { styles: recording.styles, bodyStyle: undefined, bodyChildren: recording.bodyChildren, writes: [] },
      after: {
        styles: document.head.querySelectorAll('style').length,
        bodyStyle: document.body.getAttribute('style') ?? undefined,
        bodyChildren: document.body.children.length,
        writes,
      },
      submissions: capture.samples.length,
    };
  });

/** Open the account menu, close it with Escape, and return what the document and the viewer recorded meanwhile. */
const openAndCloseAccountMenu = async (): Promise<Awaited<ReturnType<typeof stopRecording>>> => {
  await startRecording();
  await target.click(selectors.getByCss(accountTrigger));
  const menu = selectors.getByRole('menu');
  await target.expectVisible(menu, 10_000);
  const isInOverlayRoot = await target.evaluateLocator(
    menu,
    (element) => element.closest('[data-slot="overlay-root"]') !== null,
  );
  expect(isInOverlayRoot).toBe(true);
  await target.keyboardPress('Escape');
  await target.waitFor(() => document.querySelector('[role="menu"]') === null, undefined, { timeout: 10_000 });
  /* WebKit fires `document.fonts` "loading" asynchronously after a stylesheet change; give a redraw time to land. */
  await target.delay(700);
  return stopRecording();
};

test('should open and close the account menu with no document-level write and no viewer frame', async () => {
  await target.setViewport({ width: 1440, height: 900 });
  await openSeededProject();
  /* Let the first frames, fonts and the FPS readout settle, so only the menu is recorded. */
  await target.evaluate(async () => document.fonts.ready.then(() => undefined));
  await target.delay(1000);

  /* Twice: the first open also mounts what later opens reuse. */
  for (const { before, after, submissions } of [await openAndCloseAccountMenu(), await openAndCloseAccountMenu()]) {
    expect(after).toEqual({ ...before, bodyStyle: undefined, writes: [] });
    expect(submissions).toBe(0);
  }
});
