import { expect, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import type { Locator } from 'vitest/browser';
import * as target from '#support/external-target.js';

const projectName = 'Thumbnail Generation E2E';

type ThumbnailState = {
  readonly digest: string;
  readonly width: number;
  readonly height: number;
};

async function openProjectThumbnail(name = projectName): Promise<Locator> {
  await target.navigate('/projects', 'secondary');
  await target.fill(selectors.getByPlaceholder('Search projects…'), name, 'secondary');
  const card = `[data-slot="card"]:has(a:has-text("Open ${name}"))`;
  const thumbnail = selectors.getByCss(`${card} img`);
  await target.expectVisible(thumbnail, 60_000, 'secondary');
  return thumbnail;
}

async function readGeneratedThumbnail(image: Locator): Promise<ThumbnailState | undefined> {
  return target.evaluateLocator(
    image,
    async (element) => {
      const imageElement = element as HTMLImageElement;
      const source = imageElement.currentSrc || imageElement.src;
      if (!imageElement.complete || source.endsWith('/placeholder.svg') || imageElement.naturalWidth === 0) {
        return undefined;
      }

      const response = await fetch(source);
      const bytes = await response.arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

      return {
        digest: [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
        width: imageElement.naturalWidth,
        height: imageElement.naturalHeight,
      };
    },
    undefined,
    'secondary',
  );
}

/* A project card has no live preview to compare its thumbnail with (OP8): the thumbnail's framing is the capture
 * camera's, which the default stage shares (`project-card.test.tsx`). */
test('user project thumbnails follow settled sources and persist', async () => {
  /* Automatic thumbnails are a hardware-tier feature: the fixture runs that tier on any GPU. */
  await target.navigate('/__e2e/user-project-thumbnail-generation?renderTier=hardware');
  await target.expectUrl(/\/w\/[^/]+\/[^/?]+\?graphicsBackend=webgpu(?:&[^#]*)?$/u, 60_000);
  await target.click(selectors.getByRole('button', { name: 'Search', exact: true }));
  await target.fill(selectors.getByPlaceholder('Search projects, chats, and actions…'), 'Open parameters');
  await target.click(selectors.getByText('Open parameters', { exact: true }));
  const widthInput = selectors.getByLabelText('Input for Width');
  await target.expectCount(widthInput, 1, 60_000);
  await target.expectVisible(selectors.getByTestId('cad-viewer-canvas-region').getByCss('canvas').first(), 60_000);
  await target.expectPresentedGraphicsBackend('webgpu');

  await target.openSecondary('/projects');
  try {
    let initialThumbnail: ThumbnailState | undefined;
    await expect
      .poll(
        async () => {
          initialThumbnail = await readGeneratedThumbnail(await openProjectThumbnail());
          return initialThumbnail !== undefined;
        },
        { timeout: 120_000, interval: 1000 },
      )
      .toBe(true);

    expect(initialThumbnail).toMatchObject({ width: 1536, height: 1152 });

    await target.focus(widthInput);
    await target.fill(widthInput, '32');
    await target.press(widthInput, 'Enter');
    await target.expectValue(widthInput, '32');

    let updatedThumbnail: ThumbnailState | undefined;
    await expect
      .poll(
        async () => {
          const candidate = await readGeneratedThumbnail(await openProjectThumbnail());
          if (candidate && candidate.digest !== initialThumbnail!.digest) {
            updatedThumbnail = candidate;
          }
          return updatedThumbnail !== undefined;
        },
        { timeout: 120_000, interval: 1000 },
      )
      .toBe(true);

    expect(updatedThumbnail).toMatchObject({ width: 1536, height: 1152 });

    await target.reload('secondary');
    await target.fill(selectors.getByPlaceholder('Search projects…'), projectName, 'secondary');
    await target.click(selectors.getByRole('button', { name: 'Search', exact: true }));
    await target.fill(selectors.getByPlaceholder('Search projects, chats, and actions…'), 'Update thumbnail');
    await target.click(selectors.getByText('Update thumbnail', { exact: true }));
    /* The operation's terminal state, not its progress. `toast.promise` shows
     * this only once `regenerateThumbnail()` resolves, and it throws on a
     * skipped or failed result (`project-command-items.tsx`), so reaching it is
     * the proof that the command really regenerated. The progress toast this
     * used to wait on is not an observable: against a warm render the promise
     * can settle inside a single poll round trip, so the label was already gone
     * — which is why this leg failed about half the time.
     *
     * The card on the secondary surface cannot serve as the observable either:
     * its object URL is minted per `thumbnail.webp` write, but the write
     * happens in the primary tab and the change channel is per-tab, so a
     * measured 120 s of polling never saw it change. */
    await target.expectVisible(selectors.getByText('Thumbnail updated', { exact: true }), 120_000);

    // Regeneration is deterministic: re-rendering the same settled source is
    // byte-identical, and the bytes survive a fresh load of the projects page.
    const reloadedThumbnail = await openProjectThumbnail();
    await expect
      .poll(
        async () => {
          const state = await readGeneratedThumbnail(reloadedThumbnail);
          return state?.digest;
        },
        { timeout: 60_000 },
      )
      .toBe(updatedThumbnail!.digest);
  } finally {
    await target.closeSecondary();
  }
});
