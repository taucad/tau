import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCanvasResizeHold, stretchCanvas } from '#graphics/three/canvas-resize-hold.js';

afterEach(() => {
  vi.useRealTimers();
});

const setup = () => {
  vi.useFakeTimers();
  const log: string[] = [];
  const hold = createCanvasResizeHold({
    settle: 150,
    hold: () => {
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
  it('should apply a lone resize at once, without holding the drawing size', () => {
    const { log, resize } = setup();

    resize(600);
    expect(log).toEqual(['apply 600']);

    vi.advanceTimersByTime(1000);
    expect(log).toEqual(['apply 600']);
  });

  it('should hold the drawing size through a continuous resize and apply the last size once it settles', () => {
    const { log, resize } = setup();

    resize(600);
    for (const size of [608, 616, 624, 632]) {
      vi.advanceTimersByTime(16);
      resize(size);
    }
    /* A divider drag: one buffer reallocation and render for its first step, none for the steps it holds. */
    expect(log).toEqual(['apply 600', 'hold']);

    vi.advanceTimersByTime(149);
    expect(log).toEqual(['apply 600', 'hold']);

    vi.advanceTimersByTime(1);
    /* The stretch comes off before the size applies, so the renderer's own sizing is the last word. */
    expect(log).toEqual(['apply 600', 'hold', 'release', 'apply 632']);

    resize(700);
    expect(log.at(-1)).toBe('apply 700');
  });

  it('should drop a held resize and release the stretch when the observer disconnects', () => {
    const { hold, log, resize } = setup();
    resize(600);
    resize(610);

    hold.cancel();
    vi.advanceTimersByTime(1000);

    expect(log).toEqual(['apply 600', 'hold', 'release']);
  });
});

describe('stretchCanvas', () => {
  it('should stretch the frame over the layout without distorting it, then put the renderer sizing back', () => {
    const canvas = document.createElement('canvas');
    canvas.style.width = '600px';
    canvas.style.height = '400px';

    const release = stretchCanvas(canvas);
    expect(canvas.style).toMatchObject({ width: '100%', height: '100%', objectFit: 'cover' });

    release();
    expect(canvas.style).toMatchObject({ width: '600px', height: '400px', objectFit: '' });
  });

  it('should keep a size the renderer wrote during the hold', () => {
    const canvas = document.createElement('canvas');
    canvas.style.width = '600px';
    canvas.style.height = '400px';

    const release = stretchCanvas(canvas);
    /* A scroll or window measurement sizes the renderer while the drag holds. */
    canvas.style.width = '640px';
    release();

    expect(canvas.style).toMatchObject({ width: '640px', height: '400px', objectFit: '' });
  });
});
