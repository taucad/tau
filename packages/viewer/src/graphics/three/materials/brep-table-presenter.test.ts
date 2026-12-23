// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { Box3 } from 'three';
import { describe, expect, it } from 'vitest';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { polygonTable } from '#graphics/three/materials/brep-table.test-utils.js';
import { trimWalker } from '#graphics/three/materials/brep-table-trims.test-utils.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';

const fixtures = fileURLToPath(new URL('../../../../../core/brep-table/src/fixtures/', import.meta.url));

const bench = fileURLToPath(new URL('../../../bench/brep-gh/fixtures/', import.meta.url));

const loaded = (path: string, root = fixtures): BrepTablePack => {
  const load = loadBrepTable(new Uint8Array(gunzipSync(readFileSync(`${root}${path}`))));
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

  it("should give the proxies and every grid level the table's bounds, for the stage's framing and the picker's culling", () => {
    const vase = loaded('wavy-vase.table.bin.gz', bench);
    const cube = loaded('corpus/positive/cube.tft1.gz');
    const presenter = createBrepTablePresenter(vase);
    const measured = (): number[] => {
      const box = new Box3().setFromObject(presenter.mesh);
      return [...box.min.toArray(), ...box.max.toArray()];
    };

    expect(measured()).toEqual([...vase.table.header.bounds]);
    presenter.replace(cube);
    expect(measured()).toEqual([...cube.table.header.bounds]);
    for (const { geometry } of [presenter.mesh, ...presenter.freeformMeshes]) {
      expect(geometry.boundingSphere?.radius).toBeCloseTo(Math.hypot(10, 10, 10) / 2, 5);
    }
    presenter.dispose();
  });

  /** The directory word of the indexed face `nth`, the walks over a pack's blocks, and the face's hole or outline. */
  const trimsOf = (pack: BrepTablePack, nth = 0) => {
    const slot = pack.trims[nth]!;
    const directory = pack.host[7]!;
    const walker = trimWalker({
      words: pack.words,
      trims: pack.host.subarray(directory),
      cos: Math.cos,
      sin: Math.sin,
      isReassociated: false,
    });
    /** Over a lattice of the face's parameter box: the points the two walks disagree on, and the inside ones. */
    const judge = (): { wrong: number; inside: number } => {
      const record = pack.words[16 + 16 * slot.part + 1]! + slot.face * 16;
      const [u0, u1, v0, v1] = new Float32Array(pack.words.buffer).subarray(record + 7, record + 11);
      const counts = { wrong: 0, inside: 0 };
      for (let i = 0; i < 64 * 64; i++) {
        const uv = [
          Math.fround(u0! + ((i % 64) / 63) * (u1! - u0!)),
          Math.fround(v0! + (Math.floor(i / 64) / 63) * (v1! - v0!)),
        ] as const;
        const whole = walker.whole(slot.part, slot.face, uv).inside;
        counts.wrong += whole === walker.indexed(slot.part, slot.face, slot.globalFace, uv).inside ? 0 : 1;
        counts.inside += whole ? 1 : 0;
      }
      return counts;
    };
    return { slot, word: () => pack.host[directory + slot.globalFace], judge };
  };

  it('should walk a face whose trims were written whole until they are indexed again, and answer right throughout', () => {
    const pack = loaded('tables/hollow-box.tft1.gz');
    const presenter = createBrepTablePresenter(pack);
    const { slot, word, judge } = trimsOf(pack);
    const before = judge();
    // The face's curves and loop boxes, shrunk toward the middle of their extent in v by a tenth: lines and arcs.
    const [boxes, boxesEnd] = slot.sources.loopBoxes;
    const [curves, curvesEnd] = slot.sources.curves;
    const floats = new Float32Array(pack.words.buffer);

    // A write of the words as they are changes nothing.
    presenter.writeWords(curves, pack.words.slice(curves, curvesEnd));
    expect(word()).toBe(slot.offset);

    const moved = pack.words.slice(curves, curvesEnd);
    const movedFloats = new Float32Array(moved.buffer);
    for (let at = 0; at < moved.length; at += 8) {
      movedFloats[at + 2]! *= 0.9;
      if (moved[at] === 0) {
        movedFloats[at + 4]! *= 0.9;
      }
    }
    presenter.writeWords(curves, moved);

    expect(word()).toBe(0);
    expect(judge().wrong).toBe(0);
    const movedBoxes = floats
      .slice(boxes, boxesEnd)
      .map((value, index) => (index % 4 < 2 ? value : value * 0.9 + (index % 4 === 2 ? -1 : 1)));
    presenter.writeWords(boxes, new Uint32Array(movedBoxes.buffer));
    presenter.indexTrims();

    expect(word()).toBe(slot.offset);
    const after = judge();
    expect(after.wrong).toBe(0);
    expect(after.inside).not.toBe(before.inside);
    presenter.dispose();
  });

  it('should index again a face whose trims were edited in place in the pack, and written as a view of it', () => {
    const pack = loaded('tables/hollow-box.tft1.gz');
    const presenter = createBrepTablePresenter(pack);
    const { slot, word, judge } = trimsOf(pack);
    const [curves, curvesEnd] = slot.sources.curves;
    const [boxes, boxesEnd] = slot.sources.loopBoxes;
    const floats = new Float32Array(pack.words.buffer);
    for (let at = curves; at < curvesEnd; at += 8) {
      floats[at + 2]! *= 0.9;
      if (pack.words[at] === 0) {
        floats[at + 4]! *= 0.9;
      }
    }
    for (let at = boxes; at < boxesEnd; at += 4) {
      floats[at + 2] = floats[at + 2]! * 0.9 - 1;
      floats[at + 3] = floats[at + 3]! * 0.9 + 1;
    }
    presenter.writeWords(curves, pack.words.subarray(curves, curvesEnd));
    presenter.writeWords(boxes, pack.words.subarray(boxes, boxesEnd));

    expect(word()).toBe(0);
    presenter.indexTrims();

    expect(word()).toBe(slot.offset);
    expect(judge().wrong).toBe(0);
    presenter.dispose();
  });

  it('should index an edit whose curves need more words than the index had in wider bands, inside its slot', () => {
    const load = loadBrepTable(new Uint8Array(polygonTable(200, 1).bytes));
    if (!load.ok) {
      throw new Error(load.refusal.detail);
    }
    const { pack } = load;
    const presenter = createBrepTablePresenter(pack);
    const { slot, word, judge } = trimsOf(pack);
    const [curves, curvesEnd] = slot.sources.curves;
    // Every side now runs the whole height of the loop. The slot ends the host block, so a word past it would throw.
    const moved = pack.words.slice(curves, curvesEnd);
    const movedFloats = new Float32Array(moved.buffer);
    const [boxes] = slot.sources.loopBoxes;
    const [low, high] = new Float32Array(pack.words.buffer).subarray(boxes + 2, boxes + 4);
    for (let at = 0; at < moved.length; at += 8) {
      if (moved[at] === 0) {
        movedFloats[at + 2] = (at / 8) % 2 === 0 ? low! : high!;
        movedFloats[at + 4] = (at / 8) % 2 === 0 ? high! : low!;
      }
    }
    presenter.writeWords(curves, moved);
    presenter.indexTrims();

    expect(word()).toBe(slot.offset);
    expect(pack.host.length).toBe(pack.host[7]! + slot.offset + slot.capacity);
    expect(pack.host[pack.host[7]! + slot.offset]).toBeLessThan(slot.bands);
    expect(judge().wrong).toBe(0);
    presenter.dispose();
  });

  it('should index every trim of the parameter models again within the 1 ms of a step (A9)', () => {
    // X4's three models; the last has no face of more than eight trim curves.
    const timings: Record<string, number> = {};
    for (const name of ['hollow-box', 'ibeam', 'drinking-glass', 'step-planetary-gearbox']) {
      const pack = loaded(`${name}.table.bin.gz`, bench);
      const presenter = createBrepTablePresenter(pack);
      const samples: number[] = [];
      for (let step = 0; step < 200; step++) {
        const started = performance.now();
        for (const { sources } of pack.trims) {
          const [curves] = sources.curves;
          // One coordinate of one curve moves by a step of its last bit.
          presenter.writeWords(curves + 1, Uint32Array.of(pack.words[curves + 1]! + 1));
        }
        presenter.indexTrims();
        // The first half warms the compiler up, as the frames before a drag do.
        if (step >= 100) {
          samples.push(performance.now() - started);
        }
      }
      timings[name] = samples.sort((a, b) => a - b)[Math.floor(samples.length * 0.95)]!;
      presenter.dispose();
    }
    console.info('95th percentile of a rebuild of every trim index, ms', timings);

    // The gearbox is not a parameter model: its 11 indexed faces hold 15,071 curves, and are timed for the record.
    const { 'step-planetary-gearbox': _, ...models } = timings;
    expect(Math.max(...Object.values(models))).toBeLessThan(1);
  });
});
