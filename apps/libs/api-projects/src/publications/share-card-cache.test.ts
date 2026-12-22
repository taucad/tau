import { ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ShareCardCache } from '#publications/share-card-cache.js';

type Card = Uint8Array<ArrayBuffer>;

const card = (value: number): Card => new Uint8Array([value]);

describe('ShareCardCache', () => {
  it('should render a card once for concurrent and later requests', async () => {
    const cache = new ShareCardCache();
    const render = vi.fn(async () => card(1));

    await Promise.all([cache.get('a', render), cache.get('a', render)]);
    await expect(cache.get('a', render)).resolves.toEqual(card(1));

    expect(render).toHaveBeenCalledOnce();
  });

  it('should drop the least recently used card first', async () => {
    const cache = new ShareCardCache();
    const render = vi.fn(async () => card(1));
    await cache.get('first', render);
    await cache.get('second', render);
    for (let index = 0; index < 31; index++) {
      // oxlint-disable-next-line no-await-in-loop -- the order of use is what is tested.
      await cache.get('first', render);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await cache.get(`filler-${index}`, render);
    }
    render.mockClear();

    await cache.get('first', render);
    expect(render).not.toHaveBeenCalled();
    await cache.get('second', render);
    expect(render).toHaveBeenCalledOnce();
  });

  it('should render two at a time, queue sixteen and refuse the next', async () => {
    const cache = new ShareCardCache();
    const finish: Array<() => void> = [];
    const render = vi.fn(
      async () =>
        new Promise<Card>((resolve) => {
          finish.push(() => {
            resolve(card(1));
          });
        }),
    );
    const admitted = Array.from({ length: 18 }, async (_, index) => cache.get(`card-${index}`, render));

    await expect(cache.get('one-too-many', render)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(render).toHaveBeenCalledTimes(2);

    for (let index = 0; index < admitted.length; index++) {
      // oxlint-disable-next-line no-await-in-loop -- each render starts when an earlier one ends.
      await vi.waitFor(() => {
        expect(finish.length).toBeGreaterThan(index);
      });
      finish[index]?.();
    }
    await expect(Promise.all(admitted)).resolves.toHaveLength(18);
  });

  it('should give a failed render’s place back and not hold its result', async () => {
    const cache = new ShareCardCache();
    const failing = async (): Promise<Card> => {
      throw new Error('storage');
    };
    for (let index = 0; index < 3; index++) {
      // oxlint-disable-next-line no-await-in-loop -- one failure after another.
      await expect(cache.get('a', failing)).rejects.toThrow('storage');
    }
    await expect(cache.get('a', async () => card(2))).resolves.toEqual(card(2));
  });
});
