/**
 * The card look (chat file delivery blueprint, R9): one recipe for every picture a delivery card shows. The model
 * render beside an export and a view's card picture are two calls of it, with their own camera and size.
 *
 * @module
 */
import { buildViewerCaptureImageOptions, createIsometricCaptureCamera } from '#capture/viewer-capture-options.js';

/** A camera the card look frames with: bounds framing, perspective or orthographic. @public */
export type CardLookCamera = Readonly<{
  framing: 'bounds';
  direction: readonly [number, number, number];
  up: readonly [number, number, number];
  margin: number;
  projection: Readonly<{ kind: 'perspective'; verticalFieldOfView: number }> | Readonly<{ kind: 'orthographic' }>;
}>;

/** Inputs of {@link buildCardLookOptions}. @public */
export type CardLookInput = Readonly<{
  camera: CardLookCamera;
  /** Output width in pixels. */
  width: number;
  /** Output height in pixels. */
  height: number;
  /** Width in CSS pixels the card shows the picture at; sets the edge weight. */
  displayWidth: number;
}>;

const cardLook = (input: CardLookInput) => {
  const { camera, width, height, displayWidth } = input;
  const look = buildViewerCaptureImageOptions({ width, height, colorScheme: 'light', displayWidth });
  return {
    width,
    height,
    ...look,
    /* Whole output pixels, at least one, so a small picture keeps a visible edge. */
    lineWidth: Math.max(1, Math.round(look.lineWidth)),
    world: { up: '+z', forward: '-y', unit: 'meter' },
    axes: false,
    scaleBar: false,
    mode: 'single',
    camera: {
      framing: camera.framing,
      direction: [camera.direction[0], camera.direction[1], camera.direction[2]] as [number, number, number],
      up: [camera.up[0], camera.up[1], camera.up[2]] as [number, number, number],
      margin: camera.margin,
      projection:
        camera.projection.kind === 'orthographic' ? ({ kind: 'orthographic' } as const) : { ...camera.projection },
    },
    quality: 0.85,
  } as const;
};

/** Image export options in the card look. @public */
export type CardLookOptions = ReturnType<typeof cardLook>;

/**
 * WebP image export options in the card look: the light scheme's viewer look with bounds framing, edges at the card
 * weight with a one-pixel floor, a transparent background, no gizmo, no scale bar and no drawn label.
 *
 * @param input - The camera, the output size and the width the card shows it at.
 * @returns Single-view WebP export options for the image runtime's `glb → webp` transcoder.
 * @public
 *
 * @example <caption>A view's card picture from the left</caption>
 * ```typescript
 * import { buildCardLookOptions } from '@taucad/agent-tools/runtime';
 *
 * const options = buildCardLookOptions({
 *   camera: { framing: 'bounds', direction: [-1, 0, 0], up: [0, 0, 1], margin: 0.1, projection: { kind: 'orthographic' } },
 *   width: 384,
 *   height: 288,
 *   displayWidth: 192,
 * });
 * ```
 */
export const buildCardLookOptions = (input: CardLookInput): CardLookOptions => cardLook(input);

/**
 * The model render's options: isometric, 192 × 144 for the card's 64 × 48 lead, an exact third.
 *
 * @returns Fresh options, so a caller may hand them to an export that takes mutable vectors.
 * @public
 */
export const buildModelRenderOptions = (): CardLookOptions =>
  buildCardLookOptions({ camera: createIsometricCaptureCamera(), width: 192, height: 144, displayWidth: 64 });
