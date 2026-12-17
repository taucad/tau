/**
 * The low-resolution probe a field picture starts with (blueprint section 4.6): it finds a tight box for the current
 * values, since the envelope's box covers every parameter value and a camera fitted to it leaves the subject small,
 * and it measures what the field costs to march, so the caller can choose between drawing the field and drawing its
 * mesh. NanoRaster knows none of this; it only draws three small views.
 */

import type * as Nanoraster from 'nanoraster';
import type { FieldBox, FieldVector } from '@taucad/field-core';

/** The probe's square view size, in pixels, of its two silhouettes. */
export const fieldProbeSize = 64;
/** The size of the third view, which times the march per pixel against the second. */
const fieldProbeTimingSize = 128;

/**
 * A job that the probe estimates to take longer than this, in milliseconds, is drawn from the mesh instead: the
 * 81 KB sandworm took 30 to 58 s per view as a field on four CPU cores and 1 s as its mesh (S-07).
 */
export const fieldRouteBudgetMilliseconds = 30_000;

/** The field frame as NanoRaster's caller world, so camera coordinates are the field's own millimetres. */
export const fieldCallerWorld = {
  up: '+z',
  forward: '-y',
  unit: 'millimeter',
} as const;

/** What the probe found. */
export type FieldProbe = Readonly<{
  /** The box the surface occupies for the current values, in the field frame; undefined when no ray hit it. */
  box: FieldBox | undefined;
  /** Estimated milliseconds of one view, without its fixed cost, per output pixel. */
  pixelMilliseconds: number;
  /** Estimated fixed milliseconds of one view. */
  viewMilliseconds: number;
  /** Wall-clock milliseconds the probe took. */
  probeMilliseconds: number;
}>;

type RenderImages = (typeof Nanoraster)['renderImages'];

/**
 * Silhouette extents of a straight-alpha RGBA frame: covered columns and rows, top row first.
 *
 * @param bytes - The frame's RGBA bytes.
 * @param size - The frame's side, in pixels.
 * @returns The covered extents, or undefined when nothing is covered.
 */
const coverage = (
  bytes: Uint8Array<ArrayBuffer>,
  size: number,
): Readonly<{ columns: [number, number]; rows: [number, number] }> | undefined => {
  let left = size;
  let right = -1;
  let top = size;
  let bottom = -1;
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      if (bytes[(row * size + column) * 4 + 3]! > 0) {
        left = Math.min(left, column);
        right = Math.max(right, column);
        top = Math.min(top, row);
        bottom = Math.max(bottom, row);
      }
    }
  }
  return right < 0 ? undefined : { columns: [left, right], rows: [top, bottom] };
};

/**
 * World interval of covered pixels along one screen axis, padded by one pixel on each side.
 *
 * @param centre - World coordinate of the view's centre on this axis.
 * @param span - World length the view covers on this axis.
 * @param covered - First and last covered pixel, counted from the low world end.
 * @returns The world interval.
 */
const interval = (centre: number, span: number, [first, last]: readonly [number, number]): [number, number] => {
  const pixel = span / fieldProbeSize;
  const low = centre - span / 2;
  return [low + (first - 1) * pixel, low + (last + 2) * pixel];
};

const clampInterval = (value: [number, number], min: number, max: number): [number, number] => [
  Math.max(min, value[0]),
  Math.min(max, value[1]),
];

/**
 * Probe a field: two orthographic silhouettes at {@link fieldProbeSize} pixels (down the field's Z axis and down its
 * X axis), which together give its box, and the second again at twice the size, which times the march per pixel.
 * Ambient occlusion and edges are off. A probe that hangs is the process guard's to stop.
 *
 * @param renderImages - NanoRaster's `renderImages`.
 * @param implicit - The surface, marching inside the envelope's box.
 * @param bounds - The envelope's box, in the field frame.
 * @returns The tight box and the cost model.
 */
export const probeField = async (
  renderImages: RenderImages,
  implicit: Nanoraster.RenderImplicitSurface,
  bounds: FieldBox,
): Promise<FieldProbe> => {
  const startedAt = performance.now();
  const centre: FieldVector = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  const extent = [bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]];
  const diagonal = Math.max(Math.hypot(extent[0]!, extent[1]!, extent[2]!), Number.MIN_VALUE);
  // Square views: the span covers both screen axes of each view with a little room.
  const topSpan = Math.max(extent[0]!, extent[1]!, Number.MIN_VALUE) * 1.04;
  const sideSpan = Math.max(extent[1]!, extent[2]!, Number.MIN_VALUE) * 1.04;
  const clipping = { near: diagonal * 0.01, far: diagonal * 3 };
  // Looking down -Z with +Y up: screen right is +X, screen up is +Y.
  const top: Nanoraster.RenderCamera = {
    framing: 'fixed',
    position: [centre[0], centre[1], centre[2] + diagonal],
    target: [...centre],
    up: [0, 1, 0],
    projection: { kind: 'orthographic', verticalSpan: topSpan },
    clipping,
  };
  // Looking down -X with +Z up: screen right is +Y, screen up is +Z.
  const side: Nanoraster.RenderCamera = {
    framing: 'fixed',
    position: [centre[0] + diagonal, centre[1], centre[2]],
    target: [...centre],
    up: [0, 0, 1],
    projection: { kind: 'orthographic', verticalSpan: sideSpan },
    clipping,
  };
  const images = await renderImages(
    { implicit },
    {
      format: 'raw',
      width: fieldProbeSize,
      height: fieldProbeSize,
      world: fieldCallerWorld,
      ao: { intensity: 0 },
      lines: false,
      timings: true,
      views: [
        { id: 'top', camera: top },
        { id: 'side', camera: side },
        {
          id: 'timing',
          camera: side,
          width: fieldProbeTimingSize,
          height: fieldProbeTimingSize,
        },
      ],
    },
  );
  // The first view also compiled the pipelines, so the warm second and third views time the march.
  const small = images.timings.views[1]!.render;
  const large = images.timings.views[2]!.render;
  const pixelMilliseconds = Math.max(0, (large - small) / (fieldProbeTimingSize ** 2 - fieldProbeSize ** 2));
  const viewMilliseconds = Math.max(0, small - pixelMilliseconds * fieldProbeSize ** 2);

  const topCover = coverage(images[0].file.bytes, fieldProbeSize);
  const sideCover = coverage(images[1].file.bytes, fieldProbeSize);
  let box: FieldBox | undefined;
  if (topCover && sideCover) {
    // Rows count from the top, so the low world end of a vertical axis is the last row.
    const flip = (rows: readonly [number, number]): [number, number] => [
      fieldProbeSize - 1 - rows[1],
      fieldProbeSize - 1 - rows[0],
    ];
    const x = interval(centre[0], topSpan, topCover.columns);
    const yTop = interval(centre[1], topSpan, flip(topCover.rows));
    const ySide = interval(centre[1], sideSpan, sideCover.columns);
    const z = interval(centre[2], sideSpan, flip(sideCover.rows));
    const y: [number, number] = [Math.max(yTop[0], ySide[0]), Math.min(yTop[1], ySide[1])];
    const [xMin, xMax] = clampInterval(x, bounds.min[0], bounds.max[0]);
    const [yMin, yMax] = clampInterval(y[0] <= y[1] ? y : yTop, bounds.min[1], bounds.max[1]);
    const [zMin, zMax] = clampInterval(z, bounds.min[2], bounds.max[2]);
    box = xMin < xMax && yMin < yMax && zMin < zMax ? { min: [xMin, yMin, zMin], max: [xMax, yMax, zMax] } : undefined;
  }
  return {
    box,
    pixelMilliseconds,
    viewMilliseconds,
    probeMilliseconds: performance.now() - startedAt,
  };
};

/**
 * Estimated milliseconds of a job's views from a probe: each view's fixed cost plus its pixels, twice when ambient
 * occlusion is on, because its depth pass marches again.
 *
 * @param probe - The probe's cost model.
 * @param views - Width and height of each view.
 * @param occlusion - Whether the job draws ambient occlusion.
 * @returns Estimated milliseconds.
 */
export const estimateFieldMilliseconds = (
  probe: Pick<FieldProbe, 'pixelMilliseconds' | 'viewMilliseconds'>,
  views: ReadonlyArray<readonly [number, number]>,
  occlusion: boolean,
): number =>
  views.reduce(
    (total, [width, height]) =>
      total + (occlusion ? 2 : 1) * (probe.viewMilliseconds + probe.pixelMilliseconds * width * height),
    0,
  );
