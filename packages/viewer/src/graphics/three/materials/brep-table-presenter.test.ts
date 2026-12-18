// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';

const fixtures = fileURLToPath(new URL('../../../../../core/brep-table/src/fixtures/', import.meta.url));

const loaded = (path: string): BrepTablePack => {
  const load = loadBrepTable(new Uint8Array(gunzipSync(readFileSync(`${fixtures}${path}`))));
  if (!load.ok) {
    throw new Error(load.refusal.detail);
  }
  return load.pack;
};

describe('createBrepTablePresenter', () => {
  it('should leave a pack it presented unchanged when another replaces it, and edit only the pack drawn now', () => {
    const hollow = loaded('tables/hollow-box.tft1.gz');
    const cube = loaded('corpus/positive/cube.tft1.gz');
    const words = new Uint32Array(hollow.words);
    const host = new Uint32Array(hollow.host);
    const presenter = createBrepTablePresenter(hollow);

    // The cube fits the hollow box's buffers, so its blocks are copied into them: never into the hollow box's arrays.
    presenter.replace(cube);
    presenter.writeWords(cube.wordCount - 2, Uint32Array.of(7, 8));
    presenter.writeHost(cube.host.length - 1, Uint32Array.of(9));

    expect(presenter.pack()).toBe(cube);
    expect(hollow.words).toEqual(words);
    expect(hollow.host).toEqual(host);
    expect([...cube.words.subarray(cube.wordCount - 2, cube.wordCount)]).toEqual([7, 8]);
    expect(cube.host.at(-1)).toBe(9);

    // Back to the cached pack: it is drawn as it was loaded.
    presenter.replace(hollow);

    expect(hollow.words).toEqual(words);
    presenter.dispose();
  });
});
