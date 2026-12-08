/**
 * Holds a canvas's drawing size through a continuous resize, such as a divider drag.
 *
 * Applying a size reallocates the renderer's buffers and draws a frame, which a tablet cannot do at every step of a
 * drag. The first resize of a burst applies at once. Later ones inside the settle window only stretch the last frame
 * with CSS, and the latest of them applies once no resize has arrived for `settle` milliseconds.
 */

/** Milliseconds a canvas's layout must stay still before a held resize applies: past a drag step, short of a felt lag. */
export const canvasResizeSettle = 150;

/**
 * Stretches a canvas's current frame over its layout box, without distorting it, until the returned function runs.
 *
 * @param canvas - The renderer's canvas; nothing is stretched without one.
 * @returns Puts the canvas's own sizing back, keeping a size the renderer wrote meanwhile.
 */
export function stretchCanvas(canvas: HTMLCanvasElement | OffscreenCanvas | undefined): () => void {
  if (!(canvas instanceof HTMLCanvasElement)) {
    return () => undefined;
  }
  const { width, height, objectFit } = canvas.style;
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.objectFit = 'cover';
  return () => {
    /* A size the renderer wrote during the hold is newer than the one the stretch replaced. */
    if (canvas.style.width === '100%') {
      canvas.style.width = width;
    }
    if (canvas.style.height === '100%') {
      canvas.style.height = height;
    }
    canvas.style.objectFit = objectFit;
  };
}

/** Options for {@link createCanvasResizeHold}. */
export type CanvasResizeHoldOptions = {
  /** Milliseconds the size must stay still before a held resize applies. */
  readonly settle: number;
  /** Stretches the current frame to the new layout; returns the function that takes the stretch off. */
  readonly hold: () => () => void;
};

/** A resize gate for one canvas. */
export type CanvasResizeHold = {
  /** Applies a resize now, or holds it as the latest of a continuous resize. */
  readonly deliver: (apply: () => void) => void;
  /** Drops a held resize and takes the stretch off, for an observer that disconnects. */
  readonly cancel: () => void;
};

/**
 * Creates a resize gate for one canvas.
 *
 * @param options - The settle window and the stretch.
 * @returns The gate.
 */
export function createCanvasResizeHold(options: CanvasResizeHoldOptions): CanvasResizeHold {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: (() => void) | undefined;
  let release: (() => void) | undefined;

  const takeStretchOff = (): void => {
    const stretched = release;
    release = undefined;
    stretched?.();
  };

  const settle = (): void => {
    timer = undefined;
    const apply = pending;
    pending = undefined;
    takeStretchOff();
    apply?.();
  };

  return {
    deliver(apply) {
      if (timer === undefined) {
        apply();
      } else {
        clearTimeout(timer);
        pending = apply;
        release ??= options.hold();
      }
      timer = setTimeout(settle, options.settle);
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
      pending = undefined;
      takeStretchOff();
    },
  };
}
