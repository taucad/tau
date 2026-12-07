import { toRenderPoint } from '@taucad/spatial';
import type { RenderFrame } from '@taucad/spatial';

type GridAxes = 'xyz' | 'xzy' | 'zyx';
type InfiniteGridFrame = Readonly<{
  largePhase: readonly [number, number];
  largeSize: number;
  planeOffset: number;
  smallPhase: readonly [number, number];
  smallSize: number;
}>;

/**
 * Camera-visible spans covered by the retained grid proxy in each tangent direction.
 *
 * @public
 */
export const infiniteGridProxyDistanceVisibleSpans = 20;

/**
 * Radial fade band in normalized proxy coordinates, shared by GLSL and TSL.
 *
 * @public
 */
export const infiniteGridFadeStartRatio = 0.05;
/**
 * Normalised proxy radius at which the grid has fully faded out, shared by GLSL and TSL.
 *
 * @public
 */
export const infiniteGridFadeEndRatio = 0.2;

/**
 * Physical zero-plane policy for each supported grid orientation.
 *
 * @public
 */
export const infiniteGridPresentationPlaneByUpDirection = {
  x: { normal: [1, 0, 0], offsetMeters: 0 },
  y: { normal: [0, 1, 0], offsetMeters: 0 },
  z: { normal: [0, 0, 1], offsetMeters: 0 },
} as const;

/**
 * Physical visible-span radius at which the authored grid is fully transparent.
 *
 * @public
 */
export const infiniteGridFadeEndVisibleSpans = infiniteGridProxyDistanceVisibleSpans * infiniteGridFadeEndRatio;

const positiveModulo = (value: number, divisor: number): number => ((value % divisor) + divisor) % divisor;

const tangentAxesByGrid = {
  xyz: [0, 1],
  xzy: [0, 2],
  zyx: [2, 1],
} as const satisfies Record<GridAxes, readonly [0 | 1 | 2, 0 | 1 | 2]>;

const normalAxisByGrid = { xyz: 2, xzy: 1, zyx: 0 } as const satisfies Record<GridAxes, 0 | 1 | 2>;

/**
 * Resolve physical grid state into the small render-local contract consumed by both shaders.
 *
 * @public
 */
export const resolveInfiniteGridFrame = ({
  axes,
  largeSizeMeters,
  renderFrame,
  smallSizeMeters,
}: {
  readonly axes: GridAxes;
  readonly largeSizeMeters: number;
  readonly renderFrame: RenderFrame;
  readonly smallSizeMeters: number;
}): InfiniteGridFrame => {
  const { metersPerRenderUnit, originMeters } = renderFrame;
  const tangentAxes = tangentAxesByGrid[axes];
  const phase = (spacingMeters: number): readonly [number, number] => [
    positiveModulo(originMeters[tangentAxes[0]], spacingMeters) / spacingMeters,
    positiveModulo(originMeters[tangentAxes[1]], spacingMeters) / spacingMeters,
  ];

  return {
    largePhase: phase(largeSizeMeters),
    largeSize: largeSizeMeters / metersPerRenderUnit,
    planeOffset: -originMeters[normalAxisByGrid[axes]] / metersPerRenderUnit,
    smallPhase: phase(smallSizeMeters),
    smallSize: smallSizeMeters / metersPerRenderUnit,
  } as const;
};

/**
 * The grid proxy's render-local reach for a camera's visible span: the distance its radial fade is measured in. It
 * changes with every zoom step, so the grid takes it from each presented camera change (`CameraUpdateHandler`), drawn
 * by that change's frame, and not through React, whose commit would ask for a frame of its own.
 *
 * @param options - The camera's visible vertical span in metres and the render frame.
 * @returns The proxy distance, in render units.
 * @public
 */
export const resolveInfiniteGridDistance = ({
  visibleSpanMeters,
  renderFrame,
}: {
  readonly visibleSpanMeters: number;
  readonly renderFrame: RenderFrame;
}): number => (visibleSpanMeters / renderFrame.metersPerRenderUnit) * infiniteGridProxyDistanceVisibleSpans;

/**
 * Project a physical view target onto the grid plane, as the render-local tangent pair both shaders centre the proxy
 * and its fade on. The pair follows each shader's tangent order: `xyz` is (x, y), `xzy` is (x, z) and `zyx` is (z, y).
 *
 * @param options - Grid axes, the render frame and the physical view target in metres.
 * @returns The target's render-local tangent coordinates on the grid plane.
 * @public
 */
export const resolveInfiniteGridCenter = ({
  axes,
  renderFrame,
  targetMeters,
}: {
  readonly axes: GridAxes;
  readonly renderFrame: RenderFrame;
  readonly targetMeters: readonly [number, number, number];
}): readonly [number, number] => {
  const target = toRenderPoint({ renderFrame, point: targetMeters });
  const [first, second] = tangentAxesByGrid[axes];
  return [target[first], target[second]];
};
