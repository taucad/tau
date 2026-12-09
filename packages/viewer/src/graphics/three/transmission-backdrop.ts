import { Color, SRGBColorSpace, Vector4 } from 'three';
import type { Scene } from 'three';
import { timeViewerCanvas2d } from '#lib/viewer-load-timing.js';

/**
 * The `scene.userData` key Tau's three patch reads in `getTransmissionSample` (`tools/pnpm/patches/three@0.184.0.patch`).
 *
 * The viewport canvas is transparent, so where a transmissive surface (an LED lens, glass) refracts nothing opaque,
 * its viewport copy is transparent black. Three then writes black with alpha `1 - transmittance`, which can only dim
 * the page behind the canvas and never tint it: a red lens over the page reads grey. The patch composites the copy
 * over this opaque linear colour, the colour the page paints behind the canvas, so a lens tints the page as it tints
 * the board.
 */
export const transmissionBackdropKey = 'transmissionBackdrop';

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
  timeViewerCanvas2d('transmission.backdrop', () => {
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
 * Tell a scene's transmissive materials what is behind the canvas.
 *
 * @param scene - The scene whose transmission samples are composited.
 * @param backdrop - The opaque backdrop in the linear working colour space, or `undefined` to restore three's own
 *   transparent behaviour.
 * @returns Whether the stored backdrop changed, so the caller knows to draw a frame.
 * @internal
 */
export const setTransmissionBackdrop = (scene: Scene, backdrop: Color | undefined): boolean => {
  const userData = scene.userData as Record<string, unknown>;
  const current = userData[transmissionBackdropKey];
  if (backdrop === undefined) {
    if (current === undefined) {
      return false;
    }
    Reflect.deleteProperty(userData, transmissionBackdropKey);
    return true;
  }
  if (current instanceof Vector4 && current.equals(new Vector4(backdrop.r, backdrop.g, backdrop.b, 1))) {
    return false;
  }
  userData[transmissionBackdropKey] = new Vector4(backdrop.r, backdrop.g, backdrop.b, 1);
  return true;
};
