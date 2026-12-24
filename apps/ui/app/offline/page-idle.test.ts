/**
 * The page's idle signal (offline PWA blueprint revision 7, OW9; L1): where `requestIdleCallback` is missing, a quiet
 * period after load, never a zero-delay timer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { quietLimit, quietPeriod, whenPageIdle } from '#offline/page-idle.js';
import type { PageIdleEnvironment } from '#offline/page-idle.js';

const environment = (loaded: boolean): PageIdleEnvironment & { target: EventTarget; load: () => void } => {
  const target = new EventTarget();
  const state = { loaded };
  return {
    target,
    isLoaded: () => state.loaded,
    setTimer: (callback, milliseconds) => {
      const timer = setTimeout(callback, milliseconds);
      return () => {
        clearTimeout(timer);
      };
    },
    load: () => {
      state.loaded = true;
      target.dispatchEvent(new Event('load'));
    },
  };
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('whenPageIdle without requestIdleCallback (OW9, L1)', () => {
  it('should wait for the quiet period, and fire by 10 s under constant input', async () => {
    const page = environment(true);
    const callback = vi.fn();
    whenPageIdle(callback, { environment: page });
    await vi.advanceTimersByTimeAsync(0);
    expect(callback).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(quietPeriod - 1);
    expect(callback).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(callback).toHaveBeenCalledOnce();

    const busy = vi.fn();
    whenPageIdle(busy, { environment: page });
    for (let elapsed = 0; elapsed < quietLimit - 500; elapsed += 500) {
      // oxlint-disable-next-line no-await-in-loop -- input arrives in turn, one event per half second.
      await vi.advanceTimersByTimeAsync(500);
      page.target.dispatchEvent(new Event(['pointerdown', 'keydown', 'scroll'][(elapsed / 500) % 3] ?? 'keydown'));
    }
    expect(busy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(busy).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(quietLimit);
    expect(busy).toHaveBeenCalledOnce();
  });

  it('should start the quiet period only after load, and run nothing once cancelled', async () => {
    const page = environment(false);
    const callback = vi.fn();
    whenPageIdle(callback, { environment: page });
    await vi.advanceTimersByTimeAsync(quietLimit * 2);
    expect(callback).not.toHaveBeenCalled();
    page.load();
    await vi.advanceTimersByTimeAsync(quietPeriod);
    expect(callback).toHaveBeenCalledOnce();

    const cancelled = vi.fn();
    const cancel = whenPageIdle(cancelled, { environment: page });
    cancel();
    await vi.advanceTimersByTimeAsync(quietLimit);
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('should use requestIdleCallback with the timeout where it exists', () => {
    const request = vi.fn((_callback: () => void, _options: IdleRequestOptions) => 7);
    const cancelIdle = vi.fn();
    const callback = vi.fn();
    const cancel = whenPageIdle(callback, {
      idleTimeout: 3000,
      environment: { ...environment(true), requestIdleCallback: request, cancelIdleCallback: cancelIdle },
    });
    expect(request).toHaveBeenCalledExactlyOnceWith(callback, { timeout: 3000 });
    cancel();
    expect(cancelIdle).toHaveBeenCalledExactlyOnceWith(7);
  });
});
