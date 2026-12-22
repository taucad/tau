/**
 * Write the link preview cards of everything whose picture the repository holds: each builtin example and warehouse
 * part, the Community page and the wordmark-only card. Cards of cloud links come from the API.
 *
 * Runs after the client build. A rendered card is kept in `node_modules/.cache/share-cards`, keyed by its thumbnail's
 * digest and the layout version, so a rebuild renders only what changed.
 *
 * Usage: node scripts/write-share-cards.mts <client-dir>
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { builtinCardPath, communityCardPath, genericCardPath, shareCard } from '@taucad/share-card';
import { renderCommunityCard, renderGenericCard, renderModelCard } from '@taucad/share-card/render';
/* oxlint-disable-next-line no-restricted-imports -- Native Node runs this script without the app's aliases. */
import { communityCardLocators } from '../app/constants/community-locators.ts';

/** Where the thumbnails are and where the cards go. */
export type ShareCardPaths = Readonly<{
  clientDirectory: string;
  /** Holds `<kernel>/<example>/thumbnail.webp`. */
  examplesDirectory: string;
  /** Holds `<part>/thumbnail.webp`. */
  partsDirectory: string;
  cacheDirectory: string;
}>;

const concurrentRenders = 4;

const directoriesIn = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map(({ name }) => name);
};

const readIfPresent = async (path: string): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  try {
    return new Uint8Array(await readFile(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
};

/** Each project's thumbnail path by its builtin locator. */
const findThumbnails = async (paths: ShareCardPaths): Promise<Map<string, string>> => {
  const thumbnails = new Map<string, string>();
  for (const kernel of await directoriesIn(paths.examplesDirectory)) {
    // oxlint-disable-next-line no-await-in-loop -- a handful of directory listings.
    for (const example of await directoriesIn(join(paths.examplesDirectory, kernel))) {
      thumbnails.set(`${kernel}.${example}`, join(paths.examplesDirectory, kernel, example, 'thumbnail.webp'));
    }
  }
  for (const part of await directoriesIn(paths.partsDirectory)) {
    thumbnails.set(`warehouse.${part}`, join(paths.partsDirectory, part, 'thumbnail.webp'));
  }
  return thumbnails;
};

/**
 * Write every card.
 *
 * @param paths - Where to read and write.
 * @returns How many cards were written, and how many of them had to be rendered.
 */
export const writeShareCards = async (paths: ShareCardPaths): Promise<{ written: number; rendered: number }> => {
  const counts = { written: 0, rendered: 0 };
  const writeCard = async (urlPath: string, card: Uint8Array<ArrayBuffer>): Promise<void> => {
    const destination = join(paths.clientDirectory, urlPath);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, card);
    counts.written += 1;
  };
  await mkdir(paths.cacheDirectory, { recursive: true });

  const thumbnails = await findThumbnails(paths);
  const pending = [...thumbnails].values();
  const lane = async (): Promise<void> => {
    for (const [locator, path] of pending) {
      const urlPath = builtinCardPath(locator);
      /* oxlint-disable no-await-in-loop -- each lane renders its cards in turn; the lanes run together. */
      const thumbnail = urlPath === undefined ? undefined : await readIfPresent(path);
      if (urlPath === undefined || thumbnail === undefined) {
        continue;
      }
      const digest = createHash('sha256').update(thumbnail).digest('hex');
      const cachePath = join(paths.cacheDirectory, `${digest}-${shareCard.version}.jpg`);
      let card = await readIfPresent(cachePath);
      if (card === undefined) {
        card = await renderModelCard(thumbnail);
        counts.rendered += 1;
        await writeFile(cachePath, card);
      }
      await writeCard(urlPath, card);
      /* oxlint-enable no-await-in-loop -- end of the lane's awaits. */
    }
  };
  await Promise.all(Array.from({ length: concurrentRenders }, async () => lane()));

  const showcase = await Promise.all(
    communityCardLocators.map(async (locator) => {
      const path = thumbnails.get(locator);
      return path === undefined ? undefined : readIfPresent(path);
    }),
  );
  await writeCard(communityCardPath, await renderCommunityCard(showcase.filter((bytes) => bytes !== undefined)));
  await writeCard(genericCardPath, await renderGenericCard());
  return counts;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const clientDirectory = process.argv[2];
  if (clientDirectory === undefined) {
    throw new Error('Usage: node scripts/write-share-cards.mts <client-dir>');
  }
  const root = resolve(import.meta.dirname, '../../..');
  const { written, rendered } = await writeShareCards({
    clientDirectory: resolve(clientDirectory),
    examplesDirectory: join(root, 'libs/tau-examples/src/kernels'),
    partsDirectory: join(root, 'packages/warehouse/parts'),
    cacheDirectory: join(root, 'node_modules/.cache/share-cards'),
  });
  process.stdout.write(`Wrote ${written} share cards (${rendered} rendered)\n`);
}
