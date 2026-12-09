import { Color, SRGBColorSpace } from 'three';
import type { Scene } from 'three';
import { timeViewerCanvas2d } from '#lib/viewer-load-timing.js';

/**
 * What a browser shows under a canvas no ancestor paints: the canvas element's initial containing block is white.
 */
const unpaintedPage = '#ffffff';

/**
 * Resolve the opaque colour the page paints behind an element, composited in the order the browser paints it.
 *
 * Each ancestor's computed `background-color` (any CSS colour, including `oklch()` and translucent tokens) is drawn
 * outermost first over white on a 1×1 2D canvas, so the readback is exactly the sRGB colour under the element.
 *
 * @param element - The canvas, or any element inside the viewport, whose backdrop is wanted.
 * @returns The backdrop in Three's linear working colour space.
 * @internal
 */
export const resolvePageBackdrop = (element: Element): Color =>
  timeViewerCanvas2d('page.background', () => {
    const fills: string[] = [];
    for (let node: Element | undefined = element; node; node = node.parentElement ?? undefined) {
      fills.push(getComputedStyle(node).backgroundColor);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      return new Color(unpaintedPage);
    }
    context.fillStyle = unpaintedPage;
    context.fillRect(0, 0, 1, 1);
    for (const fill of fills.toReversed()) {
      // An unparsable value leaves `fillStyle` unchanged; reset first so it paints nothing.
      context.fillStyle = 'transparent';
      context.fillStyle = fill;
      context.fillRect(0, 0, 1, 1);
    }
    const [red = 255, green = 255, blue = 255] = context.getImageData(0, 0, 1, 1).data;
    return new Color().setRGB(red / 255, green / 255, blue / 255, SRGBColorSpace);
  });

/**
 * Give the scene an opaque background in the page's colour.
 *
 * Transmission (an LED lens, glass) refracts the scene's opaque copy, so it needs an opaque source of light behind it:
 * over a transparent canvas the copy is empty and a coloured lens can only dim the page, never tint it (three.js
 * #22009, #25016: "define an opaque background instead"). Drawing the page colour into the scene gives the lens the
 * light the page would give it.
 *
 * @param scene - The scene to paint.
 * @param backdrop - The page colour in the linear working colour space, or `undefined` to clear the background.
 * @returns Whether the background changed, so the caller knows to draw a frame.
 * @internal
 */
export const setPageBackground = (scene: Scene, backdrop: Color | undefined): boolean => {
  const current = scene.background;
  if (backdrop === undefined) {
    if (current === null) {
      return false;
    }
    scene.background = null;
    return true;
  }
  if (current instanceof Color && current.equals(backdrop)) {
    return false;
  }
  scene.background = backdrop.clone();
  return true;
};
