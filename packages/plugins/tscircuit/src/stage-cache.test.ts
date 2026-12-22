import { describe, expect, it, vi } from 'vitest';

import { StageCache } from '#stage-cache.js';

const stage = (byteLength: number) => async () => ({ byteLength });

describe('StageCache', () => {
  it('should drop the least recently used stages beyond its budget', async () => {
    const cache = new StageCache(100);
    await cache.set('a', stage(40));
    await cache.set('b', stage(40));
    await cache.get('a');
    await cache.set('c', stage(40));

    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.get('c')).toBeDefined();
    expect(cache.byteLength).toBe(80);
  });

  it('should hold one stage larger than its budget, and only that one', async () => {
    const cache = new StageCache(100);
    await cache.set('a', stage(40));
    await cache.set('large', stage(400));
    expect(cache.byteLength).toBe(400);

    await cache.set('b', stage(40));
    expect(cache.get('large')).toBeUndefined();
    expect(cache.byteLength).toBe(40);
  });

  it('should share one computation between concurrent requests and drop a failed one', async () => {
    const cache = new StageCache(100);
    const compute = vi.fn(async (): Promise<{ byteLength: number }> => {
      throw new Error('cancelled');
    });
    const computed = cache.set('a', compute);
    const shared = cache.get('a');
    await expect(computed).rejects.toThrow('cancelled');
    await expect(shared).rejects.toThrow('cancelled');
    expect(compute).toHaveBeenCalledTimes(1);
    expect(cache.get('a')).toBeUndefined();
  });

  it('should forget a stage only while its key still holds it', async () => {
    const cache = new StageCache(100);
    const first = await cache.set('a', stage(10));
    const second = await cache.set('a', stage(10));
    cache.forget('a', first);
    expect(await cache.get('a')).toBe(second);
    cache.forget('a', second);
    expect(cache.get('a')).toBeUndefined();
  });

  it('should compute a stage to reuse once, and again for a request whose shared computation failed', async () => {
    const cache = new StageCache(100);
    const compute = vi.fn(stage(10));
    const first = await cache.reuse('a', compute);
    expect(await cache.reuse('a', compute)).toBe(first);
    expect(compute).toHaveBeenCalledTimes(1);

    const cancelled = cache.reuse('b', async () => {
      throw new Error('cancelled');
    });
    const other = cache.reuse('b', compute);
    await expect(cancelled).rejects.toThrow('cancelled');
    expect(await other).toEqual({ byteLength: 10 });
    expect(await cache.get('b')).toBe(await other);
  });
});
