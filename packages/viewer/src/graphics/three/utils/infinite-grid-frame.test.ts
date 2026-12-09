// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { RenderFrame } from '@taucad/spatial';
import {
  infiniteGridFadeEndRatio,
  infiniteGridFadeEndVisibleSpans,
  infiniteGridFadeStartRatio,
  infiniteGridPresentationPlaneByUpDirection,
  infiniteGridProxyDistanceVisibleSpans,
  resolveInfiniteGridCenter,
  resolveInfiniteGridDistance,
  resolveInfiniteGridFrame,
} from '#graphics/three/utils/infinite-grid-frame.js';

const physicalUvAt = ({
  coordinateMeters,
  originMeters,
  metersPerRenderUnit,
  spacingMeters,
  phase,
}: {
  readonly coordinateMeters: number;
  readonly originMeters: number;
  readonly metersPerRenderUnit: number;
  readonly spacingMeters: number;
  readonly phase: number;
}): number => (coordinateMeters - originMeters) / metersPerRenderUnit / (spacingMeters / metersPerRenderUnit) + phase;

describe('resolveInfiniteGridFrame', () => {
  it('maps each grid up direction to its physical zero plane', () => {
    expect(infiniteGridPresentationPlaneByUpDirection).toEqual({
      x: { normal: [1, 0, 0], offsetMeters: 0 },
      y: { normal: [0, 1, 0], offsetMeters: 0 },
      z: { normal: [0, 0, 1], offsetMeters: 0 },
    });
  });

  it('keeps physical grid phase invariant across origin-only rebases and 1000x render rescaling', () => {
    const frames: readonly RenderFrame[] = [
      { anchorFrameId: 'tau:root', originMeters: [10.25, -20.75, 30.5], metersPerRenderUnit: 0.001 },
      { anchorFrameId: 'tau:root', originMeters: [9.75, -21.25, 30.5], metersPerRenderUnit: 0.001 },
      { anchorFrameId: 'tau:root', originMeters: [9.75, -21.25, 30.5], metersPerRenderUnit: 1 },
    ];

    const resolved = frames.map((renderFrame) =>
      resolveInfiniteGridFrame({
        axes: 'xyz',
        largeSizeMeters: 2,
        renderFrame,
        smallSizeMeters: 0.5,
      }),
    );

    const smallUvs = resolved.map(({ smallPhase }, index) =>
      physicalUvAt({
        coordinateMeters: 12.125,
        originMeters: frames[index]!.originMeters[0],
        metersPerRenderUnit: frames[index]!.metersPerRenderUnit,
        spacingMeters: 0.5,
        phase: smallPhase[0],
      }),
    );

    expect(smallUvs.map((value) => value - Math.floor(value))).toEqual([0.25, 0.25, 0.25]);
    expect(frames.map((renderFrame) => resolveInfiniteGridDistance({ visibleSpanMeters: 4, renderFrame }))).toEqual([
      80_000, 80_000, 80,
    ]);
    expect(resolved.map(({ planeOffset }) => planeOffset)).toEqual([-30_500, -30_500, -30.5]);
  });

  it.each([
    ['xyz', -3000],
    ['xzy', -2000],
    ['zyx', -1000],
  ] as const)('places the physical zero plane only on the %s normal axis', (axes, planeOffset) => {
    expect(
      resolveInfiniteGridFrame({
        axes,
        largeSizeMeters: 1,
        renderFrame: {
          anchorFrameId: 'tau:root',
          originMeters: [1, 2, 3],
          metersPerRenderUnit: 0.001,
        },
        smallSizeMeters: 0.1,
      }).planeOffset,
    ).toBe(planeOffset);
  });

  it('expands the retained target-centred proxy and its radial fade with the visible physical span', () => {
    const renderFrame: RenderFrame = { anchorFrameId: 'tau:root', originMeters: [0, 0, 0], metersPerRenderUnit: 1 };
    const near = resolveInfiniteGridDistance({ visibleSpanMeters: 1, renderFrame });
    const far = resolveInfiniteGridDistance({ visibleSpanMeters: 100, renderFrame });

    expect(far / near).toBe(100);
    // The material's restored 0.05..0.2 radial band therefore fades from one
    // to four visible spans, matching the pre-migration camera-relative look.
    expect(infiniteGridProxyDistanceVisibleSpans).toBe(20);
    expect(infiniteGridFadeStartRatio).toBe(0.05);
    expect(infiniteGridFadeEndRatio).toBe(0.2);
    expect(infiniteGridFadeEndVisibleSpans).toBe(infiniteGridProxyDistanceVisibleSpans * infiniteGridFadeEndRatio);
    expect(near * infiniteGridFadeStartRatio).toBe(1);
    expect(near * infiniteGridFadeEndRatio).toBe(infiniteGridFadeEndVisibleSpans);
    expect(far * infiniteGridFadeStartRatio).toBe(100);
    expect(far * infiniteGridFadeEndRatio).toBe(400);
  });

  it('leaves the span-dependent distance out of the frame: the camera presents it per change, not React', () => {
    const frame = resolveInfiniteGridFrame({
      axes: 'xyz',
      largeSizeMeters: 1,
      renderFrame: { anchorFrameId: 'tau:root', originMeters: [0, 0, 0], metersPerRenderUnit: 1 },
      smallSizeMeters: 0.1,
    });

    expect(frame).not.toHaveProperty('gridDistance');
    expect(frame).not.toHaveProperty('proxyHalfExtent');
  });
});

describe('resolveInfiniteGridCenter', () => {
  const renderFrame: RenderFrame = { anchorFrameId: 'tau:root', originMeters: [1, 2, 3], metersPerRenderUnit: 0.001 };

  it.each([
    ['xyz', [9000, 18_000]],
    ['xzy', [9000, 27_000]],
    ['zyx', [27_000, 18_000]],
  ] as const)('returns the target foot in the %s shader tangent order, in render units', (axes, center) => {
    expect(resolveInfiniteGridCenter({ axes, renderFrame, targetMeters: [10, 20, 30] })).toEqual(center);
  });

  it('ignores the target height above the grid plane', () => {
    const low = resolveInfiniteGridCenter({ axes: 'xyz', renderFrame, targetMeters: [10, 20, 0] });
    const high = resolveInfiniteGridCenter({ axes: 'xyz', renderFrame, targetMeters: [10, 20, 500] });

    expect(high).toEqual(low);
  });

  it('follows render-frame rebases and rescales', () => {
    const targetMeters = [10, 20, 30] as const;

    expect(
      resolveInfiniteGridCenter({
        axes: 'xyz',
        renderFrame: { anchorFrameId: 'tau:root', originMeters: [10, 20, 0], metersPerRenderUnit: 0.001 },
        targetMeters,
      }),
    ).toEqual([0, 0]);
    expect(
      resolveInfiniteGridCenter({
        axes: 'xyz',
        renderFrame: { anchorFrameId: 'tau:root', originMeters: [1, 2, 3], metersPerRenderUnit: 1 },
        targetMeters,
      }),
    ).toEqual([9, 18]);
  });
});
