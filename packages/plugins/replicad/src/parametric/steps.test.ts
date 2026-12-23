// @vitest-environment node
/** The assembly shares the kernel's thread: it steps by the clock, and an abort is seen between two steps. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inSteps } from '#parametric/steps.js';
import type { Steps } from '#parametric/steps.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** A clock only the work moves. */
const createClock = (): { now: number } => {
  const clock = { now: 0 };
  vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
  return clock;
};

describe('inSteps', () => {
  it('returns what the work returns and leaves the thread at least every 16 ms', async () => {
    const clock = createClock();
    let since = 0;
    let longest = 0;
    let turns = 0;
    let running = true;
    // Another task of the thread, as a message of the next edit is.
    const watch = (): void => {
      longest = Math.max(longest, clock.now - since);
      since = clock.now;
      turns += 1;
      if (running) {
        setImmediate(watch);
      }
    };
    setImmediate(watch);
    const work = function* (): Steps<number> {
      let sum = 0;
      for (let piece = 0; piece < 200; piece += 1) {
        clock.now += 6;
        sum += piece;
        yield;
      }
      return sum;
    };
    await expect(inSteps(work(), new AbortController().signal)).resolves.toBe(19_900);
    running = false;
    expect(turns).toBeGreaterThan(90);
    expect(longest).toBeLessThanOrEqual(16);
  });

  it('drops the work where it stands when the request is aborted', async () => {
    const clock = createClock();
    const controller = new AbortController();
    let pieces = 0;
    const endless = function* (): Steps<never> {
      for (;;) {
        pieces += 1;
        clock.now += 1;
        if (pieces === 35) {
          // The abort is a message: it is read when the step ends, not here.
          setImmediate(() => {
            controller.abort();
          });
        }
        yield;
      }
    };
    await expect(inSteps(endless(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(pieces).toBeLessThanOrEqual(35 + 2 * 10);
  });

  it('passes on a fault of the work', async () => {
    const faulty = function* (): Steps<never> {
      yield;
      throw new Error('fault');
    };
    await expect(inSteps(faulty(), new AbortController().signal)).rejects.toThrow('fault');
  });
});
