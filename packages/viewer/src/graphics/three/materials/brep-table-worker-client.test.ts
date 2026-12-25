// @vitest-environment node
/*
 * The table worker against the page's own loader (BRep WGSL blueprint, W41b): the same result byte for byte, whatever
 * the content, through the worker's real module and messages cloned as a browser clones them.
 */
import { globSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyDemotions, checkArrivedTable } from '@taucad/brep-lift-core/check';
import { readFaceTable, readParametricArtifact } from '@taucad/brep-table-core';
import { brepTableEdgeAnchorSteps } from '#graphics/three/materials/brep-table-edge-anchors.js';
import { finishSteps } from '#graphics/three/materials/brep-table-grids.js';
import { startBrepTableEdgeAnchors, startBrepTableLoad } from '#graphics/three/materials/brep-table-loader.js';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTableLoad, LoadBrepTableOptions } from '#graphics/three/materials/brep-table-pack.js';
import {
  brepTableWorkerIdleMilliseconds,
  brepTableWorkerSilentMilliseconds,
  createBrepTableWorkerClient,
} from '#graphics/three/materials/brep-table-worker-client.js';
import type { BrepTableWorkerClient } from '#graphics/three/materials/brep-table-worker-client.js';
import { workersBooted, workerStarter } from '#graphics/three/materials/brep-table-worker.test-utils.js';
import { bezierRecord, bezierTable, sweptNet } from '#graphics/three/materials/brep-table.test-utils.js';

const viewer = join(import.meta.dirname, '../../../..');
const bytesOf = (path: string): Uint8Array<ArrayBuffer> => new Uint8Array(gunzipSync(readFileSync(join(viewer, path))));
const own = 'src/graphics/three/materials/brep-table-fixtures';
const contents = [
  ...globSync('../core/brep-table/src/fixtures/{corpus,artifact}/{positive,negative}/*.gz', { cwd: viewer }),
  ...globSync(`${own}/*.gz`, { cwd: viewer }),
  ...globSync('src/bench/brep-gh/fixtures/*.table.bin.gz', { cwd: viewer }),
].toSorted();

const load = async (
  client: BrepTableWorkerClient,
  bytes: Uint8Array<ArrayBuffer>,
  options: LoadBrepTableOptions = {},
): Promise<BrepTableLoad | undefined> =>
  new Promise((resolve) => {
    client.load(bytes, options, {
      load: resolve,
      unavailable() {
        resolve(undefined);
      },
    });
  });

/** A load without its time and its tables' functions, which no comparison can read. */
const plain = (result: BrepTableLoad | undefined): unknown => {
  if (result === undefined || !result.ok) {
    return result?.refusal;
  }
  const { pack, table, artifact } = result;
  const tableOf = ({ header, bodyOffset, bytes, surfaceBlock, linesBlock }: typeof table): unknown => ({
    header,
    bodyOffset,
    bytes: bytes.byteLength,
    surfaceBlock,
    linesBlock,
  });
  return {
    pack: { ...pack, table: tableOf(pack.table) },
    table: tableOf(table),
    artifact: artifact && { ...artifact, table: tableOf(artifact.table) },
  };
};

const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 60);
  });

describe('the BRep table worker', () => {
  afterEach(async () => {
    vi.useRealTimers();
    await workersBooted();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('should load every committed table and artifact, sound or not, to the page loader’s result', async () => {
    const { start, started } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    let [drawn, refused, artifacts] = [0, 0, 0];
    expect(contents.length).toBeGreaterThan(60);
    for (const path of contents) {
      const bytes = bytesOf(path);
      // oxlint-disable-next-line no-await-in-loop -- One table after another.
      const [result, expected] = [await load(client, bytes), loadBrepTable(bytes)];
      expect(plain(result), path).toEqual(plain(expected));
      drawn += Number(expected.ok);
      refused += Number(!expected.ok);
      artifacts += Number(expected.ok && expected.artifact !== undefined);
      if (result?.ok === true) {
        // Over the page's own bytes, and not a copy that doubles them.
        expect(result.table.bytes).toBe(bytes);
        expect(result.pack.table).toBe(result.table);
        expect(result.artifact?.table ?? result.table).toBe(result.table);
      }
    }
    expect(Math.min(drawn, refused, artifacts)).toBeGreaterThan(3);
    // One worker for all of them.
    expect(started).toHaveLength(1);
  }, 60_000);

  it('should load bytes that are not aligned in their buffer', async () => {
    const bytes = bytesOf(`${own}/hollow-box.tpa0.gz`);
    const shifted = new Uint8Array(bytes.byteLength + 1).subarray(1);
    shifted.set(bytes);
    const result = await load(createBrepTableWorkerClient(workerStarter().start), shifted);
    expect(plain(result)).toEqual(plain(loadBrepTable(bytes)));
    expect(shifted).toEqual(bytes);
  });

  it('should refuse by the limits of the device, which a page holds in an object that cannot be posted', async () => {
    const bytes = bytesOf(`${own}/hollow-box.0.tft1.gz`);
    class SupportedLimits {
      // A getter of the prototype and a function: neither survives a clone.
      public readonly other = (): void => undefined;
      public get maxBufferSize(): number {
        return 1024;
      }
    }
    const result = await load(createBrepTableWorkerClient(workerStarter().start), bytes, {
      limits: new SupportedLimits(),
    });
    expect(plain(result)).toEqual(plain(loadBrepTable(bytes, { limits: { maxBufferSize: 1024 } })));
    expect(result).toMatchObject({ ok: false, refusal: { code: 'TABLE_OVER_BUDGET' } });
  });

  it('should answer the pack on screen for its table with a program, and pack another table of its size', async () => {
    const { start, started } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    const shown = loadBrepTable(bytesOf(`${own}/hollow-box.tpa0.gz`));
    if (!shown.ok) {
      throw new Error(shown.refusal.message);
    }
    const attached = await load(client, bytesOf(`${own}/hollow-box.tpa0.gz`), { shown: shown.pack });
    expect(attached).toMatchObject({ ok: true, artifact: { capability: 'traced' } });
    expect(attached?.ok === true && attached.pack).toBe(shown.pack);
    await settle();
    expect(started[0]!.messages).toEqual(['ready', 'like', 'dropped']);

    // One word of a colour: the size and the bounds stay.
    const recoloured = new Uint8Array(shown.table.bytes);
    const read = readParametricArtifact(recoloured);
    if (!read.ok) {
      throw new Error(read.issues[0].code);
    }
    read.value.table.floats(-1, 'materials')[0] = 0.123;
    const packed = await load(client, recoloured, { shown: shown.pack });
    expect(plain(packed)).toEqual(plain(loadBrepTable(recoloured)));
    expect(packed?.ok === true && packed.pack).not.toBe(shown.pack);
    expect(started[0]!.messages).toEqual(['ready', 'like', 'dropped', 'like', 'loaded']);
  });

  it('should drop cancelled loads, before and after they are sent, and load the last on the same worker', async () => {
    const { start, started } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    const large = new Uint8Array(
      bezierTable(
        bezierRecord(
          [6, 3],
          Array.from({ length: 400 }, () => sweptNet(0.01)),
        ).words,
        20,
      ).bytes,
    );
    const on = { load: vi.fn<(result: BrepTableLoad) => void>(), unavailable: vi.fn<() => void>() };
    client.load(large, {}, on)();
    const cancels = [0, 1, 2].map(() => client.load(large, {}, on));
    // The bytes are over one step: a load is sent some slices after it starts.
    await vi.waitFor(
      () => {
        expect(started[0]!.requests.filter((type) => type === 'load').length).toBeGreaterThanOrEqual(3);
      },
      { interval: 1 },
    );
    for (const cancel of cancels) {
      cancel();
      cancel();
    }
    const last = bytesOf(`${own}/ibeam.0.tft1.gz`);
    expect(plain(await load(client, last))).toEqual(plain(loadBrepTable(last)));
    expect(on.load).not.toHaveBeenCalled();
    expect(on.unavailable).not.toHaveBeenCalled();
    expect(started).toHaveLength(1);
    // The worker spent no time on the packs nobody waits for.
    expect(started[0]!.messages.filter((type) => type === 'loaded').length).toBeLessThanOrEqual(1);
  });

  it('should hand every load back when the worker stops, start a new one for the next, and none after one that never answered', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const bytes = bytesOf(`${own}/ibeam.0.tft1.gz`);
    const { start, started } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    expect(await load(client, bytes)).toMatchObject({ ok: true });
    const lost = [load(client, bytes), load(client, bytes)];
    started[0]!.crash();
    expect(await Promise.all(lost)).toEqual([undefined, undefined]);
    expect(started[0]!.isTerminated()).toBe(true);
    expect(await load(client, bytes)).toMatchObject({ ok: true });
    expect(started).toHaveLength(2);

    const blocked = workerStarter();
    const blockedClient = createBrepTableWorkerClient(blocked.start);
    const first = load(blockedClient, bytes);
    blocked.started[0]!.crash();
    expect([await first, await load(blockedClient, bytes)]).toEqual([undefined, undefined]);
    expect(blocked.started).toHaveLength(1);
  });

  it.each([
    { how: 'is absent', start: () => undefined },
    {
      how: 'throws',
      start() {
        throw new Error('blocked by a policy');
      },
    },
  ])('should hand the load back when the worker $how', async ({ start }) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const client = createBrepTableWorkerClient(start);
    expect(await load(client, new Uint8Array(16))).toBeUndefined();
  });

  it('should refuse a load that throws in the worker as the page loader does, and take the next', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bytes = bytesOf(`${own}/ibeam.0.tft1.gz`);
    const { start } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    await load(client, bytes);
    const allocate = vi.spyOn(globalThis, 'Uint32Array').mockImplementation(function fail() {
      throw new RangeError('Array buffer allocation failed');
    });
    const failed = await load(client, bytes);
    allocate.mockRestore();
    expect(failed).toMatchObject({
      ok: false,
      refusal: { code: 'BREP_TABLE_LOAD_FAILED', message: 'loading it failed: Array buffer allocation failed' },
    });
    expect(logged).toHaveBeenCalled();
    expect(await load(client, bytes)).toMatchObject({ ok: true });
  });

  it('should hand back no load that another cancelled as the worker stopped', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const bytes = bytesOf(`${own}/ibeam.0.tft1.gz`);
    const { start, started } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    const handedBack: string[] = [];
    let cancelSecond = (): void => undefined;
    const loadAs = (name: string): (() => void) =>
      client.load(
        bytes,
        {},
        {
          load: () => undefined,
          unavailable() {
            handedBack.push(name);
            cancelSecond();
          },
        },
      );
    loadAs('first');
    cancelSecond = loadAs('second');
    started[0]!.crash();
    expect(handedBack).toEqual(['first']);
  });

  it.each(['before', 'after'] as const)(
    'should reject a check that cannot be posted, %s the worker answered, and leave the other requests alone',
    async (when) => {
      const { start, started } = workerStarter();
      const client = createBrepTableWorkerClient(start);
      const bytes = bytesOf(`${own}/ibeam.0.tft1.gz`);
      if (when === 'after') {
        await load(client, bytes);
      }
      const other = load(client, bytes);
      const input = { previous: bytes, arrived: bytes, demotions: {} };
      await expect(client.check({ ...input, changed: Object.fromEntries([['/width', () => 1]]) })).rejects.toThrow(
        expect.objectContaining({ name: 'DataCloneError' }),
      );
      expect(await other).toMatchObject({ ok: true });
      expect(await load(client, bytes)).toMatchObject({ ok: true });
      expect(started.map((worker) => worker.isTerminated())).toEqual([false]);
    },
  );

  it('should give up a worker that says nothing, load on the page once, and drop what it says later', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { start, started } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    // Over the size that is read on the page.
    const bytes = bytesOf('src/bench/brep-gh/fixtures/spur-gearbox.table.bin.gz');
    vi.useFakeTimers();
    client.warm();
    const speak = started[0]!.hush();
    await started[0]!.booted;
    const onLoad = vi.fn<(result: BrepTableLoad) => void>();
    startBrepTableLoad({ content: bytes, options: {}, client }, onLoad);
    await vi.advanceTimersByTimeAsync(brepTableWorkerSilentMilliseconds - 1000);
    expect(started[0]!.messages).toEqual(['ready', 'loaded']);
    expect(onLoad).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(onLoad).toHaveBeenCalledOnce();
    speak();
    await vi.advanceTimersByTimeAsync(brepTableWorkerSilentMilliseconds * 3);
    expect(onLoad).toHaveBeenCalledOnce();
    expect(plain(onLoad.mock.calls[0]![0])).toEqual(plain(loadBrepTable(bytes)));
    expect(started[0]!.isTerminated()).toBe(true);
    expect(warned).toHaveBeenCalled();
    // Its script never ran, as far as the page knows: the next load does not wait for another.
    expect(await load(client, bytes)).toBeUndefined();
    expect(started).toHaveLength(1);
  }, 20_000);

  it('should count the silence from the first request a worker left unanswered, whatever is cancelled and asked since', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { start, started } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    const bytes = bytesOf(`${own}/ibeam.0.tft1.gz`);
    await load(client, bytes);
    vi.useFakeTimers();
    const on = { load: vi.fn<(result: BrepTableLoad) => void>(), unavailable: vi.fn<() => void>() };
    // A worker that answers is kept, however long the page goes on replacing its load.
    let cancel = (): void => undefined;
    const drag = async (milliseconds: number): Promise<void> => {
      for (let passed = 0; passed < milliseconds; passed += 500) {
        cancel();
        cancel = client.load(bytes, {}, on);
        // oxlint-disable-next-line no-await-in-loop -- One step of the drag after another.
        await vi.advanceTimersByTimeAsync(500);
      }
    };
    await drag(brepTableWorkerSilentMilliseconds * 2);
    expect(started[0]!.isTerminated()).toBe(false);
    started[0]!.hush();
    await drag(brepTableWorkerSilentMilliseconds + 500);
    expect(started[0]!.isTerminated()).toBe(true);
    expect(on.unavailable).toHaveBeenCalledOnce();
    // It ran once: another is started.
    vi.useRealTimers();
    expect(await load(client, bytes)).toMatchObject({ ok: true });
    expect(started).toHaveLength(2);
  });

  it('should start one worker ahead of the first load, and stop it after a minute without one', async () => {
    const { start, started } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    client.warm();
    client.warm();
    expect(await load(client, bytesOf(`${own}/ibeam.0.tft1.gz`))).toMatchObject({ ok: true });
    expect(started).toHaveLength(1);

    const unused = workerStarter();
    vi.useFakeTimers();
    createBrepTableWorkerClient(unused.start).warm();
    await unused.started[0]!.booted;
    await vi.advanceTimersByTimeAsync(brepTableWorkerIdleMilliseconds - 1);
    expect(unused.started[0]!.isTerminated()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(unused.started[0]!.isTerminated()).toBe(true);
  });

  it('should stop the worker a minute after its last request', async () => {
    const { start, started } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    const bytes = bytesOf(`${own}/ibeam.0.tft1.gz`);
    await load(client, bytes);
    vi.useFakeTimers();
    // Settling another load starts the minute over, under the fake clock.
    client.load(bytes, {}, { load: () => undefined, unavailable: () => undefined })();
    await vi.advanceTimersByTimeAsync(brepTableWorkerIdleMilliseconds - 1);
    expect(started[0]!.isTerminated()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(started[0]!.isTerminated()).toBe(true);
  });

  it('should check a program against an arrived table as checkArrivedTable does, from the bytes', async () => {
    const [previous, arrived] = [bytesOf(`${own}/ibeam.tpa0.gz`), bytesOf(`${own}/ibeam.1.tft1.gz`)];
    const manifest = JSON.parse(readFileSync(join(viewer, own, 'manifest.json'), 'utf8')) as Record<
      string,
      ReadonlyArray<Readonly<{ file: string; values: Readonly<Record<string, number>> }>>
    >;
    const point = manifest['ibeam']!.find(({ file }) => file === 'ibeam.1.tft1.gz')!;
    const changed = Object.fromEntries(Object.entries(point.values).map(([name, value]) => [`/${name}`, value]));
    const artifact = readParametricArtifact(previous);
    const table = readFaceTable(arrived);
    if (!artifact.ok || artifact.value.capability !== 'traced' || !table.ok) {
      throw new Error('the fixtures do not read');
    }
    const client = createBrepTableWorkerClient(workerStarter().start);
    const outcomes: string[] = [];
    for (const demotions of [{}, { [artifact.value.structure]: ['/beamHeight'] }]) {
      const expected = checkArrivedTable(applyDemotions(artifact.value, demotions), changed, table.value);
      // oxlint-disable-next-line no-await-in-loop -- One check after another.
      expect(await client.check({ previous, arrived, demotions, changed })).toEqual(expected);
      outcomes.push(expected.outcome);
    }
    expect(outcomes[0]).toBe('agrees');
    await expect(client.check({ previous: arrived, arrived, demotions: {}, changed })).rejects.toThrow(
      'the previous content holds no program',
    );
  });

  it('should find where the edges of every bench table run as the page does, drop a search that is cancelled, and take the next', async () => {
    const { start, started } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    const find = async (bytes: Uint8Array<ArrayBuffer>): Promise<unknown> =>
      new Promise((resolve, reject) => {
        client.edges(bytes, { anchors: resolve, failed: reject, unavailable: reject });
      });
    const bytes = bytesOf('src/bench/brep-gh/fixtures/spur-gearbox.table.bin.gz');
    const read = readFaceTable(bytes);
    if (!read.ok) {
      throw new Error(read.issues[0].code);
    }
    const expected = finishSteps(brepTableEdgeAnchorSteps(read.value));
    expect(await find(bytes)).toEqual(expected);

    // Cancelled as soon as it is sent: the worker hears of it before it searches.
    const dropped = vi.fn<() => void>();
    const { port } = started[0]!;
    const post = port.postMessage.bind(port);
    const cancelled = new Promise<void>((resolve) => {
      vi.spyOn(port, 'postMessage').mockImplementationOnce((message, transfer) => {
        post(message, transfer);
        queueMicrotask(() => {
          cancel();
          resolve();
        });
      });
    });
    const cancel = client.edges(bytes, { anchors: dropped, failed: dropped, unavailable: dropped });
    await cancelled;
    const small = bytesOf('src/bench/brep-gh/fixtures/hollow-box.table.bin.gz');
    expect(await find(small)).toHaveLength(1);
    expect(dropped).not.toHaveBeenCalled();
    await expect(find(new Uint8Array(8))).rejects.toThrow('the content is no table');
    expect(started).toHaveLength(1);
    expect(started[0]!.messages).toContain('dropped');

    const lost = vi.fn<() => void>();
    client.edges(small, { anchors: dropped, failed: dropped, unavailable: lost });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    started[0]!.crash();
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it('should find the edges of a large table in the worker, and on the page where there is none or the table is small', async () => {
    const find = async (path: string, client: BrepTableWorkerClient): Promise<number> => {
      const loaded = loadBrepTable(bytesOf(path));
      if (!loaded.ok) {
        throw new Error(loaded.refusal.message);
      }
      return new Promise((resolve) => {
        startBrepTableEdgeAnchors(
          loaded.table,
          (anchors) => {
            resolve(anchors.length);
          },
          client,
        );
      });
    };
    const large = 'src/bench/brep-gh/fixtures/spur-gearbox.table.bin.gz';
    const { start, started } = workerStarter();
    expect(await find('src/bench/brep-gh/fixtures/hollow-box.table.bin.gz', createBrepTableWorkerClient(start))).toBe(
      1,
    );
    expect(started).toHaveLength(0);
    expect(await find(large, createBrepTableWorkerClient(start))).toBe(19);
    expect(started[0]!.requests).toEqual(['edges']);
    expect(
      await find(
        large,
        createBrepTableWorkerClient(() => undefined),
      ),
    ).toBe(19);
  });

  it('should load and check tables ahead of a search that runs, which then goes on to its end', async () => {
    const { start, started } = workerStarter();
    const client = createBrepTableWorkerClient(start);
    const small = bytesOf(`${own}/ibeam.0.tft1.gz`);
    const [previous, large] = [
      bytesOf(`${own}/ibeam.tpa0.gz`),
      bytesOf('src/bench/brep-gh/fixtures/spur-gearbox.table.bin.gz'),
    ];
    await load(client, small);
    // Every slice is a few steps, however fast the machine: the search has hundreds.
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      now += 8;
      return now;
    });
    const found = new Promise((resolve, reject) => {
      client.edges(large, { anchors: resolve, failed: reject, unavailable: reject });
    });
    await vi.waitFor(() => {
      expect(started[0]!.requests).toContain('edges');
    });
    await settle();
    const loaded = load(client, small);
    const checked = client.check({ previous, arrived: small, demotions: {}, changed: {} });
    expect(await loaded).toMatchObject({ ok: true });
    expect(await checked).toMatchObject({ outcome: 'no-claim' });
    expect(started[0]!.messages).not.toContain('edges');
    const anchors = await found;
    clock.mockRestore();
    const read = readFaceTable(large);
    expect(read.ok && finishSteps(brepTableEdgeAnchorSteps(read.value))).toEqual(anchors);
  }, 20_000);

  it.each([
    { fate: 'keep a worker that searches', isHung: false },
    { fate: 'give up a worker that hangs in a search', isHung: true },
  ])(
    'should $fate for longer than the silence it is allowed',
    async ({ isHung }) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { start, started } = workerStarter();
      const client = createBrepTableWorkerClient(start);
      await load(client, bytesOf(`${own}/ibeam.0.tft1.gz`));
      vi.useFakeTimers();
      // A machine on which each step takes a slice, and each slice 40 ms.
      let now = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => {
        now += 40;
        return now;
      });
      const wait = globalThis.setTimeout;
      globalThis.setTimeout = ((run: () => void, milliseconds = 0) =>
        wait(run, Math.max(milliseconds, 40))) as typeof setTimeout;
      try {
        const outcomes: string[] = [];
        client.edges(bytesOf('src/bench/brep-gh/fixtures/spur-gearbox.table.bin.gz'), {
          anchors: () => outcomes.push('anchors'),
          failed: () => outcomes.push('failed'),
          unavailable: () => outcomes.push('unavailable'),
        });
        await vi.advanceTimersByTimeAsync(brepTableWorkerSilentMilliseconds / 2);
        if (isHung) {
          started[0]!.hush();
        }
        await vi.advanceTimersByTimeAsync(brepTableWorkerSilentMilliseconds + 1000);
        expect(outcomes).toEqual(isHung ? ['unavailable'] : []);
        expect(started[0]!.isTerminated()).toBe(isHung);
        if (!isHung) {
          await vi.advanceTimersByTimeAsync(brepTableWorkerSilentMilliseconds * 100);
          expect(outcomes).toEqual(['anchors']);
          // Nothing more is said once there is nothing to do.
          const said = started[0]!.messages.length;
          await vi.advanceTimersByTimeAsync(brepTableWorkerSilentMilliseconds);
          expect(started[0]!.messages).toHaveLength(said);
        }
      } finally {
        // Before the fake clock goes: it would leave its own behind.
        globalThis.setTimeout = wait;
      }
    },
    30_000,
  );

  it('should be the only module that opens a table without validating it', () => {
    const unchecked = '@taucad/brep-table-core/validated';
    const importers = globSync('src/**/*.{ts,tsx}', { cwd: viewer, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(viewer, join(entry.parentPath, entry.name)))
      .filter((path) => readFileSync(join(viewer, path), 'utf8').includes(`from '${unchecked}'`));
    expect(importers).toEqual(['src/graphics/three/materials/brep-table-worker-client.ts']);
  });
});
