import { useLayoutEffect, useSyncExternalStore } from 'react';

/**
 * The part of the layout viewport the user can see, in CSS pixels and layout-viewport coordinates: `top` is how far
 * the visual viewport is panned down (`visualViewport.offsetTop`), `height` how tall it is.
 *
 * iOS Safari never resizes the layout viewport for the software keyboard (it ignores
 * `interactive-widget=resizes-content`, and `100dvh` does not shrink): it shrinks the visual viewport and pans it to
 * the focused field. A fixed surface that must stay on screen while a field has the keyboard therefore takes its
 * geometry from the visual viewport.
 *
 * @public
 */
export type VisualViewportFrame = { readonly top: number; readonly height: number };

/**
 * The CSS custom property holding the visual viewport's height, in px, while {@link useVisualViewportVariables} is
 * mounted. Read it with a fallback: `var(--visual-viewport-height, 100dvh)`.
 *
 * @public
 */
export const visualViewportHeightVariable = '--visual-viewport-height';

/**
 * The CSS custom property holding how far the visual viewport is panned down from the layout viewport's top, in px.
 * Read it with a fallback: `var(--visual-viewport-top, 0px)`.
 *
 * @public
 */
export const visualViewportTopVariable = '--visual-viewport-top';

/** A pinch zoom also shrinks and pans the visual viewport; a zoomed page keeps its layout geometry. */
const zoomedScale = 1.01;

let frame: VisualViewportFrame | undefined;

/**
 * Read the visible frame now. One object per distinct frame, so it is a stable `useSyncExternalStore` snapshot.
 *
 * @returns The frame, or `undefined` where there is no visual viewport or the page is pinch-zoomed.
 *
 * @public
 */
export function readVisualViewport(): VisualViewportFrame | undefined {
  const viewport = globalThis.visualViewport;
  if (!viewport || viewport.scale > zoomedScale) {
    frame = undefined;
    return frame;
  }
  const top = Math.max(0, Math.round(viewport.offsetTop));
  const height = Math.round(viewport.height);
  if (frame?.top !== top || frame.height !== height) {
    frame = { top, height };
  }
  return frame;
}

/**
 * Call `onChange` whenever the visual viewport resizes (the keyboard or the browser chrome) or pans (iOS revealing a
 * focused field).
 *
 * @param onChange - Called on each change.
 * @returns Unsubscribes.
 *
 * @public
 */
export function subscribeVisualViewport(onChange: () => void): () => void {
  const viewport = globalThis.visualViewport;
  viewport?.addEventListener('resize', onChange);
  viewport?.addEventListener('scroll', onChange);
  return () => {
    viewport?.removeEventListener('resize', onChange);
    viewport?.removeEventListener('scroll', onChange);
  };
}

const readNoFrame = (): undefined => undefined;

/**
 * The visible frame of the layout viewport, updated on every visual-viewport resize and pan.
 *
 * @returns The frame, or `undefined` on the server, without a visual viewport, or while pinch-zoomed.
 *
 * @public
 * @example <caption>Read how much of the screen the keyboard leaves.</caption>
 * ```typescript
 * import { useVisualViewport } from '@taucad/ui/hooks/use-visual-viewport';
 *
 * export const useVisibleHeight = (): number | undefined => useVisualViewport()?.height;
 * ```
 */
export function useVisualViewport(): VisualViewportFrame | undefined {
  return useSyncExternalStore(subscribeVisualViewport, readVisualViewport, readNoFrame);
}

/** A visual viewport shorter than the layout viewport by less than this is browser chrome, not a keyboard. CSS px. */
const softKeyboardThreshold = 120;

/**
 * The slice of the layout viewport left visible by a software keyboard, as `top` and `bottom` edges in layout-viewport
 * coordinates.
 *
 * @public
 */
export type SoftKeyboardFrame = { readonly top: number; readonly bottom: number };

let keyboardFrame: SoftKeyboardFrame | undefined;

/**
 * Read the frame a software keyboard leaves visible: `offsetTop` to `offsetTop + height`, while the visual viewport is
 * at least 120px shorter than the layout viewport and not pinch-zoomed. Stable per distinct frame.
 *
 * @returns The frame, or `undefined` while no keyboard is open.
 *
 * @public
 */
export function readSoftKeyboardFrame(): SoftKeyboardFrame | undefined {
  const visible = readVisualViewport();
  if (!visible || globalThis.innerHeight - visible.height < softKeyboardThreshold) {
    keyboardFrame = undefined;
    return keyboardFrame;
  }
  const bottom = visible.top + visible.height;
  if (keyboardFrame?.top !== visible.top || keyboardFrame.bottom !== bottom) {
    keyboardFrame = { top: visible.top, bottom };
  }
  return keyboardFrame;
}

let variableUsers = 0;
let releaseVariables: (() => void) | undefined;

function writeVariables(root: HTMLElement): void {
  const visible = readVisualViewport();
  if (visible) {
    // oxlint-disable-next-line tau-lint/no-style-custom-property-write -- a visual-viewport change (the on-screen keyboard), not a pointer gesture.
    root.style.setProperty(visualViewportHeightVariable, `${visible.height}px`);
    // oxlint-disable-next-line tau-lint/no-style-custom-property-write -- a visual-viewport change (the on-screen keyboard), not a pointer gesture.
    root.style.setProperty(visualViewportTopVariable, `${visible.top}px`);
  } else {
    root.style.removeProperty(visualViewportHeightVariable);
    root.style.removeProperty(visualViewportTopVariable);
  }
}

/**
 * Keep {@link visualViewportHeightVariable} and {@link visualViewportTopVariable} on the document element in step with
 * the visual viewport. Reference-counted: the first caller subscribes, the last release removes the variables, so the
 * app root and every search surface may each install it.
 *
 * @returns Releases this install.
 *
 * @public
 */
export function installVisualViewportVariables(): () => void {
  if (typeof document === 'undefined') {
    return () => undefined;
  }
  variableUsers += 1;
  if (variableUsers === 1) {
    const root = document.documentElement;
    const update = (): void => {
      writeVariables(root);
    };
    update();
    const unsubscribe = subscribeVisualViewport(update);
    releaseVariables = () => {
      unsubscribe();
      root.style.removeProperty(visualViewportHeightVariable);
      root.style.removeProperty(visualViewportTopVariable);
    };
  }
  let isReleased = false;
  return () => {
    if (isReleased) {
      return;
    }
    isReleased = true;
    variableUsers -= 1;
    if (variableUsers === 0) {
      releaseVariables?.();
      releaseVariables = undefined;
    }
  };
}

/**
 * Publish the visual viewport as CSS variables (`--visual-viewport-height`, `--visual-viewport-top`) for as long as
 * the caller is mounted. Mount it once at the app root; search surfaces install it too, so they work without it.
 *
 * @public
 * @example <caption>Publish the visual viewport from the app root.</caption>
 * ```typescript
 * import { useVisualViewportVariables } from '@taucad/ui/hooks/use-visual-viewport';
 *
 * export function AppRoot(): null {
 *   useVisualViewportVariables();
 *   return null;
 * }
 * ```
 */
export function useVisualViewportVariables(): void {
  useLayoutEffect(() => installVisualViewportVariables(), []);
}
