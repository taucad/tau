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
  const look = buildViewerCaptureImageOptions({ width, height, colorScheme: 'light', displayWidth, backdrop: false });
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

/**
 * One triangle in the XY plane and its three edges as a line primitive: the smallest GLB that draws what a card does,
 * a surface and its edges, so the warm-up starts the line pipeline as well as the surface one.
 */
const warmupGlb = (): Uint8Array<ArrayBuffer> => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const edges = new Uint16Array([0, 1, 1, 2, 2, 0]);
  const binary = new Uint8Array(positions.byteLength + edges.byteLength);
  binary.set(new Uint8Array(positions.buffer), 0);
  binary.set(new Uint8Array(edges.buffer), positions.byteLength);
  const json = new TextEncoder().encode(
    JSON.stringify({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [
        {
          // eslint-disable-next-line @typescript-eslint/naming-convention -- glTF names its vertex attributes in capitals.
          primitives: [{ attributes: { POSITION: 0 } }, { attributes: { POSITION: 0 }, indices: 1, mode: 1 }],
        },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
        { buffer: 0, byteOffset: positions.byteLength, byteLength: edges.byteLength },
      ],
      buffers: [{ byteLength: binary.byteLength }],
    }),
  );
  const jsonLength = Math.ceil(json.byteLength / 4) * 4;
  const bytes = new Uint8Array(12 + 8 + jsonLength + 8 + binary.byteLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46_54_6c_67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, bytes.byteLength, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e_4f_53_4a, true);
  bytes.fill(0x20, 20, 20 + jsonLength);
  bytes.set(json, 20);
  const bin = 20 + jsonLength;
  view.setUint32(bin, binary.byteLength, true);
  view.setUint32(bin + 4, 0x00_4e_49_42, true);
  bytes.set(binary, bin + 8);
  return bytes;
};

/**
 * A warm-up render: a triangle and its edges, drawn exactly as a model render ({@link buildModelRenderOptions}). Sent
 * through a host's image exporter as an export or `send_files` starts, it starts the image runtime's renderer while the
 * model is still being built or checked: the worker, its GPU device and what it allocates for that size and look,
 * which on a 4-core lavapipe host is about 2.3 s. The model render that follows then takes tens of milliseconds, not
 * that start inside its 2 s budget. A smaller warm-up does not do: it leaves about 1.5 s of the start to the first
 * render at the card's size (measured 2026-12-10, `runtime-child-render.integration.test.ts`, R9).
 *
 * @returns The GLB and its options, fresh on each call.
 * @public
 */
export const buildImageWarmup = (): Readonly<{ content: Uint8Array<ArrayBuffer>; exportOptions: CardLookOptions }> => ({
  content: warmupGlb(),
  exportOptions: buildModelRenderOptions(),
});
