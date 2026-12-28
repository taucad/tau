// @vitest-environment node
/* What a table's size decides (BRep WGSL blueprint, W41b): where it is read, and how its pack reaches the device. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StorageBufferAttribute } from 'three/webgpu';
import { brepTablePageBytes, startBrepTableLoad } from '#graphics/three/materials/brep-table-loader.js';
import { brepHostCapacity, loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTableLoad, BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import { bezierRecord, bezierTable, sweptNet } from '#graphics/three/materials/brep-table.test-utils.js';
import type { BrepTableUpload, BrepTableUploadBackend } from '#graphics/three/materials/brep-table-upload.js';
import type { BrepTableWorkerClient } from '#graphics/three/materials/brep-table-worker-client.js';

const contentOf = (faces: number): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    bezierTable(
      bezierRecord(
        [6, 3],
        Array.from({ length: 200 }, () => sweptNet(0.01)),
      ).words,
      faces,
    ).bytes,
  );
const small = contentOf(1);
const large = contentOf(40);

type TestBuffer = { label: string; words: Uint32Array<ArrayBuffer>; isDestroyed: boolean; destroy: () => void };

/** A device whose buffers can be read, and Three's record of what belongs to an attribute. */
const createBackend = (): Readonly<{
  backend: BrepTableUploadBackend;
  buffers: TestBuffer[];
  writes: number[];
  /** What the device answers, later, for a buffer it has no memory for. */
  memory: { failure: string | undefined };
}> => {
  const buffers: TestBuffer[] = [];
  const writes: number[] = [];
  const memory = { failure: undefined as string | undefined };
  const records = new Map<StorageBufferAttribute, { buffer?: TestBuffer }>();
  const backend = {
    device: {
      createBuffer({ label, size }: { label: string; size: number }) {
        const buffer: TestBuffer = {
          label,
          words: new Uint32Array(size / 4),
          isDestroyed: false,
          destroy() {
            this.isDestroyed = true;
          },
        };
        buffers.push(buffer);
        return buffer;
      },
      pushErrorScope: () => undefined,
      popErrorScope: async () => (memory.failure === undefined ? undefined : { message: memory.failure }),
      queue: {
        writeBuffer(buffer: TestBuffer, offset: number, data: Uint32Array) {
          buffer.words.set(data, offset / 4);
          writes.push(data.byteLength);
        },
      },
    },
    get(attribute: StorageBufferAttribute) {
      const record = records.get(attribute) ?? {};
      records.set(attribute, record);
      return record;
    },
  };
  return { backend: backend as unknown as BrepTableUploadBackend, buffers, writes, memory };
};

/** A worker that answers with the page's own loader when it is told to. */
const createClient = () => {
  const waiting = new Map<Uint8Array<ArrayBuffer>, Readonly<{ load: () => void; unavailable: () => void }>>();
  const client: BrepTableWorkerClient = {
    warm: () => undefined,
    load(bytes, options, on) {
      waiting.set(bytes, {
        load() {
          on.load(loadBrepTable(bytes, options));
        },
        unavailable: on.unavailable,
      });
      return () => waiting.delete(bytes);
    },
    check: async () => undefined,
    edges: () => () => undefined,
  };
  return { client, waiting };
};

const loaded = async (
  input: Omit<Parameters<typeof startBrepTableLoad>[0], 'options'> & Readonly<{ shown?: BrepTablePack }>,
  drive?: () => void,
): Promise<Readonly<{ load: BrepTableLoad; upload?: BrepTableUpload }>> =>
  new Promise((resolve) => {
    startBrepTableLoad({ ...input, options: { shown: input.shown } }, (load, upload) => {
      resolve({ load, upload });
    });
    drive?.();
  });

describe('startBrepTableLoad', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should load a small table before it returns, on the page, and leave its upload to the draw', () => {
    const { client, waiting } = createClient();
    const { backend, buffers } = createBackend();
    const onLoad = vi.fn<(load: BrepTableLoad, upload?: BrepTableUpload) => void>();
    // However long this machine takes over the first slice.
    vi.spyOn(performance, 'now').mockReturnValue(0);
    expect(small.byteLength).toBeLessThanOrEqual(brepTablePageBytes);
    startBrepTableLoad({ content: small, options: {}, backend, client }, onLoad);
    expect(onLoad).toHaveBeenCalledOnce();
    expect(onLoad.mock.calls[0]![0].ok).toBe(true);
    expect(onLoad.mock.calls[0]![1]).toBeUndefined();
    expect(waiting.size + buffers.length).toBe(0);
  });

  it.each(['load', 'unavailable'] as const)(
    'should upload a large pack in steps before it reports it, when the worker answers %s',
    async (answer) => {
      const { client, waiting } = createClient();
      const { backend, buffers, writes } = createBackend();
      const { load, upload } = await loaded({ content: large, backend, client }, () => {
        waiting.get(large)![answer]();
      });
      if (!load.ok || upload === undefined) {
        throw new Error('not loaded');
      }
      const { pack } = load;
      expect(Math.max(...writes)).toBeLessThanOrEqual(2 ** 20);
      expect(writes.length).toBeGreaterThan(2);
      expect(buffers.map(({ words }) => words.length)).toEqual([pack.words.length, brepHostCapacity(pack.host.length)]);
      expect(buffers[0]!.words).toEqual(pack.words);
      expect(buffers[1]!.words.subarray(0, pack.host.length)).toEqual(pack.host);
      expect(backend.get(upload.words).buffer).toBe(buffers[0]);
      expect(backend.get(upload.host).buffer).toBe(buffers[1]);
      // The presenter's array is its own, as when it copies the pack.
      expect(upload.words.array).toEqual(pack.words);
      expect(upload.words.array).not.toBe(pack.words);
    },
  );

  it('should not upload again what is on screen', async () => {
    const { client, waiting } = createClient();
    const { backend, buffers } = createBackend();
    const shown = loadBrepTable(large);
    if (!shown.ok) {
      throw new Error('not loaded');
    }
    const again = new Uint8Array(large);
    const { load, upload } = await loaded({ content: again, backend, client, shown: shown.pack }, () => {
      waiting.get(again)!.load();
    });
    expect(load.ok && load.pack).toBe(shown.pack);
    expect(upload).toBeUndefined();
    expect(buffers).toEqual([]);
  });

  it('should free the buffers of an upload cancelled between two steps, and report nothing', async () => {
    const { client, waiting } = createClient();
    const { backend, buffers } = createBackend();
    // Every reading of the clock is a slice later.
    let time = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      time += 100;
      return time;
    });
    const onLoad = vi.fn<() => void>();
    const cancel = startBrepTableLoad({ content: large, options: {}, backend, client }, onLoad);
    waiting.get(large)!.load();
    expect(buffers).toHaveLength(1);
    cancel();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(onLoad).not.toHaveBeenCalled();
    expect(buffers.map(({ isDestroyed }) => isDestroyed)).toEqual([true]);
  });

  it('should refuse a pack the device has no memory for', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { client, waiting } = createClient();
    const { backend } = createBackend();
    vi.spyOn(backend.device, 'createBuffer').mockImplementation(() => {
      throw new RangeError('createBuffer failed');
    });
    const { load } = await loaded({ content: large, backend, client }, () => {
      waiting.get(large)!.load();
    });
    expect(load).toMatchObject({ ok: false, refusal: { code: 'BREP_TABLE_LOAD_FAILED' } });
  });

  it('should refuse a pack the device says later it had no memory for, and free its buffers', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { client, waiting } = createClient();
    const { backend, buffers, memory } = createBackend();
    memory.failure = 'out of memory';
    const { load, upload } = await loaded({ content: large, backend, client }, () => {
      waiting.get(large)!.load();
    });
    expect(load).toMatchObject({ ok: false, refusal: { code: 'BREP_TABLE_LOAD_FAILED' } });
    expect(upload).toBeUndefined();
    expect(buffers.map(({ isDestroyed }) => isDestroyed)).toEqual([true, true]);
  });

  it('should free an upload cancelled while the device has not answered, and report nothing', async () => {
    const { client, waiting } = createClient();
    const { backend, buffers } = createBackend();
    // Every step in one slice.
    vi.spyOn(performance, 'now').mockReturnValue(0);
    const onLoad = vi.fn<() => void>();
    const cancel = startBrepTableLoad({ content: large, options: {}, backend, client }, onLoad);
    waiting.get(large)!.load();
    expect(buffers.map(({ isDestroyed }) => isDestroyed)).toEqual([false, false]);
    cancel();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(onLoad).not.toHaveBeenCalled();
    expect(buffers.map(({ isDestroyed }) => isDestroyed)).toEqual([true, true]);
  });
});

describe('a presenter given an upload', () => {
  it('should take its buffers over, and free them when another takes their place and when it ends', async () => {
    const { client, waiting } = createClient();
    const { backend, buffers } = createBackend();
    const next = async (content: Uint8Array<ArrayBuffer>) => {
      const { load, upload } = await loaded({ content, backend, client }, () => {
        waiting.get(content)!.load();
      });
      if (!load.ok) {
        throw new Error('not loaded');
      }
      return [load.pack, upload] as const;
    };
    const presenter = createBrepTablePresenter(...(await next(large)));
    const freed = (): number[] => buffers.flatMap(({ isDestroyed }, index) => (isDestroyed ? [index] : []));
    expect(freed()).toEqual([]);
    const [pack, upload] = await next(new Uint8Array(large));
    presenter.replace(pack, upload);
    expect(presenter.pack()).toBe(pack);
    expect(freed()).toEqual([0, 1]);
    // An edit before the first draw is on the device, which Three would have left as it found it.
    const edit = Uint32Array.of(pack.words.at(-1)! + 1);
    presenter.writeWords(pack.words.length - 1, edit);
    expect(buffers[2]!.words.at(-1)).toBe(edit[0]);
    expect(upload!.words.updateRanges).toEqual([]);
    presenter.dispose();
    expect(freed()).toEqual([0, 1, 2, 3]);
  });
});
