import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCanvasResizeHold, stretchCanvas } from '#graphics/three/canvas-resize-hold.js';

afterEach(() => {
  vi.useRealTimers();
});

/**
 * A gate over a logged canvas.
 *
 * @param hasFrame - Whether the canvas has a frame to stretch; a canvas that has not mounted has none.
 */
const setup = (hasFrame: () => boolean = () => true) => {
  vi.useFakeTimers();
  const log: string[] = [];
  const hold = createCanvasResizeHold({
    settle: 150,
    hold: () => {
      if (!hasFrame()) {
        return undefined;
      }
      log.push('hold');
      return () => {
        log.push('release');
      };
    },
  });
  const resize = (size: number): void => {
    hold.deliver(() => {
      log.push(`apply ${String(size)}`);
    });
  };
  return { hold, log, resize };
};

describe('createCanvasResizeHold', () => {
  it('should apply a mount at once, when the canvas has no frame to stretch', () => {
    let isMounted = false;
    const { log, resize } = setup(() => isMounted);

    resize(600);
    expect(log).toEqual(['apply 600']);
    isMounted = true;

    vi.advanceTimersByTime(1000);
    expect(log).toEqual(['apply 600']);
  });

  it('should stretch the first resize of a burst instead of applying it', () => {
    const { log, resize } = setup();

    resize(600);

    /* No buffer reallocation or render inside the delivery that starts a divider drag. */
    expect(log).toEqual(['hold']);
  });

  it('should hold the drawing size through a continuous resize and apply the last size once it settles', () => {
    const { log, resize } = setup();

    resize(600);
    for (const size of [608, 616, 624, 632]) {
      vi.advanceTimersByTime(16);
      resize(size);
    }
    /* A divider drag: no buffer reallocation or render for any of its steps. */
    expect(log).toEqual(['hold']);

    vi.advanceTimersByTime(149);
    expect(log).toEqual(['hold']);

    vi.advanceTimersByTime(1);
    /* The stretch comes off before the size applies, so the renderer's own sizing is the last word. */
    expect(log).toEqual(['hold', 'release', 'apply 632']);

    vi.advanceTimersByTime(1000);
    expect(log).toEqual(['hold', 'release', 'apply 632']);
  });

  it('should hold a burst that starts after an earlier one settled', () => {
    const { log, resize } = setup();
    resize(600);
    vi.advanceTimersByTime(150);

    resize(700);
    expect(log).toEqual(['hold', 'release', 'apply 600', 'hold']);

    vi.advanceTimersByTime(150);
    expect(log).toEqual(['hold', 'release', 'apply 600', 'hold', 'release', 'apply 700']);
  });

  it('should drop a held resize and release the stretch when the observer disconnects', () => {
    const { hold, log, resize } = setup();
    resize(600);
    resize(610);

    hold.cancel();
    vi.advanceTimersByTime(1000);

    expect(log).toEqual(['hold', 'release']);
  });
});

describe('stretchCanvas', () => {
  it('should have nothing to stretch before the renderer has a canvas', () => {
    expect(stretchCanvas(undefined)).toBeUndefined();
  });

  it('should stretch the frame over the layout without distorting it, then put the renderer sizing back', () => {
    const canvas = document.createElement('canvas');
    canvas.style.width = '600px';
    canvas.style.height = '400px';

    const release = stretchCanvas(canvas);
    expect(canvas.style).toMatchObject({ width: '100%', height: '100%', objectFit: 'cover' });

    release?.();
    expect(canvas.style).toMatchObject({ width: '600px', height: '400px', objectFit: '' });
  });

  it('should keep a size the renderer wrote during the hold', () => {
    const canvas = document.createElement('canvas');
    canvas.style.width = '600px';
    canvas.style.height = '400px';

    const release = stretchCanvas(canvas);
    /* A scroll or window measurement sizes the renderer while the drag holds. */
    canvas.style.width = '640px';
    release?.();

    expect(canvas.style).toMatchObject({ width: '640px', height: '400px', objectFit: '' });
  });
});
