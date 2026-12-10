import React from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { InfiniteGrid } from '#graphics/three/react/infinite-grid.jsx';
import { usePageBackground } from '#graphics/three/react/page-background.jsx';
import { resolveInfiniteGridFrame } from '#graphics/three/utils/infinite-grid-frame.js';
import { resolveInfiniteGridTint } from '#graphics/three/overlay-colors.constants.js';
import { useGraphicsSelector, useRenderFrame } from '#hooks/use-graphics.jsx';
import { useViewerEnvironment } from '#environment/viewer-environment.jsx';

/**
 * Grid component that renders the infinite grid using sizes from the graphics machine
 * and handles theme-aware color selection and coordinate system orientation.
 * Uses GraphicsProvider context for per-view state.
 */
export const Grid = React.memo(() => {
  // The decade only: the whole sizes object, and the span, change with every zoom step. The span-dependent distance
  // follows each presented camera change inside `InfiniteGrid`, so a zoom re-renders nothing here.
  const smallSize = useGraphicsSelector((state) => state.context.gridSizes.smallSize);
  const largeSize = useGraphicsSelector((state) => state.context.gridSizes.largeSize);
  const renderFrame = useRenderFrame();
  const upDirection = useGraphicsSelector((state) => state.context.upDirection);
  const { colorScheme, isHighContrast } = useViewerEnvironment();
  const { invalidate } = useThree();

  React.useEffect(() => {
    invalidate();
  }, [invalidate]);

  const tint = React.useMemo(
    () => resolveInfiniteGridTint({ colorScheme, isHighContrast }),
    [colorScheme, isHighContrast],
  );
  const gridColor = React.useMemo(() => new THREE.Color(tint.color), [tint]);

  // Calculate grid axes based on the up direction
  // x: X-up (1,0,0) -> grid on YZ plane -> 'zyx'
  // y: Y-up (0,1,0) -> grid on XZ plane -> 'xzy'
  // z: Z-up (0,0,1) -> grid on XY plane -> 'xyz'
  const axes = upDirection === 'x' ? 'zyx' : upDirection === 'y' ? 'xzy' : 'xyz';

  // Memoize materialProperties to prevent InfiniteGrid from recreating its
  // ShaderMaterial on every Grid re-render (the inline object would be a new reference each time).
  const pageColor = usePageBackground();
  const materialProperties = React.useMemo(() => {
    const gridFrame = resolveInfiniteGridFrame({
      axes,
      largeSizeMeters: largeSize,
      renderFrame,
      smallSizeMeters: smallSize,
    });

    return {
      ...gridFrame,
      color: gridColor,
      lineOpacity: tint.opacity,
      pageColor,
    };
  }, [axes, largeSize, smallSize, gridColor, tint, renderFrame, pageColor]);

  return <InfiniteGrid axes={axes} materialProperties={materialProperties} />;
});
