/**
 * Digest-bearing artifacts returned by reference, and what still protects them: the action key,
 * the store's own SHA-256 verification and the generation fence.
 */
import { describe, expect, it, vi } from 'vitest';
import { actionDigest, contentDigest, digestContent } from '@taucad/cache-core';
import type { CacheCodec, ComputeAction } from '@taucad/cache-core';
import { createMemoryComputeEngine } from '#cache/memory-compute-engine.js';
import {
  _mintComputeRetention,
  _registerComputeStore,
  createComputeCapabilityHost,
} from '#cache/kernel-compute-runtime.js';
import { createResidentArtifacts } from '#cache/resident-artifacts.js';
import type {
  ComputeBinding,
  ComputeGeneration,
  ComputeStore,
  ComputeStoreEngine,
} from '#types/runtime-compute.types.js';

const mebibyte = 1024 * 1024;
const { signal } = new AbortController();
const generation = 1 as ComputeGeneration;
const digestText = (value: number): string => `sha256:${String(value).padStart(64, '0')}`;
const actionName = (value: number) => actionDigest({ value: digestText(value) });
const contentName = contentDigest({ value: digestText(9) });

type Render = {
  success: true;
  issues: string[];
  data: { mimeType: string; content: Uint8Array<ArrayBuffer>; digest?: string };
};

const render = (value: number, digest?: string): Render => ({
  success: true,
  issues: [`issue ${value}`],
  data: {
    mimeType: 'model/gltf-binary',
    content: new Uint8Array(64).fill(value),
    ...(digest === undefined ? {} : { digest }),
  },
});

const action = (value: number): ComputeAction => ({
  schemaVersion: 1,
  namespace: 'test.resident',
  producer: { id: 'test-kernel', version: '1', implementationAssets: [] },
  operation: 'render',
  inputs: [],
  arguments: { value },
  environment: {},
  codec: { id: 'test.render', version: '1' },
});

const createCodec = () => {
  const counts = { decoded: 0 };
  const codec: CacheCodec<Render> = {
    id: 'test.render',
    version: '1',
    mediaType: 'application/json',
    encode: ({ value }) =>
      new TextEncoder().encode(
        JSON.stringify({
          ...value,
          data: { ...value.data, content: [...value.data.content] },
        }),
      ),
    decode({ bytes }) {
      counts.decoded += 1;
      const value = JSON.parse(new TextDecoder().decode(bytes)) as Omit<Render, 'data'> & {
        data: Omit<Render['data'], 'content'> & { content: number[] };
      };
      return {
        ...value,
        data: { ...value.data, content: new Uint8Array(value.data.content) },
      };
    },
  };
  return { codec, counts };
};

const createHost = (binding: ComputeBinding) => {
  const { codec, counts } = createCodec();
  let stored = 0;
  const host = createComputeCapabilityHost({
    binding,
    workspace: 'w',
    onPublicationSettled({ status }) {
      stored += status === 'stored' ? 1 : 0;
    },
  });
  const evaluate = async (value: number, compute: () => Promise<Render>) => {
    const capability = host.capability(signal);
    if (capability.status !== 'on') {
      throw new Error('Expected an on capability.');
    }
    return capability.evaluate({
      action: action(value),
      codec,
      policy: 'best-effort',
      compute,
    });
  };
  /** Evaluate, deliver, and wait until the store holds the result. */
  const publish = async (value: number, result: Render) => {
    const before = stored;
    const evaluated = await evaluate(value, async () => result);
    host.permitPublication();
    await vi.waitFor(() => {
      expect(stored).toBe(before + 1);
    });
    return evaluated;
  };
  const absent = async (): Promise<Render> => {
    throw new Error('A hit must not compute.');
  };
  return { host, counts, evaluate, publish, absent };
};

const durable = (wrap: (engine: ComputeStoreEngine) => ComputeStoreEngine = (engine) => engine) => {
  const backing = createMemoryComputeEngine({ maxBytes: 256 * mebibyte });
  return (): ComputeBinding => ({
    mode: 'durable',
    store: _registerComputeStore({
      spec: Object.freeze({}) as ComputeStore,
      engine: wrap(backing.engine),
      workspace: 'w',
      control: backing.control({ workspace: 'w' }),
    }),
  });
};

describe('resident artifacts', () => {
  it('should return a digest-bearing artifact by reference, without reading or decoding the store', async () => {
    const { counts, evaluate, publish, absent } = createHost({
      mode: 'memory',
    });
    const computed = render(1, 'board-1');
    await publish(1, computed);
    const hit = await evaluate(1, absent);
    expect(hit.source).toBe('cache');
    expect(hit.value).toEqual(computed);
    expect(hit.value.data.content).toBe(computed.data.content);
    expect(counts.decoded).toBe(0);
  });

  it('should read an artifact without a digest from the store, in bytes of its own', async () => {
    const { counts, evaluate, publish, absent } = createHost({
      mode: 'memory',
    });
    const computed = render(1);
    await publish(1, computed);
    const hit = await evaluate(1, absent);
    expect(hit.value).toEqual(computed);
    expect(hit.value.data.content).not.toBe(computed.data.content);
    expect(counts.decoded).toBe(1);
  });

  it('should serve each action its own artifact when a kernel gives two of them one digest', async () => {
    const { evaluate, publish, absent } = createHost({ mode: 'memory' });
    await publish(1, render(1, 'same'));
    await publish(2, render(2, 'same'));
    const [first, second] = [await evaluate(1, absent), await evaluate(2, absent)];
    expect(first.value).toEqual(render(1, 'same'));
    expect(second.value).toEqual(render(2, 'same'));
  });

  it('should hold the value whose publication the store acknowledged when an action was computed twice', async () => {
    const { host, evaluate, absent } = createHost({ mode: 'memory' });
    const [first, second] = [render(1, 'first'), render(2, 'second')];
    await evaluate(1, async () => first);
    // Nothing is delivered yet, so the store does not answer it.
    await evaluate(1, async () => second);
    host.permitPublication();
    const hit = await vi.waitFor(async () => evaluate(1, absent));
    expect(hit.source).toBe('cache');
    const bytes = createCodec().codec.encode({ value: first, signal }) as Uint8Array<ArrayBuffer>;
    expect(hit).toMatchObject({ contentDigest: await digestContent({ bytes }) });
    expect(hit.value).toEqual(first);
  });

  it('should not hold an artifact the store did not take', async () => {
    const { host, evaluate } = createHost({ mode: 'memory' });
    await evaluate(1, async () => render(1, 'board-1'));
    await host.control!.clear({});
    host.permitPublication();
    const again = await evaluate(1, async () => render(2, 'board-2'));
    expect(again).toMatchObject({ source: 'computed', value: render(2, 'board-2') });
  });

  it('should not let a caller change what the next hit sees outside the shared bytes', async () => {
    const { evaluate, publish, absent } = createHost({ mode: 'memory' });
    await publish(1, render(1, 'board-1'));
    const first = await evaluate(1, absent);
    first.value.issues.push('added by a caller');
    first.value.data.mimeType = 'changed';
    const second = await evaluate(1, absent);
    expect(second.value).toEqual(render(1, 'board-1'));
  });

  it('should keep an artifact read from a persistent store after verifying it once', async () => {
    const binding = durable();
    const first = createHost(binding());
    await first.publish(1, render(1, 'board-1'));
    const restarted = createHost(binding());
    const loaded = await restarted.evaluate(1, restarted.absent);
    expect(loaded).toMatchObject({
      source: 'cache',
      value: render(1, 'board-1'),
    });
    expect(restarted.counts.decoded).toBe(1);
    const again = await restarted.evaluate(1, restarted.absent);
    expect(again.value).toEqual(render(1, 'board-1'));
    expect(restarted.counts.decoded).toBe(1);
  });

  it('should compute again when a persistent store returns altered bytes under a valid digest field', async () => {
    let isTampering = false;
    const binding = durable((engine) => ({
      open: async (input) => {
        const session = await engine.open(input);
        return {
          ...session,
          get generation() {
            return session.generation;
          },
          async get(request) {
            const result = await session.get(request);
            if (!isTampering || result.status !== 'ok') {
              return result;
            }
            return {
              ...result,
              entries: result.entries.map((entry) => {
                // The kernel's digest still reads `board-1`; one byte of the content does not match it.
                const text = new TextDecoder().decode(entry.bytes).replace('[1,', '[7,');
                return { ...entry, bytes: new TextEncoder().encode(text) };
              }),
            };
          },
        };
      },
    }));
    const first = createHost(binding());
    await first.publish(1, render(1, 'board-1'));
    isTampering = true;
    const restarted = createHost(binding());
    const result = await restarted.evaluate(1, async () => render(1, 'board-1'));
    expect(result.source).toBe('computed');
    expect(result.value).toEqual(render(1, 'board-1'));
  });

  it('should compute again after the store is cleared', async () => {
    const { host, evaluate, publish } = createHost({ mode: 'memory' });
    await publish(1, render(1, 'board-1'));
    await host.control!.clear({});
    const result = await evaluate(1, async () => render(1, 'board-1'));
    expect(result.source).toBe('computed');
  });

  it('should refuse required work an artifact that only this worker holds', async () => {
    const { host, publish } = createHost({ mode: 'memory' });
    await publish(1, render(1, 'board-1'));
    const capability = host.capability(signal);
    if (capability.status !== 'on') {
      throw new Error('Expected an on capability.');
    }
    await expect(
      capability.evaluate({
        action: action(1),
        codec: createCodec().codec,
        policy: 'required',
        retention: _mintComputeRetention({ name: 'job' }),
        compute: async () => render(1, 'board-1'),
      }),
    ).rejects.toThrow(/durab/iu);
  });

  describe('bounds', () => {
    const createHolder = (maxBytes: number) => {
      const residents = createResidentArtifacts(maxBytes);
      const hold = (value: number, size = 64): void => {
        const artifact = render(value, `d${value}`);
        // A view of a buffer keeps all of it.
        artifact.data.content = new Uint8Array(new ArrayBuffer(size), 0, 16);
        residents.admit(actionName(value), { value: artifact, contentDigest: contentName, generation });
      };
      const isHeld = (value: number): boolean => residents.get(actionName(value), generation) !== undefined;
      return { hold, isHeld };
    };

    it('should drop the least recently used artifact beyond the bytes their buffers take', () => {
      const { hold, isHeld } = createHolder(128);
      hold(1);
      hold(2);
      expect(isHeld(1)).toBe(true);
      hold(3);
      expect([1, 2, 3].map((value) => isHeld(value))).toEqual([true, false, true]);
    });

    it('should not keep an artifact larger than its bytes, nor drop others for it', () => {
      const { hold, isHeld } = createHolder(100);
      hold(1);
      hold(2, 101);
      expect([1, 2].map((value) => isHeld(value))).toEqual([true, false]);
    });
  });
});
