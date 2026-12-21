// @vitest-environment node
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { renderGenericCard, renderModelCard } from '@taucad/share-card/render';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { writeShareCards } from '#scripts/write-share-cards.mjs';

let directory = '';
const thumbnail = resolve(
  import.meta.dirname,
  '../../../libs/tau-examples/src/kernels/replicad/turbofan/thumbnail.webp',
);

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'share-cards-'));
  for (const project of ['examples/replicad/turbofan', 'parts/bolt', 'parts/no-picture']) {
    // oxlint-disable-next-line no-await-in-loop -- three directories.
    await mkdir(join(directory, project), { recursive: true });
  }
  await cp(thumbnail, join(directory, 'examples/replicad/turbofan/thumbnail.webp'));
  await cp(thumbnail, join(directory, 'parts/bolt/thumbnail.webp'));
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

it('should write each project’s card, the Community card and the generic one, and render a picture once', async () => {
  const paths = {
    clientDirectory: join(directory, 'client'),
    examplesDirectory: join(directory, 'examples'),
    partsDirectory: join(directory, 'parts'),
    cacheDirectory: join(directory, 'cache'),
  };
  await expect(writeShareCards(paths)).resolves.toMatchObject({ written: 4 });
  await expect(writeShareCards(paths)).resolves.toEqual({ written: 4, rendered: 0 });

  const read = async (name: string): Promise<Uint8Array<ArrayBuffer>> =>
    new Uint8Array(await readFile(join(directory, 'client/share-cards', name)));
  const model = await renderModelCard(new Uint8Array(await readFile(thumbnail)));
  await expect(read('replicad/turbofan.jpg')).resolves.toEqual(model);
  await expect(read('warehouse/bolt.jpg')).resolves.toEqual(model);
  await expect(read('tau.jpg')).resolves.toEqual(await renderGenericCard());
  await expect(read('community.jpg')).resolves.not.toEqual(await renderGenericCard());
});
